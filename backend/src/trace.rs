// The private observer keeps only process-keyed destination hashes, never access logs.
use super::{V, json};
use std::{
    collections::VecDeque,
    hash::{BuildHasher, RandomState},
    io::{Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

struct Event {
    host: u64,
    at: Instant,
    id: u32,
    udp: bool,
    port: u16,
    tag: String,
}

#[derive(Default)]
pub struct Recent {
    key: RandomState,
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
        let (id, rest) = line
            .split_once("[Info] [")?
            .1
            .split_once("] app/dispatcher: ")?;
        let rest = if rest.starts_with("Hit route rule: [") {
            rest.rsplit_once("] so taking detour [")?.1
        } else {
            rest.strip_prefix("taking detour [")?
        };
        let (tag, dest) = rest.split_once("] for [")?;
        if !matches!(tag, "direct" | "block")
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
            id: id.parse().ok()?,
            host: self.hash(host),
            at: Instant::now(),
            udp: match network {
                "udp" => true,
                "tcp" => false,
                _ => return None,
            },
            port: port.parse().ok()?,
            tag: tag.into(),
        };
        let mut entries = self.entries.lock().ok()?;
        if entries.len() == 256 {
            entries.pop_front();
        }
        entries.push_back(event);
        Some(())
    }

    fn lookup(&self, host: &str) -> V {
        let key = self.hash(host);
        let Ok(entries) = self.entries.lock() else {
            return V::Null;
        };
        V::Array(
            entries
                .iter()
                .rev()
                .take_while(|e| e.at.elapsed().as_secs() < 60)
                .filter(|e| e.host == key)
                .take(8)
                .map(|e| {
                    json!({
                        "id":e.id,"age":e.at.elapsed().as_secs(),"tag":e.tag,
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
            let mut query = String::new();
            if (&socket).take(256).read_to_string(&mut query).is_ok() {
                let _ = serde_json::to_writer(&mut socket, &reader.lookup(&query));
            }
        }
    });
    Some(recent)
}

pub fn lookup(dir: &Path, host: &str) -> Option<V> {
    let mut socket = UnixStream::connect(dir.join("trace.sock")).ok()?;
    socket.set_read_timeout(Some(WAIT)).ok()?;
    socket.set_write_timeout(Some(WAIT)).ok()?;
    socket.write_all(host.as_bytes()).ok()?;
    socket.shutdown(std::net::Shutdown::Write).ok()?;
    serde_json::from_reader(socket.take(4096)).ok()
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
    let rows = recent.lookup("test.example.");
    assert_eq!(rows.as_array().unwrap().len(), 8);
    assert_eq!(rows[0]["id"], 299);
    assert!(!rows.to_string().contains("example"));
    assert_eq!(recent.lookup("sub.test.example"), json!([]));
    assert!(
        recent
            .record("[Info] [2] app/dispatcher: taking detour [secret] for [tcp:x:80]")
            .is_none()
    );
    recent
        .record("[Info] [3] app/dispatcher: taking detour [direct] for [tcp:[2001:db8::1]:80]")
        .unwrap();
    assert_eq!(recent.lookup("2001:db8:0::1")[0]["tag"], "direct");
    recent.entries.lock().unwrap().back_mut().unwrap().at -= Duration::from_secs(60);
    assert_eq!(recent.lookup("2001:db8::1"), json!([]));
}
