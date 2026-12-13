// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-fetch -- standalone Promise-based Playwright profiling harness.
// Uses an isolated server and real Chromium to measure nested boards and image-heavy canvases.
// Compare profiling runs only with other profiling runs: tracing changes frame timings.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";

import { prepareHome, SCENARIO_MACHINE_ENV } from "../../scenarios/start-app.ts";
import { makeAssets, makeBoard, parseCase, type RenderAssetFile } from "./renderFixture.ts";

const HERE = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const OWN_CHECKOUT = NodePath.resolve(HERE, "../../..");
const REPLAY_AGENT = NodePath.join(OWN_CHECKOUT, "apps/server/scripts/dev-replay-agent.ts");
const VIEWPORT = { width: 1600, height: 1000 };
const DEFAULT_CASES = ["shapes-1000", "shapes-5000", "shapes-20000", "images-600", "images-3000"];
const LOAD_TIMEOUT_MS = 180_000;

const argv = process.argv.slice(2);
const command = argv[0];
const flag = (name: string) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};
const has = (name: string) => argv.includes(name);
const positional = argv
  .slice(1)
  .filter((arg, i, all) => !arg.startsWith("--") && !all[i - 1]?.startsWith("--"));

function log(message: string) {
  process.stderr.write(`[design-metrics] ${message}\n`);
}

