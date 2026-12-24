import type { DesignChangeSet, DesignNode, DesignPage } from "@t3tools/contracts/designBoard";
import { describe, expect, it } from "vite-plus/test";

import {
  compareDesignOrder,
  effectiveDesignParents,
  designRecordsOf,
  indexDesignRecords,
  makeDesignClock,
  mergeDesignChanges,
  mergeDesignChangesInto,
  nextRev,
  observeRev,
} from "./designBoard.ts";

const page = (id: string, at: number, by = "a"): DesignPage => ({
  id,
  name: id,
  order: "a0",
  rev: { at, by },
});
const rect = (id: string, at: number, by = "a", x = 0): DesignNode => ({
  id,
  type: "rect",
  pageId: "p1",
  parentId: null,
  order: "a0",
  x,
  y: 0,
  w: 10,
  h: 10,
  rev: { at, by },
});
const changes = (partial: Partial<DesignChangeSet>): DesignChangeSet => ({
  pages: [],
  nodes: [],
  tombstones: [],
  assets: [],
  ...partial,
});

const sorted = (records: DesignChangeSet) => ({
  pages: [...records.pages].toSorted((a, b) => a.id.localeCompare(b.id)),
  nodes: [...records.nodes].toSorted((a, b) => a.id.localeCompare(b.id)),
  tombstones: [...records.tombstones].toSorted((a, b) => a.id.localeCompare(b.id)),
  assets: [...records.assets].toSorted((a, b) => a.id.localeCompare(b.id)),
});

const replay = (sets: ReadonlyArray<DesignChangeSet>) => {
  const index = indexDesignRecords(changes({}));
  for (const set of sets) mergeDesignChangesInto(index, set);
  return sorted(designRecordsOf(index));
};

describe("mergeDesignChanges", () => {
  const sets = [
    changes({ pages: [page("p1", 1)], nodes: [rect("n1", 2, "a", 1), rect("n2", 2)] }),
    changes({ nodes: [rect("n1", 5, "b", 2)] }),
    changes({
      nodes: [rect("n1", 5, "a", 3)],
      tombstones: [{ id: "n2", rev: { at: 4, by: "b" } }],
    }),
    changes({ nodes: [rect("n2", 3, "a", 9)] }),
    changes({
      assets: [{ id: "h", mimeType: "image/png", width: 1, height: 1, byteLength: 4 }],
    }),
  ];

  it("converges to the same records in any order, and re-applying changes nothing", () => {
    const expected = replay(sets);
    expect(replay(sets.toReversed())).toEqual(expected);
    expect(replay([sets[2]!, sets[0]!, sets[4]!, sets[1]!, sets[3]!])).toEqual(expected);
    expect(replay([...sets, ...sets])).toEqual(expected);
    // `by` breaks the tie at at=5; the tombstone outranks the older n2 edit.
    expect(expected.nodes).toEqual([rect("n1", 5, "b", 2)]);
    expect(expected.tombstones).toEqual([{ id: "n2", rev: { at: 4, by: "b" } }]);
  });

  it("returns only the records that won, and the same doc when none did", () => {
    const base = { ...changes({ nodes: [rect("n1", 5)] }), serverRev: 3 };
    const stale = mergeDesignChanges(base, changes({ nodes: [rect("n1", 4, "z")] }));
    expect(stale.doc).toBe(base);
    expect(stale.accepted.nodes).toEqual([]);

    const tombstone = { id: "n1", rev: { at: 5, by: "a" } };
    const deleted = mergeDesignChanges(base, changes({ tombstones: [tombstone] }));
    expect(deleted.accepted.tombstones).toEqual([tombstone]);
    expect(deleted.doc.nodes).toEqual([]);
    expect(deleted.doc.serverRev).toBe(3);
  });

  it("orders siblings with equal fractional indexes by id", () => {
    const siblings = [
      { id: "b", order: "a1" },
      { id: "a", order: "a1" },
      { id: "c", order: "a0" },
    ];
    expect(siblings.toSorted(compareDesignOrder).map((s) => s.id)).toEqual(["c", "a", "b"]);
  });
});

describe("design clock", () => {
  it("stamps after every rev it has seen, even when the wall clock is behind", () => {
    const clock = makeDesignClock();
    expect(nextRev(clock, "a", 100)).toEqual({ at: 100, by: "a" });
    expect(nextRev(clock, "a", 100)).toEqual({ at: 101, by: "a" });
    observeRev(clock, { at: 500, by: "b" });
    expect(nextRev(clock, "a", 100)).toEqual({ at: 501, by: "a" });
  });
});

describe("effectiveDesignParents", () => {
  it("breaks a cycle from concurrent reparents at the newest move, the same in any merge order", () => {
    const base = changes({ nodes: [rect("a", 1), rect("b", 1)] });
    const aUnderB = changes({ nodes: [{ ...rect("a", 2, "x"), parentId: "b" }] });
    const bUnderA = changes({ nodes: [{ ...rect("b", 3, "y"), parentId: "a" }] });
    for (const order of [
      [base, aUnderB, bUnderA],
      [base, bUnderA, aUnderB],
    ]) {
      const index = indexDesignRecords(changes({}));
      for (const set of order) mergeDesignChangesInto(index, set);
      const parents = effectiveDesignParents(index.nodes);
      expect(parents.get("b")).toBeNull();
      expect(parents.get("a")).toBe("b");
    }
  });

  it("makes a child of a deleted or other-page parent a page root", () => {
    const index = indexDesignRecords(
      changes({
        nodes: [
          { ...rect("child", 2), parentId: "gone" },
          { ...rect("other", 1), pageId: "p2" },
          { ...rect("moved", 2), parentId: "other" },
        ],
      }),
    );
    const parents = effectiveDesignParents(index.nodes);
    expect(parents.get("child")).toBeNull();
    expect(parents.get("moved")).toBeNull();
  });
});
