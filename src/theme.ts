/**
 * Spin Lab design tokens, shared by the 3D scene and the DOM overlay.
 * TWO colours (INK neutral + LIME accent) and THREE neutral shades. Nothing else may be used
 * anywhere: no raw hex values in render or UI code; derive opacity from these if needed.
 */
export const PALETTE = {
  /** colour 1: near-black olive. Scene background, floor, panel fills */
  ink: 0x16170f,
  /** colour 2: the single accent. Selected state, your paddle face, good results, primary button */
  lime: 0xd2ff00,
  /** shade 1: off-white. Text, table lines, ball, net tape */
  paper: 0xf2f2ea,
  /** shade 2: mid stone. Secondary text, inactive items, opponent arm */
  stone: 0x8b8e80,
  /** shade 3: raised dark. Panels on top of ink, the table top */
  raised: 0x2a2d22,
} as const;

export type PaletteKey = keyof typeof PALETTE;

export const css = (k: PaletteKey): string => `#${PALETTE[k].toString(16).padStart(6, '0')}`;
