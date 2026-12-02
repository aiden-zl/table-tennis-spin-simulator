/**
 * Ball rendering + spin visualisations (owned by agent "ballviz").
 *
 *  - BallView: the 40 mm paper ball with an ink seam stripe + logo, its orientation integrated
 *    from the TRUE angular velocity (× spinVisualScale), blob shadow, lime rotation ring +
 *    axis rod, paper airflow "wind" streaks, paper curve (Magnus) arrow and a thin paper trail.
 *  - SpinInspector: close-up "spin cam" on flat ink, same orientation quaternion and encoding.
 *
 * Two-colour encoding (no colour legend needed): spin TYPE is read from shape and direction.
 *  - lime ring arrowheads: which way the surface moves, around the true axis (lime rod);
 *  - paper arrow: which way the ball will curve (topspin down, backspin up, side left/right);
 *  - ink marks on the ball: the true rotation itself (visible at every assist level).
 * SPIN_COLORS / SPIN_COLOR_LEGEND are re-exported from ./ballviz/math for API compatibility.
 */
import * as THREE from 'three';
import { prewarmRender } from './prewarm';
import type { AssistLevel, BallState } from '../contracts';
import { BALL_RADIUS, FLOOR_Y, G, TABLE_Y } from '../physics/constants';
import { onTable } from '../physics/ball';
import {
  airflow,
  flowParams,
  integrateOrientation,
  liftAccel,
  newFlowParams,
  smoothstep,
  spinFade,
  type MutVec3,
  type QuatLike,
} from './ballviz/math';
import { PALETTE } from '../theme';
import { SimpleArrow, SpinGizmo, makeBallTexture, makeBlobTexture, type GizmoOptions } from './ballviz/assets';
import { RibbonBatch } from './ballviz/ribbons';

export { SPIN_COLORS, SPIN_COLOR_LEGEND, classifySpin, spinColor } from './ballviz/math';
export type { SpinColorKey } from './ballviz/math';

export interface BallViewOptions {
  assist: AssistLevel;
  visible: boolean;
  /** visual rotation rate = true spin * spinVisualScale (true spin aliases at 60 fps) */
  spinVisualScale: number;
  /** show the motion trail */
  showTrail: boolean;
  /** show spin arrows/wind even when assist is lower (e.g. after the spin is revealed) */
  forceReveal?: boolean;
}

/** Which assist layers are on for the given options. */
export function assistLayers(opts: Pick<BallViewOptions, 'assist' | 'forceReveal'>): {
  /** rotation ring + axis rod + curve arrow */
  arrows: boolean;
  wind: boolean;
  /** kept for API compatibility: the trail is plain paper at every level now */
  tintTrail: boolean;
  /** the ink marking on the ball (always on: it is the ball itself) */
  marking: boolean;
} {
  const level: AssistLevel = opts.forceReveal ? 'full' : opts.assist;
  return {
    arrows: level === 'full',
    wind: level === 'full' || level === 'wind',
    tintTrail: false,
    marking: true,
  };
}

// ───────────────────────────── tuning

const TRAIL_SECONDS = 0.35;
const TRAIL_MAX = 72;
const TRAIL_WIDTH = 0.012;
const TRAIL_ALPHA = 0.42;

const WIND_N = 44;
const WIND_PTS = 10;
/** flow sphere radius (the streaks go around this, a bit outside the ball) */
const WIND_A = BALL_RADIUS * 1.6;
const WIND_S0 = -0.13; // upstream spawn distance along the airflow (m)
const WIND_S1 = 0.18; // downstream end
const WIND_RHO = 0.075; // spawn disc radius
const WIND_STEP = 0.0065; // streak segment length
const WIND_SPEED = 0.3; // visual streak speed (m/s of real time) at ~10 m/s ball speed
const WIND_HEAD_W = 0.009;
const WIND_TAIL_W = 0.003;
/** peak opacity of the paper wind streaks */
const WIND_ALPHA = 0.32;

const GIZMO_WORLD: GizmoOptions = {
  rodMin: 1.6,
  rodMax: 2.6,
  rodRadius: 0.12,
  ringRadius: 2.2,
  ringTube: 0.13,
  ringHeadRadius: 0.67,
  ringHeadLength: 1.5,
  ringSpinRate: 2.5,
};

