import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { parseClipboard, pasteClipboard, serializeClipboard } from "./clipboard";
import { absoluteBox, applyChanges, childrenOf, descendants, worldBounds } from "./doc";
import { createDesignHistory } from "./history";
import {
  alignNodes,
  createNode,
  deleteNodes,
  deletePage,
  duplicatePage,
  groupNodes,
  moveAndReparentNodes,
  moveNodes,
  reorderNodes,
  reparentNodes,
  resizeNode,
  setNodeProps,
  ungroupNodes,
  wrapInStack,
} from "./ops";
import { docOf, node, PAGE, session } from "./testFixtures";

const roundBox = (box: ReturnType<typeof absoluteBox>) =>
  box && {
    x: Math.round(box.x * 1000) / 1000,
    y: Math.round(box.y * 1000) / 1000,
    w: box.w,
    h: box.h,
    rotation: Math.round(box.rotation * 1000) / 1000,
  };

const board = () =>
  docOf([
    node({ id: "frame", type: "frame", x: 100, y: 100, w: 400, h: 300, rotation: 30 }),
    node({ id: "a", type: "rect", order: "a1", x: 10, y: 20, w: 40, h: 40 }),
    node({ id: "b", type: "ellipse", order: "a2", x: 200, y: 50, w: 60, h: 30, rotation: 45 }),
    node({ id: "c", type: "rect", order: "a3", x: 0, y: 0, w: 10, h: 10 }),
  ]);

const rowStack = (ids: readonly string[]) =>
  docOf([
    node({
      id: "stack",
      type: "frame",
      w: ids.length * 110 - 10,
      layout: {
        direction: "row",
        gap: 10,
        padding: [0, 0, 0, 0],
        justify: "start",
        align: "start",
      },
      sizing: { h: "hug", v: "hug" },
    }),
    ...ids.map((id, index) =>
      node({ id, type: "rect", parentId: "stack", order: `a${index + 1}`, x: index * 110 }),
    ),
  ]);

