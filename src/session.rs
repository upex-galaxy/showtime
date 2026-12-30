//! Session state under ~/.showtime/<id>/. A server holds an exclusive lock on
//! `<id>/lock` for its whole life. The OS releases it however the process ends,
//! so liveness never depends on a PID or port that may have been reused.
use serde_json::Value as V;
use std::{
    fs::{self, File, OpenOptions},
    io,
    net::TcpStream,
    path::Path,
    time::Duration,
};

pub fn new_id() -> String {
    format!("{:016x}", rand::random::<u64>())
}

/// IDs become path components, so nothing but the generated form is accepted.
pub fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn lock_file(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

/// Serializes session creation and cleanup, so a sweep never sees a half-made one.
pub fn registry(home: &Path) -> io::Result<File> {
    fs::create_dir_all(home)?;
    let file = lock_file(&home.join(".lock"))?;
    file.lock()?;
    Ok(file)
}

/// True only when no server can be holding the session. Any doubt counts as alive.
fn dead(dir: &Path) -> bool {
    match File::open(dir.join("lock")) {
        // Shared, so that two readers probing a dead session do not block each other.
        Ok(file) => file.try_lock_shared().is_ok(),
        Err(e) => e.kind() == io::ErrorKind::NotFound,
    }
}

pub fn read(dir: &Path) -> Option<V> {
    serde_json::from_str(&fs::read_to_string(dir.join("session.json")).ok()?).ok()
}

/// Version 0.3.1 named the directory after the port and took no lock.
fn legacy_dead(name: &str) -> bool {
    name.len() <= 5
        && name.parse::<u16>().is_ok_and(|port| {
            TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(3))
                .is_err_and(|e| e.kind() == io::ErrorKind::ConnectionRefused)
        })
}

fn directories(home: &Path) -> impl Iterator<Item = (String, std::path::PathBuf)> {
    fs::read_dir(home)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| Some((e.file_name().into_string().ok()?, e.path())))
}

/// Remove what dead servers left behind. The caller holds the registry lock.
pub fn sweep(home: &Path, unroute: impl Fn(&str)) {
    for (name, dir) in directories(home) {
        if valid_id(&name) && dead(&dir) {
            if let Some(route) = read(&dir).as_ref().and_then(|s| s["route"].as_str())
                && route.starts_with("showtime-")
            {
                unroute(route);
            }
            let _ = fs::remove_dir_all(&dir);
        } else if legacy_dead(&name) {
            let _ = fs::remove_dir_all(&dir);
        }
    }
}

/// The record of a running session, or None once its server is gone.
pub fn open(home: &Path, id: &str) -> Option<V> {
    let dir = home.join(id);
    if !valid_id(id) || dead(&dir) {
        return None;
    }
    read(&dir)
}

pub fn list(home: &Path) -> Vec<V> {
    let mut all: Vec<V> = directories(home)
        .filter_map(|(name, _)| open(home, &name))
        .collect();
    all.sort_by_key(|s| s["id"].as_str().map(str::to_owned));
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ids_are_random_and_never_paths_or_ports() {
        let id = new_id();
        assert!(valid_id(&id));
        assert_ne!(id, new_id());
        for bad in [
            "",
            "57291",
            "../../../../etc0",
            "ABCDEF0123456789",
            "0123456789abcdef0",
        ] {
            assert!(!valid_id(bad), "{bad}");
        }
    }
}
