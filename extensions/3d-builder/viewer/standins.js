/**
 * Convex pieces that stand in for parts in Try it, since only convex shapes can collide.
 * They start coarse, and are cut finer only where two parts' pieces run into each other while the parts themselves don't.
 */
import RAPIER from 'rapier';
import * as THREE from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { breathe } from './lens.js';
import { separation } from './separation.js';

const S = 0.01;                       // the simulation's scale, as in playground.js
const TOUCH = 0.02;                   // mm that pieces of parts which touch may run into each other
const KEEP = 0.1;                     // mm of a gap between parts that their pieces leave open, or half of it if it's smaller
const REAL = 0.15;                    // mm; parts that overlap by more than this really do collide, so their pieces do too
const TRIM = 0.15;                    // mm that can be shaved off a piece instead of cutting it
const SMALLEST = 1.2;                 // mm; a piece this small isn't cut again
const MOST = 1500;                    // pieces for one part
const EFFORT = 250_000;               // lookups spent joining pieces back up, for the whole design: about a second. Not a time, or a busy computer would get other pieces
const CORNERS = 24 * 3;               // a piece with more corners than this keeps only its outermost ones
const ROUND = 16, BROAD = 5;          // the most corners for a flat side more than this many mm across
const ROUGH = 2000;                   // triangles; more than this are only looked at roughly until the piece is settled
const FREED = 0.25;                   // share of a piece that a cut has to free to be worth making there
const LOOK = 5;                       // mm between the places on a broad side where a piece is checked for hollows
const FINE = 1500;                    // triangles; trying every way to cut more than this takes too long
const TURN = 25;                      // ms between letting the page do other things
let lookups = 0;                      // of the distance to a part, and of whether two pieces clash
const O = { x: 0, y: 0, z: 0 }, Q = { x: 0, y: 0, z: 0, w: 1 };
/** How far a piece may bulge out of a part this big, in mm, where nothing is near. */
export const looseness = (size) => THREE.MathUtils.clamp(size * 0.025, 0.5, 3);

/** The six main directions, and this many more spread evenly between them. */
const around = (n) => {
  const out = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  for (let i = 0; i < n; i++) { const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), a = Math.PI * (1 + Math.sqrt(5)) * (i + 0.5); out.push([r * Math.cos(a), r * Math.sin(a), z]); }
  return out;
};
const AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], WAYS = around(90), FEW = around(30);
/** The outermost of a list of numbers, three to a point, in every direction. */
function outermost(flat, ways = WAYS) {
  const out = new Set();
  for (const [x, y, z] of ways) {
    let best = -Infinity, at = 0;
    for (let i = 0; i < flat.length; i += 3) { const d = flat[i] * x + flat[i + 1] * y + flat[i + 2] * z; if (d > best) { best = d; at = i; } }
    out.add(at);
  }
  return [...out].map((i) => [flat[i], flat[i + 1], flat[i + 2]]);
}

const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
/** Cut triangles, nine numbers each, by the plane this far along a direction. Returns what's on each side. */
export function split(tris, way, at) {
  const low = [], high = [], [x, y, z] = way;
  for (let i = 0; i < tris.length; i += 9) {
    const s = [0, 3, 6].map((k) => { const d = tris[i + k] * x + tris[i + k + 1] * y + tris[i + k + 2] * z - at; return Math.abs(d) < 1e-7 ? 0 : d; });
    if (s[0] <= 0 && s[1] <= 0 && s[2] <= 0) { for (let k = 0; k < 9; k++) low.push(tris[i + k]); continue; }
    if (s[0] >= 0 && s[1] >= 0 && s[2] >= 0) { for (let k = 0; k < 9; k++) high.push(tris[i + k]); continue; }
    const p = [0, 3, 6].map((k) => [tris[i + k], tris[i + k + 1], tris[i + k + 2]]), sides = [[], []];
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3;
      if (s[a] <= 0) sides[0].push(p[a]);
      if (s[a] >= 0) sides[1].push(p[a]);
      if ((s[a] < 0 && s[b] > 0) || (s[a] > 0 && s[b] < 0)) { const t = s[a] / (s[a] - s[b]), q = p[a].map((v, k) => v + (p[b][k] - v) * t); sides[0].push(q); sides[1].push(q); }
    }
    sides.forEach((poly, n) => { for (let k = 1; k + 1 < poly.length; k++) (n ? high : low).push(...poly[0], ...poly[k], ...poly[k + 1]); });
  }
  return [low, high];
}

