//! Several real servers sharing one isolated home directory, over loopback.
use serde_json::{Value as V, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    time::Duration,
};

struct Home(PathBuf);
impl Home {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("showtime-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn state(&self) -> PathBuf {
        self.0.join(".showtime")
    }
    fn command(&self, args: &[&str]) -> Command {
        let mut c = Command::new(env!("CARGO_BIN_EXE_showtime"));
        // An empty PATH keeps the tests away from a real portless proxy.
        c.env("HOME", &self.0)
            .env("USERPROFILE", &self.0)
            .env("PATH", "")
            .args(args);
        c
    }
    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().unwrap()
    }
    fn list(&self) -> Vec<V> {
        let out = self.run(&["list", "--json"]);
        assert!(out.status.success());
        serde_json::from_slice(&out.stdout).unwrap()
    }
    fn start(&self, goal: &str) -> Server {
        let mut child = self
            .command(&["start", goal])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let info: V = serde_json::from_str(&line).unwrap();
        Server {
            child,
            id: info["id"].as_str().unwrap().into(),
            port: info["port"].as_u64().unwrap() as u16,
            url: info["url"].as_str().unwrap().into(),
        }
    }
}
impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Server {
    child: Child,
    id: String,
    port: u16,
    url: String,
}
impl Server {
    /// SIGKILL on Unix and TerminateProcess on Windows: no cleanup runs.
    fn kill(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
    }
    fn request(&self, method: &str, path: &str, headers: &str, body: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        write!(
            s,
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{headers}Connection: close\r\nContent-Length: {}\r\n\r\n{body}",
            self.port,
            body.len()
        )
        .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn key(home: &Home, id: &str) -> String {
    fs::read_to_string(home.state().join(id).join("worker")).unwrap()
}

fn ids(sessions: &[V]) -> Vec<&str> {
    sessions.iter().map(|s| s["id"].as_str().unwrap()).collect()
}

fn orphan(dir: &Path, port: u16) {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join("lock"), "").unwrap();
    fs::write(dir.join("worker"), "stale").unwrap();
    let id = dir.file_name().unwrap().to_str().unwrap();
    fs::write(
        dir.join("session.json"),
        json!({"id":id,"pid":1,"port":port,"goal":"gone"}).to_string(),
    )
    .unwrap();
}

#[test]
fn concurrent_sessions_stay_isolated() {
    let home = Home::new("isolation");
    let (mut a, b) = (home.start("Buggy"), home.start("Studio"));
    for s in [&a, &b] {
        assert_eq!(s.id.len(), 16);
        assert!(s.id.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(s.id, s.port.to_string());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(home.state().join(&s.id))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o700);
        }
    }
    assert_ne!(a.id, b.id);
    assert_ne!(a.port, b.port);

    let all = home.list();
    assert_eq!(all.len(), 2);
    for s in [&a, &b] {
        let row = all.iter().find(|r| r["id"] == s.id.as_str()).unwrap();
        assert_eq!(row["port"], s.port);
        assert_eq!(row["pid"], s.child.id());
        assert_eq!(row["url"], format!("http://127.0.0.1:{}/", s.port));
        assert!(row.get("route").is_none());
    }
    let table = String::from_utf8(home.run(&["list"]).stdout).unwrap();
    assert!(table.contains("Buggy") && table.contains("Studio") && table.contains(&a.id));
    assert!(!table.contains("?k="));

    // One session's worker key opens nothing on the other.
    let foreign = format!("X-Worker: {}\r\n", key(&home, &a.id));
    assert!(
        b.request("POST", "/status", &foreign, "{}")
            .starts_with("HTTP/1.1 403")
    );

    assert!(home.run(&["stop", &a.id]).status.success());
    assert!(!home.state().join(&a.id).exists());
    a.child.wait().unwrap();
    assert!(!home.run(&["status", &a.id]).status.success());
    assert!(home.run(&["status", &b.id]).status.success());
    assert_eq!(ids(&home.list()), [b.id.as_str()]);
}

#[test]
fn killed_sessions_are_swept_and_a_reused_port_never_collides() {
    let home = Home::new("orphans");
    let mut a = home.start("killed");
    let b = home.start("survivor");
    a.kill();
    assert!(home.state().join(&a.id).exists());
    assert!(!home.run(&["status", &a.id]).status.success());
    assert_eq!(ids(&home.list()), [b.id.as_str()]);
    assert!(!home.state().join(&a.id).exists());

    // A leftover that claims the port a live server now owns.
    let stale = home.state().join("00000000000000aa");
    orphan(&stale, b.port);
    let out = home.run(&["stop", "00000000000000aa"]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("session closed"));
    assert!(home.run(&["status", &b.id]).status.success());

    // Starting a lesson sweeps as well.
    let c = home.start("next");
    assert!(!stale.exists());
    assert!(home.state().join(&b.id).exists() && home.state().join(&c.id).exists());
}

#[test]
fn old_port_named_directories_are_removed_only_when_nothing_listens() {
    let home = Home::new("legacy");
    let busy = TcpListener::bind("127.0.0.1:0").unwrap();
    let live = home
        .state()
        .join(busy.local_addr().unwrap().port().to_string());
    let free = TcpListener::bind("127.0.0.1:0").unwrap();
    let gone = home
        .state()
        .join(free.local_addr().unwrap().port().to_string());
    drop(free);
    let unrelated = home.state().join("notes");
    for dir in [&live, &gone, &unrelated] {
        fs::create_dir_all(dir).unwrap();
    }
    assert!(home.list().is_empty());
    assert!(live.exists() && unrelated.exists() && !gone.exists());
}

#[test]
fn tab_shows_the_goal_and_a_quiet_viewer_stays_present() {
    let home = Home::new("viewer");
    let s = home.start("Cache <b> & @WRITER@");
    let token = s.url.split_once("/?").unwrap().1;
    let redirect = s.request("GET", &format!("/?{token}"), "", "");
    let cookie = redirect
        .lines()
        .find_map(|l| l.strip_prefix("Set-Cookie: "))
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let cookie = format!("Cookie: {cookie}\r\n");
    let page = s.request("GET", "/", &cookie, "");
    assert!(page.contains("<title>Cache &lt;b&gt; &amp; @WRITER@ · Showtime</title>"));
    let writer = page.split_once("data-writer=\"").unwrap().1;
    let writer = writer.split('"').next().unwrap();
    s.request("GET", "/v1/events", &cookie, "");
    let start = json!({"v":1,"kind":"start","rid":"first","base":"b0","seen":0}).to_string();
    let headers = format!(
        "{cookie}X-Writer: {writer}\r\nOrigin: http://127.0.0.1:{}\r\n",
        s.port
    );
    assert!(
        s.request("POST", "/v1/actions", &headers, &start)
            .starts_with("HTTP/1.1 202")
    );
    // Longer than the old five second window, with no poll in between.
    std::thread::sleep(Duration::from_secs(6));
    let claim: V = serde_json::from_slice(&home.run(&["take", &s.id]).stdout).unwrap();
    assert_eq!(claim["goal"], "Cache <b> & @WRITER@");
}
