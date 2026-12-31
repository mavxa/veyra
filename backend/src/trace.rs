// The private observer keeps only process-keyed destination hashes, never access logs.
use super::{V, flow, json};
use std::{
    collections::{BTreeMap, VecDeque},
    hash::{BuildHasher, RandomState},
    io::Read,
    os::unix::net::{UnixListener, UnixStream},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

// In diagnostic mode, ask Xray's own freedom dialer to report both socket
// endpoints under the original request ID. A proxy address alone is never
// enough to identify a SYN. Keep chains, multiplexed and custom dials intact.
const DIALER: &str = "trace-egress";
pub fn instrumented(cfg: &V) -> bool {
    cfg["outbounds"]
        .as_array()
        .is_some_and(|outs| outs.iter().any(|o| o["tag"] == DIALER))
}

pub fn instrument(cfg: &mut V) {
    if instrumented(cfg) {
        return;
    }
    let Some(outbounds) = cfg["outbounds"].as_array_mut() else {
        return;
    };
    for out in outbounds.iter_mut() {
        let stream = &out["streamSettings"];
        if out["tag"].as_str().is_some_and(|s| s.starts_with("node-"))
            && matches!(
                out["protocol"].as_str(),
                Some("shadowsocks" | "http" | "socks" | "vmess" | "vless" | "trojan")
            )
            && matches!(
                stream["network"].as_str(),
                None | Some("tcp" | "httpupgrade" | "ws")
            )
            && stream["security"] != "reality"
            && out["settings"]["flow"].as_str().is_none_or(str::is_empty)
            && out["mux"].is_null()
            && stream["sockopt"].is_null()
            && stream["finalmask"].is_null()
        {
            out["streamSettings"]["sockopt"]["dialerProxy"] = json!(DIALER);
        }
    }
    outbounds.push(json!({"tag":DIALER,"protocol":"freedom"}));
}

#[derive(PartialEq)]
enum Dial {
    None,
    Redirected(u64),
    Consumed,
}

struct Event {
    host: u64,
    source: Option<u64>,
    at: Instant,
    id: u32,
    udp: bool,
    port: u16,
    tag: String,
    policy: Option<String>,
    reserve: bool,
    dial: Dial,
    flow: Option<u64>,
    socket: Option<(String, flow::Socket)>,
}

struct Syn {
    at: Instant,
    flow: u64,
    device: String,
}

#[derive(Default)]
pub struct Recent {
    key: RandomState,
    syns: Mutex<VecDeque<Syn>>,
    sources: Mutex<BTreeMap<u32, (Instant, u64)>>,
    entries: Mutex<VecDeque<Event>>,
}

impl Recent {
    fn hash(&self, host: &str) -> u64 {
        let host = host.trim().trim_end_matches('.').trim_matches(['[', ']']);
        let normalized = host
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.to_string())
            .unwrap_or_else(|_| host.to_ascii_lowercase());
        self.key.hash_one(normalized)
    }

    fn observe(&self, pair: flow::Pair, device: String) {
        if let Ok(mut syns) = self.syns.lock() {
            if syns.len() == 256 {
                syns.pop_front();
            }
            syns.push_back(Syn {
                at: Instant::now(),
                flow: self.key.hash_one(pair),
                device,
            });
        }
    }

    fn dial(&self, id: u32, redirect: bool, line: &str) -> Option<()> {
        let mut entries = self.entries.lock().ok()?;
        let mut matches = entries
            .iter_mut()
            .rev()
            .filter(|e| e.id == id && e.at.elapsed().as_secs() < 60);
        let e = matches.next()?;
        if matches.next().is_some() || e.udp {
            return None;
        }
        let proxy = e.tag.starts_with("node-");
        if redirect {
            if proxy {
                e.dial = if e.dial == Dial::None {
                    Dial::Redirected(self.key.hash_one(line))
                } else {
                    Dial::Consumed
                };
                e.flow = None;
            }
            return None;
        }
        // A redirect can authorize exactly one open. Even an unreadable
        // second open or a retry makes the first association ambiguous.
        let redirect = if proxy {
            e.flow = None;
            std::mem::replace(&mut e.dial, Dial::Consumed)
        } else {
            Dial::None
        };
        let (target, endpoints) = line.split_once(", local endpoint ")?;
        let (local, remote) = endpoints.split_once(", remote endpoint ")?;
        let pair: flow::Pair = (local.parse().ok()?, remote.parse().ok()?);
        let hash = self.key.hash_one(pair);
        if proxy {
            // Both log lines must name the same dial target. If it was an
            // IP literal it must also match the actual remote address.
            let (host, port) = target.rsplit_once(':')?;
            if redirect != Dial::Redirected(self.key.hash_one(target))
                || port.parse::<u16>().ok()? != pair.1.port()
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip != pair.1.ip())
            {
                return None;
            }
            // An outer tunnel is never eligible for a selective reset.
            e.flow = Some(hash);
            return Some(());
        }
        if e.port != pair.1.port()
            || e.flow.is_some()
            || !(e.tag == "direct" || e.tag.starts_with("iface-"))
        {
            return None;
        }
        e.flow = Some(hash);
        let index = if let Some(name) = e.tag.strip_prefix("iface-") {
            let name = std::ffi::CString::new(name).ok()?;
            // SAFETY: validated NUL-terminated device name.
            unsafe { libc::if_nametoindex(name.as_ptr()) }
        } else {
            0
        };
        if let Some(socket) = flow::Socket::identify(pair, index) {
            let token = format!("{:016x}", self.key.hash_one((hash, id, e.at)));
            e.socket = Some((token, socket));
        }
        Some(())
    }

    fn reset(&self, token: &str) -> Option<()> {
        let pid = std::env::var("VEYRA_OBSERVER_PID").ok()?.parse().ok()?;
        let mut entries = self.entries.lock().ok()?;
        let mut matches = entries.iter_mut().filter(|e| {
            e.at.elapsed().as_secs() < 60 && e.socket.as_ref().is_some_and(|(key, _)| key == token)
        });
        let entry = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        let (_, socket) = entry.socket.take()?;
        drop(entries);
        socket.reset(pid)
    }

    pub fn record(&self, line: &str) -> Option<()> {
        let (id, msg) = line.split_once("[Info] [")?.1.split_once("] ")?;
        let id = id.parse::<u32>().ok()?;
        if let Some(addr) = msg.strip_prefix("proxy/dokodemo: received request for ") {
            let mut sources = self.sources.lock().ok()?;
            sources.remove(&id);
            let ip = addr.parse::<std::net::SocketAddr>().ok()?.ip();
            if sources.len() >= 256 {
                sources.clear();
            }
            sources.insert(id, (Instant::now(), self.hash(&ip.to_string())));
            return None;
        }
        if let Some((target, DIALER)) = msg
            .strip_prefix("transport/internet: redirecting request tcp:")
            .and_then(|s| s.rsplit_once(" to "))
        {
            return self.dial(id, true, target);
        }
        if let Some(line) = msg.strip_prefix("proxy/freedom: connection opened to tcp:") {
            return self.dial(id, false, line);
        }
        let rest = msg.strip_prefix("app/dispatcher: ")?;
        let (policy, rest) = if let Some(hit) = rest.strip_prefix("Hit route rule: [") {
            let (label, rest) = hit.rsplit_once("] so taking detour [")?;
            let policy = label.rsplit_once(" · ").and_then(|(name, kind)| {
                (matches!(kind, "domain" | "source" | "ip")
                    && !name.is_empty()
                    && name.len() <= 256
                    && !name.chars().any(char::is_control))
                .then(|| name.to_owned())
            });
            (policy, rest)
        } else {
            (None, rest.strip_prefix("taking detour [")?)
        };
        let source = self
            .sources
            .lock()
            .ok()?
            .remove(&id)
            .filter(|(at, _)| at.elapsed() < Duration::from_secs(10))
            .map(|(_, key)| key);
        let (tag, dest) = rest.split_once("] for [")?;
        let reserve = tag
            .strip_prefix("reserve-")
            .is_some_and(|s| s.parse::<u8>().is_ok_and(|n| n < 32));
        if !reserve
            && !matches!(tag, "direct" | "block")
            && !tag
                .strip_prefix("node-")
                .is_some_and(|s| s.len() == 24 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            && !tag.strip_prefix("iface-").is_some_and(|s| {
                (1..=15).contains(&s.len())
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            })
        {
            return None;
        }
        let (network, addr) = dest.strip_suffix(']')?.split_once(':')?;
        let (host, port) = addr.rsplit_once(':')?;
        let event = Event {
            id,
            source,
            host: self.hash(host),
            at: Instant::now(),
            udp: match network {
                "udp" => true,
                "tcp" => false,
                _ => return None,
            },
            port: port.parse().ok()?,
            tag: tag.into(),
            policy,
            reserve,
            dial: Dial::None,
            flow: None,
            socket: None,
        };
        let mut entries = self.entries.lock().ok()?;
        // Xray loops reserve traffic back through the dispatcher with the
        // original request ID, but sometimes the second target is a raw IP.
        if !reserve
            && event.policy.is_none()
            && let Some(first) = entries
                .iter_mut()
                .rev()
                .take_while(|e| e.at.elapsed() < Duration::from_secs(2))
                .find(|e| {
                    e.id == id
                        && e.udp == event.udp
                        && e.port == event.port
                        && e.tag.starts_with("reserve-")
                })
        {
            first.tag = event.tag;
            return Some(());
        }
        // Dispatcher IDs can be reused. Invalidate prior evidence before
        // adding a second event; dial() ignores non-unique IDs.
        for prior in entries.iter_mut().filter(|prior| prior.id == id) {
            prior.flow = None;
            prior.socket = None;
            prior.dial = Dial::Consumed;
        }
        if entries.len() == 256 {
            entries.pop_front();
        }
        entries.push_back(event);
        Some(())
    }

    fn lookup(&self, host: &str, device: &str) -> V {
        let history = host.is_empty() && device.is_empty();
        let source = (!device.trim().is_empty()).then(|| self.hash(device));
        let key = self.hash(host);
        let Ok(entries) = self.entries.lock() else {
            return V::Null;
        };
        let Ok(syns) = self.syns.lock() else {
            return V::Null;
        };
        V::Array(
            entries
                .iter()
                .rev()
                .take_while(|e| e.at.elapsed().as_secs() < 60)
                .filter(|e| {
                    if history {
                        e.policy.is_some()
                    } else {
                        e.host == key && (source.is_none() || source == e.source)
                    }
                })
                .take(if history { 32 } else { 8 })
                .map(|e| {
                    let device = e.flow.and_then(|hash| {
                        // A reused tuple with overlapping observation windows
                        // cannot identify a single request, even on one NIC.
                        if entries.iter().any(|other| {
                            other.id != e.id && other.flow == Some(hash)
                                && other.at.max(e.at).duration_since(other.at.min(e.at)) < Duration::from_secs(10)
                        }) {
                            return None;
                        }
                        let mut devices = syns.iter()
                            .filter(|s| s.flow == hash && s.at >= e.at
                                && s.at.duration_since(e.at) < Duration::from_secs(10))
                            .map(|s| &s.device);
                        let first = devices.next()?;
                        devices.all(|d| d == first).then_some(first)
                    });
                    let token = if history { None } else { e.socket.as_ref().map(|(key, _)| key) };
                    json!({
                        "egress":device,"resetToken":token,
                        "reserve":e.reserve,"policy":e.policy,"id":e.id,"age":e.at.elapsed().as_secs(),"tag":e.tag,
                        "network":if e.udp {"UDP"} else {"TCP"},"port":e.port
                    })
                })
                .collect(),
        )
    }
}

