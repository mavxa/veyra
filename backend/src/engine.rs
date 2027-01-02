use crate::{Result, V, json};
use percent_encoding::percent_decode_str;
use std::collections::BTreeMap;
use url::Url;

// Build only the outbound we own. Never execute provider-supplied routing or inbounds.
pub fn outbound(u: &Url, tag: &str) -> Result<V> {
    let params: BTreeMap<_, _> = u.query_pairs().collect();
    let get = |key: &str| params.get(key).map(|s| s.as_ref()).unwrap_or("");
    let host = u.host_str().ok_or("host")?.trim_matches(['[', ']']);
    let port = u.port_or_known_default().ok_or("port")?;
    if matches!(u.scheme(), "socks5" | "http") {
        if !matches!(u.path(), "" | "/") || u.query().is_some() || port == 0 {
            return Err("proxy address");
        }
        let protocol = if u.scheme() == "http" {
            "http"
        } else {
            "socks"
        };
        let mut server = json!({"address":host,"port":port});
        if !u.username().is_empty() || u.password().is_some() {
            let decode = |s: &str| {
                percent_decode_str(s)
                    .decode_utf8()
                    .ok()
                    .filter(|v| !v.is_empty() && v.len() <= 255 && !v.chars().any(char::is_control))
                    .map(|v| v.into_owned())
                    .ok_or("proxy credentials")
            };
            let user = decode(u.username())?;
            let pass = decode(u.password().unwrap_or(""))?;
            server["user"] = json!(user);
            server["pass"] = json!(pass);
        }
        return Ok(json!({"tag":tag,"protocol":protocol,"settings":server}));
    }
    let hy2 = matches!(u.scheme(), "hy2" | "hysteria2");
    let protocol = if hy2 { "hysteria" } else { u.scheme() };
    if protocol == "ss" {
        let method = get("method");
        if !get("plugin").is_empty()
            || !matches!(get("type"), "" | "tcp")
            || !matches!(get("security"), "" | "none")
        {
            return Err("unsupported SS");
        }
        let password = percent_decode_str(u.username())
            .decode_utf8()
            .map_err(|_| "password")?;
        match method {
            "aes-128-gcm" | "aes-256-gcm" | "chacha20-ietf-poly1305" | "chacha20-poly1305" => {}
            "2022-blake3-aes-128-gcm" | "2022-blake3-aes-256-gcm" => {
                use base64::prelude::*;
                let size = if method == "2022-blake3-aes-128-gcm" {
                    16
                } else {
                    32
                };
                if !BASE64_STANDARD
                    .decode(password.as_bytes())
                    .is_ok_and(|key| key.len() == size)
                {
                    return Err("invalid SS key");
                }
            }
            _ => return Err("unsupported SS"),
        }
        return Ok(
            json!({"tag":tag,"protocol":"shadowsocks","settings":{"address":host,"port":port,"method":method,"password":password}}),
        );
    }
    let settings = match protocol {
        "vmess" => {
            let cipher = match get("cipher") {
                "" | "auto" => "auto",
                s @ ("aes-128-gcm" | "chacha20-poly1305") => s,
                _ => return Err("unsupported VMess"),
            };
            if !get("aid").is_empty() {
                return Err("unsupported VMess");
            }
            json!({"address":host,"port":port,"id":u.username(),"security":cipher})
        }
        "hysteria" => json!({"address":host,"port":port,"version":2}),
        "vless" => {
            json!({"address":host,"port":port,"id":u.username(),"encryption":"none","flow":get("flow")})
        }
        "trojan" => {
            json!({"address":host,"port":port,"password":percent_decode_str(u.username()).decode_utf8().map_err(|_|"password")?})
        }
        _ => return Err("protocol"),
    };
    let transport = get("type").to_ascii_lowercase();
    let net = match transport.as_str() {
        _ if hy2 => "hysteria",
        "" | "raw" => "tcp",
        "splithttp" => "xhttp",
        s => s,
    };
    let security = match get("security") {
        "" if protocol == "trojan" || hy2 => "tls",
        s => s,
    };
    if hy2
        && (security != "tls"
            || !get("pinSHA256").is_empty()
            || !get("mport").is_empty()
            || !matches!(get("insecure"), "" | "0" | "false")
            || !matches!(get("allowInsecure"), "" | "0" | "false"))
    {
        return Err("unsupported options");
    }
    if security == "reality" && matches!(net, "ws" | "httpupgrade") {
        return Err("security");
    }
    let mut stream = json!({"network":net,"security":security});
    let sni = if get("sni").is_empty() {
        host
    } else {
        get("sni")
    };
    match security {
        "" | "none" if protocol == "vmess" => {}
        "tls" => {
            let mut tls = json!({"serverName":sni,"fingerprint":get("fp")});
            if !get("alpn").is_empty() {
                tls["alpn"] = json!(get("alpn").split(',').collect::<Vec<_>>())
            }
            if std::env::var_os("SSL_CERT_FILE").is_some() {
                tls["useSystemCA"] = json!(true);
            }
            stream["tlsSettings"] = tls;
        }
        "reality" => {
            let fp = if get("fp").is_empty() {
                "chrome"
            } else {
                get("fp")
            };
            stream["realitySettings"] = json!({"serverName":sni,"fingerprint":fp,"publicKey":get("pbk"),"shortId":get("sid"),"spiderX":get("spx")});
        }
        _ => return Err("require TLS or REALITY"),
    };
    if !matches!(get("encryption"), "" | "none")
        || net != "xhttp" && !get("extra").is_empty() && get("extra") != "{}"
        || !matches!(get("headerType"), "" | "none")
    {
        return Err("unsupported options");
    }
    match net {
        "tcp" => {}
        "hysteria" if hy2 => {
            match (get("obfs"), get("obfs-password")) {
                ("" | "none", "") => {}
                ("salamander", password)
                    if (4..=256).contains(&password.len())
                        && !password.chars().any(char::is_control) =>
                {
                    stream["finalmask"] =
                        json!({"udp":[{"type":"salamander","settings":{"password":password}}]});
                }
                _ => return Err("unsupported Hysteria2 obfs"),
            }
            let auth = percent_decode_str(u.username())
                .decode_utf8()
                .map_err(|_| "password")?;
            stream["hysteriaSettings"] = json!({"version":2,"auth":auth});
            if get("alpn").is_empty() {
                stream["tlsSettings"]["alpn"] = json!(["h3"]);
            }
        }
        "httpupgrade" => {
            stream["httpupgradeSettings"] = json!({"host":get("host"),"path":get("path")})
        }
        "grpc" => {
            stream["grpcSettings"] = json!({"serviceName":get("serviceName"),"authority":get("authority"),"multiMode":get("mode")=="multi"})
        }
        "ws" => stream["wsSettings"] = json!({"path":get("path"),"host":get("host")}),
        "xhttp" => {
            stream["xhttpSettings"] =
                crate::xhttp::settings(get("host"), get("path"), get("mode"), get("extra"))?
        }
        _ => return Err("transport"),
    }
    Ok(json!({"tag":tag,"protocol":protocol,"settings":settings,"streamSettings":stream}))
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Group {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolver: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reserve: Option<String>,
    pub name: String,
    pub members: Vec<String>,
    pub lists: Vec<String>,
    pub strategy: String,
}
#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct RouteList {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interface: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
    pub name: String,
    pub proxy: Vec<String>,
    pub networks: Vec<String>,
}
#[derive(serde::Serialize, serde::Deserialize, Default, Clone)]
#[serde(default, deny_unknown_fields)]
pub struct Routes {
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub group_fail_open: bool,
    pub groups: Vec<Group>,
    pub lists: Vec<RouteList>,
    pub proxy: Vec<String>,
    pub networks: Vec<String>,
    pub bypass_devices: Vec<String>,
    pub proxy_devices: Vec<String>,
    pub block: Vec<String>,
    pub direct: Vec<String>,
}
fn device_prefix(value: &str) -> Result<(u8, u128, u32)> {
    let (host, bits) = value
        .split_once('/')
        .map_or((value, None), |(a, b)| (a, Some(b)));
    let (family, raw, min, width) = match host
        .parse::<std::net::IpAddr>()
        .map_err(|_| "invalid device")?
    {
        std::net::IpAddr::V4(ip) if ip.is_private() => (
            4,
            u32::from(ip) as u128,
            match ip.octets()[0] {
                10 => 8,
                172 => 12,
                _ => 16,
            },
            32,
        ),
        std::net::IpAddr::V6(ip) if ip.is_unique_local() => (6, u128::from(ip), 7, 128),
        _ => return Err("invalid device"),
    };
    let bits = bits.map_or(Ok(width), |s| {
        s.parse::<u32>().map_err(|_| "invalid device")
    })?;
    if bits < min || bits > width {
        return Err("invalid device");
    }
    let mask = (1u128 << (width - bits)) - 1;
    Ok((family, raw & !mask, width - bits))
}
fn geo(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|code| {
        !code.is_empty()
            && code.len() <= 64
            && code.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    })
}
fn domain_rule(value: &str) -> String {
    if geo(value, "geosite:") {
        value.to_owned()
    } else {
        format!(
            "domain:{}",
            value.trim_start_matches('.').to_ascii_lowercase()
        )
    }
}
pub const ROUTE_BYTES: usize = 4 * 1024 * 1024;
impl Routes {
    pub fn normalize_domains(&mut self) {
        for domains in [&mut self.proxy, &mut self.direct, &mut self.block]
            .into_iter()
            .chain(self.lists.iter_mut().map(|list| &mut list.proxy))
        {
            let mut seen = std::collections::BTreeSet::new();
            domains.retain_mut(|d| {
                let name = d
                    .strip_prefix("*.")
                    .or_else(|| d.strip_prefix('.'))
                    .unwrap_or(d);
                if !name.starts_with('.') {
                    *d = name.strip_suffix('.').unwrap_or(name).to_ascii_lowercase();
                }
                seen.insert(d.clone())
            });
        }
    }

