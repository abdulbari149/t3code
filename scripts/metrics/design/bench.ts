// Design-board engine microbenchmarks on seeded fixtures. Deterministic counters (bytes, records)
// are exact; timings are medians/p95 of repeated samples on this machine.
//
//   node scripts/metrics/design/bench.ts [--large] [--json out.json] [--compare base.json]
//
// `--large` adds 50k nodes (beyond DESIGN_BOARD_MAX_NODES, for headroom).
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-console -- a plain synchronous Node microbenchmark.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type {
  DesignBoardDocument,
  DesignChangeSet,
  DesignNode,
} from "@t3tools/contracts/designBoard";
import {
  DESIGN_FIXTURE_PAGE as PAGE,
  makeDesignBoardFixture,
} from "@t3tools/shared/designBoardFixture";

// The web engine uses extensionless relative imports (bundler style); resolve them to `.ts`.
NodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !NodePath.extname(specifier) && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (NodeFS.existsSync(NodeURL.fileURLToPath(candidate)))
        return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../../..");
const engine = (name: string) =>
  NodeURL.pathToFileURL(NodePath.join(root, "apps/web/src/components/design/engine", `${name}.ts`))
    .href;

// Loaded at runtime (the web tsconfig, not this one, type-checks the engine); this is the surface used.
type Doc = { readonly records: { readonly nodes: ReadonlyMap<string, DesignNode> } };
type Ctx = { doc: Doc; clock: { last: number }; replicaId: string; newId: () => string };
type Edit = { readonly changes: DesignChangeSet };
type Rect = { x: number; y: number; w: number; h: number };
interface History {
  record(before: Doc, changes: DesignChangeSet): void;
  undo(doc: Doc, clock: { last: number }, replicaId: string): DesignChangeSet | null;
  redo(doc: Doc, clock: { last: number }, replicaId: string): DesignChangeSet | null;
}
interface Draft {
  put(node: DesignNode): void;
  touchedIds(): string[];
}
interface Engine {
  createDesignDoc(document: DesignBoardDocument): Doc;
  applyChanges(doc: Doc, changes: DesignChangeSet): { readonly doc: Doc };
  toDesignDocument(doc: Doc): DesignBoardDocument;
  worldMatrix(doc: Doc, id: string): unknown;
  moveNodes(ctx: Ctx, ids: readonly string[], delta: { x: number; y: number }): Edit;
  createDesignHistory(): History;
  serializeClipboard(doc: Doc, ids: readonly string[]): string | null;
  parseClipboard(text: string): object | null;
  pasteClipboard(ctx: Ctx, clipboard: object, target: { pageId: string; parentId: null }): Edit;
  hitTestPoint(doc: Doc, pageId: string, point: { x: number; y: number }): string | null;
  hitTestMarquee(doc: Doc, pageId: string, rect: Rect): string[];
  snapTargets(doc: Doc, pageId: string, ids: readonly string[]): Rect[];
  computeSnap(options: { box: Rect; targets: readonly Rect[]; threshold: number }): unknown;
  settleLayout(draft: Draft, ids: Iterable<string>): void;
  DesignDraft: new (doc: Doc) => Draft;
}
const modules = ["doc", "ops", "history", "clipboard", "hitTest", "snap", "layout", "draft"];
const {
  applyChanges,
  createDesignDoc,
  toDesignDocument,
  worldMatrix,
  moveNodes,
  createDesignHistory,
  serializeClipboard,
  parseClipboard,
  pasteClipboard,
  hitTestPoint,
  hitTestMarquee,
  computeSnap,
  snapTargets,
  settleLayout,
  DesignDraft,
}: Engine = Object.assign({}, ...(await Promise.all(modules.map((name) => import(engine(name))))));
type DesignDoc = Doc;
type OpContext = Ctx;

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const sizes = [100, 1_000, 10_000, ...(args.includes("--large") ? [50_000] : [])];

interface Row {
  readonly name: string;
  readonly size: number;
  readonly medianMs?: number;
  readonly p95Ms?: number;
  readonly value?: number;
  readonly unit?: string;
}
const rows: Row[] = [];

/** Repeats `fn` until ~200ms or 300 samples; batches fast calls so each sample is >= 0.1ms. */
function time(name: string, size: number, fn: () => unknown): void {
  for (let i = 0; i < 5; i++) fn();
  let reps = 1;
  for (;;) {
    const start = performance.now();
    for (let i = 0; i < reps; i++) fn();
    if (performance.now() - start >= 0.1 || reps >= 1 << 16) break;
    reps *= 2;
  }
  const samples: number[] = [];
  const deadline = performance.now() + 200;
  while (samples.length < 300 && (samples.length < 7 || performance.now() < deadline)) {
    const start = performance.now();
    for (let i = 0; i < reps; i++) fn();
    samples.push((performance.now() - start) / reps);
  }
  samples.sort((a, b) => a - b);
  rows.push({
    name,
    size,
    medianMs: samples[Math.floor(samples.length / 2)]!,
    p95Ms: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))]!,
  });
}

const count = (name: string, size: number, value: number, unit: string) =>
  rows.push({ name, size, value, unit });

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

// A clock ahead of Date.now() stamps a fixed rev, so change-set bytes are deterministic.
function context(doc: DesignDoc, clock = { last: 4e12 }): OpContext {
  let id = 0;
  return { doc, clock, replicaId: "bench", newId: () => `bench-${++id}` };
}

