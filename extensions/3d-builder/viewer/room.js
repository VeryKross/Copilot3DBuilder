// The workbench behind Try it: an oak bench at its true size, in a workshop that's out of focus so the model stays the thing you look at.
import * as THREE from 'three';

export const BENCH = [1600, 760, 36];     // mm
const TILE = 1830;                        // mm of oak that the picture covers
const TURN = 2.2;                         // which way the room faces
const load = (file) => new THREE.TextureLoader().loadAsync(`/room/${file}`);
let files;

export class Room {
  /** Fetches its pictures the first time it's wanted. */
  static async open(stage) {
    files ??= Promise.all([load('backdrop.jpg'), load('oak.jpg')]).catch(() => { files = null; throw new Error('The workbench couldn\'t be loaded. Turn it off and on to try again.'); });
    return new Room(stage, ...await files);
  }

  constructor(stage, backdrop, oak) {
    this.stage = stage;
    backdrop.mapping = THREE.EquirectangularReflectionMapping;
    for (const t of [backdrop, oak]) t.colorSpace = THREE.SRGBColorSpace;
    oak.wrapS = oak.wrapT = THREE.RepeatWrapping;
    oak.anisotropy = stage.renderer.capabilities.getMaxAnisotropy();
    this.backdrop = backdrop;

    // Every face takes its grain from where it is on the bench, so the edges carry on from the top.
    const box = stage.bounds, size = box.getSize(new THREE.Vector3()), [w, d, h] = this.size = [Math.max(BENCH[0], size.x * 2.5), Math.max(BENCH[1], size.y * 2.5), BENCH[2]];
    const g = new THREE.BoxGeometry(w, d, h), at = g.getAttribute('position'), uv = g.getAttribute('uv'), n = g.getAttribute('normal');
    for (let i = 0; i < at.count; i++) {
      const side = Math.abs(n.getX(i)) > 0.5;
      uv.setXY(i, (side ? at.getZ(i) : at.getX(i)) / TILE, (at.getY(i) + (n.getZ(i) ? 0 : at.getZ(i))) / TILE);
    }
    this.bench = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: oak, roughness: 0.58 }));
    this.bench.receiveShadow = true;
    this.middle = box.getCenter(new THREE.Vector3());
    this.bench.position.set(this.middle.x, this.middle.y, -h / 2 - 0.02);
  }

  enter() {
    const { stage } = this, { scene, sun } = stage;
    this.was = { sun: sun.intensity, color: sun.color.clone(), blur: sun.shadow.radius, light: scene.environmentIntensity };
    stage.room = this;
    scene.background = this.backdrop;
    scene.backgroundRotation.set(Math.PI / 2, TURN, 0);      // the picture has Y up, and everything here has Z up
    scene.environmentRotation.set(Math.PI / 2, 0, 0);
    scene.environmentIntensity = 0.5;
    sun.intensity = 2.2;
    sun.color.set('#fff1dc');
    sun.shadow.radius = 6;
    stage.root.add(this.bench);
    stage.grid.visible = stage.ground.visible = false;
    for (const p of stage.parts.values()) p.lines.visible = false;
    stage.light();
    this.see();
    stage.invalidate();
  }

  /** From underneath, the bench would hide everything. */
  see() {
    const eye = this.stage.root.worldToLocal(this.stage.camera.position.clone());
    this.bench.visible = eye.z > 0;
  }

  leave() {
    const { stage, was } = this, { scene, sun } = stage;
    stage.room = null;
    this.bench.removeFromParent();
    this.bench.geometry.dispose();
    this.bench.material.dispose();
    scene.backgroundRotation.set(0, 0, 0);
    scene.environmentRotation.set(0, 0, 0);
    scene.environmentIntensity = was.light;
    Object.assign(sun, { intensity: was.sun });
    sun.color.copy(was.color);
    sun.shadow.radius = was.blur;
    stage.grid.visible = stage.ground.visible = true;
    for (const p of stage.parts.values()) p.lines.visible = true;
    stage.light();
    stage.theme();
  }
}
