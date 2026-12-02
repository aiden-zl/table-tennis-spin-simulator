/**
 * Spin Lab DOM overlay: composes the UI parts (chrome, HUD, custom panel, result panel,
 * overlays) on one root. The root is pointer-events:none so the 3D canvas keeps the mouse;
 * only the parts' interactive blocks take the pointer. Design rules: DESIGN.md.
 */
import './theme.css';
import type { PaddleControl, RallyPhase, RallyResult, ShotPlan, ShotPreset, ShotSpec, StatsSnapshot } from '../contracts';
import type { CameraView } from '../render/arena';
import { Chrome } from './parts/chrome';
import { CAMERA_VIEWS, TIME_SCALES, type Settings } from './parts/contracts';
import { CustomPanel } from './parts/customPanel';
import { Hud } from './parts/hud';
import { Overlays } from './parts/overlays';
import { ResultPanel } from './parts/resultPanel';

export type { Settings } from './parts/contracts';
export { CAMERA_VIEWS, TIME_SCALES } from './parts/contracts';

export interface UICallbacks {
  /** user pressed "Next ball" / Space when idle or after a result */
  onNextBall(): void;
  /** freeze mode: user pressed "Hit" */
  onResume(): void;
  onTogglePause(): void;
  onSettingsChange(settings: Settings): void;
  /** custom mode: the edited spec (already sanitised) */
  onCustomSpecChange(spec: ShotSpec): void;
  /** the user changed paddle control through the on-screen controls */
  onControlChange(control: PaddleControl): void;
  onResetStats(): void;
  /** replay the same ball again (same plan) */
  onRepeatBall(): void;
}

export interface UIInit {
  settings: Settings;
  customSpec: ShotSpec;
  presets: ShotPreset[];
  control: PaddleControl;
  sanitize(spec: ShotSpec): ShotSpec;
}

const CAMERA_LABEL: Record<CameraView, string> = { player: 'Player', side: 'Side', opponent: 'Opponent' };
const WELCOME_KEY = 'spinlab.welcomed.v1';

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: ignore */
  }
}

export class UI {
  private settings: Settings;
  private control: PaddleControl;
  private phase: RallyPhase = 'idle';
  private lastPlan: ShotPlan | null = null;
  private lastReveal = false;

  private readonly chrome: Chrome;
  private readonly hud: Hud;
  private readonly custom: CustomPanel;
  private readonly result: ResultPanel;
  private readonly overlays: Overlays;

