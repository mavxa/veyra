use super::{Command, Path, Result, fs};
use veyra::engine::Routes;

pub struct Limits {
    lists: usize,
    rules: usize,
    pub detected: usize,
    pub events: usize,
}
pub fn load() -> Result<Limits> {
    if !Path::new("/etc/config/veyra").exists() {
        return Ok(parse(""));
    }
    let out = Command::new("uci")
        .args(["-q", "show", "veyra.main"])
        .output()
        .map_err(|_| "limits")?;
    if !out.status.success() {
        return Err("limits");
    }
    Ok(parse(&String::from_utf8_lossy(&out.stdout)))
}

fn parse(s: &str) -> Limits {
    let get = |key: &str, max: usize| {
        s.lines()
            .filter_map(|line| line.strip_prefix("veyra.main.")?.split_once('='))
            .find(|(k, _)| *k == key)
            .and_then(|(_, v)| v.trim_matches('\'').parse().ok())
            .filter(|n| (1..=max).contains(n))
            .unwrap_or(max)
    };
    Limits {
        lists: get("list_limit", 256),
        rules: get("rule_limit", 100000),
        detected: get("detect_limit", 2000),
        events: get("event_limit", 500),
    }
}
pub fn counts(r: &Routes) -> [usize; 2] {
    let manual = r.proxy.len()
        + r.direct.len()
        + r.networks.len()
        + r.block.len()
        + r.proxy_devices.len()
        + r.bypass_devices.len();
    let listed: usize = r
        .lists
        .iter()
        .map(|l| l.proxy.len() + l.networks.len() + l.sources.len())
        .sum();
    [r.lists.len(), manual + listed]
}
pub fn memory_ok() -> bool {
    fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("MemAvailable:"))?
                .split_whitespace()
                .nth(1)?
                .parse::<usize>()
                .ok()
        })
        .is_some_and(|k| k >= 32768)
}

impl Limits {
    pub fn check(&self, old: [usize; 2], new: [usize; 2]) -> Result<()> {
        for ((last, next), cap) in old.into_iter().zip(new).zip([self.lists, self.rules]) {
            if next > last && next > cap {
                return Err("configured limit");
            }
        }
        Ok(())
    }
}
#[test]
fn over_limit_can_shrink_and_reopen() {
    let l = parse(
        "veyra.main.list_limit='16'\nveyra.main.rule_limit='5000'\nveyra.main.detect_limit='250'\nveyra.main.event_limit='50'",
    );
    assert_eq!((l.detected, l.events), (250, 50));
    assert!(l.check([18, 6100], [17, 6050]).is_ok());
    assert!(l.check([18, 6100], [18, 6100]).is_ok());
    assert!(l.check([16, 200], [17, 200]).is_err());
    assert!(l.check([1, 5000], [1, 5001]).is_err());
    assert_eq!(parse("veyra.main.event_limit='0'").events, 500);
}
