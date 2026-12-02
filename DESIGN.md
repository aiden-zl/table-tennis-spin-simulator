# Spin Lab design

Calm, simple and quiet, in the spirit of Apple's product pages: one system typeface in
sentence case, soft corners, a dark stage and very little on screen at once. The table is the
subject; everything else docks to the edges and only appears when it is needed.

## Hard rules

- Typeface: the Apple system face (SF Pro on Mac and iPhone; the platform sans elsewhere),
  Regular (400) and Bold (700) only. No font files ship. Never Inter, Instrument Serif, Geist
  or any monospace.
- Sentence case everywhere. Tracking tightens as type grows (-0.01em small, -0.03em at 72 px).
- Four type sizes only: 14, 18, 32 and 72 px (`--t-s`, `--t-m`, `--t-l`, `--t-xl`).
- Two colours: ink `#16170f` and lime `#d2ff00`. Three shades: paper `#f2f2ea`, stone
  `#8b8e80`, raised `#2a2d22`. No other colour values, in the UI or the 3D scene.
- Soft corners: 8 px on controls (`--r-s`), 14 px on panels (`--r-m`). Never a full pill.
- No borders, outlines, dividers or rules. Separation comes from solid blocks and space.
- No UI animation: no transitions, keyframes or decorative motion. The ball, swings and camera
  move because that is the game, and the camera cuts instantly.
- No captions under controls. A control has at most one label, above it or inside it.
- No complex line art: no diagrams, contour lines or illustrated gauges. Simple flat shapes only.
- No em dashes in any copy.

## Show less

- Presets live in one dropdown. Shot shaping (spin, pace, landing spot) opens under
  "Adjust shot".
- The result shows the outcome word, one line and one suggestion. The spin at your bat, the
  tips and the passing window open under "Details".
- Pause, controls and reset live in the Menu, next to the settings.
- The shot banner and the spin cam stay hidden until there is a ball.
- The angle readouts carry their direction in the label ("Open face", "Aim left"), with no
  words underneath.

## What stays from the earlier Awwwards study

- A near-black olive base with one lime accent (Lando Norris).
- One flat full-bleed background with a single lit 3D object and matte shading (Messenger).
- The full-screen gate with one central element and a single Enter action (Daddy Yankee).
- Numbers as headlines: angles shown as big numerals (Daddy Yankee).
- One lime call to action per screen (Lando Norris).
- Facts pinned to the corners, with a vignette toward the frame edges (Chande, Arc).
- Keyboard first, with the key shown inside the main buttons (Arc).

Dropped in this pass: the numbered navigation and lists, the stacked two-line wordmark, the
massive uppercase display type and the square corners.
