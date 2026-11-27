import type { AccidentalStyle, Hand } from '../core/types.ts';

/**
 * Miniature music engraving & lively dancing musical note glyphs:
 * diatonic spelling, rhythmic classification, calligraphic note drawing,
 * and perspective page staves for the 3D turning sheet.
 */

const SHARP_DIATONIC = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6] as const;
const FLAT_DIATONIC = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6] as const;
const ACCIDENTAL_PCS = new Set([1, 3, 6, 8, 10]);

/** B4 on the treble staff (middle line = 0). */
const TREBLE_MIDDLE = 4 * 7 + 6;
/** D3 on the bass staff (middle line = 0). */
const BASS_MIDDLE = 3 * 7 + 1;

export type NoteDurationKind = 'whole' | 'half' | 'quarter' | 'eighth' | 'sixteenth';
export type DancingNoteVariant = 'quarter' | 'eighth' | 'beamedEighth' | 'beamedSixteenth' | 'half';

export interface MelodyPoint {
  midi: number;
  t: number;
  duration: number;
}

export interface SpelledPitch {
  octave: number;
  diatonic: number;
  accidental: AccidentalStyle | null;
}

export interface DancingNoteOptions {
  x: number;
  y: number;
  variant: DancingNoteVariant;
  accidental: AccidentalStyle | null;
  topColor: string;
  bottomColor: string;
  glowColor: string;
  tiltRad: number;
  scaleX: number;
  scaleY: number;
  alpha: number;
}

export function pitchClass(midi: number): number {
  return ((Math.round(midi) % 12) + 12) % 12;
}

export function isSharp(midi: number): boolean {
  return ACCIDENTAL_PCS.has(pitchClass(midi));
}

export function spellMidi(midi: number, style: AccidentalStyle = 'sharp'): SpelledPitch {
  const safe = Math.round(midi);
  const pc = pitchClass(safe);
  const octave = Math.floor(safe / 12) - 1;
  const hasAccidental = ACCIDENTAL_PCS.has(pc);
  const diatonic = style === 'flat' ? FLAT_DIATONIC[pc]! : SHARP_DIATONIC[pc]!;
  return {
    octave,
    diatonic,
    accidental: hasAccidental ? style : null,
  };
}

/**
 * Staff steps relative to the treble middle line (B4 = 0).
 * +4 is top line (F5); -4 is bottom line (E4); -6 is middle C (C4).
 */
export function trebleStaffPosition(midi: number, style: AccidentalStyle = 'sharp'): number {
  const { octave, diatonic } = spellMidi(midi, style);
  return octave * 7 + diatonic - TREBLE_MIDDLE;
}

/**
 * Staff steps relative to the bass middle line (D3 = 0).
 * +4 is top line (A3); -4 is bottom line (G2); +6 is middle C (C4).
 */
export function bassStaffPosition(midi: number, style: AccidentalStyle = 'sharp'): number {
  const { octave, diatonic } = spellMidi(midi, style);
  return octave * 7 + diatonic - BASS_MIDDLE;
}

export function classifyDuration(durationBeats: number): {
  kind: NoteDurationKind;
  dotted: boolean;
} {
  if (durationBeats >= 3.5) return { kind: 'whole', dotted: false };
  if (durationBeats >= 2.75) return { kind: 'half', dotted: true };
  if (durationBeats >= 1.75) return { kind: 'half', dotted: false };
  if (durationBeats >= 1.35) return { kind: 'quarter', dotted: true };
  if (durationBeats >= 0.85) return { kind: 'quarter', dotted: false };
  if (durationBeats >= 0.65) return { kind: 'eighth', dotted: true };
  if (durationBeats >= 0.38) return { kind: 'eighth', dotted: false };
  return { kind: 'sixteenth', dotted: false };
}

