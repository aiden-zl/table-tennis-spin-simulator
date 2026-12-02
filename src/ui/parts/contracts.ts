/**
 * Interfaces of the UI parts. ui.ts composes them; each part owns ONE file in src/ui/parts/
 * plus ONE stylesheet next to it (imported by that file). Parts never touch each other's DOM.
 * Every part: `readonly el: HTMLElement` is the part's root, appended to .sl-root by ui.ts.
 * Root elements that take the mouse set pointer-events:auto on themselves (via .blk etc.);
 * everything else stays pointer-events:none so the canvas keeps the mouse.
 */
import type {
  AssistLevel, ControlMode, OpponentMode, PaddleControl, RallyPhase, RallyResult, ShotPlan, ShotPreset,
  ShotSpec, StatsSnapshot,
} from '../../contracts';
import type { CameraView } from '../../render/arena';

export interface Settings {
  opponentMode: OpponentMode;
  controlMode: ControlMode;
  autoPosition: boolean;
  assist: AssistLevel;
  /** simulation speed multiplier: 1, 0.5, 0.25, 0.1 */
  timeScale: number;
  autoNext: boolean;
  showIdeal: boolean;
  showSpinCam: boolean;
  camera: CameraView;
  sound: boolean;
}

export const TIME_SCALES = [1, 0.5, 0.25, 0.1] as const;
export const CAMERA_VIEWS: CameraView[] = ['player', 'side', 'opponent'];

/**
 * parts/chrome.ts: top-left wordmark "Spin Lab"; top-right mode switches ("Custom / Bot" and
 * "Real-time / Freeze") and one Menu button; the menu sheet (assist, speed, camera, five on/off
 * options, pause, controls, reset stats); the toast.
 */
export interface ChromePart {
  readonly el: HTMLElement;
  setSettings(s: Settings): void;
  setPaused(paused: boolean): void;
  toast(msg: string): void;
  /** close the settings sheet if open */
  closeSheet(): void;
}
export interface ChromeHandlers {
  onSettings(partial: Partial<Settings>): void;
  onTogglePause(): void;
  onHelp(): void;
  onResetStats(): void;
}

/**
 * parts/hud.ts: bottom-left stroke row (Block, Push, Drive, Chop) and strength; bottom-centre
 * the two big angle readouts whose label carries the direction ("Open face +12°", "Aim left
 * -4°"); the action slot (Hit in freeze-frame, Next ball when idle/after a hidden result).
 */
export interface HudPart {
  readonly el: HTMLElement;
  setControl(c: PaddleControl): void;
  /** phase + whether the result panel is open + control mode decide the action slot */
  setPhase(phase: RallyPhase, resultOpen: boolean, controlMode: ControlMode): void;
}
export interface HudHandlers {
  onControl(partial: Partial<PaddleControl>): void;
  onHit(): void;
  onNext(): void;
}

/**
 * parts/customPanel.ts: left column, custom mode only. Preset dropdown, then behind "Adjust
 * shot": Serve/Rally, pace, three spin ranges (top/back, side as the receiver sees it,
 * corkscrew), landing spot picker and "opponent hits from". Emits sanitised specs.
 */
export interface CustomPanelPart {
  readonly el: HTMLElement;
  setSpec(spec: ShotSpec, activePresetId: string | null): void;
  setVisible(v: boolean): void;
}
export interface CustomPanelHandlers {
  /** user edited the spec (presetId set when a preset was picked) */
  onSpec(spec: ShotSpec, presetId: string | null): void;
}

/**
 * parts/resultPanel.ts: right column. The result block (huge outcome word, headline,
 * suggestion, Next / Repeat / Close, and behind "Details": spin at your bat vs off their bat,
 * up to three tips, the passing window for face and aim as two flat bars). Also the one-line
 * stats readout (% in, made of attempts) and the spin-cam frame.
 */
export interface ResultPanelPart {
  readonly el: HTMLElement;
  showResult(result: RallyResult, plan: ShotPlan): void;
  hideResult(): void;
  isOpen(): boolean;
  setStats(stats: StatsSnapshot): void;
  /** element the SpinInspector canvas lives in (square, about 200px) */
  spinCamContainer(): HTMLElement;
  setSpinCamVisible(v: boolean): void;
}
export interface ResultPanelHandlers {
  onNext(): void;
  onRepeat(): void;
  /** the result block opened or closed (ui.ts updates the HUD action slot) */
  onOpenChange(open: boolean): void;
}

/**
 * parts/overlays.ts: the shot banner (top-centre: shot name, one stone line of detail, hides
 * spin in bot mode until revealed, hidden before the first ball), the full-screen welcome gate
 * (huge wordmark, one sentence, a single lime Enter button) and the help screen.
 */
export interface OverlaysPart {
  readonly el: HTMLElement;
  showShotInfo(plan: ShotPlan | null, revealSpin: boolean, mode: OpponentMode): void;
  openWelcome(): void;
  toggleHelp(force?: boolean): void;
  closeAll(): void;
  /** welcome or help open */
  isOpen(): boolean;
}
export interface OverlaysHandlers {
  /** welcome dismissed (ui.ts stores that it was seen) */
  onWelcomeDone(): void;
}

export type { ShotPreset };
