mod aliases;
mod archive;
mod detect;
mod devices;
mod filter;
mod flow;
mod groups;
mod limits;
mod metrics;
mod pages;
mod pool;
mod trace;
mod usage;
mod watchlist;
use serde_json::{Value as V, json};
use std::{
    env,
    fs::{self, DirBuilder, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
use veyra::{catalog::Catalog, engine, singbox};
type Result<T> = std::result::Result<T, &'static str>;
const MAX: u64 = 12 * 1024 * 1024;
fn read(input: impl Read) -> Result<Vec<u8>> {
    let mut data = vec![];
    input
        .take(MAX + 1)
        .read_to_end(&mut data)
        .map_err(|_| "read")?;
    if data.len() as u64 > MAX {
        return Err("size limit");
    }
    Ok(data)
}
fn snapshot(dir: &Path, name: &str) -> Result<V> {
    serde_json::from_slice(&read(File::open(dir.join(name)).map_err(|_| "snapshot")?)?)
        .map_err(|_| "snapshot")
}
fn save(dir: &Path, name: &str, data: &[u8]) -> Result<()> {
    if data.len() as u64 > MAX {
        return Err("size limit");
    }
    let temp = dir.join("pending");
    if temp.exists() {
        fs::remove_file(&temp).map_err(|_| "cleanup")?
    }
    let mut file = OpenOptions::new()
        .mode(0o600)
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|_| "create")?;
    file.write_all(data)
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::rename(temp, dir.join(name)))
        .map_err(|_| "commit")
}
fn commit_catalog(
    dir: &Path,
    lock: &File,
    catalog: &Catalog,
    original: Option<&[u8]>,
) -> Result<Vec<u8>> {
    let bytes = serde_json::to_vec(catalog).map_err(|_| "encode")?;
    if original != Some(bytes.as_slice()) {
        if let Some(old) = original {
            save(dir, "previous.json", old)?;
        }
        save(dir, "catalog.json", &bytes)?;
        lock.sync_all().map_err(|_| "sync")?;
    }
    Ok(bytes)
}
fn xray() -> Command {
    let mut command = Command::new("xray");
    if env::var_os("XRAY_LOCATION_ASSET").is_none() {
        for path in ["/etc/veyra-geo", "/usr/share/xray"] {
            if ["geosite.dat", "geoip.dat"]
                .iter()
                .any(|name| Path::new(path).join(name).is_file())
            {
                command.env("XRAY_LOCATION_ASSET", path);
                break;
            }
        }
    }
    command
}
fn check(config: &V) -> Result<()> {
    let mut child = xray()
        .args(["run", "-test", "-config", "stdin:"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Xray unavailable")?;
    let written = serde_json::to_writer(child.stdin.take().ok_or("stdin")?, config);
    if !child.wait().map_err(|_| "Xray failed")?.success() || written.is_err() {
        return Err("Xray rejected candidate");
    }
    Ok(())
}
fn reload_routing(
    config: Option<&V>,
    guard: Option<(&str, bool)>,
    expected: Option<&V>,
) -> Result<()> {
    reload(config, guard, expected, None)
}
fn reload(
    config: Option<&V>,
    guard: Option<(&str, bool)>,
    expected: Option<&V>,
    pool_change: Option<(&V, &V)>,
) -> Result<()> {
    let dir = PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
    let health = metrics::read(&dir);
    if health["running"] != true {
        return Err("stopped");
    }
    let mut active: V = serde_json::from_slice(&read(
        File::open(dir.join("active.json")).map_err(|_| "runtime")?,
    )?)
    .map_err(|_| "runtime")?;
    let endpoint = "127.0.0.1:10990";
    if active["api"]["listen"] != endpoint {
        return Err("no control API");
    }
    let update = |routing: &V| -> Result<()> {
        let name = "routing-update.json";
        save(
            &dir,
            name,
            &serde_json::to_vec(&json!({"routing":routing})).map_err(|_| "encode")?,
        )?;
        let status = xray()
            .args(["api", "adrules", "-s", endpoint, "-t", "2"])
            .arg(dir.join(name))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = fs::remove_file(dir.join(name));
        if status.is_ok_and(|s| s.success()) {
            Ok(())
        } else {
            Err("reload")
        }
    };
    // Xray rebuilds the balancer even if only the domain list changed.
    // The watchdog retries if the API was busy while applying the new rules.
    let restore_choice = || {
        if dir.join("choice").exists() {
            let _ = Command::new("/usr/libexec/veyra/restore-choice")
                .arg("locked")
                .output();
        }
    };
    let apply = |routing: &V, old: &V| -> Result<()> {
        if !dir.join("hybrid").exists() {
            return update(routing);
        }
        let next = filter::render(routing)?;
        let prior = filter::render(old)?;
        update(routing)?;
        if next != prior && filter::apply(&next).is_err() {
            update(old)?;
            restore_choice();
            return Err("filter");
        }
        Ok(())
    };
    // The guard must confirm the same generation it actually tested.
    let pending = dir.join("routing.pending");
    let fallback = dir.join("routing.previous");
    if let Some((token, ok)) = guard {
        if token.is_empty() || fs::read_to_string(&pending).as_deref().ok() != Some(token) {
            return Err("stale check");
        }
        let snapshot: V =
            serde_json::from_slice(&read(File::open(&fallback).map_err(|_| "no rollback")?)?)
                .map_err(|_| "rollback")?;
        let pool_update = snapshot["outbounds"].is_array();
        let old = if pool_update {
            &snapshot["routing"]
        } else {
            &snapshot
        };
        // A writer killed while changing Xray may leave either generation in
        // active.json. Only the final token can be confirmed by the guard.
        let interrupted = token.starts_with("preparing-") || token.starts_with("reverting-");
        if ok && !interrupted && (!pool_update || pool::configured()) {
            // Commit only a verified generation. The caller holds the catalog lock.
            if detect::enabled(&dir, &active) {
                let storage =
                    PathBuf::from(env::var_os("VEYRA_DIR").unwrap_or_else(|| "/etc/veyra".into()));
                let hosts = detect::domains(&active);
                if hosts != detect::domains(&json!({"routing":old})) {
                    detect::persist(&storage, &hosts)?;
                }
            }
            if pool_update {
                save(
                    &dir,
                    "preferred.json",
                    &serde_json::to_vec(&snapshot["preferred"]).map_err(|_| "encode")?,
                )?;
                if let Ok(choice) = fs::read_to_string(dir.join("choice"))
                    && let Some(id) = choice.split_whitespace().next()
                    && !active["outbounds"]
                        .as_array()
                        .is_some_and(|all| all.iter().any(|o| o["tag"] == format!("node-{id}")))
                {
                    let _ = fs::remove_file(dir.join("choice"));
                    let _ = fs::remove_file(dir.join("selection.json"));
                }
            }
            fs::remove_file(pending).map_err(|_| "confirm")?;
            let _ = fs::remove_file(fallback);
            return Ok(());
        }
        let mut restored = active.clone();
        restored["routing"] = old.clone();
        if pool_update {
            if !interrupted {
                save(
                    &dir,
                    "routing.pending",
                    format!("reverting-{token}").as_bytes(),
                )?;
            }
            restored["outbounds"] = snapshot["outbounds"].clone();
            save(
                &dir,
                "preferred.json",
                &serde_json::to_vec(&snapshot["priorPreferred"]).map_err(|_| "encode")?,
            )?;
        }
        let bytes = serde_json::to_vec(&restored).map_err(|_| "encode")?;
        apply(&restored["routing"], &active["routing"])?;
        if save(&dir, "active.json", &bytes).is_err() {
            apply(&active["routing"], &restored["routing"])?;
            return Err("rollback");
        }
        restore_choice();
        save(&dir, "routing.reverted", b"1")?;
        fs::remove_file(pending).map_err(|_| "rollback")?;
        let _ = fs::remove_file(fallback);
        return Ok(());
    }
    let config = config.ok_or("config")?;
    if pool::enabled(&active) && pending.exists() {
        return Err("busy");
    }
    if let Some(expected) = expected
        && (health["mode"] != "active"
            || health["reverted"] == true
            || &active["routing"] != expected)
    {
        return Err("unapplied changes");
    }
    let loaded: std::collections::BTreeMap<_, _> = active["outbounds"]
        .as_array()
        .ok_or("runtime")?
        .iter()
        .filter_map(|v| Some((v["tag"].as_str()?, v)))
        .collect();
    let next = config["outbounds"].as_array().ok_or("config")?;
    // Only the scheduled, staged transaction may introduce new outbounds.
    if pool_change.is_none()
        && (next
            .iter()
            .any(|v| loaded.get(v["tag"].as_str().unwrap_or("")) != Some(&v))
            || (config["routing"]["balancers"].is_array()
                && (active["observatory"].is_null()
                    || loaded.keys().filter(|t| t.starts_with("node-")).count()
                        != next
                            .iter()
                            .filter(|v| v["tag"].as_str().is_some_and(|t| t.starts_with("node-")))
                            .count())))
    {
        return Err("outbounds changed");
    }
    if config["routing"] == active["routing"] {
        return Ok(());
    }
    let guarded = active["inbounds"]
        .as_array()
        .is_some_and(|v| v.iter().any(|i| i["tag"] == "lan"));
    if pool_change.is_some() && !guarded {
        return Err("guard required");
    }
    if guarded && !pending.exists() {
        let rollback = if let Some((prior, next)) = pool_change {
            serde_json::to_vec(
                &json!({"routing":active["routing"],"outbounds":active["outbounds"],
                "priorPreferred":prior,"preferred":next}),
            )
        } else {
            serde_json::to_vec(&active["routing"])
        };
        save(&dir, "routing.previous", &rollback.map_err(|_| "encode")?)?;
    }
    let previous = active["routing"].take();
    let prior_pool = pool_change
        .map(|_| std::mem::replace(&mut active["outbounds"], config["outbounds"].clone()));
    active["routing"] = config["routing"].clone();
    let bytes = serde_json::to_vec(&active).map_err(|_| "encode")?;
    let token = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "time")?
        .as_nanos()
        .to_string();
    if pool_change.is_some() {
        // The old selector excludes the staged handlers. Arm rollback before
        // the first API call that can actually send traffic to them.
        save(
            &dir,
            "routing.pending",
            format!("preparing-{token}").as_bytes(),
        )?;
    }
    if apply(&active["routing"], &previous)
        .and_then(|_| save(&dir, "active.json", &bytes))
        .and_then(|_| {
            if guarded {
                save(&dir, "routing.pending", token.as_bytes())
            } else {
                Ok(())
            }
        })
        .is_err()
    {
        apply(&previous, &active["routing"])?;
        active["routing"] = previous;
        if let Some(outbounds) = prior_pool {
            active["outbounds"] = outbounds;
        }
        save(
            &dir,
            "active.json",
            &serde_json::to_vec(&active).map_err(|_| "encode")?,
        )?;
        restore_choice();
        if pool_change.is_some() {
            fs::remove_file(pending).map_err(|_| "rollback")?;
            let _ = fs::remove_file(fallback);
        }
        return Err("reload");
    }
    restore_choice();
    let _ = fs::remove_file(dir.join("routing.reverted"));
    Ok(())
}
fn launch(action: &str, mut config: V, preferred: V, dir: &Path, lock: File) -> Result<V> {
    let runtime =
        PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
    let detect = env::var("VEYRA_DETECT").as_deref() == Ok("1")
        && env::var_os("VEYRA_TPROXY_BIND").is_some();
    let trace = env::var("VEYRA_TRACE").as_deref() == Ok("1");
    let collect = env::var("VEYRA_USAGE").as_deref() == Ok("1");
    let auto_pool = action != "recover"
        && env::var("VEYRA_AUTO_POOL").as_deref() == Ok("1")
        && env::var_os("VEYRA_TPROXY_BIND").is_some()
        && config["routing"]["balancers"].is_array();
    if collect
        || auto_pool
        || detect
        || config["routing"]["balancers"]
            .as_array()
            .is_some_and(|bs| bs.len() > 1)
        || (config["routing"]["balancers"].is_array()
            && env::var("VEYRA_STABLE").as_deref() == Ok("1"))
    {
        let mut services = vec!["RoutingService"];
        if auto_pool {
            pool::restrict(&mut config);
            services.push("HandlerService");
        }
        if collect {
            services.push("StatsService");
            config["stats"] = json!({});
            config["policy"] =
                json!({"system":{"statsOutboundUplink":true,"statsOutboundDownlink":true}});
        }
        config["api"] = json!({"tag":"control","listen":"127.0.0.1:10990","services":services});
    }
    if trace {
        trace::instrument(&mut config);
    }
    if detect || trace {
        if detect && action == "run" {
            detect::restore(dir, &runtime, &mut config)?;
        }
        config["log"] = json!({"loglevel":"info","access":"none"});
    }
    check(&config)?;
    if action != "check" {
        use std::os::unix::process::CommandExt;
        if !runtime.exists() {
            DirBuilder::new()
                .mode(0o700)
                .create(&runtime)
                .map_err(|_| "runtime")?
        }
        if runtime == dir
            || fs::symlink_metadata(&runtime)
                .map_err(|_| "runtime")?
                .permissions()
                .mode()
                & 0o077
                != 0
        {
            return Err("private runtime required");
        }
        if detect && action == "run" && !dir.join(detect::LIST).exists() {
            detect::persist(dir, &detect::domains(&config))?;
        }
        save(
            &runtime,
            "active.json",
            &serde_json::to_vec(&config).map_err(|_| "config")?,
        )?;
        if collect {
            let usb = env::var("VEYRA_USAGE_USB").as_deref() == Ok("1");
            save(&runtime, "usage.enabled", if usb { b"usb" } else { b"1" })?
        } else {
            let _ = fs::remove_file(runtime.join("usage.enabled"));
            let _ = fs::remove_file(runtime.join("usage.json"));
            let _ = fs::remove_file(runtime.join("devices.json"));
        }
        save(
            &runtime,
            "preferred.json",
            &serde_json::to_vec(&preferred).map_err(|_| "favorites")?,
        )?;
        if action == "resume" {
            // Keep rollback armed until both restored files are in place.
            let pending = runtime.join("routing.pending");
            if pending.exists() {
                save(&runtime, "routing.reverted", b"1")?;
                fs::remove_file(pending).map_err(|_| "rollback")?;
            }
        } else {
            let _ = fs::remove_file(runtime.join("routing.pending"));
            let _ = fs::remove_file(runtime.join("routing.reverted"));
            if auto_pool && let Ok(session) = env::var("VEYRA_POOL_SESSION") {
                save(&runtime, "pool.session", session.as_bytes())?;
            } else {
                let _ = fs::remove_file(runtime.join("pool.session"));
            }
        }
        for file in ["routing.previous", "ranking.json", "pool-add.json"] {
            let _ = fs::remove_file(runtime.join(file));
        }
        save(&runtime, "pid", std::process::id().to_string().as_bytes())?;
        let mut command = xray();
        let _ = fs::remove_file(runtime.join("trace.sock"));
        if trace && !detect {
            save(&runtime, "trace-only", b"1")?;
        } else {
            let _ = fs::remove_file(runtime.join("trace-only"));
        }
        drop(lock);
        if detect || trace {
            detect::attach(&mut command, detect)?;
        }
        let _ = command
            .args(["run", "-config"])
            .arg(runtime.join("active.json"))
            .exec();
        return Err("runtime failed");
    }

    Ok(json!({"ok":true}))
}
fn execute(action: &str, r: &V) -> Result<V> {
    execute_inner(action, r, None)
}
fn execute_inner(action: &str, r: &V, batch: Option<&mut pool::Batch>) -> Result<V> {
    let dir = PathBuf::from(env::var_os("VEYRA_DIR").unwrap_or_else(|| "/etc/veyra".into()));
    if !dir.exists() {
        DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|_| "directory")?
    }
    let lock = File::open(&dir).map_err(|_| "directory")?;
    if lock
        .metadata()
        .map_err(|_| "permissions")?
        .permissions()
        .mode()
        & 0o077
        != 0
    {
        return Err("private directory required");
    }
    // A concurrent LuCI read must not immediately fail a supervised restart.
    // Keep RPC requests nonblocking and leave time for the 45 s LAN check.
    let mut retries = if matches!(action, "run" | "recover" | "guard-result") {
        30
    } else {
        0
    };
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock) if retries > 0 => {
                retries -= 1;
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(_) => return Err("busy"),
        }
    }
    let runtime =
        PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
    if matches!(action, "match" | "dump") {
        if metrics::read(&runtime)["running"] != true {
            return Err("inactive");
        }
        return watchlist::query(&detect::active(&runtime)?, action, r);
    }
    if action == "run"
        && let Ok(session) = env::var("VEYRA_POOL_SESSION")
        && let Some((cfg, preferred)) = pool::resume(&runtime, &session)?
    {
        return launch("resume", cfg, preferred, &dir, lock);
    }
    if action == "recover" {
        let mut cfg = snapshot(&runtime, "recovery.json")?;
        cfg["log"] = json!({"loglevel":"warning"});
        for key in ["stats", "policy", "api"] {
            cfg.as_object_mut().ok_or("snapshot")?.remove(key);
        }
        detect::overlay(&mut cfg, Default::default())?;
        let preferred = snapshot(&runtime, "recovery-preferred.json")?;
        return launch(action, cfg, preferred, &dir, lock);
    }
    if runtime.join("trial.pending").exists()
        && !matches!(
            action,
            "list" | "sing-box-list" | "inspect" | "run" | "check" | "usage" | "probe-pool"
        )
    {
        return Err("busy");
    }
    if action == "reset-flow" {
        return trace::reset(&runtime, r);
    }
    if action == "forget-auto" {
        let runtime =
            PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
        detect::change(&runtime, &json!({"host":r["host"],"remove":true}))?;
        drop(lock);
        let mut report = execute("list", &V::Null)?;
        report["live"] = json!(true);
        return Ok(report);
    }
    if action == "auto-change" {
        return detect::change(
            &PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into())),
            r,
        );
    }
    if action == "guard-result" {
        reload_routing(
            None,
            Some((
                r["token"].as_str().ok_or("token")?,
                r["ok"].as_bool().ok_or("check")?,
            )),
            None,
        )?;
        return Ok(json!({"ok":true}));
    }
    if action == "usage" {
        return usage::sample(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "time")?
                .as_secs(),
        );
    }
    let current = dir.join("catalog.json");
    let original = match File::open(&current) {
        Ok(f) => Some(read(f)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("storage"),
    };
    let decode = |v: &[u8]| serde_json::from_slice::<Catalog>(v).map_err(|_| "invalid snapshot");
    let mut catalog = match &original {
        Some(data) => decode(data)?,
        None => Catalog::default(),
    };
    let sing_box = action.starts_with("sing-box-");
    let action = match action.strip_prefix("sing-box-") {
        Some(
            op @ ("add" | "select" | "toggle" | "import" | "subscribe" | "refresh" | "unsubscribe"
            | "policy" | "favorites" | "transport" | "rollback" | "routes"),
        ) if env::var_os("VEYRA_DIR").is_some()
            && dir
                .canonicalize()
                .is_ok_and(|p| !p.starts_with("/etc/veyra"))
            && r["live"] != true
            && r["scheduled"] != true =>
        {
            op
        }
        Some("run" | "check" | "list") | None => action,
        _ => return Err("unsupported sing-box action or missing separate VEYRA_DIR"),
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "time")?
        .as_secs();
    let mut before = None;
    match action {
        // Private CLI only. Never return credentials through rpc().
        "probe-pool" => {
            let mut pool = catalog.probe_pool()?;
            if detect::active(&runtime).is_ok_and(|active| trace::instrumented(&active)) {
                trace::instrument(&mut pool);
            }
            return Ok(pool);
        }
        "sing-box-list" => return catalog.sing_box_list(),
        "sing-box-check" | "sing-box-run" => {
            let (report, nodes) = catalog.build()?;
            drop(lock);
            return singbox::launch(action == "sing-box-run", &nodes, &catalog.routes, &report);
        }
        "list" => return Ok(catalog.build()?.0),
        "due" => {
            let names = catalog.due(now);
            let mut lists = catalog.due_lists(now);
            let mut batch = original
                .as_deref()
                .filter(|_| !names.is_empty())
                .and_then(|bytes| pool::Batch::start(&runtime, bytes));
            lock.unlock().map_err(|_| "lock")?;
            let mut failed = 0;
            for name in &names {
                if execute_inner(
                    "refresh",
                    &json!({"name":name,"scheduled":true}),
                    batch.as_mut(),
                )
                .is_err()
                {
                    failed += 1
                }
            }
            let pool_staged = failed == 0
                && batch.is_some_and(|b| b.apply(&lock, &dir, &runtime, &catalog).is_ok());
            drop(lock);
            // Leave due lists eligible for the next pass. Saving them while
            // the guard is checking a new pool would lose their live update.
            if pool_staged || runtime.join("routing.pending").exists() {
                lists.clear();
            }
            for name in &lists {
                if execute("fetch-list", &json!({"name":name,"scheduled":true})).is_err() {
                    failed += 1
                }
            }
            return Ok(
                json!({"attempted":names.len()+lists.len(),"failed":failed,"poolStaged":pool_staged}),
            );
        }
        "backup" => {
            let mut report = catalog.build()?.0;
            save(&dir, "backup.json", original.as_deref().ok_or("no backup")?)?;
            lock.sync_all().map_err(|_| "sync")?;
            report["backedUp"] = json!(true);
            return Ok(report);
        }
        "restore-backup" => {
            catalog = decode(&read(
                File::open(dir.join("backup.json")).map_err(|_| "no backup")?,
            )?)?;
        }
        "rollback" | "restore-favorites" => {
            let previous = decode(&read(
                File::open(dir.join("previous.json")).map_err(|_| "no backup")?,
            )?)?;
            if action == "rollback" {
                catalog = previous;
            } else {
                catalog.restore_favorites(&previous)?;
            }
        }
        "run" | "check" | "inspect" => {}
        _ => {
            if r["scheduled"] == true
                && !(if action == "fetch-list" {
                    catalog.due_lists(now)
                } else {
                    catalog.due(now)
                })
                .iter()
                .any(|name| r["name"] == *name)
            {
                return Ok(json!({"skipped":true}));
            }
            if matches!(action, "subscribe" | "refresh" | "fetch-list") {
                lock.unlock().map_err(|_| "lock")?;
            }
            if action == "fetch-list"
                && r["scheduled"] == true
                && env::var("VEYRA_AUTO_LISTS").as_deref() == Ok("1")
            {
                let (old, nodes) = catalog.build()?;
                let mut routes = catalog.routes.clone();
                if !old["selected"].is_null() {
                    routes.groups.clear()
                }
                let mut prior = engine::config(nodes, &routes)?;
                if detect::active(&runtime).is_ok_and(|a| pool::enabled(&a)) {
                    pool::restrict(&mut prior);
                }
                before = Some(prior["routing"].take());
            }
            let previous =
                matches!(action, "routes" | "fetch-list").then(|| limits::counts(&catalog.routes));
            catalog.change(action, r, now)?;
            if let Some(old) = previous {
                let next = limits::counts(&catalog.routes);
                limits::load()?.check(old, next)?;
                if (next[0] > old[0] || next[1] > old[1]) && !limits::memory_ok() {
                    return Err("low memory");
                }
            }
            if matches!(action, "subscribe" | "refresh" | "fetch-list") {
                lock.try_lock().map_err(|_| "busy")?;
                if current.exists() != original.is_some()
                    || original
                        .as_ref()
                        .is_some_and(|v| fs::read(&current).as_ref().ok() != Some(v))
                {
                    return Err("state changed");
                }
            }
        }
    }
    let (mut report, nodes) = catalog.build()?;
    if sing_box {
        singbox::launch(false, &nodes, &catalog.routes, &report)?;
        if r["preview"] != true {
            commit_catalog(&dir, &lock, &catalog, original.as_deref())?;
        }
        return Ok(report);
    }
    let mut runtime_routes = catalog.routes.clone();
    if !report["selected"].is_null() {
        runtime_routes.groups.clear();
    }
    let mut config = engine::config(nodes, &runtime_routes)?;
    if before.is_some() || (r["live"] == true && matches!(action, "routes" | "select")) {
        let runtime =
            PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
        if let Ok(active) = detect::active(&runtime) {
            if trace::instrumented(&active) {
                trace::instrument(&mut config);
            }
            if pool::enabled(&active) {
                pool::restrict(&mut config);
            }
            let hosts = detect::domains(&active);
            if !hosts.is_empty() {
                detect::overlay(&mut config, hosts.clone())?;
                if let Some(old) = before.as_mut() {
                    let mut prior = json!({"routing":old.take()});
                    detect::overlay(&mut prior, hosts)?;
                    *old = prior["routing"].take();
                }
            }
        }
    }
    if action == "inspect" {
        drop(lock);
        let saved = veyra::inspect::inspect(&config, r)?;
        let runtime =
            PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
        let running = if metrics::read(&runtime)["running"] == true {
            detect::active(&runtime).ok()
        } else {
            None
        };
        let active = running
            .as_ref()
            .and_then(|cfg| veyra::inspect::live(cfg, r).ok());
        let mut result = json!({"saved":saved,"active":active});
        if running.is_some()
            && r["dns"] != true
            && let Some(host) = r["target"].as_str()
            && let Some(events) = trace::lookup(&runtime, host, r["device"].as_str().unwrap_or(""))
        {
            result["observed"] = events;
        }
        if r["dns"] == true {
            match aliases::inspect(r, &config, running.as_ref()) {
                Ok(V::Object(dns)) => {
                    for (key, value) in dns {
                        result[key] = value
                    }
                }
                Err(error) => {
                    result["aliases"] = V::Null;
                    result["dnsError"] = json!(error);
                }
                _ => return Err("DNS"),
            }
        }
        return Ok(result);
    }
    if let Ok(ip) = env::var("VEYRA_TPROXY_BIND") {
        engine::tproxy(&mut config, ip.parse().map_err(|_| "invalid LAN address")?)?;
    }
    if let Ok(ip) = env::var("VEYRA_TPROXY6") {
        engine::tproxy6(&mut config, ip.parse().map_err(|_| "invalid LAN IPv6")?)?;
    }
    if matches!(action, "run" | "check") {
        let preferred = if report["favoriteMode"] == "prefer" {
            report["favorites"].clone()
        } else {
            json!([])
        };
        launch(action, config, preferred, &dir, lock)?;
        return Ok(report);
    }
    check(&config)?;
    if r["preview"] != true {
        let bytes = commit_catalog(&dir, &lock, &catalog, original.as_deref())?;
        if let Some(batch) = batch {
            batch.record(original.as_deref(), &bytes);
        }
        if before.is_some() {
            report["live"] = json!(reload_routing(Some(&config), None, before.as_ref()).is_ok());
        } else if r["live"] == true && matches!(action, "routes" | "select") {
            report["live"] = json!(reload_routing(Some(&config), None, None).is_ok());
        }
    }
    Ok(report)
}
const GEO: &str = "/usr/libexec/veyra/geodata";
fn geo(req: &V) -> Result<V> {
    let mut command = Command::new(GEO);
    match req["operation"].as_str() {
        Some("status") => command.arg("status"),
        Some(op @ ("pause" | "daily")) => command.arg(op),
        Some(op @ ("update" | "rollback")) => match req["kind"].as_str() {
            Some(kind @ ("geosite" | "geoip")) => command.args(["start", op, kind]),
            _ => return Err("database"),
        },
        _ => return Err("operation"),
    };
    let out = command.output().map_err(|_| "geodata")?;
    if !out.status.success() {
        return Err("busy");
    }
    if out.stdout.is_empty() {
        return Ok(json!({"ok":true}));
    }
    serde_json::from_slice(&out.stdout).map_err(|_| "geodata")
}
fn rpc(input: &V) -> Result<V> {
    let raw = input["payload"]
        .as_str()
        .filter(|s| s.len() <= 131072)
        .ok_or("payload")?;
    let req: V = serde_json::from_str(raw).map_err(|_| "payload")?;
    if req.get("scheduled").is_some() {
        return Err("scheduler only");
    }
    match req["action"].as_str().ok_or("action")? {
        "route-upload" => pages::upload(&req),
        "geo" => geo(&req),
        "compare" => detect::compare(&req),
        action @ ("reset-flow" | "transport" | "forget-auto" | "backup" | "restore-backup"
        | "fetch-list" | "restore-favorites" | "inspect" | "favorites" | "toggle"
        | "select" | "policy" | "refresh" | "unsubscribe" | "subscribe" | "add"
        | "routes" | "rollback") => execute(action, &req),
        _ => Err("action"),
    }
}
fn main() {
    let command = env::args().nth(1).unwrap_or_default();
    let ui = matches!(command.as_str(), "ui-list" | "ui-rpc");
    let action = if ui { command[3..].to_owned() } else { command };
    if action == "due" && Path::new("/etc/veyra-geo/daily").exists() {
        let _ = Command::new(GEO).arg("due").output();
    }
    if action == "dns-upstreams" {
        let path = PathBuf::from(env::var_os("VEYRA_DIR").unwrap_or_else(|| "/etc/veyra".into()))
            .join("catalog.json");
        let routes = match File::open(path) {
            Ok(f) => read(f)
                .ok()
                .and_then(|b| serde_json::from_slice::<Catalog>(&b).ok())
                .map(|c| c.routes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(engine::Routes::default()),
            _ => None,
        };
        let profile = env::args().nth(2).unwrap_or_default();
        match routes.and_then(|r| r.dns_upstreams(&profile).ok()) {
            Some(text) => print!("{text}"),
            None => std::process::exit(1),
        }
        return;
    }
    if action == "watch" {
        detect::watch(&PathBuf::from(
            env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()),
        ));
        return;
    }
    if action == "filter" {
        match read(std::io::stdin())
            .and_then(|b| serde_json::from_slice::<V>(&b).map_err(|_| "config"))
            .and_then(|v| filter::render(&v["routing"]))
        {
            Ok(batch) => print!("{batch}"),
            Err(_) => std::process::exit(1),
        }
        return;
    }
    if action == "decisions" {
        let dir =
            PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
        let events = if metrics::read(&dir)["running"] == true {
            trace::lookup(&dir, "", "")
        } else {
            None
        };
        println!("{}", events.unwrap_or_else(|| json!([])));
        return;
    }
    if action == "sample-groups" {
        let dir =
            PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
        if groups::sample(&dir).is_err() {
            std::process::exit(1)
        }
        println!("{}", json!({"ok":true}));
        return;
    }
    if action == "metrics" {
        let dir =
            PathBuf::from(env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()));
        println!("{}", metrics::read(&dir));
        return;
    }
    let result = if ui && action == "list" {
        read(std::io::stdin()).and_then(|bytes| {
            if bytes.is_empty() {
                return execute("list", &V::Null);
            }
            let req: V = serde_json::from_slice(&bytes).map_err(|_| "request")?;
            if let Some(page) = req["page"].as_str() {
                pages::page(&serde_json::from_str(page).map_err(|_| "request")?)
            } else {
                execute("list", &V::Null)
            }
        })
    } else if matches!(
        action.as_str(),
        "sing-box-check"
            | "sing-box-list"
            | "sing-box-rollback"
            | "sing-box-run"
            | "dump"
            | "recover"
            | "usage"
            | "probe-pool"
            | "run"
            | "list"
            | "due"
            | "check"
            | "rollback"
    ) {
        execute(&action, &V::Null)
    } else {
        read(std::io::stdin())
            .and_then(|v| serde_json::from_slice::<V>(&v).map_err(|_| "request"))
            .and_then(|r| {
                if action == "rpc" {
                    rpc(&r)
                } else {
                    execute(&action, &r)
                }
            })
    };
    match result {
        Ok(mut v) => {
            if matches!(action.as_str(), "list" | "rpc") && v["nodes"].is_array() {
                let runtime = PathBuf::from(
                    env::var_os("VEYRA_RUN").unwrap_or_else(|| "/var/run/veyra".into()),
                );
                if let Ok(file) = File::open(runtime.join("active.json"))
                    && let Ok(bytes) = read(file)
                    && let Ok(active) = serde_json::from_slice(&bytes)
                {
                    if let Some(delta) = metrics::pool_delta(&v, &active) {
                        v["poolDelta"] = delta;
                    }
                    if detect::enabled(&runtime, &active) {
                        v["detected"] = json!(detect::domains(&active));
                    }
                }
            }
            if ui && let Err(error) = pages::snapshot(&mut v) {
                v = json!({"error":error});
            }
            println!("{v}")
        }
        Err(e) => {
            println!("{}", json!({"error":e}));
            std::process::exit(1)
        }
    }
}
