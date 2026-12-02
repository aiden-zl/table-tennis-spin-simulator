/**
 * Custom-mode left column: a preset dropdown, then an "Adjust shot" toggle that reveals
 * Serve / Rally, pace, three spin ranges (top/back, side as the receiver sees it, corkscrew),
 * the flat landing-spot picker and "opponent hits from". Every edit emits a sanitised spec
 * through handlers.onSpec.
 */
import './customPanel.css';
import type { Pace, ShotKind, ShotPreset, ShotSpec } from '../../contracts';
import { blurAfterUse, clamp, h } from '../components/dom';
import type { CustomPanelHandlers, CustomPanelPart } from './contracts';
import { FlatPlacement } from './placement';

const copySpec = (s: ShotSpec): ShotSpec => ({
  kind: s.kind,
  pace: s.pace,
  spin: { topspin: s.spin.topspin, sidespin: s.spin.sidespin, corkscrew: s.spin.corkscrew },
  target: { x: s.target.x, z: s.target.z },
  fromX: s.fromX,
});

const fmtTop = (v: number): string => {
  const r = Math.round(v);
  return r === 0 ? '0' : `${Math.abs(r)} ${r > 0 ? 'top' : 'back'}`;
};
const fmtSide = (v: number): string => {
  const r = Math.round(v);
  return r === 0 ? '0' : `${Math.abs(r)} ${r > 0 ? 'right' : 'left'}`;
};
const fmtCork = (v: number): string => {
  const r = Math.round(v);
  return r === 0 ? '0' : `${r > 0 ? '+' : '-'}${Math.abs(r)}`;
};
const fmtFrom = (v: number): string =>
  Math.abs(v) < 0.025 ? 'Middle' : `${Math.abs(v).toFixed(2)} m ${v > 0 ? 'right' : 'left'}`;

/** One range with a single label row (name left in stone, value right in paper bold). */
class Range {
  readonly el: HTMLDivElement;
  readonly input: HTMLInputElement;
  private readonly valueEl: HTMLSpanElement;
  private dragging = false;

  constructor(
    label: string,
    private readonly min: number,
    private readonly max: number,
    step: number,
    value: number,
    private readonly format: (v: number) => string,
    private readonly bipolar: boolean,
    onInput: (v: number) => void,
  ) {
    this.input = h('input', {
      class: 'rng',
      attrs: { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label },
    });
    this.valueEl = h('span', { class: 'b' });
    this.el = h('div', { class: 'slc-rng' }, [
      h('div', { class: 'slc-row' }, [h('span', { class: 'lbl', text: label }), this.valueEl]),
      this.input,
    ]);
    this.input.addEventListener('pointerdown', () => (this.dragging = true));
    const end = () => (this.dragging = false);
    this.input.addEventListener('pointerup', end);
    this.input.addEventListener('pointercancel', end);
    this.input.addEventListener('blur', end);
    this.input.addEventListener('input', () => {
      const v = Number(this.input.value);
      this.paint(v);
      onInput(v);
    });
    blurAfterUse(this.input);
    this.set(value, true);
  }

  /** programmatic update; skipped while the user drags this range */
  set(v: number, force = false): void {
    if (this.dragging && !force) return;
    const c = clamp(v, this.min, this.max);
    if (Number(this.input.value) !== c) this.input.value = String(c);
    this.paint(Number(this.input.value));
  }

  private paint(v: number): void {
    const f = (v - this.min) / (this.max - this.min);
    this.input.style.setProperty('--p', `${(f * 100).toFixed(2)}%`);
    // the thumb (12px wide) travels from 6px to 100% - 6px: the fill ends at its centre.
    // Bipolar ranges fill from the centre out. One hard-stop gradient, raised track + lime fill.
    const at = (frac: number) => `calc(6px + (100% - 12px) * ${frac.toFixed(4)})`;
    const a = this.bipolar ? Math.min(f, 0.5) : 0;
    const b = this.bipolar ? Math.max(f, 0.5) : f;
    const start = this.bipolar ? at(a) : '0%';
    this.input.style.background =
      `linear-gradient(to right, var(--raised) ${start}, var(--lime) ${start}, var(--lime) ${at(b)}, var(--raised) ${at(b)}) 0 50% / 100% 4px no-repeat`;
    const txt = this.format(v);
    if (this.valueEl.textContent !== txt) this.valueEl.textContent = txt;
  }
}

/** Option group with an optional single stone label above. */
class Opt<T extends string> {
  readonly el: HTMLDivElement;
  private readonly buttons = new Map<T, HTMLButtonElement>();
  private current: T;

