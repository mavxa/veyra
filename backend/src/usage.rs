use super::{Result, V, fs, json, save, xray};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

type Counters = BTreeMap<String, [u64; 2]>;
#[derive(Default, Serialize, Deserialize)]
struct Usage {
    pid: u32,
    last: Counters,
    hours: BTreeMap<u64, Counters>,
    truncated: bool,
}
impl Usage {
    fn record(&mut self, hour: u64, pid: u32, next: Counters) {
        self.hours.retain(|h, _| *h <= hour && hour - h < 168);
        let bucket = self.hours.entry(hour).or_default();
        for (id, counts) in &next {
            let last = if self.pid == pid {
                self.last.get(id).copied().unwrap_or_default()
            } else {
                [0; 2]
            };
            for i in 0..2 {
                let delta = counts[i].checked_sub(last[i]).unwrap_or(counts[i]);
                if delta > 0 {
                    let value = &mut bucket.entry(id.clone()).or_default()[i];
                    *value = value.saturating_add(delta);
                }
            }
        }
        self.last = next;
        self.pid = pid;
        let mut size = self.hours.values().map(Counters::len).sum::<usize>();
        while size > 16384 {
            size -= self.hours.pop_first().unwrap().1.len();
            self.truncated = true;
        }
    }
    fn hourly(&self) -> BTreeMap<u64, [u64; 2]> {
        self.hours
            .iter()
            .map(|(&h, b)| {
                (
                    h,
                    b.values().fold([0u64; 2], |a, v| {
                        [a[0].saturating_add(v[0]), a[1].saturating_add(v[1])]
                    }),
                )
            })
            .collect()
    }
    fn totals(&self, hour: u64, period: u64) -> Counters {
        let mut totals = Counters::new();
        for (_, bucket) in self.hours.range(hour.saturating_sub(period - 1)..=hour) {
            for (id, counts) in bucket {
                let sum = totals.entry(id.clone()).or_default();
                for i in 0..2 {
                    sum[i] = sum[i].saturating_add(counts[i]);
                }
            }
        }
        totals
    }
}

pub fn sample(now: u64) -> Result<V> {
    let dir = std::path::PathBuf::from(
        std::env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()),
    );
    let pid = fs::read_to_string(dir.join("pid"))
        .map_err(|_| "inactive")?
        .trim()
        .parse::<u32>()
        .map_err(|_| "inactive")?;
    if !fs::read_to_string(format!("/proc/{pid}/comm")).is_ok_and(|s| s.trim() == "xray")
        || !dir.join("usage.enabled").exists()
    {
        return Err("inactive");
    }
    // Conntrack accounting is optional and independent of Xray stats.
    let archive =
        if now >= 1_700_000_000 && fs::read(dir.join("usage.enabled")).is_ok_and(|v| v == b"usb") {
            super::archive::Archive::open()
        } else {
            None
        };
    let _ = super::devices::sample(&dir, now, archive.as_ref());
    let output = xray()
        .args([
            "api",
            "statsquery",
            "-s",
            "127.0.0.1:10990",
            "-t",
            "2",
            "-pattern",
            "outbound>>>node-",
        ])
        .output()
        .map_err(|_| "stats")?;
    if !output.status.success() {
        return Err("stats");
    }
    let report: V = serde_json::from_slice(&output.stdout).map_err(|_| "stats")?;
    let mut counters = Counters::new();
    for stat in report["stat"].as_array().ok_or("stats")? {
        let Some((id, direction)) = stat["name"]
            .as_str()
            .and_then(|s| s.strip_prefix("outbound>>>node-"))
            .and_then(|s| s.split_once(">>>traffic>>>"))
        else {
            continue;
        };
        if id.len() != 24
            || !id.bytes().all(|c| c.is_ascii_hexdigit())
            || !matches!(direction, "uplink" | "downlink")
        {
            continue;
        }
        let value = &stat["value"];
        counters.entry(id.into()).or_default()[usize::from(direction == "downlink")] = value
            .as_u64()
            .or_else(|| value.as_str()?.parse().ok())
            .unwrap_or_default();
    }
    if counters.is_empty() {
        return Err("stats");
    }
    let mut state: Usage = match fs::read(dir.join("usage.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "stats")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Usage::default(),
        Err(_) => return Err("stats"),
    };
    let hour = now / 3600;
    if let Some(usb) = &archive {
        usb.merge(
            &dir,
            "veyra-nodes.json",
            &mut state.hours,
            hour,
            (168, 16384),
            |s| s.len() == 24 && s.bytes().all(|c| c.is_ascii_hexdigit()),
        );
    }
    state.record(hour, pid, counters);
    save(
        &dir,
        "usage.json",
        &serde_json::to_vec(&state).map_err(|_| "encode")?,
    )?;
    if let Some(usb) = archive {
        usb.store("veyra-nodes.json", now, || serde_json::to_vec(&state.hours));
    }
    Ok(
        json!({"hourly":state.hourly(),"periods":[state.totals(hour,1),state.totals(hour,24),state.totals(hour,168)],"truncated":state.truncated,"updated":now}),
    )
}
#[test]
fn reset_and_expiry() {
    let mut state = Usage::default();
    let counts = |n| Counters::from([("a".into(), [n, 0])]);
    state.record(100, 1, counts(7));
    state.record(101, 1, counts(10));
    state.record(101, 2, counts(1));
    assert_eq!(state.hourly()[&101], [4, 0]);
    assert_eq!(state.totals(101, 1), counts(4));
    assert_eq!(state.totals(101, 24), counts(11));
    state.record(125, 2, counts(4));
    assert_eq!(state.totals(125, 24), counts(3));
    state.record(269, 2, counts(4));
    assert_eq!(state.totals(269, 168), counts(3));
}