/** The sides of the convex shape around some points, as triangles. */
const triangles = (points) => new ConvexHull().setFromPoints(points.map((p) => new THREE.Vector3(...p))).faces.map(({ edge }) => [edge.tail().point, edge.head().point, edge.next.head().point]);

/** The same for a convex shape, given as points with its sides as triangles. Returns the points of each half. */
function halve(points, faces, way, at) {
  const low = [], high = [], n = new THREE.Vector3(...way);
  for (const p of points) { const d = dot(p, way) - at; if (d <= 1e-7) low.push(p); if (d >= -1e-7) high.push(p); }
  for (const f of faces) f.forEach((p, i) => {
    const q = f[(i + 1) % 3], a = p.dot(n) - at, b = q.dot(n) - at;
    if (a < -1e-7 && b > 1e-7) { const on = p.clone().lerp(q, a / (a - b)).toArray(); low.push(on); high.push(on); }      // each edge belongs to two faces, once each way
  });
  return [low, high];
}

/**
 * Slice a convex shape until no broad flat side has too many corners. However many it has, Rapier stands it on four neighboring ones,
 * so a round base would teeter on a bit of its rim and fall over. Takes and returns lists of points.
 */
function sliced(points) {
  const faces = triangles(points), sides = [];
  for (const f of faces) {
    const n = f[1].clone().sub(f[0]).cross(f[2].clone().sub(f[0])), big = n.length();
    if (big < 1e-9) continue;
    n.divideScalar(big);
    const side = sides.find((s) => s.n.dot(n) > 0.99999 && Math.abs(s.n.dot(f[0]) - s.d) < 0.01) ?? sides[sides.push({ n, d: n.dot(f[0]), corners: new Set() }) - 1];
    for (const p of f) side.corners.add(p);
  }
  for (const { corners } of sides.filter((s) => s.corners.size > ROUND)) {
    const box = new THREE.Box3().setFromPoints([...corners]), size = box.getSize(new THREE.Vector3()).toArray(), axis = size.indexOf(Math.max(...size)), at = box.getCenter(new THREE.Vector3()).getComponent(axis);
    if (size[axis] < BROAD) continue;
    return halve(points, faces, AXES[axis], at).flatMap(sliced);
  }
  return [points];
}