describe("tree ops", () => {
  it("group then ungroup keeps every node where it is on screen", () => {
    const s = session(board());
    const before = ["a", "b"].map((id) => roundBox(absoluteBox(s.doc, id)));
    const grouped = s.run((ctx) => groupNodes(ctx, ["a", "b"]));
    const groupId = grouped.selection[0]!;

    const group = s.doc.node(groupId)!;
    expect(group.type).toBe("group");
    expect(childrenOf(s.doc, groupId, PAGE).map((n) => n.id)).toEqual(["a", "b"]);
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).toEqual(["frame", groupId, "c"]);
    expect(group).toMatchObject({ x: 10, y: 20 });
    expect(["a", "b"].map((id) => roundBox(absoluteBox(s.doc, id)))).toEqual(before);

    const ungrouped = s.run((ctx) => ungroupNodes(ctx, [groupId]));
    expect(ungrouped.selection).toEqual(["a", "b"]);
    expect(s.doc.node(groupId)).toBeUndefined();
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).toEqual(["frame", "a", "b", "c"]);
    expect(["a", "b"].map((id) => roundBox(absoluteBox(s.doc, id)))).toEqual(before);
  });

  it("reparenting into a rotated frame keeps the world box and refuses cycles", () => {
    const s = session(board());
    const before = roundBox(absoluteBox(s.doc, "b"));
    s.run((ctx) => reparentNodes(ctx, ["b"], { pageId: PAGE, parentId: "frame" }));
    expect(s.doc.node("b")!.parentId).toBe("frame");
    expect(s.doc.node("b")!.rotation).toBeCloseTo(15);
    expect(roundBox(absoluteBox(s.doc, "b"))).toEqual(before);

    const cycle = s.run((ctx) => reparentNodes(ctx, ["frame"], { pageId: PAGE, parentId: "b" }));
    expect(cycle.changes.nodes).toHaveLength(0);
  });

  it("moving a group member recomputes the group bounds", () => {
    const s = session(board());
    const groupId = s.run((ctx) => groupNodes(ctx, ["a", "c"])).selection[0]!;
    expect(s.doc.node(groupId)).toMatchObject({ x: 0, y: 0, w: 50, h: 60 });
    s.run((ctx) => moveNodes(ctx, ["c"], { x: 100, y: 100 }));
    expect(s.doc.node(groupId)).toMatchObject({ x: 10, y: 20, w: 100, h: 90 });
    expect(roundBox(absoluteBox(s.doc, "c"))).toMatchObject({ x: 100, y: 100 });
  });

  it("aligning a lone group aligns its children to the group's box", () => {
    const s = session(
      docOf([
        node({ id: "r1", type: "rect", order: "a1", x: 0, y: 0, w: 10, h: 10 }),
        node({ id: "r2", type: "rect", order: "a2", x: 30, y: 20, w: 10, h: 10 }),
        node({ id: "r3", type: "rect", order: "a3", x: 60, y: 40, w: 10, h: 10 }),
      ]),
    );
    const groupId = s.run((ctx) => groupNodes(ctx, ["r1", "r2", "r3"])).selection[0]!;
    const left = worldBounds(s.doc, groupId)!.x;
    expect(s.run((ctx) => alignNodes(ctx, [groupId], "left")).changes.nodes.length).toBeGreaterThan(
      0,
    );
    for (const id of ["r1", "r2", "r3"]) expect(worldBounds(s.doc, id)!.x).toBeCloseTo(left);
    expect(worldBounds(s.doc, groupId)).toMatchObject({ x: left, w: 10 });
  });

  it("a target parent deleted mid-gesture: create lands at the page root, reparent is refused", () => {
    const s = session(board());
    s.run((ctx) => deleteNodes(ctx, ["frame"]));
    const created = s.run((ctx) =>
      createNode(
        ctx,
        { type: "rect", x: 1, y: 2, w: 3, h: 4 },
        { pageId: PAGE, parentId: "frame" },
      ),
    );
    expect(s.doc.node(created.selection[0]!)!.parentId).toBeNull();
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).toContain(created.selection[0]);
    const moved = s.run((ctx) => reparentNodes(ctx, ["c"], { pageId: PAGE, parentId: "frame" }));
    expect(moved.changes.nodes).toHaveLength(0);
  });

  it("delete tombstones descendants and removes groups it empties", () => {
    const s = session(board());
    const groupId = s.run((ctx) => groupNodes(ctx, ["a", "b"])).selection[0]!;
    s.run((ctx) => reparentNodes(ctx, ["c"], { pageId: PAGE, parentId: "frame" }));
    const removed = s.run((ctx) => deleteNodes(ctx, ["frame", "a", "b"]));
    expect(removed.changes.tombstones.map((t) => t.id).toSorted()).toEqual(
      ["a", "b", "c", "frame", groupId].toSorted(),
    );
    expect(childrenOf(s.doc, null, PAGE)).toEqual([]);
    expect(descendants(s.doc, "frame")).toEqual([]);
  });

  it("reorders within siblings", () => {
    const s = session(board());
    const ids = () => childrenOf(s.doc, null, PAGE).map((n) => n.id);
    s.run((ctx) => reorderNodes(ctx, ["frame"], "front"));
    expect(ids()).toEqual(["a", "b", "c", "frame"]);
    s.run((ctx) => reorderNodes(ctx, ["c"], "forward"));
    expect(ids()).toEqual(["a", "b", "frame", "c"]);
    s.run((ctx) => reorderNodes(ctx, ["a", "frame"], "backward"));
    expect(ids()).toEqual(["a", "frame", "b", "c"]);
    s.run((ctx) => reorderNodes(ctx, ["c"], "back"));
    expect(ids()).toEqual(["c", "a", "frame", "b"]);
  });
});

describe("copies", () => {
  it("pastes a subtree into a rotated frame with fresh ids and the same world box", () => {
    const s = session(board());
    const groupId = s.run((ctx) => groupNodes(ctx, ["a", "b"])).selection[0]!;
    const before = roundBox(absoluteBox(s.doc, "b"));
    const clipboard = parseClipboard(serializeClipboard(s.doc, [groupId, "a"])!)!;
    const pasted = s.run((ctx) =>
      pasteClipboard(ctx, clipboard, { pageId: PAGE, parentId: "frame" }),
    );
    expect(pasted.selection).toHaveLength(1);
    const [copyB] = childrenOf(s.doc, pasted.selection[0]!, PAGE).slice(-1);
    expect(copyB!.id).not.toBe("b");
    expect(roundBox(absoluteBox(s.doc, copyB!.id))).toEqual(before);
  });

  it("duplicates a page with its tree and deletes it again, never the last page or into it", () => {
    const s = session(board());
    s.run((ctx) => groupNodes(ctx, ["a", "b"]));
    const copyPage = s.run((ctx) => duplicatePage(ctx, PAGE)).selection[0]!;
    expect(s.doc.pages.map((page) => page.name)).toEqual(["Page 1", "Page 1 copy"]);
    const copyRoots = childrenOf(s.doc, null, copyPage);
    expect(copyRoots).toHaveLength(3);
    expect(descendants(s.doc, copyRoots[1]!.id)).toHaveLength(2);

    expect(s.run((ctx) => deletePage(ctx, copyPage)).selection).toEqual([PAGE]);
    const intoDeleted = { pageId: copyPage, parentId: null };
    const clipboard = parseClipboard(serializeClipboard(s.doc, ["c"])!)!;
    expect(s.run((ctx) => pasteClipboard(ctx, clipboard, intoDeleted)).changes.nodes).toEqual([]);
    const created = s.run((ctx) =>
      createNode(ctx, { type: "rect", x: 0, y: 0, w: 1, h: 1 }, intoDeleted),
    );
    expect(created.changes.nodes).toEqual([]);
    expect([...s.doc.records.nodes.values()].every((n) => n.pageId === PAGE)).toBe(true);
    expect(s.run((ctx) => deletePage(ctx, PAGE)).changes.tombstones).toEqual([]);
  });
});