  constructor(label: string, options: [T, string][], value: T, onPick: (v: T) => void) {
    const group = h('div', { class: 'opt', attrs: { role: 'group', 'aria-label': label } });
    for (const [v, text] of options) {
      const b = h('button', { text, attrs: { type: 'button' } });
      b.addEventListener('click', () => {
        if (this.current === v) return;
        this.set(v);
        onPick(v);
      });
      blurAfterUse(b);
      this.buttons.set(v, b);
      group.appendChild(b);
    }
    this.current = value;
    this.el = h('div', { class: 'slc-optwrap' }, [h('div', { class: 'lbl', text: label }), group]);
    this.set(value);
  }

  set(v: T): void {
    this.current = v;
    for (const [val, b] of this.buttons) {
      const on = val === v;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
}

/**
 * Preset dropdown: a full-width button showing the current preset (or "Custom shot" after an
 * edit) and a solid list under it. Opens and closes instantly; closes on pick, outside click
 * and Escape. Arrow keys move inside the open list without reaching the game.
 */
class PresetMenu {
  readonly el: HTMLDivElement;
  private readonly trigger: HTMLButtonElement;
  private readonly label: HTMLSpanElement;
  private readonly list: HTMLDivElement;
  private readonly items = new Map<string, HTMLButtonElement>();
  private readonly order: HTMLButtonElement[] = [];

  constructor(private readonly presets: ShotPreset[], onPick: (p: ShotPreset) => void) {
    this.label = h('span', { class: 'slc-menu-label' });
    this.trigger = h('button', {
      class: 'slc-menu-btn',
      attrs: { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' },
    }, [this.label, h('span', { class: 'slc-menu-chev', text: '\u25BE', attrs: { 'aria-hidden': 'true' } })]);
    this.list = h('div', { class: 'slc-menu-list', attrs: { role: 'listbox', 'aria-label': 'Presets' } });
    for (const p of presets) {
      const b = h('button', {
        class: 'slc-preset',
        text: p.name,
        title: p.description,
        attrs: { type: 'button', role: 'option' },
      });
      b.addEventListener('click', () => {
        this.close();
        onPick(p);
      });
      blurAfterUse(b);
      this.items.set(p.id, b);
      this.order.push(b);
      this.list.appendChild(b);
    }
    this.list.hidden = true;
    this.trigger.addEventListener('click', (e) => {
      if (this.isOpen()) this.close();
      else this.open((e as MouseEvent).detail === 0);
    });
    blurAfterUse(this.trigger);

    // keys inside the open list stay out of the game (its listener is on window)
    this.el = h('div', { class: 'slc-menu' }, [this.trigger, this.list]);
    this.el.addEventListener('keydown', (e) => {
      if (!this.isOpen()) return;
      const i = this.order.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') {
        this.close();
        this.trigger.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const d = e.key === 'ArrowDown' ? 1 : -1;
        const n = this.order.length;
        this.order[i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n].focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (i >= 0) this.order[i].click();
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.isOpen() && !this.el.contains(e.target as Node)) this.close();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen()) this.close();
    });
  }

  isOpen(): boolean {
    return !this.list.hidden;
  }

  private open(focusFirst: boolean): void {
    this.list.hidden = false;
    this.trigger.setAttribute('aria-expanded', 'true');
    if (focusFirst) (this.list.querySelector('.on') as HTMLButtonElement | null ?? this.order[0])?.focus();
  }

  close(): void {
    if (!this.isOpen()) return;
    this.list.hidden = true;
    this.trigger.setAttribute('aria-expanded', 'false');
  }

  set(activeId: string | null): void {
    const p = this.presets.find((x) => x.id === activeId);
    const txt = p ? p.name : 'Custom shot';
    if (this.label.textContent !== txt) this.label.textContent = txt;
    for (const [id, b] of this.items) {
      const on = id === activeId;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    }
  }
}

export class CustomPanel implements CustomPanelPart {
  readonly el: HTMLElement;
  private spec: ShotSpec;
  private activeId: string | null = null;
  private readonly menu: PresetMenu;
  private readonly presets: ShotPreset[];
  private readonly adjustBtn: HTMLButtonElement;
  private readonly shapeView: HTMLDivElement;
  private readonly kind: Opt<ShotKind>;
  private readonly pace: Opt<Pace>;
  private readonly top: Range;
  private readonly side: Range;
  private readonly cork: Range;
  private readonly from: Range;
  private readonly picker: FlatPlacement;

