use super::{Command, Result, V, detect, json};
use std::collections::BTreeMap;

// BusyBox nslookup prints CNAME records from the same A response.
// Never chase aliases with further queries or infer policy from a shared IP.
fn chain(host: &str, answer: &str) -> Result<Vec<String>> {
    let mut links = BTreeMap::new();
    for line in answer.lines() {
        let Some((from, to)) = line.split_once("canonical name =") else {
            continue;
        };
        let norm = |s: &str| s.trim().trim_end_matches('.').to_ascii_lowercase();
        let (from, to) = (norm(from), norm(to));
        if let Some(old) = links.insert(from, to.clone())
            && old != to
        {
            return Err("ambiguous CNAME");
        }
    }
    let mut path = vec![host.to_owned()];
    while let Some(next) = links.get(path.last().unwrap()) {
        if path.len() > 8 || !detect::valid(next) || path.contains(next) {
            return Err("invalid CNAME chain");
        }
        path.push(next.clone());
    }
    Ok(path)
}

// Keep only records owned by the terminal name. An alias can expire before its A record.
fn records(host: &str, answer: &str) -> Result<(Vec<String>, BTreeMap<std::net::Ipv4Addr, u32>)> {
    let mut links = String::new();
    let mut ttls = BTreeMap::new();
    let mut ips = Vec::new();
    for line in answer.lines() {
        let mut fields = line.split_whitespace();
        let (Some(owner), Some(ttl), Some("IN"), Some(kind), Some(value)) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        ) else {
            continue;
        };
        let Ok(ttl) = ttl.parse::<u32>() else {
            continue;
        };
        let owner = owner.trim_end_matches('.').to_ascii_lowercase();
        if kind == "CNAME" {
            links.push_str(&format!("{owner} canonical name = {value}\n"));
            ttls.entry(owner)
                .and_modify(|t: &mut u32| *t = (*t).min(ttl))
                .or_insert(ttl);
        } else if kind == "A"
            && let Ok(ip) = value.parse::<std::net::Ipv4Addr>()
        {
            ips.push((owner, ip, ttl));
        }
    }
    let names = chain(host, &links)?;
    let limit = names
        .iter()
        .filter_map(|n| ttls.get(n))
        .copied()
        .min()
        .unwrap_or(u32::MAX);
    let mut answers = BTreeMap::new();
    for (owner, ip, ttl) in ips {
        if names.last() == Some(&owner) {
            let ttl = ttl.min(limit);
            answers
                .entry(ip)
                .and_modify(|t: &mut u32| *t = (*t).min(ttl))
                .or_insert(ttl);
        }
    }
    Ok((names, answers))
}

// Never pass a browser-supplied host, flag or path as a resolver.
// Only query a loopback AdGuard Home listener already used by dnsmasq.
fn adguard(listeners: &str, servers: &str) -> Option<String> {
    listeners.lines().find_map(|line| {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.first() != Some(&"udp") || !fields.last()?.ends_with("/AdGuardHome") {
            return None;
        }
        let addr = fields.get(3)?.parse::<std::net::SocketAddrV4>().ok()?;
        let ip = addr.ip().to_string();
        (addr.ip().is_loopback()
            && addr.port() == 53
            && servers.split_whitespace().any(|s| s == ip))
        .then(|| format!("@{ip}"))
    })
}

#[test]
fn adguard_requires_private_forwarder() {
    let line = "udp 0 0 127.0.0.10:53 0.0.0.0:* 2/AdGuardHome";
    assert_eq!(adguard(line, "127.0.0.10").as_deref(), Some("@127.0.0.10"));
    assert!(adguard(line, "127.0.0.11").is_none());
    assert!(adguard(&line.replace("127.0.0.10", "192.168.1.1"), "192.168.1.1").is_none());
    assert!(adguard(&line.replace("AdGuardHome", "dnsmasq"), "127.0.0.10").is_none());
}

fn resolver(id: &V) -> Result<Vec<&'static str>> {
    if id == "local" {
        return Ok(vec!["@127.0.0.1", "-p", "10553"]);
    }
    if id.is_null() || id == "router" {
        return Ok(vec![]);
    }
    let (provider, transport) = id
        .as_str()
        .and_then(|id| id.split_once('-'))
        .ok_or("resolver")?;
    let (server, name) = match provider {
        "cloudflare" => ("@1.1.1.1", "+tls-hostname=cloudflare-dns.com"),
        "google" => ("@8.8.8.8", "+tls-hostname=dns.google"),
        _ => return Err("resolver"),
    };
    let mode = match transport {
        "doh" => "+https=/dns-query",
        "dot" => "+tls",
        _ => return Err("resolver"),
    };
    Ok(vec![server, mode, "+tls-ca", name])
}