/** Part of a part: whatever of it is inside a cell, which is a convex shape given as points. */
class Piece {
  /** With a lot of triangles it's only rough to begin with: enough to see that it bulges too much, or how best to cut it. settle() finishes it. */
  constructor(part, cell, tris) {
    Object.assign(this, { part, cell, tris, inside: cell.filter((p) => part.holds(new THREE.Vector3(...p))), rough: tris.length > ROUGH * 9 });
    this.shapeFrom([...this.inside, ...(this.rough ? outermost(tris, FEW) : tris.length > CORNERS * 3 ? outermost(tris) : Array.from({ length: tris.length / 3 }, (_, i) => tris.slice(i * 3, i * 3 + 3)))]);
  }
  settle() {
    if (this.rough) { Object.assign(this, { rough: false, reach: undefined, hull: undefined, ways: undefined, outer: undefined, room: undefined }); this.shapeFrom([...this.inside, ...outermost(this.tris)]); }
    return this;
  }
  shapeFrom(pts) {
    this.points = [...new Map(pts.map((p) => [p.map((v) => v.toFixed(4)).join(), p])).values()];
    if (this.points.length > CORNERS * 2) this.points = outermost(this.points.flat());
    this.box = [0, 1, 2].map((k) => { let low = Infinity, high = -Infinity; for (const p of this.points) { low = Math.min(low, p[k]); high = Math.max(high, p[k]); } return [low, high]; });
    this.size = Math.max(...this.box.map(([a, b]) => b - a));
    this.empty = this.points.length < 4 || this.box.some(([a, b]) => b - a < 1e-3);
    if (!this.empty) this.shape = RAPIER.ColliderDesc.convexHull(Float32Array.from(this.points.flat(), (v) => v * S))?.shape;
    this.empty ||= !this.shape;
  }
  get faces() {
    return (this.hull ??= triangles(this.points));
  }
  /** The directions its sides face. */
  get sides() {
    if (this.ways) return this.ways;
    const all = new Map();
    for (const [a, b, c] of this.faces) { const n = b.clone().sub(a).cross(c.clone().sub(a)), big = n.length(); if (big > 1e-6) all.set(n.divideScalar(big).toArray().map((v) => v.toFixed(3)).join(), n.toArray()); }
    return (this.ways = [...all.values()]);
  }
  /** Those of its sides that are the part's own surface, rather than where it was cut. */
  get skin() {
    if (this.outer) return this.outer;
    const all = new Map(), mid = new THREE.Vector3();
    for (const [a, b, c] of this.faces) {
      const n = b.clone().sub(a).cross(c.clone().sub(a)), big = n.length(), key = big > 1e-6 && n.divideScalar(big).toArray().map((v) => v.toFixed(2)).join();
      if (key && !all.has(key) && (this.fixed || this.part.away(mid.copy(a).add(b).add(c).divideScalar(3)) > -2 * TRIM)) all.set(key, n.toArray());
    }
    return (this.outer = [...all.values()]);
  }
  get volume() { return (this.room ??= this.faces.reduce((n, [a, b, c]) => n + a.dot(b.clone().cross(c)) / 6, 0)); }
  /** How far it reaches outside the part, in mm. Stops looking once that's more than `enough`. */
  bulges(enough = Infinity) {
    if (this.fixed) return -1;
    if (this.reach !== undefined) return this.reach;
    let most = 0;
    const at = new THREE.Vector3(), exact = enough === Infinity, apart = Math.max(LOOK, 3 * this.part.loose);
    for (const [a, b, c] of this.faces) {
      const long = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
      // Its corners are on the part, so nowhere on it is further out than the nearest corner is away. Small sides needn't be checked.
      if (!exact && long < 1.7 * enough) continue;
      const n = Math.min(Math.max(2, Math.ceil(long / apart)), 24);      // often enough not to miss a hollow in a broad side
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
        if (i === n || j === n || i + j === 0) continue;
        at.copy(a).multiplyScalar(i / n).addScaledVector(b, j / n).addScaledVector(c, (n - i - j) / n);
        most = Math.max(most, this.part.away(at));
        if (most > enough) return most;
      }
      if (n === 2) { most = Math.max(most, this.part.away(at.copy(a).add(b).add(c).divideScalar(3))); if (most > enough) return most; }
    }
    if (exact) this.reach = most;
    return most;
  }
  /** Cut it in two by a plane. A joined or trimmed piece is remade from the part first. */
  cut(way, at) {
    const cells = halve(this.cell, (this.walls ??= triangles(this.cell)), way, at), tris = split(this.tris, way, at);
    return [0, 1].map((i) => (cells[i].length < 4 ? null : new Piece(this.part, cells[i], tris[i]))).map((p) => (p?.empty ? null : p));
  }
  /** Cut it across whichever axis leaves the least empty space inside the halves. */
  halves() {
    const long = this.box.map(([lo, hi]) => hi - lo), longest = Math.max(...long);
    const cut = (axis) => this.cut(AXES[axis], this.box[axis][0] + long[axis] * this.part.cut).filter(Boolean);
    if (this.tris.length > FINE * 9) return cut(long.indexOf(longest));
    let best = null, least = Infinity;
    for (const axis of [0, 1, 2]) {
      if (long[axis] < longest * 0.15 || long[axis] < SMALLEST / 2) continue;
      const two = cut(axis), fill = two.reduce((n, p) => n + p.volume, 0) * (1 + 0.02 * (longest / long[axis] - 1));      // all else equal, avoid slivers
      if (fill < least) { least = fill; best = two; }
    }
    return best;
  }
  /**
   * Cut it so that less of it runs into something. Best is along that thing's own surface, this far off, as everything beyond is clear of it.
   * If that wouldn't free much, as in a shell that follows it all the way round, halve it. Returns the pieces: none once only slivers stick out.
   */
  around(q, off) {
    const past = q.skin.map((way) => ({ way, d: this.along(way) - q.along(way) - off })).filter(({ d }) => d > TRIM).sort((a, b) => b.d - a.d);
    if (!past.length && q.sides.every((way) => this.along(way) - q.along(way) - off <= TRIM)) return [];
    let best = null, most = FREED * this.volume;
    for (const { way } of past.slice(0, 4)) { const two = this.cut(way, q.along(way) + off), free = two[1]?.volume ?? 0; if (free > most) { most = free; best = two; } }
    if (best) return best.filter(Boolean);
    if (this.size > SMALLEST) { const two = this.halves(); if (two?.length > 1) return two; }
    return past.length ? this.cut(past[0].way, q.along(past[0].way) + off).filter(Boolean) : null;
  }
  /** The same piece with one side pushed in, so it reaches no further than `far` along a direction. */
  trimmed(way, far) {
    const p = this.like({ trims: (this.trims || 0) + 1 });
    p.shapeFrom(this.points.map((q) => { const over = q[0] * way[0] + q[1] * way[1] + q[2] * way[2] - far; return over > 0 ? q.map((v, i) => v - way[i] * over) : q; }));
    return p.empty ? null : p;
  }
  along(way) { let most = -Infinity; for (const p of this.points) most = Math.max(most, dot(p, way)); return most; }
  /** One piece covering this and another. */
  with(o) {
    const p = this.like({ trims: 0 });
    p.shapeFrom([...this.points, ...o.points]);
    return p.empty ? null : p;
  }
  like(but) { return Object.assign(Object.create(Piece.prototype), this, { reach: undefined, hull: undefined, ways: undefined, outer: undefined, room: undefined, clear: undefined }, but); }
}