describe("history", () => {
  it("undoes and redoes a coalesced gesture and a structural edit", () => {
    const s = session(board());
    const history = createDesignHistory();
    const original = s.doc;
    const record = (edit: { changes: Parameters<typeof s.apply>[0] }, gesture?: string) => {
      history.record(before, edit.changes, gesture);
    };
    let before = s.doc;
    record(
      s.run((ctx) => moveNodes(ctx, ["a"], { x: 5, y: 0 })),
      "drag",
    );
    before = s.doc;
    record(
      s.run((ctx) => moveNodes(ctx, ["a"], { x: 5, y: 0 })),
      "drag",
    );
    history.seal();
    before = s.doc;
    record(s.run((ctx) => groupNodes(ctx, ["a", "b"])));
    const grouped = s.doc;

    s.apply(history.undo(s.doc, s.clock, "tester")!);
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).toEqual(["frame", "a", "b", "c"]);
    expect(s.doc.node("a")).toMatchObject({ x: 20 });
    s.apply(history.undo(s.doc, s.clock, "tester")!);
    expect(s.doc.node("a")).toMatchObject({ x: 10 });
    expect(history.canUndo()).toBe(false);
    expect(s.doc.records.nodes.size).toBe(original.records.nodes.size);

    s.apply(history.redo(s.doc, s.clock, "tester")!);
    s.apply(history.redo(s.doc, s.clock, "tester")!);
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).toEqual(
      childrenOf(grouped, null, PAGE).map((n) => n.id),
    );
    expect(s.doc.node("a")).toMatchObject({ x: grouped.node("a")!.x });
  });

  it("undo keeps newer remote edits and never resurrects remote deletes", () => {
    const s = session(board());
    const history = createDesignHistory();
    const before = s.doc;
    history.record(before, s.run((ctx) => moveNodes(ctx, ["a", "b"], { x: 5, y: 0 })).changes);
    // Another replica changes a's fill (newer rev) and deletes b.
    const a = s.doc.node("a")!;
    const remoteRev = { at: s.clock.last + 10, by: "remote" };
    s.apply({
      pages: [],
      nodes: [{ ...a, fills: [{ type: "solid", color: "#ff0000" }], rev: remoteRev }],
      tombstones: [{ id: "b", rev: remoteRev }],
      assets: [],
    });
    s.clock.last = remoteRev.at;

    const undo = history.undo(s.doc, s.clock, "tester")!;
    s.apply(undo);
    expect(s.doc.node("a")).toMatchObject({ x: 10, fills: [{ type: "solid", color: "#ff0000" }] });
    expect(s.doc.node("b")).toBeUndefined();
    expect(undo.nodes.map((n) => n.id)).toEqual(["a"]);

    s.apply(history.redo(s.doc, s.clock, "tester")!);
    expect(s.doc.node("a")).toMatchObject({ x: 15, fills: [{ type: "solid", color: "#ff0000" }] });
    expect(s.doc.node("b")).toBeUndefined();
  });

  it("undo relayouts a stack whose children changed remotely since", () => {
    const s = session(rowStack(["a", "b", "c"]));
    const history = createDesignHistory();
    const before = s.doc;
    history.record(
      before,
      s.run((ctx) => resizeNode(ctx, "a", { x: 0, y: 0, w: 200, h: 100 })).changes,
    );
    s.apply(
      resizeNode({ doc: s.doc, clock: s.clock, replicaId: "remote" }, "b", {
        x: 210,
        y: 0,
        w: 50,
        h: 100,
      }).changes,
    );

    s.apply(history.undo(s.doc, s.clock, "tester")!);
    expect(["a", "b", "c"].map((id) => [s.doc.node(id)!.x, s.doc.node(id)!.w])).toEqual([
      [0, 100],
      [110, 50],
      [170, 100],
    ]);
    expect(s.doc.node("stack")!.w).toBe(270);

    s.apply(history.redo(s.doc, s.clock, "tester")!);
    expect(s.doc.node("c")!.x).toBe(270);
    expect(s.doc.node("stack")!.w).toBe(370);
  });
});