/** palette colours in linear space (for vertex colours) */
const PAPER_LIN = new THREE.Color(PALETTE.paper);

const _v = new THREE.Vector3();
const _vd = new THREE.Vector3();
const _flow: MutVec3 = { x: 0, y: 0, z: 0 };

const finiteVec = (p: { x: number; y: number; z: number }) =>
  Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

/**
 * Opacity of the curve arrow: solid whenever the spin actually bends the flight (a real share
 * of the spin is perpendicular to the velocity), independent of how slow the ball is, so it
 * reads as a bold cue. Pure corkscrew (no bend) hides it.
 */
function curveVisibility(w: BallState['w'], v: BallState['v']): number {
  const wm = Math.hypot(w.x, w.y, w.z), vm = Math.hypot(v.x, v.y, v.z);
  if (wm < 1e-9 || vm < 1e-9) return 0;
  const cx = w.y * v.z - w.z * v.y, cy = w.z * v.x - w.x * v.z, cz = w.x * v.y - w.y * v.x;
  const perp = Math.hypot(cx, cy, cz) / (wm * vm);
  return smoothstep(0.15, 0.45, perp) * smoothstep(0.3, 1.2, vm);
}

/** Apply the world-frame spin to a THREE.Quaternion: q' = exp(0.5 w dt) ⊗ q. */
const _q: QuatLike = { x: 0, y: 0, z: 0, w: 1 };
function integrateThreeQuat(q: THREE.Quaternion, w: BallState['w'], dt: number): void {
  _q.x = q.x; _q.y = q.y; _q.z = q.z; _q.w = q.w;
  integrateOrientation(_q, w, dt);
  q.set(_q.x, _q.y, _q.z, _q.w);
}

export class BallView {
  /** current visual orientation (shared with the SpinInspector so both rotate identically) */
  readonly orientation = new THREE.Quaternion();

  private readonly scene: THREE.Scene;
  private readonly root = new THREE.Group();
  private readonly ballMesh: THREE.Mesh;
  private readonly ballGeo: THREE.SphereGeometry;
  private readonly ballMat: THREE.MeshStandardMaterial;
  private readonly ballTex: THREE.Texture;
  private readonly shadowMesh: THREE.Mesh;
  private readonly shadowGeo: THREE.PlaneGeometry;
  private readonly shadowMat: THREE.MeshBasicMaterial;
  private readonly shadowTex: THREE.Texture;
  /** follows the ball position, world-aligned (no rotation): gizmo, magnus arrow, wind */
  private readonly follow = new THREE.Group();
  private readonly gizmo: SpinGizmo;
  private readonly magnus: SimpleArrow;
  private readonly wind: RibbonBatch;
  private readonly trail: RibbonBatch;

  private readonly camWorld = new THREE.Vector3(0, 1.6, 3.2);
  private arrowsAlpha = 0;
  private windAlpha = 0;

  // wind particle heads (ball-relative, world axes)
  private readonly wx = new Float32Array(WIND_N);
  private readonly wy = new Float32Array(WIND_N);
  private readonly wz = new Float32Array(WIND_N);
  private readonly wAge = new Float32Array(WIND_N);
  private windPrimed = false;
  private readonly flow = newFlowParams();