export function pickDancingNoteVariant(
  durationBeats: number,
  beatIndex: number,
): DancingNoteVariant {
  if (durationBeats >= 1.75) return 'half';
  if (durationBeats >= 0.85) return 'quarter';
  if (durationBeats >= 0.38) {
    return beatIndex % 2 === 0 ? 'beamedEighth' : 'eighth';
  }
  return 'beamedSixteenth';
}

/** How many bars fit on one page, aiming for roughly nine seconds of music. */
export function pageSpanBars(bpm: number, barBeats: number): number {
  const barSec = (barBeats * 60) / Math.max(1, bpm);
  return Math.max(2, Math.min(16, Math.round(9 / Math.max(0.25, barSec))));
}

export function shouldAutoTurnPage(input: {
  playing: boolean;
  barIndex: number;
  nextBar: number;
  busy: boolean;
}): boolean {
  return input.playing && !input.busy && input.nextBar >= 0 && input.barIndex >= input.nextBar;
}

/** Right-hand notes that belong on the open page, sampled evenly for miniature printing. */
export function samplePageMelody(
  notes: readonly { beat: number; midi: number; hand: Hand | string; duration?: number }[],
  totalBeats: number,
  barBeats: number,
  beat: number,
  spanBars: number,
  limit = 10,
): MelodyPoint[] {
  const windowBeats = Math.max(barBeats, barBeats * spanBars);
  const span = totalBeats > 0 ? totalBeats : windowBeats;
  const start = Math.floor(Math.max(0, beat) / windowBeats) * windowBeats;
  const picked: MelodyPoint[] = [];
  for (const note of notes) {
    if (note.hand !== 'right') continue;
    let local = note.beat - start;
    if (local < 0) local += span;
    if (local < 0 || local >= windowBeats) continue;
    picked.push({
      midi: note.midi,
      t: local / windowBeats,
      duration: note.duration ?? 1,
    });
  }
  if (picked.length <= limit) return picked;
  const step = picked.length / limit;
  const out: MelodyPoint[] = [];
  for (let i = 0; i < limit; i++) out.push(picked[Math.floor(i * step)]!);
  return out;
}

function drawSharpOutline(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  fill: string,
  outline: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  const strokePass = (color: string, widthMul: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.05 * widthMul;
    ctx.beginPath();
    ctx.moveTo(-2.1, -5.0);
    ctx.lineTo(-2.1, 5.0);
    ctx.moveTo(1.7, -5.5);
    ctx.lineTo(1.7, 4.5);
    ctx.stroke();
    ctx.lineWidth = 1.65 * widthMul;
    ctx.beginPath();
    ctx.moveTo(-4.1, -1.2);
    ctx.lineTo(3.6, -2.9);
    ctx.moveTo(-4.1, 2.4);
    ctx.lineTo(3.6, 0.7);
    ctx.stroke();
  };
  strokePass(outline, 2.1);
  strokePass(fill, 1);
  ctx.restore();
}

function drawFlatOutline(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  fill: string,
  outline: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(-2.0, -7.8);
    ctx.lineTo(-2.0, 3.0);
    ctx.bezierCurveTo(1.6, 0.2, 3.3, -2.3, 1.3, -3.5);
    ctx.bezierCurveTo(-0.2, -4.3, -1.6, -2.6, -2.0, -1.0);
  };
  trace();
  ctx.strokeStyle = outline;
  ctx.lineWidth = 2.8;
  ctx.stroke();
  trace();
  ctx.strokeStyle = fill;
  ctx.lineWidth = 1.35;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws a borderless, jewel-like dancing musical note (no box, no card, no staff lines)
 * with crisp espresso outline + warm luminous gold/rose gradient so it pops on any wallpaper.
 */
