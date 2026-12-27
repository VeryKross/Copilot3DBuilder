// The hand you see: skin stretched over the bones in hand.js, tinted where a finger is short of room.
import { Hand, OPEN, blend, readHand } from './hand.js';
import { THREE } from './stage.js';

const SKIN = '#d3ad92', TIGHT = '#e3a13a', BLOCKED = '#d8513f';
const files = new Map(), made = new Map();

/** A hand's shape and bones, loaded once. */
export async function handOf(side, size) {
  if (!files.has(side)) files.set(side, fetch(`/vendor/hand/${side}.glb`).then((r) => r.arrayBuffer()).then(readHand));
  const key = `${side} ${size}`;
  if (!made.has(key)) made.set(key, new Hand(await files.get(side), side, size));
  return made.get(key);
}

export class HandView {
  constructor(hand) {
    this.hand = hand;
    this.angles = OPEN;
    const g = new THREE.BufferGeometry(), { position, normal, skinIndex, skinWeight, index } = hand.skin;
    g.setAttribute('position', position);
    g.setAttribute('normal', normal);
    g.setAttribute('skinIndex', skinIndex);
    g.setAttribute('skinWeight', skinWeight);
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(position.count * 3), 3));
    g.setIndex(index);
    this.mesh = new THREE.SkinnedMesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.68 }));
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.bones = hand.names.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
    this.group = new THREE.Group();
    this.group.matrixAutoUpdate = false;
    this.group.add(this.mesh, ...this.bones);
    this.mesh.bind(new THREE.Skeleton(this.bones, hand.rest.map((m) => m.clone().invert())), new THREE.Matrix4());
    this.tint();
    this.pose(OPEN);
  }

  pose(angles) {
    this.angles = angles;
    this.hand.pose(angles).forEach((m, i) => this.bones[i].matrix.copy(m));
  }

  /** Show how each finger fits: null for no opinion, or a grip's list of fingers. */
  tint(fingers = null) {
    const c = this.mesh.geometry.getAttribute('color'), colors = [SKIN, SKIN, SKIN, SKIN].map((s, i) => new THREE.Color(!fingers || fingers[i].fits === undefined ? s : !fingers[i].fits ? BLOCKED : fingers[i].room < 2 ? TIGHT : s)), skin = new THREE.Color(SKIN);
    this.hand.owner.forEach((o, i) => { const k = colors[o] || skin; c.setXYZ(i, k.r, k.g, k.b); });
    c.needsUpdate = true;
  }

  /** Move smoothly from the angles it has now. */
  towards(from, to, t) { this.pose(blend(from, to, t)); }

  /** See-through while it's only following the pointer. */
  ghost(on) { Object.assign(this.mesh.material, { transparent: on, opacity: on ? 0.5 : 1 }); this.mesh.castShadow = !on; }

  place(matrix) { this.group.matrix.copy(matrix); this.group.matrixWorldNeedsUpdate = true; }

  dispose() {
    this.group.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.skeleton.dispose();
  }
}
