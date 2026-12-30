use super::{File, Path, Result, SystemTime, UNIX_EPOCH, V, detect, fs, json};
use std::collections::BTreeMap;

fn decision(result: &V) -> Option<V> {
    let (state, ids) = match result["resolved"].as_str() {
        Some(tag @ ("block" | "direct")) => (tag, json!([])),
        Some(tag) => ("reserve", json!([tag.strip_prefix("node-")?])),
        None => {
            let mut ids: Vec<_> = result["candidates"]
                .as_array()?
                .iter()
                .filter_map(V::as_str)
                .collect();
            ids.sort_unstable();
            let state = if result["reserve"] == true {
                "reserve"
            } else {
                "primary"
            };
            if ids.len() > 5 {
                use base64::{Engine, engine::general_purpose::STANDARD};
                use sha2::{Digest, Sha256};
                // Compare the full set while keeping the event preview bounded.
                let digest = STANDARD.encode(Sha256::digest(ids.join(",")));
                return Some(
                    json!({"state":state,"ids":&ids[..5],"count":ids.len(),"digest":digest}),
                );
            }
            (state, json!(ids))
        }
    };
    Some(json!({"state":state,"ids":ids}))
}

pub fn sample(dir: &Path) -> Result<()> {
    let lock = File::open(dir).map_err(|_| "runtime")?;
    lock.try_lock().map_err(|_| "busy")?;
    let cfg = detect::active(dir)?;
    let mut names = BTreeMap::new();
    for rule in cfg["routing"]["rules"].as_array().ok_or("rules")? {
        if let (Some(tag), Some(name)) = (rule["balancerTag"].as_str(), rule["ruleTag"].as_str())
            && tag.starts_with("group-")
            && let Some((group, _)) = name.rsplit_once(" · ")
        {
            names.insert(tag, group);
        }
    }
    let file = dir.join("group-events.json");
    let mut events: Vec<V> = match fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "events")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
        Err(_) => return Err("events"),
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "time")?
        .as_secs();
    let mut changed = false;
    for (tag, group) in names {
        let live = veyra::inspect::resolve_group(&cfg, json!({"tag":tag}));
        let Some(next) = decision(&live) else {
            continue;
        };
        if events
            .iter()
            .find(|e| e["group"] == group)
            .is_some_and(|e| e["decision"] == next)
        {
            continue;
        }
        events.insert(0, json!({"time":now,"group":group,"decision":next}));
        changed = true;
    }
    if changed {
        if detect::active(dir)?["routing"] != cfg["routing"] {
            return Err("changed");
        }
        events.truncate(64);
        let tmp = dir.join("group-events.tmp");
        fs::write(&tmp, serde_json::to_vec(&events).map_err(|_| "encode")?)
            .and_then(|_| fs::rename(tmp, file))
            .map_err(|_| "save")?;
    }
    Ok(())
}

#[test]
fn unknown_is_not_an_outage() {
    assert_eq!(decision(&json!({"strategy":"random"})), None);
    assert_eq!(decision(&json!({"reserve":true})), None);
    assert_eq!(
        decision(&json!({"resolved":"block"})).unwrap()["state"],
        "block"
    );
    assert_eq!(
        decision(&json!({"resolved":"node-abc"})).unwrap()["state"],
        "reserve"
    );
    assert_eq!(
        decision(&json!({"candidates":["a","b"]})),
        decision(&json!({"candidates":["b","a"]}))
    );
}

#[test]
fn compare_all_candidates_before_limiting_the_preview() {
    let event = |ids: [&str; 6]| decision(&json!({"candidates":ids,"reserve":true})).unwrap();
    let original = event(["a", "b", "c", "d", "e", "f"]);
    assert_eq!(original["ids"].as_array().unwrap().len(), 5);
    assert_eq!(original["count"], 6);
    assert_eq!(original["state"], "reserve");
    assert_eq!(original, event(["f", "b", "c", "d", "e", "a"]));
    assert_ne!(original, event(["a", "b", "c", "d", "e", "g"]));
}
