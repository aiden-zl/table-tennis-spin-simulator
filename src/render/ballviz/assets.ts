import * as THREE from 'three';
import { PALETTE, css, type PaletteKey } from '../../theme';
import { axisHalfLength, ringPoint, ringTangent } from './math';

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  return null; // headless (tests)
}

/** A palette colour with alpha, as a canvas fill string. */
function rgba(k: PaletteKey, a: number): string {
  const n = PALETTE[k];
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/**
 * Equirectangular ball texture (u = longitude, v = latitude, poles = sphere ±Y), paper with
 * simple flat ink marks so the TRUE rotation reads even in "ball only" assist mode:
 *  - one ink seam stripe on a great circle through both poles (longitude 0° / 180°)
 *  - one round ink logo off the stripe and off its plane's poles (longitude 90°, latitude 35°)
 *  - one small ink dot on the far side (longitude 270°, latitude -30°) so no view is blank
 * Whatever the axis, at least one of these sweeps visibly: about ±Y the stripe sweeps, about
 * the stripe plane's normal the logo circles, about any axis in the stripe plane the stripe
 * tumbles.
 */
export function makeBallTexture(): THREE.Texture {
  const W = 1024, H = 512;
  const canvas = makeCanvas(W, H);
  const ctx = canvas?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!canvas || !ctx) return new THREE.Texture();
  ctx.fillStyle = css('paper');
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = css('ink');
  // seam stripe (full great circle: u = 0 (wrapping) and u = 0.5)
  const sw = 30; // about 10° of longitude
  ctx.fillRect(W / 2 - sw / 2, 0, sw, H);
  ctx.fillRect(0, 0, sw / 2, H);
  ctx.fillRect(W - sw / 2, 0, sw / 2, H);
  // round marks, drawn as latitude-corrected ellipses so they stay round on the sphere
  const disc = (uLon: number, latDeg: number, radDeg: number) => {
    const lat = (latDeg * Math.PI) / 180;
    const ry = (radDeg / 180) * H;
    const rx = Math.min(ry / Math.max(Math.cos(lat), 0.2), W / 4);
    ctx.beginPath();
    ctx.ellipse(uLon * W, H / 2 - (latDeg / 180) * H, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  };
  disc(0.25, 35, 17); // logo
  disc(0.75, -30, 8); // far-side dot

  const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial blob for the contact shadow (ink, fading to transparent). */
export function makeBlobTexture(): THREE.Texture {
  const S = 128;
  const canvas = makeCanvas(S, S);
  const ctx = canvas?.getContext('2d') as CanvasRenderingContext2D | null | undefined;
  if (!canvas || !ctx) return new THREE.Texture();
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, rgba('ink', 1));
  g.addColorStop(0.45, rgba('ink', 0.55));
  g.addColorStop(1, rgba('ink', 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
  tex.needsUpdate = true;
  return tex;
}

/** Curve for one arc of the rotation ring in the axis-local frame (axis = +Y). */
class RingCurve extends THREE.Curve<THREE.Vector3> {
  constructor(private readonly radius: number, private readonly a0: number, private readonly arc: number) {
    super();
  }
  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const p = ringPoint(this.a0 + t * this.arc);
    return target.set(p.x * this.radius, 0, p.z * this.radius);
  }
}

export interface GizmoOptions {
  /** all lengths in ball radii (the gizmo group is scaled by the ball radius) */
  /** half-length of the axis rod at low / high spin */
  rodMin: number;
  rodMax: number;
  rodRadius: number;
  ringRadius: number;
  ringTube: number;
  ringHeadRadius: number;
  ringHeadLength: number;
  /** visual angular speed of the ring itself (rad/s, always in the spin sense) */
  ringSpinRate: number;
}

/** The ring is two arcs, each ending in an arrowhead (a classic "rotation" symbol). */
const ARC_GAP = Math.PI * 0.2;
const ARC_LEN = Math.PI - ARC_GAP;
/** axis-local angles of the two arrowheads (end of each arc) */
export const RING_HEAD_ANGLES: readonly [number, number] = [ARC_LEN, Math.PI + ARC_LEN];
/** below this spin rate (rps) the axis is frozen (the gizmo has faded out by then anyway) */
const AXIS_TRACK_MIN_RPS = 1.0;

const _yAxis = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _ref = new THREE.Vector3();
const _zb = new THREE.Vector3();
const _m4 = new THREE.Matrix4();

/**
 * Lime rotation ring (two arcs + two arrowheads) around the TRUE spin axis, drawn as a short
 * lime rod through the ball. Built in an axis-local frame (+Y = ŵ) and scaled by `unit`.
 * Right-hand rule: each arrowhead points where the ball's surface moves.
 *
 * Stability: the axis is only tracked while the spin is above AXIS_TRACK_MIN_RPS (below it the
 * gizmo keeps its last orientation and fades out by alpha), it eases toward the new axis and
 * the ring's twist about the axis is parallel-transported, so it never flips or flickers.
 */
export class SpinGizmo {
  readonly group = new THREE.Group();
  private readonly ringSpin = new THREE.Group();
  private readonly rod: THREE.Mesh;
  private readonly matRod: THREE.MeshBasicMaterial;
  private readonly matRing: THREE.MeshBasicMaterial;
  private readonly geoms: THREE.BufferGeometry[] = [];
  /** current (smoothed) unit axis and twist reference (perpendicular to it) */
  readonly axis = new THREE.Vector3(0, 1, 0);
  private readonly ref = new THREE.Vector3(1, 0, 0);
  private hasAxis = false;
  private shown = false;
  private ringPhase = 0;

  constructor(unit: number, private readonly o: GizmoOptions) {
    const lime = PALETTE.lime;
    this.matRod = new THREE.MeshBasicMaterial({ color: lime, transparent: true, depthWrite: false, toneMapped: false });
    this.matRing = new THREE.MeshBasicMaterial({ color: lime, transparent: true, depthWrite: false, toneMapped: false });

    // rod: unit height cylinder spanning y∈[-0.5,0.5]; scaled in update
    const rodG = new THREE.CylinderGeometry(o.rodRadius, o.rodRadius, 1, 12, 1, false);
    this.geoms.push(rodG);
    this.rod = new THREE.Mesh(rodG, this.matRod);
    this.rod.renderOrder = 3;
    this.group.add(this.rod);

    for (let k = 0; k < 2; k++) {
      const a0 = k * Math.PI;
      const arcG = new THREE.TubeGeometry(new RingCurve(o.ringRadius, a0, ARC_LEN), 36, o.ringTube, 8, false);
      const headG = new THREE.ConeGeometry(o.ringHeadRadius, o.ringHeadLength, 16);
      headG.translate(0, o.ringHeadLength / 2, 0);
      // orient the cone (+Y) along the ring tangent at the arc's end, placed at the end point
      const ae = RING_HEAD_ANGLES[k];
      const t = ringTangent(ae), p = ringPoint(ae);
      headG.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_yAxis, new THREE.Vector3(t.x, t.y, t.z)));
      headG.translate(p.x * o.ringRadius, 0, p.z * o.ringRadius);
      this.geoms.push(arcG, headG);
      const arc = new THREE.Mesh(arcG, this.matRing);
      const head = new THREE.Mesh(headG, this.matRing);
      arc.renderOrder = 3;
      head.renderOrder = 3;
      this.ringSpin.add(arc, head);
    }
    this.group.add(this.ringSpin);
    this.group.scale.setScalar(unit);
    this.group.visible = false;
  }

  /**
   * @param w      angular velocity (rad/s, world frame; direction = spin axis)
   * @param rps    spin rate
   * @param alpha  overall opacity (0 hides); already includes the low-spin fade
   * @param dtReal real seconds (eases the axis, turns the ring)
   */
  update(w: THREE.Vector3, rps: number, alpha: number, dtReal: number): void {
    const len = w.length();
    if (len > 1e-9 && rps >= AXIS_TRACK_MIN_RPS) {
      _dir.copy(w).multiplyScalar(1 / len);
      // snap when nothing was shown (new ball) or the axis jumped (bounce / hit): no swing-over
      if (!this.hasAxis || !this.shown || this.axis.dot(_dir) < 0.3) this.axis.copy(_dir);
      else this.axis.lerp(_dir, 1 - Math.exp(-dtReal * 18)).normalize();
      this.hasAxis = true;
    }
    if (alpha < 0.01 || !this.hasAxis) {
      this.group.visible = false;
      this.shown = false;
      return;
    }
    this.group.visible = true;
    this.shown = true;

    // parallel-transport the twist reference onto the plane perpendicular to the axis
    _ref.copy(this.ref).addScaledVector(this.axis, -this.ref.dot(this.axis));
    if (_ref.lengthSq() < 1e-4) {
      _ref.set(1, 0, 0).addScaledVector(this.axis, -this.axis.x);
      if (_ref.lengthSq() < 1e-4) _ref.set(0, 0, 1).addScaledVector(this.axis, -this.axis.z);
    }
    _ref.normalize();
    this.ref.copy(_ref);
    _zb.crossVectors(_ref, this.axis); // local X × local Y = local Z
    _m4.makeBasis(_ref, this.axis, _zb);
    this.group.quaternion.setFromRotationMatrix(_m4);

    const half = axisHalfLength(rps, this.o.rodMin, this.o.rodMax);
    this.rod.scale.set(1, 2 * half, 1);
    this.matRod.opacity = alpha * 0.8;
    this.matRing.opacity = alpha;
    // ring turns about +Y (= ŵ) in the positive (right-hand) sense, i.e. with the surface
    this.ringPhase = (this.ringPhase + this.o.ringSpinRate * dtReal) % (Math.PI * 2);
    this.ringSpin.rotation.set(0, this.ringPhase, 0);
  }

  /** World-frame direction of arrowhead k (0 or 1) at the current ring phase (debug / tests). */
  headDirection(k: 0 | 1, out: THREE.Vector3): THREE.Vector3 {
    const t = ringTangent(RING_HEAD_ANGLES[k] + this.ringPhase);
    return out.set(t.x, t.y, t.z).applyQuaternion(this.group.quaternion);
  }

  /** World-frame offset direction of arrowhead k from the ball centre (debug / tests). */
  headPosition(k: 0 | 1, out: THREE.Vector3): THREE.Vector3 {
    const p = ringPoint(RING_HEAD_ANGLES[k] + this.ringPhase);
    return out.set(p.x, p.y, p.z).applyQuaternion(this.group.quaternion);
  }

  dispose(): void {
    for (const g of this.geoms) g.dispose();
    this.matRod.dispose();
    this.matRing.dispose();
  }
}

