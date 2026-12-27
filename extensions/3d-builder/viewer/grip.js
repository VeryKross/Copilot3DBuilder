// Works out how a hand would take hold of something: where the palm goes, and how far each finger closes before it touches.
import * as THREE from 'three';
import { FINGERS } from './hand.js';

const CELL = 3, REACH = 135, FAR = 24;    // mm. The space around the grip is measured on a grid, and distances past FAR don't matter
const SOFT = 1.2;                         // how far flesh gives before a finger counts as blocked
const ROUND = 16;                         // directions the palm is tried from
const UP = -0.2;                          // people hold things thumb side up. This allows level, but not upside down
const TURNS = 0.2;                        // cosine of how far a bar can bend from the row of fingers before it leads away from them
const deg = (r) => (r * 180) / Math.PI;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** Everything a hand could bump into. parts: [{ id, name, geometry, matrix }], in the table's frame, with the table top at z = 0. */
export class Space {
  constructor(parts, centre) {
    this.parts = parts.map((p) => {
      p.geometry.computeBoundingBox();
      return { ...p, back: p.matrix.clone().invert(), box: p.geometry.boundingBox, tree: p.geometry.boundsTree, at: p.geometry.getAttribute('position'), index: p.geometry.index };
    });
    this.low = centre.clone().subScalar(REACH);
    this.n = Math.ceil((2 * REACH) / CELL) + 2;
    this.cells = new Float32Array(this.n ** 3).fill(NaN);
  }

  /** Distance from a point to the nearest surface, less than zero inside something. Also says what it is. */
  nearest(p, most = FAR) {
    let best = { d: Math.min(p.z, most), part: p.z < most ? null : undefined };   // null is the table
    const q = V(), hit = {}, a = V(), b = V(), c = V();
    for (const part of this.parts) {
      q.copy(p).applyMatrix4(part.back);
      if (part.box.distanceToPoint(q) >= Math.min(best.d, most)) continue;
      if (!part.tree.closestPointToPoint(q, hit, 0, most)) continue;
      const i = hit.faceIndex * 3;
      a.fromBufferAttribute(part.at, part.index.getX(i)); b.fromBufferAttribute(part.at, part.index.getX(i + 1)); c.fromBufferAttribute(part.at, part.index.getX(i + 2));
      // Straight out from the middle of a face, the face says which side this is. Nearest to an edge it can be wrong, so count crossings.
      const side = b.sub(a).cross(c.sub(a)).normalize().dot(q.clone().sub(hit.point).normalize()), inside = Math.abs(side) > 0.99 ? side < 0 : part.tree.raycast(this.ray(q), THREE.DoubleSide).length % 2 === 1;
      const d = inside ? -hit.distance : hit.distance;
      if (d < best.d) best = { d, part };
    }
    return best;
  }

  ray(from) { this.probe ??= new THREE.Ray(V(), V(0.3713, 0.5571, 0.7429).normalize()); this.probe.origin.copy(from); return this.probe; }

  /** The same distance, quickly: read off the grid, which fills itself in where it's needed. */
  distance(x, y, z) {
    const { n, cells, low } = this, fx = (x - low.x) / CELL, fy = (y - low.y) / CELL, fz = (z - low.z) / CELL;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    if (i < 0 || j < 0 || k < 0 || i > n - 2 || j > n - 2 || k > n - 2) return Math.min(z, FAR);
    const u = fx - i, v = fy - j, w = fz - k;
    let d = 0;
    for (let c = 0; c < 8; c++) {
      const a = i + (c & 1), b = j + ((c >> 1) & 1), e = k + (c >> 2), at = (e * n + b) * n + a;
      let s = cells[at];
      if (s !== s) s = cells[at] = this.nearest(V(low.x + a * CELL, low.y + b * CELL, low.z + e * CELL)).d;
      d += s * (c & 1 ? u : 1 - u) * (c & 2 ? v : 1 - v) * (c & 4 ? w : 1 - w);
    }
    return d;
  }

