// A human hand: its size, how its fingers bend, and how thick they are. In mm.
import * as THREE from 'three';

/**
 * From a small woman's hand (5th percentile) to a large man's (95th). length is wrist to fingertip. The rest is the distance round each
 * finger at its middle and end knuckles (for the thumb, its one knuckle), from Greiner, "Hand Anthropometry of U.S. Army Personnel", 1991.
 * That survey has no end knuckle for the ring and little fingers, so those follow the other two.
 */
export const SIZES = {
  small: { label: 'Small', length: 165, round: { index: [57.9, 47.7], middle: [58.2, 48.1], ring: [54.3, 45], little: [47.8, 39.6], thumb: [58.9] } },
  average: { label: 'Average', length: 187, round: { index: [64.8, 54.1], middle: [65.5, 54.4], ring: [61.2, 50.9], little: [54.2, 45.1], thumb: [67.7] } },
  large: { label: 'Large', length: 210, round: { index: [71.4, 60], middle: [72.9, 60.4], ring: [68, 56.5], little: [60.8, 50.5], thumb: [77.1] } },
};
export const FINGERS = ['index', 'middle', 'ring', 'little'];
const BONES = { index: 'index-finger', middle: 'middle-finger', ring: 'ring-finger', little: 'pinky-finger' };
const ALONG = [0.5, 1];          // where on each bone its thickness is checked, from knuckle to next knuckle. The last goes to the fingertip
export const BEND = { first: [-10, 90], second: [0, 105], swing: [-12, 72], thumb: [-10, 70] };   // degrees each joint can bend

/** Read the skin and bones from a .glb file. */
export function readHand(file) {
  const view = new DataView(file), size = view.getUint32(12, true), json = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 20, size)));
  const start = 28 + size, kinds = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }, wide = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
  const read = (i) => {
    const a = json.accessors[i], b = json.bufferViews[a.bufferView], Kind = kinds[a.componentType], n = wide[a.type], step = b.byteStride || n * Kind.BYTES_PER_ELEMENT;
    const out = new Kind(a.count * n);
    for (let k = 0; k < a.count; k++) out.set(new Kind(file.slice(start + (b.byteOffset || 0) + (a.byteOffset || 0) + k * step, start + (b.byteOffset || 0) + (a.byteOffset || 0) + k * step + n * Kind.BYTES_PER_ELEMENT)), k * n);
    return out;
  };
  const { attributes: at, indices } = json.meshes[0].primitives[0], skin = json.skins[0], inverse = read(skin.inverseBindMatrices);
  return {
    position: read(at.POSITION), normal: read(at.NORMAL), skinIndex: read(at.JOINTS_0), skinWeight: read(at.WEIGHTS_0), index: read(indices),
    bones: skin.joints.map((j, i) => ({ name: json.nodes[j].name, bind: new THREE.Matrix4().fromArray(inverse, i * 16).invert() })),
  };
}

/**
 * One hand of one size. Its own frame has the middle knuckle at the origin, y along the fingers, z out of the back of the hand,
 * and x across it: a right hand's thumb is on the -x side, a left hand's on +x.
 */
export class Hand {
  constructor(data, side, size) {
    this.side = side;
    this.size = size;
    this.thumbSide = side === 'right' ? -1 : 1;
    const bone = new Map(data.bones.map((b, i) => [b.name, i])), spot = (name) => new THREE.Vector3().setFromMatrixPosition(data.bones[bone.get(name)].bind);
    const knuckle = spot('middle-finger-phalanx-proximal'), wrist = spot('wrist');
    const y = knuckle.clone().sub(wrist).normalize();
    const across = spot('index-finger-phalanx-proximal').sub(spot('pinky-finger-phalanx-proximal')).multiplyScalar(this.thumbSide);
    const z = across.cross(y).normalize(), x = y.clone().cross(z);
    let reach = 0;
    const p = new THREE.Vector3();
    for (let i = 0; i < data.position.length; i += 3) reach = Math.max(reach, p.fromArray(data.position, i).sub(wrist).dot(y));
    this.scale = SIZES[size].length / SIZES.average.length;
    const mm = SIZES[size].length / reach, own = new THREE.Matrix4().makeBasis(x, y, z).setPosition(knuckle).invert().premultiply(new THREE.Matrix4().makeScale(mm, mm, mm));

    // Bones as rigid placements in the hand's frame. The skin is scaled once, up front.
    this.rest = data.bones.map((b) => {
      const at = new THREE.Vector3(), turn = new THREE.Quaternion();
      own.clone().multiply(b.bind).decompose(at, turn, new THREE.Vector3());
      return new THREE.Matrix4().compose(at, turn, new THREE.Vector3(1, 1, 1));
    });
    this.names = data.bones.map((b) => b.name);
    const position = new THREE.BufferAttribute(data.position.slice(), 3).applyMatrix4(own), normal = new THREE.BufferAttribute(data.normal.slice(), 3).transformDirection(own);
    this.skin = { position, normal, skinIndex: new THREE.BufferAttribute(data.skinIndex, 4), skinWeight: new THREE.BufferAttribute(data.skinWeight, 4), index: new THREE.BufferAttribute(data.index, 1) };

    const chain = (...names) => names.map((n) => bone.get(n));
    this.chains = Object.fromEntries(FINGERS.map((f) => [f, chain(...['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'].map((n) => `${BONES[f]}-${n}`))]));
    this.chains.thumb = chain('thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip');
    this.palmBones = FINGERS.map((f) => bone.get(`${BONES[f]}-metacarpal`));
    this.wrist = bone.get('wrist');
    this.owner = this.owners();
    this.fill();
    this.measure();
    this.reach = Math.sqrt(Array.from({ length: position.count }, (_, i) => position.getX(i) ** 2 + position.getY(i) ** 2 + position.getZ(i) ** 2).reduce((far, d) => Math.max(far, d), 0));     // from the middle knuckle, in mm
    this.table = Object.fromEntries(FINGERS.map((f) => [f, this.poses(f)]));
    this.table.thumb = this.poses('thumb');
  }