export function drawDancingNote(
  ctx: CanvasRenderingContext2D,
  opts: DancingNoteOptions,
): void {
  const outline = '#2d2014';
  const isBeamed = opts.variant === 'beamedEighth' || opts.variant === 'beamedSixteenth';
  const isHollow = opts.variant === 'half';

  ctx.save();
  ctx.globalAlpha = opts.alpha;
  ctx.translate(opts.x, opts.y);
  ctx.rotate(opts.tiltRad);
  ctx.scale(opts.scaleX, opts.scaleY);

  ctx.shadowColor = opts.glowColor;
  ctx.shadowBlur = 9;

  const grad = ctx.createLinearGradient(0, -16, 0, 10);
  grad.addColorStop(0, opts.topColor);
  grad.addColorStop(1, opts.bottomColor);

  const drawNoteHead = (cx: number, cy: number, hollow: boolean) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-0.38);
    ctx.beginPath();
    ctx.ellipse(0, 0, 5.2, 3.6, 0, 0, Math.PI * 2);
    if (hollow) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = 3.2;
      ctx.stroke();
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.75;
      ctx.stroke();
    } else {
      ctx.strokeStyle = outline;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.beginPath();
      ctx.ellipse(-1.4, -1.1, 1.4, 0.75, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const drawStem = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = outline;
    ctx.lineWidth = 3.5;
    ctx.stroke();
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.85;
    ctx.stroke();
  };

  if (isBeamed) {
    const leftX = -6.2;
    const leftY = 5.5;
    const rightX = 6.2;
    const rightY = 2.5;
    const leftTopX = leftX + 4.2;
    const leftTopY = leftY - 17.5;
    const rightTopX = rightX + 4.2;
    const rightTopY = rightY - 17.5;

    // Stems
    drawStem(leftTopX, leftY - 0.8, leftTopX, leftTopY);
    drawStem(rightTopX, rightY - 0.8, rightTopX, rightTopY);

    // Angled primary beam
    const drawBeam = (yOff: number) => {
      ctx.beginPath();
      ctx.moveTo(leftTopX - 0.6, leftTopY + yOff);
      ctx.lineTo(rightTopX + 0.6, rightTopY + yOff);
      ctx.lineTo(rightTopX + 0.6, rightTopY + yOff + 3.2);
      ctx.lineTo(leftTopX - 0.6, leftTopY + yOff + 3.2);
      ctx.closePath();
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fillStyle = grad;
      ctx.fill();
    };
    drawBeam(0);
    if (opts.variant === 'beamedSixteenth') drawBeam(4.8);

    // Twin noteheads
    drawNoteHead(leftX, leftY, false);
    drawNoteHead(rightX, rightY, false);

    if (opts.accidental === 'sharp') {
      drawSharpOutline(ctx, leftX - 9.2, leftY - 1, 0.72, opts.topColor, outline);
    } else if (opts.accidental === 'flat') {
      drawFlatOutline(ctx, leftX - 8.5, leftY - 1, 0.78, opts.topColor, outline);
    }
  } else {
    const headX = 0;
    const headY = 5.2;
    const stemX = headX + 4.2;
    const stemTopY = headY - 18.2;

    drawStem(stemX, headY - 0.8, stemX, stemTopY);

    if (opts.variant === 'eighth') {
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(stemX, stemTopY);
      ctx.bezierCurveTo(
        stemX + 5.8,
        stemTopY + 3.2,
        stemX + 7.6,
        stemTopY + 8.0,
        stemX + 3.8,
        stemTopY + 12.2,
      );
      ctx.strokeStyle = outline;
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.85;
      ctx.stroke();
    }

    drawNoteHead(headX, headY, isHollow);

    if (opts.accidental === 'sharp') {
      drawSharpOutline(ctx, headX - 9.8, headY - 1, 0.74, opts.topColor, outline);
    } else if (opts.accidental === 'flat') {
      drawFlatOutline(ctx, headX - 9.0, headY - 1, 0.80, opts.topColor, outline);
    }
  }

  ctx.restore();
}

