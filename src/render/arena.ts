// Arena: renderer, camera rig, lights and the stage: a lit table floating in an ink void.
import * as THREE from 'three';
import { TABLE_Y } from '../physics/constants';
import { PALETTE } from '../theme';
import { buildFloor, buildTable } from './stage';

export type CameraView = 'player' | 'side' | 'opponent';

export interface ArenaHandle {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  /** cut the camera to a preset view (always instant; `instant` kept for API compatibility) */
  setView(view: CameraView, instant?: boolean): void;
  getView(): CameraView;
  /** call every frame with REAL (unscaled) seconds */
  update(dtReal: number): void;
  render(): void;
  /** world point on the vertical plane z = planeZ under the given client (mouse) coords, or null */
  projectToPlane(clientX: number, clientY: number, planeZ: number): { x: number; y: number } | null;
  dispose(): void;
}

export interface CameraPreset {
  position: THREE.Vector3;
  lookAt: THREE.Vector3;
  fov: number;
}

/** Camera presets (world coords). Exported so other modules can reason about framing. */
export const CAMERA_PRESETS: Record<CameraView, CameraPreset> = {
  // Mid-court: eye ~3 m behind the player's end line, slightly elevated, looking down the
  // table. +x is screen-right. Framed so every contact point (z up to 1.72) stays above the
  // bottom HUD, even at 1280x720.
  player: { position: new THREE.Vector3(0, 1.72, 4.35), lookAt: new THREE.Vector3(0, 0.7, -0.3), fov: 46 },
  // From the player's right (+x) side: whole flight arc, opponent on screen-right, player on screen-left.
  side: { position: new THREE.Vector3(3.9, 1.4, -0.2), lookAt: new THREE.Vector3(0, 0.95, -0.2), fov: 48 },
  // Mid-table (player's half, slightly right) looking at the opponent's contact zone.
  opponent: { position: new THREE.Vector3(0.7, 1.28, 0.25), lookAt: new THREE.Vector3(-0.05, 0.95, -1.75), fov: 50 },
};

/** Below this aspect ratio (portrait-ish) the camera backs off so the framing still fits. */
const MIN_COMFORT_ASPECT = 1.25;
/**
 * Max camera back-off factor per view on narrow viewports, so the table stays a readable size:
 * side x <= 5.3, player z <= -0.3 + 4.65 * 1.2 = 5.28.
 */
const MAX_BACKOFF: Record<CameraView, number> = { player: 1.2, side: 1.35, opponent: 1.4 };
const MAX_FOV = 78;
const DEG2RAD = Math.PI / 180;

/** Key light shadow frustum half-size (m): covers the table, both players and their paddles. */
export const SHADOW_HALF_EXTENT = 3.4;


/** Radial ink vignette over the canvas (static, never animates, never takes input). */
function createVignette(): HTMLDivElement {
  const ink = PALETTE.ink;
  const rgb = `${(ink >> 16) & 0xff},${(ink >> 8) & 0xff},${ink & 0xff}`;
  const v = document.createElement('div');
  v.className = 'arena-vignette';
  v.setAttribute('aria-hidden', 'true');
  const st = v.style;
  st.position = 'absolute';
  st.inset = '0';
  st.pointerEvents = 'none';
  st.background = `radial-gradient(ellipse 75% 75% at 50% 48%, rgba(${rgb},0) 45%, rgba(${rgb},0.55) 100%)`;
  return v;
}

// ---------------------------------------------------------------------------------------------
// createArena
// ---------------------------------------------------------------------------------------------

