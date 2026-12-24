import RAPIER from 'rapier';
import { THREE, floats } from './stage.js';

const S = 0.01;              // simulate with 1 unit = 100 mm, where the solver behaves best
const G = 98.1;              // gravity in those units
const DT = 1 / 240;
const PULL = 40;             // how stiffly a dragged part follows the pointer
const STEEL = 7.85e-3;       // g/mm³
let started;

const vec = (a) => ({ x: a[0] * S, y: a[1] * S, z: a[2] * S });

export class Playground {
  balls = [];
  speed = 1;
  paused = false;
  grab = null;

  static async create(stage) {
    await (started ??= RAPIER.init());
    return new Playground(stage);
  }

  constructor(stage) {
    this.stage = stage;
    const model = stage.data;
    this.world = new RAPIER.World({ x: 0, y: 0, z: -G });
    this.world.timestep = DT;
    this.world.numSolverIterations = 8;
    const table = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(50, 50, 1).setTranslation(0, 0, -1).setFriction(0.5), table);

    // Parts locked together by fixed joints share one body.
    const owner = new Map(model.parts.map((p) => [p.id, p.id]));
    const find = (id) => { while (owner.get(id) !== id) id = owner.get(id); return id; };
    for (const j of model.joints) if (j.kind === 'fixed') owner.set(find(j.b), find(j.a));