function run(
  program: string,
  args: ReadonlyArray<string>,
  options: { cwd?: string; env?: NodeJS.ProcessEnv; allowFail?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(program, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-20_000)));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 && !options.allowFail) {
        reject(
          new Error(
            `${program} ${args.slice(0, 3).join(" ")} exited ${code}: ${stderr.slice(-2000)}`,
          ),
        );
      } else resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function descendants(pid: number): number[] {
  const children = new Map<number, number[]>();
  for (const entry of NodeFS.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = NodeFS.readFileSync(`/proc/${entry}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      children.set(parent, [...(children.get(parent) ?? []), Number(entry)]);
    } catch {}
  }
  const out: number[] = [];
  const walk = (p: number) => {
    for (const child of children.get(p) ?? []) {
      out.push(child);
      walk(child);
    }
  };
  walk(pid);
  return out;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address ? resolve(address.port) : reject(),
      );
    });
  });
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(what: string, probe: () => Promise<T | undefined>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch {}
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

async function buildWeb(checkout: string) {
  const web = NodePath.join(checkout, "apps/web");
  log(`building ${web} for production...`);
  const env = { ...process.env };
  delete env.VITE_HTTP_URL;
  delete env.VITE_WS_URL;
  delete env.T3CODE_WEB_SOURCEMAP;
  env.PATH = `${NodePath.join(checkout, "node_modules/.bin")}:${env.PATH}`;
  await run("vp", has("--unminified") ? ["build", "--minify", "false"] : ["build"], {
    cwd: web,
    env,
  });
  if (!NodeFS.existsSync(NodePath.join(web, "dist/index.html"))) {
    throw new Error(`${web}/dist has no index.html after the build`);
  }
}

interface Seeded {
  readonly checkout: string;
  readonly origin: string;
  readonly environmentId: string;
  readonly newPairingUrl: () => Promise<string>;
  readonly threads: Record<string, string>;
  readonly stop: () => Promise<void>;
}

let assetCache: Promise<RenderAssetFile[]> | null = null;

/** Generating 300 photo-sized JPEGs takes minutes, so they are kept between runs. */
async function cachedAssets(dir: string, count: number, scale: number): Promise<RenderAssetFile[]> {
  const index = NodePath.join(dir, "index.json");
  if (NodeFS.existsSync(index)) {
    const assets = JSON.parse(NodeFS.readFileSync(index, "utf8")) as RenderAssetFile["asset"][];
    if (assets.length >= count) {
      return assets.slice(0, count).map((asset) => {
        const fileName = `${asset.id}.jpg`;
        return { asset, fileName, bytes: NodeFS.readFileSync(NodePath.join(dir, fileName)) };
      });
    }
  }
  log(`generating ${count} images (cached in ${dir})...`);
  const files = await makeAssets(count, scale);
  NodeFS.mkdirSync(dir, { recursive: true });
  for (const file of files) NodeFS.writeFileSync(NodePath.join(dir, file.fileName), file.bytes);
  NodeFS.writeFileSync(index, JSON.stringify(files.map((file) => file.asset)));
  return files;
}

async function startSeededServer(
  checkout: string,
  root: string,
  cases: ReadonlyArray<string>,
): Promise<Seeded> {
  NodeFS.mkdirSync(root, { recursive: true });
  const home = NodeFS.mkdtempSync(NodePath.join(root, "run-"));
  const baseDir = NodePath.join(home, "base");
  await Effect.runPromise(prepareHome(baseDir).pipe(Effect.provide(NodeServices.layer)));
  const settingsFile = NodePath.join(baseDir, "userdata/settings.json");
  const settings = JSON.parse(NodeFS.readFileSync(settingsFile, "utf8"));
  settings.providerInstances = {
    ...settings.providerInstances,
    devReplay: {
      displayName: "Replay (dev)",
      driver: "acpRegistry",
      config: { source: "local", commandPath: process.execPath, commandArgs: [REPLAY_AGENT] },
    },
  };
  NodeFS.writeFileSync(settingsFile, JSON.stringify(settings));

  const dropped = new Set(["T3CODE_HOME", "XDG_CONFIG_HOME", "VITE_HTTP_URL", "VITE_WS_URL"]);
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !dropped.has(key))),
    HOME: home,
    USERPROFILE: home,
    PATH: [NodePath.join(baseDir, "bin"), process.env.PATH ?? ""].join(":"),
    OTEL_SDK_DISABLED: "true",
    T3CODE_DEV_SEED: "0",
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    ...SCENARIO_MACHINE_ENV,
  };
  const serverDir = NodePath.join(checkout, "apps/server");
  const port = await freePort();
  const child = NodeChildProcess.spawn(
    process.execPath,
    ["src/bin.ts", "serve", "--base-dir", baseDir, "--port", `${port}`, "--host", "127.0.0.1"],
    { cwd: serverDir, env, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-8_000)));
  const pid = child.pid!;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    const spawned = descendants(pid);
    child.kill("SIGTERM");
    await Promise.race([new Promise((r) => child.once("exit", r)), sleep(10_000)]);
    for (const p of [pid, ...spawned]) {
      try {
        process.kill(p, "SIGKILL");
      } catch {}
    }
    NodeFS.rmSync(home, { recursive: true, force: true });
  };
  cleanups.push(stop);
  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitFor(
      "the server to serve the web app",
      async () => ((await fetch(`${origin}/`)).ok ? true : undefined),
      120_000,
    );
    await waitFor(
      "the server runtime state",
      async () =>
        NodeFS.existsSync(NodePath.join(baseDir, "userdata/server-runtime.json"))
          ? true
          : undefined,
      120_000,
    );
  } catch (error) {
    NodeFS.writeFileSync(NodePath.join(root, "server-stderr.log"), stderr);
    throw new Error(`${(error as Error).message}; server stderr in ${root}/server-stderr.log`, {
      cause: error,
    });
  }

  const cli = (args: ReadonlyArray<string>, allowFail = false) =>
    run(process.execPath, ["src/bin.ts", ...args, "--base-dir", baseDir], {
      cwd: serverDir,
      env,
      allowFail,
    });

  // --asset-scale shrinks every image, to see how much of a load is decoding full-size photos.
  const assetScale = Number(flag("--asset-scale") ?? 1);
  assetCache ??= cachedAssets(NodePath.join(root, `assets-v1-${assetScale}`), 300, assetScale);
  const assets = await assetCache;
  const threads: Record<string, string> = {};
  log(`seeding ${cases.length} boards...`);
  for (const name of cases) {
    const spec = parseCase(name);
    const project = NodePath.join(home, "projects", name);
    NodeFS.mkdirSync(project, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(project, "README.md"), `# ${name}\n`);
    await cli(["project", "add", project, "--title", `Design ${name}`]);
    let started: { stdout: string } | undefined;
    for (let attempt = 0; attempt < 60; attempt++) {
      const result = await cli(
        [
          "thread",
          "start",
          project,
          "Start",
          "--title",
          `Design ${name}`,
          "--provider",
          "devReplay",
          "--model",
          "multi-turn",
          "--wait",
          "--json",
        ],
        true,
      );
      if (result.code === 0 || result.code === 2) {
        started = result;
        break;
      }
      if (!result.stderr.includes("not advertised")) throw new Error(result.stderr.slice(-2000));
      await sleep(2_000);
    }
    if (!started) throw new Error("thread start never succeeded");
    const threadId = JSON.parse(started.stdout).threadId as string;
    threads[name] = threadId;
    const shown = JSON.parse(
      (await cli(["thread", "show", threadId, "--messages", "0", "--json"])).stdout,
    );
    const projectId: string = shown.thread?.projectId ?? shown.projectId;
    if (!projectId)
      throw new Error(`no projectId in thread show output: ${Object.keys(shown.thread ?? shown)}`);
    const boardKey = `project:${projectId}`;
    const dir = NodePath.join(
      baseDir,
      "userdata/design",
      NodeCrypto.createHash("sha256").update(boardKey).digest("hex"),
    );
    const caseAssets = assets.slice(0, spec.distinctAssets);
    const board = makeBoard(
      spec,
      boardKey,
      caseAssets.map((file) => file.asset),
    );
    NodeFS.mkdirSync(NodePath.join(dir, "assets"), { recursive: true });
    for (const file of caseAssets) {
      NodeFS.writeFileSync(NodePath.join(dir, "assets", file.fileName), file.bytes);
    }
    const recordRevs = Object.fromEntries([
      ...board.pages.map((page) => [page.id, 1] as const),
      ...board.nodes.map((node) => [node.id, 1] as const),
    ]);
    const assetRevs = Object.fromEntries(board.assets.map((asset) => [asset.id, 1] as const));
    NodeFS.writeFileSync(
      NodePath.join(dir, "board.json"),
      JSON.stringify({ ...board, recordRevs, assetRevs }),
    );
  }
  /** Pairing links are single use, so each attempt mints its own. */
  const newPairingUrl = async () => {
    const pair = await cli(["pair", "--label", "design-metrics"]);
    const url = /https?:\/\/\S+\/pair#token=\S+/.exec(pair.stdout)?.[0];
    if (!url) throw new Error("pair printed no pairing URL");
    return url;
  };
  const environmentId = (
    (await (await fetch(`${origin}/.well-known/t3/environment`)).json()) as {
      environmentId: string;
    }
  ).environmentId;
  return { checkout, origin, environmentId, newPairingUrl, threads, stop };
}

const cleanups: Array<() => Promise<void>> = [];
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void Promise.all(cleanups.map((stop) => stop().catch(() => {}))).finally(() =>
      process.exit(130),
    );
  });
}