pub fn inspect(input: &V, saved: &V, active: Option<&V>) -> Result<V> {
    let host = input["target"]
        .as_str()
        .ok_or("host")?
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if !detect::valid(&host) {
        return Err("host");
    }
    let fqdn = format!("{host}.");
    let dig = std::path::Path::new("/usr/bin/dig").exists();
    let server;
    let upstream = if input["resolver"] == "adguard" {
        let sockets = Command::new("netstat")
            .arg("-lnup")
            .output()
            .map_err(|_| "AdGuard Home")?;
        let config = Command::new("uci")
            .args(["-q", "get", "dhcp.@dnsmasq[0].server"])
            .output()
            .map_err(|_| "AdGuard Home")?;
        server = adguard(
            &String::from_utf8_lossy(&sockets.stdout),
            &String::from_utf8_lossy(&config.stdout),
        )
        .ok_or("AdGuard Home unavailable")?;
        vec![server.as_str()]
    } else {
        resolver(&input["resolver"])?
    };
    if !dig && !upstream.is_empty() {
        return Err("missing dig");
    }
    let start = std::time::Instant::now();
    let response = if dig {
        Command::new("/usr/bin/dig")
            .arg("-r")
            .args(upstream)
            .args([
                "+time=3",
                "+tries=1",
                "+noall",
                "+answer",
                "+comments",
                &fqdn,
                "A",
            ])
            .output()
    } else {
        Command::new("nslookup")
            .args(["-type=A", "-timeout=3", "-retry=1", &fqdn])
            .output()
    }
    .map_err(|_| "DNS")?;
    let elapsed = start.elapsed().as_millis();
    let text = String::from_utf8_lossy(&response.stdout);
    if dig && text.contains("status: NXDOMAIN,") {
        return Err("NXDOMAIN");
    }
    if dig && text.contains("status: SERVFAIL,") {
        return Err("SERVFAIL");
    }
    if !response.status.success() || (dig && !text.contains("status: NOERROR,")) {
        return Err("DNS");
    }
    let (names, ips) = if dig {
        records(&host, &text)?
    } else {
        (chain(&host, &text)?, BTreeMap::new())
    };
    let row = |name: String| -> Result<V> {
        let query = json!({"target":name,"device":input["device"]});
        let lookup = |cfg: &V| veyra::inspect::inspect(cfg, &query);
        Ok(json!({"name":name,"saved":lookup(saved)?,"active":active.map(lookup).transpose()?}))
    };
    let aliases = names
        .into_iter()
        .skip(1)
        .map(row)
        .collect::<Result<Vec<_>>>()?;
    let mut out = json!({"aliases":aliases,"dnsMs":elapsed});
    if dig {
        let mut rows = Vec::new();
        out["addressCount"] = json!(ips.len());
        for (ip, ttl) in ips.into_iter().take(16) {
            let mut item = row(ip.to_string())?;
            item["ttl"] = json!(ttl);
            rows.push(item);
        }
        out["addresses"] = json!(rows);
    }
    Ok(out)
}

#[test]
fn bounded_aliases() {
    let data = "b.org. canonical name = c.org.\nunrelated.org canonical name = other.org\nA.ORG\tcanonical name = B.org";
    assert_eq!(chain("a.org", data).unwrap(), ["a.org", "b.org", "c.org"]);
    assert_eq!(chain("d.org", data).unwrap(), ["d.org"]);
    for end in [
        "c.org canonical name = a.org",
        "b.org canonical name = z.org",
        "c.org canonical name = private.lan",
    ] {
        assert!(chain("a.org", &format!("{data}\n{end}")).is_err());
    }
    let links = (0..9)
        .map(|i| format!("{i}.org canonical name = {}.org", i + 1))
        .collect::<Vec<_>>();
    assert!(chain("0.org", &links.join("\n")).is_err());
    assert_eq!(chain("0.org", &links[..8].join("\n")).unwrap().len(), 9);
}

#[test]
fn address_lifetime_and_owner() {
    let (names,ips)=records("app.org","edge.org. 100 IN A 192.0.2.1\napp.org. 30 IN CNAME Edge.ORG.\nother.org. 1 IN A 192.0.2.2\nedge.org. 0 IN A 192.0.2.3").unwrap();
    assert_eq!(names, ["app.org", "edge.org"]);
    assert_eq!(ips.len(), 2);
    assert_eq!(ips[&std::net::Ipv4Addr::new(192, 0, 2, 1)], 30);
    assert_eq!(ips[&std::net::Ipv4Addr::new(192, 0, 2, 3)], 0);
    assert!(records("a.org", "a.org. 1 IN CNAME a.org.").is_err());
}

#[test]
fn encrypted_resolvers_are_fixed_and_authenticated() {
    assert!(resolver(&V::Null).unwrap().is_empty());
    assert_eq!(
        resolver(&json!("local")).unwrap(),
        ["@127.0.0.1", "-p", "10553"]
    );
    assert!(resolver(&json!("router")).unwrap().is_empty());
    for name in ["google", "cloudflare"] {
        for mode in ["dot", "doh"] {
            let args = resolver(&json!(format!("{name}-{mode}"))).unwrap();
            assert!(args.contains(&"+tls-ca"));
            assert!(args[3].starts_with("+tls-hostname="));
            assert_eq!(
                args[1],
                if mode == "dot" {
                    "+tls"
                } else {
                    "+https=/dns-query"
                }
            );
        }
    }
    for id in [
        "@127.0.0.1",
        "google-udp",
        "google-doh +notls-ca",
        "unknown-dot",
    ] {
        assert!(resolver(&json!(id)).is_err());
    }
}
