/**
 * Result panel: the right column. A one-line stats readout under the top row, the result block
 * under it (huge outcome word, headline, suggestion, Next / Repeat, and a Details toggle for
 * the spin at your bat vs off their bat, tips and the passing window as two flat bars) and the
 * spin-cam frame in the bottom-right corner. Open and close are instant.
 */
import './resultPanel.css';
import type { AngleWindow, RallyResult, ShotPlan, SpinSpec, StatsSnapshot, StrokeType } from '../../contracts';
import { PITCH_LIMITS, STROKES, YAW_LIMITS } from '../../game/playerStroke';
import { describeSpin, spinComponents } from '../../physics/spin';
import { blurAfterUse, clamp, h, signed } from '../components/dom';
import type { ResultPanelHandlers, ResultPanelPart } from './contracts';

const OUTCOME_WORD: Record<string, string> = {
  in: 'In',
  net: 'Net',
  long: 'Long',
  wide: 'Wide',
  'own-side': 'Own side',
  short: 'Short',
  miss: 'Miss',
};

const MAX_TIPS = 3;

function strokeLabel(id: StrokeType | undefined): string {
  return STROKES.find((s) => s.id === id)?.label ?? String(id ?? '');
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;
const deg = (v: number): string => `${signed(v)}°`;

const magWord = (x: number): string => (Math.abs(x) >= 35 ? 'Heavy ' : Math.abs(x) >= 15 ? '' : 'Light ');

/**
 * spin from the receiver's point of view as short lines, one per component, e.g.
 * ["Heavy backspin 42 rps", "Curve left 30 rps"]. Magnitude words match describeSpin.
 */
export function spinLines(spin: SpinSpec): string[] {
  const lines: string[] = [];
  const top = Math.round(spin.topspin);
  if (Math.abs(top) >= 1) lines.push(`${magWord(top)}${top > 0 ? 'topspin' : 'backspin'} ${Math.abs(top)} rps`);
  const recv = -spin.sidespin; // + = curves to the receiver's right
  const side = Math.round(Math.abs(recv));
  if (side >= 1) lines.push(`${magWord(side)}curve ${recv > 0 ? 'right' : 'left'} ${side} rps`);
  const cork = Math.round(Math.abs(spin.corkscrew));
  if (cork >= 1) lines.push(`${magWord(cork)}corkscrew ${cork} rps`);
  if (lines.length === 0) return ['No spin'];
  return lines.map((l) => l.charAt(0).toUpperCase() + l.slice(1));
}

function forgivenessWord(f: number): string {
  if (f < 0.02) return 'Tough ball';
  if (f < 0.06) return 'Needs precision';
  return 'Forgiving';
}

/** one window row: label + numbers above a flat bar (track, lime range, best tick, you tick) */
class WindowRow {
  readonly el: HTMLDivElement;
  private readonly nums: HTMLDivElement;
  private readonly range: HTMLSpanElement;
  private readonly best: HTMLSpanElement;
  private readonly you: HTMLSpanElement;

  constructor(label: string, private readonly min: number, private readonly max: number) {
    this.nums = h('div', { class: 'sl-rp-win-nums' });
    this.range = h('span', { class: 'sl-rp-bar-range' });
    this.best = h('span', { class: 'sl-rp-bar-best' });
    this.you = h('span', { class: 'sl-rp-bar-you' });
    // two lines: the label and its numbers, then the bar under them
    this.el = h('div', { class: 'sl-rp-win-row' }, [
      h('span', { class: 'sl-rp-label', text: label }),
      this.nums,
      h('div', { class: 'sl-rp-bar', attrs: { 'aria-hidden': 'true' } }, [this.range, this.best, this.you]),
    ]);
  }

  private pos(v: number): number {
    return (clamp(v, this.min, this.max) - this.min) / (this.max - this.min) * 100;
  }

  set(you: number, w: { lo: number; hi: number; best: number } | null): void {
    this.you.style.left = `${this.pos(you)}%`;
    if (!w) {
      this.nums.replaceChildren(h('span', { text: `You ${deg(you)}` }));
      this.range.hidden = true;
      this.best.hidden = true;
      return;
    }
    this.nums.replaceChildren(
      h('span', { text: `You ${deg(you)}` }),
      h('span', { text: `Best ${deg(w.best)}` }),
      h('span', { text: `Works ${deg(w.lo)} to ${deg(w.hi)}` }),
    );
    const a = this.pos(w.lo);
    const b = this.pos(w.hi);
    this.range.hidden = false;
    this.range.style.left = `${a}%`;
    this.range.style.width = `${Math.max(b - a, 0.6)}%`;
    this.best.hidden = false;
    this.best.style.left = `${this.pos(w.best)}%`;
  }
}

export class ResultPanel implements ResultPanelPart {
  readonly el: HTMLDivElement;

  private open = false;
  private lastStatsKey = '';

  // stats
  private readonly statPct: HTMLSpanElement;
  private readonly statLine: HTMLSpanElement;

  // result block
  private readonly block: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly word: HTMLDivElement;
  private readonly headline: HTMLDivElement;
  private readonly spinBat: HTMLDivElement;
  private readonly spinTheirs: HTMLDivElement;
  private readonly tips: HTMLDivElement;
  private readonly winSection: HTMLDivElement;
  private readonly winTitle: HTMLSpanElement;
  private readonly winForgive: HTMLSpanElement;
  private readonly pitchRow = new WindowRow('Face', PITCH_LIMITS.min, PITCH_LIMITS.max);
  private readonly yawRow = new WindowRow('Aim', YAW_LIMITS.min, YAW_LIMITS.max);
  private readonly pendingLine: HTMLDivElement;
  private readonly suggest: HTMLDivElement;
  private readonly details: HTMLDivElement;
  private readonly detailsBtn: HTMLButtonElement;
  private detailsOpen = false;

  // spin cam
  private readonly cam: HTMLDivElement;
  private readonly camBox: HTMLDivElement;

  constructor(private readonly handlers: ResultPanelHandlers) {
    // ── stats readout
    this.statPct = h('span', { class: 'b', text: '0%' });
    this.statLine = h('span', { class: 'c-stone' });
    const stats = h('div', { class: 'sl-rp-stats t-m' }, [this.statPct, this.statLine]);

    // ── result block
    this.word = h('div', { class: 'sl-rp-word t-xl' });
    this.headline = h('div', { class: 'sl-rp-headline t-m' });
    this.spinBat = h('div', { class: 'sl-rp-spin-val' });
    this.spinTheirs = h('div', { class: 'sl-rp-spin-val' });
    const spin = h('div', { class: 'sl-rp-spin' }, [
      h('div', { class: 'sl-rp-spin-col' }, [h('div', { class: 'sl-rp-label', text: 'At your bat' }), this.spinBat]),
      h('div', { class: 'sl-rp-spin-col' }, [h('div', { class: 'sl-rp-label', text: 'Off their bat' }), this.spinTheirs]),
    ]);
    this.tips = h('div', { class: 'sl-rp-tips' });

    this.winTitle = h('span', { class: 'sl-rp-label' });
    this.winForgive = h('span', { class: 'b' });
    this.winSection = h('div', { class: 'sl-rp-win' }, [
      h('div', { class: 'sl-rp-win-title' }, [this.winTitle, this.winForgive]),
      this.pitchRow.el,
      this.yawRow.el,
    ]);
    this.pendingLine = h('div', { class: 'sl-rp-label', text: 'Working out the window' });
    this.suggest = h('div', { class: 'sl-rp-suggest t-m b' });

    const next = this.btn('btn btn-accent', 'Next ball', 'Space', () => handlers.onNext());
    const repeat = this.btn('btn', 'Repeat', 'R', () => handlers.onRepeat());
    const close = h('button', {
      class: 'btn-quiet sl-rp-close',
      text: 'Close',
      attrs: { type: 'button', 'aria-label': 'Close result', title: 'Close result' },
    });
    close.addEventListener('click', () => this.hideResult());
    blurAfterUse(close);

    this.detailsBtn = h('button', { class: 'btn-quiet sl-rp-more', attrs: { type: 'button', 'aria-expanded': 'false' } });
    this.detailsBtn.addEventListener('click', () => this.setDetails(!this.detailsOpen));
    blurAfterUse(this.detailsBtn);
    this.details = h('div', { class: 'sl-rp-details' }, [spin, this.tips, this.winSection, this.pendingLine]);

    this.body = h('div', { class: 'sl-rp-body' }, [
      h('div', { class: 'sl-rp-top' }, [this.word, this.headline]),
      this.suggest,
      h('div', { class: 'sl-rp-actions' }, [next, repeat, close]),
      this.detailsBtn,
      this.details,
    ]);
    this.block = h('div', { class: 'sl-rp-block blk', attrs: { role: 'region', 'aria-label': 'Result' } }, [this.body]);
    this.setDetails(false);
    this.block.hidden = true;

    // ── spin cam
    this.camBox = h('div', { class: 'sl-rp-cam-box' });
    this.cam = h('div', { class: 'sl-rp-cam' }, [h('div', { class: 'sl-rp-label', text: 'Spin cam' }), this.camBox]);

    this.el = h('div', { class: 'sl-resultpanel' }, [h('div', { class: 'sl-rp-col' }, [stats, this.block]), this.cam]);
    this.setStats({ total: { attempts: 0, made: 0 }, streak: 0, bestStreak: 0, byCategory: {}, recent: [] });
  }

  private setDetails(open: boolean): void {
    this.detailsOpen = open;
    this.details.hidden = !open;
    this.detailsBtn.textContent = open ? 'Hide details' : 'Details';
    this.detailsBtn.setAttribute('aria-expanded', String(open));
  }

  private btn(cls: string, label: string, key: string, onClick: () => void): HTMLButtonElement {
    const b = h('button', { class: cls, attrs: { type: 'button' } }, [
      h('span', { text: label }),
      h('span', { class: 'key', text: key }),
    ]);
    b.addEventListener('click', onClick);
    blurAfterUse(b);
    return b;
  }

  showResult(result: RallyResult, plan: ShotPlan): void {
    const coach = result.coach;
    const ok = result.outcome === 'in';
    this.word.textContent = OUTCOME_WORD[result.outcome] ?? String(result.outcome).toUpperCase();
    this.word.classList.toggle('c-lime', ok);
    this.headline.textContent = coach.headline || (ok ? 'Good return' : 'Not quite');

    // spin decays in flight and the bounce changes it: what reached the bat is what the coach analysed
    const atBat = spinComponents(result.contactState.w, result.contactState.v);
    this.fillSpin(this.spinBat, atBat);
    this.fillSpin(this.spinTheirs, plan.spec.spin);

    const pending = !!result.coachPending;
    this.pendingLine.hidden = !pending;
    const tips = pending ? [] : coach.tips.slice(0, MAX_TIPS);
    this.tips.replaceChildren(...tips.map((t) => h('p', { text: t })));
    this.tips.hidden = tips.length === 0;

    if (pending) {
      this.winSection.hidden = true;
      this.suggest.hidden = true;
    } else {
      this.fillWindow(result);
    }

    this.body.scrollTop = 0;
    this.setOpen(true);
  }

  private fillSpin(el: HTMLElement, spin: SpinSpec): void {
    el.replaceChildren(...spinLines(spin).map((t) => h('div', { text: t })));
    el.title = describeSpin(spin, 'receiver');
  }

  private fillWindow(result: RallyResult): void {
    const coach = result.coach;
    const used = result.control.stroke;
    const win: AngleWindow | null = coach.ideal ?? coach.suggestedWindow ?? null;
    const winStroke = coach.ideal ? used : coach.suggestedStroke;
    const atStrength = coach.suggestedStrength !== undefined ? ` at ${pct(coach.suggestedStrength)}` : '';

    if (coach.ideal) this.winTitle.textContent = `Your ${strokeLabel(used).toLowerCase()}`;
    else if (win && winStroke) this.winTitle.textContent = `${strokeLabel(winStroke)}${atStrength}`;
    else this.winTitle.textContent = `No angle works with ${strokeLabel(used).toLowerCase()}`;
    this.winForgive.textContent = win ? forgivenessWord(win.forgiveness) : '';

    this.pitchRow.set(result.control.pitchDeg, win ? { lo: win.pitchMin, hi: win.pitchMax, best: win.bestPitch } : null);
    this.yawRow.set(result.control.yawDeg, win ? { lo: win.yawMin, hi: win.yawMax, best: win.bestYaw } : null);
    this.winSection.hidden = false;

    if (coach.suggestedStroke && coach.suggestedStroke !== used) {
      this.suggest.textContent = `Try a ${strokeLabel(coach.suggestedStroke).toLowerCase()}${atStrength}`;
      this.suggest.hidden = false;
    } else if (coach.suggestedStroke && coach.suggestedStrength !== undefined) {
      this.suggest.textContent = `Swing at ${pct(coach.suggestedStrength)}`;
      this.suggest.hidden = false;
    } else {
      this.suggest.hidden = true;
    }
  }

  hideResult(): void {
    this.setOpen(false);
  }

  private setOpen(open: boolean): void {
    this.open = open;
    this.block.hidden = !open;
    this.el.classList.toggle('is-result-open', open);
    this.handlers.onOpenChange(open);
  }

  isOpen(): boolean {
    return this.open;
  }

  setStats(stats: StatsSnapshot): void {
    const key = JSON.stringify([stats.total, stats.streak, stats.bestStreak, stats.recent]);
    if (key === this.lastStatsKey) return;
    this.lastStatsKey = key;
    const { attempts, made } = stats.total;
    this.statPct.textContent = attempts ? pct(made / attempts) : '0%';
    this.statLine.textContent = `${made} of ${attempts} in`;
    this.statPct.parentElement!.hidden = attempts === 0;
  }

  spinCamContainer(): HTMLElement {
    return this.camBox;
  }

  setSpinCamVisible(v: boolean): void {
    this.cam.hidden = !v;
  }
}