  /** Distances along a ray to every surface it crosses, nearest first. only limits it to some parts. */
  crossings(from, towards, only = () => true) {
    const out = [], ray = new THREE.Ray();
    for (const part of this.parts.filter(only)) {
      ray.origin.copy(from).applyMatrix4(part.back);
      ray.direction.copy(towards).transformDirection(part.back);
      for (const hit of part.tree.raycast(ray, THREE.DoubleSide)) out.push(hit.distance);
    }
    return out.sort((a, b) => a - b);
  }
}

// ---------- feeling the shape ----------

const SPHERE = Array.from({ length: 90 }, (_, i) => { const z = 1 - (2 * i + 1) / 90, r = Math.sqrt(1 - z * z), a = i * 2.39996; return V(r * Math.cos(a), r * Math.sin(a), z); });
const across = (axis) => { const u = V(axis.y, axis.z, axis.x).cross(axis).normalize(); return [u, axis.clone().cross(u)]; };

/** How far something reaches from a point: to the first surface, or from inside a hollow thing like a cup, to the far side of its wall. */
const extent = (space, only, whole, from, towards, most) => {
  const all = space.crossings(from, towards, only), d = whole ? (all.length % 2 ? all[0] : all[1] ?? 0) : all[0] ?? most;
  return d < most ? d : whole ? 0 : most;
};

/** The direction something runs in around a point: the way it reaches furthest. */
function runs(reach) {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const s of SPHERE) { const d = reach(s, 45) ** 2, e = [s.x, s.y, s.z]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += d * e[i] * e[j]; }
  let axis = V(0.31, 0.27, 0.91);
  for (let i = 0; i < 40; i++) axis = V(...m.map((r) => r[0] * axis.x + r[1] * axis.y + r[2] * axis.z)).normalize();
  return axis.z < -0.01 ? axis.negate() : axis;
}

/** Slide a point to the middle of the cross-section around an axis. */
function centred(reach, from, axis) {
  const [u, v] = across(axis), shift = V();
  for (let i = 0; i < 12; i++) { const a = (i * Math.PI) / 6, w = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a)); shift.addScaledVector(w, reach(from, w, 60) / 6); }
  return from.clone().add(shift.clampLength(0, 25));
}

/** Follow a bar both ways from a point: [{ centre, axis, s }], s being how far along it is. */
function follow(space, only, whole, from) {
  const reach = (p, w, most) => extent(space, only, whole, p, w, most), solid = (p) => (whole ? Math.min(...across(V(0, 0, 1)).map((w) => reach(p, w, 120))) > 0 : space.crossings(p, V(0.36, 0.48, 0.8), only).length % 2 === 1);
  const axisAt = (p) => runs((w, most) => reach(p, w, most));
  let axis = axisAt(from), centre = centred(reach, from, axis);
  axis = axisAt(centre);
  centre = centred(reach, centre, axis);
  const out = [{ centre, axis, s: 0 }];
  for (const way of [1, -1]) {
    let at = out[0], going = axis.clone().multiplyScalar(way);
    /** The bar a little further on, or null where it ends. */
    const onward = (by) => {
      const next = at.centre.clone().addScaledVector(going, by);
      if (!solid(next)) return null;
      const a = whole ? axis.clone() : axisAt(next);
      if (a.dot(going) * way < 0) a.negate();
      if (Math.abs(a.dot(going)) < 0.75) return null;   // it has run into something wider
      const c = centred(reach, next, a);
      return c.distanceTo(next) > 6 ? null : { centre: c, axis: a, s: at.s + by * way };
    };
    while (Math.abs(at.s) < 72) {
      const next = onward(6) || onward(3);
      if (!next) break;
      const last = Math.abs(next.s - at.s) < 6;
      at = next;
      going = at.axis.clone().multiplyScalar(way);
      out.push(at);
      if (last) break;
    }
  }
  out.sort((a, b) => a.s - b.s);
  const between = (a, b) => ({ centre: a.centre.clone().lerp(b.centre, 0.5), axis: a.axis.clone().add(b.axis).normalize(), s: (a.s + b.s) / 2 });
  return out.flatMap((l, i) => (i && l.s - out[i - 1].s > 4 ? [between(out[i - 1], l), l] : [l]));
}

