// Where the sun has to draw shadows, so that everything that moves keeps a whole one.
import * as THREE from 'three';

const STEP = 1.25;      // the area changes size in steps, so shadow edges don't shimmer all the time something moves

/**
 * The area that takes in a set of things and their shadows on the table.
 * things: [{ at, radius }] in the world. sun: direction towards it. up: which way the table faces, and floor: a point on it. half: the size it has now.
 * Returns { target, from, half, far }: a point to aim the sun at, where to put it, half the width of the area, and how deep it is.
 */
export function shadowArea({ things, sun, up, floor, pixels, half = 0 }) {
  const across = new THREE.Vector3(0, 0, 1).cross(sun).normalize(), axes = [across, sun.clone().cross(across), sun], low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const reach = 1 / Math.max(sun.dot(up), 0.15);       // how far light travels past something to the table, for each mm of height
  for (const { at, radius } of things) {
    axes.forEach((axis, i) => { const d = at.dot(axis); low[i] = Math.min(low[i], d - radius); high[i] = Math.max(high[i], d + radius); });
    low[2] = Math.min(low[2], at.dot(sun) - (at.clone().sub(floor).dot(up) + radius) * reach - radius);
  }
  const need = Math.max(high[0] - low[0], high[1] - low[1]) / 2 * 1.06 + 2;
  if (need > half || need < half / STEP ** 3) half = STEP ** Math.ceil(Math.log(need) / Math.log(STEP));
  // Move in whole pixels of the shadow picture, for the same reason.
  const pixel = (2 * half) / pixels, [x, y] = [0, 1].map((i) => Math.round((low[i] + high[i]) / 2 / pixel) * pixel);
  const target = axes[0].clone().multiplyScalar(x).addScaledVector(axes[1], y).addScaledVector(sun, low[2]), deep = high[2] - low[2];
  return { target, from: target.clone().addScaledVector(sun, deep + 10), half, far: deep + 20 };
}