/** Build the whole environment (renderer, camera, lights, table, net, floor) inside `container`. */
export function createArena(container: HTMLElement): ArenaHandle {
  // --- renderer ---
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // Neutral keeps albedos below ~0.8 untouched, so palette colours render as themselves and
  // lime stays vivid; paper sits just under white.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(PALETTE.ink, 1);
  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.touchAction = 'none';
  container.appendChild(canvas);

  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  const vignette = createVignette();
  container.appendChild(vignette);

  // --- scene: one lit object in an ink void ---
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.ink);
  scene.fog = new THREE.Fog(PALETTE.ink, 9, 22);
  scene.add(buildFloor());
  scene.add(buildTable());

  // --- lights ---
  // low fill so shadowed sides keep some form (ground bounce in ink, sky in paper)
  const hemi = new THREE.HemisphereLight(0xffffff, PALETTE.ink, 0.9);
  scene.add(hemi);
  // key: high above, a little toward the player, so the table shadow sits right under it
  const key = new THREE.DirectionalLight(0xffffff, 2.9);
  key.name = 'keyLight';
  key.position.set(0.4, 7, 1.6);
  key.target.position.set(0, TABLE_Y, -0.1);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const sc = key.shadow.camera;
  sc.left = -SHADOW_HALF_EXTENT;
  sc.right = SHADOW_HALF_EXTENT;
  sc.top = SHADOW_HALF_EXTENT;
  sc.bottom = -SHADOW_HALF_EXTENT;
  sc.near = 2;
  sc.far = 11;
  sc.updateProjectionMatrix();
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.015;
  scene.add(key, key.target);

  // --- camera ---
  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 120);
  camera.up.set(0, 1, 0);

  let currentView: CameraView = 'player';
  const curPos = new THREE.Vector3();
  const curLook = new THREE.Vector3();

  /** Preset adjusted for the current aspect (backs off on narrow viewports). */
  const presetFor = (view: CameraView, outPos: THREE.Vector3, outLook: THREE.Vector3): number => {
    const p = CAMERA_PRESETS[view];
    outLook.copy(p.lookAt);
    outPos.copy(p.position);
    const aspect = camera.aspect;
    if (aspect > 0 && aspect < MIN_COMFORT_ASPECT) {
      // keep roughly the same horizontal coverage: back off (limited) and widen the FOV for
      // the remainder.
      const f = MIN_COMFORT_ASPECT / aspect;
      const k = Math.min(MAX_BACKOFF[view], Math.pow(f, 0.6));
      outPos.sub(outLook).multiplyScalar(k).add(outLook);
      const halfTan = (Math.tan((p.fov * DEG2RAD) / 2) * f) / k;
      return Math.min(MAX_FOV, (2 * Math.atan(halfTan)) / DEG2RAD);
    }
    return p.fov;
  };

  /** Cut straight to a view: no easing, the camera never glides. */
  const snapTo = (view: CameraView): void => {
    const fov = presetFor(view, curPos, curLook);
    camera.position.copy(curPos);
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.lookAt(curLook);
    camera.updateMatrixWorld();
  };

  // --- sizing ---
  let lastW = 0;
  let lastH = 0;
  let useWindowSize = false;
  const resize = (): void => {
    let w = container.clientWidth;
    let h = container.clientHeight;
    if (useWindowSize || w === 0 || h === 0) {
      // container has no definite size: track the window instead (sticky, so a later
      // height:auto layout pass can't lock the aspect to a stale value)
      useWindowSize = true;
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    w = Math.max(1, w);
    h = Math.max(1, h);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    if (w === lastW && h === lastH) return;
    lastW = w;
    lastH = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    snapTo(currentView); // re-frame for the new aspect
  };
  resize();
  snapTo('player');

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => resize());
    ro.observe(container);
  }
  window.addEventListener('resize', resize);

  // --- per-frame ---
  const setView = (view: CameraView, _instant = false): void => {
    currentView = view;
    snapTo(view);
  };

  // The stage is static: nothing to animate, nothing allocated per frame.
  const update = (_dtReal: number): void => {};

  const render = (): void => {
    renderer.render(scene, camera);
  };

  // --- picking ---
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const hit = new THREE.Vector3();
  const projectToPlane = (clientX: number, clientY: number, planeZ: number): { x: number; y: number } | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    plane.set(plane.normal.set(0, 0, 1), -planeZ); // z - planeZ = 0
    const r = raycaster.ray.intersectPlane(plane, hit);
    if (!r) return null;
    return { x: hit.x, y: hit.y };
  };

  // --- cleanup ---
  const dispose = (): void => {
    ro?.disconnect();
    window.removeEventListener('resize', resize);
    const textures = new Set<THREE.Texture>();
    const materials = new Set<THREE.Material>();
    const geometries = new Set<THREE.BufferGeometry>();
    scene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) geometries.add(m.geometry);
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((x) => materials.add(x));
    });
    materials.forEach((mat) => {
      for (const v of Object.values(mat as unknown as Record<string, unknown>)) {
        if (v instanceof THREE.Texture) textures.add(v);
      }
      mat.dispose();
    });
    geometries.forEach((g) => g.dispose());
    textures.forEach((t) => t.dispose());
    key.shadow.map?.dispose();
    renderer.dispose();
    if (canvas.parentElement) canvas.parentElement.removeChild(canvas);
    if (vignette.parentElement) vignette.parentElement.removeChild(vignette);
  };

  return {
    scene,
    camera,
    renderer,
    setView,
    getView: () => currentView,
    update,
    render,
    projectToPlane,
    dispose,
  };
}