  // trail ring (oldest first)
  private readonly tPos = new Float32Array(TRAIL_MAX * 3);
  private readonly tTime = new Float64Array(TRAIL_MAX);
  private tCount = 0;
  private simClock = 0;
  private readonly lastPos = new THREE.Vector3();
  private hasLast = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.ballTex = makeBallTexture();
    this.ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 40, 24);
    this.ballMat = new THREE.MeshStandardMaterial({ map: this.ballTex, roughness: 0.72, metalness: 0 });
    this.ballMesh = new THREE.Mesh(this.ballGeo, this.ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.name = 'ball';
    this.ballMesh.onBeforeRender = (_r, _s, camera) => {
      this.camWorld.setFromMatrixPosition(camera.matrixWorld);
    };

    this.shadowTex = makeBlobTexture();
    this.shadowGeo = new THREE.PlaneGeometry(1, 1);
    this.shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.5,
      color: PALETTE.ink,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.shadowMesh = new THREE.Mesh(this.shadowGeo, this.shadowMat);
    this.shadowMesh.renderOrder = 1;
    this.shadowMesh.name = 'ballBlobShadow';

    this.gizmo = new SpinGizmo(BALL_RADIUS, GIZMO_WORLD);
    this.magnus = new SimpleArrow(0.0036, 0.0095, 0.022);
    this.magnus.material.color.setHex(PALETTE.paper);
    this.magnus.material.depthTest = false;
    this.wind = new RibbonBatch(WIND_N, WIND_PTS);
    this.wind.mesh.renderOrder = 2;
    this.trail = new RibbonBatch(1, TRAIL_MAX + 1);
    this.trail.mesh.renderOrder = 2;

    this.follow.add(this.gizmo.group, this.magnus.group, this.wind.mesh);
    this.root.add(this.ballMesh, this.shadowMesh, this.follow, this.trail.mesh);
    this.root.name = 'BallView';
    scene.add(this.root);
  }

  /** simDt = simulated seconds advanced this frame (0 when paused/frozen) */
  update(ball: BallState, simDt: number, dtReal: number, opts: BallViewOptions): void {
    const dt = Math.min(Math.max(dtReal, 0), 0.1);
    const p = ball.p, v = ball.v, w = ball.w;
    const valid = finiteVec(p) && finiteVec(v) && finiteVec(w);

    // 1) orientation: TRUE angular velocity × simulated time × visual scale (world frame)
    if (valid && simDt > 0 && opts.spinVisualScale !== 0) {
      integrateThreeQuat(this.orientation, w, simDt * opts.spinVisualScale);
    }

    if (!opts.visible || !valid) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;

    // teleport detection (new shot, reset) → restart trail & wind
    if (this.hasLast && this.lastPos.distanceToSquared(_v.set(p.x, p.y, p.z)) > 0.5 * 0.5) {
      this.resetTrail();
      this.windPrimed = false;
    }
    this.lastPos.set(p.x, p.y, p.z);
    this.hasLast = true;
    this.simClock += Math.max(simDt, 0);

    this.ballMesh.position.set(p.x, p.y, p.z);
    this.ballMesh.quaternion.copy(this.orientation);
    this.follow.position.set(p.x, p.y, p.z);

    this.updateShadow(p);

    // 2) spin quantities
    const wMag = Math.hypot(w.x, w.y, w.z);
    const rps = wMag / (2 * Math.PI);
    const fade = spinFade(rps);

    // assist layers ease in/out only when the game state (assist level / reveal) changes
    const layers = assistLayers(opts);
    const ease = 1 - Math.exp(-dt * 8);
    this.arrowsAlpha += ((layers.arrows ? 1 : 0) - this.arrowsAlpha) * ease;
    this.windAlpha += ((layers.wind ? 1 : 0) - this.windAlpha) * ease;

    // 3) lime rotation ring + axis rod (fades out below ~1.5 rps instead of flipping)
    const ga = this.arrowsAlpha * fade;
    _v.set(w.x, w.y, w.z);
    this.gizmo.update(_v, rps, ga, dt);

    // 4) paper curve arrow along w × v (the Magnus lift = where the ball bends)
    const lift = liftAccel(w, v);
    _v.set(w.y * v.z - w.z * v.y, w.z * v.x - w.x * v.z, w.x * v.y - w.y * v.x);
    const k = Math.min(lift / (1.5 * G), 1);
    // bold solid secondary cue: down for topspin (dips), up for backspin (floats), sideways for
    // side. Drawn without depth test so the table never swallows the downward topspin arrow.
    this.magnus.set(_v, BALL_RADIUS * 1.2, BALL_RADIUS * (4.2 + 1.6 * k), ga * curveVisibility(w, v));

    // 5) wind
    const speed = Math.hypot(v.x, v.y, v.z);
    const windVis = this.windAlpha * smoothstep(0.3, 1.5, speed);
    if (windVis > 0.01) {
      this.wind.mesh.visible = true;
      this.updateWind(ball, dt, windVis, fade, speed);
    } else {
      this.wind.mesh.visible = false;
      if (this.windAlpha < 0.01) this.windPrimed = false;
    }

    // 6) trail
    if (opts.showTrail) {
      this.trail.mesh.visible = true;
      this.updateTrail(p);
    } else {
      this.trail.mesh.visible = false;
    }
  }

  private updateShadow(p: BallState['p']): void {
    const overTable = onTable(p.x, p.z) && p.y >= TABLE_Y;
    const surf = overTable ? TABLE_Y : FLOOR_Y;
    const h = Math.max(p.y - BALL_RADIUS - surf, 0);
    const size = BALL_RADIUS * 2.2 + h * 0.12;
    this.shadowMesh.position.set(p.x, surf + 0.0015, p.z);
    this.shadowMesh.scale.set(size, 1, size);
    this.shadowMat.opacity = 0.55 / (1 + h * 5);
  }

  private spawnWind(i: number, prime: boolean): void {
    const f = this.flow;
    // perpendicular basis of the airflow direction U
    let ex = 0, ey = 1, ez = 0;
    if (Math.abs(f.uy) > 0.9) { ex = 1; ey = 0; }
    // e1 = normalize(e - (e·U)U), e2 = U × e1
    const d = ex * f.ux + ey * f.uy + ez * f.uz;
    let e1x = ex - d * f.ux, e1y = ey - d * f.uy, e1z = ez - d * f.uz;
    const l = Math.hypot(e1x, e1y, e1z) || 1;
    e1x /= l; e1y /= l; e1z /= l;
    const e2x = f.uy * e1z - f.uz * e1y;
    const e2y = f.uz * e1x - f.ux * e1z;
    const e2z = f.ux * e1y - f.uy * e1x;
    const rho = WIND_RHO * Math.sqrt(0.03 + 0.97 * Math.random());
    const th = Math.random() * Math.PI * 2;
    const c = Math.cos(th) * rho, s = Math.sin(th) * rho;
    const along = prime ? WIND_S0 + Math.random() * (WIND_S1 - WIND_S0) : WIND_S0 - Math.random() * 0.02;
    this.wx[i] = f.ux * along + e1x * c + e2x * s;
    this.wy[i] = f.uy * along + e1y * c + e2y * s;
    this.wz[i] = f.uz * along + e1z * c + e2z * s;
    this.wAge[i] = 0;
  }

  private updateWind(ball: BallState, dt: number, vis: number, fade: number, speed: number): void {
    const f = flowParams(ball.w, ball.v, WIND_A, this.flow);
    if (!this.windPrimed) {
      for (let i = 0; i < WIND_N; i++) this.spawnWind(i, true);
      this.windPrimed = true;
    }
    const adv = dt * WIND_SPEED * Math.min(Math.max(speed / 10, 0.6), 1.5);
    const subs = Math.max(1, Math.ceil(adv / 0.006));
    const h = adv / subs;
    const a = WIND_A;
    const minR = a * 1.04;
    // camera relative to the ball (ribbon positions are ball-relative)
    const cx = this.camWorld.x - ball.p.x, cy = this.camWorld.y - ball.p.y, cz = this.camWorld.z - ball.p.z;
    const cl = Math.hypot(cx, cy, cz) || 1;
    const vx = cx / cl, vy = cy / cl, vz = cz / cl;
    const r = PAPER_LIN.r, g = PAPER_LIN.g, b = PAPER_LIN.b;
    const base = WIND_ALPHA * vis * (0.45 + 0.55 * fade);
    const pts = this.wind.pts, wid = this.wind.widths, alp = this.wind.alphas;

    for (let i = 0; i < WIND_N; i++) {
      let x = this.wx[i], y = this.wy[i], z = this.wz[i];
      for (let s = 0; s < subs; s++) {
        airflow(_flow, x, y, z, f);
        x += _flow.x * h; y += _flow.y * h; z += _flow.z * h;
        const rr = Math.hypot(x, y, z);
        if (rr < minR && rr > 1e-9) { const k = minR / rr; x *= k; y *= k; z *= k; }
      }
      this.wAge[i] += dt;
      const along = x * f.ux + y * f.uy + z * f.uz;
      const px = x - f.ux * along, py = y - f.uy * along, pz = z - f.uz * along;
      const perp = Math.hypot(px, py, pz);
      if (along > WIND_S1 || along < WIND_S0 - 0.05 || perp > WIND_RHO * 2 || this.wAge[i] > 3) {
        this.spawnWind(i, false);
        x = this.wx[i]; y = this.wy[i]; z = this.wz[i];
      } else {
        this.wx[i] = x; this.wy[i] = y; this.wz[i] = z;
      }
      const headAlong = x * f.ux + y * f.uy + z * f.uz;
      const region =
        smoothstep(WIND_S0, WIND_S0 + 0.045, headAlong) * (1 - smoothstep(WIND_S1 - 0.07, WIND_S1, headAlong));
      const ageIn = smoothstep(0, 0.25, this.wAge[i]);
      // backward streamline from the head = the streak
      let qx = x, qy = y, qz = z;
      for (let k = 0; k < WIND_PTS; k++) {
        pts[k * 3] = qx; pts[k * 3 + 1] = qy; pts[k * 3 + 2] = qz;
        const t = k / (WIND_PTS - 1);
        wid[k] = WIND_HEAD_W + (WIND_TAIL_W - WIND_HEAD_W) * t;
        // don't let streaks between the camera and the ball cover it
        const dv = qx * vx + qy * vy + qz * vz;
        let occ = 1;
        if (dv > 0) {
          const ox = qx - vx * dv, oy = qy - vy * dv, oz = qz - vz * dv;
          occ = 0.15 + 0.85 * smoothstep(BALL_RADIUS * 1.0, BALL_RADIUS * 1.9, Math.hypot(ox, oy, oz));
        }
        alp[k] = base * region * ageIn * Math.pow(1 - t, 1.2) * occ;
        airflow(_flow, qx, qy, qz, f);
        const ul = Math.hypot(_flow.x, _flow.y, _flow.z);
        if (ul > 1e-9) {
          const step = (WIND_STEP * Math.min(Math.max(ul, 0.35), 1.4)) / ul;
          qx -= _flow.x * step; qy -= _flow.y * step; qz -= _flow.z * step;
          const rr = Math.hypot(qx, qy, qz);
          if (rr < minR && rr > 1e-9) { const kk = minR / rr; qx *= kk; qy *= kk; qz *= kk; }
        }
      }
      this.wind.writeStrip(i, WIND_PTS, r, g, b, cx, cy, cz);
    }
    this.wind.commit();
  }

  private updateTrail(p: BallState['p']): void {
    const T = this.simClock;
    // append a sample when the ball has moved
    const n = this.tCount;
    const lastI = (n - 1) * 3;
    const moved =
      n === 0 ||
      (Math.hypot(p.x - this.tPos[lastI], p.y - this.tPos[lastI + 1], p.z - this.tPos[lastI + 2]) > 0.002 &&
        T - this.tTime[n - 1] >= TRAIL_SECONDS / (TRAIL_MAX - 2));
    if (moved) {
      if (n === TRAIL_MAX) {
        this.tPos.copyWithin(0, 3);
        this.tTime.copyWithin(0, 1);
        this.tCount--;
      }
      const j = this.tCount;
      this.tPos[j * 3] = p.x; this.tPos[j * 3 + 1] = p.y; this.tPos[j * 3 + 2] = p.z;
      this.tTime[j] = T;
      this.tCount++;
    }
    // drop expired samples (keep the newest)
    let drop = 0;
    while (drop < this.tCount - 1 && T - this.tTime[drop] > TRAIL_SECONDS) drop++;
    if (drop > 0) {
      this.tPos.copyWithin(0, drop * 3, this.tCount * 3);
      this.tTime.copyWithin(0, drop, this.tCount);
      this.tCount -= drop;
    }
    // build ribbon: samples (oldest → newest) + current position
    const pts = this.trail.pts, wid = this.trail.widths, alp = this.trail.alphas;
    let m = 0;
    for (let i = 0; i < this.tCount; i++, m++) {
      pts[m * 3] = this.tPos[i * 3]; pts[m * 3 + 1] = this.tPos[i * 3 + 1]; pts[m * 3 + 2] = this.tPos[i * 3 + 2];
      const age = Math.min((T - this.tTime[i]) / TRAIL_SECONDS, 1);
      const life = 1 - age;
      // thin taper to a point, alpha fades smoothly to fully transparent at the oldest sample
      wid[m] = TRAIL_WIDTH * (0.2 + 0.8 * life);
      alp[m] = TRAIL_ALPHA * life * life;
    }
    pts[m * 3] = p.x; pts[m * 3 + 1] = p.y; pts[m * 3 + 2] = p.z;
    wid[m] = TRAIL_WIDTH; alp[m] = TRAIL_ALPHA; m++;
    // the segment touching the ball is hidden by the ball itself; no special case needed
    this.trail.writeStrip(0, m, PAPER_LIN.r, PAPER_LIN.g, PAPER_LIN.b, this.camWorld.x, this.camWorld.y, this.camWorld.z);
    this.trail.commit();
  }

  /** age (sim seconds) of the oldest trail sample, for tests/debug */
  trailSpan(): number {
    return this.tCount > 0 ? this.simClock - this.tTime[0] : 0;
  }

  /**
   * What the spin visuals currently show (world frame, debug / tests): the ring axis (rod),
   * the direction of arrowhead 0 at the current ring phase and of the curve arrow, and their
   * opacities. Writes into the given vectors (no allocation).
   */
  spinGlyph(axis: THREE.Vector3, head: THREE.Vector3, headPos: THREE.Vector3, curve: THREE.Vector3): {
    ringVisible: boolean;
    curveVisible: boolean;
  } {
    axis.copy(this.gizmo.axis);
    this.gizmo.headDirection(0, head);
    this.gizmo.headPosition(0, headPos);
    curve.set(0, 1, 0).applyQuaternion(this.magnus.group.quaternion);
    return { ringVisible: this.gizmo.group.visible, curveVisible: this.magnus.group.visible };
  }

  resetTrail(): void {
    this.tCount = 0;
    this.trail.clear();
    this.trail.commit();
  }

  dispose(): void {
    this.scene.remove(this.root);
    this.ballGeo.dispose();
    this.ballMat.dispose();
    this.ballTex.dispose();
    this.shadowGeo.dispose();
    this.shadowMat.dispose();
    this.shadowTex.dispose();
    this.gizmo.dispose();
    this.magnus.dispose();
    this.wind.dispose();
    this.trail.dispose();
  }
}