/** Installed before the app loads: frame intervals, long animation frames and DOM mutations. */
const INSTALL_PROBE = `(() => {
  performance.setResourceTimingBufferSize(100000);
  const probe = (window.__designProbe = {
    loafs: [], frames: [], recording: false, lastMutation: 0, mutations: 0,
  });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      probe.loafs.push({
        start: entry.startTime, duration: entry.duration, blocking: entry.blockingDuration,
        styleLayout: entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : 0,
        renderStart: entry.renderStart ? entry.renderStart - entry.startTime : 0,
      });
    }
  }).observe({ type: "long-animation-frame", buffered: true });
  const onMutation = () => { probe.lastMutation = performance.now(); probe.mutations++; };
  const attach = () => new MutationObserver(onMutation).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  if (document.documentElement) attach(); else document.addEventListener("DOMContentLoaded", attach);
  let last = 0;
  const tick = (now) => {
    if (probe.recording) { if (last) probe.frames.push(now - last); last = now; requestAnimationFrame(tick); }
    else last = 0;
  };
  probe.startFrames = () => { probe.frames = []; probe.recording = true; last = 0; requestAnimationFrame(tick); };
  probe.stopFrames = () => { probe.recording = false; return probe.frames; };
})()`;

/** What the canvas shows right now. */
const CANVAS_STATE = `(() => {
  const canvas = document.querySelector('[aria-roledescription="canvas"]');
  const nodes = canvas ? canvas.querySelectorAll('[data-design-node]').length : 0;
  const imgs = canvas ? [...canvas.querySelectorAll('img')] : [];
  // Image views mark themselves busy until they have a URL to draw (e.g. while a thumbnail is made).
  const busy = canvas ? canvas.querySelectorAll('[aria-busy="true"]').length : 0;
  const pendingImgs = imgs.filter((img) => !img.complete || img.naturalWidth === 0).length + busy;
  const bgLayers = canvas ? [...canvas.querySelectorAll('span[style*="background-image"]')] : [];
  return {
    hasCanvas: !!canvas, nodes, imgs: imgs.length, pendingImgs, bgLayers: bgLayers.length,
    elements: canvas ? canvas.getElementsByTagName('*').length : 0,
    documentElements: document.getElementsByTagName('*').length,
    lastMutation: window.__designProbe.lastMutation, now: performance.now(),
    assetRequests: performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/assets/') || e.name.includes('/assets/')).length,
  };
})()`;

interface CanvasState {
  hasCanvas: boolean;
  nodes: number;
  imgs: number;
  pendingImgs: number;
  bgLayers: number;
  elements: number;
  documentElements: number;
  lastMutation: number;
  now: number;
  assetRequests: number;
}

interface ProcessCpu {
  renderer: number;
  gpu: number;
  browser: number;
  other: number;
}

async function processCpu(browserCdp: CDPSession): Promise<ProcessCpu> {
  const info = (await browserCdp.send("SystemInfo.getProcessInfo")) as {
    processInfo: Array<{ type: string; id: number; cpuTime: number }>;
  };
  const totals: ProcessCpu = { renderer: 0, gpu: 0, browser: 0, other: 0 };
  for (const proc of info.processInfo) {
    const key =
      proc.type === "renderer"
        ? "renderer"
        : proc.type === "GPU" || proc.type === "gpu"
          ? "gpu"
          : proc.type === "browser"
            ? "browser"
            : "other";
    totals[key] += proc.cpuTime * 1000;
  }
  return totals;
}

const RENDERER_METRICS = [
  "ScriptDuration",
  "LayoutDuration",
  "RecalcStyleDuration",
  "TaskDuration",
  "LayoutCount",
  "RecalcStyleCount",
] as const;

async function rendererMetrics(cdp: CDPSession): Promise<Record<string, number>> {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as {
    metrics: Array<{ name: string; value: number }>;
  };
  const out: Record<string, number> = {};
  for (const metric of metrics) {
    if ((RENDERER_METRICS as ReadonlyArray<string>).includes(metric.name)) {
      out[metric.name] = metric.name.endsWith("Duration") ? metric.value * 1000 : metric.value;
    }
  }
  return out;
}

interface WindowReading {
  wallMs: number;
  frames: number;
  frameP50: number;
  frameP95: number;
  frameMax: number;
  /** Frames longer than 1.5 vsyncs at 60 Hz. */
  jankFrames: number;
  loafCount: number;
  loafMs: number;
  blockingMs: number;
  cpuRendererMs: number;
  cpuGpuMs: number;
  cpuBrowserMs: number;
  scriptMs: number;
  layoutMs: number;
  styleMs: number;
  layoutCount: number;
}

const quantile = (values: number[], q: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
};

interface Harness {
  page: Page;
  cdp: CDPSession;
  browserCdp: CDPSession;
  caseName: string;
  profileDir?: string;
}

interface CpuProfile {
  nodes: Array<{
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
    children?: number[];
  }>;
  samples: number[];
  timeDeltas: number[];
}

/** Top functions by self time and by inclusive time, so a window's cost has names. */
function printProfile(title: string, profile: CpuProfile) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parent.set(child, node.id);
  const self = new Map<number, number>();
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i]!;
    self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
  }
  const label = (id: number) => {
    const frame = byId.get(id)!.callFrame;
    const file = frame.url.split("/").pop() ?? "";
    return `${frame.functionName || "(anonymous)"} ${file}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`;
  };
  const selfByName = new Map<string, number>();
  const totalByName = new Map<string, number>();
  for (const [id, ms] of self) {
    selfByName.set(label(id), (selfByName.get(label(id)) ?? 0) + ms);
    const seen = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) {
      const name = label(at);
      if (seen.has(name)) continue;
      seen.add(name);
      totalByName.set(name, (totalByName.get(name) ?? 0) + ms);
    }
  }
  const top = (map: Map<string, number>) =>
    [...map]
      .filter(
        ([name]) =>
          !name.startsWith("(root)") && !name.startsWith("(program)") && !name.startsWith("(idle)"),
      )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([name, ms]) => ({ ms: ms.toFixed(1), fn: name.slice(0, 110) }));
  console.log(`\n--- profile ${title}: self ---`);
  console.table(top(selfByName));
  console.log(`--- profile ${title}: total ---`);
  console.table(top(totalByName));
}

