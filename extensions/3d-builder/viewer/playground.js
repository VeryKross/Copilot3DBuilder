import RAPIER from 'rapier';
import { THREE, floats } from './stage.js';

const S = 0.01;              // simulate with 1 unit = 100 mm, where the solver behaves best
const G = 98.1;              // gravity in those units
const DT = 1 / 240;
const PULL = 40;             // how stiffly a dragged part follows the pointer
const HOLD = 60;             // the same for a hand
const PACE = 14, SPIN = 5;   // how fast a hand moves (1.4 m/s) and turns (radians/s)
const STEEL = 7.85e-3;       // g/mm³
const LOST = -7.5;           // below this, something has reached the floor
let started;

const vec = (a) => ({ x: a[0] * S, y: a[1] * S, z: a[2] * S });

export class Playground {
  bodies = new Map();
  balls = [];
  speed = 1;
  paused = false;
  grab = null;
  carry = null;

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
    this.setTable();

    // Parts locked together by fixed joints share one body.
    const owner = new Map(model.parts.map((p) => [p.id, p.id]));
    const find = (id) => { while (owner.get(id) !== id) id = owner.get(id); return id; };
    for (const j of model.joints) if (j.kind === 'fixed') owner.set(find(j.b), find(j.a));

    this.floor = Math.min(...model.parts.map((p) => p.bbox[0][2]));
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

  /** Stand on a bench of this size, or on a table without end. */
  setTable(bench = null) {
    if (this.table) this.world.removeCollider(this.table, true);
    const [w, d, h] = bench ? bench.size.map((v) => (v / 2) * S) : [50, 50, 1], { x, y } = bench?.middle ?? { x: 0, y: 0 };
    this.table = this.world.createCollider(RAPIER.ColliderDesc.cuboid(w, d, h).setTranslation(x * S, y * S, -h).setFriction(0.5));
    for (const { rb } of [...this.bodies.values(), ...this.balls]) rb.wakeUp();
  }