/** The same bar, followed from its own middle, so the answer doesn't depend on quite where it was clicked. Also says where along it the click was. */
function wholeBar(space, only, whole, from) {
  let line = follow(space, only, whole, from);
  for (let i = 0; i < 2; i++) {
    const half = (line[0].s + line.at(-1).s) / 2, k = Math.max(line.findIndex((l) => l.s >= half), 1), a = line[k - 1], b = line[k];
    if (b) line = follow(space, only, whole, a.centre.clone().lerp(b.centre, (half - a.s) / (b.s - a.s)));
  }
  const here = line.reduce((best, l) => (l.centre.distanceToSquared(from) < best.centre.distanceToSquared(from) ? l : best));
  return { line, here: here.s };
}

// ---------- trying a hand position ----------

/** How far a set of spots sinks into things, at most. Stops looking once it's worse than limit. */
function sinks(space, m, at, radius, limit = Infinity) {
  let worst = -Infinity;
  const e = m.elements;
  for (let i = 0, k = 0; i < radius.length; i++, k += 3) {
    const x = at[k], y = at[k + 1], z = at[k + 2];
    const s = radius[i] - space.distance(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
    if (s > worst) { worst = s; if (s > limit) return s; }
  }
  return worst;
}
const rodSpots = (rods, along) => ({ at: rods.flatMap((r) => along.flatMap((t) => r.from.clone().lerp(r.to, t).toArray())), radius: rods.flatMap((r) => along.map(() => r.radius)) });

/** Is any of the palm or forearm inside something? */
function palmFits(space, hand, m) {
  hand.palmSpots ??= rodSpots(hand.palm, [0, 0.5, 1]);
  hand.armSpots ??= rodSpots(hand.arm, [0, 0.35, 0.7, 1]);
  return sinks(space, m, hand.palmSpots.at, hand.palmSpots.radius, 3) <= 3 && sinks(space, m, hand.armSpots.at, hand.armSpots.radius, 0) <= 0;
}

/** Rotation and position of a hand, from where its thumb side, fingers and back point. */
function placed(hand, thumb, fingers, back, origin) {
  return new THREE.Matrix4().makeBasis(thumb.clone().multiplyScalar(hand.thumbSide), fingers, back).setPosition(origin);
}

/** Close a finger round a bar as far as it goes. bar(p) gives the middle of the bar beside a point, for telling how far round it has got. */
function wrap(space, m, choices, bar, back, fingers) {
  let best = null;
  const e = m.elements, tip = V();
  for (const c of choices) {
    const n = c.at.length;
    tip.set(c.at[n - 3], c.at[n - 2], c.at[n - 1]).applyMatrix4(m).sub(bar(c, m).centre);
    let round = deg(Math.atan2(tip.dot(fingers), tip.dot(back)));
    if (round < -100) round += 360;
    if (best && Math.min(round, 220) <= best.value) continue;    // it can't beat the best, however well it touches
    if (sinks(space, m, c.at, c.radius, SOFT) > SOFT) continue;
    let loose = 0, closest = Infinity;
    for (let i = 2; i < 6; i++) {
      const k = i * 3, x = c.at[k], y = c.at[k + 1], z = c.at[k + 2];
      const gap = space.distance(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]) - c.radius[i];
      loose += Math.min(Math.max(gap, 0), 15);
      if (i > 2) closest = Math.min(closest, gap);
    }
    const value = Math.min(round, 220) - 2.5 * loose;
    if (!best || value > best.value) best = { c, round, value, touches: closest < 4 };
  }
  return best;
}