interface TraceEvent {
  readonly name: string;
  readonly ph: string;
  readonly pid: number;
  readonly tid: number;
  readonly dur?: number;
  readonly args?: { readonly name?: string };
}

const TRACE_CATEGORIES = [
  "toplevel",
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "blink",
  "cc",
  "gpu",
  "viz",
].join(",");

/**
 * Where a window's time went on every thread, renderer raster and GPU included, which a JS
 * profile cannot see. Durations nest, so a row's time includes the rows inside it.
 */
function printTrace(title: string, events: ReadonlyArray<TraceEvent>) {
  const processes = new Map<number, string>();
  const threads = new Map<string, string>();
  for (const event of events) {
    if (event.ph !== "M") continue;
    if (event.name === "process_name") processes.set(event.pid, event.args?.name ?? "?");
    if (event.name === "thread_name")
      threads.set(`${event.pid}:${event.tid}`, event.args?.name ?? "?");
  }
  const totals = new Map<string, { ms: number; count: number }>();
  for (const event of events) {
    if (event.ph !== "X" || event.dur === undefined) continue;
    const thread = threads.get(`${event.pid}:${event.tid}`) ?? `${event.tid}`;
    const proc = processes.get(event.pid) ?? `${event.pid}`;
    const key = `${proc.replace(/ Process$/, "")} / ${thread.replace(/\d+$/, "N")} / ${event.name}`;
    const entry = totals.get(key) ?? { ms: 0, count: 0 };
    entry.ms += event.dur / 1000;
    entry.count++;
    totals.set(key, entry);
  }
  console.log(`\n--- trace ${title} ---`);
  console.table(
    [...totals]
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, 30)
      .map(([key, { ms, count }]) => ({ ms: ms.toFixed(1), count, event: key.slice(0, 100) })),
  );
}

/** Runs `drive` with every counter armed and returns what it cost. */
async function measureWindow(
  h: Harness,
  drive: () => Promise<void>,
  options: { frames?: boolean; label?: string } = {},
): Promise<WindowReading> {
  const { page, cdp, browserCdp } = h;
  const profiling = h.profileDir !== undefined && options.label !== undefined;
  if (profiling) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    await cdp.send("Profiler.start");
  }
  const tracing = has("--trace") && options.label !== undefined;
  const traceEvents: TraceEvent[] = [];
  // Playwright's CDP types declare trace events as string maps; Chrome sends numbers too.
  const onTrace = (event: { value: ReadonlyArray<object> }) =>
    traceEvents.push(...(event.value as ReadonlyArray<TraceEvent>));
  if (tracing) {
    browserCdp.on("Tracing.dataCollected", onTrace);
    await browserCdp.send("Tracing.start", {
      categories: TRACE_CATEGORIES,
      transferMode: "ReportEvents",
    });
  }
  const t0 = await page.evaluate(() => performance.now());
  const cpu0 = await processCpu(browserCdp);
  const m0 = await rendererMetrics(cdp);
  if (options.frames !== false) await page.evaluate("window.__designProbe.startFrames()");
  const wall0 = Date.now();
  await drive();
  // Let the last input's frame land.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  const wallMs = Date.now() - wall0;
  const frames: number[] =
    options.frames !== false ? await page.evaluate("window.__designProbe.stopFrames()") : [];
  if (profiling) {
    const { profile } = (await cdp.send("Profiler.stop")) as { profile: CpuProfile };
    await cdp.send("Profiler.disable");
    const file = NodePath.join(h.profileDir!, `${h.caseName}-${options.label}.cpuprofile`);
    NodeFS.writeFileSync(file, JSON.stringify(profile));
    printProfile(`${h.caseName} ${options.label}`, profile);
  }
  if (tracing) {
    const complete = new Promise((resolve) => browserCdp.once("Tracing.tracingComplete", resolve));
    await browserCdp.send("Tracing.end");
    await complete;
    browserCdp.off("Tracing.dataCollected", onTrace);
    printTrace(`${h.caseName} ${options.label}`, traceEvents);
  }
  const cpu1 = await processCpu(browserCdp);
  const m1 = await rendererMetrics(cdp);
  const loafs = (await page.evaluate(
    `window.__designProbe.loafs.filter((l) => l.start >= ${t0})`,
  )) as Array<{
    duration: number;
    blocking: number;
  }>;
  return {
    wallMs,
    frames: frames.length,
    frameP50: quantile(frames, 0.5),
    frameP95: quantile(frames, 0.95),
    frameMax: frames.length ? Math.max(...frames) : 0,
    jankFrames: frames.filter((f) => f > 25).length,
    loafCount: loafs.length,
    loafMs: loafs.reduce((sum, l) => sum + l.duration, 0),
    blockingMs: loafs.reduce((sum, l) => sum + l.blocking, 0),
    cpuRendererMs: cpu1.renderer - cpu0.renderer,
    cpuGpuMs: cpu1.gpu - cpu0.gpu,
    cpuBrowserMs: cpu1.browser - cpu0.browser,
    scriptMs: (m1.ScriptDuration ?? 0) - (m0.ScriptDuration ?? 0),
    layoutMs: (m1.LayoutDuration ?? 0) - (m0.LayoutDuration ?? 0),
    styleMs: (m1.RecalcStyleDuration ?? 0) - (m0.RecalcStyleDuration ?? 0),
    layoutCount: (m1.LayoutCount ?? 0) - (m0.LayoutCount ?? 0),
  };
}