  constructor(
    private readonly root: HTMLElement,
    private readonly init: UIInit,
    private readonly cb: UICallbacks,
  ) {
    this.settings = { ...init.settings };
    this.control = { ...init.control };
    root.classList.add('sl-root');
    root.dataset.phase = this.phase;
    root.replaceChildren();

    this.chrome = new Chrome(this.settings, {
      onSettings: (partial) => {
        const modeChange = partial.opponentMode !== undefined && partial.opponentMode !== this.settings.opponentMode;
        this.setSettings(partial, true);
        if (modeChange) this.toast(partial.opponentMode === 'bot' ? 'Bot mode: read the spin' : 'Custom mode');
      },
      onTogglePause: () => cb.onTogglePause(),
      onHelp: () => this.toggleHelp(),
      onResetStats: () => cb.onResetStats(),
    });
    this.hud = new Hud(this.control, {
      onControl: (partial) => {
        this.control = { ...this.control, ...partial };
        this.hud.setControl(this.control);
        cb.onControlChange({ ...this.control });
      },
      onHit: () => cb.onResume(),
      onNext: () => cb.onNextBall(),
    });
    this.custom = new CustomPanel(init.customSpec, init.presets, (s) => this.safeSanitize(s), {
      onSpec: (spec, presetId) => {
        this.custom.setSpec(spec, presetId);
        cb.onCustomSpecChange(spec);
      },
    });
    this.result = new ResultPanel({
      onNext: () => cb.onNextBall(),
      onRepeat: () => cb.onRepeatBall(),
      onOpenChange: (open) => {
        root.classList.toggle('result-open', open);
        this.refreshAction();
      },
    });
    this.overlays = new Overlays({ onWelcomeDone: () => writeStorage(WELCOME_KEY, '1') });

    // order = stacking: scene readouts first, full-screen layers last
    root.append(this.custom.el, this.result.el, this.hud.el, this.chrome.el, this.overlays.el);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.chrome.closeSheet();
    });

    this.applySettingsView();
    this.refreshAction();
    this.showShotInfo(null, false);
    if (readStorage(WELCOME_KEY) !== '1') this.overlays.openWelcome();
  }

  // ═════════════════════════════ public API (used by main.ts)

  setControl(control: PaddleControl): void {
    this.control = { ...control };
    this.hud.setControl(this.control);
  }

  setPhase(phase: RallyPhase): void {
    if (phase === this.phase) return;
    this.phase = phase;
    this.root.dataset.phase = phase;
    this.refreshAction();
  }

  setPaused(paused: boolean): void {
    this.chrome.setPaused(paused);
    this.root.classList.toggle('sl-paused', paused);
  }

  /** shot banner; revealSpin=false in bot mode until the player has hit */
  showShotInfo(plan: ShotPlan | null, revealSpin: boolean): void {
    this.lastPlan = plan;
    this.lastReveal = revealSpin;
    this.overlays.showShotInfo(plan, revealSpin, this.settings.opponentMode);
  }

  showResult(result: RallyResult, plan: ShotPlan): void {
    this.result.showResult(result, plan);
  }

  isResultOpen(): boolean {
    return this.result.isOpen();
  }

  hideResult(): void {
    this.result.hideResult();
  }

  setStats(stats: StatsSnapshot): void {
    this.result.setStats(stats);
  }

  toast(msg: string): void {
    this.chrome.toast(msg);
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  spinCamContainer(): HTMLElement {
    return this.result.spinCamContainer();
  }

  /** Update settings from outside (e.g. keyboard). emit=true also calls onSettingsChange. */
  setSettings(partial: Partial<Settings>, emit = false): void {
    this.settings = { ...this.settings, ...partial };
    this.applySettingsView();
    if (emit) this.cb.onSettingsChange(this.getSettings());
  }

  /** T key: cycle 1, 0.5, 0.25, 0.1 */
  cycleTimeScale(): number {
    const i = TIME_SCALES.findIndex((s) => Math.abs(s - this.settings.timeScale) < 1e-6);
    const next = TIME_SCALES[(i + 1) % TIME_SCALES.length];
    this.setSettings({ timeScale: next }, true);
    this.toast(next === 1 ? 'Normal speed' : `Slow motion ${next}×`);
    return next;
  }

  /** C key: cycle the camera view */
  cycleCamera(): CameraView {
    const i = CAMERA_VIEWS.indexOf(this.settings.camera);
    const next = CAMERA_VIEWS[(i + 1) % CAMERA_VIEWS.length];
    this.setSettings({ camera: next }, true);
    this.toast(`${CAMERA_LABEL[next]} view`);
    return next;
  }

  /** V key: spin cam on / off */
  toggleSpinCam(): boolean {
    const v = !this.settings.showSpinCam;
    this.setSettings({ showSpinCam: v }, true);
    this.toast(v ? 'Spin cam on' : 'Spin cam off');
    return v;
  }

  toggleHelp(force?: boolean): void {
    this.chrome.closeSheet();
    this.overlays.toggleHelp(force);
  }

  /** close help and the welcome gate (closing the gate counts as seen) */
  closeOverlays(): void {
    if (this.overlays.isOpen()) writeStorage(WELCOME_KEY, '1');
    this.overlays.closeAll();
  }

  isHelpOpen(): boolean {
    return this.overlays.isOpen();
  }

  setCustomSpec(spec: ShotSpec): void {
    this.custom.setSpec(this.safeSanitize(spec), null);
  }

  // ═════════════════════════════ internals

  private applySettingsView(): void {
    const s = this.settings;
    this.chrome.setSettings(s);
    this.custom.setVisible(s.opponentMode === 'custom');
    this.result.setSpinCamVisible(s.showSpinCam);
    this.root.dataset.opponent = s.opponentMode;
    this.root.dataset.control = s.controlMode;
    this.refreshAction();
    // the mode changes how the banner reads
    this.overlays.showShotInfo(this.lastPlan, this.lastReveal, s.opponentMode);
  }

  private refreshAction(): void {
    this.hud.setPhase(this.phase, this.result.isOpen(), this.settings.controlMode);
  }

  private safeSanitize(spec: ShotSpec): ShotSpec {
    const copy: ShotSpec = { ...spec, spin: { ...spec.spin }, target: { ...spec.target } };
    try {
      const s = this.init.sanitize(copy);
      return { ...s, spin: { ...s.spin }, target: { ...s.target } };
    } catch {
      return copy;
    }
  }
}
