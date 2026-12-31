// Scheduled pool updates only. The live selector is the allowlist. Xray may
// retain additional handlers until restart, so never widen it back to "node-".
use super::{
    Catalog, Command, File, Path, Result, Stdio, V, check, detect, engine, fs, json, limits,
    metrics, read, save, snapshot, xray,
};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const ENDPOINT: &str = "127.0.0.1:10990";
const MAX_RESIDENT: usize = 96;
const MAX_RETIRED: usize = 16;
const MAX_NEW: usize = 5;

pub fn enabled(cfg: &V) -> bool {
    cfg["api"]["listen"] == ENDPOINT
        && cfg["api"]["services"]
            .as_array()
            .is_some_and(|s| s.iter().any(|v| v == "HandlerService"))
}

// A procd respawn must never promote a download that failed preflight or
// was still on probation. Only an explicit start reads the saved catalog.
pub fn resume(run: &Path, session: &str) -> Result<Option<(V, V)>> {
    if session.is_empty()
        || fs::read_to_string(run.join("pool.session")).as_deref().ok() != Some(session)
    {
        return Ok(None);
    }
    let mut active = detect::active(run)?;
    if !enabled(&active) {
        return Err("snapshot");
    }
    if run.join("routing.pending").exists() {
        // active.json may already contain the candidate. In either case the
        // rollback record predates the first call to adrules.
        let mut previous = snapshot(run, "routing.previous")?;
        if previous["outbounds"].is_array() {
            if !previous["priorPreferred"].is_array()
                || !previous["routing"]["balancers"].is_array()
            {
                return Err("snapshot");
            }
            active["routing"] = previous["routing"].take();
            active["outbounds"] = previous["outbounds"].take();
            return Ok(Some((active, previous["priorPreferred"].take())));
        }
        // A route-only update stores just the previous routing table.
        if run.join("hybrid").exists() {
            super::filter::apply(&super::filter::render(&previous)?)?;
        }
        active["routing"] = previous;
    }
    Ok(Some((active, snapshot(run, "preferred.json")?)))
}

// The scheduler's environment is a snapshot from before the network requests.
// Recheck the saved switch under the same lock used by packages/settings.
pub fn configured() -> bool {
    Command::new("uci")
        .args(["-q", "get", "veyra.main.auto_pool"])
        .stderr(Stdio::null())
        .output()
        .is_ok_and(|out| out.status.success() && out.stdout.trim_ascii() == b"1")
}

// Only literal domain suffixes can safely be ruled out before the local
// SOCKS rule. A GeoSite match would require the live Xray database.
fn guard_uses_pool(cfg: &V) -> bool {
    let host = "www.gstatic.com";
    for rule in cfg["routing"]["rules"].as_array().into_iter().flatten() {
        if rule["inboundTag"] == json!(["local"]) {
            return rule["balancerTag"] == "auto";
        }
        let Some(domains) = rule["domain"].as_array() else {
            return false;
        };
        for domain in domains {
            let Some(suffix) = domain.as_str().and_then(|s| s.strip_prefix("domain:")) else {
                return false;
            };
            if host == suffix || host.strip_suffix(suffix).is_some_and(|s| s.ends_with('.')) {
                return false;
            }
        }
    }
    false
}

