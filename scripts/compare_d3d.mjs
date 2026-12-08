// Back-to-back D3D12 vs D3D11 video decode comparison on video-decode-display (no dependencies, Node 22+).
//
//   node scripts/compare_d3d.mjs --browser canary --src tearsofsteel_hevc.mp4 --renderer 2d --repeat 4 --rounds 3
//
//   --browser  stable | canary | <path to chrome.exe>            (default: canary)
//   --src      file name in data/                                 (default: tearsofsteel_hevc.mp4)
//   --renderer 2d | webgl | webgl2 | webgpu | none                (default: none)
//   --repeat   passes over the clip, decoder is NOT reset         (default: 4)
//   --rounds   how many D3D12/D3D11 pairs (order alternates)     (default: 5)
//   --seconds  also print the per-second fps series of every run
//   --accel    prefer-hardware | prefer-software | no-preference  (default: prefer-hardware)
//
// Each run starts a fresh Chrome (new profile, --disable-field-trial-config) with
// --enable-features=D3D12VideoDecoder (D3D12) or --disable-features=D3D12VideoDecoder (D3D11), loads the page
// with ?auto=1 and reads window.__result. The reported fps is the mean of the one-second buckets, without the first
// two (start-up ramp) and the last (partial) second.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, x, i, all) => {
    if (x.startsWith("--"))
      a.push([
        x.slice(2),
        all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : "1",
      ]);
    return a;
  }, []),
);
const opt = {
  browser: args.browser || "canary",
  src: args.src || "tearsofsteel_hevc.mp4",
  renderer: args.renderer || "none",
  repeat: Number(args.repeat || 4),
  rounds: Number(args.rounds || 5),
  accel: args.accel || "prefer-hardware",
};

function chromePath(b) {
  const lad = process.env.LOCALAPPDATA || "",
    pf = process.env.ProgramFiles || "C:/Program Files",
    pf86 = process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)";
  const table = {
    canary: [`${lad}/Google/Chrome SxS/Application/chrome.exe`],
    stable: [
      `${pf}/Google/Chrome/Application/chrome.exe`,
      `${pf86}/Google/Chrome/Application/chrome.exe`,
      `${lad}/Google/Chrome/Application/chrome.exe`,
    ],
  };
  const c = table[b] || [b];
  const found = c.find((p) => fs.existsSync(p));
  if (!found)
    throw new Error(`browser not found for "${b}" (tried ${c.join(", ")})`);
  return found;
}

// Static file server for the repo root (streams files, so the big LFS videos are fine).
function serve() {
  const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".mp4": "video/mp4",
  };
  const srv = http.createServer((req, res) => {
    const p = path.join(
      root,
      decodeURIComponent(new URL(req.url, "http://x").pathname),
    );
    if (
      !p.startsWith(root) ||
      !fs.existsSync(p) ||
      fs.statSync(p).isDirectory()
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": types[path.extname(p)] || "application/octet-stream",
      "content-length": fs.statSync(p).size,
    });
    fs.createReadStream(p).pipe(res);
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv)));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(port, p, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${p}`);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(200);
  }
  throw new Error("timeout " + p);
}

class CDP {
  constructor(url) {
    this.id = 0;
    this.p = new Map();
    this.h = [];
    this.ws = new WebSocket(url);
  }
  open() {
    return new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
      this.ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.id && this.p.has(m.id)) {
          const { ok, ko } = this.p.get(m.id);
          this.p.delete(m.id);
          m.error ? ko(new Error(m.error.message)) : ok(m.result);
        } else if (m.method) for (const f of this.h) f(m);
      };
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((ok, ko) => {
      this.p.set(id, { ok, ko });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
    });
    return r.result.value;
  }
}

async function run(exe, d3d12, pagePort) {
  const udd = fs.mkdtempSync(path.join(os.tmpdir(), "vd_"));
  const cdpPort = 9300 + Math.floor(Math.random() * 500);
  const flags = [
    `--remote-debugging-port=${cdpPort}`,
    "--remote-allow-origins=*",
    `--user-data-dir=${udd}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-field-trial-config",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    d3d12
      ? "--enable-features=D3D12VideoDecoder"
      : "--disable-features=D3D12VideoDecoder",
    "about:blank",
  ];
  const child = spawn(exe, flags, { stdio: "ignore" });
  try {
    const tabs = await json(cdpPort, "/json");
    const page = tabs.find((t) => t.type === "page");
    const cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.open();
    const url = `http://127.0.0.1:${pagePort}/video-decode-display/index.html?auto=1&src=${opt.src}&renderer=${opt.renderer}&repeat=${opt.repeat}&accel=${opt.accel}`;
    await cdp.send("Page.navigate", { url });
    const deadline = Date.now() + 15 * 60 * 1000;
    let result = null;
    while (Date.now() < deadline) {
      await sleep(1000);
      result = JSON.parse(
        (await cdp
          .eval("JSON.stringify(window.__result || null)")
          .catch(() => "null")) || "null",
      );
      if (result) break;
    }
    if (!result) throw new Error("no result (decode error or timeout)");
    cdp.ws.close();
    return result;
  } finally {
    child.kill();
    await sleep(1500);
    fs.rmSync(udd, { recursive: true, force: true });
  }
}

const exe = chromePath(opt.browser);
const srv = await serve();
const pagePort = srv.address().port;
console.log(
  `browser=${exe}\nsrc=${opt.src} renderer=${opt.renderer} repeat=${opt.repeat} accel=${opt.accel} rounds=${opt.rounds}`,
);
const res = { D3D11: [], D3D12: [] };
for (let r = 0; r < opt.rounds; r++) {
  for (const d3d12 of r % 2 === 0 ? [false, true] : [true, false]) {
    const name = d3d12 ? "D3D12" : "D3D11";
    try {
      const x = await run(exe, d3d12, pagePort);
      res[name].push(x.fps_mid);
      console.log(
        `round ${r} ${name}: ${x.fps_mid === null ? "n/a (clip too short, raise --repeat)" : x.fps_mid.toFixed(0) + " fps"} (${x.frames} frames, ${x.seconds.length} s)`,
      );
      if (args.seconds) console.log(`  per-second fps: ${x.seconds.join(" ")}`);
    } catch (e) {
      console.log(`round ${r} ${name}: FAILED ${e.message}`);
    }
  }
}
srv.close();
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2
    ? s[(s.length - 1) / 2]
    : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const a = res.D3D11.filter((v) => v !== null);
const b = res.D3D12.filter((v) => v !== null);
if (a.length && b.length) {
  for (const [label, f] of [
    ["median", median],
    ["mean", mean],
  ]) {
    console.log(
      `${label}: D3D11 ${f(a).toFixed(0)} fps  D3D12 ${f(b).toFixed(0)} fps  D3D12 vs D3D11: ${((f(b) / f(a) - 1) * 100).toFixed(2)}%`,
    );
  }
}