// ───────────────────────────── Spin inspector

const GIZMO_CLOSE: GizmoOptions = {
  rodMin: 1.35,
  rodMax: 1.75,
  rodRadius: 0.045,
  ringRadius: 1.42,
  ringTube: 0.05,
  ringHeadRadius: 0.22,
  ringHeadLength: 0.5,
  ringSpinRate: 2.5,
};

/**
 * Close-up "spin cam" in its own small canvas on flat ink: big paper ball with the same
 * orientation, lime ring + rod around the true axis, paper curve arrow, and a faint stone
 * arrow for the flight direction (so the curve can be read against the travel without a legend).
 */
export class SpinInspector {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly ball: THREE.Mesh;
  private readonly ballGeo: THREE.SphereGeometry;
  private readonly ballMat: THREE.MeshStandardMaterial;
  private readonly ballTex: THREE.Texture;
  private readonly gizmo: SpinGizmo;
  private readonly velArrow: SimpleArrow;
  private readonly curveArrow: SimpleArrow;
  private readonly resizeObs: ResizeObserver | null = null;
  private visible = true;
  private arrowsAlpha = 0;
  private width = 0;
  private height = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    try {
      this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      this.renderer = null; // no WebGL: the inspector simply stays blank
    }
    if (this.renderer) {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setClearColor(PALETTE.ink, 1);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      const el = this.renderer.domElement;
      el.style.display = 'block';
      el.style.width = '100%';
      el.style.height = '100%';
      container.appendChild(el);
    }
    // Player's side of the table, but from an angle: 38° to the right (azimuth) and 18° up, so
    // the ring of pure top/back spin (axis = x) shows as an open ellipse instead of edge-on.
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    const elev = 18 * (Math.PI / 180);
    const azim = 38 * (Math.PI / 180);
    const dist = 8.6;
    this.camera.position.set(
      Math.sin(azim) * Math.cos(elev) * dist,
      Math.sin(elev) * dist,
      Math.cos(azim) * Math.cos(elev) * dist,
    );
    this.camera.lookAt(0, 0, 0);

