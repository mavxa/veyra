use super::{Result, V};
use std::{
    collections::BTreeSet,
    io::Write,
    net::IpAddr,
    process::{Command, Stdio},
};

pub fn render(routing: &V) -> Result<String> {
    let mut batch = String::from("flush chain inet veyra classify\n");
    let mut web = false;
    let mut sets: [BTreeSet<String>; 4] = Default::default();
    for rule in routing["rules"].as_array().ok_or("missing rules")? {
        if rule["outboundTag"] == "direct" {
            continue;
        }
        if rule["domain"].is_array() {
            // Domain blocks must still inspect non-standard ports.
            if rule["outboundTag"] == "block" {
                return Ok(batch);
            }
            web = true;
        }
        for (i, key) in ["source", "ip"].iter().enumerate() {
            for value in rule[*key].as_array().into_iter().flatten() {
                let raw = value.as_str().ok_or("invalid range")?;
                if raw.starts_with("geoip:") {
                    return Ok(batch);
                }
                let (addr, bits) = raw.split_once('/').unwrap_or((raw, ""));
                let ip = addr.parse::<IpAddr>().map_err(|_| "invalid address")?;
                let max = if ip.is_ipv4() { 32 } else { 128 };
                let prefix = if bits.is_empty() {
                    max
                } else {
                    bits.parse::<u8>().map_err(|_| "invalid prefix")?
                };
                if prefix > max || prefix == 0 {
                    return Err("invalid prefix");
                }
                sets[i * 2 + usize::from(ip.is_ipv6())].insert(format!("{ip}/{prefix}"));
            }
        }
    }
    let mut rule = |s: &str| batch.push_str(&format!("add rule inet veyra classify {s}\n"));
    for (field, set) in ["ip saddr", "ip6 saddr", "ip daddr", "ip6 daddr"]
        .iter()
        .zip(sets)
    {
        if !set.is_empty() {
            rule(&format!(
                "{field} {{ {} }} return",
                set.into_iter().collect::<Vec<_>>().join(", ")
            ))
        }
    }
    if web {
        rule("tcp dport { 80, 443, 8080, 8081, 8443 } return");
        rule("udp dport { 443, 8443 } return");
    }
    rule("counter accept");
    Ok(batch)
}
pub fn apply(batch: &str) -> Result<()> {
    let mut child = Command::new("nft")
        .args(["-f", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "nft")?;
    let written = child.stdin.take().ok_or("nft")?.write_all(batch.as_bytes());
    if !child.wait().map_err(|_| "nft")?.success() || written.is_err() {
        return Err("nft");
    }
    Ok(())
}
#[test]
fn selective() {
    use serde_json::json;
    let result=render(&json!({"rules":[{"source":["192.168.1.1"]},{"ip":["2001:db8::/32"]},{"domain":["domain:example.org"]}]})).unwrap();
    assert!(result.contains("ip saddr { 192.168.1.1/32 }"));
    assert!(result.contains("ip6 daddr { 2001:db8::/32 }"));
    assert!(result.contains("tcp dport") && result.ends_with("counter accept\n"));
    for rule in [
        json!({"ip":["geoip:de"]}),
        json!({"domain":["domain:example.org"],"outboundTag":"block"}),
    ] {
        assert!(!render(&json!({"rules":[rule]})).unwrap().contains("accept"))
    }
    assert!(render(&json!({"rules":[{"ip":["a; drop"]}]})).is_err());
}