/** Simple arrow (shaft + cone) along local +Y from the origin, length set per frame. */
export class SimpleArrow {
  readonly group = new THREE.Group();
  readonly material: THREE.MeshBasicMaterial;
  private readonly shaft: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly geoms: THREE.BufferGeometry[];

  constructor(shaftRadius: number, headRadius: number, private readonly headLength: number) {
    this.material = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
    const sg = new THREE.CylinderGeometry(shaftRadius, shaftRadius, 1, 10, 1, true);
    sg.translate(0, 0.5, 0); // y ∈ [0, 1]
    const hg = new THREE.ConeGeometry(headRadius, headLength, 16);
    hg.translate(0, headLength / 2, 0);
    this.geoms = [sg, hg];
    this.shaft = new THREE.Mesh(sg, this.material);
    this.head = new THREE.Mesh(hg, this.material);
    this.shaft.renderOrder = 3;
    this.head.renderOrder = 3;
    this.group.add(this.shaft, this.head);
  }

  /** start = distance from the origin where the shaft begins, length = total to the tip. */
  set(dir: THREE.Vector3, start: number, length: number, alpha: number): void {
    const l = dir.length();
    if (alpha < 0.01 || l < 1e-9 || length <= start) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    _dir.copy(dir).multiplyScalar(1 / l);
    this.group.quaternion.setFromUnitVectors(_yAxis, _dir);
    const shaftLen = Math.max(length - start - this.headLength, 1e-4);
    this.shaft.position.set(0, start, 0);
    this.shaft.scale.set(1, shaftLen, 1);
    this.head.position.set(0, start + shaftLen, 0);
    this.material.opacity = alpha;
  }

  dispose(): void {
    for (const g of this.geoms) g.dispose();
    this.material.dispose();
  }
}
