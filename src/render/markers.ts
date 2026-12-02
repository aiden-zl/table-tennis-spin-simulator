import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { PaddlePose, Vec3 } from '../contracts';
import { TABLE_HALF_LENGTH, TABLE_HALF_WIDTH, TABLE_Y } from '../physics/constants';
import { PALETTE } from '../theme';
import { applyPose, createPaddleMesh, disposePaddle } from './paddles';

export type PathKind = 'incoming' | 'actual' | 'ideal';

/** decals sit this far above the table top (plus polygonOffset) to avoid z-fighting */
const DECAL_LIFT = 0.0025;

/** Every marker colour, all from the palette. */
const COLORS = {
  target: PALETTE.paper,
  bounce: PALETTE.stone,
  landingIn: PALETTE.lime,
  landingOut: PALETTE.paper,
  incoming: PALETTE.stone,
  actual: PALETTE.lime,
  ideal: PALETTE.paper,
};

/** Path styles: screen-space width in px, opacity, dashed. */
const PATH_STYLE: Record<PathKind, { color: number; width: number; opacity: number; dashed: boolean }> = {
  incoming: { color: COLORS.incoming, width: 2, opacity: 0.7, dashed: true },
  actual: { color: COLORS.actual, width: 3, opacity: 1, dashed: false },
  ideal: { color: COLORS.ideal, width: 2, opacity: 0.8, dashed: true },
};

/** Paths keep points at least this far apart (m), so segment count stays reasonable. */
const PATH_MIN_STEP = 0.01;
/** Hard cap on drawn points per path. */
const PATH_MAX_POINTS = 400;

function decalMaterial(color: number, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    toneMapped: false,
  });
}

function onTable(p: Vec3): boolean {
  return Math.abs(p.x) <= TABLE_HALF_WIDTH + 1e-3 && Math.abs(p.z) <= TABLE_HALF_LENGTH + 1e-3;
}

interface PathLine {
  line: Line2;
  material: LineMaterial;
}

/** Table decals (flat discs and rings), trajectory lines and the ghost "ideal angle" paddle. */
export class Markers {
  readonly group = new THREE.Group();
  private readonly scene: THREE.Scene;
  private readonly disposables: { dispose(): void }[] = [];

  // target zone: a single flat ring
  private readonly target = new THREE.Group();

  // incoming bounce: ring + centre dot
  private readonly bounce = new THREE.Group();

  // landing: disc + ring, colour by outcome
  private readonly landing = new THREE.Group();
  private readonly landingDiscMat: THREE.MeshBasicMaterial;
  private readonly landingRingMat: THREE.MeshBasicMaterial;

  // paths
  private readonly paths: Record<PathKind, PathLine>;

  // ghost paddle
  private readonly ghost: THREE.Group;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.name = 'markers';

