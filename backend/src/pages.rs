// rpcd has a smaller message budget than the route catalog. Keep one bounded
// upload and one read snapshot in private RAM; never stage subscription URLs.
use super::{Result, V, json, save};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::PathBuf,
};
use veyra::engine::ROUTE_BYTES;
const PAGE: usize = 48 * 1024;

fn store() -> Result<(PathBuf, File)> {
    let dir = std::env::temp_dir().join("veyra-pages");
    match fs::DirBuilder::new().mode(0o700).create(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err("storage"),
        _ => (),
    }
    let m = fs::symlink_metadata(&dir).map_err(|_| "storage")?;
    if !m.is_dir()
        || m.mode() & 0o077 != 0
        || m.uid() != fs::metadata("/proc/self").map_err(|_| "storage")?.uid()
    {
        return Err("permissions");
    }
    let lock = File::open(&dir).map_err(|_| "storage")?;
    lock.lock().map_err(|_| "busy")?;
    Ok((dir, lock))
}
pub fn snapshot(report: &mut V) -> Result<()> {
    if !report["routes"].is_object() {
        return Ok(());
    }
    let bytes = serde_json::to_vec(&report["routes"]).map_err(|_| "encode")?;
    if bytes.len() <= PAGE {
        return Ok(());
    }
    let version = report["routeVersion"].as_str().ok_or("routes")?;
    let (dir, _lock) = store()?;
    save(&dir, "version", b"")?;
    save(&dir, "routes", &bytes)?;
    save(&dir, "version", version.as_bytes())?;
    report["routes"] = V::Null;
    report["routeBytes"] = json!(bytes.len());
    Ok(())
}
pub fn page(req: &V) -> Result<V> {
    let (dir, _lock) = store()?;
    let version = fs::read_to_string(dir.join("version")).map_err(|_| "state changed")?;
    if version.is_empty() || req["routeVersion"] != version {
        return Err("state changed");
    }
    let offset = req["offset"]
        .as_u64()
        .filter(|n| *n < ROUTE_BYTES as u64)
        .ok_or("offset")?;
    let mut file = File::open(dir.join("routes")).map_err(|_| "storage")?;
    let mut data = Vec::new();
    file.seek(SeekFrom::Start(offset))
        .and_then(|_| file.take(PAGE as u64).read_to_end(&mut data))
        .map_err(|_| "read")?;
    Ok(json!({"chunk":STANDARD.encode(data)}))
}
pub fn upload(req: &V) -> Result<V> {
    let (dir, lock) = store()?;
    let path = dir.join("upload");
    let offset = req["offset"].as_u64().ok_or("offset")?;
    let data = STANDARD
        .decode(req["chunk"].as_str().ok_or("payload")?)
        .map_err(|_| "payload")?;
    if data.is_empty() || data.len() > PAGE || offset > (ROUTE_BYTES - data.len()) as u64 {
        return Err("route limit");
    }
    let token = if offset == 0 {
        let mut bytes = [0; 16];
        File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut bytes))
            .map_err(|_| "storage")?;
        let token = STANDARD.encode(bytes);
        save(&dir, "token", token.as_bytes())?;
        save(&dir, "upload", &data)?;
        token
    } else {
        let token = fs::read_to_string(dir.join("token")).map_err(|_| "busy")?;
        if req["token"] != token || fs::metadata(&path).map_err(|_| "busy")?.len() != offset {
            return Err("busy");
        }
        OpenOptions::new()
            .append(true)
            .open(&path)
            .and_then(|mut f| f.write_all(&data))
            .map_err(|_| "storage")?;
        token
    };
    if req["finish"] != true {
        return Ok(json!({"token":token}));
    }
    let version = req["routeVersion"].as_str().ok_or("state changed")?;
    let file = File::open(&path).map_err(|_| "storage")?;
    fs::remove_file(path).map_err(|_| "storage")?;
    drop(lock);
    let routes: V = serde_json::from_slice(&super::read(file)?).map_err(|_| "routes")?;
    let mut args = json!({"routeVersion":version,"live":req["live"]==true});
    args["routes"] = routes;
    super::execute("routes", &args)
}
