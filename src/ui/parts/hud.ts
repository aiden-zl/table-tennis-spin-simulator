/**
 * HUD: bottom-left the stroke row + strength, bottom-centre the two big angle readouts
 * (face, aim) straight over the scene, and the action slot above them (Hit / Next ball).
 */
import './hud.css';
import type { ControlMode, PaddleControl, RallyPhase } from '../../contracts';
import { PITCH_LIMITS, STROKES, YAW_LIMITS, type StrokeType } from '../../game/playerStroke';
import { blurAfterUse, button, clamp, h, signed } from '../components/dom';
import type { HudHandlers, HudPart } from './contracts';

/** angles within this many degrees of 0 read as "vertical" / "middle" */
const NEUTRAL_DEG = 3;

/** "+12°" / "−4°" (true minus sign for the big numerals) */
const deg = (v: number): string => `${signed(Math.round(v)).replace('-', '−')}°`;

const faceLabel = (p: number): string => (Math.abs(p) < NEUTRAL_DEG ? 'Face' : p > 0 ? 'Open face' : 'Closed face');
const aimLabel = (y: number): string => (Math.abs(y) < NEUTRAL_DEG ? 'Aim' : y > 0 ? 'Aim right' : 'Aim left');

function setText(el: HTMLElement, txt: string): void {
  if (el.textContent !== txt) el.textContent = txt;
}

interface Readout {
  el: HTMLDivElement;
  num: HTMLDivElement;
  label: HTMLDivElement;
}

function readout(): Readout {
  const label = h('div', { class: 'lbl' });
  const num = h('div', { class: 'sl-hud-num t-xl', text: '0°' });
  return { el: h('div', { class: 'sl-hud-read' }, [label, num]), num, label };
}

export class Hud implements HudPart {
  readonly el: HTMLElement;

  private readonly rows = new Map<StrokeType, HTMLButtonElement>();
  private readonly range: HTMLInputElement;
  private readonly strengthVal: HTMLSpanElement;
  private readonly face: Readout;
  private readonly aim: Readout;
  private readonly hitBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;

  private dragging = false;
  private stroke: StrokeType | null = null;
  private strengthPct = -1;

  constructor(control: PaddleControl, private readonly handlers: HudHandlers) {
    // ── bottom-left: stroke row + strength
    const list = h('div', { class: 'opt sl-hud-strokes', attrs: { role: 'group', 'aria-label': 'Stroke' } });
    for (const s of STROKES) {
      const b = h('button', { text: s.label.split(' ')[0], attrs: { type: 'button', title: `${s.label} (${s.key})` } });
      b.addEventListener('click', () => {
        if (this.stroke !== s.id) this.handlers.onControl({ stroke: s.id });
      });
      blurAfterUse(b);
      this.rows.set(s.id, b);
      list.appendChild(b);
    }

    this.range = h('input', {
      class: 'rng',
      attrs: { type: 'range', min: '0', max: '100', step: '1', 'aria-label': 'Strength' },
    });
    this.range.addEventListener('pointerdown', () => (this.dragging = true));
    const end = () => (this.dragging = false);
    this.range.addEventListener('pointerup', end);
    this.range.addEventListener('pointercancel', end);
    this.range.addEventListener('blur', end);
    this.range.addEventListener('input', () => {
      const pct = clamp(Math.round(Number(this.range.value)), 0, 100);
      this.showStrength(pct);
      this.handlers.onControl({ strength: pct / 100 });
    });
    blurAfterUse(this.range);

    this.strengthVal = h('span', { class: 'b' });
    const strength = h('div', { class: 'sl-hud-strength' }, [
      h('div', { class: 'sl-hud-row' }, [h('span', { class: 'lbl', text: 'Strength' }), this.strengthVal]),
      this.range,
    ]);

    const left = h('div', { class: 'sl-hud-left' }, [
      h('div', { class: 'lbl', text: 'Stroke' }),
      list,
      strength,
    ]);

    // ── bottom-centre: action slot above the two big readouts
    this.face = readout();
    this.aim = readout();

    this.hitBtn = button('Hit', 'btn btn-accent sl-hud-cta', () => this.handlers.onHit(), 'Hit (Space)');
    this.hitBtn.appendChild(h('span', { class: 'key', text: 'Space' }));
    this.nextBtn = button('Next ball', 'btn btn-accent sl-hud-cta', () => this.handlers.onNext(), 'Next ball (Space)');
    this.nextBtn.appendChild(h('span', { class: 'key', text: 'Space' }));
    this.hitBtn.hidden = true;
    this.nextBtn.hidden = true;
    const action = h('div', { class: 'sl-action' }, [this.hitBtn, this.nextBtn]);

    const centre = h('div', { class: 'sl-hud-centre' }, [
      action,
      h('div', { class: 'sl-hud-reads' }, [this.face.el, this.aim.el]),
    ]);

    this.el = h('div', { class: 'sl-hud' }, [left, centre]);
    this.setControl(control);
  }

  setControl(c: PaddleControl): void {
    if (c.stroke !== this.stroke) {
      this.stroke = c.stroke;
      for (const [id, b] of this.rows) {
        const on = id === c.stroke;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }

    if (!this.dragging) {
      const pct = clamp(Math.round(c.strength * 100), 0, 100);
      if (pct !== this.strengthPct) {
        this.range.value = String(pct);
        this.showStrength(pct);
      }
    }

    const p = clamp(c.pitchDeg, PITCH_LIMITS.min, PITCH_LIMITS.max);
    const y = clamp(c.yawDeg, YAW_LIMITS.min, YAW_LIMITS.max);
    setText(this.face.num, deg(p));
    setText(this.face.label, faceLabel(p));
    setText(this.aim.num, deg(y));
    setText(this.aim.label, aimLabel(y));
  }

  setPhase(phase: RallyPhase, resultOpen: boolean, _controlMode: ControlMode): void {
    const showHit = phase === 'frozen';
    const showNext = phase === 'idle' || (phase === 'result' && !resultOpen);
    if (this.hitBtn.hidden === showHit) this.hitBtn.hidden = !showHit;
    if (this.nextBtn.hidden === showNext) this.nextBtn.hidden = !showNext;
  }

  private showStrength(pct: number): void {
    this.strengthPct = pct;
    this.range.style.setProperty('--p', `${pct}%`);
    setText(this.strengthVal, `${pct}%`);
  }
}