async function layerCount(
  cdp: CDPSession,
  nudge: () => Promise<void>,
): Promise<{ layers: number; layerAreaMpx: number }> {
  const result = await new Promise<{ layers: number; layerAreaMpx: number }>((resolve) => {
    let done = false;
    const finish = (value: { layers: number; layerAreaMpx: number }) => {
      if (!done) {
        done = true;
        resolve(value);
      }
    };
    cdp.once(
      "LayerTree.layerTreeDidChange",
      (event: { layers?: Array<{ width: number; height: number; drawsContent: boolean }> }) => {
        const layers = (event.layers ?? []).filter((layer) => layer.drawsContent);
        finish({
          layers: layers.length,
          layerAreaMpx: layers.reduce((sum, layer) => sum + layer.width * layer.height, 0) / 1e6,
        });
      },
    );
    void cdp.send("LayerTree.enable").then(() => nudge());
    setTimeout(() => finish({ layers: -1, layerAreaMpx: -1 }), 5_000);
  });
  await cdp.send("LayerTree.disable").catch(() => {});
  return result;
}

async function heapAfterGc(cdp: CDPSession): Promise<number> {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
  return usedSize / (1024 * 1024);
}

async function canvasState(page: Page): Promise<CanvasState> {
  return (await page.evaluate(CANVAS_STATE)) as CanvasState;
}

async function canvasBox(page: Page) {
  const box = await page.locator('[aria-roledescription="canvas"]').boundingBox();
  if (!box) throw new Error("canvas has no box");
  return box;
}

interface LoadReading {
  firstNodeMs: number;
  nodesSettledMs: number;
  imagesLoadedMs: number;
  assetRequests: number;
  assetFirstStartMs: number;
  assetLastStartMs: number;
  wsBytesIn: number;
  window: WindowReading;
}

/** Opens the board's panel and waits until its DOM stops changing and every image is decoded. */
async function openBoard(
  h: Harness,
  seeded: Seeded,
  name: string,
  artifacts?: string,
): Promise<LoadReading> {
  const { page, cdp } = h;
  await page.goto(`${seeded.origin}/${seeded.environmentId}/${seeded.threads[name]}`);
  await page.waitForSelector("[data-timeline-row-id]", { timeout: 60_000 });
  await page.waitForTimeout(1_000);
  let wsBytesIn = 0;
  const onFrame = (event: { response: { payloadData: string } }) => {
    wsBytesIn += event.response.payloadData.length;
  };
  await cdp.send("Network.enable");
  cdp.on("Network.webSocketFrameReceived", onFrame);
  let firstNodeMs = -1;
  let nodesSettledMs = -1;
  let imagesLoadedMs = -1;
  let assetRequests = 0;
  let assetFirstStartMs = -1;
  let assetLastStartMs = -1;
  const window = await measureWindow(
    h,
    async () => {
      const pageStart = (await page.evaluate(() => performance.now())) as number;
      const start = Date.now();
      await openDesignSurface(page);
      let lastNodes = -1;
      for (;;) {
        const state = await canvasState(page);
        const elapsed = Date.now() - start;
        if (state.nodes > 0 && firstNodeMs < 0) firstNodeMs = elapsed;
        // Settled: the node count held and nothing in the DOM changed for 500ms.
        if (state.nodes > 0 && state.nodes === lastNodes && state.now - state.lastMutation > 500) {
          nodesSettledMs = state.lastMutation - pageStart;
          if (state.pendingImgs === 0) {
            // `complete` comes before an async decode; a board is loaded once its images can paint.
            await page.evaluate(
              `Promise.all([...document.querySelectorAll('[aria-roledescription="canvas"] img')].map((img) => img.decode().catch(() => {})))`,
            );
            const assets = (await page.evaluate(
              `(() => { const e = performance.getEntriesByType('resource').filter((e) => (e.initiatorType === 'img' || e.initiatorType === 'css') && e.startTime >= ${pageStart});
                return { count: e.length, firstStart: Math.min(...e.map((x) => x.startTime)), lastStart: Math.max(0, ...e.map((x) => x.startTime)), lastEnd: Math.max(0, ...e.map((x) => x.responseEnd)), fetchMs: e.reduce((s, x) => s + x.duration, 0) }; })()`,
            )) as {
              count: number;
              firstStart: number;
              lastStart: number;
              lastEnd: number;
              fetchMs: number;
            };
            imagesLoadedMs = Math.max(nodesSettledMs, assets.lastEnd - pageStart);
            // When image requests start is set by URL minting; how long each takes is the fetch.
            assetRequests = assets.count;
            assetFirstStartMs = assets.count ? assets.firstStart - pageStart : -1;
            assetLastStartMs = assets.count ? assets.lastStart - pageStart : -1;
            break;
          }
        }
        lastNodes = state.nodes;
        if (elapsed > LOAD_TIMEOUT_MS)
          throw new Error(`board ${name} never settled: ${JSON.stringify(state)}`);
        await sleep(50);
      }
    },
    { label: "load" },
  );
  cdp.off("Network.webSocketFrameReceived", onFrame);
  await cdp.send("Network.disable");
  if (artifacts) await page.screenshot({ path: NodePath.join(artifacts, `${name}-loaded.png`) });
  return {
    firstNodeMs,
    nodesSettledMs,
    imagesLoadedMs,
    assetRequests,
    assetFirstStartMs,
    assetLastStartMs,
    wsBytesIn,
    window,
  };
}

async function openDesignSurface(page: Page) {
  const toggle = page.getByRole("button", { name: /^Toggle right panel/ }).first();
  const launcher = page.locator('[aria-label="Open a surface"] button', { hasText: /^Design/ });
  if (
    !(await launcher
      .first()
      .isVisible()
      .catch(() => false))
  )
    await toggle.click();
  await launcher.first().click({ timeout: 30_000 });
  await page.waitForSelector('[aria-roledescription="canvas"]', {
    timeout: 60_000,
    state: "attached",
  });
  const maximize = page.getByRole("button", { name: /^Maximize/ }).first();
  if (await maximize.isVisible().catch(() => false)) await maximize.click();
}

