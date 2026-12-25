// Camera work shared by the pictures, the GIF and the movie: framing, light and drawing.
import { THREE } from './stage.js';

export const WHOLE = [0, 0, 1, 1];   // the part of the picture to fill: left, top, right, bottom

/** Let the page breathe. Unlike a timer, this isn't slowed down when the page is in the background. */
export const breathe = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(0); });
export const aim = (...v) => new THREE.Vector3(...v).normalize();

// Looking out through the surface of a 5 x 5 x 5 cube gives 98 even-enough directions.
const OUTWARD = [];
for (let x = -2; x <= 2; x++) for (let y = -2; y <= 2; y++) for (let z = -2; z <= 2; z++) if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) === 2) OUTWARD.push([x, y, z]);

/** The points of a part that stick out furthest, all around. They hug its shape far better than a box does. */
function outermost(geometry) {
  const { array } = geometry.getAttribute('position'), best = OUTWARD.map(() => -Infinity), at = OUTWARD.map(() => 0);
  for (let i = 0; i < array.length; i += 3) {
    for (let k = 0; k < OUTWARD.length; k++) {
      const reach = array[i] * OUTWARD[k][0] + array[i + 1] * OUTWARD[k][1] + array[i + 2] * OUTWARD[k][2];
      if (reach > best[k]) { best[k] = reach; at[k] = i; }
    }
  }
  return [...new Set(at)].map((i) => new THREE.Vector3(array[i], array[i + 1], array[i + 2]));
}

/** Where the outermost points of every visible part are right now. */
export function corners(stage) {
  return [...stage.parts.values()].filter((p) => p.node.visible).flatMap((p) => (p.outer ??= outermost(p.geometry)).map((v) => v.clone().applyMatrix4(p.node.matrixWorld)));
}

/** Returns a function that says how far back the camera must be, aimed at a given middle, for every view to fit the region. */
function reach(stage, views, region) {
  const half = Math.tan(THREE.MathUtils.degToRad(stage.camera.fov / 2)) * 0.9;
  const tall = half * (region[3] - region[1]), wide = half * stage.camera.aspect * (region[2] - region[0]);
  const axes = views.map(({ direction: d, points }) => { const right = new THREE.Vector3(0, 0, 1).cross(d).normalize(); return { d, points, right, up: d.clone().cross(right) }; });
  const o = new THREE.Vector3();
  const distance = (middle) => {
    let back = 0;
    for (const { d, points, right, up } of axes) for (const p of points) {
      o.subVectors(p, middle);
      back = Math.max(back, o.dot(d) + Math.max(Math.abs(o.dot(right)) / wide, Math.abs(o.dot(up)) / tall));
    }
    return back;
  };
  return { axes, distance };
}
/** The same framing, but standing far enough back for these points to fit from this direction. */
export const holding = (stage, at, points, direction) => ({ ...at, back: Math.max(at.back, reach(stage, [{ points, direction }], at.region).distance(at.middle)) });

