/**
 * Chrome: the "Spin Lab" wordmark (top-left), the top-right row (opponent mode, control mode,
 * one Menu button, status readouts), the menu sheet (settings, pause, help, reset) and the
 * toast. Flat blocks and plain text only; no animation.
 */
import './chrome.css';
import { blurAfterUse, h } from '../components/dom';
import type { CameraView } from '../../render/arena';
import { CAMERA_VIEWS, TIME_SCALES } from './contracts';
import type { ChromeHandlers, ChromePart, Settings } from './contracts';

type BoolKey = 'autoPosition' | 'autoNext' | 'showIdeal' | 'showSpinCam' | 'sound';

interface OptItem<T> {
  value: T;
  label: string;
}

const TOAST_MS = 1800;

const CAMERA_LABEL: Record<CameraView, string> = { player: 'Player', side: 'Side', opponent: 'Opponent' };

const BOOL_ROWS: { key: BoolKey; label: string }[] = [
  { key: 'autoPosition', label: 'Auto position paddle' },
  { key: 'autoNext', label: 'Auto next ball' },
  { key: 'showIdeal', label: 'Show ideal return' },
  { key: 'showSpinCam', label: 'Spin cam' },
  { key: 'sound', label: 'Sound' },
];

function textButton(text: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = h('button', { class: cls, text, attrs: { type: 'button' } });
  b.addEventListener('click', onClick);
  blurAfterUse(b);
  return b;
}

/** an `.opt` group: plain text options, the active one is a lime block */
class OptGroup<T> {
  readonly el: HTMLDivElement;
  private readonly btns: { value: T; el: HTMLButtonElement }[] = [];

  constructor(label: string, items: OptItem<T>[], onPick: (v: T) => void) {
    this.el = h('div', { class: 'opt', attrs: { role: 'group', 'aria-label': label } });
    for (const it of items) {
      const b = h('button', { text: it.label, attrs: { type: 'button', 'aria-pressed': 'false' } });
      b.addEventListener('click', () => {
        this.set(it.value);
        onPick(it.value);
      });
      blurAfterUse(b);
      this.btns.push({ value: it.value, el: b });
      this.el.appendChild(b);
    }
  }

  set(v: T): void {
    for (const b of this.btns) {
      const on = b.value === v;
      b.el.classList.toggle('on', on);
      b.el.setAttribute('aria-pressed', String(on));
    }
  }
}

/** a full-width row: label on the left, ON (lime) / OFF (stone) on the right */
class OnOffRow {
  readonly el: HTMLButtonElement;
  private readonly state: HTMLSpanElement;
  private value = false;

  constructor(label: string, onChange: (v: boolean) => void) {
    this.state = h('span', { class: 'sl-chrome-state' });
    this.el = h('button', { class: 'sl-chrome-row', attrs: { type: 'button', role: 'switch' } }, [
      h('span', { text: label }),
      this.state,
    ]);
    this.el.addEventListener('click', () => {
      this.set(!this.value);
      onChange(this.value);
    });
    blurAfterUse(this.el);
  }

  set(v: boolean): void {
    this.value = v;
    this.state.textContent = v ? 'On' : 'Off';
    this.state.classList.toggle('c-lime', v);
    this.state.classList.toggle('c-stone', !v);
    this.el.setAttribute('aria-checked', String(v));
  }
}

