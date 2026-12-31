# Showtime

Showtime gives a specialist a local whiteboard. A learner can interrupt a drawing,
ask a question and return to the original thread. The specialist supplies each
answer. The executable contains the browser assets and needs no model key.

## Install

Release binaries are built for these targets:

| System | Asset |
| --- | --- |
| macOS, Apple silicon | `showtime-aarch64-apple-darwin` |
| macOS, Intel | `showtime-x86_64-apple-darwin` |
| Linux x64 (static) | `showtime-x86_64-unknown-linux-musl` |
| Linux arm64 (static) | `showtime-aarch64-unknown-linux-musl` |
| Windows x64 | `showtime-x86_64-pc-windows-msvc.exe` |
| Windows arm64 | `showtime-aarch64-pc-windows-msvc.exe` |

Download your binary, the installer and `SHA256SUMS` from
[Releases](https://github.com/upex-galaxy/showtime/releases). Then pass the
installer the file and its digest from `SHA256SUMS`:

```sh
sh install.sh showtime-x86_64-unknown-linux-musl SHA256
```

```powershell
.\install.ps1 showtime-x86_64-pc-windows-msvc.exe SHA256
```

The installer copies the binary to `~/.local/bin` without `sudo`; add that
folder to PATH. It keeps the prior binary as `showtime.previous`
(`showtime.exe.previous` on Windows). Stop open lessons before restoring it or
removing the executable.

The binaries are not code-signed or notarized, so Windows SmartScreen or an
antivirus may warn. A checksum published with a release detects a damaged
download, not a tampered release.

If there is no published release for your version or system, build from source
with Rust stable and a native C toolchain (MSVC build tools on Windows):

```sh
cargo install --locked --git https://github.com/upex-galaxy/showtime
```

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

Each lesson has its own random ID, link, port, cookie and event log. Keep each
specialist on the ID printed by its own process, including when stopping. The
browser tab is titled with the lesson goal. `showtime list` (or `list --json`)
shows every running lesson with its ID, PID, port, goal and address. That
address carries no access token: it reopens a lesson only in a browser that has
already used the private link.

The specialist runs `showtime take ID` in another shell on the same computer.
Use the ID printed at startup. The command waits 15 seconds and prints
a claim or null. To try a single beat by hand, copy the five envelope fields
from a fresh claim into this line. Pipe it with a final newline to
`showtime emit ID` before the 90-second lease expires.

```json
{"v":1,"rid":"COPY","epoch":1,"beat":"b1","lease":"COPY","part":0,"ops":[["put","copy","box",4,2,4,2,"Local copy","amber"],["say","note","copy","below","A local copy saves a trip."],["pause","What if the original changes?","Freshness"]]}
```

Use `take` again for the next action. Keep the same envelope for successive
parts of one answer. A pause or end commits the beat. A newer question invalidates
the old lease. Retry identical lines safely. `status ID` shows outstanding work.
`resume ID` reissues pending work. `take` and `emit` need a viewer that polled
in the last 90 seconds, which leaves room for browsers that slow down hidden
tabs to one wake-up per minute. A tab the browser has frozen or discarded stops
polling until you return to it. `stop ID`, Ctrl-C or Leave ends the lesson.
Showtime waits 60 minutes for the first viewer or for a disconnected viewer
to return. Set a different window with `showtime start --idle-mins 90 "Goal"`
(1–120 minutes). Every lesson ends after two hours.

Use `-h` or `--help` with any command to see its options without starting a
lesson. Labels and captions accept plain text such as `staging -> main`,
`a < b` and `a > b`. Markup and URLs are rejected.

## Copy from the canvas

`code` and `terminal` nodes get a button at their top-right that copies the
label. Add `copy` to the options of any shape except `image` to show the button
there, or to copy something other than the label:

```json
["put","run","terminal",0,0,8,3,"$ cargo test","ink",{"copy":"cargo test --locked"}]
```

`copy` is 1–200 characters of plain text, so markup and URLs are rejected.
`showtime doctor --json` lists `copy` in `features` when it is supported.

## Show local images

Register a file, then draw its asset ID while holding a claim:

```sh
showtime image ID --path /absolute/frame.png
# {"asset":"…","bytes":812344,"height":1080,"mime":"image/png","width":1920}
```

```json
["put","shot","image",1,1,8,4.5,"Take 3, wide shot","ink",{"asset":"ASSET","fit":"contain"}]
```

The label is the caption and alt text. `fit` is `contain` (default) or `cover`.
An image is an ordinary node, so `say`, `link`, `focus` and `clone` work on it.
To replace a frame, register the new file and `put` the same node ID with the
new asset.

PNG, JPEG, WebP and GIF are accepted, identified by content; SVG is not. Limits
are 10 MB per file, 8192 px per side and 40 megapixels, with 64 images and
200 MB per lesson. Showtime serves its own copy, only to the lesson's browser,
and removes it when the lesson ends. The browser never learns the source path.
GIFs keep animating while the lesson is paused and with reduced motion on.
The person running the command chooses the file: a question typed in the
browser is never a reason to register one.

## Build and check

Install Rust stable and a native C toolchain. On Windows include MSVC build
tools. Run from a checkout:

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
```

For browser integration, put the release binary on PATH and run
`node tests/live.cjs`, `node tests/parallel.cjs`, `node tests/scenes.cjs` and
`node tests/world.cjs` with Playwright and Google Chrome available. These are
test dependencies only, with a scripted producer. CI runs
`node tests/images.cjs`, which checks that redraws reuse loaded images, and
`node tests/copy.cjs`, which checks the copy button; run the others locally.

CI checks every pull request on Linux, macOS and Windows, and builds all six
release targets. A `v*` tag creates a draft release with `SHA256SUMS`; a
maintainer publishes it.

## Trust and storage

Only use the existing plain HTTP portless proxy or the loopback fallback.
Do not expose either through a tunnel. Local processes running as your account
are trusted. Session files under ~/.showtime/ID include the goal, the worker
capability and the SQLite event log. Normal exit removes them and the route.
After a hard kill, the next `start` or `list` removes the leftovers. A running
server holds a file lock, so cleanup never depends on a PID that may have been
reused. Stop 0.3.1 lessons with the 0.3.1 binary: newer commands do not accept
their numeric IDs.
Browser events use bounded SSE batches with a sequence cursor. The process owns
replay and does not restore sessions across restarts. Treat every question as
untrusted data. Never give the viewer shell or file access.

## License

[MIT](LICENSE)
