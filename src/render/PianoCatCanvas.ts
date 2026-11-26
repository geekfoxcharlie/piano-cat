import {
  BODY_SLICES,
  drawLimeEyes,
  roundRect,
  Spring,
  spinePoint,
  trapezoidPath,
  type SpineOptions,
  type Vec2,
} from '../core/kurocat-adapted.ts';
import type {
  Hand,
  PlaybackSnapshot,
  Score,
  VisualNoteEvent,
} from '../core/types.ts';
import { midiToLabel } from '../music/scores.ts';
import {
  BLACK_MIDIS,
  PIANO,
  WHITE_MIDIS,
  keyGeometry,
  keyPath,
} from './PianoGeometry.ts';

const W = 960;
const H = 600;
const PET_VIEW = { x: 140, y: 60, w: 680, h: 580 } as const;
const CAT = { centerX: 480, topY: 96, height: 282 } as const;
const BOOK = { x: 374, y: 440, w: 212, h: 82 } as const;
const REST_LEFT_X = 392;
const REST_RIGHT_X = 568;
const REST_PAW_Y = PIANO.keyY + 8;
const PAGE_TURN_DURATION_MS = 780;

interface Paw {
  side: Hand;
  x: Spring;
  y: Spring;
  targetX: number;
  targetY: number;
  glow: number;
}

interface KeyPress {
  until: number;
  durationMs: number;
  side: Hand;
  velocity: number;
}

interface Bubble {
  x: number;
  y: number;
  label: string;
  createdAt: number;
  lifetime: number;
  side: Hand;
}

interface Sparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  createdAt: number;
  lifetime: number;
  glyph: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function projectPianoX(x: number): number {
  return PIANO.centerX + (x - PIANO.centerX) * 1.0;
}

