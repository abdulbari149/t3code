import { describe, expect, it } from "vite-plus/test";

import { keyBetween, keysBetween, orderAt, orderBetween } from "./fractional";

describe("fractional order keys", () => {
  it("keeps appends and prepends short and sorted", () => {
    const appended = [keyBetween(null, null)];
    for (let i = 0; i < 2000; i++) appended.push(keyBetween(appended.at(-1)!, null));
    const prepended = [appended[0]!];
    for (let i = 0; i < 2000; i++) prepended.unshift(keyBetween(null, prepended[0]!));
    for (const keys of [appended, prepended]) {
      expect(keys.toSorted()).toEqual(keys);
      expect(Math.max(...keys.map((key) => key.length))).toBeLessThan(8);
    }
  });

  it("inserts between neighbours repeatedly without collisions", () => {
    const keys = keysBetween(null, null, 3);
    for (let i = 0; i < 300; i++) {
      const at = (i * 7) % (keys.length - 1);
      keys.splice(at + 1, 0, keyBetween(keys[at]!, keys[at + 1]!));
    }
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.toSorted()).toEqual(keys);
  });

  it("falls back to a key after `a` for tied or malformed neighbours", () => {
    const [key] = orderBetween("a1", "a1");
    expect(key! > "a1").toBe(true);
    expect(orderBetween("not a key!", null)).toHaveLength(1);
  });

  it("inserting between concurrently inserted twins never jumps past the next sibling", () => {
    // Two replicas inserted at one spot: x and y share a key; z follows.
    const siblings = [
      { id: "x", order: "a1" },
      { id: "y", order: "a1" },
      { id: "z", order: "a1V" },
    ];
    const [key] = orderAt(siblings, 1);
    expect(key! > "a1" && key! < "a1V").toBe(true);
    const [top] = orderAt(siblings, 3);
    expect(top! > "a1V").toBe(true);
  });
});
