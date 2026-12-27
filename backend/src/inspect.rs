use crate::{Result, V, engine::Routes, json};
use std::net::IpAddr;

fn contains(cidr: &str, ip: IpAddr) -> bool {
    let (addr, bits) = cidr
        .split_once('/')
        .map_or((cidr, None), |(a, b)| (a, Some(b)));
    let Ok(base) = addr.parse::<IpAddr>() else {
        return false;
    };
    if base.is_ipv4() != ip.is_ipv4() {
        return false;
    }
    let width = if ip.is_ipv4() { 32 } else { 128 };
    let Some(prefix) = bits.map_or(Some(width), |n| n.parse::<u32>().ok()) else {
        return false;
    };
    if prefix == 0 || prefix > width {
        return false;
    }
    let value = |ip| match ip {
        IpAddr::V4(a) => u32::from(a) as u128,
        IpAddr::V6(a) => u128::from(a),
    };
    (value(base) ^ value(ip)) >> (width - prefix) == 0
}

// Follow the rule order emitted by engine::config for a LAN flow, without resolving DNS.
pub fn inspect(cfg: &V, input: &V) -> Result<V> {
    let target = input["target"]
        .as_str()
        .ok_or("invalid target")?
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let source = input["device"].as_str().unwrap_or("").trim();
    if !source.is_empty() && source.parse::<IpAddr>().is_err() {
        return Err("invalid device");
    }
    let ip = target.parse::<IpAddr>().ok();
    if ip.is_none() {
        if target.is_empty()
            || target.starts_with('.')
            || target.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        {
            return Err("invalid target");
        }
        Routes {
            proxy: vec![target.clone()],
            ..Default::default()
        }
        .validate()?;
    }
    for (index, rule) in cfg["routing"]["rules"]
        .as_array()
        .ok_or("rules")?
        .iter()
        .enumerate()
    {
        if !rule["inboundTag"].is_null() {
            continue;
        }
        let mut matched = None;
        for key in ["source", "domain", "ip"] {
            if let Some(items) = rule[key].as_array() {
                matched = items
                    .iter()
                    .filter_map(V::as_str)
                    .find(|s| match key {
                        "source" => source == *s,
                        "domain" => {
                            ip.is_none()
                                && s.strip_prefix("domain:").is_some_and(|d| {
                                    target == d
                                        || target.strip_suffix(d).is_some_and(|s| s.ends_with('.'))
                                })
                        }
                        _ => ip.is_some_and(|a| contains(s, a)),
                    })
                    .map(|s| (key, s));
            }
        }
        if matched.is_none() && rule["network"] != "tcp,udp" {
            continue;
        }
        let (kind, value) = matched.unwrap_or(("default", ""));
        let tag = rule["outboundTag"]
            .as_str()
            .or(rule["balancerTag"].as_str())
            .ok_or("route")?;
        return Ok(
            json!({"rule":index+1,"kind":kind,"value":value,"tag":tag,"group":rule["ruleTag"]}),
        );
    }
    Err("route")
}

#[test]
fn matches() {
    let cfg = json!({"routing":{"rules":[{"source":["192.168.1.1"],"outboundTag":"direct"},{"domain":["domain:example.org"],"balancerTag":"auto"},{"ip":["2001:db8::/32","192.0.2.0/24"],"outboundTag":"block"},{"network":"tcp,udp","outboundTag":"direct"}]}});
    for (target, tag) in [
        ("Sub.Example.org.", "auto"),
        ("notexample.org", "direct"),
        ("2001:db8::1", "block"),
        ("2001:db9::1", "direct"),
        ("192.0.2.255", "block"),
        ("192.0.3.0", "direct"),
    ] {
        assert_eq!(
            inspect(&cfg, &json!({"target":target})).unwrap()["tag"],
            tag
        );
    }
    assert_eq!(
        inspect(
            &cfg,
            &json!({"target":"example.org","device":"192.168.1.1"})
        )
        .unwrap()["kind"],
        "source"
    );
    assert!(inspect(&cfg, &json!({"target":"https://example.org"})).is_err());
}
