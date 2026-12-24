import type { DesignStackLayout } from "@t3tools/contracts/designBoard";
import { describe, expect, it, vi } from "vite-plus/test";

import { DesignDraft } from "./draft";
import { resolveStackLayout } from "./layout";
import { createNode, setNodeProps } from "./ops";
import { docOf, node, PAGE, session } from "./testFixtures";

const stack = (overrides: Partial<DesignStackLayout> = {}): DesignStackLayout => ({
  direction: "row",
  gap: 10,
  padding: [5, 20, 5, 20],
  justify: "start",
  align: "start",
  ...overrides,
});

describe("resolveStackLayout", () => {
  it("shares free space between fill children after fixed ones and gaps", () => {
    const result = resolveStackLayout({ w: 300, h: 100, layout: stack({ align: "center" }) }, [
      { id: "a", w: 50, h: 20 },
      { id: "b", w: 999, h: 40, sizing: { h: "fill", v: "fixed" } },
      { id: "c", w: 999, h: 60, sizing: { h: "fill", v: "fill" } },
    ]);
    expect(result.boxes.get("a")).toEqual({ x: 20, y: 40, w: 50, h: 20 });
    expect(result.boxes.get("b")).toEqual({ x: 80, y: 30, w: 95, h: 40 });
    expect(result.boxes.get("c")).toEqual({ x: 185, y: 5, w: 95, h: 90 });
    expect([result.w, result.h]).toEqual([300, 100]);
  });

  it("hugs its content and places space-between and end alignment", () => {
    const hug = resolveStackLayout(
      {
        w: 1,
        h: 1,
        layout: stack({ direction: "column", padding: [8, 8, 8, 8], align: "end" }),
        sizing: { h: "hug", v: "hug" },
      },
      [
        { id: "a", w: 40, h: 10 },
        { id: "b", w: 80, h: 30 },
      ],
    );
    expect([hug.w, hug.h]).toEqual([96, 66]);
    expect(hug.boxes.get("a")).toEqual({ x: 48, y: 8, w: 40, h: 10 });

    const between = resolveStackLayout(
      { w: 200, h: 50, layout: stack({ padding: [0, 0, 0, 0], justify: "space-between" }) },
      [
        { id: "a", w: 20, h: 10 },
        { id: "b", w: 20, h: 10 },
        { id: "c", w: 20, h: 10 },
      ],
    );
    expect([...between.boxes.values()].map((box) => box.x)).toEqual([0, 90, 180]);
  });

  it("wraps onto new lines that stack along the cross axis", () => {
    const result = resolveStackLayout(
      { w: 100, h: 200, layout: stack({ padding: [0, 0, 0, 0], wrap: true }) },
      [
        { id: "a", w: 40, h: 10 },
        { id: "b", w: 40, h: 20 },
        { id: "c", w: 40, h: 10 },
      ],
    );
    expect(result.boxes.get("b")).toEqual({ x: 50, y: 0, w: 40, h: 20 });
    expect(result.boxes.get("c")).toEqual({ x: 0, y: 30, w: 40, h: 10 });
  });
});

describe("layout in ops", () => {
  it("relays out a stack and its hugging frame in the same change set", () => {
    const s = session(
      docOf([
        node({
          id: "stack",
          type: "frame",
          w: 10,
          h: 10,
          layout: stack({ padding: [0, 0, 0, 0] }),
          sizing: { h: "hug", v: "hug" },
        }),
        node({ id: "a", type: "rect", parentId: "stack", order: "a0", w: 30, h: 30 }),
      ]),
    );
    const edit = s.run((ctx) =>
      createNode(
        ctx,
        { type: "rect", x: 500, y: 500, w: 20, h: 50 },
        { pageId: PAGE, parentId: "stack" },
      ),
    );
    expect(edit.changes.nodes.map((n) => n.id).toSorted()).toEqual(["new-1", "stack"]);
    expect(s.doc.node("new-1")).toMatchObject({ x: 40, y: 0 });
    expect(s.doc.node("stack")).toMatchObject({ w: 60, h: 50 });

    s.run((ctx) => setNodeProps(ctx, ["a"], { hidden: true }));
    expect(s.doc.node("new-1")).toMatchObject({ x: 0 });
    expect(s.doc.node("stack")).toMatchObject({ w: 20 });
  });

  it("a hugging stack inside a stretching one takes the stretched size and settles at once", () => {
    const doc = (outerSizing: "fixed" | "hug") =>
      docOf([
        node({
          id: "outer",
          type: "frame",
          w: 400,
          h: 300,
          layout: stack({ direction: "column", padding: [0, 0, 0, 0], align: "stretch" }),
          sizing: { h: outerSizing, v: "fixed" },
        }),
        node({
          id: "inner",
          type: "frame",
          parentId: "outer",
          w: 100,
          h: 50,
          layout: stack({ padding: [0, 0, 0, 0] }),
          sizing: { h: "hug", v: "hug" },
        }),
        node({ id: "r", type: "rect", parentId: "inner", w: 100, h: 50 }),
      ]);
    const puts = vi.spyOn(DesignDraft.prototype, "put");

    const fixed = session(doc("fixed"));
    fixed.run((ctx) => setNodeProps(ctx, ["r"], { w: 120 }));
    expect(puts.mock.calls.length).toBeLessThan(20);
    expect(fixed.doc.node("inner")).toMatchObject({ w: 400, h: 50 });

    const hugging = session(doc("hug"));
    hugging.run((ctx) => setNodeProps(ctx, ["r"], { w: 160 }));
    expect(hugging.doc.node("outer")!.w).toBe(160);
    expect(hugging.doc.node("inner")!.w).toBe(160);
    hugging.run((ctx) => setNodeProps(ctx, ["r"], { w: 90 }));
    expect(hugging.doc.node("outer")!.w).toBe(90);
    puts.mockRestore();
  });
});