    fn expanded(&self) -> Result<Self> {
        let mut r = self.clone();
        let mut names = std::collections::BTreeSet::new();
        if r.lists.len() > 256 {
            return Err("route limit");
        }
        for list in std::mem::take(&mut r.lists) {
            if list.name.trim().is_empty()
                || list.name.len() > 160
                || list.name.chars().any(char::is_control)
                || !names.insert(list.name)
            {
                return Err("invalid list name");
            }
            for ip in &list.sources {
                device_prefix(ip)?;
            }
            r.proxy.extend(list.proxy);
            r.networks.extend(list.networks);
        }
        for list in &self.lists {
            if let Some(iface) = &list.interface {
                if iface == "lo"
                    || iface.len() > 15
                    || !iface.starts_with(|c: char| c.is_ascii_alphanumeric())
                    || !iface
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
                {
                    return Err("invalid interface");
                }
                names.remove(&list.name);
            }
        }
        let mut group_names = std::collections::BTreeSet::new();
        if self.groups.len() > 32 {
            return Err("group limit");
        }
        for g in &self.groups {
            if g.resolver
                .as_deref()
                .is_some_and(|id| dns_endpoint(id).is_none())
                || g.name.trim().is_empty()
                || g.name.len() > 100
                || g.name.chars().any(char::is_control)
                || !group_names.insert(g.name.trim().to_lowercase())
                || g.members.is_empty()
                || g.members.len() > 2000
                || g.members
                    .iter()
                    .any(|id| id.len() != 24 || !id.bytes().all(|c| c.is_ascii_hexdigit()))
                || (g.lists.is_empty()
                    && !self
                        .groups
                        .iter()
                        .any(|other| other.reserve.as_ref() == Some(&g.name)))
                || g.reserve.as_ref().is_some_and(|name| {
                    !self
                        .groups
                        .iter()
                        .any(|other| &other.name == name && other.reserve.is_none())
                })
                || g.lists.iter().any(|name| !names.remove(name))
                || !matches!(
                    g.strategy.as_str(),
                    "leastPing" | "leastLoad" | "random" | "roundRobin"
                )
            {
                return Err("invalid group");
            }
        }
        r.validate_flat()?;
        // Assigned lists are emitted once, ahead of the default proxy rules.
        if !self.groups.is_empty()
            || self
                .lists
                .iter()
                .any(|l| l.disabled || l.interface.is_some())
        {
            r.proxy = self.proxy.clone();
            r.networks = self.networks.clone();
            for list in self
                .lists
                .iter()
                .filter(|l| !l.disabled && names.contains(&l.name))
            {
                r.proxy.extend_from_slice(&list.proxy);
                r.networks.extend_from_slice(&list.networks);
            }
        }
        r.proxy.sort();
        r.proxy.dedup();
        r.networks.sort();
        r.networks.dedup();
        Ok(r)
    }
    pub fn validate(&self) -> Result<()> {
        if serde_json::to_vec(self).map_err(|_| "routes")?.len() > ROUTE_BYTES {
            return Err("route limit");
        }
        self.expanded().map(drop)
    }
    fn validate_flat(&self) -> Result<()> {
        if self.direct.len()
            + self.block.len()
            + self.proxy.len()
            + self.networks.len()
            + self.bypass_devices.len()
            + self.proxy_devices.len()
            > 100_000
        {
            return Err("route limit");
        }
        for address in &self.networks {
            if geo(address, "geoip:") {
                continue;
            }
            let (ip, prefix) = address
                .split_once('/')
                .map_or((address.as_str(), None), |(ip, p)| (ip, Some(p)));
            let ip = ip
                .parse::<std::net::IpAddr>()
                .map_err(|_| "invalid subnet")?;
            if let Some(prefix) = prefix {
                let bits = prefix.parse::<u8>().map_err(|_| "invalid subnet")?;
                if bits == 0 || bits > if ip.is_ipv4() { 32 } else { 128 } {
                    return Err("invalid subnet");
                }
            }
        }
        let mut ranges = self
            .bypass_devices
            .iter()
            .chain(&self.proxy_devices)
            .map(|s| device_prefix(s))
            .collect::<Result<Vec<_>>>()?;
        ranges.sort_unstable();
        if ranges
            .windows(2)
            .any(|p| p[0].0 == p[1].0 && p[1].1 - p[0].1 < 1u128 << p[0].2)
        {
            return Err("invalid device");
        }
        for d in self.direct.iter().chain(&self.block).chain(&self.proxy) {
            if geo(d, "geosite:") {
                continue;
            }
            let d = d.strip_prefix('.').unwrap_or(d);
            if d.len() > 253
                || d.len() < 2
                || d.parse::<std::net::IpAddr>().is_ok()
                || d.split('.').any(|l| {
                    l.is_empty()
                        || l.len() > 63
                        || l.starts_with('-')
                        || l.ends_with('-')
                        || !l.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
            {
                return Err("invalid domain");
            }
        }
        Ok(())
    }
}
// Xray only offers serial or fully parallel probes. Keep the 128 MiB floor
// for the original 66-node budget. Larger pools also need 2 MiB per node.
fn parallel_probes(count: usize, meminfo: &str) -> bool {
    if count > 96 {
        return false;
    }
    let budget = 128 * 1024 + count.saturating_sub(66) * 2048;
    meminfo
        .lines()
        .find_map(|line| line.strip_prefix("MemAvailable:"))
        .and_then(|line| line.split_whitespace().next()?.parse::<u64>().ok())
        .is_some_and(|kib| kib >= budget as u64)
}

#[test]
fn probe_budget() {
    let enough = "MemTotal: 260000 kB\nMemAvailable:  131072 kB";
    assert!(parallel_probes(66, enough));
    assert!(!parallel_probes(67, enough));
    assert!(parallel_probes(68, "MemAvailable: 135168 kB"));
    assert!(!parallel_probes(68, "MemAvailable: 135167 kB"));
    assert!(parallel_probes(96, "MemAvailable: 200000 kB"));
    assert!(!parallel_probes(97, "MemAvailable: 500000 kB"));
    assert!(!parallel_probes(66, "MemAvailable: 131071 kB"));
    assert!(!parallel_probes(2, ""));
}

fn list_rules<'a>(
    rules: &mut Vec<V>,
    matching: impl Iterator<Item = &'a RouteList> + Clone,
    name: &str,
    target: V,
) {
    let domains: Vec<_> = matching
        .clone()
        .flat_map(|l| &l.proxy)
        .map(|d| domain_rule(d))
        .collect();
    let sources: Vec<_> = matching.clone().flat_map(|l| &l.sources).cloned().collect();
    let networks: Vec<_> = matching.flat_map(|l| &l.networks).cloned().collect();
    for (key, values) in [("source", sources), ("domain", domains), ("ip", networks)] {
        if !values.is_empty() {
            let mut rule = target.clone();
            rule["type"] = json!("field");
            rule["ruleTag"] = json!(format!("{} · {key}", name));
            rule[key] = json!(values);
            rules.push(rule);
        }
    }
}

pub const PROBE_URL: &str = "https://www.gstatic.com/generate_204";

pub fn probe_interval() -> String {
    let minutes = std::env::var("VEYRA_HEALTH_MINUTES")
        .ok()
        .filter(|s| matches!(s.as_str(), "1" | "3" | "5" | "10"))
        .unwrap_or_else(|| "3".into());
    format!("{minutes}m")
}

pub fn config(nodes: Vec<V>, routes: &Routes) -> Result<V> {
    let (hops, nodes): (Vec<_>, Vec<_>) = nodes
        .into_iter()
        .partition(|v| v["tag"].as_str().is_some_and(|t| t.starts_with("hop-")));
    if nodes.is_empty() {
        return Err("no eligible servers");
    }
    let mut cfg = json!({"log":{"loglevel":"warning"},"inbounds":[{"listen":"127.0.0.1","port":10808,"protocol":"socks","tag":"local","settings":{"udp":true}}],"outbounds":nodes});
    let lists = &routes.lists;
    let routes = routes.expanded()?;
    let mut rules = vec![];
    for (tag, protocol, list) in [
        ("block", "blackhole", &routes.block),
        ("direct", "freedom", &routes.direct),
    ] {
        if !list.is_empty() || tag == "direct" || !routes.groups.is_empty() {
            cfg["outbounds"]
                .as_array_mut()
                .unwrap()
                .push(json!({"tag":tag,"protocol":protocol}));
            if list.is_empty() {
                continue;
            }
            let domains: Vec<_> = list.iter().map(|d| domain_rule(d)).collect();
            rules.push(json!({"type":"field","domain":domains,"outboundTag":tag}));
        }
    }
    let fail_open = routes.group_fail_open && !routes.groups.is_empty();
    let terminal = if fail_open { "direct" } else { "block" };
    if nodes.len() > 1 || fail_open {
        let parallel = parallel_probes(
            nodes.len(),
            &std::fs::read_to_string("/proc/meminfo").unwrap_or_default(),
        );
        cfg["observatory"] = json!({"subjectSelector":["node-"],"probeURL":PROBE_URL,"probeInterval":probe_interval(),"enableConcurrency":parallel});
        cfg["routing"] = json!({"balancers":[{"tag":"auto","selector":["node-"],"strategy":{"type":"leastPing"}}]});
    }
    // Local SOCKS explicitly requests a proxy. LAN always ends in freedom.
    let via = |mut rule: V| {
        if nodes.len() > 1 {
            rule["balancerTag"] = json!("auto")
        } else {
            rule["outboundTag"] = nodes[0]["tag"].clone()
        }
        rule
    };
    rules.push(via(json!({"type":"field","inboundTag":["local"]})));
    if !routes.bypass_devices.is_empty() {
        rules.push(json!({"type":"field","source":routes.bypass_devices,"outboundTag":"direct"}));
    }
    if !routes.proxy_devices.is_empty() {
        rules.push(via(json!({"type":"field","source":routes.proxy_devices})));
    }
    let available: std::collections::BTreeSet<_> =
        nodes.iter().filter_map(|n| n["tag"].as_str()).collect();
    let members = |group: &Group| {
        group
            .members
            .iter()
            .map(|id| format!("node-{id}"))
            .filter(|t| available.contains(t.as_str()))
            .collect::<std::collections::BTreeSet<_>>()
    };
    let mut reserves = std::collections::BTreeMap::new();
    for (index, g) in routes.groups.iter().enumerate() {
        if !routes
            .groups
            .iter()
            .any(|primary| primary.reserve.as_ref() == Some(&g.name))
        {
            continue;
        }
        let tags = members(g);
        let tag = match tags.len() {
            0 => terminal.to_owned(),
            1 if !fail_open => tags.first().unwrap().clone(),
            _ => {
                // Xray fallbackTag accepts an outbound. Re-enter routing before LAN rules for a reserve balancer.
                let tag = format!("reserve-{index}");
                cfg["outbounds"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"tag":tag,"protocol":"loopback","settings":{"inboundTag":tag}}));
                rules.insert(0,json!({"type":"field","inboundTag":[tag],"balancerTag":format!("group-{index}")}));
                tag
            }
        };
        reserves.insert(&g.name, tag);
    }
    for (index, g) in routes.groups.iter().enumerate() {
        let tags = members(g);
        let fallback = g
            .reserve
            .as_ref()
            .and_then(|name| reserves.get(name))
            .map_or(terminal, String::as_str);
        let target = match tags.len() {
            0 => json!({"outboundTag":fallback}),
            1 if !fail_open && (g.reserve.is_none() || nodes.len() == 1) => {
                json!({"outboundTag":tags.first()})
            }
            _ => {
                let tag = format!("group-{index}");
                let mut strategy = json!({"type":g.strategy});
                if g.strategy == "leastLoad" {
                    strategy["settings"] = json!({"expected":2});
                }
                cfg["routing"]["balancers"].as_array_mut().ok_or("invalid group")?.push(json!({"tag":tag,"selector":tags,"strategy":strategy,"fallbackTag":fallback}));
                json!({"balancerTag":tag})
            }
        };
        let matching = lists
            .iter()
            .filter(|l| !l.disabled && g.lists.contains(&l.name));
        list_rules(&mut rules, matching, &g.name, target);
    }
    let mut interfaces = std::collections::BTreeSet::new();
    for list in lists.iter().filter(|l| !l.disabled) {
        let Some(iface) = &list.interface else {
            continue;
        };
        let tag = format!("iface-{iface}");
        if interfaces.insert(iface) {
            cfg["outbounds"].as_array_mut().unwrap().push(json!({
                "tag":tag, "protocol":"freedom",
                "streamSettings":{"sockopt":{"interface":iface}}
            }));
        }
        list_rules(
            &mut rules,
            std::iter::once(list),
            &list.name,
            json!({"outboundTag":tag}),
        );
    }
    let default_sources: Vec<_> = lists
        .iter()
        .filter(|l| {
            !l.disabled
                && l.interface.is_none()
                && !routes.groups.iter().any(|g| g.lists.contains(&l.name))
        })
        .flat_map(|l| &l.sources)
        .collect();
    if !default_sources.is_empty() {
        rules.push(via(json!({"type":"field","source":default_sources})))
    }
    if !routes.proxy.is_empty() {
        let domains: Vec<_> = routes.proxy.iter().map(|d| domain_rule(d)).collect();
        rules.push(via(json!({"type":"field","domain":domains})));
    }
    if !routes.networks.is_empty() {
        rules.push(via(json!({"type":"field","ip":routes.networks})));
    }
    rules.push(json!({"type":"field","network":"tcp,udp","outboundTag":"direct"}));
    cfg["routing"]["domainStrategy"] = json!("AsIs");
    cfg["routing"]["rules"] = json!(rules);
    cfg["outbounds"]
        .as_array_mut()
        .ok_or("outbounds")?
        .extend(hops);
    Ok(cfg)
}

