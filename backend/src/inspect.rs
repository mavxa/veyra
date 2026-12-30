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
    let input_target = input["target"].as_str().ok_or("invalid target")?.trim();
    let target = input_target
        .strip_prefix("*.")
        .unwrap_or(input_target)
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let source = input["device"].as_str().unwrap_or("").trim();
    if !source.is_empty() && source.parse::<IpAddr>().is_err() {
        return Err("invalid device");
    }
    let ip = target.parse::<IpAddr>().ok();
    if ip.is_none() {
        if target.contains(':')
            || target.is_empty()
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
    let mut matches = Vec::new();
    let mut uncertain = false;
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
                if matches.is_empty()
                    && items.iter().filter_map(V::as_str).any(|s| {
                        (ip.is_none() && s.starts_with("geosite:"))
                            || (ip.is_some() && s.starts_with("geoip:"))
                    })
                {
                    uncertain = true;
                }
                matched = items
                    .iter()
                    .filter_map(V::as_str)
                    .find(|s| match key {
                        "source" => source.parse().is_ok_and(|ip| contains(s, ip)),
                        "domain" => {
                            ip.is_none()
                                && (s.strip_prefix("full:") == Some(target.as_str())
                                    || s.strip_prefix("domain:").is_some_and(|d| {
                                        target == d
                                            || target
                                                .strip_suffix(d)
                                                .is_some_and(|s| s.ends_with('.'))
                                    }))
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
        if kind == "default" && !matches.is_empty() {
            break;
        }
        matches.push(
            json!({"rule":index+1,"kind":kind,"value":value,"tag":tag,"group":rule["ruleTag"]}),
        );
    }
    if matches.is_empty() {
        return Err("route");
    }
    let mut first = matches.remove(0);
    if uncertain {
        first["geoUnknown"] = json!(true);
    }
    if !matches.is_empty() {
        first["shadowed"] = json!(matches);
    }
    Ok(first)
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

#[test]
fn precedence() {
    let cfg = json!({"routing":{"rules":[
        {"domain":["domain:example.org"],"outboundTag":"block"},
        {"domain":["domain:video.example.org"],"balancerTag":"group-0","ruleTag":"Media"},
        {"network":"tcp,udp","outboundTag":"direct"}
    ]}});
    let result = inspect(&cfg, &json!({"target":"video.example.org"})).unwrap();
    assert_eq!(result["tag"], "block");
    assert_eq!(result["shadowed"].as_array().unwrap().len(), 1);
    assert_eq!(result["shadowed"][0]["group"], "Media");
    assert!(inspect(&cfg, &json!({"target":"example.org"})).unwrap()["shadowed"].is_null());
}

// Query only the matching balancer, never the entire pool on dashboard polls.
pub fn live(cfg: &V, input: &V) -> Result<V> {
    let mut result = resolve_group(cfg, inspect(cfg, input)?);
    if let Some(ids) = result.get_mut("candidates").and_then(V::as_array_mut) {
        ids.truncate(5);
    }
    Ok(result)
}

pub fn resolve_group(cfg: &V, mut result: V) -> V {
    let mut tag = result["tag"].as_str().unwrap_or_default().to_owned();
    for _ in 0..2 {
        if let Some(index) = tag.strip_prefix("reserve-") {
            tag = format!("group-{index}");
            result["reserve"] = json!(true);
        }
        if !tag.starts_with("group-") {
            result["resolved"] = json!(tag);
            break;
        }
        let Some(group) = cfg["routing"]["balancers"]
            .as_array()
            .and_then(|bs| bs.iter().find(|b| b["tag"] == tag))
        else {
            break;
        };
        result["strategy"] = group["strategy"]["type"].clone();
        // random and roundRobin report configured members even during failover.
        if cfg["api"].is_null()
            || !matches!(result["strategy"].as_str(), Some("leastPing" | "leastLoad"))
        {
            break;
        }
        let Some(output) = std::process::Command::new("xray")
            .args(["api", "bi", "-t", "1", "-s", "127.0.0.1:10990", &tag])
            .output()
            .ok()
            .filter(|o| o.status.success())
        else {
            break;
        };
        let text = String::from_utf8_lossy(&output.stdout);
        let Some(nodes) = selections(&text) else {
            break;
        };
        if !nodes.is_empty() {
            result["count"] = json!(nodes.len());
            result["candidates"] = json!(nodes);
            break;
        }
        tag = group["fallbackTag"].as_str().unwrap_or_default().to_owned();
        if tag.starts_with("node-") {
            result["reserve"] = json!(true);
        }
        if !tag.starts_with("reserve-") {
            result["resolved"] = json!(tag);
            break;
        }
    }
    result
}

fn selections(text: &str) -> Option<Vec<&str>> {
    let (overrides, selected) = text.split_once("- Selects:")?;
    let mut nodes = Vec::new();
    for section in [overrides, selected] {
        for line in section
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "- Selecting Override:")
        {
            let mut fields = line.split_whitespace();
            fields.next()?.parse::<usize>().ok()?;
            if let Some(tag) = fields.next() {
                let id = tag.strip_prefix("node-")?;
                if id.len() != 24 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                nodes.push(id);
            }
        }
        if !nodes.is_empty() {
            break;
        }
    }
    Some(nodes)
}

#[test]
fn selection_format() {
    let id = "a".repeat(24);
    let response = format!(
        "- Selecting Override:\n 1 node-{id}\n - Selects:\n 1 node-{}",
        "b".repeat(24)
    );
    assert_eq!(selections(&response), Some(vec![id.as_str()]));
    assert_eq!(selections("- Selects:\n 1   "), Some(vec![]));
    assert_eq!(selections("unavailable"), None);
    assert_eq!(selections("- Selects:\n 1 malformed"), None);
}