    this.scene.add(new THREE.HemisphereLight(0xffffff, PALETTE.stone, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(2, 4, 5);
    this.scene.add(key);

    this.ballTex = makeBallTexture();
    this.ballGeo = new THREE.SphereGeometry(1, 48, 32);
    this.ballMat = new THREE.MeshStandardMaterial({ map: this.ballTex, roughness: 0.72, metalness: 0 });
    this.ball = new THREE.Mesh(this.ballGeo, this.ballMat);
    this.scene.add(this.ball);

    this.gizmo = new SpinGizmo(1, GIZMO_CLOSE);
    this.scene.add(this.gizmo.group);
    this.velArrow = new SimpleArrow(0.025, 0.085, 0.2);
    this.velArrow.material.color.setHex(PALETTE.stone);
    this.scene.add(this.velArrow.group);
    this.curveArrow = new SimpleArrow(0.075, 0.21, 0.46);
    this.curveArrow.material.color.setHex(PALETTE.paper);
    // drawn over the ball: for a descending topspin ball the lift points down AND away from the
    // camera, which would otherwise hide most of it behind the ball
    this.curveArrow.material.depthTest = false;
    this.curveArrow.group.renderOrder = 4;
    this.scene.add(this.curveArrow.group);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.resize());
      this.resizeObs.observe(container);
    }
    this.resize();
  }

  private resize(): void {
    if (!this.renderer) return;
    const w = Math.max(1, Math.floor(this.container.clientWidth || 220));
    const h = Math.max(1, Math.floor(this.container.clientHeight || 220));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // keep the whole gizmo in view in narrow boxes
    const baseFov = 32;
    this.camera.fov = w < h ? (2 * Math.atan(Math.tan((baseFov * Math.PI) / 360) * (h / w)) * 180) / Math.PI : baseFov;
    this.camera.updateProjectionMatrix();
  }

  /** draw once with every part visible so the first spinning ball doesn't compile shaders */
  prewarm(): void {
    if (!this.renderer) return;
    if (this.container.clientWidth !== this.width || this.container.clientHeight !== this.height) this.resize();
    prewarmRender(this.renderer, this.scene, this.camera);
  }

  update(ball: BallState, orientation: THREE.Quaternion, dtReal: number, opts: BallViewOptions): void {
    if (!this.renderer || !this.visible) return;
    const dt = Math.min(Math.max(dtReal, 0), 0.1);
    if (this.container.clientWidth !== this.width || this.container.clientHeight !== this.height) this.resize();
    const w = ball.w, v = ball.v;
    const valid = finiteVec(w) && finiteVec(v);
    this.ball.visible = opts.visible;
    this.ball.quaternion.copy(orientation);

    const rps = valid ? Math.hypot(w.x, w.y, w.z) / (2 * Math.PI) : 0;
    const fade = spinFade(rps);
    const layers = assistLayers(opts);
    this.arrowsAlpha += ((layers.arrows ? 1 : 0) - this.arrowsAlpha) * (1 - Math.exp(-dt * 8));
    const a = opts.visible && valid ? this.arrowsAlpha * fade : 0;
    if (valid) _v.set(w.x, w.y, w.z);
    else _v.set(0, 0, 0);
    this.gizmo.update(_v, rps, a, dt);

    const speed = valid ? Math.hypot(v.x, v.y, v.z) : 0;
    if (valid) _v.set(v.x, v.y, v.z);
    this.velArrow.set(_v, 1.08, 1.9, opts.visible && valid ? 0.55 * smoothstep(0.2, 1, speed) : 0);

    // curve arrow along w × v (the bend). Half of its component along the line of sight is
    // removed so a "down and away" topspin bend still reads clearly as DOWN in the close-up.
    const lift = valid ? liftAccel(w, v) : 0;
    if (valid) _v.set(w.y * v.z - w.z * v.y, w.z * v.x - w.x * v.z, w.x * v.y - w.y * v.x);
    const vlen = _v.length();
    if (vlen > 1e-9) {
      _v.multiplyScalar(1 / vlen);
      _vd.copy(this.camera.position).normalize();
      _v.addScaledVector(_vd, -0.5 * _v.dot(_vd));
    }
    const k = Math.min(lift / (1.5 * G), 1);
    this.curveArrow.set(_v, 1.22, 2.2 + 0.2 * k, valid ? a * curveVisibility(w, v) : 0);

    this.renderer.render(this.scene, this.camera);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    if (this.renderer) this.renderer.domElement.style.visibility = v ? 'visible' : 'hidden';
  }

  dispose(): void {
    this.resizeObs?.disconnect();
    this.gizmo.dispose();
    this.velArrow.dispose();
    this.curveArrow.dispose();
    this.ballGeo.dispose();
    this.ballMat.dispose();
    this.ballTex.dispose();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
    }
  }
}