export class PianoCatCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private snapshotProvider: () => PlaybackSnapshot;
  private score: Score;
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cssWidth = W;
  private cssHeight = H;
  private dpr = 1;
  private lastFrameMs = 0;
  private petMode = true;

  private sway = new Spring(0, 2.0, 0.74);
  private bounce = new Spring(0, 4.4, 0.68);
  private squash = new Spring(0, 3.6, 0.72);
  private headTilt = new Spring(0, 2.4, 0.78);
  private gazeX = new Spring(0, 3.0, 0.82);
  private gazeY = new Spring(0, 3.0, 0.82);
  private tieSwing = new Spring(0, 6.2, 0.70);

  private leftPaw: Paw;
  private rightPaw: Paw;
  private cursorX = 0.5;
  private cursorY = 0.5;
  private cursorLastMoveAt = Number.NEGATIVE_INFINITY;
  private pageLastMoveAt = Number.NEGATIVE_INFINITY;
  private pageTurnProgress = 0;
  private flippingPage = false;
  private tiePatUntil = Number.NEGATIVE_INFINITY;
  private typingEnergy = 0;

  private pendingNotes: VisualNoteEvent[] = [];
  private keyPresses = new Map<number, KeyPress>();
  private bubbles: Bubble[] = [];
  private sparkles: Sparkle[] = [];

  constructor(
    canvas: HTMLCanvasElement,
    snapshotProvider: () => PlaybackSnapshot,
    score: Score,
    options?: { petMode?: boolean },
  ) {
    this.canvas = canvas;
    this.petMode = options?.petMode ?? true;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is required');
    this.ctx = ctx;
    this.snapshotProvider = snapshotProvider;
    this.score = score;

    this.leftPaw = {
      side: 'left',
      x: new Spring(REST_LEFT_X, 8.4, 0.80),
      y: new Spring(REST_PAW_Y, 8.4, 0.80),
      targetX: REST_LEFT_X,
      targetY: REST_PAW_Y,
      glow: 0,
    };
    this.rightPaw = {
      side: 'right',
      x: new Spring(REST_RIGHT_X, 8.4, 0.80),
      y: new Spring(REST_PAW_Y, 8.4, 0.80),
      targetX: REST_RIGHT_X,
      targetY: REST_PAW_Y,
      glow: 0,
    };

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  public setScore(score: Score): void {
    this.score = score;
    this.pendingNotes = [];
    this.keyPresses.clear();
    this.bubbles = [];
    this.leftPaw.targetX = REST_LEFT_X;
    this.leftPaw.targetY = REST_PAW_Y;
    this.rightPaw.targetX = REST_RIGHT_X;
    this.rightPaw.targetY = REST_PAW_Y;
  }

  public start(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    const frame = (now: number) => {
      this.update(now);
      this.draw(now);
      this.rafId = requestAnimationFrame(frame);
    };
    this.rafId = requestAnimationFrame(frame);
  }

  public stop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.resizeObserver?.disconnect();
  }

  public onNoteEvent(event: VisualNoteEvent): void {
    this.pendingNotes.push(event);
  }

  public onMouseMove(nx: number, ny: number, nowMs = performance.now()): void {
    const x = clamp(nx, 0, 1);
    const y = clamp(ny, 0, 1);
    if (Math.hypot(x - this.cursorX, y - this.cursorY) < 0.003) return;
    this.cursorX = x;
    this.cursorY = y;
    this.cursorLastMoveAt = nowMs;
  }

  public onMouseDown(button: 'left' | 'right', nowMs = performance.now()): void {
    if (button === 'left') {
      const edgeX = BOOK.x + BOOK.w - 18;
      const edgeY = BOOK.y + 8;
      for (let i = 0; i < 5; i++) this.spawnSparkle(edgeX, edgeY, nowMs, 1.1);
      this.pageLastMoveAt = nowMs;
      this.pageTurnProgress = 0;
      return;
    }

    const tieX = CAT.centerX;
    const tieY = CAT.topY + CAT.height * 0.43 + 28;
    for (let i = 0; i < 4; i++) this.spawnSparkle(tieX, tieY, nowMs, 0.9);
    this.tiePatUntil = nowMs + 680;
    this.tieSwing.kick(5.4);
  }

  private spawnSparkle(x: number, y: number, nowMs: number, intensity: number): void {
    const angle = Math.random() * Math.PI * 2;
    const speed = (0.5 + Math.random() * 1.4) * intensity;
    this.sparkles.push({
      x: x + (Math.random() - 0.5) * 18,
      y: y + (Math.random() - 0.5) * 18,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 0.5,
      size: 9 + Math.random() * 8,
      createdAt: nowMs,
      lifetime: 1_050 + Math.random() * 750,
      glyph: Math.random() > 0.5 ? '♪' : '♫',
    });
    if (this.sparkles.length > 42) this.sparkles.splice(0, this.sparkles.length - 42);
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.cssWidth = Math.max(1, rect.width || W);
    this.cssHeight = Math.max(1, rect.height || H);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.cssWidth * this.dpr);
    this.canvas.height = Math.round(this.cssHeight * this.dpr);
  }

  private activateNote(event: VisualNoteEvent, now: number): void {
    // Cat faces the viewer: musical right hand (treble) is on viewer's left (`leftPaw`),
    // musical left hand (bass) is on viewer's right (`rightPaw`).
    let side: Hand = event.hand === 'right' ? 'left' : 'right';
    if (this.flippingPage && side === 'right') side = 'left';
    if (now < this.tiePatUntil && side === 'left') side = 'right';
    const key = keyGeometry(event.midi);
    const keyX = projectPianoX(key.x + key.w * 0.5);
    const keyY = key.black
      ? PIANO.keyY + PIANO.keyH * 0.52
      : PIANO.keyY + 12;
    const paw = side === 'left' ? this.leftPaw : this.rightPaw;
    paw.targetX = keyX;
    paw.targetY = keyY;
    paw.glow = 1;

    const visibleDuration = clamp(event.durationMs + 170, 220, 1_200);
    this.keyPresses.set(event.midi, {
      until: now + visibleDuration,
      durationMs: visibleDuration,
      side,
      velocity: event.velocity,
    });
    if (event.hand === 'right' && this.bubbles.length < 10) {
      this.bubbles.push({
        x: keyX,
        y: keyY - 14,
        label: midiToLabel(event.midi),
        createdAt: now,
        lifetime: 760,
        side,
      });
    }

    this.typingEnergy = Math.min(1.25, this.typingEnergy + 0.34 * event.velocity);
    this.bounce.kick((side === 'left' ? -1 : 1) * 0.75);
    this.sway.kick((side === 'left' ? -1 : 1) * 0.65);
    this.squash.kick(1.1);
  }

  private update(now: number): void {
    const dt = clamp((now - this.lastFrameMs) / 1_000, 0.001, 0.05);
    this.lastFrameMs = now;

    this.flippingPage = now - this.pageLastMoveAt < PAGE_TURN_DURATION_MS;
    const rawProgress = this.flippingPage
      ? clamp((now - this.pageLastMoveAt) / PAGE_TURN_DURATION_MS, 0, 1)
      : 0;
    // Smooth ease-in-out one-way progression (0 -> 1, never reverses).
    this.pageTurnProgress = this.flippingPage
      ? rawProgress * rawProgress * (3 - 2 * rawProgress)
      : 0;
    const pageProgress = this.pageTurnProgress;
    const pattingTie = now < this.tiePatUntil;
    const lookingAtCursor = now - this.cursorLastMoveAt < 6_000;
    const pageLean = this.flippingPage ? Math.sin(pageProgress * Math.PI) * 0.24 : 0;
    this.sway.step(pageLean + (pattingTie ? -0.14 : 0) + Math.sin(now * 0.0016) * 0.025, dt);
    this.bounce.step(0, dt);
    this.squash.step(0, dt);
    this.headTilt.step(pageLean * 0.22 + (pattingTie ? -0.07 : 0) + Math.sin(now * 0.0009) * 0.025, dt);
    const gazeTargetX = this.flippingPage
      ? 0.22 - pageProgress * 0.42
      : pattingTie
        ? -0.08
        : lookingAtCursor ? (this.cursorX - 0.5) * 1.5 : 0;
    const gazeTargetY = this.flippingPage
      ? 0.44
      : pattingTie
        ? 0.46
        : lookingAtCursor ? (this.cursorY - 0.5) * 1.1 : 0.1;
    this.gazeX.step(gazeTargetX, dt);
    this.gazeY.step(gazeTargetY, dt);
    this.tieSwing.step(0, dt);
    this.typingEnergy = Math.max(0, this.typingEnergy - dt * 1.35);

    for (let i = this.pendingNotes.length - 1; i >= 0; i--) {
      const event = this.pendingNotes[i]!;
      if (event.atMs <= now) {
        this.activateNote(event, now);
        this.pendingNotes.splice(i, 1);
      }
    }

    if (!this.flippingPage) {
      this.rightPaw.targetY = clamp(this.rightPaw.targetY, PIANO.keyY - 15, PIANO.keyY + 8);
      if (this.rightPaw.glow <= 0.01 && this.typingEnergy < 0.04) {
        this.rightPaw.targetX += (REST_RIGHT_X - this.rightPaw.targetX) * dt * 2.2;
      }
    } else {
      const arcX = BOOK.x + BOOK.w - 22 - pageProgress * (BOOK.w * 0.62);
      const arcY = BOOK.y + 8 - Math.sin(pageProgress * Math.PI) * 26;
      this.rightPaw.targetX = arcX;
      this.rightPaw.targetY = arcY;
    }
    if (pattingTie) {
      const breath = Math.sin(now * 0.0022) * 1.7;
      const neck = spinePoint(0.42, breath, this.spineOptions(breath));
      const patBob = Math.sin(((this.tiePatUntil - now) / 680) * Math.PI * 2) * 4;
      this.leftPaw.targetX = neck.x - 4;
      this.leftPaw.targetY = neck.y + 32 + patBob;
      this.leftPaw.glow = 0.85;
    } else if (this.typingEnergy < 0.04) {
      this.leftPaw.targetX += (REST_LEFT_X - this.leftPaw.targetX) * dt * 2.2;
      this.leftPaw.targetY += (REST_PAW_Y - this.leftPaw.targetY) * dt * 2.2;
    }

    for (const paw of [this.leftPaw, this.rightPaw]) {
      paw.x.step(paw.targetX, dt);
      paw.y.step(paw.targetY, dt);
      paw.glow = Math.max(0, paw.glow - dt * 2.4);
    }

    for (const [midi, press] of this.keyPresses) {
      if (press.until < now) this.keyPresses.delete(midi);
    }
    this.bubbles = this.bubbles.filter((bubble) => now - bubble.createdAt < bubble.lifetime);
    this.sparkles = this.sparkles.filter((sparkle) => now - sparkle.createdAt < sparkle.lifetime);
    for (const sparkle of this.sparkles) {
      const t = (now - sparkle.createdAt) / sparkle.lifetime;
      sparkle.x += sparkle.vx * dt * 60;
      sparkle.y += sparkle.vy * dt * 60;
      sparkle.vy -= 0.008 * (1 - t);
    }
  }

  private draw(now: number): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.petMode) {
      ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
      const scale = Math.min(this.cssWidth / PET_VIEW.w, this.cssHeight / PET_VIEW.h);
      const offsetX = (this.cssWidth - PET_VIEW.w * scale) / 2 - PET_VIEW.x * scale;
      const offsetY = (this.cssHeight - PET_VIEW.h * scale) / 2 - PET_VIEW.y * scale;
      ctx.setTransform(
        this.dpr * scale, 0, 0, this.dpr * scale,
        this.dpr * offsetX, this.dpr * offsetY,
      );
    } else {
      const scale = Math.min(this.cssWidth / W, this.cssHeight / H);
      const offsetX = (this.cssWidth - W * scale) / 2;
      const offsetY = (this.cssHeight - H * scale) / 2;
      ctx.fillStyle = '#fffaf1';
      ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);
      ctx.setTransform(
        this.dpr * scale, 0, 0, this.dpr * scale,
        this.dpr * offsetX, this.dpr * offsetY,
      );
    }

    const snapshot = this.snapshotProvider();
    if (!this.petMode) {
      this.drawBackground(ctx, now);
      this.drawScorePanel(ctx, snapshot);
    }
    this.drawCat(ctx, now);
    this.drawPiano(ctx, now);
    this.drawMusicBook(ctx, snapshot);
    this.drawArms(ctx, now);
    this.drawPageTurn(ctx, now);
    this.drawBubbles(ctx, now);
    this.drawSparkles(ctx, now);
  }

  private drawBackground(ctx: CanvasRenderingContext2D, now: number): void {
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#fffbf3');
    bg.addColorStop(0.56, '#fbf1de');
    bg.addColorStop(1, '#f3e4ca');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(480, 310, 40, 480, 310, 430);
    glow.addColorStop(0, 'rgba(255, 246, 220, 0.82)');
    glow.addColorStop(1, 'rgba(255, 246, 220, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.strokeStyle = 'rgba(181, 149, 94, 0.10)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 6; i++) {
      const y = 330 + i * 38 + Math.sin(now * 0.0004 + i) * 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(250, y - 18, 710, y + 18, W, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawScorePanel(ctx: CanvasRenderingContext2D, snapshot: PlaybackSnapshot): void {
    const x = 26, y = 26, w = 306, h = 172;
    ctx.save();
    ctx.shadowColor = 'rgba(93, 68, 34, 0.16)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = 'rgba(255, 253, 247, 0.96)';
    roundRect(ctx, x, y, w, h, 18);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = '#e6d5b8';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#332c24';
    ctx.font = '700 17px "PingFang SC", system-ui, sans-serif';
    ctx.fillText(snapshot.score.title, x + 18, y + 28);
    ctx.fillStyle = '#927e63';
    ctx.font = '500 10px "PingFang SC", system-ui, sans-serif';
    ctx.fillText(`${snapshot.score.composer} · ${snapshot.score.bpm} BPM · 1击=${snapshot.score.unitBeats}拍`, x + 18, y + 46);

    const staffX = x + 20;
    const staffW = w - 40;
    const staffTop = y + 66;
    const lineGap = 10;
    ctx.strokeStyle = '#d5c4a9';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const yy = staffTop + i * lineGap;
      ctx.beginPath();
      ctx.moveTo(staffX, yy);
      ctx.lineTo(staffX + staffW, yy);
      ctx.stroke();
    }

    const windowBeats = Math.min(8, snapshot.score.barBeats * 2);
    const total = snapshot.score.totalBeats;
    const windowStart = Math.floor(snapshot.currentBeat / windowBeats) * windowBeats;
    const mapX = (beat: number) => staffX + (beat / windowBeats) * staffW;
    const mapY = (midi: number) => staffTop + 42 - clamp((midi - 48) / 38, 0, 1) * 42;

    ctx.strokeStyle = 'rgba(181, 158, 122, 0.45)';
    ctx.lineWidth = 1;
    for (let bar = snapshot.score.barBeats; bar < windowBeats; bar += snapshot.score.barBeats) {
      const bx = mapX(bar);
      ctx.beginPath();
      ctx.moveTo(bx, staffTop);
      ctx.lineTo(bx, staffTop + 40);
      ctx.stroke();
    }

    for (const note of snapshot.score.notes) {
      const localBeat = ((note.beat - windowStart) % total + total) % total;
      if (localBeat >= windowBeats) continue;
      const nx = mapX(localBeat);
      const ny = mapY(note.midi);
      const isBass = note.hand === 'left';
      ctx.fillStyle = isBass ? 'rgba(132, 110, 78, 0.55)' : '#4d4235';
      ctx.beginPath();
      ctx.ellipse(nx, ny, 4.4, 3.2, -0.35, 0, Math.PI * 2);
      ctx.fill();
      if (!isBass) {
        ctx.strokeStyle = '#4d4235';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(nx + 4, ny);
        ctx.lineTo(nx + 4, ny - 13);
        ctx.stroke();
      }
    }

    const playheadBeat = ((snapshot.currentBeat - windowStart) % total + total) % total;
    const px = mapX(clamp(playheadBeat, 0, windowBeats));
    ctx.strokeStyle = snapshot.state === 'playing' ? '#c59337' : 'rgba(197, 147, 55, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, staffTop - 4);
    ctx.lineTo(px, staffTop + 48);
    ctx.stroke();
    ctx.fillStyle = '#c59337';
    ctx.beginPath();
    ctx.arc(px, staffTop - 6, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#8a7965';
    ctx.font = '600 10px "PingFang SC", system-ui, sans-serif';
    ctx.fillText(`第 ${Math.floor(snapshot.currentBeat) + 1} 拍 / 共 ${total} 拍`, x + 18, y + h - 15);
    ctx.textAlign = 'right';
    ctx.fillText(snapshot.state === 'playing' ? '正在演奏' : snapshot.state === 'paused' ? '暂停点已保留' : '等待击键', x + w - 18, y + h - 15);
    ctx.restore();
  }

  private drawMusicBook(ctx: CanvasRenderingContext2D, _snapshot: PlaybackSnapshot): void {
    const { x, y, w, h } = BOOK;
    const centerX = x + w * 0.5;
    // Standing upright on the piano's lower ledge, tilted slightly toward the viewer
    // so the cat reads the open V-shaped pages while the audience sees the angled back.
    const topFlare = 7;
    const vDrop = 6;
    const topL = x - topFlare;
    const topR = x + w + topFlare;
    const botL = x + 3;
    const botR = x + w - 3;
    const spineTopY = y + vDrop;
    const spineBotY = y + h + 2;
    const outerTopY = y;
    const outerBotY = y + h - 4;

    ctx.save();

    // Music stand bracket & ebony shelf supporting the upright book from below.
    ctx.fillStyle = '#141418';
    roundRect(ctx, x - 14, y + h - 2, w + 28, 10, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(212, 175, 102, 0.72)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(x - 8, y + h + 3);
    ctx.lineTo(x + w + 8, y + h + 3);
    ctx.stroke();

    // Thick cream sheet-music page stacks rising above the upright cover (facing cat).
    ctx.fillStyle = '#fbf4e4';
    ctx.beginPath();
    ctx.moveTo(topL + 4, outerTopY - 7);
    ctx.lineTo(centerX, spineTopY - 5);
    ctx.lineTo(topR - 4, outerTopY - 7);
    ctx.lineTo(botR - 4, outerBotY);
    ctx.lineTo(centerX, spineBotY);
    ctx.lineTo(botL + 4, outerBotY);
    ctx.closePath();
    ctx.fill();

    // Subtle page-edge lines showing paper thickness.
    ctx.strokeStyle = 'rgba(186, 166, 132, 0.55)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(topL + 6, outerTopY - 4);
    ctx.lineTo(centerX, spineTopY - 2);
    ctx.lineTo(topR - 6, outerTopY - 4);
    ctx.stroke();

    // Turning page (0 -> 1) is drawn BEHIND the hardcover back so the cover
    // naturally occludes the lower portion while the arched top peeks above it.
    if (this.flippingPage && this.pageTurnProgress > 0.01 && this.pageTurnProgress < 0.99) {
      const flip = this.pageTurnProgress;
      const arch = Math.sin(flip * Math.PI);
      const lift = arch * 28;
      const span = w * 0.43;
      const outerX = centerX + Math.cos(flip * Math.PI) * span;
      const outerTopPageY = outerTopY - 8 - lift;

      const pageGrad = ctx.createLinearGradient(outerX, outerTopPageY, centerX, spineTopY + 18);
      pageGrad.addColorStop(0, '#fffef9');
      pageGrad.addColorStop(1, '#e5d5b6');

      ctx.save();
      ctx.shadowColor = 'rgba(55, 36, 18, 0.28)';
      ctx.shadowBlur = 9;
      ctx.fillStyle = pageGrad;
      ctx.beginPath();
      ctx.moveTo(centerX, spineTopY + 12);
      ctx.lineTo(centerX, spineTopY - 3);
      ctx.quadraticCurveTo((centerX + outerX) * 0.5, outerTopPageY - 9, outerX, outerTopPageY);
      ctx.quadraticCurveTo(
        outerX + (flip < 0.5 ? 5 : -5),
        (outerTopPageY + spineTopY + 14) * 0.5,
        outerX * 0.88 + centerX * 0.12,
        spineTopY + 14,
      );
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(182, 145, 76, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    // Left & right angled hardcover wings forming a 3D standing V-spine from behind.
    ctx.shadowColor = 'rgba(14, 10, 8, 0.45)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;

    const leftCover = ctx.createLinearGradient(topL, outerTopY, centerX, spineBotY);
    leftCover.addColorStop(0, '#3a2b27');
    leftCover.addColorStop(1, '#281d1a');
    ctx.fillStyle = leftCover;
    ctx.beginPath();
    ctx.moveTo(topL, outerTopY);
    ctx.lineTo(centerX, spineTopY);
    ctx.lineTo(centerX, spineBotY);
    ctx.lineTo(botL, outerBotY);
    ctx.closePath();
    ctx.fill();

    const rightCover = ctx.createLinearGradient(centerX, spineTopY, topR, outerBotY);
    rightCover.addColorStop(0, '#4a3731');
    rightCover.addColorStop(1, '#2d211d');
    ctx.fillStyle = rightCover;
    ctx.beginPath();
    ctx.moveTo(centerX, spineTopY);
    ctx.lineTo(topR, outerTopY);
    ctx.lineTo(botR, outerBotY);
    ctx.lineTo(centerX, spineBotY);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // Gold spine crease & cover trim.
    ctx.strokeStyle = 'rgba(218, 180, 108, 0.58)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(topL, outerTopY);
    ctx.lineTo(centerX, spineTopY);
    ctx.lineTo(topR, outerTopY);
    ctx.moveTo(centerX, spineTopY);
    ctx.lineTo(centerX, spineBotY);
    ctx.stroke();

    ctx.fillStyle = 'rgba(222, 186, 114, 0.55)';
    ctx.textAlign = 'center';
    ctx.font = '600 8.5px Georgia, serif';
    ctx.fillText('♪  SCORE  ♪', centerX, y + h * 0.62);
    ctx.restore();
  }

  private spineOptions(breath: number): SpineOptions {
    return {
      centerX: CAT.centerX,
      topY: CAT.topY,
      height: CAT.height,
      lean: this.sway.x,
      sway: this.sway.x,
      bounce: this.bounce.x,
      squash: this.squash.x,
      hunch: this.typingEnergy,
    };
  }

  private drawCat(ctx: CanvasRenderingContext2D, now: number): void {
    const breath = Math.sin(now * 0.0022) * 1.7;
    const options = this.spineOptions(breath);
    const head = spinePoint(0.24, breath, options);
    const tilt = this.headTilt.x;
    const leftPts: Vec2[] = [];
    const rightPts: Vec2[] = [];
    const bellySwell = 1 + this.typingEnergy * 0.035;

    for (const slice of BODY_SLICES) {
      const sp = spinePoint(slice.t, breath, options);
      const hw = slice.hw * (slice.t > 0.45 ? bellySwell : 1);
      if (slice.t <= 0.38) {
        const tiltW = slice.t <= 0.30 ? 1 : (0.42 - slice.t) / 0.12;
        const ang = tilt * tiltW;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const relY = sp.y - head.y;
        const lx0 = -hw;
        const rx0 = hw;
        leftPts.push({
          x: head.x + lx0 * cosA - relY * sinA,
          y: head.y + lx0 * sinA + relY * cosA,
        });
        rightPts.push({
          x: head.x + rx0 * cosA - relY * sinA,
          y: head.y + rx0 * sinA + relY * cosA,
        });
      } else {
        leftPts.push({ x: sp.x - hw, y: sp.y });
        rightPts.push({ x: sp.x + hw, y: sp.y });
      }
    }

    const crownRelY = spinePoint(0.11, breath, options).y - head.y;
    const crown = {
      x: head.x - crownRelY * Math.sin(tilt),
      y: head.y + crownRelY * Math.cos(tilt),
    };
    const base = spinePoint(1, breath, options);

    // Draw the fluffy pure-white tail BEHIND the tuxedo body so it emerges
    // naturally from behind the cat's back with no cutout hole in the suit.
    const hip = spinePoint(0.82, breath, options);
    const tailWave = Math.sin(now * 0.0028) * (10 + this.typingEnergy * 8);
    const tailTipX = hip.x + 86 + tailWave;
    const tailTipY = hip.y - 98;
    ctx.save();
    ctx.shadowColor = 'rgba(66, 50, 32, 0.14)';
    ctx.shadowBlur = 10;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 17;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(hip.x + 38, hip.y - 4);
    ctx.bezierCurveTo(hip.x + 112, hip.y - 4, hip.x + 124, hip.y - 74, tailTipX, tailTipY);
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(218, 211, 198, 0.45)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(hip.x + 56, hip.y + 2);
    ctx.quadraticCurveTo(hip.x + 106, hip.y - 6, tailTipX - 3, tailTipY + 4);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.shadowColor = 'rgba(66, 50, 32, 0.16)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;

    const traceBody = () => {
      ctx.beginPath();
      ctx.moveTo(leftPts[0]!.x + 12 * Math.cos(tilt) + 6 * Math.sin(tilt), leftPts[0]!.y + 12 * Math.sin(tilt) - 6 * Math.cos(tilt));
      ctx.quadraticCurveTo(crown.x, crown.y - 8, rightPts[0]!.x - 12 * Math.cos(tilt) + 6 * Math.sin(tilt), rightPts[0]!.y - 12 * Math.sin(tilt) - 6 * Math.cos(tilt));
      ctx.lineTo(rightPts[0]!.x, rightPts[0]!.y);
      for (let i = 0; i < rightPts.length - 1; i++) {
        const p0 = rightPts[i]!;
        const p1 = rightPts[i + 1]!;
        ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      }
      const lastR = rightPts.at(-1)!;
      const lastL = leftPts.at(-1)!;
      ctx.lineTo(lastR.x, lastR.y);
      ctx.quadraticCurveTo(base.x, base.y + 6, lastL.x, lastL.y);
      for (let i = leftPts.length - 1; i > 0; i--) {
        const p0 = leftPts[i]!;
        const p1 = leftPts[i - 1]!;
        ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
      }
      ctx.lineTo(leftPts[0]!.x, leftPts[0]!.y);
      ctx.closePath();
    };

    traceBody();
    const fur = ctx.createRadialGradient(head.x, head.y - 6, 20, head.x, head.y + 38, 175);
    fur.addColorStop(0, '#ffffff');
    fur.addColorStop(0.80, '#fdfbf7');
    fur.addColorStop(1, '#f6f1e8');
    ctx.fillStyle = fur;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Pure-white aristocrat cat wearing a tailored black evening tuxedo & crimson silk tie.
    const neckPoint = spinePoint(0.41, breath, options);
    const chestPoint = spinePoint(0.66, breath, options);
    ctx.save();
    traceBody();
    ctx.clip();

    // Full black tuxedo jacket wrapping shoulders & torso cleanly.
    const tuxGrad = ctx.createLinearGradient(neckPoint.x, neckPoint.y, base.x, base.y);
    tuxGrad.addColorStop(0, '#1e2129');
    tuxGrad.addColorStop(0.55, '#171920');
    tuxGrad.addColorStop(1, '#101217');
    ctx.fillStyle = tuxGrad;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 75, neckPoint.y - 4);
    ctx.quadraticCurveTo(neckPoint.x, neckPoint.y + 8, neckPoint.x + 75, neckPoint.y - 4);
    ctx.lineTo(base.x + 90, base.y + 10);
    ctx.lineTo(base.x - 90, base.y + 10);
    ctx.closePath();
    ctx.fill();

    // Crisp white dress shirt V-front.
    const shirtGrad = ctx.createLinearGradient(neckPoint.x, neckPoint.y, chestPoint.x, chestPoint.y + 72);
    shirtGrad.addColorStop(0, '#ffffff');
    shirtGrad.addColorStop(1, '#eef1f6');
    ctx.fillStyle = shirtGrad;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 22, neckPoint.y - 2);
    ctx.lineTo(neckPoint.x + 22, neckPoint.y - 2);
    ctx.lineTo(chestPoint.x + 12, chestPoint.y + 60);
    ctx.quadraticCurveTo(chestPoint.x, chestPoint.y + 74, chestPoint.x - 12, chestPoint.y + 60);
    ctx.closePath();
    ctx.fill();

    // Satin tuxedo lapels framing the shirt.
    ctx.fillStyle = '#2d323e';
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 36, neckPoint.y - 3);
    ctx.lineTo(neckPoint.x - 16, neckPoint.y - 1);
    ctx.lineTo(chestPoint.x - 4, chestPoint.y + 62);
    ctx.lineTo(chestPoint.x - 30, chestPoint.y + 40);
    ctx.lineTo(chestPoint.x - 21, chestPoint.y + 22);
    ctx.lineTo(chestPoint.x - 36, chestPoint.y + 16);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(neckPoint.x + 36, neckPoint.y - 3);
    ctx.lineTo(neckPoint.x + 16, neckPoint.y - 1);
    ctx.lineTo(chestPoint.x + 4, chestPoint.y + 62);
    ctx.lineTo(chestPoint.x + 30, chestPoint.y + 40);
    ctx.lineTo(chestPoint.x + 21, chestPoint.y + 22);
    ctx.lineTo(chestPoint.x + 36, chestPoint.y + 16);
    ctx.closePath();
    ctx.fill();

    // Subtle satin lapel trim.
    ctx.strokeStyle = 'rgba(138, 150, 174, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 16, neckPoint.y);
    ctx.lineTo(chestPoint.x - 4, chestPoint.y + 61);
    ctx.moveTo(neckPoint.x + 16, neckPoint.y);
    ctx.lineTo(chestPoint.x + 4, chestPoint.y + 61);
    ctx.stroke();

    // Folded white dress-shirt collar wings under the chin.
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#d3d9e3';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 20, neckPoint.y - 2);
    ctx.lineTo(neckPoint.x - 3, neckPoint.y + 3);
    ctx.lineTo(neckPoint.x - 14, neckPoint.y + 14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(neckPoint.x + 20, neckPoint.y - 2);
    ctx.lineTo(neckPoint.x + 3, neckPoint.y + 3);
    ctx.lineTo(neckPoint.x + 14, neckPoint.y + 14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Pocket square accent on the left breast.
    ctx.fillStyle = '#f8f9fc';
    ctx.beginPath();
    ctx.moveTo(chestPoint.x + 26, chestPoint.y + 18);
    ctx.lineTo(chestPoint.x + 33, chestPoint.y + 9);
    ctx.lineTo(chestPoint.x + 41, chestPoint.y + 15);
    ctx.lineTo(chestPoint.x + 42, chestPoint.y + 19);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(182, 42, 60, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(chestPoint.x + 25, chestPoint.y + 19);
    ctx.lineTo(chestPoint.x + 43, chestPoint.y + 19);
    ctx.stroke();

    // Royal crimson silk necktie with Windsor knot and gold tie bar.
    ctx.save();
    ctx.translate(neckPoint.x, neckPoint.y + 3);
    ctx.rotate(this.tieSwing.x * 0.042);
    const tieGrad = ctx.createLinearGradient(-8, 0, 8, 52);
    tieGrad.addColorStop(0, '#be2d3f');
    tieGrad.addColorStop(0.5, '#9d2030');
    tieGrad.addColorStop(1, '#751522');
    ctx.fillStyle = tieGrad;
    ctx.beginPath();
    ctx.moveTo(-7.5, 4);
    ctx.lineTo(0, -1);
    ctx.lineTo(7.5, 4);
    ctx.lineTo(4.5, 13);
    ctx.lineTo(-4.5, 13);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-4.5, 13);
    ctx.lineTo(4.5, 13);
    ctx.lineTo(7.5, 47);
    ctx.lineTo(0, 56);
    ctx.lineTo(-7.5, 47);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 200, 206, 0.32)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-1.5, 16);
    ctx.lineTo(-2.5, 45);
    ctx.stroke();
    // Gold tie clip
    ctx.fillStyle = '#e1bc62';
    roundRect(ctx, -6, 29, 12, 2.6, 1.2);
    ctx.fill();
    ctx.restore();
    ctx.restore();

    // Plush round pure-white head, ears, and noble face.
    ctx.save();
    ctx.translate(head.x, head.y);
    ctx.rotate(tilt);

    // Soft pure-white muzzle & cheek glow without creating hard edges.
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(0, 16, 36, 17, 0, 0, Math.PI * 2);
    ctx.fill();

    // Perky fluffy white ears with soft rose-pink interiors & white ear tufts.
    for (const side of [-1, 1] as const) {
      ctx.save();
      ctx.translate(side * 36, -30);
      ctx.rotate(side * 0.14);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(side * 20, 22);
      ctx.bezierCurveTo(side * 21, -8, side * 14, -26, side * 4, -24);
      ctx.bezierCurveTo(side * -9, -20, side * -18, -7, side * -22, 10);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f6c5cd';
      ctx.beginPath();
      ctx.moveTo(side * 12, 12);
      ctx.bezierCurveTo(side * 12, -3, side * 7, -15, side * 2, -13);
      ctx.bezierCurveTo(side * -5, -10, side * -10, -2, side * -11, 9);
      ctx.closePath();
      ctx.fill();
      // Tiny white fluffy ear tuft
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(side * -6, 12);
      ctx.quadraticCurveTo(side * 2, 1, side * 7, 10);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const blinkPhase = now % 4_600;
    const blink = blinkPhase < 95 ? Math.sin((blinkPhase / 95) * Math.PI) * 0.96 : 0;
    const pattingTie = now < this.tiePatUntil;
    drawLimeEyes(
      ctx,
      0,
      -5,
      this.gazeX.x,
      this.gazeY.x,
      blink,
      this.flippingPage ? 0.65 : 0.30,
      '#4b87cf',
      pattingTie,
    );

    // Soft rosy cheek blushes.
    ctx.fillStyle = 'rgba(244, 162, 174, 0.38)';
    ctx.beginPath();
    ctx.ellipse(-34, 13, 9.5, 5.2, 0, 0, Math.PI * 2);
    ctx.ellipse(34, 13, 9.5, 5.2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Graceful delicate whiskers.
    ctx.strokeStyle = 'rgba(155, 146, 136, 0.62)';
    ctx.lineWidth = 1.05;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const wy = 13 + i * 5;
      ctx.beginPath();
      ctx.moveTo(-36, wy);
      ctx.quadraticCurveTo(-46, wy - 1, -55, wy + 2 + i * 1.4);
      ctx.moveTo(36, wy);
      ctx.quadraticCurveTo(46, wy - 1, 55, wy + 2 + i * 1.4);
      ctx.stroke();
    }

    // Cute sculpted coral-pink nose with tiny shine.
    ctx.fillStyle = '#ef8f9b';
    ctx.beginPath();
    ctx.moveTo(-4.5, 9.5);
    ctx.quadraticCurveTo(0, 7.5, 4.5, 9.5);
    ctx.quadraticCurveTo(3.5, 14, 0, 14.8);
    ctx.quadraticCurveTo(-3.5, 14, -4.5, 9.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.beginPath();
    ctx.ellipse(-1.2, 10.3, 1.3, 0.7, -0.3, 0, Math.PI * 2);
    ctx.fill();

    // Crisp cute :3 mouth.
    ctx.strokeStyle = '#685954';
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    ctx.moveTo(-6.5, 17.5);
    ctx.quadraticCurveTo(-3.2, 21.2, 0, 17.6);
    ctx.quadraticCurveTo(3.2, 21.2, 6.5, 17.5);
    ctx.stroke();
    ctx.restore();
    ctx.restore();
  }

  private drawPiano(ctx: CanvasRenderingContext2D, now: number): void {
    // Main grand-piano lacquered ebony case with glossy sheen.
    ctx.save();
    ctx.translate(PIANO.centerX, PIANO.y + PIANO.h * 0.5);
    ctx.shadowColor = 'rgba(46, 31, 18, 0.30)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 12;
    const caseGrad = ctx.createLinearGradient(-PIANO.w * 0.5, -PIANO.h * 0.5, PIANO.w * 0.5, PIANO.h * 0.5);
    caseGrad.addColorStop(0, '#2a282e');
    caseGrad.addColorStop(0.35, '#19181d');
    caseGrad.addColorStop(0.65, '#242329');
    caseGrad.addColorStop(1, '#121216');
    ctx.fillStyle = caseGrad;
    trapezoidPath(ctx, PIANO.w * 0.485, PIANO.w * 0.515, -PIANO.h * 0.5, PIANO.h * 0.5, 11);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#cfa85f';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    // Front keyslip lip closest to the cat (top edge of the keys).
    const keyslipGrad = ctx.createLinearGradient(0, PIANO.y, 0, PIANO.keyY - 2);
    keyslipGrad.addColorStop(0, '#1e1d22');
    keyslipGrad.addColorStop(1, '#121216');
    ctx.fillStyle = keyslipGrad;
    roundRect(ctx, PIANO.x + 10, PIANO.y + 4, PIANO.w - 20, PIANO.keyY - PIANO.y - 6, 4);
    ctx.fill();

    // Classic keybed recess + signature crimson acoustic-piano felt strip behind keys (viewer side).
    const bed = ctx.createLinearGradient(0, PIANO.keyY - 6, 0, PIANO.keyY + PIANO.keyH + 10);
    bed.addColorStop(0, '#0d0d10');
    bed.addColorStop(1, '#18171b');
    ctx.fillStyle = bed;
    roundRect(ctx, PIANO.x + 8, PIANO.keyY - 6, PIANO.w - 16, PIANO.keyH + 16, 5);
    ctx.fill();

    ctx.fillStyle = '#8b1d2b';
    ctx.fillRect(PIANO.x + 13, PIANO.keyY + PIANO.keyH + 1, PIANO.w - 26, 4);

    // Polished rosewood/mahogany cheekblocks flanking left and right ends of the keyboard.
    for (const side of ['left', 'right'] as const) {
      const cx = side === 'left' ? PIANO.x + 8 : PIANO.x + PIANO.w - 15;
      const cheekGrad = ctx.createLinearGradient(cx, PIANO.keyY, cx + 7, PIANO.keyY + PIANO.keyH);
      cheekGrad.addColorStop(0, '#4f2c24');
      cheekGrad.addColorStop(1, '#2b1612');
      ctx.fillStyle = cheekGrad;
      roundRect(ctx, cx, PIANO.keyY - 3, 7, PIANO.keyH + 5, 2);
      ctx.fill();
    }

    const drawKey = (midi: number, nowMs: number) => {
      const key = keyGeometry(midi);
      const press = this.keyPresses.get(midi);
      const pressAmount = press ? clamp((press.until - nowMs) / press.durationMs, 0, 1) : 0;
      const black = key.black;
      const glow = pressAmount > 0.02;
      const top = black ? (glow ? '#dfb75e' : '#18181c') : (glow ? '#f5d47d' : '#fffdf7');
      const side = black ? (glow ? '#8a6721' : '#08080a') : (glow ? '#bd943f' : '#cfc8b8');
      keyPath(ctx, key, black ? pressAmount * 2 : pressAmount * 2.5);
      ctx.fillStyle = side;
      ctx.fill();
      keyPath(ctx, { ...key, y: key.y - 2 }, black ? pressAmount * 2 : pressAmount * 2.5);
      const topGrad = ctx.createLinearGradient(0, key.y, 0, key.y + key.h);
      topGrad.addColorStop(0, top);
      topGrad.addColorStop(1, black ? (glow ? '#a87f2d' : '#2d2d33') : (glow ? '#d6ac52' : '#ece6d9'));
      ctx.fillStyle = topGrad;
      ctx.fill();
      if (black && !glow) {
        // Subtle 3D bevel sheen on top of each black key.
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        keyPath(ctx, {
          ...key,
          x: key.x + 2,
          w: Math.max(2, key.w - 4),
          y: key.y,
          h: key.h * 0.72,
        }, pressAmount * 2);
        ctx.fill();
      }
      if (glow) {
        ctx.save();
        ctx.globalAlpha = 0.24 + pressAmount * 0.34;
        ctx.shadowColor = '#e4b548';
        ctx.shadowBlur = 15;
        keyPath(ctx, key);
        ctx.strokeStyle = '#e4b548';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }
    };

    for (const midi of WHITE_MIDIS) drawKey(midi, now);
    for (const midi of BLACK_MIDIS) drawKey(midi, now);

    const backCase = ctx.createLinearGradient(0, PIANO.keyY + PIANO.keyH + 6, 0, PIANO.y + PIANO.h);
    backCase.addColorStop(0, '#17171b');
    backCase.addColorStop(0.45, '#252429');
    backCase.addColorStop(1, '#141418');
    ctx.fillStyle = backCase;
    roundRect(
      ctx,
      PIANO.x + 8,
      PIANO.keyY + PIANO.keyH + 6,
      PIANO.w - 16,
      PIANO.y + PIANO.h - (PIANO.keyY + PIANO.keyH + 12),
      6,
    );
    ctx.fill();
    ctx.strokeStyle = 'rgba(220, 182, 109, 0.72)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PIANO.x + 14, PIANO.keyY + PIANO.keyH + 12);
    ctx.lineTo(PIANO.x + PIANO.w - 14, PIANO.keyY + PIANO.keyH + 12);
    ctx.stroke();

    // Brass maker emblem on the back of the piano facing the viewer.
    ctx.fillStyle = 'rgba(224, 188, 114, 0.78)';
    ctx.textAlign = 'center';
    ctx.font = '600 8.5px Georgia, serif';
    ctx.fillText('PIANO  CAT', PIANO.centerX, PIANO.y + PIANO.h - 14);
    ctx.restore();
  }

  private drawArms(ctx: CanvasRenderingContext2D, now: number): void {
    const breath = Math.sin(now * 0.0022) * 1.7;
    const options = this.spineOptions(breath);
    const shoulderY = 0.50;
    const leftShoulder = spinePoint(shoulderY, breath, options);
    const rightShoulder = spinePoint(shoulderY, breath, options);

    const drawArm = (paw: Paw, shoulder: Vec2) => {
      const sx = shoulder.x + (paw.side === 'left' ? -46 : 46);
      const sy = shoulder.y + 4;
      const px = paw.x.x;
      const py = paw.y.x;
      const midX = (sx + px) * 0.5 + (paw.side === 'left' ? -26 : 26);
      const midY = Math.max(sy, py) + 18;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#1b1e26';
      ctx.lineWidth = 22;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(midX, midY, px, py);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(130, 144, 168, 0.30)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx + (paw.side === 'left' ? -5 : 5), sy + 6);
      ctx.quadraticCurveTo(midX, midY + 4, px, py - 2);
      ctx.stroke();

      // Crisp white shirt cuff with tiny gold cufflink, then a pure-white fluffy paw.
      const angle = paw.side === 'left' ? -0.15 : 0.15;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(px + (paw.side === 'left' ? 4 : -4), py + 1, 13, 7, angle, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#e0bc64';
      ctx.beginPath();
      ctx.arc(px + (paw.side === 'left' ? 11 : -11), py + 2, 1.8, 0, Math.PI * 2);
      ctx.fill();

      const pawGrad = ctx.createRadialGradient(px - 2, py - 3, 2, px, py, 16);
      pawGrad.addColorStop(0, '#ffffff');
      pawGrad.addColorStop(1, '#f0ebe2');
      ctx.fillStyle = pawGrad;
      ctx.beginPath();
      ctx.ellipse(px, py, 15.5, 10.5, angle, 0, Math.PI * 2);
      ctx.fill();

      // Subtle toe crease lines on the pure white paw.
      ctx.strokeStyle = 'rgba(195, 184, 170, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px - 4, py + 2);
      ctx.lineTo(px - 5, py + 7);
      ctx.moveTo(px + 4, py + 2);
      ctx.lineTo(px + 5, py + 7);
      ctx.stroke();

      if (paw.glow > 0.02) {
        ctx.globalAlpha = paw.glow * 0.72;
        ctx.fillStyle = '#e5b54d';
        ctx.beginPath();
        ctx.ellipse(px, py - 2, 7.5, 3.4, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };

    drawArm(this.leftPaw, leftShoulder);
    drawArm(this.rightPaw, rightShoulder);
  }

  private drawPageTurn(ctx: CanvasRenderingContext2D, now: number): void {
    const flip = this.pageTurnProgress;
    if (!this.flippingPage || flip <= 0.03 || flip >= 0.97) return;
    const edgeX = BOOK.x + BOOK.w * 0.5 + Math.cos(flip * Math.PI) * (BOOK.w * 0.44);
    const edgeY = BOOK.y - 6 - Math.sin(flip * Math.PI) * 26;
    ctx.save();
    ctx.globalAlpha = Math.sin(flip * Math.PI) * 0.68;

    ctx.strokeStyle = 'rgba(205, 165, 86, 0.72)';
    ctx.lineWidth = 1.3;
    for (let i = 0; i < 2; i++) {
      const radius = 12 + i * 8 + Math.sin(now * 0.015 + i) * 2;
      ctx.beginPath();
      ctx.arc(edgeX, edgeY, radius, -Math.PI * 0.85, -Math.PI * 0.15);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawBubbles(ctx: CanvasRenderingContext2D, now: number): void {
    ctx.save();
    for (const bubble of this.bubbles) {
      const t = clamp((now - bubble.createdAt) / bubble.lifetime, 0, 1);
      const y = bubble.y - t * 52;
      const alpha = t < 0.12 ? t / 0.12 : 1 - Math.max(0, (t - 0.72) / 0.28);
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.fillStyle = bubble.side === 'left' ? '#fff4cd' : '#f5e08d';
      ctx.strokeStyle = 'rgba(169, 128, 54, 0.55)';
      ctx.lineWidth = 1;
      roundRect(ctx, bubble.x - 18, y - 11, 36, 22, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#5f4927';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bubble.label, bubble.x, y);
    }
    ctx.restore();
  }

  private drawSparkles(ctx: CanvasRenderingContext2D, now: number): void {
    ctx.save();
    ctx.font = '700 14px Georgia, serif';
    ctx.textAlign = 'center';
    for (const sparkle of this.sparkles) {
      const t = clamp((now - sparkle.createdAt) / sparkle.lifetime, 0, 1);
      ctx.globalAlpha = (1 - t) * 0.78;
      ctx.fillStyle = t < 0.5 ? '#c89a48' : '#9f7b3f';
      ctx.font = `700 ${sparkle.size}px Georgia, serif`;
      ctx.fillText(sparkle.glyph, sparkle.x, sparkle.y);
    }
    ctx.restore();
  }
}