/** Bring the thumb down on whatever is nearest, without going through the other fingers. */
function closeThumb(space, hand, m, choices, others) {
  let best = null;
  const e = m.elements, near = others.flatMap((o) => [3, 4, 5].map((i) => [o.at[i * 3], o.at[i * 3 + 1], o.at[i * 3 + 2], o.radius[i]]));
  for (const c of choices) {
    if (sinks(space, m, c.at, c.radius, 2) > 2) continue;
    const [x, y, z] = c.at.slice(-3), r = c.radius.at(-1);
    let crossed = 0;
    for (const [a, b, d, q] of near) for (const k of [9, 15]) crossed = Math.max(crossed, (r + q) * 0.9 - Math.hypot(c.at[k] - a, c.at[k + 1] - b, c.at[k + 2] - d));
    const gap = space.distance(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]) - r;
    const value = -Math.abs(gap) - crossed * 3 + c.a * 0.02;
    if (!best || value > best.value) best = { c, value, touches: gap < 4 };
  }
  return best;
}

/** Tidy a finger's angles once the hand's position is settled. */
const finer = (hand, finger, c, by) => { const out = []; for (let a = -by; a <= by; a += 2) for (let b = -by; b <= by; b += 2) out.push(hand.spots(finger, c.a + a, c.b + b)); return out; };

/** Prefer an arm that comes from where the person is, and not from below the table. */
function ease(fingers, person, centre) {
  const to = person.clone().sub(centre).setZ(0).normalize(), arm = fingers.clone().negate();
  return 4 * (arm.x * to.x + arm.y * to.y) - (arm.z < -0.3 ? 4 : 0) + (arm.z > 0.8 ? -1 : 0);
}

/** If a bar runs beside something, as a handle does, the direction of the gap between them. */
function gapBeside(space, only, centre, axis) {
  const [u, v] = across(axis);
  let best = null;
  for (let i = 0; i < 24; i++) {
    const a = (i * Math.PI) / 12, w = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a)), [out, next] = space.crossings(centre, w, only);
    if (next !== undefined && next - out > 4 && next < 75 && (!best || next < best.next)) best = { next, out, w };
  }
  return best;
}

/** The opening of a handle, as a strip from the middle of the bar across to what it's fixed to. */
const openingOf = (space, only, line) => line.flatMap(({ centre, axis, s }) => { const g = gapBeside(space, only, centre, axis); return g ? [{ s, w: g.w, out: g.out, bar: centre, body: centre.clone().addScaledVector(g.w, g.next) }] : []; });
/** Does a finger go through that opening, and not past or under it? */
function goesThrough(opening, c, m) {
  const joints = Array.from({ length: c.radius.length }, (_, i) => V(c.at[i * 3], c.at[i * 3 + 1], c.at[i * 3 + 2]).applyMatrix4(m)), hit = V(), ray = new THREE.Ray();
  for (let i = 1; i < joints.length; i++) {
    const long = joints[i].distanceTo(joints[i - 1]);
    ray.set(joints[i - 1], joints[i].clone().sub(joints[i - 1]).normalize());
    for (let k = 1; k < opening.length; k++) {
      const a = opening[k - 1], b = opening[k];
      if (b.s - a.s > 7) continue;
      for (const [p, q, r] of [[a.bar, b.bar, b.body], [a.bar, b.body, a.body]]) if (ray.intersectTriangle(p, q, r, false, hit) && hit.distanceTo(joints[i - 1]) <= long) return true;
    }
  }
  return false;
}
/** How long a row of fingers this thick can sit against the inside of a handle, around where it's held. Fingers sit in a straight row, so only the distance along that counts. */
function usable(space, opening, s, thick, row) {
  const sits = opening.map((o) => o.bar.clone().addScaledVector(o.w, o.out + thick / 2)), fits = (i) => !!sits[i] && space.nearest(sits[i]).d >= thick / 2 - SOFT;
  const at = opening.findIndex((o) => Math.abs(o.s - s) < 1.5);
  if (at < 0 || !fits(at)) return 0;
  let a = at, b = at, long = thick;
  const step = (i, j) => { const d = fits(j) && Math.abs(opening[j].s - opening[i].s) < 7 ? sits[j].clone().sub(sits[i]) : null, along = d && Math.abs(d.dot(row)); return along > TURNS * (d?.length() ?? 0) ? along : 0; };
  for (let d; (d = step(a, a - 1)); a--) long += d;
  for (let d; (d = step(b, b + 1)); b++) long += d;
  return long;
}