class Solid {
  constructor({ id, geometry, body, hulls }, n) {
    this.id = id; this.body = body;
    this.cut = [0.5, 0.463, 0.537, 0.481, 0.519, 0.447, 0.553][n % 7];      // so two parts' joins don't line up and catch on each other
    this.bvh = geometry.boundsTree;
    this.pos = geometry.getAttribute('position'); this.idx = geometry.index;
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    this.box = [0, 1, 2].map((k) => [min.getComponent(k), max.getComponent(k)]);
    this.loose = looseness(Math.max(...max.clone().sub(min).toArray()));
    if (hulls?.length) this.given = hulls.map((points) => { const p = Object.assign(Object.create(Piece.prototype), { part: this, fixed: true }); p.shapeFrom(points); return p; }).filter((p) => !p.empty);
  }
  get tris() { const { pos, idx } = this, out = new Array(idx.count * 3); for (let i = 0; i < idx.count; i++) { const v = idx.getX(i); out[i * 3] = pos.getX(v); out[i * 3 + 1] = pos.getY(v); out[i * 3 + 2] = pos.getZ(v); } return out; }
  holds(p) {
    const hits = this.bvh.raycast(new THREE.Ray(p, new THREE.Vector3(0.0123, 0.0217, 1).normalize()), THREE.DoubleSide).map((h) => h.distance).sort((a, b) => a - b);
    return hits.filter((d, i) => !i || d - hits[i - 1] > 1e-5).length % 2 === 1;
  }
  /** Distance from the part's surface to a point, less than zero inside it. Also gives the nearest spot on it. */
  away(p, spot = {}) {
    lookups++;
    this.bvh.closestPointToPoint(p, spot);
    if (spot.distance < 1e-6) return 0;
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(this.pos, this.idx.getX(spot.faceIndex * 3 + k)));
    // Straight out from the middle of a face, the face says which side this is. Nearest to an edge it can be wrong, so count crossings.
    const side = b.sub(a).cross(c.sub(a)).normalize().dot(p.clone().sub(spot.point)) / spot.distance;
    return (Math.abs(side) > 0.99 ? side > 0 : !this.holds(p)) ? spot.distance : -spot.distance;
  }
  async coarse(rest) {
    if (this.given) return this.given;
    const todo = [new Piece(this, Array.from({ length: 8 }, (_, i) => this.box.map((side, k) => side[(i >> k) & 1])), this.tris)], done = [];
    while (todo.length) {
      await rest();
      const p = todo.pop();
      if (p.empty) continue;
      const fine = p.size < SMALLEST * 2 || done.length + todo.length > MOST || (p.bulges(this.loose) <= this.loose && p.settle().bulges(this.loose) <= this.loose);
      await rest();
      const two = fine ? null : p.halves();
      if (two) todo.push(...two); else done.push(p.settle());
    }
    return done;
  }
}