const WAIT: Duration = Duration::from_millis(250);
pub fn start(dir: &Path) -> Option<Arc<Recent>> {
    let listener = UnixListener::bind(dir.join("trace.sock")).ok()?;
    let recent = Arc::new(Recent::default());
    if let Some(fd) = flow::monitor() {
        let worker = recent.clone();
        std::thread::spawn(move || flow::observe(fd, |pair, name| worker.observe(pair, name)));
    }
    let reader = recent.clone();
    std::thread::spawn(move || {
        for mut socket in listener.incoming().map_while(std::result::Result::ok) {
            if socket.set_read_timeout(Some(WAIT)).is_err()
                || socket.set_write_timeout(Some(WAIT)).is_err()
            {
                continue;
            }
            if let Ok(request) = serde_json::from_reader::<_, V>((&socket).take(512)) {
                let reply = if let Some(token) = request["reset"].as_str() {
                    json!({"reset":reader.reset(token).is_some()})
                } else if let (Some(host), Some(device)) =
                    (request[0].as_str(), request[1].as_str())
                {
                    reader.lookup(host, device)
                } else {
                    V::Null
                };
                let _ = serde_json::to_writer(&mut socket, &reply);
            }
        }
    });
    Some(recent)
}

pub fn lookup(dir: &Path, host: &str, device: &str) -> Option<V> {
    query(dir, &json!([host, device]))
}