fn nodes(cfg: &V) -> impl Iterator<Item = &V> {
    cfg["outbounds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|o| o["tag"].as_str().is_some_and(|t| t.starts_with("node-")))
}

pub fn restrict(cfg: &mut V) {
    if !cfg["routing"]["balancers"].is_array() {
        return;
    }
    let tags: Vec<_> = nodes(cfg).map(|o| o["tag"].clone()).collect();
    if let Some(b) = cfg["routing"]["balancers"]
        .as_array_mut()
        .and_then(|bs| bs.iter_mut().find(|b| b["tag"] == "auto"))
        && let Some(first) = tags.first()
    {
        // With no observations leastPing must never use Xray's first resident.
        b["fallbackTag"] = first.clone();
        b["selector"] = V::Array(tags);
    }
}

fn render(catalog: &Catalog, active: &V) -> Result<(V, V)> {
    let (report, outbounds) = catalog.build()?;
    if !report["selected"].is_null()
        || !catalog.routes.groups.is_empty()
        || !(2..=MAX_RESIDENT).contains(&outbounds.len())
        || outbounds
            .iter()
            .any(|o| !o["tag"].as_str().is_some_and(|s| s.starts_with("node-")))
    {
        return Err("unsupported pool");
    }
    let preferred = if report["favoriteMode"] == "prefer" {
        report["favorites"].clone()
    } else {
        json!([])
    };
    let mut cfg = engine::config(outbounds, &catalog.routes)?;
    if super::trace::instrumented(active) {
        super::trace::instrument(&mut cfg);
    }
    detect::overlay(&mut cfg, detect::domains(active))?;
    restrict(&mut cfg);
    if !guard_uses_pool(&cfg) {
        return Err("ambiguous guard route");
    }
    Ok((cfg, preferred))
}

fn verify_node(tag: &str) -> Result<()> {
    let id = tag.strip_prefix("node-").ok_or("node")?;
    // Single-entry batches also work with the minimum configured parallelism.
    let mut child = Command::new("/usr/libexec/veyra/probe")
        .arg("new")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "probe")?;
    let sent = serde_json::to_writer(child.stdin.take().ok_or("probe")?, &json!({"ids":[id]}));
    let out = child.wait_with_output().map_err(|_| "probe")?;
    let data: V = serde_json::from_slice(&out.stdout).map_err(|_| "probe")?;
    if sent.is_err() || !out.status.success() || data[id]["ms"].as_u64().is_none() {
        return Err("probe");
    }
    Ok(())
}

fn tags(cfg: &V) -> BTreeSet<String> {
    nodes(cfg)
        .filter_map(|o| o["tag"].as_str().map(str::to_owned))
        .collect()
}

fn resident() -> Result<BTreeSet<String>> {
    // lso also contains private server settings. Never log its output.
    let out = xray()
        .args(["api", "lso", "-s", ENDPOINT, "-t", "2"])
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "handlers")?;
    let cfg: V = serde_json::from_slice(&out.stdout).map_err(|_| "handlers")?;
    if !out.status.success() || !cfg["outbounds"].is_array() {
        return Err("handlers");
    }
    Ok(tags(&cfg))
}

fn plan(old: &V, next: &V, loaded: &BTreeSet<String>) -> Result<Vec<V>> {
    let current = tags(old);
    let wanted = tags(next);
    let new: Vec<_> = nodes(next)
        .filter(|o| !current.contains(o["tag"].as_str().unwrap_or("")))
        .cloned()
        .collect();
    if current == wanted || !current.is_subset(loaded)
        || new.len() > MAX_NEW || loaded.len() + new.len() > MAX_RESIDENT
        || loaded.difference(&wanted).count() > MAX_RETIRED
        // A failed stage or a guard rollback leaves the additions resident.
        || loaded.difference(&current).count() + new.len() > MAX_RETIRED
        // A retained tag is not proof that its transport settings still match.
        || loaded.intersection(&wanted).any(|t|!current.contains(t))
        || nodes(next).any(|o|nodes(old).any(|p|p["tag"]==o["tag"] && p!=o))
    {
        return Err("manual apply required");
    }
    Ok(new)
}

fn stage(run: &Path, new: &[V], loaded: &BTreeSet<String>, next: &V) -> Result<()> {
    if new.is_empty() {
        return Ok(());
    }
    let file = "pool-add.json";
    save(
        run,
        file,
        &serde_json::to_vec(&json!({"outbounds":new})).map_err(|_| "encode")?,
    )?;
    let result = xray()
        .args(["api", "ado", "-s", ENDPOINT, "-t", "2"])
        .arg(run.join(file))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = fs::remove_file(run.join(file));
    if !result.is_ok_and(|s| s.success()) || resident()? != loaded | &tags(next) {
        return Err("stage");
    }
    Ok(())
}