// Bind only LAN addresses. Network policy is installed by the supervisor.
pub fn tproxy(config: &mut V, bind: std::net::Ipv4Addr) -> Result<()> {
    if !bind.is_private() {
        return Err("private LAN address required");
    }
    listener(config, bind.to_string(), "lan", 12345)
}
pub fn tproxy6(config: &mut V, bind: std::net::Ipv6Addr) -> Result<()> {
    if !bind.is_unique_local() {
        return Err("ULA required");
    }
    listener(config, bind.to_string(), "lan6", 12346)
}
fn listener(config: &mut V, bind: String, tag: &str, port: u16) -> Result<()> {
    config["inbounds"]
        .as_array_mut()
        .ok_or("inbounds")?
        .push(json!({
        "tag":tag,"listen":bind,"port":port,"protocol":"dokodemo-door",
        "settings":{"network":"tcp,udp","followRedirect":true},
        "streamSettings":{"sockopt":{"tproxy":"tproxy"}},
        "sniffing":{"enabled":true,"destOverride":["http","tls","quic"],"routeOnly":true}
        }));
    Ok(())
}

pub fn dns_endpoint(profile: &str) -> Option<&'static str> {
    match profile {
        "cloudflare-dot" => Some("tls://cloudflare-dns.com"),
        "cloudflare-doh" => Some("https://cloudflare-dns.com/dns-query"),
        "google-dot" => Some("tls://dns.google"),
        "google-doh" => Some("https://dns.google/dns-query"),
        _ => None,
    }
}
impl Routes {
    pub fn dns_upstreams(&self, default: &str) -> Result<String> {
        use std::fmt::Write;
        self.validate()?;
        let mut output = format!("{}\n", dns_endpoint(default).ok_or("resolver")?);
        let mut seen = std::collections::BTreeSet::new();
        for group in &self.groups {
            let Some(profile) = group.resolver.as_deref() else {
                continue;
            };
            let endpoint = dns_endpoint(profile).ok_or("resolver")?;
            for list in &self.lists {
                // Resolver sees the forwarding router, not the original LAN client.
                if list.disabled
                    || !list.sources.is_empty()
                    || list.interface.is_some()
                    || !group.lists.contains(&list.name)
                {
                    continue;
                }
                for domain in &list.proxy {
                    if domain.starts_with("geosite:") {
                        continue;
                    }
                    let name = domain.trim_start_matches('.').to_ascii_lowercase();
                    if seen.insert(name.clone()) {
                        writeln!(&mut output, "[/{name}/]{endpoint}").unwrap();
                        if output.len() > ROUTE_BYTES {
                            return Err("DNS limit");
                        }
                    }
                }
            }
        }
        Ok(output)
    }
}

#[test]
fn dns_groups_skip_scoped_and_disabled_lists() {
    let mut routes:Routes=serde_json::from_value(json!({
 "groups":[{"name":"one","resolver":"google-dot","lists":["a","b","c"],"members":["aaaaaaaaaaaaaaaaaaaaaaaa"],"strategy":"random"}],
 "lists":[{"name":"a","proxy":["*.Example.org","geosite:youtube"],"networks":[]},
 {"name":"b","proxy":["skip.test"],"sources":["192.168.2.10"],"networks":[]},
 {"name":"c","proxy":["off.test"],"disabled":true,"networks":[]}]
 })).unwrap();
    routes.normalize_domains();
    assert_eq!(
        routes.dns_upstreams("cloudflare-doh").unwrap(),
        "https://cloudflare-dns.com/dns-query\n[/example.org/]tls://dns.google\n"
    );
    routes.groups[0].resolver = Some("unknown".into());
    assert!(routes.validate().is_err());
}