  /** If something falls off the bench, set everything back as it started, once nothing is being held. Marbles are just gone. */
  retrieve() {
    const lost = ({ rb }) => rb.translation().z < LOST;
    for (const b of this.balls.filter(lost)) { this.removeBall(b); this.balls.splice(this.balls.indexOf(b), 1); }
    if (this.carry || this.grab || ![...this.bodies.values()].some(lost)) return;
    for (const { rb } of this.bodies.values()) {
      rb.setTranslation({ x: 0, y: 0, z: (0.2 - this.floor) * S }, true);
      rb.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  /** Simple shapes that stand in for a part. Worked out once, as a detailed part can take seconds. */
  shapes(part) {
    const view = this.stage.parts.get(part.id);
    return (view.solids ??= this.simplify(part, view.geometry));
  }
  simplify(part, g) {
    const hulls = part.hulls.map((h) => RAPIER.ColliderDesc.convexHull(floats(h).map((v) => v * S))).filter(Boolean);
    if (hulls.length) return hulls;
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

  seize(hit) {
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

  // ---------- held in a hand ----------

  /** Where a body is, in mm. */
  placeOf({ rb }) { return new THREE.Matrix4().compose(new THREE.Vector3().copy(rb.translation()).divideScalar(S), new THREE.Quaternion().copy(rb.rotation()), new THREE.Vector3(1, 1, 1)); }
  /** Where a body's weight acts, in mm. */
  middleOf({ rb }) { return new THREE.Vector3().copy(rb.worldCom()).divideScalar(S); }

  /**
   * Put a hand on a body. The hand's rods join the body, so knuckles bump into the table and everything else.
   * rel is the hand's place on the body, and centre the spot it holds, in mm.
   */
  hold(body, rel, rods, centre) {
    const { rb } = body, up = new THREE.Vector3(0, 1, 0), solid = rods.map(({ from, to, radius }) => {
      const a = from.clone().applyMatrix4(rel).multiplyScalar(S), b = to.clone().applyMatrix4(rel).multiplyScalar(S), along = b.clone().sub(a);
      return this.world.createCollider(RAPIER.ColliderDesc.capsule(along.length() / 2, (radius - 1) * S).setTranslation(...a.add(b).multiplyScalar(0.5))
        .setRotation(new THREE.Quaternion().setFromUnitVectors(up, along.normalize())).setDensity(0).setFriction(0.7), rb);
    });
    const total = [...this.bodies.values()].reduce((n, b) => n + b.rb.mass(), 0), turn = new THREE.Quaternion().copy(rb.rotation());
    this.carry = { body, solid, local: centre.clone().applyMatrix4(this.placeOf(body).invert()), aim: centre.clone(), goal: centre.clone(), turn, turning: turn.clone(),
      heft: Math.min(total, rb.mass() * 6), slack: new THREE.Vector3(), twist: new THREE.Vector3(), pull: new THREE.Vector3(), strain: new THREE.Vector3() };
    rb.wakeUp();
  }

  drop() {
    for (const c of this.carry?.solid || []) this.world.removeCollider(c, true);
    this.carry?.body.rb.wakeUp();
    this.carry = null;
  }

  /** What the hand feels: the weight in grams, and how far to the side it hangs in mm. Null while something else holds it up. */
  feel() {
    const { pull, strain } = this.carry, g = new THREE.Vector3().copy(this.world.gravity), down = g.clone().normalize(), weight = -pull.dot(down) / G;
    return weight < 0.3 ? null : { weight, off: strain.clone().addScaledVector(down, -strain.dot(down)).length() / (weight * G) / S };
  }

  /** Is anything other than the hand holding it up? */
  resting() {
    const { body } = this.carry, mine = new Set([...this.bodies.values()].map((b) => b.rb.handle));
    let rests = false;
    for (let i = 0; i < body.rb.numColliders(); i++) this.world.contactPairsWith(body.rb.collider(i), (c) => { if (!mine.has(c.parent()?.handle) && !this.balls.some((b) => b.rb.handle === c.parent()?.handle)) this.world.contactPair(body.rb.collider(i), c, (m) => { if (m.numSolverContacts()) rests = true; }); });
    return rests;
  }

  /** One step of moving what's held towards where the hand wants it. A stiff spring, worked out so it can't overshoot. */
  bear() {
    const h = this.carry, { rb } = h.body, m = rb.mass(), q = new THREE.Quaternion().copy(rb.rotation()), v = (o) => new THREE.Vector3().copy(o);
    h.aim.add(h.goal.clone().sub(h.aim).clampLength(0, (PACE / S) * DT));
    h.turning.rotateTowards(h.turn, SPIN * DT);
    const p = h.local.clone().applyQuaternion(q).multiplyScalar(S).add(rb.translation()), spin = v(rb.angvel()), speed = spin.clone().cross(p.clone().sub(rb.worldCom())).add(rb.linvel());
    const off = h.aim.clone().multiplyScalar(S).sub(p), k = HOLD * HOLD, c = 2 * HOLD;
    h.slack.addScaledVector(off, DT * 8).clampLength(0, 0.25);      // take up the sag, as an arm does
    const boost = h.heft / m, soft = 1 + DT * boost * (c + k * DT);
    const push = off.add(h.slack).multiplyScalar(k).addScaledVector(speed, -(c + k * DT)).multiplyScalar(h.heft / soft).clampLength(0, h.heft * G * 20);
    rb.applyImpulseAtPoint(push.clone().multiplyScalar(DT), p, true);
    // The same for turning, about each of the body's own axes.
    const left = h.turning.clone().multiply(q.clone().invert());
    if (left.w < 0) left.set(-left.x, -left.y, -left.z, -left.w);
    const angle = 2 * Math.acos(Math.min(left.w, 1)), err = new THREE.Vector3(left.x, left.y, left.z).setLength(1).multiplyScalar(angle < 1e-5 ? 0 : angle);
    if (!Number.isFinite(err.x)) err.set(0, 0, 0);
    h.twist.addScaledVector(err, DT * 8).clampLength(0, 0.3);
    const frame = q.clone().multiply(new THREE.Quaternion().copy(rb.principalInertiaLocalFrame())), back = frame.clone().invert(), own = v(rb.principalInertia()), reach = p.distanceToSquared(v(rb.worldCom())) * m;
    const turn = err.add(h.twist).multiplyScalar(k).addScaledVector(spin, -(c + k * DT)).applyQuaternion(back);
    for (const a of ['x', 'y', 'z']) { const want = (own[a] + reach) * boost, ratio = want / Math.max(own[a], 1e-9); turn[a] *= want / (1 + DT * ratio * (c + k * DT)); }
    turn.applyQuaternion(frame).clampLength(0, h.heft * G * 10);
    rb.applyTorqueImpulse(turn.clone().multiplyScalar(DT), true);
    h.pull.lerp(push, DT * 6);
    h.strain.lerp(turn, DT * 6);
  }

  // ---------- time ----------

  advance(seconds) {
    if (this.paused) return;
    this.owed = Math.min((this.owed || 0) + seconds * this.speed, 0.05);
    while (this.owed >= DT) {
      if (this.grab) this.tug();
      if (this.carry) this.bear();
      this.world.step();
      this.owed -= DT;
    }
    this.retrieve();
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
