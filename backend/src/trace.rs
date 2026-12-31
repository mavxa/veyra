// The private observer keeps only process-keyed destination hashes, never access logs.
use super::{V, json};
use std::{
    collections::{BTreeMap, VecDeque},
    hash::{BuildHasher, RandomState},
    io::Read,
    os::unix::net::{UnixListener, UnixStream},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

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
}

#[derive(Default)]
pub struct Recent {
    key: RandomState,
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
                    json!({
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
    let reader = recent.clone();
    std::thread::spawn(move || {
        for mut socket in listener.incoming().map_while(std::result::Result::ok) {
            if socket.set_read_timeout(Some(WAIT)).is_err()
                || socket.set_write_timeout(Some(WAIT)).is_err()
            {
                continue;
            }
            if let Ok((host, device)) =
                serde_json::from_reader::<_, (String, String)>((&socket).take(512))
            {
                let _ = serde_json::to_writer(&mut socket, &reader.lookup(&host, &device));
            }
        }
    });
    Some(recent)
}

pub fn lookup(dir: &Path, host: &str, device: &str) -> Option<V> {
    let socket = UnixStream::connect(dir.join("trace.sock")).ok()?;
    socket.set_read_timeout(Some(WAIT)).ok()?;
    socket.set_write_timeout(Some(WAIT)).ok()?;
    serde_json::to_writer(&socket, &(host, device)).ok()?;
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
