use std::{
    fs,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[test]
fn help_exits_without_starting_a_lesson() {
    let home = std::env::temp_dir().join(format!("showtime-help-{}", std::process::id()));
    fs::create_dir(&home).unwrap();
    for cmd in [
        "start", "list", "take", "emit", "image", "status", "resume", "stop", "doctor",
    ] {
        for flag in ["--help", "-h"] {
            let mut child = Command::new(env!("CARGO_BIN_EXE_showtime"))
                .env("HOME", &home)
                .env("USERPROFILE", &home)
                .args([cmd, flag])
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let start = Instant::now();
            while child.try_wait().unwrap().is_none() {
                if start.elapsed() > Duration::from_secs(5) {
                    child.kill().unwrap();
                    child.wait().unwrap();
                    panic!("{cmd} {flag} did not exit");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success());
            let text = String::from_utf8(output.stdout).unwrap();
            assert!(text.starts_with(&format!("Usage: showtime {cmd}")));
            assert!(!text.contains("http://"));
            assert!(!home.join(".showtime").exists());
        }
    }
    fs::remove_dir(home).unwrap();
}
