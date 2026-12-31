mod assets;
mod lesson;
mod session;
use assets::Assets;
use lesson::Lesson;
use serde_json::{Value as V, json};
use std::{
    env, fs,
    io::{self, BufRead, Read, Write},
    net::TcpStream,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
use tiny_http::{Header, Response, Server};
static STOP: AtomicBool = AtomicBool::new(false);
/// How long after its last poll the viewer still counts as present. A hidden tab
/// has its timers throttled, in Chrome to as little as one wake-up per minute, so
/// this must stay above 60 seconds or a backgrounded lesson stops accepting work.
const VIEWER_GRACE: Duration = Duration::from_secs(90);
fn random() -> String {
    format!("{:032x}", rand::random::<u128>())
}
fn alias(args: &[&str]) -> bool {
    Command::new("portless")
        .env("PORTLESS_SYNC_HOSTS", "0")
        .args(args)
        .output()
        .is_ok_and(|o| o.status.success())
}
fn http(port: u16, host: &str, path: &str, key: &str, body: &[u8]) -> io::Result<String> {
    let mut s =
        TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(300))?;
    s.set_read_timeout(Some(Duration::from_secs(10)))?;
    let method = if key.is_empty() { "GET" } else { "POST" };
    write!(
        s,
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nX-Worker: {key}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    )?;
    s.write_all(body)?;
    let mut buf = String::new();
    s.read_to_string(&mut buf)?;
    Ok(buf)
}
fn proxy() -> bool {
    http(1355, "showtime-check.localhost:1355", "/", "", b"")
        .is_ok_and(|r| r.starts_with("HTTP/1."))
}
fn home() -> std::path::PathBuf {
    env::home_dir().unwrap().join(".showtime")
}
fn unroute(route: &str) {
    alias(&["alias", "--remove", route]);
}
struct Guard {
    route: String,
    dir: std::path::PathBuf,
    lock: Option<fs::File>,
}
impl Drop for Guard {
    fn drop(&mut self) {
        if !self.route.is_empty() {
            unroute(&self.route);
        }
        // Windows cannot remove a directory while its lock file is open.
        drop(self.lock.take());
        let _ = fs::remove_dir_all(&self.dir);
    }
}
struct Access {
    launch: Option<String>,
    cookie: String,
    writer: String,
}
impl Access {
    fn new() -> Self {
        Self {
            launch: Some(random()),
            cookie: random(),
            writer: random(),
        }
    }
    fn redeem(&mut self, token: &str) -> bool {
        if self.launch.as_deref() != Some(token) {
            return false;
        }
        self.launch = None;
        true
    }
}
fn allowed(host: &str, named: &str, direct: &str, origin: &str, post: bool) -> bool {
    (host == named || host == direct)
        && (!origin.is_empty() || !post)
        && (origin.is_empty() || origin == format!("http://{host}"))
}
const CSP: &str = "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
fn headers<R: Read>(response: &mut Response<R>, mime: &str, cache: &str) {
    for (k, v) in [
        ("Content-Type", mime),
        ("Referrer-Policy", "no-referrer"),
        ("Cache-Control", cache),
        ("X-Content-Type-Options", "nosniff"),
        ("Content-Security-Policy", CSP),
    ] {
        response.add_header(Header::from_bytes(k, v).unwrap());
    }
}
/// Read a local image for registration. Only regular files are opened, so a
/// directory, device or FIFO cannot stall the command.
fn read_image(path: &str) -> Result<Vec<u8>, String> {
    let path = fs::canonicalize(path).map_err(|e| format!("cannot read {path}: {e}"))?;
    let regular = |m: io::Result<fs::Metadata>| m.is_ok_and(|m| m.is_file());
    if !regular(fs::metadata(&path)) {
        return Err("not a regular file".into());
    }
    let file = fs::File::open(&path).map_err(|e| e.to_string())?;
    if !regular(file.metadata()) {
        return Err("not a regular file".into());
    }
    let mut data = vec![];
    file.take(assets::MAX_BYTES as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() > assets::MAX_BYTES {
        return Err("image exceeds 10 MB".into());
    }
    Ok(data)
}
/// The goal, shortened and escaped for the browser tab.
fn page_title(goal: &str) -> String {
    let short: String = goal.chars().take(80).collect();
    if short.trim().is_empty() {
        return "Showtime · Cinema".into();
    }
    let safe = short
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!("{safe} · Showtime")
}
/// Goals are free text, so keep control sequences out of the terminal.
fn printable(text: &V) -> String {
    text.as_str()
        .unwrap_or("")
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}
fn list(as_json: bool) {
    let mut sessions = vec![];
    if home().exists() {
        let _registry = session::registry(&home()).unwrap();
        session::sweep(&home(), unroute);
        sessions = session::list(&home());
    }
    for s in &mut sessions {
        s.as_object_mut().unwrap().remove("route");
    }
    if as_json {
        println!("{}", V::Array(sessions));
    } else if sessions.is_empty() {
        println!("No active sessions.");
    } else {
        println!("{:<16}  {:>7}  {:>5}  GOAL  URL", "ID", "PID", "PORT");
        for s in sessions {
            println!(
                "{:<16}  {:>7}  {:>5}  {}  {}",
                printable(&s["id"]),
                s["pid"],
                s["port"],
                printable(&s["goal"]),
                printable(&s["url"])
            );
        }
    }
}
fn serve(goal: String, lang: &str, idle: Duration) {
    let server = Server::http("127.0.0.1:0").unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    let direct = format!("127.0.0.1:{port}");
    ctrlc::set_handler(|| STOP.store(true, Ordering::Relaxed)).unwrap();
    let registry = session::registry(&home()).unwrap();
    session::sweep(&home(), unroute);
    let id = session::new_id();
    let dir = home().join(&id);
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir).expect("session directory in use");
    let mut guard = Guard {
        route: String::new(),
        dir,
        lock: None,
    };
    let lock = session::lock_file(&guard.dir.join("lock")).unwrap();
    lock.lock().unwrap();
    guard.lock = Some(lock);
    let key = random();
    fs::write(guard.dir.join("worker"), &key).unwrap();
    let db = rusqlite::Connection::open(guard.dir.join("events.sqlite")).unwrap();
    db.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE log(event TEXT)")
        .unwrap();
    let cookie_id = random();
    let name = format!("showtime-{cookie_id}");
    let record = |dir: &std::path::Path, host: &str, route: &str| {
        let row = json!({"id":id,"pid":std::process::id(),"port":port,"goal":goal,"url":format!("http://{host}/"),"route":route});
        fs::write(dir.join("session.json"), row.to_string()).unwrap();
    };
    let mut host = direct.clone();
    if proxy() {
        // Recorded before registering, so a kill in between still gets cleaned up.
        record(&guard.dir, &host, &name);
        if alias(&["alias", &name, &port.to_string()]) {
            guard.route = name.clone();
            host = format!("{name}.localhost:1355");
        }
    }
    if guard.route.is_empty() {
        eprintln!("Portless unavailable, using loopback.");
    }
    record(&guard.dir, &host, &guard.route);
    drop(registry);
    let title = page_title(&goal);
    let mut auth = Access::new();
    let mut l = Lesson::new(goal.clone());
    let mut assets = Assets::new(&guard.dir);
    let start = Instant::now();
    let mut last = start;
    let url = format!("http://{host}/?k={}", auth.launch.as_ref().unwrap());
    println!("{}", json!({"id":id,"port":port,"url":url}));
    let cookie = format!("showtime_s_{cookie_id}={}", auth.cookie);
    let mut saved = 0;
    while !STOP.load(Ordering::Relaxed)
        && !l.closed
        && start.elapsed().as_secs() < 7200
        && last.elapsed() < idle
    {
        let Some(mut req) = server.recv_timeout(Duration::from_millis(100)).unwrap() else {
            continue;
        };
        let path = req.url().to_owned();
        let get = req.method().as_str() == "GET";
        let post = req.method().as_str() == "POST";
        let header = |n: &'static str| {
            req.headers()
                .iter()
                .find(|h| h.field.equiv(n))
                .map_or("", |h| h.value.as_str())
        };
        let ok = allowed(header("Host"), &host, &direct, header("Origin"), post);
        let worker = header("Host") == direct
            && post
            && header("Origin").is_empty()
            && header("X-Worker") == key;
        let connected = header("Cookie").split("; ").any(|s| s == cookie);
        let writer = connected && header("X-Writer") == auth.writer;
        if ok
            && get
            && connected
            && let Some(asset) = path.strip_prefix("/v1/assets/")
            && let Some((file, mime)) = assets.open(asset)
        {
            // Sent from its own thread so a large image never delays events.
            std::thread::spawn(move || {
                let mut response = Response::from_file(file).with_chunked_threshold(usize::MAX);
                headers(&mut response, mime, "private, max-age=7200, immutable");
                let _ = req.respond(response);
            });
            continue;
        }
        let mut body = String::new();
        let mut status = 200;
        let mut mime = "application/json";
        let mut set = false;
        let output = if !worker && !ok {
            status = 403;
            String::new()
        } else if get && path.starts_with("/?k=") {
            set = auth.redeem(&path[4..]);
            status = if set || connected { 303 } else { 403 };
            String::new()
        } else if get && path == "/" && connected {
            mime = "text/html; charset=utf-8";
            auth.writer = random();
            include_str!("index.html")
                .replace("@WRITER@", &auth.writer)
                .replace("@START@", if l.epoch == 0 { "yes" } else { "no" })
                .replace("@LANG@", lang)
                // Last, so that text in the goal is never treated as a placeholder.
                .replace("@TITLE@", &title)
        } else if get && path == "/" && header("Sec-Fetch-Site") == "cross-site" {
            // Strict cookies are withheld throughout a cross-site redirect chain.
            mime = "text/html; charset=utf-8";
            r#"<meta http-equiv="refresh" content="0;url=/">"#.into()
        } else if get && path == "/" {
            status = 403;
            mime = "text/plain; charset=utf-8";
            if lang == "es" {
                "Pedí un enlace nuevo para entrar."
            } else {
                "Ask for a new lesson link."
            }
            .into()
        } else if get && path == "/app.js" {
            mime = "text/javascript";
            include_str!("app.js").into()
        } else if get && path.starts_with("/v1/assets/") {
            status = if connected { 404 } else { 403 };
            String::new()
        } else if worker && path == "/image" {
            let mut data = vec![];
            let added = req
                .as_reader()
                .take(assets::MAX_BYTES as u64 + 1)
                .read_to_end(&mut data)
                .map_err(|_| "incomplete upload".to_owned())
                .and_then(|_| assets.add(&data, random()));
            match added {
                Ok(v) => {
                    l.assets.insert(v["asset"].as_str().unwrap().to_owned());
                    v.to_string()
                }
                Err(e) => {
                    status = 409;
                    json!({"error":e}).to_string()
                }
            }
        } else if get
            && connected
            && (path.starts_with("/v1/events?after=") || path == "/v1/events")
        {
            last = Instant::now();
            mime = "text/event-stream";
            let from = header("Last-Event-ID")
                .parse::<usize>()
                .or_else(|_| path.get(17..).unwrap_or("").parse())
                .unwrap_or(0);
            let mut data = format!("retry: 80\n: epoch {}\n\n", l.epoch);
            for e in l.events.iter().skip(from) {
                let row = format!("id: {}\ndata: {e}\n\n", e["seq"]);
                if data.len() + row.len() > 524288 {
                    break;
                }
                data.push_str(&row)
            }
            data
        } else if post
            && req
                .as_reader()
                .take(32769)
                .read_to_string(&mut body)
                .is_ok()
            && body.len() <= 32768
        {
            let a: V = serde_json::from_str(&body).unwrap_or(V::Null);
            let r: Result<V, String> = match path.as_str() {
                "/v1/actions" if writer => {
                    status = 202;
                    l.action(a)
                }
                "/take" if worker => {
                    Ok(if last.elapsed() < VIEWER_GRACE && auth.launch.is_none() {
                        l.take()
                    } else {
                        V::Null
                    })
                }
                "/emit" if worker && last.elapsed() < VIEWER_GRACE => l.emit(a),
                "/resume" if worker => {
                    let mut a = l.job["action"].clone();
                    if a.is_null() {
                        Err("no pending request".into())
                    } else {
                        a["rid"] = json!(format!("r{}", &random()[..20]));
                        if a["kind"] == "start" || a["kind"] == "next" {
                            a["kind"] = json!("resume")
                        }
                        l.action(a)
                    }
                }
                "/status" if worker => Ok(
                    json!({"events":l.events.len(),"connected":auth.launch.is_none(),"pending":!l.job.is_null(),"claimed":l.claim.is_some(),"viewerAge":last.elapsed().as_secs()}),
                ),
                "/stop" if worker => {
                    l.closed = true;
                    Ok(json!("closed"))
                }
                _ => {
                    status = 403;
                    Err("denied".into())
                }
            };
            match r {
                Ok(v) => v.to_string(),
                Err(e) => {
                    if status != 403 {
                        status = 409
                    }
                    json!({"error":e}).to_string()
                }
            }
        } else {
            status = 400;
            String::new()
        };
        if saved < l.events.len() {
            let tx = db.unchecked_transaction().unwrap();
            for e in &l.events[saved..] {
                tx.execute("INSERT INTO log VALUES (?)", [e.to_string()])
                    .unwrap();
            }
            tx.commit().unwrap();
            saved = l.events.len();
        }
        let mut response = Response::from_string(output).with_status_code(status);
        headers(&mut response, mime, "no-store");
        if status == 303 {
            response.add_header(Header::from_bytes("Location", "/").unwrap());
        }
        if set {
            response.add_header(
                Header::from_bytes(
                    "Set-Cookie",
                    format!("{cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=7200"),
                )
                .unwrap(),
            )
        }
        let _ = req.respond(response);
    }
}
fn lines(
    mut input: impl BufRead,
    mut send: impl FnMut(&str) -> Result<(), String>,
) -> Result<(), String> {
    loop {
        let mut b = String::new();
        let n = input
            .by_ref()
            .take(32769)
            .read_line(&mut b)
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        if n > 32768 || !b.ends_with('\n') {
            return Err("oversize or incomplete line".into());
        }
        serde_json::from_str::<V>(&b).map_err(|e| e.to_string())?;
        send(b.trim_end())?
    }
}
fn usage(cmd: &str) -> &'static str {
    match cmd {
        "start" => {
            "Usage: showtime start [--lang en|es] [--idle-mins N] [--terminal] [--] GOAL
Start a local lesson and print its ID and private link. Keep this process running.
  --lang en|es   Set the control language (default en).
  --idle-mins N  Wait for a first viewer or reconnection (1–120 minutes, default 60).
                  Lessons end after two hours regardless of activity.
  --terminal     Accepted for compatibility. The server runs in the foreground.
  --             Treat remaining arguments as the lesson goal."
        }
        "take" => {
            "Usage: showtime take ID\nWait up to 15 seconds for a lesson request. Prints a JSON claim or null."
        }
        "emit" => {
            "Usage: showtime emit ID\nRead newline-delimited JSON patches from standard input."
        }
        "image" => {
            "Usage: showtime image ID --path FILE\nRegister a local PNG, JPEG, WebP or GIF (10 MB, 8192 px per side) and print its asset ID."
        }
        "status" => {
            "Usage: showtime status ID\nPrint the lesson status and outstanding work as JSON."
        }
        "resume" => "Usage: showtime resume ID\nReissue the pending request for the lesson.",
        "stop" => "Usage: showtime stop ID\nClose the lesson and remove its local session data.",
        "list" => {
            "Usage: showtime list [--json]\nList running lessons and remove data left by dead ones.\n  --json         Print a JSON array."
        }
        "doctor" => {
            "Usage: showtime doctor [--json]\nPrint version, platform and proxy information. JSON is the default."
        }
        _ => {
            "Usage: showtime <start|list|take|emit|image|status|resume|stop|doctor> [options]\nRun showtime COMMAND --help for details."
        }
    }
}

