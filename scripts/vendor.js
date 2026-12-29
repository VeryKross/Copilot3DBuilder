// Copies the browser libraries into the plugin so people who install it don't need npm.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const from = path.join(root, 'node_modules');
const to = path.join(root, 'extensions', '3d-builder', 'viewer', 'vendor');
const files = {
  'three/build/three.module.js': 'three/three.module.js',
  'three/build/three.core.js': 'three/three.core.js',
  'three/examples/jsm/controls/OrbitControls.js': 'three/addons/controls/OrbitControls.js',
  'three/examples/jsm/environments/RoomEnvironment.js': 'three/addons/environments/RoomEnvironment.js',
  'three/examples/jsm/math/ConvexHull.js': 'three/addons/math/ConvexHull.js',
  'three/LICENSE': 'three/LICENSE',
  'three-mesh-bvh/build/index.module.js': 'bvh/index.module.js',
  'three-mesh-bvh/LICENSE': 'bvh/LICENSE',
  '@dimforge/rapier3d-compat/dist/rapier.mjs': 'rapier/rapier.mjs',
  '@dimforge/rapier3d-compat/LICENSE': 'rapier/LICENSE',
  'gifenc/dist/gifenc.esm.js': 'gifenc/gifenc.esm.js',
  'gifenc/LICENSE.md': 'gifenc/LICENSE',
  '@webxr-input-profiles/assets/dist/profiles/generic-hand/left.glb': 'hand/left.glb',
  '@webxr-input-profiles/assets/dist/profiles/generic-hand/right.glb': 'hand/right.glb',
  '@webxr-input-profiles/assets/LICENSE.md': 'hand/LICENSE',
};
for (const [src, dest] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(path.join(to, dest)), { recursive: true });
  fs.copyFileSync(path.join(from, src), path.join(to, dest));
}
console.log(`Copied ${Object.keys(files).length} files`);