pub fn reset(dir: &Path, req: &V) -> super::Result<V> {
    let token = req["token"]
        .as_str()
        .filter(|s| s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("token")?;
    if req["confirm"] != true || super::metrics::read(dir)["running"] != true {
        return Err("inactive");
    }
    query(dir, &json!({"reset":token}))
        .filter(|r| r["reset"] == true)
        .ok_or("reset unavailable")
}

fn query(dir: &Path, req: &V) -> Option<V> {
    let socket = UnixStream::connect(dir.join("trace.sock")).ok()?;
    socket.set_read_timeout(Some(WAIT)).ok()?;
    socket.set_write_timeout(Some(WAIT)).ok()?;
    serde_json::to_writer(&socket, req).ok()?;
    socket.shutdown(std::net::Shutdown::Write).ok()?;
    serde_json::from_reader(socket.take(32768)).ok()
}

#[test]
fn bounded_exact_and_redacted() {
    let recent = Recent::default();
    for i in 0..300 {
        recent
            .record(&format!(
                "[Info] [{i}] app/dispatcher: taking detour [iface-wg0] for [udp:Test.example:443]"
            ))
            .unwrap();
    }
    assert_eq!(recent.entries.lock().unwrap().len(), 256);
    let rows = recent.lookup("test.example.", "");
    assert_eq!(rows.as_array().unwrap().len(), 8);
    assert_eq!(rows[0]["id"], 299);
    assert!(!rows.to_string().contains("example"));
    assert_eq!(recent.lookup("sub.test.example", ""), json!([]));
    assert!(
        recent
            .record("[Info] [2] app/dispatcher: taking detour [secret] for [tcp:x:80]")
            .is_none()
    );
    recent
        .record("[Info] [3] app/dispatcher: taking detour [direct] for [tcp:[2001:db8::1]:80]")
        .unwrap();
    assert_eq!(recent.lookup("2001:db8:0::1", "")[0]["tag"], "direct");
    recent.entries.lock().unwrap().back_mut().unwrap().at -= Duration::from_secs(60);
    assert_eq!(recent.lookup("2001:db8::1", ""), json!([]));
}

#[test]
fn filter_interleaved_sources() {
    let r = Recent::default();
    for (id, source) in [(1, "10.0.0.1:123"), (2, "[fd00::2]:456")] {
        r.record(&format!(
            "[Info] [{id}] proxy/dokodemo: received request for {source}"
        ));
    }
    r.record("[Info] [2] app/dispatcher: sniffed domain: test.example");
    for id in [2, 1, 3] {
        r.record(&format!(
            "[Info] [{id}] app/dispatcher: taking detour [direct] for [tcp:test.example:443]"
        ))
        .unwrap();
    }
    assert_eq!(r.lookup("test.example", "").as_array().unwrap().len(), 3);
    for (ip, id) in [("10.0.0.1", 1), ("fd00::2", 2)] {
        let rows = r.lookup("test.example", ip);
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["id"], id);
        assert!(!rows.to_string().contains(ip));
    }
    assert_eq!(r.lookup("test.example", "10.0.0.4"), json!([]));
}

