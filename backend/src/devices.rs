use super::{Result, fs, save};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::Path;

type Totals = BTreeMap<String, u64>;
#[derive(Default, Deserialize, Serialize)]
struct History {
    last: BTreeMap<u64, (String, u64)>,
    hours: BTreeMap<u64, Totals>,
    totals: Totals,
    #[serde(default)]
    current: Totals,
    #[serde(default)]
    week: Totals,
    updated: u64,
    partial: bool,
}

impl History {
    fn record(&mut self, now: u64, leases: &str, flows: impl BufRead) -> Result<()> {
        let hour = now / 3600;
        self.hours.retain(|h, _| *h <= hour && hour - h < 168);
        let owners: BTreeMap<_, _> = leases
            .lines()
            .filter_map(|line| {
                let mut fields = line.split_whitespace();
                let expiry = fields.next()?.parse::<u64>().ok()?;
                let mac = fields.next()?;
                let ip = fields.next()?;
                (mac.len() == 17
                    && mac.split(':').count() == 6
                    && mac
                        .split(':')
                        .all(|s| s.len() == 2 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                    && (expiry == 0 || expiry > now)
                    && ip.parse::<std::net::Ipv4Addr>().is_ok())
                .then(|| (ip, mac.to_ascii_lowercase()))
            })
            .take(256)
            .collect();
        let mut next = BTreeMap::new();
        let mut delta = Totals::new();
        for line in flows.lines() {
            let line = line.map_err(|_| "conntrack")?;
            let mut fields = line.split_ascii_whitespace();
            if fields.next() != Some("ipv4") {
                continue;
            }
            let Some(proto @ ("tcp" | "udp")) = fields.nth(1) else {
                continue;
            };
            let Some(src) = fields.find_map(|s| s.strip_prefix("src=")) else {
                continue;
            };
            let Some(mac) = owners.get(src) else { continue };
            let (Some(dst), Some(sport), Some(dport)) =
                (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            if !dst.starts_with("dst=")
                || !sport.starts_with("sport=")
                || !dport.starts_with("dport=")
            {
                continue;
            }
            let mut bytes = fields.filter_map(|s| s.strip_prefix("bytes=")?.parse::<u64>().ok());
            let (Some(up), Some(down)) = (bytes.next(), bytes.next()) else {
                continue;
            };
            // Keep only a flow fingerprint in tmpfs, never destination addresses or ports.
            let mut key = DefaultHasher::new();
            (proto, src, dst, sport, dport).hash(&mut key);
            let id = key.finish();
            let total = up.saturating_add(down);
            if next.len() >= 4096 {
                // Skipping the snapshot preserves the previous baseline on overload.
                self.partial = true;
                return Ok(());
            }
            if next.insert(id, (mac.clone(), total)).is_some() {
                continue;
            }
            let increase = match self.last.get(&id) {
                Some((old, _)) if old != mac => 0,
                Some((_, prev)) => total.checked_sub(*prev).unwrap_or(total),
                None => total,
            };
            let entry = delta.entry(mac.clone()).or_default();
            *entry = entry.saturating_add(increase);
        }
        self.last = next;
        self.updated = now;
        let bucket = self.hours.entry(hour).or_default();
        for (mac, bytes) in delta {
            if bucket.len() >= 256 && !bucket.contains_key(&mac) {
                self.partial = true;
                continue;
            }
            let value = bucket.entry(mac).or_default();
            *value = value.saturating_add(bytes);
        }
        // Bound serialized history and discard complete old buckets on overload.
        let mut size = self.hours.values().map(Totals::len).sum::<usize>();
        while size > 16384 {
            size -= self.hours.pop_first().ok_or("devices")?.1.len();
            self.partial = true;
        }
        let known = owners.values().collect::<std::collections::BTreeSet<_>>();
        self.totals.clear();
        self.current.clear();
        self.week.clear();
        for (&at, bucket) in &self.hours {
            for (mac, &bytes) in bucket {
                if !known.contains(mac) {
                    continue;
                }
                let sum = self.week.entry(mac.clone()).or_default();
                *sum = sum.saturating_add(bytes);
                if hour - at < 24 {
                    let sum = self.totals.entry(mac.clone()).or_default();
                    *sum = sum.saturating_add(bytes);
                }
                if at == hour {
                    self.current.insert(mac.clone(), bytes);
                }
            }
        }
        Ok(())
    }
}

pub fn sample(dir: &Path, now: u64, archive: Option<&super::archive::Archive>) -> Result<()> {
    let path = dir.join("devices.json");
    let mut state: History = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "devices")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => History::default(),
        Err(_) => return Err("devices"),
    };
    if now.saturating_sub(state.updated) < 30 {
        return Ok(());
    }
    let leases = fs::read_to_string("/tmp/dhcp.leases").map_err(|_| "leases")?;
    let flows = fs::File::open("/proc/net/nf_conntrack").map_err(|_| "conntrack")?;
    if let Some(usb) = archive {
        usb.merge(
            dir,
            "veyra-clients.json",
            &mut state.hours,
            now / 3600,
            (168, 256),
            |s| {
                s.len() == 17
                    && s.split(':').count() == 6
                    && s.split(':')
                        .all(|part| part.len() == 2 && part.bytes().all(|c| c.is_ascii_hexdigit()))
            },
        );
    }
    state.record(now, &leases, BufReader::new(flows))?;
    save(
        dir,
        "devices.json",
        &serde_json::to_vec(&state).map_err(|_| "encode")?,
    )?;
    if let Some(usb) = archive {
        usb.store("veyra-clients.json", now, || {
            serde_json::to_vec(&state.hours)
        });
    }
    Ok(())
}

