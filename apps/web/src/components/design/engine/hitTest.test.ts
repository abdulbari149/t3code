import { describe, expect, it } from "vite-plus/test";

import { hitTestMarquee, hitTestPoint } from "./hitTest";
import { computeSnap } from "./snap";
import { docOf, node, PAGE } from "./testFixtures";

const doc = docOf([
  node({ id: "screen", type: "frame", order: "a0", x: 0, y: 0, w: 400, h: 400 }),
  node({ id: "card", type: "group", parentId: "screen", x: 50, y: 50, w: 200, h: 20 }),
  node({ id: "bar", type: "rect", parentId: "card", x: 0, y: 0, w: 200, h: 20, rotation: 90 }),
  node({ id: "free", type: "ellipse", order: "a1", x: 600, y: 0, w: 100, h: 50 }),
]);

describe("hitTestPoint", () => {
  it("hits through rotation and picks the selectable depth", () => {
    // The 200x20 bar turned 90 degrees stands upright around its center (150, 60).
    const inside = { x: 150, y: 140 };
    expect(hitTestPoint(doc, PAGE, inside)).toBe("card");
    expect(hitTestPoint(doc, PAGE, inside, { deep: true })).toBe("bar");
    expect(hitTestPoint(doc, PAGE, inside, { scopeId: "card" })).toBe("bar");
    expect(hitTestPoint(doc, PAGE, inside, { enterTopLevelFrames: false })).toBe("screen");
    expect(hitTestPoint(doc, PAGE, { x: 240, y: 60 })).toBe("screen");
    expect(hitTestPoint(doc, PAGE, { x: 695, y: 5 })).toBeNull();
    expect(hitTestPoint(doc, PAGE, { x: 650, y: 25 })).toBe("free");
  });
});

describe("hitTestMarquee", () => {
  it("uses the rotated outline, not the unrotated box", () => {
    expect(hitTestMarquee(doc, PAGE, { x: 200, y: 52, w: 40, h: 10 }, { scopeId: "card" })).toEqual(
      [],
    );
    expect(
      hitTestMarquee(doc, PAGE, { x: 140, y: 150, w: 40, h: 10 }, { scopeId: "card" }),
    ).toEqual(["bar"]);
    expect(
      hitTestMarquee(doc, PAGE, { x: 590, y: -10, w: 200, h: 100 }, { mode: "contain" }),
    ).toEqual(["free"]);
  });
});

describe("computeSnap", () => {
  it("snaps to the nearest edge and to equal spacing", () => {
    const targets = [
      { x: 0, y: 0, w: 50, h: 50 },
      { x: 100, y: 0, w: 50, h: 50 },
    ];
    const edge = computeSnap({ box: { x: 102, y: 200, w: 20, h: 20 }, targets, threshold: 5 });
    expect(edge.dx).toBe(-2);
    expect(edge.guides.some((guide) => guide.axis === "x" && guide.from.x === 100)).toBe(true);

    const spaced = computeSnap({ box: { x: 198, y: 0, w: 50, h: 50 }, targets, threshold: 5 });
    expect(spaced.dx).toBe(2);
    expect(spaced.guides.filter((guide) => guide.kind === "spacing")).toHaveLength(2);
  });
});