#[test]
fn named_decisions_keep_order_without_destinations() {
    let r = Recent::default();
    for id in 0..40 {
        r.record(&format!("[Info] [{id}] app/dispatcher: Hit route rule: [Media · domain] so taking detour [node-{id:024x}] for [tcp:test.example:443]")).unwrap();
    }
    let rows = r.lookup("", "");
    assert_eq!(rows.as_array().unwrap().len(), 32);
    assert_eq!(rows[0]["policy"], "Media");
    assert_eq!(rows[0]["id"], 39);
    assert!(!rows.to_string().contains("test.example"));
    assert_eq!(r.lookup("test.example", "").as_array().unwrap().len(), 8);
}

#[test]
fn reserve_reentry_keeps_original_client_and_name() {
    let r = Recent::default();
    r.record("[Info] [42] proxy/dokodemo: received request for 10.0.0.1:123");
    r.record("[Info] [42] app/dispatcher: Hit route rule: [Media · domain] so taking detour [reserve-1] for [tcp:test.example:443]").unwrap();
    r.record("[Info] [43] app/dispatcher: taking detour [direct] for [tcp:192.0.2.3:443]")
        .unwrap();
    r.record("[Info] [42] app/dispatcher: taking detour [block] for [tcp:192.0.2.3:443]")
        .unwrap();
    let rows = r.lookup("test.example", "10.0.0.1");
    assert_eq!(rows[0]["tag"], "block");
    assert_eq!(rows[0]["reserve"], true);
    assert_eq!(r.lookup("", "").as_array().unwrap().len(), 1);
}