#[test]
fn closed_flows_and_lease_changes() {
    let mut h = History::default();
    let lease = "0 00:11:22:33:44:55 192.168.1.2 name";
    let mac = "00:11:22:33:44:55";
    let flow = "ipv4 2 tcp 6 80 ESTABLISHED src=192.168.1.2 dst=203.0.113.1 sport=1000 dport=443 packets=1 bytes=30 src=203.0.113.1 bytes=20\n";
    for (time, text, want) in [
        (1, flow.to_owned(), 50),
        (2, flow.replace("=30", "=45"), 65),
        (3, String::new(), 65),
        (4, flow.to_owned(), 115),
    ] {
        h.record(time, lease, text.as_bytes()).unwrap();
        assert_eq!(h.totals[mac], want);
    }
    let raw = serde_json::to_string(&h).unwrap();
    assert!(!raw.contains("203.0.113.1"));
    h = serde_json::from_str(&raw).unwrap();
    h.record(5, &lease.replace("55", "66"), flow.as_bytes())
        .unwrap();
    assert_eq!(h.totals["00:11:22:33:44:66"], 0);
    h.record(86400, lease, &b""[..]).unwrap();
    assert!(h.totals.is_empty());
    assert!(h.current.is_empty());
    assert_eq!(h.week[mac], 115);
    h.record(86401, lease, flow.as_bytes()).unwrap();
    assert_eq!((h.current[mac], h.totals[mac], h.week[mac]), (50, 50, 165));
    h.record(168 * 3600, lease, &b""[..]).unwrap();
    assert_eq!(h.week[mac], 50);
    h.record(192 * 3600, lease, &b""[..]).unwrap();
    assert!(h.week.is_empty());
}

#[test]
fn enforce_client_history_budget() {
    let mut h = History::default();
    for hour in 0..100 {
        h.hours.insert(
            hour,
            (0..256)
                .map(|n| (format!("00:11:22:33:44:{n:02x}"), 1))
                .collect(),
        );
    }
    h.record(100 * 3600, "", &b""[..]).unwrap();
    assert!(h.partial);
    assert_eq!(h.hours.values().map(Totals::len).sum::<usize>(), 16384);
    assert!(h.hours.contains_key(&99));
}