    const geo = <T extends THREE.BufferGeometry>(g: T): T => {
      g.rotateX(-Math.PI / 2); // lie flat, facing up
      this.disposables.push(g);
      return g;
    };
    const matReg = <T extends THREE.Material>(m: T): T => {
      this.disposables.push(m);
      return m;
    };
    const flat = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, order: number) => {
      const me = new THREE.Mesh(g, m);
      me.renderOrder = order;
      me.frustumCulled = false;
      parent.add(me);
      return me;
    };

    // Target zone: one flat paper ring at low opacity
    const targetMat = matReg(decalMaterial(COLORS.target, 0.35));
    flat(geo(new THREE.RingGeometry(0.11, 0.13, 64)), targetMat, this.target, 4);
    this.target.visible = false;

    // Incoming bounce: stone ring with a faint centre disc
    const bounceRingMat = matReg(decalMaterial(COLORS.bounce, 0.8));
    const bounceDotMat = matReg(decalMaterial(COLORS.bounce, 0.4));
    flat(geo(new THREE.RingGeometry(0.035, 0.047, 48)), bounceRingMat, this.bounce, 5);
    flat(geo(new THREE.CircleGeometry(0.02, 32)), bounceDotMat, this.bounce, 5);
    this.bounce.visible = false;

    // Landing marker for the player's return: soft disc + crisp ring
    this.landingDiscMat = matReg(decalMaterial(COLORS.landingIn, 0.25));
    this.landingRingMat = matReg(decalMaterial(COLORS.landingIn, 0.95));
    flat(geo(new THREE.CircleGeometry(0.05, 48)), this.landingDiscMat, this.landing, 6);
    flat(geo(new THREE.RingGeometry(0.05, 0.064, 48)), this.landingRingMat, this.landing, 7);
    this.landing.visible = false;

    this.group.add(this.target, this.bounce, this.landing);

    // Trajectory lines: constant screen-space width (Line2), no depth writes
    const mkPath = (kind: PathKind): PathLine => {
      const s = PATH_STYLE[kind];
      const material = matReg(
        new LineMaterial({
          color: s.color,
          linewidth: s.width,
          worldUnits: false,
          dashed: s.dashed,
          dashSize: 0.05,
          gapSize: 0.035,
          transparent: true,
          opacity: s.opacity,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      const line = new Line2(new LineGeometry(), material);
      line.frustumCulled = false;
      line.renderOrder = 8;
      line.visible = false;
      line.name = `path-${kind}`;
      this.group.add(line);
      return { line, material };
    };
    this.paths = { incoming: mkPath('incoming'), actual: mkPath('actual'), ideal: mkPath('ideal') };

    // Ghost paddle (flat translucent paper, static)
    this.ghost = createPaddleMesh({ frontColor: PALETTE.paper, backColor: PALETTE.paper, ghost: true });
    this.ghost.visible = false;
    this.group.add(this.ghost);

    scene.add(this.group);
  }

  private placeDecal(obj: THREE.Object3D, p: Vec3): void {
    const y = onTable(p) ? TABLE_Y + DECAL_LIFT : p.y + DECAL_LIFT;
    obj.position.set(p.x, y, p.z);
  }

  /** target zone on the opponent's half (where you should aim) */
  setTarget(p: Vec3 | null): void {
    if (!p) {
      this.target.visible = false;
      return;
    }
    this.placeDecal(this.target, p);
    this.target.position.y = TABLE_Y + DECAL_LIFT; // always a table decal
    this.target.visible = true;
  }

  /** ring where the incoming ball bounced on the player's side */
  setIncomingBounce(p: Vec3 | null): void {
    if (!p) {
      this.bounce.visible = false;
      return;
    }
    this.placeDecal(this.bounce, p);
    this.bounce.position.y += 0.0005; // above the target decal if they overlap
    this.bounce.visible = true;
  }

  /** landing marker for the player's return: lime when in, paper when out */
  setLanding(p: Vec3 | null, good: boolean): void {
    if (!p) {
      this.landing.visible = false;
      return;
    }
    this.placeDecal(this.landing, p);
    this.landing.position.y += 0.001;
    const c = good ? COLORS.landingIn : COLORS.landingOut;
    this.landingDiscMat.color.setHex(c);
    this.landingRingMat.color.setHex(c);
    this.landing.visible = true;
  }

  /** polyline trajectory; null hides it */
  setPath(kind: PathKind, points: Vec3[] | null): void {
    const path = this.paths[kind];
    if (!path) return;
    if (!points || points.length < 2) {
      path.line.visible = false;
      return;
    }
    // Sanitise (carry the last finite value) and drop near-duplicate points.
    const flatPts: number[] = [];
    let px = Number.isFinite(points[0].x) ? points[0].x : 0;
    let py = Number.isFinite(points[0].y) ? points[0].y : 0;
    let pz = Number.isFinite(points[0].z) ? points[0].z : 0;
    flatPts.push(px, py, pz);
    const last = points.length - 1;
    const stride = Math.max(1, Math.ceil(points.length / PATH_MAX_POINTS));
    for (let i = 1; i <= last; i++) {
      if (i !== last && i % stride !== 0) continue;
      const q = points[i];
      const x = Number.isFinite(q.x) ? q.x : px;
      const y = Number.isFinite(q.y) ? q.y : py;
      const z = Number.isFinite(q.z) ? q.z : pz;
      if (i !== last && Math.hypot(x - px, y - py, z - pz) < PATH_MIN_STEP) continue;
      flatPts.push(x, y, z);
      px = x;
      py = y;
      pz = z;
    }
    if (flatPts.length < 6) {
      path.line.visible = false;
      return;
    }
    path.line.geometry.dispose();
    const geom = new LineGeometry();
    geom.setPositions(flatPts);
    path.line.geometry = geom;
    path.line.computeLineDistances();
    path.line.visible = true;
  }

  /** translucent ghost paddle at the ideal angle; null hides */
  setGhostPaddle(pose: PaddlePose | null): void {
    if (!pose) {
      this.ghost.visible = false;
      return;
    }
    applyPose(this.ghost, pose);
    this.ghost.visible = true;
  }

  clearAll(): void {
    this.target.visible = false;
    this.bounce.visible = false;
    this.landing.visible = false;
    this.ghost.visible = false;
    (Object.keys(this.paths) as PathKind[]).forEach((k) => (this.paths[k].line.visible = false));
  }

  /** Per-frame hook kept for main.ts. Markers are static: nothing animates. */
  update(_dtReal: number): void {
    // intentionally empty
  }

  /** Remove from the scene and free GPU resources. */
  dispose(): void {
    this.scene.remove(this.group);
    (Object.keys(this.paths) as PathKind[]).forEach((k) => this.paths[k].line.geometry.dispose());
    disposePaddle(this.ghost);
    this.disposables.forEach((d) => d.dispose());
  }
}