  constructor(
    spec: ShotSpec,
    presets: ShotPreset[],
    private readonly sanitize: (s: ShotSpec) => ShotSpec,
    private readonly handlers: CustomPanelHandlers,
  ) {
    this.spec = copySpec(spec);
    this.presets = presets;
    this.activeId = this.matchPreset(this.spec);

    this.menu = new PresetMenu(presets, (p) => this.pickPreset(p));

    this.kind = new Opt<ShotKind>('Shot', [['serve', 'Serve'], ['rally', 'Rally']], this.spec.kind,
      (v) => this.edit((s) => (s.kind = v)));
    this.pace = new Opt<Pace>('Pace', [['slow', 'Slow'], ['medium', 'Med'], ['fast', 'Fast']], this.spec.pace,
      (v) => this.edit((s) => (s.pace = v)));

    this.top = new Range('Top / back', -60, 60, 1, this.spec.spin.topspin, fmtTop, true,
      (v) => this.edit((s) => (s.spin.topspin = v)));
    // receiver's view: + = curves to the receiver's right = LEFT of travel, so SpinSpec.sidespin = -value
    this.side = new Range('Side', -60, 60, 1, -this.spec.spin.sidespin, fmtSide, true,
      (v) => this.edit((s) => (s.spin.sidespin = v === 0 ? 0 : -v)));
    this.cork = new Range('Corkscrew', -40, 40, 1, this.spec.spin.corkscrew, fmtCork, true,
      (v) => this.edit((s) => (s.spin.corkscrew = v)));

    this.picker = new FlatPlacement(this.spec.target, (t) => this.edit((s) => (s.target = { x: t.x, z: t.z })));
    this.from = new Range('Opponent hits from', -0.6, 0.6, 0.05, this.spec.fromX, fmtFrom, true,
      (v) => this.edit((s) => (s.fromX = v)));

    this.shapeView = h('div', { class: 'slc-shape' }, [
      h('div', { class: 'slc-two' }, [this.kind.el, this.pace.el]),
      h('div', { class: 'slc-sec' }, [this.top.el, this.side.el, this.cork.el]),
      h('div', { class: 'slc-sec' }, [
        h('div', { class: 'slc-optwrap' }, [h('div', { class: 'lbl', text: 'Landing spot' }), this.picker.el]),
        this.from.el,
      ]),
    ]);
    this.shapeView.hidden = true;

    this.adjustBtn = h('button', { class: 'btn-quiet slc-adjust', attrs: { type: 'button', 'aria-expanded': 'false' } });
    this.adjustBtn.addEventListener('click', () => this.setAdjust(this.shapeView.hidden));
    blurAfterUse(this.adjustBtn);

    this.el = h('div', { class: 'sl-custom' }, [
      h('div', { class: 'lbl', text: 'Opponent shot' }),
      this.menu.el,
      this.adjustBtn,
      this.shapeView,
    ]);
    this.setAdjust(false);
    this.menu.set(this.activeId);
  }

  private setAdjust(open: boolean): void {
    this.shapeView.hidden = !open;
    this.adjustBtn.textContent = open ? 'Hide adjustments' : 'Adjust shot';
    this.adjustBtn.setAttribute('aria-expanded', String(open));
    if (open) this.menu.close();
  }

  /** the preset whose (sanitised) spec equals this one, so the dropdown names it */
  private matchPreset(spec: ShotSpec): string | null {
    const key = JSON.stringify(copySpec(spec));
    for (const p of this.presets) {
      let ps: ShotSpec;
      try {
        ps = this.sanitize(copySpec(p.spec));
      } catch {
        ps = p.spec;
      }
      if (JSON.stringify(copySpec(ps)) === key || JSON.stringify(copySpec(p.spec)) === key) return p.id;
    }
    return null;
  }

  setSpec(spec: ShotSpec, activePresetId: string | null): void {
    this.spec = copySpec(spec);
    this.activeId = activePresetId ?? this.matchPreset(this.spec);
    this.kind.set(spec.kind);
    this.pace.set(spec.pace);
    this.top.set(spec.spin.topspin);
    this.side.set(-spec.spin.sidespin);
    this.cork.set(spec.spin.corkscrew);
    this.from.set(spec.fromX);
    if (!this.picker.isDragging()) this.picker.set(spec.target);
    this.menu.set(this.activeId);
  }

  setVisible(v: boolean): void {
    this.el.style.display = v ? '' : 'none';
    if (!v) this.menu.close();
  }

  private pickPreset(p: ShotPreset): void {
    this.activeId = p.id;
    this.emit(copySpec(p.spec), p.id);
    this.setSpec(this.spec, p.id);
  }

  private edit(mut: (s: ShotSpec) => void): void {
    const next = copySpec(this.spec);
    mut(next);
    this.activeId = null;
    this.emit(next, null);
    this.menu.set(null);
  }

  private emit(raw: ShotSpec, presetId: string | null): void {
    let s: ShotSpec;
    try {
      s = this.sanitize(raw);
    } catch {
      s = raw;
    }
    this.spec = copySpec(s);
    this.handlers.onSpec(copySpec(s), presetId);
  }
}