async function zoomPercent(page: Page): Promise<number> {
  const text = (await page.evaluate(
    "[...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => /^\\d+%$/.test(t)) ?? '0%'",
  )) as string;
  return Number.parseInt(text, 10);
}

async function wheel(page: Page, x: number, y: number, dx: number, dy: number, ctrl = false) {
  await page.mouse.move(x, y);
  if (ctrl) await page.keyboard.down("Control");
  await page.mouse.wheel(dx, dy);
  if (ctrl) await page.keyboard.up("Control");
  // A trackpad sends a tick per display frame whether or not the page kept up; waiting for each
  // frame would space ticks out on a slow board and hide how it handles a real gesture.
  await sleep(16);
}

interface CaseReading {
  name: string;
  consoleErrors?: number;
  load: LoadReading;
  loaded: CanvasState & { layers: number; layerAreaMpx: number; heapMb: number };
  idle: WindowReading;
  panFit: WindowReading;
  zoom: WindowReading;
  panZoomed: WindowReading;
  zoomedState: CanvasState;
  drag: WindowReading;
}

async function measureCase(
  h: Harness,
  seeded: Seeded,
  name: string,
  artifacts?: string,
): Promise<CaseReading> {
  const { page, cdp } = h;
  log(`  ${name}: opening`);
  const load = await openBoard(h, seeded, name, artifacts);
  await page.waitForTimeout(1_000);
  const state = await canvasState(page);
  const box0 = await canvasBox(page);
  const layers = await layerCount(cdp, async () => {
    await wheel(page, box0.x + 10, box0.y + 10, 1, 0);
    await wheel(page, box0.x + 10, box0.y + 10, -1, 0);
  });
  const heapMb = await heapAfterGc(cdp);

  log(`  ${name}: idle`);
  const idle = await measureWindow(h, () => sleep(3_000), { frames: false });

  const box = await canvasBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  log(`  ${name}: pan (fitted)`);
  const panFit = await measureWindow(
    h,
    async () => {
      for (let i = 0; i < 40; i++)
        await wheel(page, cx, cy, i % 20 < 10 ? 40 : -40, i % 10 < 5 ? 25 : -25);
    },
    { label: "panFit" },
  );

  log(`  ${name}: zoom`);
  const zoom = await measureWindow(
    h,
    async () => {
      for (let i = 0; i < 24; i++) await wheel(page, cx, cy, 0, i % 12 < 6 ? -30 : 30, true);
    },
    { label: "zoom" },
  );
  // Zoom to about 1:1, where a few screens are on screen and the rest are culled.
  for (let i = 0; i < 60 && (await zoomPercent(page)) < 80; i++)
    await wheel(page, cx, cy, 0, -20, true);
  await page.waitForTimeout(500);
  const zoomedState = await canvasState(page);
  log(`  ${name}: pan (zoomed)`);
  const panZoomed = await measureWindow(
    h,
    async () => {
      for (let i = 0; i < 60; i++)
        await wheel(page, cx, cy, i < 30 ? 80 : -80, i % 20 < 10 ? 50 : -50);
    },
    { label: "panZoomed" },
  );
  if (artifacts) await page.screenshot({ path: NodePath.join(artifacts, `${name}-zoomed.png`) });

  log(`  ${name}: drag`);
  // Drag whatever leaf sits under the canvas centre.
  const drag = await measureWindow(
    h,
    async () => {
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let i = 1; i <= 40; i++) {
        await page.mouse.move(cx + i * 5, cy + i * 3);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
      }
      await page.mouse.up();
    },
    { label: "drag" },
  );
  await page.keyboard.press("Control+z").catch(() => {});

  return {
    name,
    load,
    loaded: { ...state, ...layers, heapMb },
    idle,
    panFit,
    zoom,
    panZoomed,
    zoomedState,
    drag,
  };
}

async function launchBrowser(): Promise<Browser> {
  const executablePath = flag("--browser");
  return chromium.launch({
    headless: !has("--headed"),
    ...(executablePath ? { executablePath } : {}),
    args: ["--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
  });
}

const sessions = new Map<
  Seeded,
  Awaited<ReturnType<import("playwright-core").BrowserContext["storageState"]>>
>();

async function measureRound(
  browser: Browser,
  seeded: Seeded,
  cases: ReadonlyArray<string>,
  artifacts?: string,
) {
  const readings: CaseReading[] = [];
  for (const name of cases) {
    // The pairing link is single use: pair once per server, then reuse the session cookie.
    const storageState = sessions.get(seeded);
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      ...(storageState ? { storageState } : {}),
    });
    try {
      const page = await context.newPage();
      await page.addInitScript(INSTALL_PROBE);
      if (!sessions.has(seeded)) {
        // A loaded machine can drop the first pairing; one fresh link is enough to tell flake from bug.
        for (let attempt = 1; ; attempt++) {
          await page.goto(await seeded.newPairingUrl());
          const paired = await page
            .waitForURL((url) => !url.pathname.startsWith("/pair"), { timeout: 60_000 })
            .then(() => true)
            .catch(() => false);
          if (paired) break;
          const text = (
            await page
              .locator("body")
              .innerText()
              .catch(() => "")
          ).slice(0, 300);
          if (attempt >= 2) throw new Error(`pairing never left /pair; the page said: ${text}`);
          log(`pairing stayed on /pair (${text.replaceAll("\n", " ")}); retrying with a new link`);
        }
        sessions.set(seeded, await context.storageState());
      }
      const consoleErrors: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push(message.text().slice(0, 300));
      });
      page.on("response", (response) => {
        if (response.url().includes("/api/assets/") && response.status() >= 400) {
          consoleErrors.push(`asset ${response.status()} ${response.url().slice(-80)}`);
        }
      });
      const cdp = await context.newCDPSession(page);
      await cdp.send("Performance.enable");
      const browserCdp = await browser.newBrowserCDPSession();
      const profileDir = has("--profile") ? (artifacts ?? NodeOS.tmpdir()) : undefined;
      const reading = await measureCase(
        { page, cdp, browserCdp, caseName: name, ...(profileDir ? { profileDir } : {}) },
        seeded,
        name,
        artifacts,
      );
      if (consoleErrors.length > 0) {
        log(
          `  ${name}: ${consoleErrors.length} console errors, first: ${consoleErrors.slice(0, 3).join(" | ")}`,
        );
      }
      // A board that silently stops drawing reads as a huge speedup; refuse to record it.
      const spec = parseCase(name);
      const expectedNodes = Math.min(spec.nodes, reading.loaded.nodes);
      if (
        reading.loaded.nodes === 0 ||
        (spec.imageShare >= 1 && reading.loaded.imgs < expectedNodes / 2)
      ) {
        throw new Error(
          `${name} on ${seeded.checkout} drew ${reading.loaded.nodes} nodes and ${reading.loaded.imgs} images; errors: ${consoleErrors.slice(0, 5).join(" | ") || "none"}`,
        );
      }
      readings.push({ ...reading, consoleErrors: consoleErrors.length });
      await browserCdp.detach();
    } finally {
      await context.close();
    }
  }
  return readings;
}

