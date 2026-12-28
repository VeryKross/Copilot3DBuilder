import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { shadowArea } from './shade.js';

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
export const floats = (b64) => new Float32Array(bytes(b64));
export const uints = (b64) => new Uint32Array(bytes(b64));

const VIEWS = { iso: [-0.75, -1.25, 0.85], front: [0, -1, 0], right: [1, 0, 0], top: [0, -0.0001, 1], back: [0.75, 1.25, 0.85], bottom: [0, -0.0001, -1] };
const system = matchMedia('(prefers-color-scheme: dark)');
/** The Copilot app sets data-color-mode on the page; otherwise follow the system. */
const isDark = () => { const mode = document.documentElement.dataset.colorMode; return mode === 'dark' || (mode !== 'light' && system.matches); };

function hatch(color) {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.fillStyle = `#${new THREE.Color(color).lerp(new THREE.Color('#fff'), 0.25).getHexString()}`;
  g.fillRect(0, 0, 32, 32);
  g.strokeStyle = '#0006';
  g.lineWidth = 3;
  for (const o of [-32, 0, 32]) { g.beginPath(); g.moveTo(o, 32); g.lineTo(o + 32, 0); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Stage {
  parts = new Map();
  explode = 0;
  joints = {};
  section = null;
  blur = 4;                  // how soft shadows are, in pixels of the shadow picture
  onRender = () => {};

  constructor(canvas, { studio = false } = {}) {
    this.canvas = canvas;
    this.studio = studio;   // off screen, for pictures: drawn only when asked, always on a light backdrop
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, powerPreference: studio ? 'high-performance' : 'default' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.NeutralToneMapping;

    this.scene = new THREE.Scene();
    this.scene.environment = new THREE.PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    this.root = new THREE.Group();         // tilts in Try it
    this.model = new THREE.Group();
    this.extras = new THREE.Group();       // print bed, marbles
    this.root.add(this.model, this.extras);
    this.scene.add(this.root);

    this.sun = new THREE.DirectionalLight('#fff', 2.1);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.scene.add(this.sun, this.sun.target);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.22 }));
    this.ground.receiveShadow = true;
    this.root.add(this.ground);

    this.camera = new THREE.PerspectiveCamera(32, 1, 1, 10000);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', () => this.invalidate());
    this.plane = new THREE.Plane();
    this.ray = new THREE.Raycaster();
    this.ray.firstHitOnly = false;

    this.glow = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      color: '#ff9a3c', transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      side: THREE.DoubleSide }));
    this.glow.visible = false;

    if (studio) {
      this.scene.background = new THREE.Color('#eef0f2');
      this.edgeColor = '#2a2f36';
      this.ground.material.opacity = 0.16;
      this.scene.environmentIntensity = 0.75;
      this.renderer.setPixelRatio(1);
      return;
    }
    this.theme = () => {
      if (!this.room) this.scene.background = new THREE.Color(isDark() ? '#24282d' : '#e9ecef');
      this.edgeColor = isDark() ? '#0c0d0f' : '#2a2f36';
      for (const p of this.parts.values()) p.lines.material.color.set(this.edgeColor);
      this.makeGrid();
      this.invalidate();
    };
    system.addEventListener('change', this.theme);
    new MutationObserver(this.theme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] });
    this.theme();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas.parentElement;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  invalidate() {
    if (this.queued || this.studio) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.render(); });
  }

  render() {
    this.room?.see();
    this.renderer.render(this.scene, this.camera);
    this.onRender();
  }

  // ---------- model ----------

  setModel(model) {
    const hidden = new Set([...this.parts.values()].filter((p) => !p.node.visible).map((p) => p.id));
    this.glow.removeFromParent();
    this.glow.visible = false;
    for (const p of this.parts.values()) {
      p.node.removeFromParent();
      p.cap.removeFromParent();
      p.geometry.disposeBoundsTree();
      p.geometry.dispose();
      p.lines.geometry.dispose();
      p.cap.material.map.dispose();
      for (const m of [p.mesh.material, p.lines.material, p.cap.material, ...p.stencils.map((s) => s.material)]) m.dispose();
    }
    this.parts.clear();
    this.data = model;
    model.parts.forEach((part, i) => this.parts.set(part.id, this.makePart(part, i)));
    for (const id of hidden) if (this.parts.has(id)) this.parts.get(id).node.visible = false;

    this.links = this.linkOrder(model);
    const keep = this.joints;
    this.joints = {};
    model.joints.forEach((j, i) => {
      if (j.kind !== 'fixed') this.joints[i] = THREE.MathUtils.clamp(keep[i] ?? Math.max(j.min, Math.min(0, j.max)), j.min, j.max);
    });
    this.bounds = new THREE.Box3();
    for (const p of model.parts) for (const c of p.bbox) this.bounds.expandByPoint(new THREE.Vector3(...c));
    this.size = this.bounds.getSize(new THREE.Vector3()).length();
    this.makeGrid();
    this.pose();
  }

  makePart(part, i) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(floats(part.mesh.pos), 3));
    geometry.setIndex(new THREE.BufferAttribute(uints(part.mesh.idx), 1));
    geometry.computeVertexNormals();
    geometry.computeBoundsTree({ indirect: true });   // keep triangle order: it maps to CAD faces

    const node = new THREE.Group();
    node.matrixAutoUpdate = false;
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: part.color, roughness: 0.62, metalness: 0.02, side: THREE.DoubleSide }));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.renderOrder = 1000;
    mesh.userData.part = part.id;

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(floats(part.mesh.edges), 3));
    const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: this.edgeColor, transparent: true, opacity: 0.55 }));
    lines.renderOrder = 1001;

    // Section caps: count back faces minus front faces past the cut, then fill wherever it isn't zero.
    const stencils = [[THREE.BackSide, THREE.IncrementWrapStencilOp], [THREE.FrontSide, THREE.DecrementWrapStencilOp]].map(([side, op]) => {
      const m = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        side, colorWrite: false, depthWrite: false, depthTest: false, stencilWrite: true,
        stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op }));
      m.renderOrder = i * 2 + 1;
      m.visible = false;
      m.raycast = () => {};
      return m;
    });
    const cap = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      map: hatch(part.color), side: THREE.DoubleSide, stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp }));
    cap.renderOrder = i * 2 + 2;
    cap.onAfterRender = (r) => r.clearStencil();
    cap.visible = false;

    node.add(mesh, lines, ...stencils);
    this.model.add(node);
    this.scene.add(cap);
    return { id: part.id, data: part, geometry, node, mesh, lines, stencils, cap, verts: floats(part.mesh.verts) };
  }

  /** Joints ordered outward from the first part, so each part's parent is posed before it. */
  linkOrder(model) {
    const order = [], seen = new Set();
    for (const start of model.parts) {
      if (seen.has(start.id)) continue;
      seen.add(start.id);
      const queue = [start.id];
      while (queue.length) {
        const at = queue.shift();
        model.joints.forEach((j, i) => {
          const child = j.a === at ? j.b : j.b === at ? j.a : null;
          if (!child || seen.has(child)) return;
          seen.add(child);
          order.push({ i, joint: j, parent: at, child, flip: j.b === at });
          queue.push(child);
        });
      }
    }
    return order;
  }

  jointMatrix(j, value) {
    if (j.kind === 'fixed') return new THREE.Matrix4();
    const axis = new THREE.Vector3(...j.axis).normalize();
    if (j.kind === 'slider') return new THREE.Matrix4().makeTranslation(axis.multiplyScalar(value));
    const at = new THREE.Vector3(...j.anchor);
    return new THREE.Matrix4().makeTranslation(at)
      .multiply(new THREE.Matrix4().makeRotationAxis(axis, THREE.MathUtils.degToRad(value)))
      .multiply(new THREE.Matrix4().makeTranslation(at.negate()));
  }

  /** Place every part from joint positions and explode amount. */
  pose() {
    const placed = new Map([...this.parts.keys()].map((id) => [id, new THREE.Matrix4()]));
    for (const { i, joint, parent, child, flip } of this.links) {
      const m = this.jointMatrix(joint, this.joints[i] ?? 0);
      placed.set(child, placed.get(parent).clone().multiply(flip ? m.invert() : m));
    }
    for (const p of this.parts.values()) {
      p.assembled = placed.get(p.id);
      p.shift = new THREE.Vector3(...p.data.explode).multiplyScalar(this.explode);
      p.node.matrix.makeTranslation(p.shift).multiply(p.assembled);
    }
    this.model.updateMatrixWorld(true);
    this.applySection();
    this.invalidate();
  }

  visibleBox() {
    const box = new THREE.Box3();
    for (const p of this.parts.values()) if (p.node.visible) box.expandByObject(p.mesh, true);
    return box.isEmpty() ? this.bounds.clone() : box;
  }

  /** Fade every part but one, so its hidden faces can be seen and clicked. Null shows them all. */
  isolate(id) {
    for (const p of this.parts.values()) {
      const m = p.mesh.material;
      p.faded = !!id && p.id !== id;
      m.transparent = p.faded;
      m.opacity = p.faded ? 0.1 : 1;
      m.depthWrite = !p.faded;
      m.needsUpdate = true;
      p.mesh.castShadow = !p.faded;
      p.lines.material.opacity = p.faded ? 0.12 : 0.55;
    }
    this.invalidate();
  }

  // ---------- section ----------

  setSection(section) { this.section = section; this.applySection(); this.invalidate(); }

  applySection() {
    const s = this.section;
    const planes = s ? [this.plane] : [];
    if (s) {
      const box = this.visibleBox();
      const k = { x: 0, y: 1, z: 2 }[s.axis];
      const lo = box.min.getComponent(k), hi = box.max.getComponent(k);
      this.cutAt = lo + (hi - lo) * s.t;
      const n = new THREE.Vector3().setComponent(k, s.flip ? 1 : -1);
      const at = box.getCenter(new THREE.Vector3()).setComponent(k, this.cutAt);
      this.plane.setFromNormalAndCoplanarPoint(n, at);
      const reach = box.getSize(new THREE.Vector3()).length() * 1.2;
      for (const p of this.parts.values()) {
        p.cap.position.copy(at);
        p.cap.lookAt(at.clone().add(n));
        p.cap.scale.set(reach, reach, 1);
        p.cap.material.map.repeat.set(reach / 5, reach / 5);
      }
    }
    for (const p of this.parts.values()) {
      const on = !!s && p.node.visible;
      p.mesh.material.clippingPlanes = p.lines.material.clippingPlanes = planes;
      for (const m of p.stencils) { m.visible = on; m.material.clippingPlanes = planes; }
      p.cap.visible = on;
    }
    this.glow.material.clippingPlanes = planes;
  }

  // ---------- picking ----------

  aim(x, y) {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), this.camera);
    return this.ray;
  }

  pick(x, y) {
    const meshes = [...this.parts.values()].filter((p) => p.node.visible && !p.faded).map((p) => p.mesh);
    const hit = this.aim(x, y).intersectObjects(meshes, false)
      .find((h) => !this.section || this.plane.distanceToPoint(h.point) > -1e-4);
    if (!hit) return null;
    const part = this.parts.get(hit.object.userData.part);
    const index = hit.faceIndex * 3;
    const face = part.data.mesh.faces.findIndex((f) => index >= f.start && index < f.start + f.count);
    return { part, face, info: part.data.mesh.faces[face], point: hit.point, normal: hit.face.normal.clone().transformDirection(hit.object.matrixWorld), ...this.coords(part, hit.point) };
  }

  /** local: on the part as designed. assembled: posed but not exploded, which is what measuring needs. */
  coords(part, world) {
    const local = world.clone().applyMatrix4(part.node.matrixWorld.clone().invert());
    return { local, assembled: local.clone().applyMatrix4(part.assembled) };
  }

  /** Nearest CAD corner on the picked part within a few pixels of the pointer. */
  snap(hit, x, y, within = 11) {
    const v = new THREE.Vector3();
    let best = within, found = null;
    for (let i = 0; i < hit.part.verts.length; i += 3) {
      const world = v.fromArray(hit.part.verts, i).clone().applyMatrix4(hit.part.node.matrixWorld);
      const s = this.toScreen(world), r = this.canvas.getBoundingClientRect();
      const d = Math.hypot(s.x + r.left - x, s.y + r.top - y);
      if (d < best && world.distanceTo(hit.point) < this.size * 0.1) { best = d; found = world; }
    }
    return found ? { ...hit, point: found, ...this.coords(hit.part, found), snapped: true } : hit;
  }

  toScreen(world) {
    const p = world.clone().project(this.camera);
    return { x: ((p.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - p.y) / 2) * this.canvas.clientHeight, behind: p.z > 1 };
  }

  highlight(part, face) {
    this.glow.removeFromParent();
    this.glow.visible = !!part;
    if (part) {
      const f = part.data.mesh.faces[face];
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', part.geometry.getAttribute('position'));
      g.setIndex(new THREE.BufferAttribute(part.geometry.index.array.slice(f.start, f.start + f.count), 1));
      this.glow.geometry = g;
      this.glow.renderOrder = 1002;
      part.node.add(this.glow);
      this.glow.raycast = () => {};
      this.glow.updateMatrixWorld(true);
    }
    this.invalidate();
  }

  // ---------- camera and surroundings ----------

  fit(box = this.visibleBox(), direction) {
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dir = direction || this.camera.position.clone().sub(this.controls.target).normalize();
    const half = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const narrow = Math.min(half, Math.atan(Math.tan(half) * this.camera.aspect));
    const dist = (sphere.radius / Math.sin(narrow)) * 1.08;
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = Math.max(dist / 200, 0.1);
    this.camera.far = dist * 30;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.light(sphere);
    this.invalidate();
  }

  view(name, box) { this.fit(box, new THREE.Vector3(...VIEWS[name]).normalize()); }

  light(sphere = this.lit) {
    this.lit = sphere;
    const r = sphere.radius * 2.2;
    this.sun.target.position.copy(sphere.center);
    this.sun.position.copy(sphere.center).add(new THREE.Vector3(...(this.room ? [-1, 0.12, 1.25] : [-0.5, -0.65, 1.3])).normalize().multiplyScalar(r * 2));
    Object.assign(this.sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: r * 0.2, far: r * 5 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.normalBias = r * 0.004;     // any less and surfaces speckle
    this.sun.shadow.radius = this.blur;
    this.lights = { soft: (this.blur * 2 * r) / this.sun.shadow.mapSize.x, bias: this.sun.shadow.normalBias, half: r };
    this.shaded = 0;
  }

  /** Keep whole shadows on things that move about. things: [{ at, radius }], in the world. light() goes back to the model where it was designed. */
  shade(things) {
    if (!things.length) return;
    const { sun, root } = this, { camera, mapSize } = sun.shadow, up = new THREE.Vector3(0, 0, 1).transformDirection(root.matrixWorld);
    const { target, from, half, far } = shadowArea({ things, sun: sun.position.clone().sub(sun.target.position).normalize(), up, floor: root.getWorldPosition(new THREE.Vector3()), pixels: mapSize.x, half: this.shaded });
    sun.target.position.copy(target);
    sun.position.copy(from);
    Object.assign(camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far });
    camera.updateProjectionMatrix();
    if (half === this.shaded) return;
    this.shaded = half;
    const { soft, bias, half: usual } = this.lights;
    sun.shadow.radius = THREE.MathUtils.clamp((soft * mapSize.x) / (2 * half), 1.5, 8);      // equally soft at any size
    sun.shadow.normalBias = bias * Math.max(1, half / usual);                                // it goes with the size of a pixel
  }

  makeGrid() {
    if (this.grid) { this.grid.removeFromParent(); this.grid.geometry.dispose(); this.grid.material.dispose(); }
    const half = Math.max(100, Math.ceil(((this.size || 100) * 1.6) / 50) * 50);
    this.grid = new THREE.GridHelper(half * 2, half / 5, isDark() ? '#4d545d' : '#aab1ba', isDark() ? '#363c43' : '#cfd4da');
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.z = -0.05;
    this.grid.visible = !this.room;
    this.ground.scale.set(half * 6, half * 6, 1);
    this.ground.position.z = -0.02;
    this.root.add(this.grid);
  }

  /** A print bed with parts laid on it, as {id, x, y, turned}. Everything marked "own" is the caller's to dispose. */
  makeBed(plate, [bw, bd]) {
    const bed = new THREE.Group();
    const slab = new THREE.Mesh(new THREE.BoxGeometry(bw, bd, 3), new THREE.MeshStandardMaterial({ color: '#3a3f46', roughness: 0.9 }));
    slab.position.set(bw / 2, bd / 2, -1.55);
    slab.receiveShadow = true;
    slab.userData.own = true;
    const lines = [];
    for (let x = 0; x <= bw; x += 10) lines.push(x, 0, 0, x, bd, 0);
    for (let y = 0; y <= bd; y += 10) lines.push(0, y, 0, bw, y, 0);
    const grid = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)), new THREE.LineBasicMaterial({ color: this.studio ? '#8a929c' : '#59606a' }));
    grid.userData.own = true;
    bed.add(slab, grid, this.layParts(plate));
    return bed;
  }

  /** Parts lying the way they print, as {id, x, y, turned}. */
  layParts(plate) {
    const group = new THREE.Group();
    for (const item of plate) {
      const part = this.parts.get(item.id);
      const mesh = new THREE.Mesh(part.geometry, new THREE.MeshStandardMaterial({ color: part.data.color, roughness: 0.62 }));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.matrix.makeTranslation(item.x + (item.turned ? part.data.print.size[1] : 0), item.y, 0.02);
      if (item.turned) mesh.matrix.multiply(new THREE.Matrix4().makeRotationZ(Math.PI / 2));
      mesh.matrix.multiply(new THREE.Matrix4().set(...part.data.print.matrix));
      mesh.add(new THREE.LineSegments(part.lines.geometry, new THREE.LineBasicMaterial({ color: '#15171a', transparent: true, opacity: 0.5 })));
      group.add(mesh);
    }
    return group;
  }

  snapshot() {
    this.render();
    return this.canvas.toDataURL('image/png');
  }
}

export { THREE, VIEWS };
