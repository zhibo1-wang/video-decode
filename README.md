# video-decode

The W3C WebCodecs `video-decode-display` sample with the minimum changes needed to compare Chrome's
D3D12 and D3D11 video decoders (`--enable-features=D3D12VideoDecoder` vs `--disable-features=D3D12VideoDecoder`).

Commit 1 is the unmodified upstream sample (<https://w3c.github.io/webcodecs/samples/video-decode-display/>);
commit 2 is our page changes, so `git diff <commit1>..<commit2>` is the complete diff against upstream.
Everything else (data, `scripts/`, this README) is added after that.

## Layout

```
video-decode-display/   index.html, worker.js (changed), demuxer_mp4.js, renderer_*.js (unchanged)
third_party/mp4boxjs/   unchanged
data/                   *.mp4, stored in Git LFS (see below)
scripts/compare_d3d.mjs  back-to-back D3D12 vs D3D11 measurement
```

Serve the repository root with any static file server and open `/video-decode-display/index.html`
(for example `python -m http.server 8000`).

## Page changes

| What | How | Why |
|---|---|---|
| Rendering can be turned off | Renderer option "None (decode only)": frames are closed immediately; **it is the default** (upstream defaults to 2D) | Drawing shares the GPU-process thread with decode submission, so it affects what is measured. Off isolates the decoder. |
| Choose the video | `Video file` select (file names in `data/`); `Video Codec` label follows the selection | Upstream only has short clips; longer ones give a usable window. |
| Long enough measurement | `repeat=N` feeds the demuxed stream N times **without flushing or resetting the decoder**, so decoder re-initialization is not part of the measurement | Short single passes are dominated by start-up. Looping with a reset would add decoder re-creation to every loop. |
| Hardware decode | `hardwareAcceleration` is set to `prefer-hardware` (override with `accel=`) | Avoids a silent software fallback. |
| Usable numbers | One-second fps buckets; the `Result` row and `window.__result` (`{frames, repeat, seconds[], fps_mid}`) report the mean of the buckets without the first two (start-up ramp) and the last (partial) second | Upstream shows a running average that includes start-up and the end of the stream. |
| Automation | `auto=1` starts immediately | Lets scripts run the page without a click. |

URL parameters: `src=<file name>`, `renderer=2d|webgl|webgl2|webgpu|none`, `repeat=<N>`,
`accel=prefer-hardware|prefer-software|no-preference`, `auto=1`.
Example: `index.html?auto=1&src=tearsofsteel_hevc.mp4&renderer=none&repeat=4`.

## Videos and Git LFS

**All `data/*.mp4` files are stored in Git LFS.** They are:

- `bbb_video_{avc,hevc,vp9,av1}_frag.mp4` — the upstream Big Buck Bunny clips (short, ~1800 frames).
- `tearsofsteel_{avc,hevc,vp9,av1}.mp4` — Tears of Steel 720p, video only, 17616 frames (~734 s at 24 fps),
  one clip per codec, about 450 MB in total. One pass is short, so use `repeat=4` or more for a measurement window.

Without LFS you get small text pointer files instead of videos and the page fails to demux them.

```
git lfs install                     # once per machine
git clone <repo>                    # downloads the LFS files automatically
# if you cloned before installing LFS, or the files are tiny text files:
git lfs pull
# only some files:
git lfs pull --include="data/tearsofsteel_hevc.mp4"
```

## Measuring D3D12 vs D3D11

```
node scripts/compare_d3d.mjs --browser canary --src tearsofsteel_hevc.mp4 --renderer none --repeat 4 --rounds 5
```

- `--browser stable | canary | <path to chrome.exe>` (default `canary`)
- `--src` file name in `data/` (default `tearsofsteel_hevc.mp4`), `--renderer 2d|webgl|webgl2|webgpu|none` (default `none`),
  `--repeat N` (default 4), `--rounds N` (default 5), `--accel ...`

It starts a fresh Chrome profile per run with `--disable-field-trial-config`, alternates D3D12 on/off
(order flips every round), reads `window.__result`, and prints per-run fps plus the median and mean and the
D3D12-vs-D3D11 difference (prefer the median: one slow run, e.g. a background task, skews the mean). Needs Node 22+ (built-in `WebSocket` and `fetch`), no npm packages.

Keep the machine idle, plugged in, on the best-performance power mode, and no other Chrome running.

The script does **not** verify which backend is used. Check once by playing any video and opening
`chrome://media-internals`: the log should say "... is using D3D12 backend" (feature on) or the D3D11 backend (feature off).