interface RunFile {
  meta: {
    date: string;
    checkout: string;
    commit: string;
    dirty: boolean;
    cases: string[];
    cpus: number;
    label: string;
  };
  rounds: CaseReading[][];
}

/** Flattens one case reading into metric → value (lower is better for all of them). */
function flatten(reading: CaseReading): Record<string, number> {
  const out: Record<string, number> = {
    "load.firstNodeMs": reading.load.firstNodeMs,
    "load.nodesSettledMs": reading.load.nodesSettledMs,
    "load.imagesLoadedMs": reading.load.imagesLoadedMs,
    "load.assetRequests": reading.load.assetRequests ?? 0,
    "load.assetFirstStartMs": reading.load.assetFirstStartMs ?? -1,
    "load.assetLastStartMs": reading.load.assetLastStartMs ?? -1,
    "load.wsKiB": reading.load.wsBytesIn / 1024,
    "loaded.domNodes": reading.loaded.elements,
    "loaded.renderedNodes": reading.loaded.nodes,
    "loaded.layers": reading.loaded.layers,
    "loaded.layerAreaMpx": reading.loaded.layerAreaMpx,
    "loaded.heapMb": reading.loaded.heapMb,
    "zoomed.renderedNodes": reading.zoomedState.nodes,
  };
  for (const key of ["idle", "panFit", "zoom", "panZoomed", "drag"] as const) {
    const w = reading[key];
    Object.assign(out, {
      [`${key}.cpuRendererMs`]: w.cpuRendererMs,
      [`${key}.cpuGpuMs`]: w.cpuGpuMs,
      [`${key}.scriptMs`]: w.scriptMs,
      [`${key}.styleLayoutMs`]: w.styleMs + w.layoutMs,
      [`${key}.blockingMs`]: w.blockingMs,
    });
    if (key !== "idle") {
      Object.assign(out, {
        [`${key}.wallMs`]: w.wallMs,
        [`${key}.frameP50`]: w.frameP50,
        [`${key}.frameP95`]: w.frameP95,
        [`${key}.jankFrames`]: w.jankFrames,
      });
    }
  }
  const lw = reading.load.window;
  Object.assign(out, {
    "load.cpuRendererMs": lw.cpuRendererMs,
    "load.cpuGpuMs": lw.cpuGpuMs,
    "load.scriptMs": lw.scriptMs,
    "load.styleLayoutMs": lw.styleMs + lw.layoutMs,
    "load.blockingMs": lw.blockingMs,
  });
  return out;
}

const median = (values: number[]) => quantile(values, 0.5);

function summarize(file: RunFile): Map<string, Map<string, number[]>> {
  const byCase = new Map<string, Map<string, number[]>>();
  for (const round of file.rounds) {
    for (const reading of round) {
      const metrics = byCase.get(reading.name) ?? new Map<string, number[]>();
      byCase.set(reading.name, metrics);
      for (const [key, value] of Object.entries(flatten(reading))) {
        metrics.set(key, [...(metrics.get(key) ?? []), value]);
      }
    }
  }
  return byCase;
}

const fmt = (value: number) =>
  Math.abs(value) >= 100
    ? value.toFixed(0)
    : Math.abs(value) >= 10
      ? value.toFixed(1)
      : value.toFixed(2);

function printRun(file: RunFile) {
  for (const [name, metrics] of summarize(file)) {
    console.log(`\n${name}  (${file.meta.label}, ${file.rounds.length} rounds, median [min–max])`);
    const rows = [...metrics].map(([metric, values]) => ({
      metric,
      median: fmt(median(values)),
      range: `${fmt(Math.min(...values))}–${fmt(Math.max(...values))}`,
    }));
    console.table(rows);
  }
}

