// Stage: the table, net and the ink floor with its soft light pool and contact shadow.
// Everything is matte and drawn only from the five palette values (src/theme.ts).
import * as THREE from 'three';
import {
  NET_HALF_WIDTH,
  NET_HEIGHT,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
  TABLE_THICKNESS,
  TABLE_Y,
} from '../physics/constants';
import { PALETTE } from '../theme';

function mesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material | THREE.Material[],
  opts: { cast?: boolean; receive?: boolean } = {},
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = opts.cast ?? false;
  m.receiveShadow = opts.receive ?? false;
  return m;
}

/** Matte, non-metallic standard material in a palette colour, dithered against banding. */
function matte(color: number, roughness = 0.85): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, dithering: true });
}

// ---------------------------------------------------------------------------------------------
// Table + net
// ---------------------------------------------------------------------------------------------

export function buildTable(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'table';
  const W = TABLE_HALF_WIDTH * 2;
  const L = TABLE_HALF_LENGTH * 2;
  const T = TABLE_THICKNESS;

  // playing surface board (top face exactly at TABLE_Y)
  const topMat = matte(PALETTE.raised, 0.8);
  const edgeMat = matte(PALETTE.ink, 0.9);
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z
  const board = mesh(new THREE.BoxGeometry(W, T, L), [edgeMat, edgeMat, topMat, edgeMat, edgeMat, edgeMat], {
    cast: true,
    receive: true,
  });
  board.position.set(0, TABLE_Y - T / 2, 0);
  board.name = 'tableTop';
  g.add(board);

  // white lines, a hair above the surface + polygonOffset against z-fighting
  const lineMat = new THREE.MeshStandardMaterial({
    color: PALETTE.paper,
    roughness: 0.8,
    metalness: 0,
    dithering: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const LINE_Y = TABLE_Y + 0.0008;
  const EDGE = 0.02;
  const CENTRE = 0.004;
  const addLine = (w: number, l: number, x: number, z: number): void => {
    const geo = new THREE.PlaneGeometry(w, l);
    geo.rotateX(-Math.PI / 2);
    const m = mesh(geo, lineMat, { receive: true });
    m.position.set(x, LINE_Y, z);
    m.renderOrder = 1;
    g.add(m);
  };
  addLine(EDGE, L, TABLE_HALF_WIDTH - EDGE / 2, 0);
  addLine(EDGE, L, -TABLE_HALF_WIDTH + EDGE / 2, 0);
  // end lines span between the side lines (no overlap)
  addLine(W - 2 * EDGE, EDGE, 0, TABLE_HALF_LENGTH - EDGE / 2);
  addLine(W - 2 * EDGE, EDGE, 0, -TABLE_HALF_LENGTH + EDGE / 2);
  addLine(CENTRE, L - 2 * EDGE, 0, 0);

  // undercarriage: a recessed ink apron and four square raised legs, nothing more
  const darkMat = matte(PALETTE.ink, 0.95);
  const legMat = matte(PALETTE.raised, 0.9);
  const inset = 0.12;
  const apronH = 0.06;
  const apron = mesh(new THREE.BoxGeometry(W - 2 * inset, apronH, L - 2 * inset), darkMat, { cast: true });
  apron.position.set(0, TABLE_Y - T - apronH / 2, 0);
  g.add(apron);

  const legTop = TABLE_Y - T - apronH;
  const legGeo = new THREE.BoxGeometry(0.045, legTop, 0.045);
  const lx = TABLE_HALF_WIDTH - 0.22;
  const lz = TABLE_HALF_LENGTH - 0.35;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = mesh(legGeo, legMat, { cast: true });
      leg.position.set(sx * lx, legTop / 2, sz * lz);
      g.add(leg);
    }
  }

  g.add(buildNet());
  return g;
}

