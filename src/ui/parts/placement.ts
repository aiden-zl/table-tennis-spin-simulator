/**
 * Flat landing-spot picker: a raised rectangle in the proportions of the player's half
 * (1.525 m wide, 1.37 m long, net at the TOP, player's end line at the BOTTOM), one paper
 * centre line, the clickable target zone and a lime square marker. +x is the player's right.
 * Plain divs only, no SVG.
 */
import { clamp, h } from '../components/dom';

const HALF_W = 0.7625; // table half width (m)
const LEN = 1.37; // half length (m)
/** legal target range, legal bounce-target box on the player half */
export const TARGET_X = { min: -0.65, max: 0.65 };
export const TARGET_Z = { min: 0.25, max: 1.25 };

const pctX = (x: number): number => ((x + HALF_W) / (HALF_W * 2)) * 100;
const pctZ = (z: number): number => (z / LEN) * 100;

export interface Target {
  x: number;
  z: number;
}

export class FlatPlacement {
  readonly el: HTMLDivElement;
  private readonly zone: HTMLDivElement;
  private readonly marker: HTMLDivElement;
  private dragging = false;

  constructor(target: Target, private readonly onPick: (t: Target) => void) {
    const centre = h('div', { class: 'slp-centre' });
    this.zone = h('div', { class: 'slp-zone' });
    this.zone.style.left = `${pctX(TARGET_X.min)}%`;
    this.zone.style.width = `${pctX(TARGET_X.max) - pctX(TARGET_X.min)}%`;
    this.zone.style.top = `${pctZ(TARGET_Z.min)}%`;
    this.zone.style.height = `${pctZ(TARGET_Z.max) - pctZ(TARGET_Z.min)}%`;
    this.marker = h('div', { class: 'slp-marker' });
    this.el = h('div', {
      class: 'slp',
      attrs: { role: 'img', 'aria-label': 'Landing spot on your half, net at the top' },
    }, [this.zone, centre, this.marker]);

    const pick = (e: PointerEvent) => {
      const r = this.el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      const fx = (e.clientX - r.left) / r.width;
      const fz = (e.clientY - r.top) / r.height;
      const x = clamp(fx * HALF_W * 2 - HALF_W, TARGET_X.min, TARGET_X.max);
      const z = clamp(fz * LEN, TARGET_Z.min, TARGET_Z.max);
      const t = { x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 };
      this.set(t);
      this.onPick(t);
    };
    this.el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.dragging = true;
      try { this.el.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      pick(e);
    });
    this.el.addEventListener('pointermove', (e) => { if (this.dragging) pick(e); });
    const end = () => (this.dragging = false);
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
    this.el.addEventListener('lostpointercapture', end);
    this.set(target);
  }

  /** true while the user drags the marker (external updates should wait) */
  isDragging(): boolean {
    return this.dragging;
  }

  set(t: Target): void {
    const x = clamp(t.x, TARGET_X.min, TARGET_X.max);
    const z = clamp(t.z, TARGET_Z.min, TARGET_Z.max);
    this.marker.style.left = `${pctX(x)}%`;
    this.marker.style.top = `${pctZ(z)}%`;
  }
}