async function wraps(space, hand, only, whole, start, person, rest) {
  const { line, here } = wholeBar(space, only, whole, start), R = hand.palm[1].radius, found = [], reach = (p, w) => extent(space, only, whole, p, w, 110), most = 52 * hand.scale;
  /** The bar can curve, so take its middle where this finger is. off is how far past its end the finger is. */
  const beside = (c, m) => {
    const p = V(c.at[0], c.at[1], c.at[2]).applyMatrix4(m);
    let near = line[0];
    for (const l of line) if (p.distanceToSquared(l.centre) < p.distanceToSquared(near.centre)) near = l;
    return { centre: near.centre, off: Math.abs(p.sub(near.centre).dot(near.axis)) };
  };
  const onBar = (c, m) => whole || beside(c, m).off < 10, opening = whole ? [] : openingOf(space, only, line);
  /** Try every way of holding the bar at one place along it. */
  const tryAt = async ({ centre, axis, s }) => {
    await rest();
    const [u0, v0] = across(axis), gap = whole ? null : gapBeside(space, only, centre, axis)?.w ?? null;
    for (let i = 0; i < ROUND; i++) {
      const a = (i * 2 * Math.PI) / ROUND, back = u0.clone().multiplyScalar(Math.cos(a)).addScaledVector(v0, Math.sin(a)), out = reach(centre, back), thickness = out + reach(centre, back.clone().negate());
      if (thickness > most * 2 || thickness < 5) continue;          // too thick to get a hand round, or too thin to close on
      for (const way of [1, -1]) {
        const thumb = axis.clone().multiplyScalar(way);
        if (thumb.z < (whole ? 0.1 : UP)) continue;
        const fingers = back.clone().cross(thumb).multiplyScalar(hand.thumbSide);
        for (const k of [-20, -6, 6]) {
          const origin = centre.clone().addScaledVector(back, out + R).addScaledVector(fingers, -k * hand.scale);
          const m = placed(hand, thumb, fingers, back, origin);
          // Settle the palm onto the surface.
          for (let j = 0; j < 2; j++) {
            hand.knuckleSpots ??= rodSpots(hand.palm, [0.6, 1]);
            const sink = sinks(space, m, hand.knuckleSpots.at, hand.knuckleSpots.radius);
            m.setPosition(origin.addScaledVector(back, THREE.MathUtils.clamp(sink, -12, 12)));
          }
          if (!palmFits(space, hand, m)) continue;
          const need = (f) => Math.min(110, deg((hand.at(hand.chains[f][3]).distanceTo(hand.at(hand.chains[f][0])) * 0.5) / (out + 8)));
          const closed = FINGERS.map((f) => { const w = wrap(space, m, hand.table[f], beside, back, fingers); return w && { ...w, fits: w.round >= need(f) && w.touches && onBar(w.c, m) && (!gap || goesThrough(opening, w.c, m)) }; });
          const n = closed.filter((c) => c?.fits).length;
          if (closed.some((c) => !c) || n < (gap ? 1 : 2)) continue;      // a finger with nowhere to go means the hand can't be there
          // Fingers go through a handle, with the palm outside it.
          const through = !gap || back.dot(gap) < -0.35;
          found.push({ kind: 'wrap', whole, gap, opening, s, m, closed, beside, back, fingers, line, need, centre, thickness,
            score: 10 * n - (through ? 0 : 35) + ease(fingers, person, centre) + 6 * thumb.z - (back.z < -0.5 ? 8 : 0) - Math.abs(s - here) * 0.08 + (closed[0]?.fits ? 1 : 0) });
        }
      }
    }
  };
  // Go along it in big steps, then look closer around the best places.
  const near = line.filter((l) => Math.abs(l.s - here) <= 36), big = near.filter((l) => Math.round(l.s) % 6 === 0);
  for (const l of big) await tryAt(l);
  const good = [...new Set(found.sort((a, b) => b.score - a.score).map((g) => g.s))].slice(0, 3);
  for (const l of near) if (!big.includes(l) && good.some((s) => Math.abs(s - l.s) < 4)) await tryAt(l);
  return found;
}

