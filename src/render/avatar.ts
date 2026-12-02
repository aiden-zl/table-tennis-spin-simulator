import * as THREE from 'three';
import type { PaddlePose } from '../contracts';
import { PALETTE } from '../theme';
import { paddleGripPoint, poseBasis, poseQuaternion } from './paddles';

/**
 * Opponent: a floating forearm and fist holding the opponent paddle (no body, no upper arm).
 *
 * Only the forearm (wrist to a rounded elbow cap) and the fist are drawn. Its direction comes
 * from an internal arm that is never rendered, all in group-local space:
 * - shoulder: an anchor behind the opponent's end line whose x drifts after the paddle with a
 *   critically damped smooth-damp (exact exponential form, frame-rate independent); when the
 *   wrist is out of reach (or too close) it slides by the leftover of a C1 soft clamp.
 * - wrist: rigidly attached to the paddle, behind the handle.
 * - elbow: analytic two-bone IK with a constant world pole (out to the opponent's right and back).
 * The drawn forearm runs from the wrist toward that IK elbow, so it points the way a real
 * forearm would and turns continuously; the hand stays exactly on the handle.
 */

/** Depth of the shoulder anchor (behind the end line at z = -1.37). Kept for API compatibility. */
export const AVATAR_HOME_Z = -1.8;
/** Height of the shoulder anchor (m). */
const SHOULDER_Y = 1.38;
/** The right shoulder sits this far to the paddle's +x (the player's left of the hand). */
const SHOULDER_X_OFFSET = 0.05;
const SHOULDER_X_LIMIT = 1.05;
/** Angular frequency of the critically damped sideways drift (rad/s). */
const DRIFT_OMEGA = 3.0;

const UPPER_ARM = 0.39;
const FOREARM = 0.37; // elbow to wrist (internal IK only; the drawn forearm is shorter)
const REACH = UPPER_ARM + FOREARM;
/** soft reach: identity up to the knee, then approaches the asymptote exponentially (C1) */
const REACH_KNEE = REACH * 0.88;
const REACH_MAX = REACH * 0.99;
/** soft fold: identity above the knee, then approaches the minimum exponentially (C1) */
const FOLD_KNEE = REACH * 0.55;
const FOLD_MIN = REACH * 0.44;
/** Vertical weight of the reach slide direction (1 = straight along the arm line). */
const SLIDE_VERTICAL = 0.35;

/**
 * Wrist, rigid in the paddle frame: behind the handle (along -normal, the opponent's side of the
 * blade) and a little toward the butt, so the forearm meets the fist from behind the paddle the
 * way a shakehand grip does, instead of running up through the blade.
 */
const WRIST_BEHIND_GRIP = 0.08;
const WRIST_BELOW_GRIP = 0.03;
/** Fist centre, rigid in the paddle frame: wrapped round the handle, slightly behind it. */
const HAND_BEHIND_GRIP = 0.016;
const HAND_BELOW_GRIP = 0.012;

/** Drawn forearm: from the wrist toward the (internal) IK elbow, ending in a rounded cap. */
const DRAWN_FOREARM = 0.26;
/** Easing time constant of the drawn forearm direction (s). */
const FORE_EASE_TIME = 0.035;
/** Cap on how fast the drawn forearm may turn (rad/s): 1200 deg/s = 20 deg per 60 fps frame. */
const FORE_MAX_TURN_RATE = (1200 * Math.PI) / 180;
const WRIST_RADIUS = 0.034;
const ELBOW_RADIUS = 0.04;

/**
 * Tapered capsule along +Y: hemisphere of WRIST_RADIUS centred at y = 0, straight flank, and a
 * hemisphere of ELBOW_RADIUS centred at y = length (the rounded elbow cap).
 */
function forearmGeometry(length: number): THREE.LatheGeometry {
  const pts: THREE.Vector2[] = [];
  const n = 10;
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI / 2 + (i / n) * (Math.PI / 2); // wrist cap, bottom pole to equator
    pts.push(new THREE.Vector2(WRIST_RADIUS * Math.cos(a), WRIST_RADIUS * Math.sin(a)));
  }
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * (Math.PI / 2); // elbow cap, equator to top pole
    pts.push(new THREE.Vector2(ELBOW_RADIUS * Math.cos(a), length + ELBOW_RADIUS * Math.sin(a)));
  }
  pts[0].x = 0;
  pts[pts.length - 1].x = 0;
  return new THREE.LatheGeometry(pts, 24);
}

/**
 * Elbow pole: out to the opponent's right (world -x) and back. Projected onto the plane normal
 * to a forward and downward arm this gives an elbow that hangs down, out and back. It was chosen
 * as the direction farthest from every shoulder to wrist line the swings produce (the arm sweeps
 * through "down and out" itself, so a pole there would flip the elbow): the perpendicular part
 * stays above about 0.35 for every sampled frame.
 */
