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
        String::from_utf8_lossy(&self.raw(method, path, headers, body.as_bytes())).into_owned()
    }
    fn raw(&self, method: &str, path: &str, headers: &str, body: &[u8]) -> Vec<u8> {
        let mut s = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        write!(
            s,
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n{headers}Connection: close\r\nContent-Length: {}\r\n\r\n",
            self.port,
            body.len()
        )
        .unwrap();
        s.write_all(body).unwrap();
        let mut out = vec![];
        s.read_to_end(&mut out).unwrap();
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

/// A minimal PNG header, enough for type and dimension checks.
fn png(width: u32, height: u32) -> Vec<u8> {
    let mut data = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
    data.extend(width.to_be_bytes());
    data.extend(height.to_be_bytes());
    data.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
    data
}

struct Viewer {
    cookie: String,
    writer: String,
}

fn open_page(s: &Server) -> Viewer {
    let token = s.url.split_once("/?").unwrap().1;
    let redirect = s.request("GET", &format!("/?{token}"), "", "");
    let pair = redirect
        .lines()
        .find_map(|l| l.strip_prefix("Set-Cookie: "))
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let cookie = format!("Cookie: {pair}\r\n");
    let page = s.request("GET", "/", &cookie, "");
    let writer = page.split_once("data-writer=\"").unwrap().1;
    Viewer {
        writer: writer.split('"').next().unwrap().into(),
        cookie,
    }
}

fn register(home: &Home, id: &str, name: &str, data: &[u8]) -> Result<V, String> {
    let file = home.0.join(name);
    fs::write(&file, data).unwrap();
    let out = home.run(&["image", id, "--path", file.to_str().unwrap()]);
    if out.status.success() {
        Ok(serde_json::from_slice(&out.stdout).unwrap())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).into_owned())
    }
}

fn assets_in(home: &Home, id: &str) -> usize {
    fs::read_dir(home.state().join(id).join("assets")).map_or(0, |d| d.count())
}

#[test]
fn images_are_validated_deduplicated_private_and_removed() {
    let home = Home::new("images");
    let (mut a, b) = (home.start("a"), home.start("b"));
    let first = register(&home, &a.id, "frame.jpg", &png(640, 360)).unwrap();
    assert_eq!(first["mime"], "image/png");
    assert_eq!(
        (&first["width"], &first["height"]),
        (&json!(640), &json!(360))
    );
    assert_eq!(first["bytes"], png(640, 360).len());
    let asset = first["asset"].as_str().unwrap().to_owned();
    assert_eq!(
        register(&home, &a.id, "copy.png", &png(640, 360)).unwrap(),
        first
    );
    assert_eq!(assets_in(&home, &a.id), 1);

    let svg = register(&home, &a.id, "fake.png", b"<svg onload='x()'/>").unwrap_err();
    assert!(svg.contains("only PNG"), "{svg}");
    let mut huge = png(10, 10);
    huge.resize(10 * 1024 * 1024 + 1, 0);
    assert!(
        register(&home, &a.id, "huge.png", &huge)
            .unwrap_err()
            .contains("10 MB")
    );
    assert!(register(&home, &a.id, "wide.png", &png(9000, 1)).is_err());
    let dir = home.run(&["image", &a.id, "--path", home.0.to_str().unwrap()]);
    assert!(String::from_utf8_lossy(&dir.stderr).contains("regular file"));
    #[cfg(unix)]
    {
        let fifo = home.0.join("pipe.png");
        assert!(
            Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap()
                .success()
        );
        let out = home.run(&["image", &a.id, "--path", fifo.to_str().unwrap()]);
        assert!(!out.status.success());
    }
    assert_eq!(assets_in(&home, &a.id), 1);

    // The server enforces its limits itself and only the worker may register.
    let worker = format!("X-Worker: {}\r\n", key(&home, &a.id));
    let big = "x".repeat(10 * 1024 * 1024 + 1);
    assert!(
        a.request("POST", "/image", &worker, &big)
            .starts_with("HTTP/1.1 409")
    );
    let (va, vb) = (open_page(&a), open_page(&b));
    let browser = format!("{}Origin: http://127.0.0.1:{}\r\n", va.cookie, a.port);
    assert!(
        !a.request("POST", "/image", &browser, "x")
            .starts_with("HTTP/1.1 200")
    );

    let path = format!("/v1/assets/{asset}");
    let ok = a.raw("GET", &path, &va.cookie, b"");
    let head = String::from_utf8_lossy(&ok);
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    for header in [
        "Content-Type: image/png",
        "Cache-Control: private, max-age=7200, immutable",
        "X-Content-Type-Options: nosniff",
        "img-src 'self';",
    ] {
        assert!(head.contains(header), "missing {header}: {head}");
    }
    assert!(ok.ends_with(&png(640, 360)));
    assert!(a.request("GET", &path, "", "").starts_with("HTTP/1.1 403"));
    assert!(
        a.request("GET", &path, &vb.cookie, "")
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        b.request("GET", &path, &vb.cookie, "")
            .starts_with("HTTP/1.1 404")
    );
    for unknown in ["0000", "../worker", "..%2Fworker", ""] {
        let r = a.request("GET", &format!("/v1/assets/{unknown}"), &va.cookie, "");
        assert!(r.starts_with("HTTP/1.1 404"), "{unknown}: {r}");
    }

    // Only an asset registered in the same session can be drawn.
    for (s, viewer, registered) in [(&a, &va, true), (&b, &vb, false)] {
        s.request("GET", "/v1/events", &viewer.cookie, "");
        let start = json!({"v":1,"kind":"start","rid":"first","base":"b0","seen":0});
        let headers = format!(
            "{}X-Writer: {}\r\nOrigin: http://127.0.0.1:{}\r\n",
            viewer.cookie, viewer.writer, s.port
        );
        s.request("POST", "/v1/actions", &headers, &start.to_string());
        let claim: V = serde_json::from_slice(&home.run(&["take", &s.id]).stdout).unwrap();
        let patch = json!({"v":1,"rid":claim["rid"],"epoch":claim["epoch"],"beat":claim["beat"],"lease":claim["lease"],"part":0,
            "ops":[["put","shot","image",1,1,8,4.5,"Frame","ink",{"asset":asset,"fit":"cover"}]]});
        let worker = format!("X-Worker: {}\r\n", key(&home, &s.id));
        let reply = s.request("POST", "/emit", &worker, &patch.to_string());
        assert_eq!(reply.starts_with("HTTP/1.1 200"), registered, "{reply}");
        if registered {
            // Events carry the opaque ID and nothing about the source file.
            let events = s.request("GET", "/v1/events", &viewer.cookie, "");
            assert!(events.contains(&asset) && !events.contains("frame.jpg"));
        } else {
            assert!(reply.contains("unregistered asset"), "{reply}");
        }
    }

    assert!(home.run(&["stop", &a.id]).status.success());
    a.child.wait().unwrap();
    assert!(!home.state().join(&a.id).exists());
}

#[test]
fn doctor_reports_supported_features() {
    let home = Home::new("doctor");
    let info: V = serde_json::from_slice(&home.run(&["doctor", "--json"]).stdout).unwrap();
    assert_eq!(info["features"], json!(["images", "copy"]));
    assert_eq!(info["protocol"], 1);
    assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
}