  /** Which finger each point of the skin mostly belongs to: 0 to 3, 4 for the thumb, or -1 for the palm. */
  owners() {
    const of = new Map([...FINGERS, 'thumb'].flatMap((f, n) => this.chains[f].map((b) => [b, n]))), { skinIndex, skinWeight } = this.skin;
    return Int8Array.from({ length: skinIndex.count }, (_, i) => {
      const k = [0, 1, 2, 3].sort((a, b) => skinWeight.getComponent(i, b) - skinWeight.getComponent(i, a))[0];
      return of.get(skinIndex.getComponent(i, k)) ?? -1;
    });
  }

  at(i, matrices = this.rest) { return new THREE.Vector3().setFromMatrixPosition(matrices[i]); }

  /** The model's fingers are thinner than real ones, so swell the skin around each to its measured size. */
  fill() {
    const { position } = this.skin, p = new THREE.Vector3(), q = new THREE.Vector3(), { round } = SIZES[this.size];
    for (const [n, f] of [...FINGERS, 'thumb'].entries()) {
      const joints = this.chains[f].map((b) => this.at(b)), mine = [];
      for (let i = 0; i < position.count; i++) if (this.owner[i] === n) mine.push(i);
      /** Distance along the finger, counted in bones, and the nearest spot on its middle line. */
      const along = (v) => {
        let best = { d: Infinity };
        for (let k = 0; k < 3; k++) {
          const line = new THREE.Line3(joints[k], joints[k + 1]), t = Math.max(k ? 0 : -1, Math.min(k < 2 ? 1 : 3, line.closestPointToPointParameter(v, false))), at = line.at(t, new THREE.Vector3()), d = at.distanceTo(v);
          if (d < best.d) best = { d, at, s: k + t };
        }
        return best;
      };
      const about = (s) => { const r = mine.map((i) => along(p.fromBufferAttribute(position, i))).filter((a) => Math.abs(a.s - s) < 0.22).map((a) => a.d); return r.reduce((a, b) => a + b, 0) / r.length; };
      const want = round[f].map((mm) => mm / (2 * Math.PI)), knots = f === 'thumb' ? [[0.6, 1], [1.4, want[0] / about(2)], [2, want[0] / about(2)], [3.5, want[0] / about(2)]] : [[0.15, 1], [0.6, want[0] / about(1)], [1, want[0] / about(1)], [2, want[1] / about(2)], [3.5, want[1] / about(2)]];
      const grow = (s) => { const k = knots.findIndex(([at]) => s < at); if (k <= 0) return k ? knots.at(-1)[1] : 1; const [[a, u], [b, v]] = [knots[k - 1], knots[k]]; return u + ((v - u) * (s - a)) / (b - a); };
      const moved = mine.map((i) => { const a = along(p.fromBufferAttribute(position, i)); return [i, q.copy(p).sub(a.at).multiplyScalar(grow(a.s)).add(a.at).toArray()]; });
      for (const [i, at] of moved) position.setXYZ(i, ...at);
    }
  }