const apart = (a, b, by) => a.box.some(([lo, hi], k) => lo > b.box[k][1] + by || hi < b.box[k][0] - by);
/** How far apart the two parts really are where their pieces meet, in mm. Less than zero if they overlap. */
function gap(a, b, at) {
  const spot = {}, from = (one, other) => { one.part.away(at, spot); return other.part.away(spot.point.clone()); };
  return Math.min(from(a, b), from(b, a));
}
/** How much closer two pieces are than they should be, in mm, and which way is into b. Null if they're fine, which is remembered. */
function clash(a, b) {
  lookups++;
  if (apart(a, b, KEEP) || a.clear?.has(b)) return null;
  const hit = meet(a, b);
  if (!hit) { (a.clear ??= new WeakSet()).add(b); (b.clear ??= new WeakSet()).add(a); }
  return hit;
}
function meet(a, b) {
  const { d, way } = separation(a, b);
  if (d >= KEEP) return null;
  // Whatever overlaps, or nearly does, is where their boxes do.
  const at = new THREE.Vector3(...a.box.map(([lo, hi], k) => (Math.max(lo, b.box[k][0]) + Math.min(hi, b.box[k][1])) / 2)), real = gap(a, b, at);
  const least = real > 0 ? Math.min(KEEP, real / 2) - TOUCH : real > -REAL ? -TOUCH : real - TOUCH;
  if (d < least) return { depth: least - d, way, least };
  // Rapier can get a touching pair badly wrong, one way round or the other, and would shove the parts about. Moving them slightly usually cures it.
  if (d > TOUCH) return null;
  const wild = Math.min(...[[a, b], [b, a]].map(([p, q]) => p.shape.contactShape(O, Q, q.shape, O, Q, 0)?.distance ?? 0)) / S;
  return wild < Math.min(d, 0) - 3 * TOUCH ? { depth: 2 * TOUCH, way, least } : null;
}