const POLE = new THREE.Vector3(-0.5, -0.1, -0.86).normalize();
/** Secondary pole, blended in continuously only if the arm ever points almost along POLE. */
const POLE_ALT = new THREE.Vector3(0, -1, 0);
const POLE_BLEND_BELOW = 0.25;
/** Weight of the paddle's -normal in the elbow pole (0: off; tested, it destabilised the pole). */
const POLE_AWAY = 0;

const Y_AXIS = new THREE.Vector3(0, 1, 0);

function softMax(d: number): number {
  if (d <= REACH_KNEE) return d;
  const s = REACH_MAX - REACH_KNEE;
  return REACH_KNEE + s * (1 - Math.exp(-(d - REACH_KNEE) / s));
}

function softMin(d: number): number {
  if (d >= FOLD_KNEE) return d;
  const s = FOLD_KNEE - FOLD_MIN;
  return FOLD_KNEE - s * (1 - Math.exp(-(FOLD_KNEE - d) / s));
}

export class OpponentAvatar {
  readonly group = new THREE.Group();
  private readonly scene: THREE.Scene;
  private readonly fore: THREE.Mesh;
  private readonly hand: THREE.Mesh;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly material: THREE.MeshStandardMaterial;

  // shoulder drift state (critically damped)
  private anchorX = 0;
  private anchorVX = 0;
  private initialised = false;

  /** joint positions of the last solved frame (group-local), read-only for debugging */
  readonly shoulder = new THREE.Vector3();
  readonly elbow = new THREE.Vector3();
  readonly wrist = new THREE.Vector3();
  /** how far the shoulder cap slid off its anchor this frame to keep the hand on the handle (m) */
  lastSlide = 0;
  /** length of the pole's component perpendicular to the arm, before normalising */
  lastPolePerp = 1;

  // scratch
  private readonly grip = new THREE.Vector3();
  private readonly bx = new THREE.Vector3();
  private readonly by = new THREE.Vector3();
  private readonly bz = new THREE.Vector3();
  private readonly anchor = new THREE.Vector3();
  private readonly dir = new THREE.Vector3(0, -0.8, 0.6).normalize();
  private readonly perp = new THREE.Vector3();
  private readonly alt = new THREE.Vector3();
  private readonly pole = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly qGroup = new THREE.Quaternion();
  private readonly qTarget = new THREE.Quaternion();
  private foreInit = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.name = 'opponent-avatar';
    this.material = new THREE.MeshStandardMaterial({ color: PALETTE.stone, roughness: 0.85, metalness: 0 });

    const mesh = (geo: THREE.BufferGeometry, name: string) => {
      this.geometries.push(geo);
      const m = new THREE.Mesh(geo, this.material);
      m.name = name;
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
      return m;
    };
    // capsules built at their true bone length: cap centres sit exactly on the joints, so the
    // shoulder end is a rounded cap and the two caps overlap into a smooth elbow
    // only the forearm is drawn (origin at the wrist, +Y toward the elbow end); the upper arm
    // and shoulder exist only inside the IK, to keep the forearm direction natural
    this.fore = mesh(forearmGeometry(DRAWN_FOREARM), 'arm-fore');
    // fist around the handle: unit sphere scaled in the paddle frame (x across, y along, z thick)
    this.hand = mesh(new THREE.SphereGeometry(1, 20, 14), 'arm-hand');
    this.hand.scale.set(0.031, 0.046, 0.03);

