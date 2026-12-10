export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Affine matrix in DOMMatrix order: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export const IDENTITY_MATRIX: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` after `n`: the result maps a point through `n` first. */
export function multiplyMatrix(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function applyMatrix(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/**
 * Maps a node's own box coordinates (0..w, 0..h) into its parent's coordinates. `x`/`y` is the
 * unrotated top-left in the parent; `rotation` (degrees) turns the box around its center.
 */
export function nodeLocalMatrix(node: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rotation?: number;
}): Matrix {
  const rotation = node.rotation ?? 0;
  if (rotation === 0) return [1, 0, 0, 1, node.x, node.y];
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const cx = node.x + node.w / 2;
  const cy = node.y + node.h / 2;
  const hw = node.w / 2;
  const hh = node.h / 2;
  return [cos, sin, -sin, cos, cx - cos * hw + sin * hh, cy - sin * hw - cos * hh];
}

export function matrixRotation(m: Matrix): number {
  return normalizeDegrees((Math.atan2(m[1], m[0]) * 180) / Math.PI);
}

function normalizeDegrees(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return Math.abs(wrapped) < 1e-9 ? 0 : wrapped;
}

/** Corners in order top-left, top-right, bottom-right, bottom-left, through `m`. */
export function boxCorners(m: Matrix, w: number, h: number): Point[] {
  return [
    applyMatrix(m, { x: 0, y: 0 }),
    applyMatrix(m, { x: w, y: 0 }),
    applyMatrix(m, { x: w, y: h }),
    applyMatrix(m, { x: 0, y: h }),
  ];
}

export function boundsOfPoints(points: readonly Point[]): Rect {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}
