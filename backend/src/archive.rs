// Only a dedicated, mounted volume may receive statistics. Pin its directory
// while writing so unplugging it cannot redirect writes to the overlay.
use std::{
    fs,
    io::Read,
    os::unix::{fs::MetadataExt, io::AsRawFd},
    path::{Path, PathBuf},
};

pub struct Archive(fs::File);
impl Archive {
    pub fn open() -> Option<Self> {
        let volume = fs::File::open("/mnt/veyra-stats").ok()?;
        let meta = volume.metadata().ok()?;
        if !meta.is_dir()
            || fs::symlink_metadata("/mnt/veyra-stats").ok()?.is_symlink()
            || meta.uid() != 0
            || meta.mode() & 0o077 != 0
            || meta.dev() == fs::metadata("/mnt").ok()?.dev()
            || !fs::read_to_string("/proc/mounts")
                .ok()?
                .lines()
                .any(|line| {
                    let mut fields = line.split_whitespace();
                    fields.next().is_some_and(|s| s.starts_with("/dev/"))
                        && fields.next() == Some("/mnt/veyra-stats")
                        && matches!(
                            fields.next(),
                            Some("ext4" | "ext3" | "ext2" | "btrfs" | "f2fs")
                        )
                })
        {
            return None;
        }
        Some(Self(volume))
    }
    fn dir(&self) -> PathBuf {
        format!("/proc/self/fd/{}", self.0.as_raw_fd()).into()
    }
    pub fn restore<T: serde::de::DeserializeOwned>(&self, name: &str) -> Option<T> {
        let path = self.dir().join(name);
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > 2 * 1024 * 1024 {
            return None;
        }
        let mut data = Vec::new();
        fs::File::open(path)
            .ok()?
            .take(2 * 1024 * 1024)
            .read_to_end(&mut data)
            .ok()?;
        serde_json::from_slice(&data).ok()
    }
    pub fn store(
        &self,
        name: &str,
        now: u64,
        encode: impl FnOnce() -> serde_json::Result<Vec<u8>>,
    ) {
        if now < 1_700_000_000 {
            return;
        }
        let dir = self.dir();
        if let Ok(meta) = dir.join(name).symlink_metadata()
            && (!meta.is_file() || now.saturating_sub(meta.mtime() as u64) < 900)
        {
            return;
        }
        if let Ok(data) = encode()
            && data.len() <= 2 * 1024 * 1024
        {
            let _ = write(&dir, name, &data);
        }
    }
}

fn write(dir: &Path, name: &str, data: &[u8]) -> std::io::Result<()> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    let temp = dir.join(format!(".{name}.tmp"));
    let _ = fs::remove_file(&temp);
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    file.write_all(data)?;
    file.sync_all()?;
    fs::rename(temp, dir.join(name))?;
    fs::File::open(dir)?.sync_all()
}

use std::collections::BTreeMap;
type Hours<T> = BTreeMap<u64, BTreeMap<String, T>>;
impl Archive {
    pub fn merge<T: serde::de::DeserializeOwned>(
        &self,
        run: &Path,
        name: &str,
        hours: &mut Hours<T>,
        hour: u64,
        (window, limit): (u64, usize),
        valid: impl Fn(&str) -> bool,
    ) {
        let marker = run.join(format!("restored-{name}"));
        if marker.exists() {
            return;
        }
        if let Some(saved) = self.restore::<Hours<T>>(name) {
            for (h, bucket) in saved {
                if h <= hour
                    && hour - h < window
                    && bucket.len() <= limit
                    && bucket.keys().all(|key| valid(key))
                {
                    hours.entry(h).or_insert(bucket);
                }
            }
        }
        let _ = fs::write(marker, b"1");
    }
}

#[test]
fn snapshot_is_bounded_and_preserves_live_hours() {
    let root = std::env::temp_dir().join(format!("veyra-archive-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let archive = Archive(fs::File::open(&root).unwrap());
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    archive.store("sample", now, || {
        Ok(br#"{"1":{"a":1},"9":{"b":1},"10":{"a":3},"11":{"a":8},"12":{"a":1}}"#.to_vec())
    });
    archive.store("sample", now, || panic!("wrote twice"));
    let mut hours = Hours::<u64>::from([(11, BTreeMap::from([("a".into(), 9)]))]);
    archive.merge(&root, "sample", &mut hours, 11, (3, 1), |s| s == "a");
    assert_eq!(hours.len(), 2);
    assert_eq!(hours[&10]["a"], 3);
    assert_eq!(hours[&11]["a"], 9);
    fs::write(root.join("bad"), b"{").unwrap();
    assert!(archive.restore::<Hours<u64>>("bad").is_none());
    fs::File::create(root.join("large"))
        .unwrap()
        .set_len(2097153)
        .unwrap();
    assert!(archive.restore::<Hours<u64>>("large").is_none());
    fs::remove_dir_all(root).unwrap();
}