// ---------- pinching ----------

/** Ways to hold thumb and first finger this far apart, tip to tip, from close in to reaching over. Worked out once for each hand. */
function pinches(hand, width) {
  if (!hand.pinchTable) {
    hand.pinchTable = new Map();
    for (const i of hand.table.index) for (const t of hand.table.thumb) {
      const a = V(...i.at.slice(-3)), b = V(...t.at.slice(-3)), gap = a.distanceTo(b) - i.radius.at(-1) - t.radius.at(-1), slot = `${Math.round(gap / 4)} ${Math.round((a.z + b.z) / 24)}`;
      if (gap < -1 || i.a < 10 || i.b < 8) continue;
      const pad = V(...i.at.slice(-6, -3)).sub(a).normalize(), facing = a.clone().sub(b).normalize();
      const strain = Math.abs(i.a - 45) / 30 + Math.abs(i.b - 45) / 30 + Math.abs(t.a - 55) / 30 + 3 * Math.abs(pad.dot(facing));   // pads should meet, not fingertips end on
      if (strain < (hand.pinchTable.get(slot)?.strain ?? Infinity)) hand.pinchTable.set(slot, { i, t, a, b, strain, gap });
    }
  }
  return [...hand.pinchTable].filter(([k]) => k.startsWith(`${Math.round(Math.max(width, 0) / 4)} `)).map(([, p]) => p).sort((a, b) => a.strain - b.strain).slice(0, 5);
}

function pinch(space, hand, centre, normal, width, person) {
  const found = [];
  for (const p of pinches(hand, width)) found.push(...pinchLike(space, hand, p, centre, normal, width, person));
  return found;
}

function pinchLike(space, hand, p, centre, normal, width, person) {
  const found = [];
  const e1 = p.a.clone().sub(p.b).normalize(), e2 = V(0, 1, 0).addScaledVector(e1, -e1.y).normalize(), from = new THREE.Matrix4().makeBasis(e1, e2, e1.clone().cross(e2)).transpose(), middle = p.a.clone().add(p.b).multiplyScalar(0.5);
  const [u, v] = across(normal);
  for (const way of [1, -1]) for (let i = 0; i < ROUND; i++) {
    const a = (i * 2 * Math.PI) / ROUND, E1 = normal.clone().multiplyScalar(way), E2 = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a));
    const turn = new THREE.Matrix4().makeBasis(E1, E2, E1.clone().cross(E2)).multiply(from);
    if (V(hand.thumbSide, 0, 0).transformDirection(turn).z < UP) continue;
    for (const back of [0, 5, 9]) {
      const m = turn.clone().setPosition(centre.clone().sub(middle.clone().applyMatrix4(turn)).addScaledVector(E2, -back));
      if (sinks(space, m, p.i.at, p.i.radius, 2) > 2 || sinks(space, m, p.t.at.slice(3), p.t.radius.slice(1), 2) > 2 || !palmFits(space, hand, m)) continue;
      const fingers = V(0, 1, 0).transformDirection(m), closed = [{ c: p.i, fits: true }];
      for (const f of FINGERS.slice(1)) {
        let pick = null;
        for (const c of hand.table[f]) {
          const off = Math.abs(c.a - p.i.a) + Math.abs(c.b - p.i.b);
          if (off > 60 || (pick && off * 0.08 >= pick.cost) || sinks(space, m, c.at, c.radius, SOFT) > SOFT) continue;
          const q = V(...c.at.slice(-3)).applyMatrix4(m), gap = space.distance(q.x, q.y, q.z) - c.radius.at(-1), cost = off * 0.08 + Math.min(Math.max(gap, 0), 12);
          if (!pick || cost < pick.cost) pick = { c, cost, fits: gap < 2.5 && q.sub(centre).dot(E1) > 0 };
        }
        closed.push(pick);
      }
      if (closed.some((c) => !c)) continue;
      found.push({ kind: 'pinch', m, closed, thumb: { c: p.t, touches: true }, centre, thickness: width, score: 9 + 2 * closed.filter((c) => c.fits).length - p.strain - back * 0.2 + ease(fingers, person, centre) - (fingers.z > 0.3 ? 4 : 0) });
    }
  }
  return found;
}

