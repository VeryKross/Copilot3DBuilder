// Tries a design in people's hands and says what came of it. The Grip panel, the user's notes and Copilot's own tests all use this, so they agree.
import * as THREE from 'three';
import { Space, planGrip } from './grip.js';
import { FINGERS, SIZES } from './hand.js';

const NEAR = 25;      // mm from a part that still counts as pointing at it
const REST = 3;       // mm between things that still counts as one standing on the other
const whole = (v) => Math.round(v), list = (words) => new Intl.ListFormat('en').format(words);
const a = (word) => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`, capital = (text) => text.replace(/^./, (c) => c.toUpperCase());

/** Why a finger doesn't fit. */
export const why = (f) => (f.outside ? 'outside the handle' : f.crowded ? 'squeezed out by the others' : f.past ? 'beyond the end' : f.gap ? `needs ${whole(f.needs)} mm, has ${whole(f.gap)}` : 'can\'t close around it');

/** A grip as plain facts, in mm. */
export function report(grip, { side, size }) {
  const out = { hand: `${size} ${side}`, size, side };
  if (grip.problem) return { ...out, problem: grip.problem };
  if (grip.kind === 'pinch') return { ...out, holds: 'fingertips', thickness: whole(grip.thickness) };
  return {
    ...out, holds: grip.length ? 'handle' : 'around it', fingersThatFit: grip.fingers.filter((f) => f.fits).length,
    ...(grip.fingers.some((f) => !f.fits) && { dontFit: Object.fromEntries(grip.fingers.filter((f) => !f.fits).map((f) => [f.finger, why(f)])) }),
    ...(grip.length && { usableLength: whole(grip.length.has), neededLength: whole(grip.length.needs) }),
    ...(grip.room !== null && { roomBehindFingers: whole(grip.room) }), thickness: whole(grip.thickness),
  };
}

/** The same in a sentence or two, for a note or a check. */
export function sentence(r) {
  const who = capital(a(`${r.size} ${r.side} hand`));
  if (r.problem) return `${who} can't take hold there. ${r.problem}`;
  if (r.holds === 'fingertips') return `${who} can only hold it with fingertips.`;
  const n = r.fingersThatFit, short = r.usableLength < r.neededLength - 4 && n < 4;
  return [`${who} gets ${n === 4 ? 'all 4 fingers' : `${n} of 4 fingers`} around it.`,
    short && `The handle has ${r.usableLength} mm of usable length, and four fingers need ${r.neededLength}.`,
    r.roomBehindFingers < 5 && `There's only ${Math.max(r.roomBehindFingers, 0)} mm behind the fingers, so knuckles will rub.`].filter(Boolean).join(' ');
}

/** Ids of the parts a part is joined to, itself included. kinds: which joints count. */
export function joined(model, id, kinds = ['fixed']) {
  const all = new Set([id]);
  for (let n = 0; n !== all.size;) { n = all.size; for (const j of model.joints) if (kinds.includes(j.kind) && (all.has(j.a) || all.has(j.b))) all.add(j.a).add(j.b); }
  return all;
}

/** Does a loose part stand on any of these? It has to be held up on both sides of its middle, or it would fall. */
function standsOn(part, com, held) {
  const { boundsTree: tree, boundingBox: box } = part.geometry, up = [], N = 9;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const from = new THREE.Vector3(box.min.x + ((box.max.x - box.min.x) * (i + 0.5)) / N, box.min.y + ((box.max.y - box.min.y) * (j + 0.5)) / N, box.max.z + 1), ray = new THREE.Ray(from, new THREE.Vector3(0, 0, -1));
    const under = Math.max(...tree.raycast(ray, THREE.DoubleSide).map((h) => h.distance));
    if (!Number.isFinite(under)) continue;
    ray.origin.z -= under - 0.5;       // small overlaps are fine
    if (held.some((h) => h.geometry.boundsTree.raycastFirst(ray, THREE.DoubleSide)?.distance < REST + 0.5)) up.push(from);
  }
  return ['x', 'y'].every((k) => up.some((p) => p[k] <= com[k]) && up.some((p) => p[k] >= com[k]));
}

/**
 * What happens when a part is picked up at a spot: the weight in grams, how far to the side it hangs in mm, and what's left on the table.
 * parts: [{ id, geometry }], in the design's frame. Something loose comes along if it's standing on what's held, as a can does in a cup.
 */
export function lifted(model, parts, id, at) {
  const along = joined(model, id, ['fixed', 'revolute', 'slider']);
  for (const p of parts) p.geometry.computeBoundingBox();
  for (let n = 0; n !== along.size;) {
    n = along.size;
    for (const p of parts) if (!along.has(p.id) && standsOn(p, new THREE.Vector3(...model.parts.find((m) => m.id === p.id).physics.com), parts.filter((o) => along.has(o.id)))) for (const other of joined(model, p.id, ['fixed', 'revolute', 'slider'])) along.add(other);
  }
  const middle = new THREE.Vector3();
  let weight = 0;
  for (const { id: one, physics } of model.parts) if (along.has(one)) { weight += physics.mass; middle.addScaledVector(new THREE.Vector3(...physics.com), physics.mass); }
  middle.divideScalar(weight);
  const left = model.parts.filter((p) => !along.has(p.id)).map((p) => p.name);
  return { weight: whole(weight), hangsToSide: whole(Math.hypot(middle.x - at.x, middle.y - at.y)), ...(left.length && { leftBehind: left }) };
}