    scene.add(this.group);
  }

  /** pose = opponent paddle pose this frame; dtReal drives the shoulder drift */
  update(pose: PaddlePose, dtReal: number): void {
    const grip = paddleGripPoint(pose, this.grip);
    if (![grip.x, grip.y, grip.z].every(Number.isFinite)) return;
    poseBasis(pose, this.bx, this.by, this.bz);
    if (![this.by.x, this.by.y, this.by.z].every(Number.isFinite)) return;

    // work in group-local space (identity in practice)
    this.group.updateMatrixWorld(true);
    this.group.worldToLocal(grip);
    this.group.getWorldQuaternion(this.qGroup).invert();
    this.by.applyQuaternion(this.qGroup);
    this.bz.applyQuaternion(this.qGroup);

    // wrist rigidly on the paddle
    const wrist = this.wrist.copy(grip).addScaledVector(this.by, -WRIST_BELOW_GRIP).addScaledVector(this.bz, -WRIST_BEHIND_GRIP);

    const dtStep = Math.min(Number.isFinite(dtReal) ? Math.max(dtReal, 0) : 0, 0.5);
    // ── shoulder anchor: sideways critically damped drift toward the paddle
    const targetX = THREE.MathUtils.clamp(grip.x + SHOULDER_X_OFFSET, -SHOULDER_X_LIMIT, SHOULDER_X_LIMIT);
    if (!this.initialised) {
      this.anchorX = targetX;
      this.anchorVX = 0;
      this.initialised = true;
    } else {
      const dt = dtStep;
      if (dt > 0) {
        // exact solution of x'' = -w^2 (x - target) - 2 w x' over dt (target held constant)
        const w = DRIFT_OMEGA;
        const e = this.anchorX - targetX;
        const c = this.anchorVX + w * e;
        const ex = Math.exp(-w * dt);
        this.anchorX = targetX + (e + c * dt) * ex;
        this.anchorVX = (this.anchorVX - w * c * dt) * ex;
      }
    }
    const anchor = this.anchor.set(this.anchorX, SHOULDER_Y, AVATAR_HOME_Z);

    // ── reach: soft clamp; the shoulder cap slides by whatever the arm cannot cover
    const r = this.tmp.subVectors(wrist, anchor);
    const d = r.length();
    if (d > 1e-5) this.dir.copy(r).divideScalar(d); // else keep the previous direction
    const dc = softMin(softMax(d));
    const shoulder = this.shoulder;
    if (d > dc) {
      // too far: slide toward the wrist along a flattened direction (mostly forward/sideways,
      // like a body lean) by the exact amount that leaves the wrist dc away
      const v = this.alt.set(this.dir.x, this.dir.y * SLIDE_VERTICAL, this.dir.z).normalize();
      const rv = r.dot(v);
      const lambda = rv - Math.sqrt(Math.max(rv * rv - d * d + dc * dc, 0));
      shoulder.copy(anchor).addScaledVector(v, lambda);
      // (only if the wrist is far below) finish along the remaining line
      const q = this.perp.subVectors(wrist, shoulder);
      const ql = q.length();
      if (ql > dc) shoulder.copy(wrist).addScaledVector(q, -dc / ql);
    } else {
      // too close (or in range: d === dc): shoulder backs off straight along the arm line
      shoulder.copy(wrist).addScaledVector(this.dir, -dc);
    }
    this.lastSlide = shoulder.distanceTo(anchor);
    this.dir.subVectors(wrist, shoulder).divideScalar(dc);

    // ── elbow: two-bone IK in the plane spanned by the arm line and the pole
    const a = UPPER_ARM;
    const b = FOREARM;
    const cosA = THREE.MathUtils.clamp((a * a + dc * dc - b * b) / (2 * a * dc), -1, 1);
    const sinA = Math.sqrt(1 - cosA * cosA);
    // pole = fixed world direction plus "behind the blade" (-normal), so the elbow and forearm
    // stay on the opponent's side of the blade; the normal only changes smoothly during a swing
    const pole = this.pole.copy(POLE).addScaledVector(this.bz, -POLE_AWAY).normalize();
    const perp = this.perp.copy(pole).addScaledVector(this.dir, -pole.dot(this.dir));
    const pl = perp.length();
    this.lastPolePerp = pl;
    if (pl < POLE_BLEND_BELOW) {
      // continuous blend toward the secondary pole as the main one degenerates
      const k = 1 - pl / POLE_BLEND_BELOW;
      this.alt.copy(POLE_ALT).addScaledVector(this.dir, -POLE_ALT.dot(this.dir));
      perp.addScaledVector(this.alt, k * k);
    }
    if (perp.lengthSq() < 1e-10) perp.set(-1, 0, 0).addScaledVector(this.dir, this.dir.x);
    perp.normalize();
    const elbow = this.elbow.copy(shoulder).addScaledVector(this.dir, a * cosA).addScaledVector(perp, a * sinA);

    // ── place meshes
    // drawn forearm: from the wrist toward the IK elbow. Its direction is eased (frame-rate
    // independent) and turn-rate capped, so the brief fast turns of the hidden arm (wrist sweeping
    // close past the shoulder) never read as a flip. The wrist itself is never smoothed.
    this.fore.position.copy(wrist);
    const fd = this.tmp.subVectors(elbow, wrist);
    const fl = fd.length();
    if (fl > 1e-6) {
      this.qTarget.setFromUnitVectors(Y_AXIS, fd.divideScalar(fl));
      if (!this.foreInit) {
        this.fore.quaternion.copy(this.qTarget);
        this.foreInit = true;
      } else if (dtStep > 0) {
        const ang = this.fore.quaternion.angleTo(this.qTarget);
        if (ang > 1e-6) {
          const eased = ang * (1 - Math.exp(-dtStep / FORE_EASE_TIME));
          const step = Math.min(eased, FORE_MAX_TURN_RATE * dtStep);
          this.fore.quaternion.rotateTowards(this.qTarget, step);
        }
      }
    }
    this.hand.position.copy(grip).addScaledVector(this.by, -HAND_BELOW_GRIP).addScaledVector(this.bz, -HAND_BEHIND_GRIP);
    this.hand.quaternion.copy(this.qGroup).multiply(poseQuaternion(pose, this.q));
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.geometries.forEach((g) => g.dispose());
    this.material.dispose();
  }
}