// ---------- the whole thing ----------

/**
 * Find the best way for this hand to take hold near a clicked point.
 * hit: { point, normal } on the surface; held: ids of the parts that move together; person: where the viewer is.
 * It takes up to half a second, so rest() is called now and then to let the page draw.
 * Returns the grip, or { problem } in plain words.
 */
export async function planGrip({ space, hand, hit, held, person, rest = async () => {} }) {
  const only = (p) => held.has(p.id), into = hit.normal.clone().negate(), from = hit.point.clone().addScaledVector(into, 0.05), most = 104 * hand.scale;
  const through = space.crossings(from, into, only).filter((d) => d < 160), first = through[0] ?? Infinity, last = through[2] ?? first;      // a hollow thing is a wall, a space and another wall
  const found = [];
  if (first >= 5 && first <= most) found.push(...await wraps(space, hand, only, false, hit.point.clone().addScaledVector(into, first / 2), person, rest));
  // Clicking a handle means the handle, so only try the whole thing if that doesn't work.
  if (!found.some((g) => g.score > 15) && last > first + 5 && last <= most * 1.05) found.push(...await wraps(space, hand, only, true, hit.point.clone().addScaledVector(into, last / 2), person, rest));
  if (!found.some((g) => g.score > 25)) {
    // Fingertips can also take hold a little way from the click.
    const beside = V(0, 0, 1).cross(hit.normal);
    if (beside.lengthSq() < 0.1) beside.set(1, 0, 0);
    beside.normalize();
    for (const [dz, dx] of [[0, 0], [12, 0], [24, 0], [-12, 0], [0, 20], [0, -20], [12, 32], [12, -32]]) {
      const near = hit.point.clone().addScaledVector(beside, dx).add(V(0, 0, dz)), off = dz || dx ? space.crossings(near.clone().addScaledVector(hit.normal, 6), into, only) : [6, ...through.map((d) => d + 6)];
      if (!off.length || off[0] > 12) continue;
      const start = near.addScaledVector(into, off[0] - 6), thicks = new Set([off[1] - off[0], (off[3] ?? off[1]) - off[0]]);
      for (const thick of thicks) if (thick <= 78 * hand.scale) found.push(...pinch(space, hand, start.clone().addScaledVector(into, thick / 2), hit.normal, thick, person).map((g) => ({ ...g, score: g.score - (Math.abs(dz) + Math.abs(dx)) * 0.1 })));
      await rest();
      if (found.length) break;
    }
  }
  // The thumb needs somewhere to go too, and nothing wide stays put without it. A closer look can also rule out a finger, so settle several and keep the best.
  let best = null, looks = 0;
  const seen = new Map();
  for (const g of found.sort((a, b) => b.score - a.score).slice(0, 200)) {
    if ((best && g.score + 4 <= best.score) || looks > 15) break;
    const place = g.s ?? 0, times = seen.get(place) ?? 0;
    if (times > 1) continue;           // enough from this spot, so try further along
    g.thumb ??= closeThumb(space, hand, g.m, hand.table.thumb, g.closed.map((c) => c.c));
    if (!g.thumb || (g.thickness > 45 && !g.thumb.touches)) continue;
    seen.set(place, times + 1);
    looks++;
    const grip = finish(space, hand, g, only), count = (l) => l.filter((f) => f.fits).length, score = g.score + (g.thumb.touches ? 4 : 0) - (g.kind === 'wrap' ? 10 * (count(g.closed) - count(grip.fingers)) : 0);
    if (!best || score > best.score) best = { grip, score };
    await rest();
  }
  if (!best) return { problem: last > 78 * hand.scale ? 'That\'s too wide for one hand here. Click a narrower spot, or an edge.' : 'A hand can\'t get round that spot. Try clicking nearer an edge, or a clearer side.' };
  return best.grip;
}

