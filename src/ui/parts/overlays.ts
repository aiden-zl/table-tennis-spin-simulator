/**
 * Overlays: the shot banner (top-centre: shot name and one stone line of spin numbers, hidden
 * until there is a ball), the full-screen welcome gate and the full-screen help screen. Solid
 * ink layers, plain text and one lime button each. Everything opens and closes instantly.
 */
import './overlays.css';
import { blurAfterUse, h } from '../components/dom';
import { describeSpin } from '../../physics/spin';
import type { SpinSpec } from '../../physics/spin';
import { STROKES } from '../../game/playerStroke';
import type { OpponentMode, ShotPlan } from '../../contracts';
import type { OverlaysHandlers, OverlaysPart } from './contracts';

/** rps readout, receiver view for sidespin. "Backspin 30 rps, side 10 rps curves your left" */
function spinNumbers(spin: SpinSpec): string {
  const parts: string[] = [];
  const top = Math.round(spin.topspin);
  parts.push(top === 0 ? 'No top or back' : `${top > 0 ? 'Topspin' : 'Backspin'} ${Math.abs(top)} rps`);
  const recv = -spin.sidespin; // + curves to the receiver's right
  const side = Math.round(Math.abs(recv));
  parts.push(side === 0 ? 'no side' : `side ${side} rps curves your ${recv > 0 ? 'right' : 'left'}`);
  const cork = Math.round(spin.corkscrew);
  if (cork !== 0) parts.push(`cork ${cork > 0 ? '+' : ''}${cork} rps`);
  return parts.join(', ');
}

function lime(label: string, key: string, onClick: () => void): HTMLButtonElement {
  const b = h('button', { class: 'btn btn-accent', attrs: { type: 'button' } }, [
    document.createTextNode(label),
    h('span', { class: 'key', text: key }),
  ]);
  b.addEventListener('click', onClick);
  blurAfterUse(b);
  return b;
}

export class Overlays implements OverlaysPart {
  readonly el: HTMLElement;
  private readonly banner: HTMLElement;
  private readonly title: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly welcome: HTMLElement;
  private readonly help: HTMLElement;

  constructor(private readonly handlers: OverlaysHandlers) {
    this.title = h('div', { class: 'sl-ov-title t-l' });
    this.detail = h('div', { class: 'sl-ov-detail t-s c-stone' });
    this.banner = h('div', { class: 'sl-ov-banner', attrs: { 'data-mode': 'custom', 'aria-live': 'polite' } }, [
      this.title, this.detail,
    ]);
    this.welcome = this.buildWelcome();
    this.help = this.buildHelp();
    this.el = h('div', { class: 'sl-overlays' }, [this.banner, this.welcome, this.help]);
    this.showShotInfo(null, false, 'custom');
  }

  showShotInfo(plan: ShotPlan | null, revealSpin: boolean, mode: OpponentMode): void {
    this.banner.dataset.mode = mode;
    const bot = mode === 'bot';
    let title = '';
    let detail = '';
    if (plan) {
      const kind = `${plan.spec.kind === 'serve' ? 'Serve' : 'Rally'}, ${plan.spec.pace}`;
      if (bot && !revealSpin) {
        // nothing that encodes the spin: plan.name is the spin text for bot shots
        title = 'Read the spin';
        detail = kind;
      } else if (bot) {
        title = describeSpin(plan.spec.spin, 'receiver');
        detail = spinNumbers(plan.spec.spin);
      } else {
        title = plan.name;
        detail = spinNumbers(plan.spec.spin);
      }
    }
    this.title.textContent = title;
    this.detail.textContent = detail;
    this.detail.hidden = detail === '';
    this.banner.hidden = title === '';
  }

  openWelcome(): void {
    this.help.hidden = true;
    this.welcome.hidden = false;
  }

  toggleHelp(force?: boolean): void {
    const open = force ?? this.help.hidden;
    if (open && !this.welcome.hidden) {
      this.welcome.hidden = true;
      this.handlers.onWelcomeDone();
    }
    this.help.hidden = !open;
  }