for (const size of sizes) {
  const mixed = makeDesignBoardFixture({ shape: "mixed", nodes: size, seed: 1 });
  time("createDesignDoc (mixed)", size, () => createDesignDoc(mixed));
  const doc = createDesignDoc(mixed);
  count("document JSON", size, bytes(toDesignDocument(doc)), "bytes");

  const leaves = mixed.nodes.filter((n) => n.type !== "frame" && n.type !== "group");
  const one = moveNodes(context(doc), [leaves[0]!.id], { x: 5, y: 3 });
  const hundredIds = leaves.slice(0, 100).map((n) => n.id);
  const hundred = moveNodes(context(doc), hundredIds, { x: 5, y: 3 });
  count("move 1 node: records", size, one.changes.nodes.length, "records");
  count("move 1 node: change bytes", size, bytes(one.changes), "bytes");
  count("move 100 nodes: records", size, hundred.changes.nodes.length, "records");
  count("move 100 nodes: change bytes", size, bytes(hundred.changes), "bytes");
  // Drag previews: each frame applies the gesture so far to the same base (designViewStore).
  time("applyChanges 1-node move", size, () => applyChanges(doc, one.changes));
  time("applyChanges 100-node move", size, () => applyChanges(doc, hundred.changes));
  // Committed edits: each applies on top of the previous snapshot (designBoardClient).
  let chained = doc;
  const chainClock = { last: 4e12 };
  time("moveNodes + applyChanges chained edits", size, () => {
    const edit = moveNodes(context(chained, chainClock), [leaves[0]!.id], { x: 1, y: 0 });
    chained = applyChanges(chained, edit.changes).doc;
  });
  time("moveNodes op (1 node)", size, () =>
    moveNodes(context(doc), [leaves[0]!.id], { x: 5, y: 3 }),
  );
  time("moveNodes op (100 nodes)", size, () => moveNodes(context(doc), hundredIds, { x: 5, y: 3 }));

  time("hitTestPoint", size, () => hitTestPoint(doc, PAGE, { x: 2000, y: 2000 }));
  time("hitTestMarquee", size, () =>
    hitTestMarquee(doc, PAGE, { x: 500, y: 500, w: 1500, h: 1500 }),
  );

  const wide = createDesignDoc(makeDesignBoardFixture({ shape: "wide", nodes: size, seed: 2 }));
  const wideLeaf = [...wide.records.nodes.values()].find((n) => n.parentId !== null)!;
  time("snapTargets + computeSnap (wide)", size, () => {
    const targets = snapTargets(wide, PAGE, [wideLeaf.id]);
    return computeSnap({ box: { x: 100, y: 100, w: 50, h: 50 }, targets, threshold: 4 });
  });

  const deep = createDesignDoc(makeDesignBoardFixture({ shape: "deep", nodes: size, seed: 3 }));
  for (const depth of [50, 200]) {
    if (depth < size)
      time(`worldMatrix depth ${depth}`, size, () => worldMatrix(deep, `n${depth}`));
  }

  const stack = createDesignDoc(makeDesignBoardFixture({ shape: "stack", nodes: size, seed: 4 }));
  const stackLeaves = [...stack.records.nodes.values()].filter((n) => n.type !== "frame");
  const touched = stackLeaves.slice(0, 50);
  time("settleLayout 50 stack children", size, () => {
    const draft = new DesignDraft(stack);
    for (const node of touched) draft.put({ ...node, w: node.w + 7 });
    settleLayout(draft, draft.touchedIds());
  });

  const moved = applyChanges(doc, hundred.changes).doc;
  const undone = applyChanges(
    moved,
    (() => {
      const history = createDesignHistory();
      history.record(doc, hundred.changes);
      return history.undo(moved, { last: 0 }, "bench")!;
    })(),
  ).doc;
  time("history record+undo+redo (100-node move)", size, () => {
    const history = createDesignHistory();
    history.record(doc, hundred.changes);
    const clock = { last: 0 };
    return [history.undo(moved, clock, "bench"), history.redo(undone, clock, "bench")];
  });

  const copyIds = mixed.nodes
    .filter((n) => n.parentId === null)
    .slice(0, 10)
    .map((n) => n.id);
  const text = serializeClipboard(doc, copyIds)!;
  count("clipboard (10 frames) bytes", size, Buffer.byteLength(text), "bytes");
  time("clipboard serialize+parse+paste (10 frames)", size, () => {
    const clipboard = parseClipboard(serializeClipboard(doc, copyIds)!)!;
    return pasteClipboard(context(doc), clipboard, { pageId: PAGE, parentId: null });
  });
}

const format = (row: Row) =>
  row.medianMs !== undefined
    ? `${row.medianMs.toFixed(4)} ms (p95 ${row.p95Ms!.toFixed(4)})`
    : `${row.value} ${row.unit}`;
const keyOf = (row: Row) => `${row.name}@${row.size}`;
const comparePath = flag("--compare");
const base = comparePath
  ? new Map(
      (JSON.parse(NodeFS.readFileSync(comparePath, "utf8")) as { rows: Row[] }).rows.map((row) => [
        keyOf(row),
        row,
      ]),
    )
  : undefined;
const table = rows.map((row) => {
  const line: Record<string, string> = { case: row.name, size: String(row.size), now: format(row) };
  const before = base?.get(keyOf(row));
  if (before) {
    const was = before.medianMs ?? before.value;
    const now = row.medianMs ?? row.value;
    line.base = format(before);
    line.delta =
      was === undefined || now === undefined || was === 0
        ? ""
        : `${(((now - was) / was) * 100).toFixed(1)}%`;
  }
  return line;
});
console.table(table);
const jsonPath = flag("--json");
if (jsonPath) {
  NodeFS.writeFileSync(
    jsonPath,
    `${JSON.stringify({ node: process.version, date: new Date().toISOString(), rows }, null, 2)}\n`,
  );
  console.log(`wrote ${jsonPath}`);
}