/** Settle the fingers exactly, and say how well each one fits. */
function finish(space, hand, g, only) {
  const { m } = g, angles = {}, fingers = [];
  const spots = FINGERS.map((f, n) => {
    let w = g.closed[n];
    if (g.kind === 'wrap') {
      const better = wrap(space, m, finer(hand, f, w.c, 6), g.beside, g.back, g.fingers);
      if (better && !(g.gap && w.fits && !goesThrough(g.opening, better.c, m))) w = { ...better, fits: w.fits };
    }
    const { c } = w;
    angles[f] = [c.a, c.b];
    const out = { finger: f, fits: w.fits };
    if (g.gap) {
      Object.assign(out, roomFor(space, hand, g, f, c, only));
      if (!w.fits && !goesThrough(g.opening, c, m)) out.outside = true;
    }
    if (out.room !== undefined && out.room < 0) out.fits = false;
    fingers.push(out);
    return c;
  });
  const thumb = (g.kind === 'wrap' && closeThumb(space, hand, m, finer(hand, 'thumb', g.thumb.c, 8), spots)) || g.thumb;
  angles.thumb = [thumb.c.a, thumb.c.b];
  const low = Math.min(...hand.rods(angles).flatMap((r) => [r.from, r.to].map((p) => p.clone().applyMatrix4(m).z - r.radius)));
  // For a handle: how much of its length fingers can use, and how much four of them take up side by side.
  const row = (list) => list.reduce((n, f) => n + hand.knuckle[f.finger], 0), length = g.gap ? { has: usable(space, g.opening, g.s, hand.knuckle.middle, V(1, 0, 0).transformDirection(m)), needs: row(fingers) } : null;
  // Each can pass on its own and still be one too many, as they only squash a little.
  for (let fit; length && (fit = fingers.filter((f) => f.fits)).length > 1 && row(fit) - 2 * fit.length > length.has;) Object.assign(fit.at(-1), { fits: false, crowded: true });
  const rooms = fingers.filter((f) => f.fits && f.room !== undefined).map((f) => f.room);
  return { kind: g.kind, matrix: m, angles, fingers, thumb: thumb.touches, centre: g.centre, thickness: g.thickness, room: rooms.length ? Math.min(...rooms) : null, table: low, length };
}

/** The space behind a bar for one finger: how wide the gap is, and what would be left with the finger in it. */
function roomFor(space, hand, g, f, c, only) {
  const { centre: middle, off } = g.beside(c, g.m), needs = hand.knuckle[f];
  if (off >= 10) return { past: true };       // this finger is beyond the end of the bar
  let gap = 0;
  for (const lean of [-0.5, 0, 0.5]) {
    const w = g.gap.clone().addScaledVector(g.fingers, lean * 0.6).normalize(), own = space.crossings(middle, w, only)[0] ?? 0;
    const next = space.crossings(middle.clone().addScaledVector(w, own + 0.2), w)[0] ?? Infinity;
    gap = Math.max(gap, next);
  }
  return { gap: Number.isFinite(gap) ? gap : null, needs, room: Number.isFinite(gap) ? gap - needs : undefined };
}