// Track the exact sequence of successful downloads in this invocation of due.
// A concurrent catalog edit invalidates the batch even between two refreshes.
pub struct Batch {
    pid: String,
    digest: Vec<u8>,
}
impl Batch {
    pub fn start(run: &Path, original: &[u8]) -> Option<Self> {
        if std::env::var("VEYRA_AUTO_POOL").as_deref() != Ok("1") {
            return None;
        }
        Some(Self {
            pid: fs::read_to_string(run.join("pid")).ok()?,
            digest: Sha256::digest(original).to_vec(),
        })
    }
    pub fn record(&mut self, old: Option<&[u8]>, next: &[u8]) {
        if old.is_some_and(|data| Sha256::digest(data)[..] == self.digest) {
            self.digest = Sha256::digest(next).to_vec();
        } else {
            self.digest.clear();
        }
    }
    fn snapshot(&self, dir: &Path, run: &Path) -> Result<V> {
        let health = metrics::read(run);
        if health["running"] != true
            || health["mode"] != "active"
            || health["startup"] != "idle"
            || health["reverted"] == true
            || run.join("routing.pending").exists()
            || fs::read_to_string(run.join("pid")).as_ref().ok() != Some(&self.pid)
            || !limits::memory_ok()
        {
            return Err("inactive");
        }
        let active = detect::active(run)?;
        if !enabled(&active)
            || !active["inbounds"]
                .as_array()
                .is_some_and(|a| a.iter().any(|i| i["tag"] == "lan"))
        {
            return Err("disabled");
        }
        let bytes = read(File::open(dir.join("catalog.json")).map_err(|_| "catalog")?)?;
        if Sha256::digest(&bytes)[..] != self.digest {
            return Err("stale catalog");
        }
        Ok(active)
    }
    pub fn apply(self, lock: &File, dir: &Path, run: &Path, old: &Catalog) -> Result<()> {
        lock.try_lock().map_err(|_| "busy")?;
        let active = self.snapshot(dir, run)?;
        let (prior, preferred) = render(old, &active)?;
        let applied: V =
            serde_json::from_slice(&fs::read(run.join("preferred.json")).map_err(|_| "favorites")?)
                .map_err(|_| "favorites")?;
        if prior["routing"] != active["routing"]
            || prior["outbounds"] != active["outbounds"]
            || preferred != applied
        {
            return Err("unapplied changes");
        }
        let catalog: Catalog =
            serde_json::from_reader(File::open(dir.join("catalog.json")).map_err(|_| "catalog")?)
                .map_err(|_| "catalog")?;
        let (next, preferred) = render(&catalog, &active)?;
        let loaded = resident()?;
        let additions = plan(&active, &next, &loaded)?;
        let mut candidate = active.clone();
        candidate["routing"] = next["routing"].clone();
        candidate["outbounds"] = next["outbounds"].clone();
        check(&candidate)?;
        // Probe the fallback as well when the update only removes servers.
        let fallback = next["routing"]["balancers"][0]["fallbackTag"]
            .as_str()
            .ok_or("fallback")?;
        lock.unlock().map_err(|_| "lock")?;
        let mut tests: BTreeSet<_> = additions.iter().filter_map(|o| o["tag"].as_str()).collect();
        tests.insert(fallback);
        for tag in tests {
            verify_node(tag)?;
        }
        lock.try_lock().map_err(|_| "busy")?;
        if !configured() || self.snapshot(dir, run)? != active || resident()? != loaded {
            return Err("stale check");
        }
        stage(run, &additions, &loaded, &next)?;
        super::reload(
            Some(&candidate),
            None,
            Some(&active["routing"]),
            Some((&applied, &preferred)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pool(ids: std::ops::Range<usize>) -> V {
        let nodes: Vec<_> = ids
            .map(|i| json!({"tag":format!("node-{i:024x}"),"protocol":"freedom"}))
            .collect();
        let mut cfg = engine::config(nodes, &engine::Routes::default()).unwrap();
        restrict(&mut cfg);
        cfg
    }

    #[test]
    fn respawn_never_promotes_an_unconfirmed_pool() {
        let run = std::env::temp_dir().join(format!("veyra-resume-{}", std::process::id()));
        fs::create_dir(&run).unwrap();
        let mut current = pool(2..4);
        current["api"] = json!({"listen":ENDPOINT,"services":["HandlerService"]});
        let mut old = pool(0..2);
        old["api"] = current["api"].clone();
        save(&run, "pool.session", b"first").unwrap();
        save(&run, "active.json", current.to_string().as_bytes()).unwrap();
        save(&run, "preferred.json", b"[]").unwrap();
        assert_eq!(resume(&run, "first").unwrap(), Some((current, json!([]))));
        save(&run, "routing.pending", b"preparing-1").unwrap();
        assert!(resume(&run, "first").is_err());
        let backup = json!({"routing":old["routing"],"outbounds":old["outbounds"],
                            "priorPreferred":["saved"],"preferred":[]});
        save(&run, "routing.previous", backup.to_string().as_bytes()).unwrap();
        assert_eq!(
            resume(&run, "first").unwrap(),
            Some((old, json!(["saved"])))
        );
        assert!(resume(&run, "second").unwrap().is_none());
        assert!(run.join("routing.pending").exists());
        fs::remove_dir_all(run).unwrap();
    }

    #[test]
    fn selector_and_fallback_exclude_resident_handlers() {
        let a = pool(0..3);
        let b = pool(1..4);
        let balancer = &b["routing"]["balancers"][0];
        assert_eq!(balancer["selector"], json!(tags(&b)));
        assert_eq!(balancer["fallbackTag"], b["outbounds"][0]["tag"]);
        let new = plan(&a, &b, &tags(&a)).unwrap();
        assert_eq!(new, [b["outbounds"][2].clone()]);
        assert!(plan(&a, &pool(1..3), &tags(&a)).unwrap().is_empty());
        assert!(plan(&b, &a, &(&tags(&a) | &tags(&b))).is_err());
        let mut changed = b.clone();
        changed["outbounds"][0]["protocol"] = json!("blackhole");
        assert!(plan(&a, &changed, &tags(&a)).is_err());
    }

    #[test]
    fn capacity_must_cover_success_and_rollback() {
        let old = pool(0..2);
        assert!(plan(&old, &pool(2..8), &tags(&old)).is_err());
        assert!(plan(&old, &pool(0..2 + MAX_NEW), &tags(&old)).is_ok());
        let full = pool(0..MAX_RESIDENT);
        assert!(plan(&full, &pool(1..MAX_RESIDENT + 1), &tags(&full)).is_err());
        let retired = tags(&pool(0..2 + MAX_RETIRED));
        assert!(plan(&old, &pool(0..3), &retired).is_err());
        let survivor = pool(MAX_RETIRED..MAX_RETIRED + 2);
        assert!(plan(&survivor, &pool(MAX_RETIRED..MAX_RETIRED + 3), &retired).is_err());
        assert!(plan(&full, &pool(0..2), &tags(&full)).is_err());
    }

    #[test]
    fn guard_must_traverse_the_auto_balancer() {
        let mut cfg = pool(0..2);
        assert!(guard_uses_pool(&cfg));
        for (domain, expected) in [
            ("domain:gstatic.com", false),
            ("domain:www.gstatic.com", false),
            ("geosite:google", false),
            ("domain:static.com", true),
            ("domain:example.org", true),
        ] {
            cfg["routing"]["rules"].as_array_mut().unwrap().insert(
                0,
                json!({"type":"field","domain":[domain],"outboundTag":"direct"}),
            );
            assert_eq!(guard_uses_pool(&cfg), expected);
            cfg["routing"]["rules"].as_array_mut().unwrap().remove(0);
        }
        cfg["routing"]["rules"][0] = json!({"inboundTag":["local"],"outboundTag":"direct"});
        assert!(!guard_uses_pool(&cfg));
    }

    #[test]
    fn concurrent_edit_invalidates_the_entire_refresh_batch() {
        let mut batch = Batch {
            pid: "123".into(),
            digest: Sha256::digest(b"a").to_vec(),
        };
        batch.record(Some(b"a"), b"b");
        assert_eq!(batch.digest, Sha256::digest(b"b").to_vec());
        batch.record(Some(b"edited"), b"c");
        batch.record(Some(b"c"), b"d");
        assert!(batch.digest.is_empty());
        assert_eq!(
            super::super::rpc(&json!({"payload":r#"{"action":"refresh","scheduled":true}"#})),
            Err("scheduler only")
        );
    }
}
