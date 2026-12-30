use super::{File, Path, Result, V, json, read};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    io::{BufRead, Read},
    net::{Ipv4Addr, ToSocketAddrs},
    process::{Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
#[cfg(test)]
const HOST_LIMIT: usize = 2000;
const TAG: &str = "veyra-auto-detect";
pub fn active(dir: &Path) -> Result<V> {
    let f = File::open(dir.join("active.json")).map_err(|_| "inactive")?;
    serde_json::from_slice(&read(f)?).map_err(|_| "runtime")
}
pub fn domains(cfg: &V) -> BTreeSet<String> {
    cfg["routing"]["rules"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["ruleTag"] == TAG)
        .flat_map(|r| r["domain"].as_array().into_iter().flatten())
        .filter_map(|s| {
            s.as_str()?
                .strip_prefix("full:")
                .map(|host| host.to_ascii_lowercase())
        })
        .collect()
}
pub const LIST: &str = "auto-detect.json";
fn saved(dir: &Path) -> Result<Option<BTreeSet<String>>> {
    let file = match File::open(dir.join(LIST)) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("auto list"),
    };
    let hosts: BTreeSet<String> = serde_json::from_slice(&read(file)?).map_err(|_| "auto list")?;
    if hosts.len() > 2000 || hosts.iter().any(|h| !valid(h)) {
        return Err("auto list");
    }
    Ok(Some(hosts))
}
pub fn restore(storage: &Path, runtime: &Path, config: &mut V) -> Result<()> {
    let hosts = match saved(storage) {
        Ok(Some(saved)) => saved,
        Ok(None) if !runtime.join("routing.pending").exists() => {
            let previous = active(runtime).ok().filter(|cfg| enabled(runtime, cfg));
            previous.as_ref().map(domains).unwrap_or_default()
        }
        Ok(None) => Default::default(),
        Err(_) => {
            eprintln!("Veyra: cannot read Auto Detect list, starting with manual rules");
            return Ok(());
        }
    };
    overlay(config, hosts)
}
pub fn persist(dir: &Path, hosts: &BTreeSet<String>) -> Result<()> {
    let prior = saved(dir)?;
    if prior.as_ref() == Some(hosts) || (prior.is_none() && hosts.is_empty()) {
        return Ok(());
    }
    super::save(
        dir,
        LIST,
        &serde_json::to_vec(hosts).map_err(|_| "auto list")?,
    )
}
fn eligible(cfg: &V, host: &str) -> bool {
    veyra::inspect::inspect(cfg, &json!({"target":host}))
        .is_ok_and(|r| r["kind"] == "default" && r["tag"] == "direct" && r["geoUnknown"] != true)
}
pub fn overlay(cfg: &mut V, mut hosts: BTreeSet<String>) -> Result<()> {
    let rules = cfg["routing"]["rules"].as_array_mut().ok_or("rules")?;
    rules.retain(|r| r["ruleTag"] != TAG);
    // Match the generated domain rules once, not once per restored host.
    if !hosts.is_empty() {
        let mut suffixes = std::collections::HashSet::new();
        for entry in rules
            .iter()
            .flat_map(|r| r["domain"].as_array().into_iter().flatten())
            .filter_map(V::as_str)
        {
            if let Some(domain) = entry.strip_prefix("domain:") {
                suffixes.insert(domain);
            } else if let Some(host) = entry.strip_prefix("full:") {
                hosts.remove(host);
            } else {
                // GeoSite and unknown matchers cannot be evaluated offline.
                return Ok(());
            }
        }
        hosts.retain(|h| {
            valid(h)
                && !suffixes.contains(h.as_str())
                && !h
                    .match_indices('.')
                    .any(|(i, _)| suffixes.contains(&h[i + 1..]))
        });
    }
    if hosts.is_empty() {
        return Ok(());
    }
    let rules = cfg["routing"]["rules"].as_array_mut().ok_or("rules")?;
    let mut route = rules
        .iter()
        .find(|r| r["inboundTag"] == json!(["local"]))
        .cloned()
        .ok_or("local")?;
    route.as_object_mut().ok_or("route")?.remove("inboundTag");
    route["ruleTag"] = json!(TAG);
    route["domain"] = json!(
        hosts
            .iter()
            .map(|h| format!("full:{h}"))
            .collect::<Vec<_>>()
    );
    rules.insert(rules.len() - 1, route);
    Ok(())
}
pub(super) fn valid(host: &str) -> bool {
    host.len() <= 253
        && host.contains('.')
        && host.rsplit('.').next().is_some_and(|s| {
            s.len() >= 2
                && s.bytes().all(|b| b.is_ascii_alphabetic())
                && !matches!(
                    s,
                    "local"
                        | "lan"
                        | "home"
                        | "arpa"
                        | "internal"
                        | "localhost"
                        | "invalid"
                        | "onion"
                        | "test"
                        | "example"
                )
        })
        && host.split('.').all(|s| {
            !s.is_empty()
                && s.len() <= 63
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}
pub fn enabled(dir: &Path, cfg: &V) -> bool {
    cfg["log"]["loglevel"] == "info" && !dir.join("trace-only").exists()
}
pub fn change(dir: &Path, r: &V) -> Result<V> {
    if let Ok(pid) = std::env::var("VEYRA_OBSERVER_PID")
        && std::fs::read_to_string(dir.join("pid")).ok() != Some(pid)
    {
        return Err("stale observer");
    }
    let mut cfg = active(dir)?;
    let old = cfg["routing"].clone();
    let mut hosts = domains(&cfg);
    let host = r["host"]
        .as_str()
        .ok_or("host")?
        .trim()
        .to_ascii_lowercase();
    if dir.join("routing.pending").exists() || !enabled(dir, &cfg) {
        return Err("busy");
    }
    let limits = super::limits::load()?;
    if r["remove"] == true {
        if !hosts.remove(&host) {
            return Err("unknown");
        }
    } else if !valid(&host)
        || hosts.len() >= limits.detected
        || !super::limits::memory_ok()
        || !eligible(&cfg, &host)
        || !hosts.insert(host.clone())
    {
        return Err("excluded");
    }
    overlay(&mut cfg, hosts)?;
    super::reload_routing(Some(&cfg), None, Some(&old))?;
    // Only successful changes, never request paths or raw Xray log lines.
    let path = dir.join("detect.events");
    let previous = std::fs::read_to_string(&path).unwrap_or_default();
    let mut lines: Vec<_> = previous.lines().take(limits.events - 1).collect();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let event = format!(
        "{} {} {}",
        now,
        if r["remove"] == true {
            "removed"
        } else {
            "added"
        },
        host
    );
    lines.insert(0, &event);
    let _ = super::save(dir, "detect.events", lines.join("\n").as_bytes());
    Ok(json!({"ok":true}))
}
fn resolve(host: &str) -> Option<Ipv4Addr> {
    if !valid(host) {
        return None;
    }
    let mut ip = None;
    for a in (host, 443).to_socket_addrs().ok()? {
        if let std::net::IpAddr::V4(v) = a.ip() {
            if !veyra::feed::public(v) {
                return None;
            }
            ip.get_or_insert(v);
        }
    }
    ip
}
// Only verified regional endpoints. A generic 403 may simply require login.
fn regional(host: &str) -> bool {
    matches!(host, "app.devin.ai" | "octavius.ai" | "sub.omniai.cc")
}
#[derive(Debug, PartialEq)]
struct Response {
    code: u16,
    unavailable: bool,
}
fn response(host: &str, raw: &str) -> Option<Response> {
    let (status, location) = raw.split_once('\n').unwrap_or((raw, ""));
    let code = status.parse().ok()?;
    // curl resolves relative Location headers. Do not retain paths, query strings or tokens.
    let unavailable = host == "octavius.ai"
        && matches!(code, 301 | 302 | 303 | 307 | 308)
        && location.split(['?', '#']).next().is_some_and(|url| {
            matches!(
                url,
                "https://octavius.ai/unavailable" | "https://octavius.ai/unavailable/"
            )
        });
    Some(Response { code, unavailable })
}
fn regional_page(host: &str, text: &str) -> Option<Response> {
    let (headers, body) = text.split_once("\r\n\r\n")?;
    let status = headers
        .lines()
        .next()?
        .strip_prefix("HTTP/")?
        .split_whitespace()
        .nth(1)?;
    let mut result = response(host, status)?;
    let mut html = false;
    for line in headers.lines().skip(1) {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        if key.eq_ignore_ascii_case("location") {
            let url = if value.starts_with('/') {
                format!("https://{host}{value}")
            } else {
                value.to_string()
            };
            result.unavailable |= response(host, &format!("{status}\n{url}"))?.unavailable;
        }
        if key.eq_ignore_ascii_case("content-type") {
            html = value.to_ascii_lowercase().starts_with("text/html");
        }
        if key.eq_ignore_ascii_case("x-error-code")
            && matches!(
                value.to_ascii_lowercase().as_str(),
                "region_unavailable" | "unsupported_country" | "geo_blocked"
            )
        {
            result.unavailable = true;
        }
    }
    if html && matches!(result.code, 200 | 403 | 451) {
        let lower = body.to_ascii_lowercase();
        for tag in ["title", "h1"] {
            let Some((_, rest)) = lower.split_once(&format!("<{tag}")) else {
                continue;
            };
            if !rest.starts_with(['>', ' ', '\n', '\t']) {
                continue;
            }
            let Some((_, heading)) = rest.split_once('>') else {
                continue;
            };
            let heading = heading
                .split('<')
                .next()?
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            result.unavailable |= [
                "unavailable in your region",
                "not available in your region",
                "unavailable in your country",
                "not available in your country",
                "недоступен в вашем регионе",
                "недоступно в вашем регионе",
            ]
            .iter()
            .any(|phrase| heading.contains(phrase));
        }
    }
    Some(result)
}
fn request(host: &str, ip: Ipv4Addr, proxy: bool) -> Option<std::result::Result<Response, i32>> {
    let mut c = Command::new("curl");
    c.args([
        "-q",
        "-4",
        "-s",
        "--max-time",
        "5",
        "--resolve",
        &format!("{host}:443:{ip}"),
    ]);
    if proxy {
        c.args(["--noproxy", "", "--socks5", "127.0.0.1:10808"]);
    } else {
        c.args(["--noproxy", "*"]);
    }
    let path = if host == "sub.omniai.cc" {
        "/register"
    } else {
        "/"
    };
    if regional(host) {
        c.args(["-i", "--compressed"]);
    } else {
        c.arg("-I");
    }
    let mut child = c
        .arg(format!("https://{host}{path}"))
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    // Bound the decoded prefix, including headers. Closing the pipe can cause curl exit 23.
    const LIMIT: u64 = 16 * 1024;
    let mut bytes = Vec::new();
    let read = child.stdout.take()?.take(LIMIT).read_to_end(&mut bytes);
    let status = child.wait().ok()?;
    read.ok()?;
    if !(status.success() || status.code() == Some(23) && bytes.len() == LIMIT as usize) {
        return Some(Err(status.code()?));
    }
    Some(Ok(regional_page(host, &String::from_utf8_lossy(&bytes))?))
}
fn probe(host: &str, ip: Ipv4Addr, proxy: bool) -> Option<bool> {
    match request(host, ip, proxy)? {
        Ok(Response {
            unavailable: true, ..
        }) => Some(false),
        Ok(Response {
            code: 200..=399, ..
        }) => Some(true),
        Ok(Response { code: 403, .. }) if host == "app.devin.ai" => Some(false),
        Ok(Response { code: 451, .. }) | Err(7 | 28 | 35 | 52 | 56) => Some(false),
        _ => None,
    }
}
pub fn compare(input: &V) -> Result<V> {
    let host = input["target"]
        .as_str()
        .ok_or("host")?
        .trim()
        .to_ascii_lowercase();
    let ip = resolve(&host).ok_or("public IPv4 required")?;
    let test = |proxy| match request(&host, ip, proxy) {
        Some(Ok(Response {
            code,
            unavailable: true,
        })) => format!("HTTP {code} · region"),
        Some(Ok(Response { code, .. })) => format!("HTTP {code}"),
        Some(Err(code)) => format!("curl {code}"),
        None => "—".into(),
    };
    Ok(json!({"comparison":{"direct":test(false),"proxy":test(true)}}))
}
#[test]
fn comparison_rejects_non_hosts() {
    for target in [
        "127.0.0.1",
        "home.lan",
        "https://example.org",
        "user@public.org",
        "public.org:123",
        "public.org/path",
    ] {
        assert!(compare(&json!({"target":target})).is_err());
    }
}
fn check(dir: &Path, host: &str) -> Option<()> {
    let cfg = active(dir).ok()?;
    if !eligible(&cfg, host)
        || domains(&cfg).len() >= super::limits::load().ok()?.detected
        || !super::limits::memory_ok()
    {
        return None;
    }
    let ip = resolve(host)?;
    if probe(host, ip, false) != Some(false)
        || probe(host, ip, true) != Some(true)
        || probe(host, ip, false) != Some(false)
    {
        return None;
    }
    let request = json!({"host":host,"remove":false});
    for _ in 0..3 {
        match super::execute("auto-change", &request) {
            Ok(_) => return Some(()),
            Err("busy") => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => return None,
        }
    }
    None
}
// Consume only connection IDs and direct HTTPS hostnames. Never store raw log lines.
fn observe(line: &str, seen: &mut BTreeMap<u32, (String, Instant)>) -> Option<String> {
    let (id, msg) = line.split_once("[Info] [")?.1.split_once("] ")?;
    let id = id.parse().ok()?;
    if let Some(h) = msg
        .strip_prefix("app/dispatcher: taking detour [direct] for [tcp:")
        .and_then(|s| s.strip_suffix(":443]"))
    {
        if seen.len() >= 256 {
            seen.clear()
        }
        let h = h.to_ascii_lowercase();
        if regional(&h) {
            return Some(h);
        }
        if valid(&h) {
            seen.insert(id, (h, Instant::now()));
        }
    } else if msg.starts_with("app/proxyman/outbound:")
        && msg.contains("proxy/freedom:")
        && (msg.contains("failed to open connection") || msg.contains("connection reset by peer"))
    {
        let (h, time) = seen.remove(&id)?;
        if time.elapsed().as_secs() < 30 {
            return Some(h);
        }
    }
    None
}
#[derive(Default)]
struct Candidates {
    queued: VecDeque<String>,
    recent: BTreeMap<String, Instant>,
    last: Option<Instant>,
}
impl Candidates {
    fn push(&mut self, host: String, now: Instant) {
        self.recent
            .retain(|_, t| now.duration_since(*t) < Duration::from_secs(300));
        if self.queued.len() < 8 && !self.recent.contains_key(&host) && !self.queued.contains(&host)
        {
            self.queued.push_back(host);
        }
    }
    fn delay(&self, now: Instant) -> Duration {
        self.last.map_or(Duration::ZERO, |last| {
            Duration::from_secs(10).saturating_sub(now.duration_since(last))
        })
    }
    fn pop(&mut self, now: Instant) -> Option<String> {
        if !self.delay(now).is_zero() {
            return None;
        }
        let host = self.queued.pop_front()?;
        self.last = Some(now);
        self.recent.insert(host.clone(), now);
        Some(host)
    }
}
#[test]
fn burst_probes_are_spaced_and_deduplicated() {
    let mut queue = Candidates::default();
    let t = Instant::now();
    queue.push("first.test".into(), t);
    assert_eq!(queue.pop(t).as_deref(), Some("first.test"));
    for host in ["first.test", "next.test", "next.test", "last.test"] {
        queue.push(host.into(), t);
    }
    assert_eq!(queue.pop(t + Duration::from_secs(9)), None);
    assert_eq!(
        queue.pop(t + Duration::from_secs(10)).as_deref(),
        Some("next.test")
    );
    assert_eq!(
        queue.pop(t + Duration::from_secs(20)).as_deref(),
        Some("last.test")
    );
    for i in 0..15 {
        queue.push(format!("host{i}.test"), t + Duration::from_secs(21));
    }
    assert_eq!(queue.queued.len(), 8);
}
pub fn watch(dir: &Path) {
    let detect = std::env::var("VEYRA_DETECT").as_deref() == Ok("1");
    let trace = if std::env::var("VEYRA_TRACE").as_deref() == Ok("1") {
        super::trace::start(dir)
    } else {
        None
    };
    let (tx, rx) = mpsc::sync_channel(4);
    std::thread::spawn(move || {
        let mut seen = BTreeMap::new();
        for line in std::io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            if let Some(recent) = &trace {
                recent.record(&line);
            }
            if detect && let Some(h) = observe(&line, &mut seen) {
                let _ = tx.try_send(h);
            }
        }
    });
    let mut candidates = Candidates::default();
    loop {
        let mut wait = Duration::from_secs(10);
        if !candidates.queued.is_empty() {
            wait = wait.min(candidates.delay(Instant::now()));
        }
        match rx.recv_timeout(wait) {
            Ok(h) => candidates.push(h, Instant::now()),
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if let Some(h) = candidates.pop(Instant::now()) {
            check(dir, &h);
        }
    }
}
pub fn attach(cmd: &mut Command, detect: bool) -> Result<()> {
    let mut reader = Command::new(std::env::current_exe().map_err(|_| "exe")?)
        .arg("watch")
        .env("VEYRA_DETECT", if detect { "1" } else { "0" })
        .env("VEYRA_OBSERVER_PID", std::process::id().to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "observer")?;
    cmd.stdout(reader.stdin.take().ok_or("pipe")?);
    Ok(())
}

#[test]
fn respect_manual_policy_and_host_boundaries() {
    for host in [
        "localhost",
        "home.lan",
        "1.1.1.1",
        "127.1",
        "host.local",
        "a..com",
        "-x.com",
        "a.com/path",
        "a.com:443",
        "a.com\n",
    ] {
        assert!(!valid(host), "{host}");
    }
    let mut cfg = json!({"routing":{"rules":[
        {"inboundTag":["local"],"balancerTag":"auto"},
        {"domain":["domain:manual.org"],"outboundTag":"direct"},
        {"domain":["domain:deny.org"],"outboundTag":"block"},
        {"network":"tcp,udp","outboundTag":"direct"}
    ]}});
    overlay(
        &mut cfg,
        ["manual.org", "sub.deny.org", "failed.org"]
            .map(String::from)
            .into(),
    )
    .unwrap();
    assert_eq!(domains(&cfg), BTreeSet::from(["failed.org".into()]));
    let mut restarted = cfg.clone();
    restarted["routing"]["rules"][0]["balancerTag"] = json!("new-pool");
    overlay(&mut restarted, domains(&cfg)).unwrap();
    assert_eq!(domains(&restarted), domains(&cfg));
    assert_eq!(restarted["routing"]["rules"][3]["balancerTag"], "new-pool");
    restarted["routing"]["rules"][1]["domain"] = json!(["domain:failed.org"]);
    overlay(&mut restarted, domains(&cfg)).unwrap();
    assert!(domains(&restarted).is_empty());
    assert!(eligible(&cfg, "sub.failed.org"));
    assert!(!eligible(&cfg, "failed.org"));
}

#[test]
fn detected_domains_are_case_insensitive() {
    let cfg = json!({"routing":{"rules":[
        {"ruleTag":TAG,"domain":["full:Example.COM","full:sub.Example.com"]}
    ]}});
    assert_eq!(
        domains(&cfg),
        BTreeSet::from(["example.com".into(), "sub.example.com".into()])
    );
}
#[test]
fn failed_direct_only() {
    let mut seen = BTreeMap::new();
    let start = "[Info] [10] app/dispatcher: taking detour [direct] for [tcp:news.example.org:443]";
    let failed = "[Info] [10] app/proxyman/outbound: proxy/freedom: failed to open connection";
    assert_eq!(
        observe(
            &start.replace("news.example.org", "app.devin.ai"),
            &mut seen
        )
        .as_deref(),
        Some("app.devin.ai")
    );
    assert!(!regional("app.devin.ai.example.org"));
    assert!(observe(start, &mut seen).is_none());
    assert!(observe(&failed.replace("[10]", "[11]"), &mut seen).is_none());
    assert_eq!(
        observe(failed, &mut seen).as_deref(),
        Some("news.example.org")
    );
    assert!(observe(failed, &mut seen).is_none());
}

#[test]
fn large_overlay_respects_manual_suffixes() {
    let mut cfg = json!({"routing":{"rules":[
        {"inboundTag":["local"],"balancerTag":"auto"},
        {"domain":["domain:direct.org"],"outboundTag":"direct"},
        {"network":"tcp,udp","outboundTag":"direct"}
    ]}});
    let mut hosts: BTreeSet<_> = (0..HOST_LIMIT).map(|i| format!("site{i}.org")).collect();
    hosts.insert("sub.direct.org".into());
    overlay(&mut cfg, hosts).unwrap();
    assert_eq!(domains(&cfg).len(), 2000);
    cfg["routing"]["rules"][1]["domain"] = json!(["geosite:youtube"]);
    let old = domains(&cfg);
    overlay(&mut cfg, old).unwrap();
    assert!(domains(&cfg).is_empty());
}

#[test]
fn regional_redirect_is_exact() {
    let redirect = "307\nhttps://octavius.ai/unavailable?ref=test";
    assert!(regional("octavius.ai"));
    assert!(response("octavius.ai", redirect).unwrap().unavailable);
    assert!(!response("other.example", redirect).unwrap().unavailable);
    for raw in [
        "204",
        "307\nhttps://octavius.ai/login",
        "307\nhttps://other.example/unavailable",
        "307\nhttps://octavius.ai/unavailable-extra",
        "200\nhttps://octavius.ai/unavailable",
    ] {
        assert!(!response("octavius.ai", raw).unwrap().unavailable);
    }
}

#[test]
fn distinguishes_regional_denial_from_generic_errors() {
    let check = |code, body| {
        regional_page(
            "sub.omniai.cc",
            &format!("HTTP/2 {code}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{body}"),
        )
        .unwrap()
        .unavailable
    };
    assert!(check(
        403,
        "<title>Service Unavailable in Your Region</title>"
    ));
    assert!(check(
        200,
        "<H1 class='warning'>Not available in your country</H1>"
    ));
    assert!(!check(
        403,
        "<title>Attention Required! | Cloudflare</title>"
    ));
    assert!(!check(
        200,
        "<title>Sign in</title><script>not available in your region</script>"
    ));
    assert!(
        regional_page(
            "octavius.ai",
            "HTTP/2 307\r\nLocation: /unavailable\r\n\r\n"
        )
        .unwrap()
        .unavailable
    );
    assert!(
        regional_page(
            "app.devin.ai",
            "HTTP/2 403\r\nX-Error-Code: REGION_UNAVAILABLE\r\n\r\n"
        )
        .unwrap()
        .unavailable
    );
}

#[test]
fn restore_after_runtime_loss() {
    let storage = std::env::temp_dir().join(format!("veyra-detected-{}", std::process::id()));
    std::fs::create_dir(&storage).unwrap();
    let runtime = storage.join("absent-runtime");
    let base = json!({"routing":{"rules":[{"inboundTag":["local"],"balancerTag":"auto"},{"network":"tcp,udp","outboundTag":"direct"}]}});
    let hosts = BTreeSet::from(["example.org".to_owned()]);
    persist(&storage, &hosts).unwrap();
    let mut restarted = base.clone();
    restore(&storage, &runtime, &mut restarted).unwrap();
    assert_eq!(domains(&restarted), hosts);
    persist(&storage, &BTreeSet::new()).unwrap();
    restore(&storage, &runtime, &mut restarted).unwrap();
    assert!(domains(&restarted).is_empty());
    std::fs::write(storage.join(LIST), b"broken").unwrap();
    restore(&storage, &runtime, &mut restarted).unwrap();
    assert_eq!(restarted, base);
    std::fs::remove_dir_all(storage).unwrap();
}