fn start_options(mut args: &[String]) -> Result<(String, &str, Duration), String> {
    let mut lang = "en";
    let mut minutes = 60;
    while let Some(flag) = args.first() {
        let (key, inline) = flag
            .split_once('=')
            .map_or((flag.as_str(), None), |(k, v)| (k, Some(v)));
        match key {
            "--" if inline.is_none() => {
                args = &args[1..];
                break;
            }
            "--terminal" if inline.is_none() => args = &args[1..],
            "--lang" | "--idle-mins" => {
                let value = if let Some(value) = inline {
                    args = &args[1..];
                    value
                } else {
                    let value = args
                        .get(1)
                        .ok_or_else(|| format!("missing value for {key}"))?;
                    args = &args[2..];
                    value.as_str()
                };
                if key == "--lang" {
                    if !matches!(value, "en" | "es") {
                        return Err("expected --lang en or es".into());
                    }
                    lang = value;
                } else {
                    minutes = value
                        .parse::<u64>()
                        .ok()
                        .filter(|n| (1..=120).contains(n))
                        .ok_or("expected --idle-mins from 1 to 120")?;
                }
            }
            _ => break,
        }
    }
    Ok((args.join(" "), lang, Duration::from_secs(minutes * 60)))
}

fn main() -> Result<(), String> {
    let args: Vec<_> = env::args().collect();
    let cmd = args.get(1).map_or("", String::as_str);
    if args
        .iter()
        .skip(1)
        .take_while(|a| *a != "--")
        .any(|a| matches!(a.as_str(), "-h" | "--help"))
    {
        println!("{}\n  -h, --help     Show this help and exit.", usage(cmd));
        return Ok(());
    }
    match cmd {
        "doctor" => println!(
            "{}",
            json!({"version":env!("CARGO_PKG_VERSION"),"protocol":1,"os":env::consts::OS,"arch":env::consts::ARCH,"proxy":proxy(),"bridge":"cooperative","features":["images","copy"]})
        ),
        "start" => {
            let (goal, lang, idle) = start_options(&args[2..])?;
            serve(goal, lang, idle)
        }
        "list" => match args.get(2).map(String::as_str) {
            None => list(false),
            Some("--json") if args.len() == 3 => list(true),
            _ => return Err(usage("list").into()),
        },
        "take" | "emit" | "image" | "status" | "resume" | "stop" => {
            let id = args
                .get(2)
                .filter(|s| session::valid_id(s))
                .ok_or("session ID required")?;
            let record = session::open(&home(), id).ok_or("session closed")?;
            let port = record["port"]
                .as_u64()
                .and_then(|p| u16::try_from(p).ok())
                .ok_or("session closed")?;
            let dir = home().join(id);
            let key = fs::read_to_string(dir.join("worker")).map_err(|_| "session closed")?;
            let image = if cmd == "image" {
                match &args[3..] {
                    [flag, path] if flag == "--path" => Some(read_image(path)?),
                    _ => return Err(usage("image").into()),
                }
            } else {
                None
            };
            let start = Instant::now();
            let send = |body: &[u8]| loop {
                let r = http(
                    port,
                    &format!("127.0.0.1:{port}"),
                    &format!("/{cmd}"),
                    &key,
                    body,
                )
                .map_err(|e| e.to_string())?;
                let data = r.split_once("\r\n\r\n").ok_or("invalid response")?.1;
                if !r.starts_with("HTTP/1.1 200") {
                    return Err(data.into());
                }
                if cmd != "take" || data != "null" || start.elapsed().as_secs() >= 15 {
                    println!("{data}");
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(60))
            };
            if cmd == "emit" {
                lines(io::stdin().lock(), |line| send(line.as_bytes()))?
            } else {
                send(image.as_deref().unwrap_or(b"{}"))?
            }
            if cmd == "stop" {
                // Return once the server has removed its data.
                let start = Instant::now();
                while dir.exists() && start.elapsed().as_secs() < 5 {
                    std::thread::sleep(Duration::from_millis(20))
                }
            }
        }
        _ => {
            return Err(
                "showtime doctor --json | start GOAL | list | take|emit|image|status|resume|stop ID"
                    .into(),
            );
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn viewer_timeout() {
        assert_eq!(start_options(&[]).unwrap().2, Duration::from_secs(3600));
        let args = ["--lang=es", "--idle-mins", "90", "My lesson"].map(String::from);
        assert_eq!(
            start_options(&args).unwrap(),
            ("My lesson".into(), "es", Duration::from_secs(5400))
        );
        assert_eq!(
            start_options(&["--idle-mins=1".into()]).unwrap().2,
            Duration::from_secs(60)
        );
        for bad in ["0", "121", "-1", "x", ""] {
            assert!(start_options(&["--idle-mins".into(), bad.into()]).is_err());
        }
        assert!(start_options(&["--idle-mins".into()]).is_err());
    }
    #[test]
    fn framing() {
        let mut rows = vec![];
        lines(io::BufReader::with_capacity(1, &b"{}\r\n[1]\n"[..]), |s| {
            rows.push(s.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(rows, ["{}", "[1]"]);
        for bad in ["{\n", "{}", &" ".repeat(32769)] {
            assert!(lines(bad.as_bytes(), |_| Ok(())).is_err())
        }
    }
    #[test]
    fn boundaries() {
        let h = "localhost:123";
        for (host, o) in [(h, ""), (h, "http://else"), ("else", "http://else")] {
            assert!(!allowed(host, h, h, o, true))
        }
        let mut access = Access::new();
        let token = access.launch.clone().unwrap();
        assert!(!access.redeem("wrong"));
        assert!(access.redeem(&token));
        assert!(!access.redeem(&token));
        for ops in [
            json!([["put", "a", "box", 511, 1, 2, 1, "X", "blue"]]),
            json!([["say", "x", "absent", "below", "no"]]),
            json!([["pause", "<svg>", "x"]]),
            json!([["end", ["https://evil", "x"]]]),
        ] {
            assert!(lesson::apply(&mut json!({}), &ops).is_err())
        }
    }
    #[test]
    fn expired_claim_and_atomic_repair() {
        let mut l = Lesson::new("test".into());
        l.action(json!({"v":1,"kind":"start","rid":"first","base":"b0","seen":0}))
            .unwrap();
        let j = l.take();
        let mut p = json!({"v":1,"epoch":1,"rid":"first","lease":j["lease"],"beat":"b1","part":0,"ops":[["pause","Done?","Next"]]});
        l.claim = Some(Instant::now() - Duration::from_secs(91));
        assert!(l.emit(p.clone()).is_err());
        l.claim = Some(Instant::now());
        p["ops"] = json!([["put", "a", "box", 0, 0, 1, 1, "A", "ink"], ["bad"]]);
        assert!(l.emit(p.clone()).is_err());
        p["ops"] = json!([["drop", "a"]]);
        assert!(l.emit(p).is_err());
        assert!(l.job.is_null());
    }
    #[test]
    fn races() {
        let mut l = Lesson::new("test".into());
        let a = json!({"v":1,"kind":"start","rid":"first","base":"b0","seen":0});
        let r = l.action(a.clone()).unwrap();
        assert_eq!(l.action(a).unwrap(), r);
        for i in 0..100 {
            let j = l.take();
            let mut p = json!({"v":1,"epoch":j["epoch"],"rid":j["rid"],"lease":j["lease"],"beat":j["beat"],"part":0,"ops":[["put","a","box",1,1,1,1,"A","ink"]]});
            let mut bad = p.clone();
            bad["lease"] = json!("fake");
            assert!(l.emit(bad).is_err());
            bad = p.clone();
            bad["part"] = json!(1);
            assert!(l.emit(bad).is_err());
            let seen = l.emit(p.clone()).unwrap()["seen"].clone();
            assert!(l.emit(p.clone()).is_ok());
            l.action(json!({"v":1,"kind":"ask","rid":format!("q{i}"),"base":j["beat"],"seen":seen,"text":"why"})).unwrap();
            p["part"] = json!(1);
            assert!(l.emit(p).is_err())
        }
    }
}