function buildNet(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'net';
  const tapeH = 0.015;
  const meshH = NET_HEIGHT - tapeH;
  const width = NET_HALF_WIDTH * 2;

  // the mesh reads as a flat veil of stone: no texture, so no moire at any distance
  const netMat = new THREE.MeshStandardMaterial({
    color: PALETTE.stone,
    roughness: 1,
    metalness: 0,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const net = mesh(new THREE.PlaneGeometry(width, meshH), netMat);
  net.position.set(0, TABLE_Y + meshH / 2, 0);
  g.add(net);

  const tape = mesh(new THREE.BoxGeometry(width, tapeH, 0.004), matte(PALETTE.paper, 0.8), { cast: true });
  tape.position.set(0, TABLE_Y + NET_HEIGHT - tapeH / 2, 0);
  g.add(tape);

  // posts + a plain clamp arm under the board edge
  const postMat = matte(PALETTE.raised, 0.85);
  const postH = NET_HEIGHT + 0.012;
  const postGeo = new THREE.BoxGeometry(0.018, postH, 0.018);
  const armLen = NET_HALF_WIDTH - TABLE_HALF_WIDTH + 0.02;
  const armGeo = new THREE.BoxGeometry(armLen, 0.02, 0.03);
  for (const sx of [-1, 1]) {
    const post = mesh(postGeo, postMat, { cast: true });
    post.position.set(sx * NET_HALF_WIDTH, TABLE_Y - 0.012 + postH / 2, 0);
    g.add(post);
    const arm = mesh(armGeo, postMat, { cast: true });
    arm.position.set(sx * (TABLE_HALF_WIDTH + armLen / 2 - 0.02), TABLE_Y - TABLE_THICKNESS / 2 - 0.004, 0);
    g.add(arm);
  }
  return g;
}

// ---------------------------------------------------------------------------------------------
// Floor
// ---------------------------------------------------------------------------------------------

const FLOOR_SIZE = 80;

/**
 * Unlit floor: ink everywhere, lifted toward raised in a soft oval pool under the table.
 * Computed per pixel (with a tiny dither) so the 20-step ink to raised ramp never bands, and
 * output without tone mapping so the far floor is exactly the ink of scene.background.
 */
function poolMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    toneMapped: false,
    depthWrite: true,
    uniforms: {
      inkColor: { value: new THREE.Color(PALETTE.ink) },
      poolColor: { value: new THREE.Color(PALETTE.raised) },
      // oval radii (x, z) in metres: table is 1.525 x 2.74
      radii: { value: new THREE.Vector2(2.4, 3.4) },
      strength: { value: 0.7 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vXZ;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vXZ = wp.xz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 inkColor;
      uniform vec3 poolColor;
      uniform vec2 radii;
      uniform float strength;
      varying vec2 vXZ;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main() {
        // gaussian falloff: no edge, no ring, reaches ink well before the fogged distance
        vec2 q = vXZ / radii;
        float k = exp(-dot(q, q) * 1.6) * strength;
        gl_FragColor = vec4(mix(inkColor, poolColor, k), 1.0);
        #include <colorspace_fragment>
        gl_FragColor.rgb += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
      }
    `,
  });
}

/** Soft oval mask (greyscale, used as alphaMap) for the contact shadow right under the table. */
function contactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    // opaque greyscale (alphaMap reads the green channel): transparent canvas pixels would
    // lose their colour to premultiplication and show as a stepped ring
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const v = Math.round(255 * Math.exp(-t * t * 4.5) * (1 - t));
      grad.addColorStop(t, `rgb(${v},${v},${v})`);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

export function buildFloor(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'floor';

  const base = new THREE.PlaneGeometry(FLOOR_SIZE, FLOOR_SIZE);
  base.rotateX(-Math.PI / 2);
  const floor = mesh(base, poolMaterial());
  floor.name = 'floorPool';
  floor.renderOrder = -2;
  g.add(floor);

  // key-light shadows (table, ball, paddles, arm) drawn in ink over the pool
  const shadowGeo = new THREE.PlaneGeometry(FLOOR_SIZE, FLOOR_SIZE);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.ShadowMaterial({
    color: PALETTE.ink,
    opacity: 0.4,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const shadows = mesh(shadowGeo, shadowMat, { receive: true });
  shadows.position.y = 0.001;
  shadows.renderOrder = -1;
  shadows.name = 'floorShadow';
  g.add(shadows);

  // ambient-occlusion style contact shadow under the table footprint
  const contactGeo = new THREE.PlaneGeometry(TABLE_HALF_WIDTH * 2 + 0.9, TABLE_HALF_LENGTH * 2 + 1.0);
  contactGeo.rotateX(-Math.PI / 2);
  const contactMat = new THREE.MeshBasicMaterial({
    color: PALETTE.ink,
    alphaMap: contactShadowTexture(),
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    toneMapped: false,
    dithering: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const contact = mesh(contactGeo, contactMat);
  contact.position.y = 0.002;
  contact.renderOrder = -1;
  contact.name = 'contactShadow';
  g.add(contact);

  return g;
}