export class Chrome implements ChromePart {
  readonly el: HTMLElement;
  private settings: Settings;
  private paused = false;
  private readonly opponent: OptGroup<Settings['opponentMode']>;
  private readonly control: OptGroup<Settings['controlMode']>;
  private readonly assist: OptGroup<Settings['assist']>;
  private readonly speed: OptGroup<number>;
  private readonly camera: OptGroup<CameraView>;
  private readonly bools = new Map<BoolKey, OnOffRow>();
  private readonly setBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly sheet: HTMLDivElement;
  private readonly speedOut: HTMLSpanElement;
  private readonly pausedOut: HTMLSpanElement;
  private readonly status: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(settings: Settings, private readonly handlers: ChromeHandlers) {
    this.settings = { ...settings };
    const emit = (p: Partial<Settings>) => this.handlers.onSettings(p);

    const wordmark = h('div', { class: 'sl-chrome-mark t-m b', text: 'Spin Lab' });

    this.opponent = new OptGroup('Opponent', [
      { value: 'custom', label: 'Custom' },
      { value: 'bot', label: 'Bot' },
    ], (v) => emit({ opponentMode: v }));
    this.control = new OptGroup('Control mode', [
      { value: 'realtime', label: 'Real-time' },
      { value: 'freeze', label: 'Freeze' },
    ], (v) => emit({ controlMode: v }));

    this.setBtn = textButton('Menu', 'btn', () => this.toggleSheet());
    this.setBtn.setAttribute('aria-expanded', 'false');
    this.pauseBtn = textButton('Pause', 'btn', () => this.handlers.onTogglePause());
    const helpBtn = textButton('Controls', 'btn', () => this.handlers.onHelp());

    // settings sheet
    this.assist = new OptGroup('Assist', [
      { value: 'full', label: 'Full' },
      { value: 'wind', label: 'Wind' },
      { value: 'ball', label: 'Ball' },
    ], (v) => emit({ assist: v }));
    this.speed = new OptGroup('Speed', TIME_SCALES.map((t) => ({ value: t as number, label: `${t}×` })),
      (v) => emit({ timeScale: v }));
    this.camera = new OptGroup('Camera', CAMERA_VIEWS.map((c) => ({ value: c, label: CAMERA_LABEL[c] })),
      (v) => emit({ camera: v }));

    const field = (label: string, ctl: HTMLElement) =>
      h('div', { class: 'sl-chrome-field' }, [h('div', { class: 'lbl', text: label }), ctl]);

    const rows = h('div', { class: 'sl-chrome-rows' });
    for (const r of BOOL_ROWS) {
      const row = new OnOffRow(r.label, (v) => emit({ [r.key]: v } as Partial<Settings>));
      this.bools.set(r.key, row);
      rows.appendChild(row.el);
    }
    const reset = textButton('Reset stats', 'btn', () => this.handlers.onResetStats());

    this.sheet = h('div', {
      class: 'sl-chrome-sheet blk-raised',
      attrs: { role: 'dialog', 'aria-label': 'Settings', id: 'sl-chrome-sheet' },
    }, [
      field('Assist', this.assist.el),
      field('Speed', this.speed.el),
      field('Camera', this.camera.el),
      rows,
      h('div', { class: 'sl-chrome-acts' }, [this.pauseBtn, helpBtn, reset]),
    ]);
    this.sheet.hidden = true;
    this.setBtn.setAttribute('aria-controls', 'sl-chrome-sheet');

    this.speedOut = h('span', { class: 'sl-chrome-out c-lime b' });
    this.pausedOut = h('span', { class: 'sl-chrome-out c-lime b', text: 'Paused' });
    this.status = h('div', { class: 'sl-chrome-status', attrs: { 'aria-live': 'polite' } }, [this.speedOut, this.pausedOut]);
    const status = this.status;

    const setWrap = h('div', { class: 'sl-chrome-setwrap' }, [this.setBtn, this.sheet]);
    const nav = h('nav', { class: 'sl-chrome-nav t-s', attrs: { 'aria-label': 'Spin Lab' } }, [
      status,
      this.opponent.el,
      this.control.el,
      setWrap,
    ]);

    this.toastEl = h('div', { class: 'sl-chrome-toast t-s', attrs: { role: 'status', 'aria-live': 'polite' } });
    this.toastEl.hidden = true;

    this.el = h('div', { class: 'sl-chrome' }, [wordmark, nav, this.toastEl]);

    document.addEventListener('pointerdown', (e) => {
      if (this.sheet.hidden) return;
      const t = e.target as Node | null;
      if (t && (this.sheet.contains(t) || this.setBtn.contains(t))) return;
      this.closeSheet();
    }, true);

    this.render();
  }

  setSettings(s: Settings): void {
    this.settings = { ...s };
    this.render();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.renderStatus();
  }

  toast(msg: string): void {
    this.toastEl.textContent = msg;
    this.toastEl.hidden = false;
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastEl.hidden = true;
      this.toastTimer = null;
    }, TOAST_MS);
  }

  closeSheet(): void {
    if (this.sheet.hidden) return;
    this.sheet.hidden = true;
    this.setBtn.setAttribute('aria-expanded', 'false');
  }

  private toggleSheet(): void {
    if (!this.sheet.hidden) {
      this.closeSheet();
      return;
    }
    this.sheet.hidden = false;
    this.setBtn.setAttribute('aria-expanded', 'true');
  }

  private render(): void {
    const s = this.settings;
    this.opponent.set(s.opponentMode);
    this.control.set(s.controlMode);
    this.assist.set(s.assist);
    this.speed.set(s.timeScale);
    this.camera.set(s.camera);
    for (const [k, row] of this.bools) row.set(s[k]);
    this.renderStatus();
  }

  private renderStatus(): void {
    const t = this.settings.timeScale;
    this.speedOut.textContent = `${t}×`;
    this.speedOut.hidden = t === 1;
    this.pausedOut.hidden = !this.paused;
    this.pauseBtn.textContent = this.paused ? 'Resume' : 'Pause';
    this.status.hidden = t === 1 && !this.paused;
  }
}