describe("merged trees", () => {
  it("concurrent reparents forming a cycle keep every node in the tree", () => {
    const s = session(board());
    s.run((ctx) => reparentNodes(ctx, ["b"], { pageId: PAGE, parentId: "frame" }));
    const frame = s.doc.node("frame")!;
    // A remote replica put frame under b concurrently; merged, frame -> b -> frame.
    s.apply({
      pages: [],
      nodes: [{ ...frame, parentId: "b", rev: { at: s.clock.last + 1, by: "remote" } }],
      tombstones: [],
      assets: [],
    });
    const roots = childrenOf(s.doc, null, PAGE).map((n) => n.id);
    expect(roots).toContain("frame");
    expect(childrenOf(s.doc, "frame", PAGE).map((n) => n.id)).toEqual(["b"]);
    expect(s.doc.node("frame")!.parentId).toBeNull();
    expect(absoluteBox(s.doc, "b")).not.toBeNull();
    // The doc matches a from-scratch build of the same records.
    const rebuilt = docOf([...s.doc.records.nodes.values()]);
    expect(childrenOf(rebuilt, null, PAGE)).toEqual(childrenOf(s.doc, null, PAGE));
  });

  it("orphans from a remote parent delete show at the page root and re-attach on restore", () => {
    const s = session(board());
    s.run((ctx) => reparentNodes(ctx, ["c"], { pageId: PAGE, parentId: "frame" }));
    const frame = s.doc.node("frame")!;
    const rev = { at: s.clock.last + 1, by: "remote" };
    s.apply({ pages: [], nodes: [], tombstones: [{ id: "frame", rev }], assets: [] });
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).toContain("c");
    s.apply({
      pages: [],
      nodes: [{ ...frame, rev: { at: rev.at + 1, by: "remote" } }],
      tombstones: [],
      assets: [],
    });
    expect(childrenOf(s.doc, "frame", PAGE).map((n) => n.id)).toEqual(["c"]);
    expect(childrenOf(s.doc, null, PAGE).map((n) => n.id)).not.toContain("c");
    expect(applyChanges(s.doc, { pages: [], nodes: [], tombstones: [], assets: [] }).doc).toBe(
      s.doc,
    );
  });
});

describe("stacks", () => {
  it("a lone group becomes a stack whose children reflow at the median gap", () => {
    const s = session(
      docOf([
        node({ id: "r1", type: "rect", order: "a1", x: 0, y: 0, w: 50, h: 20 }),
        node({ id: "r2", type: "rect", order: "a2", x: 110, y: 5, w: 50, h: 20 }),
        node({ id: "r3", type: "rect", order: "a3", x: 230, y: 0, w: 50, h: 20 }),
        node({ id: "r4", type: "rect", order: "a4", x: 370, y: 10, w: 50, h: 20 }),
      ]),
    );
    const groupId = s.run((ctx) => groupNodes(ctx, ["r1", "r2", "r3", "r4"])).selection[0]!;
    const edit = s.run((ctx) => wrapInStack(ctx, [groupId]));
    expect(edit.selection).toEqual([groupId]);
    expect(s.doc.node(groupId)).toMatchObject({
      type: "frame",
      layout: { direction: "row", gap: 70 },
      w: 410,
      h: 20,
    });
    expect(["r1", "r2", "r3", "r4"].map((id) => s.doc.node(id)!.x)).toEqual([0, 120, 240, 360]);
    expect(["r1", "r2", "r3", "r4"].map((id) => s.doc.node(id)!.y)).toEqual([0, 0, 0, 0]);
  });

  it("dragging a child out of a stack drops it where it was dragged and the stack hugs the rest", () => {
    const s = session(rowStack(["a", "b"]));
    s.run((ctx) =>
      moveAndReparentNodes(ctx, ["b"], { x: 500, y: 500 }, { pageId: PAGE, parentId: null }),
    );
    expect(s.doc.node("b")).toMatchObject({ parentId: null, x: 610, y: 500 });
    expect(s.doc.node("stack")).toMatchObject({ w: 100, h: 100 });
    expect(s.doc.node("a")).toMatchObject({ x: 0, y: 0 });
  });
});

describe("text auto-size", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refits a grow-to-fit text layer when its font changes", () => {
    class FakeCanvas {
      getContext() {
        return {
          font: "",
          measureText(this: { font: string }, text: string) {
            const size = Number(/([\d.]+)px/.exec(this.font)![1]);
            const bold = /^(italic )?[6-9]00 /.test(this.font);
            return { width: text.length * size * (bold ? 0.6 : 0.5) };
          },
        };
      }
    }
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const s = session(
      docOf([
        node({
          id: "t",
          type: "text",
          w: 128,
          h: 22,
          text: "Hello",
          autoSize: "width",
          font: { family: "Inter", size: 16, weight: 400 },
        }),
      ]),
    );
    s.run((ctx) => setNodeProps(ctx, ["t"], { font: { family: "Inter", size: 32, weight: 700 } }));
    expect(s.doc.node("t")).toMatchObject({ w: 96, h: 44 });
  });
});
