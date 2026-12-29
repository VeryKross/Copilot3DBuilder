// How far apart two convex shapes are, or how far they overlap. Rapier's own answer is wrong for about one touching pair in a hundred, so this
// works it out again with more precision.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const furthest = (points, way) => { let best = points[0], most = -Infinity; for (const p of points) { const d = dot(p, way); if (d > most) { most = d; best = p; } } return best; };

/** The point nearest the origin on a triangle, and which of its corners it depends on. */
function onTriangle(a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), d1 = -dot(ab, a), d2 = -dot(ac, a), d3 = -dot(ab, b), d4 = -dot(ac, b), d5 = -dot(ab, c), d6 = -dot(ac, c);
  const mix = (list) => ({ at: [0, 1, 2].map((k) => list.reduce((n, [p, w]) => n + p[k] * w, 0)), keep: list.map(([p]) => p) });
  if (d1 <= 0 && d2 <= 0) return mix([[a, 1]]);
  if (d3 >= 0 && d4 <= d3) return mix([[b, 1]]);
  if (d6 >= 0 && d5 <= d6) return mix([[c, 1]]);
  const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const t = d1 / (d1 - d3); return mix([[a, 1 - t], [b, t]]); }
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const t = d2 / (d2 - d6); return mix([[a, 1 - t], [c, t]]); }
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const t = (d4 - d3) / (d4 - d3 + d5 - d6); return mix([[b, 1 - t], [c, t]]); }
  const all = va + vb + vc;
  return mix([[a, va / all], [b, vb / all], [c, vc / all]]);
}
/** The same for up to four points. Null if the origin is inside. */
function nearest(points) {
  if (points.length === 1) return { at: points[0], keep: points };
  if (points.length === 2) {
    const [a, b] = points, ab = sub(b, a), t = -dot(a, ab) / (dot(ab, ab) || 1);
    return t <= 0 ? { at: a, keep: [a] } : t >= 1 ? { at: b, keep: [b] } : { at: a.map((v, k) => v + ab[k] * t), keep: points };
  }
  if (points.length === 3) return onTriangle(...points);
  let best = null, inside = true;
  for (let i = 0; i < 4; i++) {
    const [a, b, c] = points.filter((_, k) => k !== i), n = cross(sub(b, a), sub(c, a)), far = dot(sub(points[i], a), n), here = -dot(a, n);
    if (far * here > 0 && Math.abs(far) > 1e-12) continue;       // the origin is on the inner side of this one
    inside = false;
    const r = onTriangle(a, b, c);
    if (!best || dot(r.at, r.at) < dot(best.at, best.at)) best = r;
  }
  return inside ? null : best;
}

/** The distance between two sets of points' convex shapes, and the direction from one to the other. Null if they touch or overlap (GJK). */
function apart(a, b) {
  let at = sub(b[0], a[0]), keep = [at];
  for (let i = 0; i < 60; i++) {
    const long = dot(at, at);
    if (long < 1e-14) return null;
    const next = sub(furthest(b, at.map((v) => -v)), furthest(a, at));
    if (long - dot(at, next) <= 1e-9 * long || keep.some((p) => p[0] === next[0] && p[1] === next[1] && p[2] === next[2])) break;
    const r = nearest([...keep, next]);
    if (!r) return null;
    if (dot(r.at, r.at) >= long) break;
    ({ at, keep } = r);
  }
  const d = Math.sqrt(dot(at, at));
  return { d, way: at.map((v) => v / d) };
}

/**
 * a and b: { points, sides }, sides being the outward directions of a shape's faces. Returns { d, way }: the distance between them in the points'
 * units, less than zero if they overlap, and the direction from a to b. For an overlap it's the shortest way out, square to one of the faces.
 */
export function separation(a, b) {
  const clear = apart(a.points, b.points);
  if (clear) return clear;
  let best = { d: -Infinity, way: null };
  const reach = (points, way) => dot(furthest(points, way), way);
  for (const n of a.sides) { const d = -reach(b.points, n.map((v) => -v)) - reach(a.points, n); if (d > best.d) best = { d, way: n }; }
  for (const n of b.sides) { const back = n.map((v) => -v), d = -reach(a.points, back) - reach(b.points, n); if (d > best.d) best = { d, way: back }; }
  return best;
}