/** Join pieces back up where one shape does the job of two. Each new piece is only tried with its neighbors. */
async function merge(pieces, others, loose, budget, rest) {
  /** A quick no: lines from one piece to the other that leave the part. Anything joining them would cover those too. */
  const strays = (a, b) => { const mid = new THREE.Vector3(); for (let i = 0; i < 6; i++) { const p = a.points[(i * 7) % a.points.length], q = b.points[(i * 11) % b.points.length]; if (a.part.away(mid.set((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2)) > loose) return true; } return false; };
  const live = new Set(pieces), todo = [...pieces].sort((a, b) => b.size - a.size), tried = new WeakMap();
  const near = (a, b) => a.box.every(([lo, hi], k) => lo <= b.box[k][1] + 0.01 && hi >= b.box[k][0] - 0.01);
  const span = (a, b) => Math.max(...a.box.map(([lo, hi], k) => Math.max(hi, b.box[k][1]) - Math.min(lo, b.box[k][0])));
  let left = budget;       // stopping early only leaves more pieces than needed
  while (todo.length && left > 0) {
    await rest();
    const start = lookups, a = todo.pop();
    if (!live.has(a)) continue;
    const past = tried.get(a) ?? tried.set(a, new WeakSet()).get(a);
    const beside = [...live].filter((b) => b !== a && !past.has(b) && near(a, b)).sort((b, c) => span(a, b) - span(a, c));
    for (const b of beside) {
      past.add(b);
      (tried.get(b) ?? tried.set(b, new WeakSet()).get(b)).add(a);
      if (strays(a, b)) continue;
      const m = a.with(b);
      if (!m || m.bulges(loose) > loose || others.some((o) => clash(m, o))) continue;
      live.delete(a); live.delete(b); live.add(m); todo.push(m);
      break;
    }
    left -= lookups - start;
  }
  return live;
}

/** Lets the page do other things now and then. If gone() says nobody is waiting for the answer any more, it stops the work by throwing `gone`. */
export function pauses(gone) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < TURN) return;
    await breathe();
    if (gone()) throw gone;
    since = performance.now();
  };
}

/**
 * parts: [{ id, geometry, body, hulls }]. hulls are pieces that came with a part, as lists of points, and are left as they are.
 * free(a, b) says two bodies never touch, as when a joint holds them. rest() is called often, to let the page get on with other things:
 * close-fitting parts take a second or two. Returns pieces by part id, each a list of points.
 */
export async function standIns(parts, { free = () => false, rest = async () => {} } = {}) {
  const solids = parts.map((p, n) => new Solid(p, n)), pieces = new Map();
  for (const s of solids) pieces.set(s, new Set(await s.coarse(rest)));
  const foes = new Map(solids.map((s) => [s, solids.filter((o) => o.body !== s.body && !free(o.body, s.body))]));
  // A piece that's cut or trimmed can reach a little past where it did, so everything that changes is checked again against all it could touch.
  const todo = solids.flatMap((s) => (foes.get(s).length ? [...pieces.get(s)] : []));
  while (todo.length) {
    await rest();
    const p = todo.pop();
    if (!pieces.get(p.part).has(p)) continue;
    let hit = null, q = null;
    for (const foe of foes.get(p.part)) {
      if ((p.fixed && foe.given) || apart(p, foe, KEEP)) continue;
      for (const o of pieces.get(foe)) if ((hit = clash(p, o))) { q = o; break; }
      if (q) break;
    }
    if (!q) continue;
    const loser = p.bulges() >= q.bulges() ? p : q, other = loser === p ? q : p, mine = pieces.get(loser.part);
    mine.delete(loser);
    let next = hit.depth > TRIM && loser.tris && mine.size < MOST ? loser.around(other, hit.least + 0.002)?.map((n) => n.settle()) : null;
    if (!next) {
      const way = loser === p ? hit.way : hit.way.map((v) => -v), t = (loser.trims || 0) < 12 ? loser.trimmed(way, loser.along(way) - hit.depth - 0.002) : null;
      next = t ? [t] : [];
    }
    for (const n of next) mine.add(n);
    todo.push(...next);
    if (loser !== p) todo.push(p);
  }
  const all = [...pieces.values()].reduce((n, p) => n + p.size, 0), byPart = new Map();
  for (const a of solids) if (!a.given) pieces.set(a, await merge(pieces.get(a), foes.get(a).flatMap((b) => [...pieces.get(b)]), a.loose, (EFFORT * pieces.get(a).size) / all, rest));
  for (const s of solids) {
    byPart.set(s.id, []);
    for (const p of pieces.get(s)) { await rest(); byPart.get(s.id).push(...sliced(p.points)); }
  }
  return byPart;
}
