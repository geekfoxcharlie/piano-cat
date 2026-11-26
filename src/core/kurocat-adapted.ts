/**
 * Adapted from KuroCat src/catEngine.ts (MIT, Copyright (c) 2026 KuroCat Contributors).
 * See THIRD_PARTY_LICENSES.txt. Only the core spring, silhouette, spine,
 * perspective geometry, and black-cat eye proportions are retained here.
 */

export interface Vec2 {
  x: number;
  y: number;
}

/**
 * 240Hz sub-stepped second-order damped harmonic spring.
 * Damping < 1 creates subtle organic weight and follow-through overshoot.
 * Copied from KuroCat and kept intact because it drives the original pet feel.
 */
export class Spring {
  public x: number;
  public v = 0;
  public hz: number;
  public damping: number;

  constructor(initial = 0, hz = 2.4, damping = 0.72) {
    this.x = initial;
    this.hz = hz;
    this.damping = damping;
  }

  public step(target: number, dt: number): number {
    const w = 2 * Math.PI * this.hz;
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (target - this.x) - 2 * this.damping * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }

  public kick(dv: number): void {
    this.v += dv;
  }

  public set(val: number): void {
    this.x = val;
    this.v = 0;
  }
}

// Balanced cute-aristocrat cat silhouette half-width profile.
// t = 0.0 (ear tips) -> t = 1.0 (bottom base behind the piano).
export const BODY_SLICES: ReadonlyArray<{ t: number; hw: number }> = [
  { t: 0.12, hw: 51 },
  { t: 0.21, hw: 61 },
  { t: 0.30, hw: 65 },
  { t: 0.38, hw: 50 },
  { t: 0.47, hw: 54 },
  { t: 0.57, hw: 62 },
  { t: 0.68, hw: 68 },
  { t: 0.79, hw: 70 },
  { t: 0.90, hw: 66 },
  { t: 0.97, hw: 56 },
  { t: 1.00, hw: 46 },
];

export interface SpineOptions {
  centerX: number;
  topY: number;
  height: number;
  lean: number;
  sway: number;
  bounce: number;
  squash: number;
  hunch: number;
}

/** Adapted from KuroCat's flexible spine coordinate system. */
export function spinePoint(t: number, breath: number, options: SpineOptions): Vec2 {
  const u = Math.max(0, Math.min(1, 1 - t));
  const shearCurve = u * u * (3 - 2 * u);
  const leanX = (options.lean * 32 + options.sway * 24) * shearCurve;
  const dipY = Math.abs(options.sway) * 3.5 * shearCurve;
  const squashY = options.squash * 6.5 * shearCurve;
  const hunchY = (options.hunch * 10 + options.bounce * 3.2 + breath) * shearCurve + dipY + squashY;
  const leanDropY = Math.abs(options.lean) * 4.5 * shearCurve;
  return {
    x: options.centerX + leanX,
    y: options.topY + t * options.height + hunchY + leanDropY,
  };
}

/** Jewel-like sapphire cat eyes with layered iris, dual catchlights, and refined lashes. */
export function drawLimeEyes(
  ctx: CanvasRenderingContext2D,
  cx: number,
  eyeY: number,
  lookX: number,
  lookY: number,
  blink = 0,
  curious = 0.25,
  _irisColor = '#4b87cf',
  happyBlink = false,
): void {
  const eyeXs = [cx - 24, cx + 24];
  const rx = 15.2 * (1 + curious * 0.05);
  const ry = 14.2 * (1 + curious * 0.07);
  const openRy = Math.max(1.2, ry * (1 - blink));

  for (let idx = 0; idx < 2; idx++) {
    const ex = eyeXs[idx]!;
    const tiltSign = idx === 0 ? -1 : 1;
    ctx.save();
    ctx.translate(ex, eyeY);
    ctx.rotate(tiltSign * 0.045);

    if (blink > 0.70 || happyBlink) {
      ctx.strokeStyle = '#3c373c';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (happyBlink) {
        ctx.moveTo(-13, 2);
        ctx.quadraticCurveTo(0, -7, 13, 2);
      } else {
        ctx.moveTo(-13.5, 0);
        ctx.quadraticCurveTo(0, 5.5, 13.5, 0);
      }
      ctx.stroke();
      ctx.restore();
      continue;
    }

    // Soft sclera rim
    ctx.fillStyle = '#f8fbff';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx + 0.8, openRy + 0.7, 0, 0, Math.PI * 2);
    ctx.fill();

    // Luminous jewel-like sapphire iris gradient (soft & clear, never heavy)
    const irisGrad = ctx.createRadialGradient(0, openRy * 0.28, 2, 0, 0, rx);
    irisGrad.addColorStop(0, '#bfe4ff');
    irisGrad.addColorStop(0.52, '#5c9ce6');
    irisGrad.addColorStop(0.88, '#3266b0');
    irisGrad.addColorStop(1, '#244b85');
    ctx.fillStyle = irisGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, openRy, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.clip();
    if (openRy > 3.2) {
      const pupilRx = Math.min(rx - 5.0, 4.3 + curious * 1.8);
      const pupilRy = Math.min(openRy - 3.0, 7.2 + curious * 1.4);
      const maxTravelX = Math.max(2.6, rx - pupilRx - 1.8);
      const maxTravelY = Math.max(2.2, openRy - pupilRy - 1.2);
      const px = Math.max(-maxTravelX, Math.min(maxTravelX, lookX * maxTravelX));
      const py = Math.max(-maxTravelY, Math.min(maxTravelY, lookY * maxTravelY));

      // Lower luminous sapphire bounce
      ctx.fillStyle = 'rgba(196, 232, 255, 0.50)';
      ctx.beginPath();
      ctx.ellipse(px * 0.35, openRy * 0.50, rx * 0.68, openRy * 0.34, 0, 0, Math.PI * 2);
      ctx.fill();

      // Cute cat pupil
      ctx.fillStyle = '#121b2d';
      ctx.beginPath();
      ctx.ellipse(px, py, pupilRx, pupilRy, 0, 0, Math.PI * 2);
      ctx.fill();

      // Dual catchlights for vivid life-like cuteness
      ctx.fillStyle = 'rgba(255, 255, 255, 0.97)';
      ctx.beginPath();
      ctx.arc(px - 3.6, py - 4.2, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.90)';
      ctx.beginPath();
      ctx.arc(px + 3.0, py + 3.4, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Subtle delicate upper lash line
    ctx.strokeStyle = '#474c5b';
    ctx.lineWidth = 1.45;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx + 0.2, openRy + 0.1, 0, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();

    ctx.restore();
  }
}

/** Copied from KuroCat roundRect(). */
export function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/** Copied from KuroCat trapezoidPath(); used for the piano's 3D desk perspective. */
export function trapezoidPath(
  ctx: CanvasRenderingContext2D,
  topHalfW: number,
  botHalfW: number,
  topY: number,
  botY: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(-topHalfW + r, topY);
  ctx.lineTo(topHalfW - r, topY);
  ctx.quadraticCurveTo(topHalfW, topY, topHalfW + 1, topY + r);
  ctx.lineTo(botHalfW, botY - r);
  ctx.quadraticCurveTo(botHalfW, botY, botHalfW - r, botY);
  ctx.lineTo(-botHalfW + r, botY);
  ctx.quadraticCurveTo(-botHalfW, botY, -botHalfW, botY - r);
  ctx.lineTo(-topHalfW - 1, topY + r);
  ctx.quadraticCurveTo(-topHalfW, topY, -topHalfW + r, topY);
  ctx.closePath();
}