function printCompare(base: RunFile, head: RunFile) {
  const a = summarize(base);
  const b = summarize(head);
  console.log(`base: ${base.meta.label} (${base.meta.commit}${base.meta.dirty ? "+dirty" : ""})`);
  console.log(`head: ${head.meta.label} (${head.meta.commit}${head.meta.dirty ? "+dirty" : ""})`);
  for (const [name, headMetrics] of b) {
    const baseMetrics = a.get(name);
    if (!baseMetrics) continue;
    console.log(`\n${name}`);
    const rows = [];
    for (const [metric, values] of headMetrics) {
      const before = baseMetrics.get(metric);
      if (!before) continue;
      const was = median(before);
      const now = median(values);
      const delta = was === 0 ? (now === 0 ? 0 : Infinity) : ((now - was) / Math.abs(was)) * 100;
      // Ranges that do not overlap are a real change on this machine; overlapping ones may be noise.
      const separated =
        Math.max(...values) < Math.min(...before) || Math.min(...values) > Math.max(...before);
      rows.push({
        metric,
        base: fmt(was),
        head: fmt(now),
        delta: `${delta > 0 ? "+" : ""}${Number.isFinite(delta) ? delta.toFixed(1) : "∞"}%`,
        verdict: !separated ? "~" : now < was ? "better" : "worse",
      });
    }
    console.table(rows);
  }
}

async function gitMeta(checkout: string) {
  const commit = (
    await run("git", ["rev-parse", "--short", "HEAD"], { cwd: checkout, allowFail: true })
  ).stdout.trim();
  const dirty =
    (await run("git", ["status", "--porcelain"], { cwd: checkout, allowFail: true })).stdout.trim()
      .length > 0;
  return { commit, dirty };
}

async function runCommand() {
  const checkout = NodePath.resolve(flag("--checkout") ?? OWN_CHECKOUT);
  const cases = (flag("--cases") ?? DEFAULT_CASES.join(",")).split(",").filter(Boolean);
  cases.forEach(parseCase);
  const rounds = Number(flag("--rounds") ?? 3);
  const artifacts = flag("--artifacts");
  if (artifacts) NodeFS.mkdirSync(artifacts, { recursive: true });
  if (!has("--no-build")) await buildWeb(checkout);
  const root = NodePath.join(NodeOS.tmpdir(), "t3-design-metrics");
  const seeded = await startSeededServer(checkout, root, cases);
  const browser = await launchBrowser();
  const file: RunFile = {
    meta: {
      date: new Date().toISOString(),
      checkout,
      ...(await gitMeta(checkout)),
      cases,
      cpus: NodeOS.cpus().length,
      label: flag("--label") ?? NodePath.basename(checkout),
    },
    rounds: [],
  };
  try {
    for (let round = 0; round < rounds; round++) {
      log(`round ${round + 1}/${rounds}`);
      file.rounds.push(
        await measureRound(browser, seeded, cases, round === 0 ? artifacts : undefined),
      );
    }
  } finally {
    await browser.close();
    await seeded.stop();
  }
  printRun(file);
  const out = flag("--out");
  if (out) {
    NodeFS.writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);
    log(`wrote ${out}`);
  }
}

/** Alternates the checkouts (A B, then B A) on one machine so drift lands on both sides. */
async function abCommand() {
  const [checkoutA, checkoutB] = positional.map((p) => NodePath.resolve(p));
  if (!checkoutA || !checkoutB) throw new Error("ab needs two checkouts");
  const cases = (flag("--cases") ?? DEFAULT_CASES.join(",")).split(",").filter(Boolean);
  const rounds = Number(flag("--rounds") ?? 3);
  if (!has("--no-build")) {
    await buildWeb(checkoutA);
    await buildWeb(checkoutB);
  }
  const root = NodePath.join(NodeOS.tmpdir(), "t3-design-metrics");
  const seededA = await startSeededServer(checkoutA, root, cases);
  const seededB = await startSeededServer(checkoutB, root, cases);
  const browser = await launchBrowser();
  const makeRun = (checkout: string, label: string): RunFile => ({
    meta: {
      date: new Date().toISOString(),
      checkout,
      commit: "",
      dirty: false,
      cases,
      cpus: NodeOS.cpus().length,
      label,
    },
    rounds: [],
  });
  const files: [RunFile, RunFile] = [makeRun(checkoutA, "A"), makeRun(checkoutB, "B")];
  for (const [index, checkout] of [checkoutA, checkoutB].entries())
    Object.assign(files[index]!.meta, await gitMeta(checkout));
  try {
    for (let round = 0; round < rounds; round++) {
      const order = round % 2 === 0 ? [0, 1] : [1, 0];
      for (const index of order) {
        log(`round ${round + 1}/${rounds}: ${files[index]!.meta.label}`);
        files[index]!.rounds.push(
          await measureRound(browser, index === 0 ? seededA : seededB, cases),
        );
      }
    }
  } finally {
    await browser.close();
    await seededA.stop();
    await seededB.stop();
  }
  const out = flag("--out") ?? "design-ab";
  NodeFS.writeFileSync(`${out}-a.json`, `${JSON.stringify(files[0], null, 2)}\n`);
  NodeFS.writeFileSync(`${out}-b.json`, `${JSON.stringify(files[1], null, 2)}\n`);
  printCompare(files[0], files[1]);
}

function compareCommand() {
  const [basePath, headPath] = positional;
  if (!basePath || !headPath) throw new Error("compare needs two run files");
  const read = (path: string) => JSON.parse(NodeFS.readFileSync(path, "utf8")) as RunFile;
  printCompare(read(basePath), read(headPath));
}

try {
  if (command === "run") await runCommand();
  else if (command === "ab") await abCommand();
  else if (command === "compare") compareCommand();
  else {
    console.log(
      "Usage: vp run report:design <run|ab|compare> [--cases shapes-1000,images-600] [--out path]",
    );
    process.exitCode = command === "--help" || command === undefined ? 0 : 1;
  }
} catch (error) {
  log((error as Error).stack ?? String(error));
  process.exitCode = 1;
} finally {
  await Promise.all(cleanups.map((stop) => stop().catch(() => {})));
}