/** Where a finger would first touch a part, reaching for a point on or inside it. */
function touch(part, at) {
  const { geometry: g } = part, hit = g.boundsTree.closestPointToPoint(at), corner = (k) => new THREE.Vector3().fromBufferAttribute(g.getAttribute('position'), g.index.getX(hit.faceIndex * 3 + k));
  const [p, q, r] = [0, 1, 2].map(corner), normal = q.sub(p).cross(r.sub(p)).normalize();
  // A step outwards has to end up outside, whichever way round the triangle was drawn.
  const inside = (n) => g.boundsTree.raycast(new THREE.Ray(hit.point.clone().addScaledVector(n, 0.05), new THREE.Vector3(0.3713, 0.5571, 0.7429).normalize()), THREE.DoubleSide).length % 2 === 1;
  if (inside(normal)) normal.negate();
  return { point: hit.point.clone(), normal, away: hit.distance };
}

/**
 * Try each spot with each hand. grips: [{ name, part, at, fingers, sizes }]. parts: [{ id, name, geometry }]. handOf(side, size) gives a hand.
 * Returns [{ ...grip, fits, summary, hands, weight, hangsToSide, leftBehind, plans }]. plans are for drawing.
 */
export async function tryGrips({ model, parts, handOf, grips, sizes, sides = ['right'], rest }) {
  const floor = Math.min(...model.parts.map((p) => p.bbox[0][2])), onTable = new THREE.Matrix4().makeTranslation(0, 0, -floor), stood = parts.map((p) => ({ ...p, matrix: onTable })), out = [];
  for (const grip of grips) {
    const { part: id, at, fingers = 4 } = grip, part = parts.find((p) => p.id === id), data = model.parts.find((p) => p.id === id);
    if (!part) throw new Error(`There's no part called "${id}". The parts are ${list(model.parts.map((p) => p.id))}.`);
    const spot = touch(part, new THREE.Vector3(...at));
    if (spot.away > NEAR) throw new Error(`There's nothing to hold at ${at.join(', ')}: ${data.name} is ${whole(spot.away)} mm away. Give a point on or inside the part that's gripped.`);
    const held = joined(model, id), point = spot.point.applyMatrix4(onTable), hands = [], plans = [];
    // The person is on the side it sticks out to, or in front if it doesn't.
    const out2 = new THREE.Vector3(at[0] - data.physics.com[0], at[1] - data.physics.com[1], 0), person = point.clone().add((out2.length() > 15 ? out2.normalize() : new THREE.Vector3(0, -1, 0)).multiplyScalar(400)).add(new THREE.Vector3(0, 0, 250));
    for (const side of sides) for (const size of sizes ?? grip.sizes ?? Object.keys(SIZES)) {
      const hand = await handOf(side, size), plan = await planGrip({ space: new Space(stood, point), hand, hit: { point, normal: spot.normal }, held, person, rest });
      hands.push(report(plan, hand));
      plans.push({ hand, plan });
    }
    const enough = (r) => !r.problem && (!fingers || r.fingersThatFit >= fingers), centre = (plans.find((p) => !p.plan.problem)?.plan.centre ?? point), all = lifted(model, parts, id, centre);
    out.push({ name: grip.name, part: id, at, fingersWanted: fingers, fits: hands.every(enough), summary: summary(hands, fingers, enough), hands, ...all, plans });
  }
  return out;
}

/** All the hands in a few words: who it suits, and what's in the way for the others. */
function summary(hands, wanted, enough) {
  const both = new Set(hands.map((r) => r.side)).size > 1, name = (r) => (both ? r.hand : r.size), those = (l) => (l.length === 1 ? a(`${name(l[0])} hand`) : `${list(l.map(name))} hands`);
  const stuck = hands.filter((r) => r.problem), tips = hands.filter((r) => r.holds === 'fingertips'), round = hands.filter((r) => r.fingersThatFit !== undefined);
  if (!wanted) return [stuck.length < hands.length && `It can be held by ${those(hands.filter(enough))}.`, stuck.length && `It can't be held by ${those(stuck)}. ${stuck[0].problem}`].filter(Boolean).join(' ');
  const worst = round.filter((r) => !enough(r) && r.neededLength - r.usableLength > 4).sort((p, q) => q.neededLength - q.usableLength - p.neededLength + p.usableLength)[0], tight = round.filter((r) => r.roomBehindFingers < 5);
  return [round.length && (round.every((r) => r.fingersThatFit === 4) ? `All 4 fingers fit for ${those(round)}.` : `Fingers that fit, out of 4: ${list(round.map((r) => `${r.fingersThatFit} on ${a(`${name(r)} hand`)}`))}.`),
    worst && `${worst === round.at(0) && round.length === 1 ? 'It' : `${capital(a(`${name(worst)} hand`))}`} needs ${worst.neededLength} mm of usable length for all four, and there's ${worst.usableLength}.`,
    tight.length && `Behind the fingers there's only ${Math.max(Math.min(...tight.map((r) => r.roomBehindFingers)), 0)} mm for ${those(tight)}, so knuckles will rub.`,
    tips.length && `With ${those(tips)}, only fingertips can hold it.`, stuck.length && `It can't be held by ${those(stuck)}. ${stuck[0].problem}`].filter(Boolean).join(' ');
}
