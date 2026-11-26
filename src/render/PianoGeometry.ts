export interface KeyGeometry {
  x: number;
  y: number;
  w: number;
  h: number;
  black: boolean;
  midi: number;
}

export const PIANO = {
  x: 184,
  y: 348,
  w: 592,
  h: 186,
  padX: 14,
  keyY: 374,
  keyH: 76,
  centerX: 480,
} as const;

const WHITE_PITCH_CLASSES = new Set([0, 2, 4, 5, 7, 9, 11]);
const LOW_MIDI = 48; // C3
const HIGH_MIDI = 84; // C6

export function isBlackMidi(midi: number): boolean {
  return !WHITE_PITCH_CLASSES.has(((Math.round(midi) % 12) + 12) % 12);
}

function lowerWhiteMidi(midi: number): number {
  let candidate = Math.round(midi);
  while (isBlackMidi(candidate)) candidate--;
  return candidate;
}

function whiteIndex(midi: number): number {
  let index = 0;
  for (let note = LOW_MIDI; note < midi; note++) {
    if (!isBlackMidi(note)) index++;
  }
  return index;
}

const WHITE_COUNT = whiteIndex(HIGH_MIDI) + 1;
const WHITE_W = (PIANO.w - PIANO.padX * 2) / WHITE_COUNT;

export const WHITE_MIDIS: readonly number[] = Array.from(
  { length: HIGH_MIDI - LOW_MIDI + 1 },
  (_, i) => LOW_MIDI + i,
).filter((midi) => !isBlackMidi(midi));

export const BLACK_MIDIS: readonly number[] = Array.from(
  { length: HIGH_MIDI - LOW_MIDI },
  (_, i) => LOW_MIDI + i,
).filter((midi) => isBlackMidi(midi));

export function keyGeometry(sourceMidi: number): KeyGeometry {
  const safeMidi = Math.max(LOW_MIDI, Math.min(HIGH_MIDI, Math.round(sourceMidi)));
  const white = lowerWhiteMidi(safeMidi);
  const index = Math.max(0, Math.min(WHITE_COUNT - 1, whiteIndex(white)));
  // Piano faces the cat (cat faces the viewer), so bass (LOW_MIDI) is on the viewer's right
  // and treble (HIGH_MIDI) is on the viewer's left.
  const whiteX = PIANO.x + PIANO.w - PIANO.padX - (index + 1) * WHITE_W;

  if (isBlackMidi(safeMidi)) {
    const blackH = PIANO.keyH * 0.62;
    return {
      x: whiteX - WHITE_W * 0.28,
      // Keys face the cat (top), so black keys are anchored at the back/viewer edge (bottom).
      y: PIANO.keyY + PIANO.keyH - blackH,
      w: WHITE_W * 0.60,
      h: blackH + 1,
      black: true,
      midi: safeMidi,
    };
  }
  return {
    x: whiteX,
    y: PIANO.keyY,
    w: WHITE_W,
    h: PIANO.keyH,
    black: false,
    midi: safeMidi,
  };
}

/** Perspective key quadrilateral, adapted from KuroCat's trapezoid keyboard. */
export function keyPath(ctx: CanvasRenderingContext2D, key: KeyGeometry, press = 0): void {
  const topScale = 0.962;
  const bottomScale = 1.034;
  const project = (x: number, scale: number) => PIANO.centerX + (x - PIANO.centerX) * scale;
  const y = key.y + press * 2;
  const x1 = key.x + (key.black ? 0.6 : 0.9);
  const x2 = key.x + key.w - (key.black ? 0.6 : 0.9);
  ctx.beginPath();
  ctx.moveTo(project(x1, topScale), y);
  ctx.lineTo(project(x2, topScale), y);
  ctx.lineTo(project(x2, bottomScale), y + key.h);
  ctx.lineTo(project(x1, bottomScale), y + key.h);
  ctx.closePath();
}