  closeAll(): void {
    this.welcome.hidden = true;
    this.help.hidden = true;
  }

  isOpen(): boolean {
    return !this.welcome.hidden || !this.help.hidden;
  }

  private buildWelcome(): HTMLElement {
    const enter = lime('Enter', 'Space', () => {
      this.closeAll();
      this.handlers.onWelcomeDone();
    });
    const layer = h('div', { class: 'sl-ov-layer sl-ov-welcome', attrs: { role: 'dialog', 'aria-label': 'Welcome' } }, [
      h('div', { class: 'sl-ov-gate' }, [
        h('h1', { class: 't-xl b', text: 'Spin Lab' }),
        h('p', { class: 't-l c-stone', text: 'Read the spin. Pick the angle. Land it.' }),
        enter,
      ]),
    ]);
    layer.hidden = true;
    return layer;
  }

  private buildHelp(): HTMLElement {
    const strokes = STROKES.map((s) => s.label).join(', ');
    const keys: [string, string][] = [
      ['Mouse up / down', 'close / open the face'],
      ['Mouse left / right', 'aim left / right, 0° aims at the middle of their half'],
      ['W / S', 'close / open the face'],
      ['A / D', 'aim left / right'],
      ['Wheel', 'fine face tilt'],
      [`${STROKES[0].key} to ${STROKES[STROKES.length - 1].key}`, strokes],
      ['Q / E', 'strength down / up'],
      ['Space', 'next ball, or hit in freeze-frame'],
      ['R', 'repeat the same ball'],
      ['P', 'pause'],
      ['T', 'slow motion 1, 0.5, 0.25, 0.1x'],
      ['C', 'camera: player, side, opponent'],
      ['V', 'spin cam on / off'],
      ['H', 'this help'],
    ];
    const controls = h('div', { class: 'sl-ov-col' }, [
      h('h2', { class: 't-l b', text: 'Controls' }),
      h('div', { class: 'sl-ov-keys' }, keys.map(([k, what]) =>
        h('div', { class: 'sl-ov-key t-s' }, [
          h('span', { class: 'b', text: k }),
          h('span', { class: 'c-stone', text: what }),
        ]),
      )),
    ]);
    const reads: [string, string][] = [
      ['Backspin', 'They brush down under the ball. It floats low and checks after the bounce. Open the face and lift, or push.'],
      ['Topspin', 'They brush up the back of the ball. It dips and kicks forward off the table. Close the face over it and block or drive.'],
      ['Sidespin', 'The swing goes across the ball. It curves in the air and kicks sideways off your bat. If it curves your left, aim a little left.'],
      ['No spin', 'The bat goes through the ball and the logo barely turns. Use a nearly vertical face.'],
    ];
    const reading = h('div', { class: 'sl-ov-col' }, [
      h('h2', { class: 't-l b', text: 'Reading spin' }),
      h('div', { class: 'sl-ov-reads' }, reads.map(([t, body]) =>
        h('div', { class: 'sl-ov-read' }, [
          h('div', { class: 't-m b', text: t }),
          h('p', { class: 't-s c-stone', text: body }),
        ]),
      )),
    ]);
    const back = lime('Back', 'H', () => this.toggleHelp(false));
    const layer = h('div', { class: 'sl-ov-layer sl-ov-help', attrs: { role: 'dialog', 'aria-label': 'Help' } }, [
      h('div', { class: 'sl-ov-grid' }, [controls, reading]),
      h('div', { class: 'sl-ov-foot' }, [back]),
    ]);
    layer.addEventListener('pointerdown', (e) => {
      const t = e.target as HTMLElement;
      if (t === layer || t.classList.contains('sl-ov-grid') || t.classList.contains('sl-ov-foot')) this.toggleHelp(false);
    });
    layer.hidden = true;
    return layer;
  }
}