    this.floor = Math.min(...model.parts.map((p) => p.bbox[0][2]));
    this.bodies = new Map();
    this.partBody = new Map();
    for (const part of model.parts) {
      const key = find(part.id);
      if (!this.bodies.has(key)) {
        const rb = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, (-this.floor + 0.2) * S)
          .setLinearDamping(0.05).setAngularDamping(0.15));
        this.bodies.set(key, { rb, parts: [] });
      }
      const body = this.bodies.get(key);
      body.parts.push(part.id);
      this.partBody.set(part.id, body);
      const { mass, com, inertia, frame } = part.physics;
      this.shapes(part).forEach((desc, i) => {
        desc.setFriction(0.45).setRestitution(0.12);
        if (i === 0) {
          desc.setMassProperties(mass, vec(com), { x: inertia[0] * S * S, y: inertia[1] * S * S, z: inertia[2] * S * S },
            { x: frame[0], y: frame[1], z: frame[2], w: frame[3] });
        } else desc.setDensity(0);
        this.world.createCollider(desc, body.rb);
      });
    }

    this.joints = [];
    model.joints.forEach((j, i) => {
      if (j.kind === 'fixed') return;
      const a = this.partBody.get(j.a), b = this.partBody.get(j.b);
      if (a === b) return;
      const axis = new THREE.Vector3(...j.axis).normalize();
      const turn = j.kind === 'revolute';
      const make = turn ? RAPIER.JointData.revolute : RAPIER.JointData.prismatic;
      const joint = this.world.createImpulseJoint(make(vec(j.anchor), vec(j.anchor), axis), a.rb, b.rb, true);
      const unit = turn ? Math.PI / 180 : S;
      // Neighbours sit closer than the solver can resolve, so the joint limits do the stopping.
      joint.setContactsEnabled(false);
      joint.setLimits(j.min * unit, j.max * unit);
      const part = model.parts.find((p) => p.id === j.b);
      const reach = Math.max(...part.print.size) * S;
      const heft = part.physics.mass * (turn ? reach * reach : 1);
      this.joints.push({ i, spec: j, joint, a, b, axis, unit, turn, heft });
      this.relax(this.joints.at(-1));
    });
    this.sync();
  }

  shapes(part) {
    const hulls = part.hulls.map((h) => RAPIER.ColliderDesc.convexHull(floats(h).map((v) => v * S))).filter(Boolean);
    if (hulls.length) return hulls;
    const g = this.stage.parts.get(part.id).geometry;
    const pos = Float32Array.from(g.getAttribute('position').array, (v) => v * S);
    const auto = RAPIER.ColliderDesc.convexDecomposition(pos, Uint32Array.from(g.index.array)) || RAPIER.ColliderDesc.convexHull(pos);
    return [auto];
  }

  relax(j) { j.joint.configureMotorVelocity(0, j.heft * j.spec.friction * 25); }

  /** Drive a joint to one end of its travel, or let go when target is null. */
  drive(j, target) {
    j.target = target;
    if (target === null) this.relax(j);
    else j.joint.configureMotorPosition(target * j.unit, j.heft * 260, j.heft * 40);
    j.b.rb.wakeUp();
    j.a.rb.wakeUp();
  }

  read(j) {
    const qa = j.a.rb.rotation(), qb = j.b.rb.rotation();
    const a = new THREE.Quaternion(qa.x, qa.y, qa.z, qa.w).invert();
    if (j.turn) {
      const q = a.multiply(new THREE.Quaternion(qb.x, qb.y, qb.z, qb.w));
      const deg = THREE.MathUtils.radToDeg(2 * Math.atan2(j.axis.dot(q), q.w));
      const mid = (j.spec.min + j.spec.max) / 2;   // unwrap around the middle of the travel
      return mid + THREE.MathUtils.euclideanModulo(deg - mid + 180, 360) - 180;
    }
    const ta = j.a.rb.translation(), tb = j.b.rb.translation();
    return new THREE.Vector3(tb.x - ta.x, tb.y - ta.y, tb.z - ta.z).applyQuaternion(a).dot(j.axis) / S;
  }

  /** How far the first part has tipped from upright, in degrees. */
  lean() {
    const q = this.bodies.values().next().value.rb.rotation();
    return THREE.MathUtils.radToDeg(new THREE.Vector3(0, 0, 1).angleTo(new THREE.Vector3(0, 0, 1).applyQuaternion(q)));
  }

  dropBall(radius = 8) {
    const box = this.stage.bounds;
    const c = box.getCenter(new THREE.Vector3());
    const spread = () => (Math.random() - 0.5) * 12;
    const at = [c.x + spread(), c.y + spread(), box.max.z - this.floor + 80 + (this.balls.length % 5) * 20];
    const rb = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(at[0] * S, at[1] * S, at[2] * S)
      .setCcdEnabled(true).setLinearDamping(0.4).setAngularDamping(2.5));
    this.world.createCollider(RAPIER.ColliderDesc.ball(radius * S).setMass((4 / 3) * Math.PI * radius ** 3 * STEEL).setFriction(0.35).setRestitution(0.35), rb);
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20), new THREE.MeshStandardMaterial({ color: '#b9c0c9', metalness: 0.9, roughness: 0.25 }));
    mesh.castShadow = mesh.receiveShadow = true;
    this.stage.extras.add(mesh);
    this.balls.push({ rb, mesh });
    if (this.balls.length > 40) this.removeBall(this.balls.shift());
  }

  removeBall({ rb, mesh }) {
    this.world.removeRigidBody(rb);
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }

  // ---------- dragging ----------

  hold(hit) {
    const body = this.partBody.get(hit.part.id);
    this.grab = { body, local: hit.local.clone(), target: this.stage.root.worldToLocal(hit.point.clone()), world: hit.point.clone() };
    body.rb.wakeUp();
  }

  pull({ ray }, camera) {
    if (!this.grab) return;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), this.grab.world);
    const p = ray.intersectPlane(plane, new THREE.Vector3());
    if (p) this.grab.target = this.stage.root.worldToLocal(p);
  }

  release() { this.grab = null; }

  tug() {
    const { body: { rb }, local, target } = this.grab;
    const q = rb.rotation(), t = rb.translation(), v = rb.linvel(), w = rb.angvel(), c = rb.worldCom();
    const p = local.clone().multiplyScalar(S).applyQuaternion(q).add(t);
    const arm = p.clone().sub(c);
    const speed = new THREE.Vector3(w.x, w.y, w.z).cross(arm).add(v);
    const m = rb.mass();
    const f = target.clone().multiplyScalar(S).sub(p).multiplyScalar(m * PULL * PULL).addScaledVector(speed, -m * PULL * 1.4);
    f.clampLength(0, m * G * 25);
    rb.applyImpulseAtPoint(f.multiplyScalar(DT), p, true);
  }

  // ---------- time ----------

  advance(seconds) {
    if (this.paused) return;
    this.owed = Math.min((this.owed || 0) + seconds * this.speed, 0.05);
    while (this.owed >= DT) {
      if (this.grab) this.tug();
      this.world.step();
      this.owed -= DT;
    }
    this.sync();
  }

  sync() {
    const one = new THREE.Vector3(1, 1, 1), t = new THREE.Vector3(), q = new THREE.Quaternion();
    for (const { rb, parts } of this.bodies.values()) {
      q.copy(rb.rotation());   // Matrix4.compose reads private fields, so it needs a real Quaternion
      t.copy(rb.translation()).divideScalar(S);
      for (const id of parts) this.stage.parts.get(id).node.matrix.compose(t, q, one);
    }
    for (const { rb, mesh } of this.balls) {
      mesh.position.copy(rb.translation()).divideScalar(S);
      mesh.quaternion.copy(rb.rotation());
    }
    this.stage.model.updateMatrixWorld(true);
  }

  dispose() {
    this.balls.forEach((b) => this.removeBall(b));
    this.world.free();
  }
}