  /** Thickness of each bone's flesh, taken from the skin around it. */
  measure() {
    const { position } = this.skin, p = new THREE.Vector3(), line = new THREE.Line3(), q = new THREE.Vector3();
    const around = (from, to, only) => {
      line.set(from, to);
      const found = [];
      for (let i = 0; i < position.count; i++) {
        if (!only(this.owner[i])) continue;
        p.fromBufferAttribute(position, i);
        const t = line.closestPointToPointParameter(p, false);
        if (t > 0.2 && t < 0.8) found.push(line.at(t, q).distanceTo(p));
      }
      return found.sort((a, b) => a - b)[Math.floor(found.length / 2)];
    };
    this.radius = {};
    for (const [n, f] of [...FINGERS, 'thumb'].entries()) this.radius[f] = [0, 1, 2].map((k) => around(this.at(this.chains[f][k]), this.at(this.chains[f][k + 1]), (o) => o === n));
    this.radius.thumb[0] *= 0.65;   // most of its first bone is buried in the palm
    this.knuckle = Object.fromEntries([...FINGERS, 'thumb'].map((f) => [f, SIZES[this.size].round[f][0] / Math.PI]));   // thickness at the middle knuckle, the widest part that has to pass
    // How far the round end of each finger is past its last joint.
    this.end = Object.fromEntries([...FINGERS, 'thumb'].map((f, n) => {
      const [, , from, to] = this.chains[f].map((b) => this.at(b)), way = to.clone().sub(from).normalize();
      let far = 0;
      for (let i = 0; i < position.count; i++) if (this.owner[i] === n) far = Math.max(far, p.fromBufferAttribute(position, i).sub(from).dot(way));
      return [f, (far - this.radius[f][2]) / to.distanceTo(from)];
    }));
    this.palm = FINGERS.map((f, n) => {
      const from = this.at(this.palmBones[n]), to = this.at(this.chains[f][0]);
      return { from: from.lerp(to, 0.15), to, radius: this.radius[f][0] * 1.2 };
    });
    // A forearm is wider than it is thick, so it's two rods side by side. In a grip the wrist bends back.
    const wrist = this.at(this.wrist), arm = 18 * this.scale, back = (25 * Math.PI) / 180;
    this.arm = [-1, 1].map((s) => {
      const from = wrist.clone().add(new THREE.Vector3(s * 9 * this.scale, -4 * this.scale, 2 * this.scale));
      return { from, to: from.clone().add(new THREE.Vector3(0, -Math.cos(back), Math.sin(back)).multiplyScalar(110 * this.scale)), radius: arm };
    });
  }

  /** Where a finger's bones go when its joints bend by these angles, in degrees. The last joint follows the middle one, as in a real finger. */
  bend(finger, a, b) {
    const chain = this.chains[finger], out = [], turn = new THREE.Matrix4(), rad = Math.PI / 180;
    const angles = finger === 'thumb' ? [0, b * 0.8, b, 0] : [a, b, b * 0.65, 0];
    chain.forEach((bone, k) => {
      const m = this.rest[bone].clone();
      if (k) m.premultiply(this.rest[chain[k - 1]].clone().invert()).premultiply(out[k - 1]);
      else if (finger === 'thumb') {   // the whole thumb swings from beside the palm to in front of it
        const root = this.at(bone), axis = new THREE.Vector3(0, 1, 0);
        m.premultiply(new THREE.Matrix4().makeTranslation(root.clone().negate())).premultiply(turn.makeRotationAxis(axis, -this.thumbSide * -a * rad)).premultiply(new THREE.Matrix4().makeTranslation(root));
      }
      out.push(m.multiply(new THREE.Matrix4().makeRotationX(-angles[k] * rad)));
    });
    return out;
  }

  /** Every way a finger can bend, in steps, as the spots where its thickness is checked. */
  poses(finger, step = 7) {
    const thumb = finger === 'thumb', [a0, a1] = thumb ? BEND.swing : BEND.first, [b0, b1] = thumb ? BEND.thumb : BEND.second, out = [];
    for (let a = a0; a <= a1; a += thumb ? 12 : step) for (let b = b0; b <= b1; b += thumb ? 10 : step) out.push(this.spots(finger, a, b));
    return out;
  }

  /** One way of bending a finger: { a, b, at: [x, y, z, ...], radius: [...] }, from the knuckle out to the tip. */
  spots(finger, a, b) {
    const bones = this.bend(finger, a, b).map((m) => new THREE.Vector3().setFromMatrixPosition(m)), at = [], radius = [];
    for (let k = 0; k < 3; k++) for (const t of ALONG) {
      const p = bones[k].clone().lerp(bones[k + 1], k < 2 ? t : t * this.end[finger]), r = this.radius[finger];
      at.push(p.x, p.y, p.z);
      radius.push(t < 1 || k === 2 ? r[k] : (r[k] + r[k + 1]) / 2);
    }
    return { a, b, at, radius };
  }

  /** Placement of every bone for a whole hand: { index: [a, b], ..., thumb: [a, b] }. */
  pose(angles) {
    const out = this.rest.map((m) => m.clone());
    for (const f of [...FINGERS, 'thumb']) this.bend(f, ...angles[f]).forEach((m, k) => out[this.chains[f][k]].copy(m));
    return out;
  }

  /** The hand as rods, for physics: [{ from, to, radius }]. */
  rods(angles) {
    const bones = this.pose(angles), out = this.palm.map((r) => ({ ...r }));
    for (const f of [...FINGERS, 'thumb']) for (let k = 0; k < 3; k++) {
      const from = this.at(this.chains[f][k], bones), to = this.at(this.chains[f][k + 1], bones);
      out.push({ from, to: k < 2 ? to : from.clone().lerp(to, this.end[f]), radius: this.radius[f][k] });
    }
    return [...out, ...this.arm.map((r) => ({ ...r }))];
  }
}

export const OPEN = { index: [8, 14], middle: [6, 14], ring: [8, 16], little: [12, 18], thumb: [24, 8] };
/** Part-way from one set of joint angles to another. */
export const blend = (from, to, t) => Object.fromEntries(Object.keys(from).map((f) => [f, from[f].map((v, i) => v + (to[f][i] - v) * t)]));