#[test]
fn instrument_plain_nodes_only() {
    let mut cfg = json!({"outbounds":[
        {"tag":"node-a","protocol":"shadowsocks"},
        {"tag":"node-b","protocol":"vmess","mux":{"enabled":true}},
        {"tag":"node-c","protocol":"vless","streamSettings":{"network":"xhttp"}},
        {"tag":"node-d","protocol":"vless","settings":{"flow":"xtls-rprx-vision"}},
        {"tag":"node-e","protocol":"trojan","streamSettings":{"sockopt":{"dialerProxy":"hop-abc"}}},
        {"tag":"node-f","protocol":"vless","streamSettings":{"finalmask":{"tcp":[{}]}}},
        {"tag":"node-g","protocol":"vless","streamSettings":{"network":"tcp","security":"reality"}},
        {"tag":"hop-abc","protocol":"socks"},
        {"tag":"direct","protocol":"freedom"},
    ]});
    let original = cfg.clone();
    instrument(&mut cfg);
    instrument(&mut cfg);
    assert!(instrumented(&cfg));
    let outs = cfg["outbounds"].as_array().unwrap();
    assert_eq!(outs[0]["streamSettings"]["sockopt"]["dialerProxy"], DIALER);
    assert_eq!(&outs[1..9], &original["outbounds"].as_array().unwrap()[1..]);
    assert_eq!(outs.len(), 10);
}

#[test]
fn proxy_dials_require_exact_unambiguous_syn_without_reset() {
    let r = Recent::default();
    let request = |id: u32| {
        format!(
            "[Info] [{id}] app/dispatcher: taking detour [node-{id:024x}] for [tcp:host{id}.example:443]"
        )
    };
    let redirect = |id: u32| {
        format!(
            "[Info] [{id}] transport/internet: redirecting request tcp:proxy.example:9443 to trace-egress"
        )
    };
    let open = |id: u32, port: u16| {
        format!(
            "[Info] [{id}] proxy/freedom: connection opened to tcp:proxy.example:9443, local endpoint 10.0.0.1:{port}, remote endpoint 192.0.2.1:9443"
        )
    };
    let syn = |port: u16, device: &str| {
        r.observe(
            (
                format!("10.0.0.1:{port}").parse().unwrap(),
                "192.0.2.1:9443".parse().unwrap(),
            ),
            device.to_string(),
        )
    };
    for id in 1..=5 {
        r.record(&request(id));
    }
    for id in 1..=4 {
        r.record(&redirect(id));
    }
    syn(12345, "uplink");
    syn(12346, "alt");
    r.record(&open(2, 12346));
    r.record(&open(1, 12345));
    r.record(&open(3, 12347));
    r.record(&open(4, 12345).replace("proxy.example", "unrelated.example"));
    r.record(&open(5, 12345));
    let entry = |id: u32| r.lookup(&format!("host{id}.example"), "")[0].clone();
    assert_eq!(entry(1)["egress"], "uplink");
    assert_eq!(entry(2)["egress"], "alt");
    assert!(entry(1)["resetToken"].is_null());
    assert!(!entry(1).to_string().contains("192.0.2.1"));
    for id in 3..=5 {
        assert!(entry(id)["egress"].is_null());
    }
    r.record(&request(6));
    r.record(&redirect(6).replace("proxy.example", "192.0.2.99"));
    r.record(&open(6, 12345).replace("proxy.example", "192.0.2.99"));
    assert!(entry(6)["egress"].is_null());
    r.record(&request(7));
    r.record(&redirect(7));
    syn(12349, "alt");
    r.record(&open(7, 12349));
    assert_eq!(entry(7)["egress"], "alt");
    r.record(&request(7));
    assert!(
        r.lookup("host7.example", "")
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["egress"].is_null())
    );
    r.record(&request(8).replace("tcp:", "udp:"));
    r.record(&redirect(8));
    r.record(&open(8, 12345));
    assert!(entry(8)["egress"].is_null());
    for id in [9, 10] {
        r.record(&request(id));
        r.record(&redirect(id));
    }
    syn(12351, "uplink");
    for id in [9, 10] {
        r.record(&open(id, 12351));
    }
    assert!(entry(9)["egress"].is_null());
    assert!(entry(10)["egress"].is_null());
    syn(12345, "second");
    r.record(&redirect(2));
    r.record(&open(2, 12346));
    assert!(entry(1)["egress"].is_null());
    assert!(entry(2)["egress"].is_null());
}
