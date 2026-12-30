use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn traffic(text: &str) -> (u64, u64) {
    let mut packets = 0;
    let mut bytes = 0;
    for line in text.lines().filter(|l| l.contains("tproxy")) {
        let mut fields = line
            .split_whitespace()
            .skip_while(|x| *x != "packets")
            .skip(1);
        packets += fields
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or_default();
        bytes += fields
            .nth(1)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or_default();
    }
    (packets, bytes)
}
pub fn read(dir: &Path) -> Value {
    let pid = fs::read_to_string(dir.join("pid"))
        .ok()
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let path = format!("/proc/{pid}");
    let running = fs::read_to_string(format!("{path}/comm")).is_ok_and(|s| s.trim() == "xray");
    let sockets = if running {
        fs::read_dir(format!("{path}/fd"))
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter(|f| {
                fs::read_link(f.path()).is_ok_and(|p| p.to_string_lossy().starts_with("socket:["))
            })
            .count()
    } else {
        0
    };
    let file = dir.join("health");
    let fresh = fs::metadata(&file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|d| d.as_secs() < 60);
    let mut mode = fs::read_to_string(file)
        .unwrap_or_default()
        .trim()
        .to_owned();
    let mut counters = None;
    if mode == "active" {
        let listing = Command::new("nft")
            .args(["list", "table", "inet", "veyra"])
            .output()
            .ok()
            .filter(|o| o.status.success());
        if let Some(output) = listing {
            let text = String::from_utf8_lossy(&output.stdout);
            if fresh && text.contains("expires") {
                counters = Some(traffic(&text))
            } else {
                mode = "expired".into()
            }
        } else {
            mode = "unknown".into()
        }
    } else if !fresh && matches!(mode.as_str(), "checking" | "blocked") {
        mode = "expired".into()
    }
    let startup = if dir.join("trial.pending").exists() {
        "checking"
    } else if dir.join("trial.restored").exists() && running {
        "restored"
    } else {
        "idle"
    };
    let settings = if startup == "restored" && dir.join("settings.restored").exists() {
        "restored"
    } else if startup == "restored" && dir.join("settings.skipped").exists() {
        "skipped"
    } else {
        "unchanged"
    };
    json!({"settingsRecovery":settings,"startup":startup,"reverted":dir.join("routing.reverted").exists(),"running":running,"sockets":sockets,"mode":mode,"packets":counters.map(|p|p.0),"bytes":counters.map(|p|p.1)})
}
#[test]
fn dual_stack() {
    assert_eq!(
        traffic(
            "counter packets 3 bytes 41 tproxy ip\ncounter packets 4 bytes 71 tproxy ip6\ncounter packets 5 bytes 22 redirect"
        ),
        (7, 112)
    )
}

// A live pin intentionally leaves other outbounds resident for fast switching.
pub fn pool_delta(report: &Value, active: &Value) -> Option<Value> {
    use std::collections::BTreeSet;
    if !report["selected"].is_null() {
        return None;
    }
    let favorites: BTreeSet<_> = report["favorites"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let wanted: BTreeSet<_> = report["nodes"]
        .as_array()?
        .iter()
        .filter(|n| n["enabled"] == true)
        .filter_map(|n| n["id"].as_str())
        .filter(|id| report["favoriteMode"] != "only" || favorites.contains(id))
        .collect();
    let loaded: BTreeSet<_> = active["outbounds"]
        .as_array()?
        .iter()
        .filter_map(|n| n["tag"].as_str()?.strip_prefix("node-"))
        .collect();
    (wanted != loaded).then(|| {
        let added: Vec<_> = wanted.difference(&loaded).collect();
        let removed: Vec<_> = loaded.difference(&wanted).collect();
        json!({"loaded":loaded.len(),"added":added.len(),"removed":removed.len(),
            "addedIds":added,"removedIds":removed})
    })
}
#[test]
fn pool_membership_not_just_size() {
    let mut report = json!({"nodes":[{"id":"a","enabled":true},{"id":"a","enabled":true},{"id":"b","enabled":true},{"id":"c","enabled":false}],"favorites":["a","c"],"favoriteMode":"only"});
    let active = json!({"outbounds":[{"tag":"direct"},{"tag":"node-c"}]});
    assert_eq!(
        pool_delta(&report, &active),
        Some(json!({"loaded":1,"added":1,"removed":1,"addedIds":["a"],"removedIds":["c"]}))
    );
    report["favoriteMode"] = json!("all");
    assert_eq!(pool_delta(&report, &active).unwrap()["added"], 2);
    report["selected"] = json!("a");
    assert!(pool_delta(&report, &active).is_none());
}