export function drawTrebleClef(
  ctx: CanvasRenderingContext2D,
  x: number,
  middleY: number,
  gap: number,
  color = '#6f5534',
): void {
  const s = gap / 4.4;
  ctx.save();
  ctx.translate(x, middleY);
  ctx.scale(s, s);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.45;
  ctx.beginPath();
  ctx.moveTo(-1.2, 12.6);
  ctx.bezierCurveTo(-4.2, 13.0, -5.0, 9.6, -2.4, 9.2);
  ctx.bezierCurveTo(0.3, 8.8, 1.1, 11.4, 0.4, 12.2);
  ctx.stroke();

  ctx.lineWidth = 1.55;
  ctx.beginPath();
  ctx.moveTo(0.3, 11.8);
  ctx.bezierCurveTo(1.5, 4.2, 0.8, -5.8, -0.5, -13.5);
  ctx.bezierCurveTo(-0.8, -15.6, 2.3, -16.8, 3.4, -14.2);
  ctx.bezierCurveTo(4.7, -10.8, -1.5, -4.5, -4.7, 0.3);
  ctx.bezierCurveTo(-7.2, 4.0, -4.8, 8.6, 0.4, 8.6);
  ctx.bezierCurveTo(4.7, 8.6, 6.4, 5.2, 4.9, 2.2);
  ctx.bezierCurveTo(3.4, -0.5, -1.1, -0.4, -2.2, 2.4);
  ctx.bezierCurveTo(-3.0, 4.4, -1.3, 6.1, 0.5, 5.7);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(-2.7, 10.7, 1.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export interface PageQuad {
  spineTop: { x: number; y: number };
  outerTop: { x: number; y: number };
  outerBot: { x: number; y: number };
  spineBot: { x: number; y: number };
  curlPeakY: number;
}

/**
 * Miniature multi-line manuscript score mapped onto a 3D turning sheet using
 * bilinear corner interpolation + parabolic paper-curl lift so staff lines,
 * barlines, and note stems bend and foreshorten in true 3D perspective.
 */
export function drawProjectedPageStaff(
  ctx: CanvasRenderingContext2D,
  quad: PageQuad,
  notes: readonly MelodyPoint[],
  style: AccidentalStyle,
): void {
  const mapPage = (u: number, v: number): { x: number; y: number } => {
    const topX = quad.spineTop.x + (quad.outerTop.x - quad.spineTop.x) * u;
    const topY = quad.spineTop.y + (quad.outerTop.y - quad.spineTop.y) * u;
    const botX = quad.spineBot.x + (quad.outerBot.x - quad.spineBot.x) * u;
    const botY = quad.spineBot.y + (quad.outerBot.y - quad.spineBot.y) * u;
    const curl = Math.sin(u * Math.PI) * quad.curlPeakY * (1 - v * 0.65);
    return {
      x: topX + (botX - topX) * v,
      y: topY + (botY - topY) * v - curl,
    };
  };

  ctx.save();
  const rows = [0.09, 0.21, 0.33] as const;
  const lineStepV = 0.014;
  const uSamples = [0.08, 0.34, 0.66, 0.92] as const;

  for (let r = 0; r < rows.length; r++) {
    const midV = rows[r]!;
    ctx.strokeStyle = 'rgba(84, 60, 34, 0.44)';
    ctx.lineWidth = 0.68;
    for (let line = -2; line <= 2; line++) {
      const v = midV - line * lineStepV;
      ctx.beginPath();
      for (let i = 0; i < uSamples.length; i++) {
        const pt = mapPage(uSamples[i]!, v);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    // Perspective-aligned barline
    const bTop = mapPage(0.52, midV - 2 * lineStepV);
    const bBot = mapPage(0.52, midV + 2 * lineStepV);
    ctx.strokeStyle = 'rgba(84, 60, 34, 0.52)';
    ctx.beginPath();
    ctx.moveTo(bTop.x, bTop.y);
    ctx.lineTo(bBot.x, bBot.y);
    ctx.stroke();

    // Miniature notes sampled for this row
    const perRow = Math.max(1, Math.ceil(notes.length / rows.length));
    const slice = notes.slice(r * perRow, (r + 1) * perRow);
    const ink = 'rgba(48, 34, 20, 0.85)';
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.78;
    for (let i = 0; i < slice.length; i++) {
      const note = slice[i]!;
      const u = slice.length <= 1 ? 0.45 : 0.16 + (i / (slice.length - 1)) * 0.72;
      const pos = Math.max(-4, Math.min(4, trebleStaffPosition(note.midi, style)));
      const nv = midV - pos * (lineStepV * 0.5);
      const pt = mapPage(u, nv);
      const upRef = mapPage(u, nv - 0.062);
      const downRef = mapPage(u, nv + 0.062);
      const dxPage = Math.abs(mapPage(u + 0.05, nv).x - pt.x);
      const rx = Math.max(0.95, Math.min(2.1, dxPage * 0.42));
      const stemUp = pos < 1;
      const tip = stemUp ? upRef : downRef;

      ctx.beginPath();
      ctx.ellipse(pt.x, pt.y, rx, 1.45, 0, 0, Math.PI * 2);
      ctx.fill();

      const stemX = pt.x + (stemUp ? rx * 0.85 : -rx * 0.85);
      ctx.beginPath();
      ctx.moveTo(stemX, pt.y);
      ctx.lineTo(tip.x + (stemUp ? rx * 0.85 : -rx * 0.85), tip.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Miniature multi-line manuscript score printed onto a turning 3D sheet.
 */
export function drawPerspectivePageStaff(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  width: number,
  height: number,
  notes: readonly MelodyPoint[],
  style: AccidentalStyle,
  foreshortenX = 1,
): void {
  if (width < 14 || height < 14) return;
  ctx.save();
  ctx.translate(x, topY);
  ctx.scale(Math.max(0.18, foreshortenX), 1);

  const rowCount = height > 44 ? 2 : 1;
  const gap = Math.max(2.1, Math.min(2.9, height / (rowCount * 7.5)));
  const rowGap = height / (rowCount + 1);
  const ink = 'rgba(54, 39, 24, 0.82)';

  for (let row = 0; row < rowCount; row++) {
    const midY = rowGap * (row + 1);
    ctx.strokeStyle = 'rgba(92, 68, 40, 0.42)';
    ctx.lineWidth = 0.72;
    for (let line = -2; line <= 2; line++) {
      const ly = midY - line * gap;
      ctx.beginPath();
      ctx.moveTo(4, ly);
      ctx.lineTo(width - 4, ly);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(92, 68, 40, 0.48)';
    const barX = width * 0.54;
    ctx.beginPath();
    ctx.moveTo(barX, midY - 2 * gap);
    ctx.lineTo(barX, midY + 2 * gap);
    ctx.stroke();

    drawTrebleClef(ctx, 10, midY, gap * 0.92, 'rgba(90, 66, 38, 0.65)');

    const rowNotes = notes.filter((_, idx) =>
      rowCount === 1 ? true : row === 0 ? idx < Math.ceil(notes.length / 2) : idx >= Math.ceil(notes.length / 2),
    );
    const leftPad = 17;
    const spanW = Math.max(8, width - leftPad - 8);
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    for (let i = 0; i < rowNotes.length; i++) {
      const note = rowNotes[i]!;
      const frac = rowNotes.length <= 1 ? 0.45 : i / (rowNotes.length - 1);
      const nx = leftPad + frac * spanW;
      const pos = Math.max(-5, Math.min(5, trebleStaffPosition(note.midi, style)));
      const ny = midY - pos * (gap / 2);
      const stemUp = pos < 1;

      ctx.beginPath();
      ctx.ellipse(nx, ny, 2.35, 1.65, stemUp ? -0.4 : 0.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.lineWidth = 0.82;
      const sx = nx + (stemUp ? 1.9 : -1.9);
      ctx.beginPath();
      ctx.moveTo(sx, ny);
      ctx.lineTo(sx, ny + (stemUp ? -7.2 : 7.2));
      ctx.stroke();
    }
  }

  ctx.restore();
}
