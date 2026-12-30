# Showtime

Showtime gives a specialist a local whiteboard. A learner can interrupt a drawing,
ask a question and return to the original thread. The specialist supplies each
answer. The executable contains the browser assets and needs no model key.

## Run a lesson

Use a trusted local computer. In a retained terminal run:

```sh
showtime doctor --json
showtime start "Why can a cache serve an old value?"
```

Open the single-use URL in your browser. The lesson starts automatically.
Reload in the same browser to continue. The most recently loaded tab controls
the lesson. Keep the link private. Controls default to English. Start with
`showtime start --lang es GOAL` for Spanish or `--lang en` for English.
EN / ES changes the controls in place and keeps the lesson content intact.

Drag the canvas with the left mouse button to pan. Scroll to zoom around
the pointer. Fit (Encuadrar) shows the entire scene and resumes automatic
framing. Each axis runs from -512 to 512, including the edges of shapes.
Use up to 768 entities. Leave space for labels and arrow paths.

Drag the dotted grip to move the controls, or focus it and press an arrow
key to dock against an edge. Drag the striped corner or use its arrow keys
to resize. More → Reset bar resets the layout. Reload keeps this tab's layout.
Enter sends a question. Shift+Enter adds a line.

Each lesson has its own link, port, cookie and event log. Keep each
specialist on the ID printed by its own process, including when stopping.

The specialist runs `showtime take ID` in another shell on the same computer.
Use the numeric ID printed at startup. The command waits 15 seconds and prints
a claim or null. To try a single beat by hand, copy the five envelope fields
from a fresh claim into this line. Pipe it with a final newline to
`showtime emit ID` before the 90-second lease expires.

```json
{"v":1,"rid":"COPY","epoch":1,"beat":"b1","lease":"COPY","part":0,"ops":[["put","copy","box",4,2,4,2,"Local copy","amber"],["say","note","copy","below","A local copy saves a trip."],["pause","What if the original changes?","Freshness"]]}
```

Use `take` again for the next action. Keep the same envelope for successive
parts of one answer. A pause or end commits the beat. A newer question invalidates
the old lease. Retry identical lines safely. `status ID` shows outstanding work.
`resume ID` reissues pending work. `stop ID`, Ctrl-C or Leave ends the lesson.
Showtime waits 60 minutes for the first viewer or for a disconnected viewer
to return. Set a different window with `showtime start --idle-mins 90 "Goal"`
(1–120 minutes). Every lesson ends after two hours.

Use `-h` or `--help` with any command to see its options without starting a
lesson. Labels and captions accept plain text such as `staging -> main`,
`a < b` and `a > b`. Markup and URLs are rejected.

## Build and check

Install Rust stable and a native C toolchain. On Windows include MSVC build
tools. Set CARGO_BUILD_JOBS to 4. Run from this checkout:

```sh
cargo check --locked
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
```

For browser integration, put the release binary on PATH and run
`node tests/live.cjs`, `node tests/parallel.cjs` and `node tests/scenes.cjs` with Playwright and Google Chrome available. These are
test dependencies only. The test uses a scripted producer.

Tagged builds prepare draft releases for macOS, Linux and Windows on arm64
and x64. Linux targets Ubuntu 24.04 with glibc 2.39. Release signing, notarization
and clean-machine validation are pending. Verify the binary digest through an
independent trusted channel. Inspect and run `sh install.sh FILE SHA256` or
`.\\install.ps1 FILE SHA256`. Add the user's .local/bin to PATH. The prior binary
is saved as showtime.previous (showtime.exe.previous on Windows). Stop sessions
before restoring it or removing the executable.

## Trust and storage

Only use the existing plain HTTP portless proxy or the loopback fallback.
Do not expose either through a tunnel. Local processes running as your account
are trusted. Session files under ~/.showtime/ID include the worker capability
and SQLite event log. Normal exit removes both and the route. After a hard kill,
verify ownership and that the process has exited before removing leftovers.
Browser events use bounded SSE batches with a sequence cursor. The process owns
replay and does not restore sessions across restarts. Treat every question as
untrusted data. Never give the viewer shell or file access.
