/**
 * Fractional indexing (the base-62 scheme from rocicorp/fractional-indexing): an integer part whose
 * head letter encodes its length keeps repeated appends short, and a fractional tail allows
 * inserting between any two keys. Keys sort by plain string comparison.
 */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO = DIGITS[0]!;
const LAST = DIGITS[DIGITS.length - 1]!;
const SMALLEST_INTEGER = `A${ZERO.repeat(26)}`;

function integerLength(head: string): number {
  if (head >= "a" && head <= "z") return head.charCodeAt(0) - 97 + 2;
  if (head >= "A" && head <= "Z") return 90 - head.charCodeAt(0) + 2;
  throw new Error(`Invalid order key head: ${head}`);
}

function integerPart(key: string): string {
  const length = integerLength(key[0] ?? "");
  if (length > key.length) throw new Error(`Invalid order key: ${key}`);
  return key.slice(0, length);
}

function validateKey(key: string): void {
  if (key === SMALLEST_INTEGER) throw new Error(`Invalid order key: ${key}`);
  const fraction = key.slice(integerPart(key).length);
  if (fraction.endsWith(ZERO)) throw new Error(`Invalid order key: ${key}`);
  for (const char of key) if (!DIGITS.includes(char)) throw new Error(`Invalid order key: ${key}`);
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? ZERO) === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const digitA = a.length > 0 ? DIGITS.indexOf(a[0]!) : 0;
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (digitB - digitA > 1) return DIGITS[Math.round(0.5 * (digitA + digitB))]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[digitA]! + midpoint(a.slice(1), null);
}

function incrementInteger(x: string): string | null {
  const head = x[0]!;
  const digits = x.slice(1).split("");
  let carry = true;
  for (let i = digits.length - 1; carry && i >= 0; i--) {
    const d = DIGITS.indexOf(digits[i]!) + 1;
    if (d === DIGITS.length) {
      digits[i] = ZERO;
    } else {
      digits[i] = DIGITS[d]!;
      carry = false;
    }
  }
  if (!carry) return head + digits.join("");
  if (head === "Z") return `a${ZERO}`;
  if (head === "z") return null;
  const next = String.fromCharCode(head.charCodeAt(0) + 1);
  if (next > "a") digits.push(ZERO);
  else digits.pop();
  return next + digits.join("");
}

function decrementInteger(x: string): string | null {
  const head = x[0]!;
  const digits = x.slice(1).split("");
  let borrow = true;
  for (let i = digits.length - 1; borrow && i >= 0; i--) {
    const d = DIGITS.indexOf(digits[i]!) - 1;
    if (d === -1) {
      digits[i] = LAST;
    } else {
      digits[i] = DIGITS[d]!;
      borrow = false;
    }
  }
  if (!borrow) return head + digits.join("");
  if (head === "a") return `Z${LAST}`;
  if (head === "A") return null;
  const next = String.fromCharCode(head.charCodeAt(0) - 1);
  if (next < "Z") digits.push(LAST);
  else digits.pop();
  return next + digits.join("");
}

/** A key strictly between `a` and `b` (null means open-ended). Throws on invalid or unordered keys. */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null) validateKey(a);
  if (b !== null) validateKey(b);
  if (a !== null && b !== null && a >= b) throw new Error(`${a} >= ${b}`);
  if (a === null) {
    if (b === null) return `a${ZERO}`;
    const ib = integerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST_INTEGER) return ib + midpoint("", fb);
    if (ib < b) return ib;
    const decremented = decrementInteger(ib);
    if (decremented === null) throw new Error("Cannot decrement order key");
    return decremented;
  }
  const ia = integerPart(a);
  const fa = a.slice(ia.length);
  if (b === null) {
    const incremented = incrementInteger(ia);
    return incremented === null ? ia + midpoint(fa, null) : incremented;
  }
  const ib = integerPart(b);
  const fb = b.slice(ib.length);
  if (ia === ib) return ia + midpoint(fa, fb);
  const incremented = incrementInteger(ia);
  if (incremented === null) throw new Error("Cannot increment order key");
  return incremented < b ? incremented : ia + midpoint(fa, null);
}

/** `n` ascending keys strictly between `a` and `b`, spread so later inserts stay short. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [keyBetween(a, b)];
  if (b === null) {
    const keys = [keyBetween(a, null)];
    while (keys.length < n) keys.push(keyBetween(keys[keys.length - 1]!, null));
    return keys;
  }
  if (a === null) {
    const keys = [keyBetween(null, b)];
    while (keys.length < n) keys.push(keyBetween(null, keys[keys.length - 1]!));
    return keys.toReversed();
  }
  const middle = Math.floor(n / 2);
  const key = keyBetween(a, b);
  return [...keysBetween(a, key, middle), key, ...keysBetween(key, b, n - middle - 1)];
}

/**
 * Like `keysBetween`, but never throws: records from other replicas can carry equal or malformed
 * keys, and an insert must still land next to `a`. Ties then resolve by id.
 */
export function orderBetween(a: string | null, b: string | null, n = 1): string[] {
  try {
    return keysBetween(a, b, n);
  } catch {
    try {
      return keysBetween(a, null, n);
    } catch {
      return keysBetween(null, null, n);
    }
  }
}

/**
 * Keys for `n` items inserted at `index` among sorted siblings. Siblings with equal keys (two
 * replicas inserted at one spot) leave no key strictly between them, so the new keys go after the
 * tied run and before the next distinct key, never past a later sibling.
 */
export function orderAt(
  siblings: readonly { readonly order: string }[],
  index: number,
  n = 1,
): string[] {
  const below = siblings[index - 1]?.order ?? null;
  const above =
    below === null
      ? siblings[index]?.order
      : siblings.slice(index).find((sibling) => sibling.order > below)?.order;
  return orderBetween(below, above ?? null, n);
}