/** Find the closest camera that fits every view into a region of the picture. views: [{ points, direction }]. */
export function fit(stage, views, region = WHOLE) {
  const box = new THREE.Box3().setFromPoints(views.flatMap((v) => v.points)), { axes, distance } = reach(stage, views, region);
  // Nudge the aim until no small move lets the camera come closer.
  let middle = box.getCenter(new THREE.Vector3()), back = distance(middle);
  const nudges = views.length === 1 ? [axes[0].right, axes[0].up] : [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  for (let step = back / 8; step > back / 500;) {
    const better = nudges.flatMap((n) => [step, -step].map((s) => middle.clone().addScaledVector(n, s))).map((m) => ({ m, back: distance(m) })).sort((a, b) => a.back - b.back)[0];
    if (better.back < back - 1e-6) { middle = better.m; back = better.back; } else step /= 2;
  }
  const { center, radius } = box.getBoundingSphere(new THREE.Sphere());
  return { middle, back, center, radius, floor: box.min.z - 0.02, region };
}

/** Part-way from one fit to another, for a moving camera. */
export function between(a, b, t) {
  const mix = (x, y) => x + (y - x) * t;
  return { middle: a.middle.clone().lerp(b.middle, t), center: a.center.clone().lerp(b.center, t), back: mix(a.back, b.back), radius: mix(a.radius, b.radius),
    floor: mix(a.floor, b.floor), region: a.region.map((v, i) => mix(v, b.region[i])) };
}

/** Put the camera in one direction from what it looks at, with the light over its left shoulder. */
export function place(stage, { middle, back, center, radius, floor, region }, d) {
  const { camera, renderer } = stage, { width: w, height: h } = renderer.domElement;
  Object.assign(camera, { near: Math.max(back / 200, 0.1), far: back * 30 });
  camera.setViewOffset(w, h, (0.5 - (region[0] + region[2]) / 2) * w, (0.5 - (region[1] + region[3]) / 2) * h, w, h);
  camera.updateProjectionMatrix();
  camera.position.copy(middle).addScaledVector(d, back);
  camera.lookAt(middle);
  stage.light({ center, radius });
  stage.ground.position.z = floor;
  const ahead = new THREE.Vector3(d.x, d.y, 0).normalize(), left = new THREE.Vector3(d.y, -d.x, 0).normalize();
  stage.sun.position.copy(center).addScaledVector(ahead.addScaledVector(left, 0.55).add(new THREE.Vector3(0, 0, 0.9)).normalize(), radius * 4.4);
}

/** Set the picture size. It's drawn at twice this and shrunk, which keeps thin edges smooth. */
export function resize(stage, [w, h], scale = 2) {
  stage.renderer.setSize(w * scale, h * scale, false);
  stage.camera.aspect = w / h;
  stage.camera.updateProjectionMatrix();
}
/** Draw the scene onto a flat canvas, ready for text on top. */
export function draw(stage, [w, h], pad) {
  stage.render();
  if (pad.width !== w || pad.height !== h) Object.assign(pad, { width: w, height: h });
  const g = pad.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(stage.canvas, 0, 0, w, h);
  return g;
}

const savers = [], waiting = new Map();
let saved = 0;
/** Turn a canvas into a picture file without holding up the page. The canvas can be drawn on again straight away. */
export async function toBlob(pad, type, quality) {
  const id = saved++, copy = createImageBitmap(pad);
  while (savers.length < 3) {
    const saver = new Worker('/saver.js');
    saver.onmessage = ({ data }) => { const { resolve, reject } = waiting.get(data.id); waiting.delete(data.id); if (data.error) reject(new Error(data.error)); else resolve(data.blob); };
    saver.onerror = () => { for (const { reject } of waiting.values()) reject(new Error("The pictures couldn't be saved.")); waiting.clear(); };
    savers.push(saver);
  }
  const bitmap = await copy;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); savers[id % savers.length].postMessage({ id, bitmap, type, quality }, [bitmap]); });
}

/** Lay every part out the way it prints, in rows, as {id, x, y}. Returns that and its outer corners. */
export function spread(stage) {
  const parts = [...stage.parts.values()].map((p) => ({ id: p.id, size: p.data.print.size })).sort((a, b) => b.size[1] - a.size[1]);
  const gap = Math.max(...parts.map((p) => Math.max(p.size[0], p.size[1]))) * 0.1 + 4;
  const across = Math.max(Math.max(...parts.map((p) => p.size[0])), Math.sqrt(parts.reduce((n, p) => n + (p.size[0] + gap) * (p.size[1] + gap), 0)) * 1.3);
  const plate = [], points = [];
  let x = 0, y = 0, deep = 0;
  for (const { id, size: [w, d, h] } of parts) {
    if (x && x + w > across) { x = 0; y -= deep + gap; deep = 0; }
    plate.push({ id, x, y: y - d });
    for (const px of [x, x + w]) for (const py of [y - d, y]) for (const pz of [0, h]) points.push(new THREE.Vector3(px, py, pz));
    x += w + gap;
    deep = Math.max(deep, d);
  }
  return { plate, points };
}
