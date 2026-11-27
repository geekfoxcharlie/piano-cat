import {
  BODY_SLICES,
  drawLimeEyes,
  roundRect,
  Spring,
  spinePoint,
  type SpineOptions,
  type Vec2,
  trapezoidPath,
} from '../core/kurocat-adapted.ts';
import type {
  Hand,
  PlaybackSnapshot,
  Score,
  VisualNoteEvent,
} from '../core/types.ts';
import {
  drawDancingNote,
  drawProjectedPageStaff,
  pageSpanBars,
  pickDancingNoteVariant,
  samplePageMelody,
  shouldAutoTurnPage,
  spellMidi,
  type DancingNoteVariant,
  type PageQuad,
} from './notation.ts';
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
const PAGE_TURN_DURATION_MS = 920;
const MANUAL_TIE_DURATION_MS = 760;

interface Paw {
  side: Hand;
  x: Spring;
  y: Spring;
  targetX: number;
  targetY: number;
  glow: number;
  poseBlend: number;
}

interface KeyPress {
  until: number;
  durationMs: number;
  side: Hand;
  velocity: number;
}

interface DancingNote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  createdAt: number;
  lifetime: number;
  variant: DancingNoteVariant;
  accidental: 'sharp' | 'flat' | null;
  hand: Hand;
  highRegister: boolean;
  phase: number;
  spinDir: number;
  baseScale: number;
}

type SparkleKind = 'note' | 'glint' | 'heart';

interface Sparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  createdAt: number;
  lifetime: number;
  glyph: string;
  kind: SparkleKind;
}

interface ProjectedPage {
  quad: PageQuad;
  ctrlTopX: number;
  ctrlTopY: number;
  ctrlOuterX: number;
  ctrlOuterY: number;
  cosPhi: number;
  sinPhi: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function projectPianoX(x: number): number {
  return PIANO.centerX + (x - PIANO.centerX) * 1.0;
}

/**
 * True 3D perspective projection of a spine-hinged turning music sheet.
 * The V-book spine sits closest to the viewer (`centerX`); pages open away
 * toward the cat (`z = R * sin(phi)`) with camera elevation pitch & foreshortening.
 */
function projectTurningPage(progress: number): ProjectedPage {
  const centerX = BOOK.x + BOOK.w * 0.5;
  const spineTopY = BOOK.y + 1;
  const spineBotY = BOOK.y + BOOK.h - 2;
  const halfSpan = BOOK.w * 0.5 + 1;
  const restAngle = 0.22;

  let phi: number;
  let curlPeakY: number;
  let liftBonus = 0;

  if (progress < 0.16) {
    const t = smoothstep(progress / 0.16);
    phi = restAngle + t * 0.08;
    curlPeakY = t * 7;
    liftBonus = t * 3;
  } else if (progress <= 0.86) {
    const u = smoothstep((progress - 0.16) / 0.70);
    phi = lerp(restAngle + 0.08, Math.PI - restAngle - 0.04, u);
    curlPeakY = Math.sin(phi) * 11;
    liftBonus = Math.sin(phi) * 4;
  } else {
    const s = (progress - 0.86) / 0.14;
    const flutter = Math.sin(s * Math.PI) * (1 - s);
    phi = Math.PI - restAngle - flutter * 0.06;
    curlPeakY = flutter * 4;
    liftBonus = flutter * 2;
  }

  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const z = halfSpan * sinPhi;
  const x3d = halfSpan * cosPhi;
  const persp = 1 - z * 0.0013;

  const outerTopX = centerX + x3d * persp;
  const outerTopY = spineTopY - z * 0.26 - liftBonus;
  const outerBotX = centerX + x3d * persp * 0.97;
  const outerBotY = BOOK.y + BOOK.h - 4 - z * 0.22;

  const belly = sinPhi * 9;
  const ctrlTopX = centerX + (outerTopX - centerX) * 0.52 + belly;
  const ctrlTopY = lerp(spineTopY, outerTopY, 0.55) - curlPeakY;
  const ctrlOuterX = lerp(outerTopX, outerBotX, 0.5) + cosPhi * 3 + belly * 0.45;
  const ctrlOuterY = lerp(outerTopY, outerBotY, 0.5) - curlPeakY * 0.25;

  return {
    quad: {
      spineTop: { x: centerX, y: spineTopY },
      outerTop: { x: outerTopX, y: outerTopY },
      outerBot: { x: outerBotX, y: outerBotY },
      spineBot: { x: centerX, y: spineBotY },
      curlPeakY,
    },
    ctrlTopX,
    ctrlTopY,
    ctrlOuterX,
    ctrlOuterY,
    cosPhi,
    sinPhi,
  };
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
  private tailFlick = new Spring(0, 2.6, 0.58);
  private ribbonSwing = new Spring(0, 3.2, 0.55);
  private leftEarTwitch = new Spring(0, 11, 0.48);
  private rightEarTwitch = new Spring(0, 11, 0.48);

  private leftPaw: Paw;
  private rightPaw: Paw;
  private cursorX = 0.5;
  private cursorY = 0.5;
  private cursorLastMoveAt = Number.NEGATIVE_INFINITY;
  private pageLastMoveAt = Number.NEGATIVE_INFINITY;
  private pageTurnProgress = 0;
  private flippingPage = false;
  private pageTurnToken = 0;
  private countedTurnToken = -1;
  private pageIndex = 0;
  private nextTurnBar = -1;
  private deferAutoTurn = false;
  private prevBar = -1;
  private prevState: PlaybackSnapshot['state'] = 'idle';
  private lastNodAt = Number.NEGATIVE_INFINITY;
  private tiePatStartAt = Number.NEGATIVE_INFINITY;
  private tieGlintStartAt = Number.NEGATIVE_INFINITY;
  private petUntil = Number.NEGATIVE_INFINITY;
  private petSide = 1;
  private lastGlobalClickAt = Number.NEGATIVE_INFINITY;
  private typingEnergy = 0;
  private musicalImmersion = 0;
  private frameNow = 0;
  private snapshot: PlaybackSnapshot | null = null;
  private settling = false;
  private settleProgress = 0;
  private wasSettling = false;
  private clipSparked = false;
  private reading = false;
  private lastMelodyNoteAt = Number.NEGATIVE_INFINITY;
  private lastBassNoteAt = Number.NEGATIVE_INFINITY;
  private noteSpawnCount = 0;

  // Natural non-clockwork blinking & spontaneous ear twitches
  private nextBlinkAt = 2_400;
  private blinkStartAt = Number.NEGATIVE_INFINITY;
  private blinkDuration = 105;
  private doubleBlinkPending = false;
  private nextEarTwitchAt = 4_200;
  private sereneUntil = Number.NEGATIVE_INFINITY;
  private nextSereneCheckAt = 6_000;

  private pendingNotes: VisualNoteEvent[] = [];
  private keyPresses = new Map<number, KeyPress>();
  private dancingNotes: DancingNote[] = [];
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
      x: new Spring(REST_LEFT_X, 8.6, 0.80),
      y: new Spring(REST_PAW_Y, 8.6, 0.80),
      targetX: REST_LEFT_X,
      targetY: REST_PAW_Y,
      glow: 0,
      poseBlend: 0,
    };
    this.rightPaw = {
      side: 'right',
      x: new Spring(REST_RIGHT_X, 8.6, 0.80),
      y: new Spring(REST_PAW_Y, 8.6, 0.80),
      targetX: REST_RIGHT_X,
      targetY: REST_PAW_Y,
      glow: 0,
      poseBlend: 0,
    };

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  public setScore(score: Score): void {
    this.score = score;
    this.pendingNotes = [];
    this.keyPresses.clear();
    this.dancingNotes = [];
    this.pageIndex = 0;
    this.nextTurnBar = -1;
    this.deferAutoTurn = false;
    this.prevBar = -1;
    this.wasSettling = false;
    this.sereneUntil = Number.NEGATIVE_INFINITY;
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

  public onMouseDown(
    button: 'left' | 'right',
    meta?: { nx?: number; ny?: number; local?: boolean },
    nowMs = performance.now(),
  ): void {
    if (meta?.local && meta.nx !== undefined && meta.ny !== undefined) {
      const world = this.normalizedToWorld(meta.nx, meta.ny);
      const breath = Math.sin(nowMs * 0.0022) * 1.7;
      const head = spinePoint(0.24, breath, this.spineOptions());

      // Head / ears petting zone
      if (Math.hypot((world.x - head.x) / 68, (world.y - (head.y - 4)) / 56) <= 1) {
        this.startPetting(nowMs, world.x < head.x ? -1 : 1);
        return;
      }

      // Tie / chest zone
      if (Math.abs(world.x - CAT.centerX) <= 44 && world.y >= 204 && world.y <= 316) {
        this.startTiePat(nowMs);
        return;
      }

      // Music book zone
      if (
        world.x >= BOOK.x - 18 &&
        world.x <= BOOK.x + BOOK.w + 18 &&
        world.y >= BOOK.y - 26 &&
        world.y <= BOOK.y + BOOK.h + 16
      ) {
        this.startPageTurn(nowMs, 'manual');
        return;
      }

      // Fluffy tail zone
      const hip = spinePoint(0.82, breath, this.spineOptions());
      if (
        world.x >= hip.x + 36 &&
        world.x <= hip.x + 128 &&
        world.y >= hip.y - 115 &&
        world.y <= hip.y + 18
      ) {
        this.startTailWag(nowMs);
        return;
      }

      if (button === 'right') {
        this.startTiePat(nowMs);
      } else {
        this.startPageTurn(nowMs, 'manual');
      }
      return;
    }

    // Unfocused global mouse click: gentle debounce so normal desktop work stays serene
    if (button === 'right') {
      if (nowMs - this.tiePatStartAt > 1_500) this.startTiePat(nowMs);
      return;
    }
    if (nowMs - this.lastGlobalClickAt > 1_500) {
      this.lastGlobalClickAt = nowMs;
      this.startPageTurn(nowMs, 'manual');
    }
  }

  private normalizedToWorld(nx: number, ny: number): Vec2 {
    const px = nx * this.cssWidth;
    const py = ny * this.cssHeight;
    if (this.petMode) {
      const scale = Math.min(this.cssWidth / PET_VIEW.w, this.cssHeight / PET_VIEW.h);
      const offsetX = (this.cssWidth - PET_VIEW.w * scale) / 2 - PET_VIEW.x * scale;
      const offsetY = (this.cssHeight - PET_VIEW.h * scale) / 2 - PET_VIEW.y * scale;
      return { x: (px - offsetX) / scale, y: (py - offsetY) / scale };
    }
    const scale = Math.min(this.cssWidth / W, this.cssHeight / H);
    const offsetX = (this.cssWidth - W * scale) / 2;
    const offsetY = (this.cssHeight - H * scale) / 2;
    return { x: (px - offsetX) / scale, y: (py - offsetY) / scale };
  }

  private startPetting(nowMs: number, side: number): void {
    this.petUntil = nowMs + 1_150;
    this.petSide = side;
    this.headTilt.kick(side * -0.22);
    this.squash.kick(-0.55);
    this.tailFlick.kick(1.25);
    if (side < 0) this.leftEarTwitch.kick(-2.2);
    else this.rightEarTwitch.kick(2.2);

    const breath = Math.sin(nowMs * 0.0022) * 1.7;
    const head = spinePoint(0.24, breath, this.spineOptions());
    for (let i = 0; i < 3; i++) {
      this.spawnSparkle(head.x + side * 14, head.y - 26, nowMs, 0.85, i === 1 ? 'note' : 'heart');
    }
  }

  private startTailWag(nowMs: number): void {
    this.tailFlick.kick(2.5);
    this.squash.kick(-0.45);
    this.leftEarTwitch.kick(-1.5);
    this.rightEarTwitch.kick(1.5);
    const breath = Math.sin(nowMs * 0.0022) * 1.7;
    const hip = spinePoint(0.82, breath, this.spineOptions());
    this.spawnSparkle(hip.x + 86, hip.y - 84, nowMs, 0.85, 'note');
    this.spawnSparkle(hip.x + 92, hip.y - 96, nowMs, 0.75, 'heart');
  }

  private startTiePat(nowMs: number): void {
    this.tiePatStartAt = nowMs;
    this.tieGlintStartAt = nowMs + MANUAL_TIE_DURATION_MS * 0.42;
    this.tieSwing.kick(4.6);
    this.squash.kick(-0.55);
    this.tailFlick.kick(0.95);
    const breath = Math.sin(nowMs * 0.0022) * 1.7;
    const neck = spinePoint(0.38, breath, this.spineOptions());
    for (let i = 0; i < 3; i++) {
      this.spawnSparkle(neck.x, neck.y + 28, nowMs, 0.78, 'glint');
    }
  }

  private spawnSparkle(
    x: number,
    y: number,
    nowMs: number,
    intensity: number,
    kind: SparkleKind = 'note',
  ): void {
    const angle = Math.random() * Math.PI * 2;
    const speed = (0.4 + Math.random() * 1.2) * intensity;
    const glyph =
      kind === 'heart' ? '♥' : kind === 'glint' ? '✦' : Math.random() > 0.5 ? '♪' : '♫';
    this.sparkles.push({
      x: x + (Math.random() - 0.5) * 16,
      y: y + (Math.random() - 0.5) * 14,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 0.48,
      size: kind === 'glint' ? 10 + Math.random() * 6 : 9 + Math.random() * 7,
      createdAt: nowMs,
      lifetime: kind === 'glint' ? 820 + Math.random() * 380 : 1_050 + Math.random() * 680,
      glyph,
      kind,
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

  private startPageTurn(nowMs: number, kind: 'auto' | 'manual'): boolean {
    if (this.pageTurnToken > 0 && nowMs - this.pageLastMoveAt < PAGE_TURN_DURATION_MS) return false;
    const edgeX = BOOK.x + BOOK.w - 14;
    const edgeY = BOOK.y - 6;
    const count = kind === 'manual' ? 3 : 2;
    for (let i = 0; i < count; i++) {
      this.spawnSparkle(edgeX, edgeY, nowMs, kind === 'manual' ? 0.9 : 0.6, i === 0 ? 'glint' : 'note');
    }
    this.pageLastMoveAt = nowMs;
    this.pageTurnProgress = 0;
    this.pageTurnToken += 1;
    this.tailFlick.kick(kind === 'manual' ? 1.1 : 0.75);
    this.ribbonSwing.kick(kind === 'manual' ? -1.4 : -0.9);
    if (kind === 'manual') this.deferAutoTurn = true;
    return true;
  }

  private recomputePageTurn(now: number): void {
    const elapsed = now - this.pageLastMoveAt;
    this.flippingPage = this.pageTurnToken > 0 && elapsed >= 0 && elapsed < PAGE_TURN_DURATION_MS;
    this.pageTurnProgress = this.flippingPage ? clamp(elapsed / PAGE_TURN_DURATION_MS, 0, 1) : 0;
    if (
      this.pageTurnToken > 0 &&
      elapsed >= PAGE_TURN_DURATION_MS * 0.96 &&
      this.countedTurnToken !== this.pageTurnToken
    ) {
      this.pageIndex += 1;
      this.countedTurnToken = this.pageTurnToken;
    }
  }

  private activateNote(event: VisualNoteEvent, now: number): void {
    // Cat faces viewer: musical right hand (treble) is viewer's left (`leftPaw`),
    // musical left hand (bass) is viewer's right (`rightPaw`).
    let side: Hand = event.hand === 'right' ? 'left' : 'right';
    const pattingTie = now - this.tiePatStartAt < MANUAL_TIE_DURATION_MS;
    const leftBusy = this.settling || pattingTie;
    const rightBusy = this.flippingPage;
    if (side === 'left' && leftBusy) side = 'right';

    const key = keyGeometry(event.midi);
    const keyX = projectPianoX(key.x + key.w * 0.5);
    const keyY = key.black ? PIANO.keyY + PIANO.keyH * 0.52 : PIANO.keyY + 12;

    // While rightPaw turns a page, keep leftPaw gracefully on treble keys
    // instead of pulling both paws onto the center book.
    if (!(side === 'right' && rightBusy)) {
      const paw = side === 'left' ? this.leftPaw : this.rightPaw;
      const reachableX =
        side === 'left'
          ? Math.min(keyX, PIANO.centerX + 26)
          : Math.max(keyX, PIANO.centerX - 26);
      paw.targetX = reachableX;
      paw.targetY = keyY;
      paw.glow = 1;
    }

    const visibleDuration = clamp(event.durationMs + 170, 220, 1_200);
    this.keyPresses.set(event.midi, {
      until: now + visibleDuration,
      durationMs: visibleDuration,
      side,
      velocity: event.velocity,
    });

    if (event.hand === 'right') {
      this.pushDancingNote(event, keyX, keyY, now);
    } else if (event.velocity >= 0.34 && now - this.lastBassNoteAt > 340) {
      this.pushDancingNote(event, keyX, keyY, now);
    }

    this.typingEnergy = Math.min(1.25, this.typingEnergy + 0.34 * event.velocity);
    this.bounce.kick((side === 'left' ? -1 : 1) * 0.72);
    this.sway.kick((side === 'left' ? -1 : 1) * 0.62);
    this.squash.kick(1.02);
    this.ribbonSwing.kick((side === 'left' ? -1 : 1) * 0.25);
  }

  private pushDancingNote(
    event: VisualNoteEvent,
    keyX: number,
    keyY: number,
    now: number,
  ): void {
    if (this.dancingNotes.length >= 9) return;
    const isMelody = event.hand === 'right';
    const isChord = isMelody && now - this.lastMelodyNoteAt < 30;
    if (isMelody && !isChord && now - this.lastMelodyNoteAt < 75) return;

    const idx = this.noteSpawnCount++;
    const fanDir = isChord ? (idx % 2 === 0 ? -1 : 1) : (Math.random() < 0.5 ? -1 : 1);
    const spawnX = clamp(
      keyX + (isChord ? fanDir * 14 : (Math.random() - 0.5) * 10),
      PIANO.x + 26,
      PIANO.x + PIANO.w - 26,
    );
    const spawnY = keyY - 24;
    const { accidental } = spellMidi(event.midi, this.score.accidentalStyle);

    this.dancingNotes.push({
      x: spawnX,
      y: spawnY,
      vx: isMelody
        ? fanDir * (isChord ? 0.56 : 0.26) + (Math.random() - 0.5) * 0.22
        : (Math.random() - 0.5) * 0.30,
      vy: isMelody
        ? -(1.90 + event.velocity * 1.05)
        : -(1.50 + event.velocity * 0.75),
      createdAt: now,
      lifetime: isMelody ? 1_220 : 1_060,
      variant: pickDancingNoteVariant(event.durationBeats, idx),
      accidental,
      hand: event.hand,
      highRegister: event.midi >= 74,
      phase: idx * 1.37,
      spinDir: idx % 2 === 0 ? 1 : -1,
      baseScale: isMelody ? 1.16 + event.velocity * 0.22 : 1.00,
    });

    if (isMelody) this.lastMelodyNoteAt = now;
    else this.lastBassNoteAt = now;
  }

  private updateNaturalBehavior(now: number, playing: boolean): void {
    if (now >= this.nextBlinkAt) {
      this.blinkStartAt = now;
      this.blinkDuration = 95 + Math.random() * 40;
      if (this.doubleBlinkPending) {
        this.doubleBlinkPending = false;
        this.nextBlinkAt = now + 2_600 + Math.random() * 3_200;
      } else if (Math.random() < 0.22) {
        this.doubleBlinkPending = true;
        this.nextBlinkAt = now + 220;
      } else {
        this.nextBlinkAt = now + 2_400 + Math.random() * 3_400;
      }
    }

    if (now >= this.nextEarTwitchAt) {
      const pickLeft = Math.random() < 0.5;
      if (pickLeft) this.leftEarTwitch.kick((Math.random() < 0.5 ? -1 : 1) * 1.4);
      else this.rightEarTwitch.kick((Math.random() < 0.5 ? -1 : 1) * 1.4);
      this.nextEarTwitchAt = now + 3_400 + Math.random() * 4_200;
    }

    if (playing && now >= this.nextSereneCheckAt) {
      this.nextSereneCheckAt = now + 5_500 + Math.random() * 4_000;
      if (this.musicalImmersion > 0.45 && this.score.bpm <= 95 && Math.random() < 0.45) {
        this.sereneUntil = now + 1_100 + Math.random() * 700;
      }
    }
  }

  private update(now: number): void {
    const dt = clamp((now - this.lastFrameMs) / 1_000, 0.001, 0.05);
    this.lastFrameMs = now;
    this.frameNow = now;
    const breath = Math.sin(now * 0.0022) * 1.7;

    this.recomputePageTurn(now);
    const snapshot = this.snapshotProvider();
    this.snapshot = snapshot;
    this.settling = snapshot.settling;
    this.settleProgress = snapshot.settleProgress;
    const wasSettling = this.wasSettling;

    if (this.settling && !wasSettling) {
      this.tieSwing.kick(1.5);
      this.squash.kick(-0.95);
      this.tailFlick.kick(1.05);
      this.clipSparked = false;
    }
    if (this.settling && this.settleProgress > 0.44 && !this.clipSparked) {
      this.tieGlintStartAt = now;
      const neck = spinePoint(0.38, breath, this.spineOptions());
      this.spawnSparkle(neck.x, neck.y + 34, now, 0.55, 'glint');
      this.spawnSparkle(neck.x + 6, neck.y + 30, now, 0.45, 'glint');
      this.clipSparked = true;
    }
    if (!this.settling) this.clipSparked = false;
    if (!this.settling && wasSettling) {
      this.leftPaw.targetX = REST_LEFT_X;
      this.leftPaw.targetY = REST_PAW_Y;
    }
    this.wasSettling = this.settling;

    const playing = snapshot.state === 'playing';
    this.musicalImmersion += ((playing ? 1 : 0) - this.musicalImmersion) * dt * 1.8;
    this.updateNaturalBehavior(now, playing);

    const bar = Math.floor(snapshot.currentBeat / Math.max(0.5, snapshot.score.barBeats));
    const span = pageSpanBars(snapshot.score.bpm, snapshot.score.barBeats);
    const pattingTie = now - this.tiePatStartAt < MANUAL_TIE_DURATION_MS;
    const tieProgress = this.settling
      ? this.settleProgress
      : pattingTie
        ? clamp((now - this.tiePatStartAt) / MANUAL_TIE_DURATION_MS, 0, 1)
        : -1;
    const doingTieGesture = tieProgress >= 0;

    if (snapshot.state === 'idle') {
      if (this.prevState !== 'idle') {
        this.pageIndex = 0;
        this.nextTurnBar = -1;
      }
    } else if (playing) {
      const wrapped = this.prevBar >= 0 && bar < this.prevBar - 1;
      if (this.nextTurnBar < 0 || wrapped || this.deferAutoTurn) {
        this.nextTurnBar = bar + span;
        this.deferAutoTurn = false;
      }
      const busy = this.flippingPage || doingTieGesture;
      if (shouldAutoTurnPage({ playing: true, barIndex: bar, nextBar: this.nextTurnBar, busy })) {
        if (this.startPageTurn(now, 'auto')) this.recomputePageTurn(now);
        this.nextTurnBar = bar + span;
      }
      if (
        this.prevBar >= 0 &&
        bar !== this.prevBar &&
        !doingTieGesture &&
        !this.flippingPage &&
        now - this.lastNodAt > 1_500
      ) {
        this.headTilt.kick(bar % 2 === 0 ? 0.28 : -0.22);
        this.bounce.kick(-0.24);
        this.lastNodAt = now;
      }
      if (snapshot.isFinalBar && !this.flippingPage && now - this.lastNodAt > 900) {
        this.headTilt.kick(0.24);
        this.lastNodAt = now;
      }
    }
    this.prevBar = playing ? bar : -1;
    this.prevState = snapshot.state;

    const pageProgress = this.pageTurnProgress;
    const petting = now < this.petUntil;
    const lookingAtCursor = now - this.cursorLastMoveAt < (playing || doingTieGesture ? 2_200 : 6_000);
    const anticipatingPage =
      playing &&
      this.nextTurnBar > 0 &&
      bar >= this.nextTurnBar - 1 &&
      !this.flippingPage &&
      !doingTieGesture;
    this.reading =
      (playing || anticipatingPage) &&
      !lookingAtCursor &&
      !this.flippingPage &&
      !doingTieGesture &&
      !petting;

    const pageLean = this.flippingPage ? Math.sin(pageProgress * Math.PI) * 0.22 : 0;
    const scan = Math.sin(now * 0.00115);
    const tieLean = doingTieGesture
      ? Math.sin(tieProgress * Math.PI) * 0.08
      : 0;
    const petLean = petting ? this.petSide * 0.1 : 0;
    const handBias =
      playing && !this.flippingPage && !doingTieGesture
        ? clamp(((this.leftPaw.targetX + this.rightPaw.targetX) * 0.5 - PIANO.centerX) / 340, -0.26, 0.26)
        : 0;

    this.sway.step(
      pageLean + tieLean + petLean + handBias + Math.sin(now * 0.0016) * 0.025,
      dt,
    );
    this.bounce.step(0, dt);
    this.squash.step(doingTieGesture && tieProgress < 0.72 ? -0.18 : 0, dt);
    this.headTilt.step(
      pageLean * 0.22 +
        (doingTieGesture ? -0.05 * Math.sin(tieProgress * Math.PI) : 0) +
        (petting ? this.petSide * -0.14 : 0) +
        (this.reading ? scan * 0.065 : 0) +
        Math.sin(now * 0.0009) * 0.025,
      dt,
    );

    const gazeTargetX = this.flippingPage
      ? 0.26 - pageProgress * 0.48
      : doingTieGesture
        ? -0.06
        : lookingAtCursor
          ? (this.cursorX - 0.5) * 1.5
          : this.reading
            ? scan * 0.22
            : 0;
    const gazeTargetY = this.flippingPage
      ? 0.48
      : doingTieGesture
        ? 0.58
        : lookingAtCursor
          ? (this.cursorY - 0.5) * 1.1
          : this.reading
            ? (anticipatingPage ? 0.52 : 0.44)
            : 0.1;

    this.gazeX.step(gazeTargetX, dt);
    this.gazeY.step(gazeTargetY, dt);
    this.tieSwing.step(0, dt);
    this.tailFlick.step(0, dt);
    this.ribbonSwing.step(Math.sin(now * 0.0018) * 0.25, dt);
    this.leftEarTwitch.step(0, dt);
    this.rightEarTwitch.step(0, dt);
    this.typingEnergy = Math.max(0, this.typingEnergy - dt * 1.35);

    for (let i = this.pendingNotes.length - 1; i >= 0; i--) {
      const event = this.pendingNotes[i]!;
      if (event.atMs <= now) {
        this.activateNote(event, now);
        this.pendingNotes.splice(i, 1);
      }
    }

    // Right paw (viewer's right = bass / page turner)
    if (!this.flippingPage) {
      if (doingTieGesture && tieProgress > 0.72) {
        // Synchronized two-paw upbeat breath right before beat 0
        const breathLift = Math.sin(((tieProgress - 0.72) / 0.28) * Math.PI) * 12;
        this.rightPaw.targetX = REST_RIGHT_X;
        this.rightPaw.targetY = REST_PAW_Y - breathLift;
      } else if (snapshot.isFinalBar && this.typingEnergy < 0.25) {
        this.rightPaw.targetY = REST_PAW_Y - 7;
      } else {
        this.rightPaw.targetY = clamp(this.rightPaw.targetY, PIANO.keyY - 15, PIANO.keyY + 8);
        if (this.rightPaw.glow <= 0.01 && this.typingEnergy < 0.04) {
          this.rightPaw.targetX += (REST_RIGHT_X - this.rightPaw.targetX) * dt * 2.2;
          this.rightPaw.targetY += (REST_PAW_Y - this.rightPaw.targetY) * dt * 2.2;
        }
      }
      this.rightPaw.poseBlend += (0 - this.rightPaw.poseBlend) * dt * 10;
    } else {
      const proj = projectTurningPage(pageProgress);
      const escortEnd = 0.56;
      const escortX = Math.max(BOOK.x + BOOK.w * 0.5 + 4, proj.quad.outerTop.x);
      const escortY = proj.quad.outerTop.y + 4;
      if (pageProgress < escortEnd) {
        this.rightPaw.targetX = escortX;
        this.rightPaw.targetY = escortY;
        this.rightPaw.poseBlend += (1 - this.rightPaw.poseBlend) * dt * 12;
      } else {
        const releaseT = smoothstep((pageProgress - escortEnd) / (1 - escortEnd));
        this.rightPaw.targetX = lerp(escortX, REST_RIGHT_X, releaseT);
        this.rightPaw.targetY = lerp(escortY, REST_PAW_Y, releaseT);
        this.rightPaw.poseBlend += ((1 - releaseT) - this.rightPaw.poseBlend) * dt * 10;
      }
    }

    // Left paw (viewer's left = treble / tie straightener)
    if (doingTieGesture) {
      const neck = spinePoint(0.38, breath, this.spineOptions());
      const knotX = neck.x - 5;
      const knotY = neck.y + 11;
      if (tieProgress < 0.26) {
        const u = smoothstep(tieProgress / 0.26);
        this.leftPaw.targetX = lerp(REST_LEFT_X, knotX, u);
        this.leftPaw.targetY = lerp(REST_PAW_Y, knotY, u);
        this.leftPaw.poseBlend += (u - this.leftPaw.poseBlend) * dt * 14;
      } else if (tieProgress < 0.58) {
        const u = (tieProgress - 0.26) / 0.32;
        const wiggle = Math.sin(u * Math.PI * 2.5) * 3.8 * (1 - u * 0.6);
        this.leftPaw.targetX = knotX + 2 + wiggle;
        this.leftPaw.targetY = knotY + smoothstep(u) * 24;
        this.leftPaw.poseBlend += (1 - this.leftPaw.poseBlend) * dt * 14;
      } else if (tieProgress < 0.76) {
        this.leftPaw.targetX = knotX + 2;
        this.leftPaw.targetY = knotY + 24;
        this.leftPaw.poseBlend += (1 - this.leftPaw.poseBlend) * dt * 12;
      } else {
        const u = smoothstep((tieProgress - 0.76) / 0.24);
        const breathLift = Math.sin(u * Math.PI) * 12;
        this.leftPaw.targetX = lerp(knotX + 2, REST_LEFT_X, u);
        this.leftPaw.targetY = lerp(knotY + 24, REST_PAW_Y - breathLift, u);
        this.leftPaw.poseBlend += ((1 - u) - this.leftPaw.poseBlend) * dt * 12;
      }
    } else {
      if (snapshot.isFinalBar && this.typingEnergy < 0.25) {
        this.leftPaw.targetY = REST_PAW_Y - 7;
      } else if (this.typingEnergy < 0.04) {
        this.leftPaw.targetX += (REST_LEFT_X - this.leftPaw.targetX) * dt * 2.2;
        this.leftPaw.targetY += (REST_PAW_Y - this.leftPaw.targetY) * dt * 2.2;
      }
      this.leftPaw.poseBlend += (0 - this.leftPaw.poseBlend) * dt * 10;
    }

    for (const paw of [this.leftPaw, this.rightPaw]) {
      paw.x.step(paw.targetX, dt);
      paw.y.step(paw.targetY, dt);
      paw.glow = Math.max(0, paw.glow - dt * 2.4);
    }

    for (const [midi, press] of this.keyPresses) {
      if (press.until < now) this.keyPresses.delete(midi);
    }
    this.dancingNotes = this.dancingNotes.filter((n) => now - n.createdAt < n.lifetime);
    for (const note of this.dancingNotes) {
      note.x += note.vx * dt * 60;
      note.y += note.vy * dt * 60;
      note.vx *= Math.pow(0.965, dt * 60);
      note.vy = Math.min(-0.32, note.vy + dt * 2.25);
    }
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

    const snapshot = this.snapshot ?? this.snapshotProvider();
    if (!this.petMode) {
      this.drawBackground(ctx, now);
      this.drawScorePanel(ctx, snapshot);
    }
    this.drawCat(ctx, now);
    this.drawPiano(ctx, now);
    this.drawMusicBook(ctx, snapshot, now);
    this.drawArms(ctx, now);
    this.drawDancingNotes(ctx, now);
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

  private drawMusicBook(ctx: CanvasRenderingContext2D, snapshot: PlaybackSnapshot, now: number): void {
    const { x, y, w, h } = BOOK;
    const centerX = x + w * 0.5;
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

    const span = pageSpanBars(snapshot.score.bpm, snapshot.score.barBeats);
    const totalPages = Math.max(2, Math.ceil(snapshot.score.totalBeats / (snapshot.score.barBeats * span)));
    const stackRatio = clamp((this.pageIndex % totalPages) / Math.max(1, totalPages - 1), 0, 1);
    const leftStackH = lerp(5, 10, stackRatio);
    const rightStackH = lerp(10, 5, stackRatio);

    ctx.save();

    // 1. Ebony music stand bracket & shelf supporting the book from below
    ctx.fillStyle = '#141418';
    roundRect(ctx, x - 14, y + h - 2, w + 28, 10, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(212, 175, 102, 0.72)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(x - 8, y + h + 3);
    ctx.lineTo(x + w + 8, y + h + 3);
    ctx.stroke();

    // 2. Stationary cream paper stacks with subtle open-book top bow & spine gutter
    const leftTopX = topL + 4;
    const leftTopY = outerTopY - leftStackH;
    const rightTopX = topR - 4;
    const rightTopY = outerTopY - rightStackH;
    const stackSpineY = spineTopY - 5;

    ctx.fillStyle = '#fbf4e4';
    ctx.beginPath();
    ctx.moveTo(leftTopX, leftTopY);
    ctx.quadraticCurveTo(lerp(leftTopX, centerX, 0.5), lerp(leftTopY, stackSpineY, 0.5) - 2.2, centerX, stackSpineY);
    ctx.quadraticCurveTo(lerp(centerX, rightTopX, 0.5), lerp(stackSpineY, rightTopY, 0.5) - 2.2, rightTopX, rightTopY);
    ctx.lineTo(botR - 4, outerBotY);
    ctx.lineTo(centerX, spineBotY);
    ctx.lineTo(botL + 4, outerBotY);
    ctx.closePath();
    ctx.fill();

    // Fine layered paper thickness striations & subtle central spine gutter shadow
    ctx.strokeStyle = 'rgba(182, 158, 120, 0.55)';
    ctx.lineWidth = 0.75;
    for (let layer = 1; layer <= 2; layer++) {
      const drop = layer * 2.3;
      ctx.beginPath();
      ctx.moveTo(leftTopX + 1, leftTopY + drop);
      ctx.quadraticCurveTo(lerp(leftTopX, centerX, 0.5), lerp(leftTopY, stackSpineY, 0.5) - 2 + drop * 0.85, centerX, stackSpineY + drop * 0.7);
      ctx.quadraticCurveTo(lerp(centerX, rightTopX, 0.5), lerp(stackSpineY, rightTopY, 0.5) - 2 + drop * 0.85, rightTopX - 1, rightTopY + drop);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(148, 122, 86, 0.35)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(centerX, stackSpineY);
    ctx.lineTo(centerX, spineTopY + 4);
    ctx.stroke();

    // 3. Spine-hinged 3D turning page drawn BEHIND the hardcover wings so the cover
    // naturally occludes its lower portion while the upper sheet emerges in true perspective!
    const p = this.pageTurnProgress;
    if (this.flippingPage && p > 0.02 && p < 0.98) {
      const proj = projectTurningPage(p);
      const { quad } = proj;
      const traceSheet = () => {
        ctx.beginPath();
        ctx.moveTo(quad.spineBot.x, quad.spineBot.y);
        ctx.lineTo(quad.spineTop.x, quad.spineTop.y);
        ctx.quadraticCurveTo(proj.ctrlTopX, proj.ctrlTopY, quad.outerTop.x, quad.outerTop.y);
        ctx.quadraticCurveTo(proj.ctrlOuterX, proj.ctrlOuterY, quad.outerBot.x, quad.outerBot.y);
        ctx.lineTo(quad.spineBot.x, quad.spineBot.y);
        ctx.closePath();
      };

      ctx.save();
      // Cast shadow onto the stationary stack underneath
      ctx.save();
      ctx.globalAlpha = Math.min(0.24, proj.sinPhi * 0.24);
      ctx.fillStyle = '#3a2815';
      ctx.beginPath();
      ctx.moveTo(quad.spineTop.x, quad.spineTop.y);
      ctx.lineTo(quad.outerTop.x, quad.outerTop.y + 4);
      ctx.lineTo(quad.outerBot.x, quad.outerBot.y);
      ctx.lineTo(quad.spineBot.x, quad.spineBot.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.shadowColor = 'rgba(34, 22, 10, 0.24)';
      ctx.shadowBlur = 9;
      ctx.shadowOffsetY = 3;
      const grad = ctx.createLinearGradient(quad.spineTop.x, quad.spineTop.y, quad.outerTop.x, quad.outerBot.y);
      if (proj.cosPhi >= 0) {
        grad.addColorStop(0, '#f3e5c9');
        grad.addColorStop(0.55, '#fffdf6');
        grad.addColorStop(1, '#eee0c2');
      } else {
        grad.addColorStop(0, '#fffdf6');
        grad.addColorStop(0.6, '#f6ead2');
        grad.addColorStop(1, '#e7d4b1');
      }
      ctx.fillStyle = grad;
      traceSheet();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      if (Math.abs(proj.cosPhi) > 0.16) {
        ctx.save();
        traceSheet();
        ctx.clip();
        const pageNotes = samplePageMelody(
          snapshot.score.notes,
          snapshot.score.totalBeats,
          snapshot.score.barBeats,
          snapshot.currentBeat,
          span,
          9,
        );
        drawProjectedPageStaff(ctx, quad, pageNotes, snapshot.score.accidentalStyle);
        ctx.restore();
      }

      ctx.strokeStyle = 'rgba(138, 105, 58, 0.72)';
      ctx.lineWidth = 1.05;
      traceSheet();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 252, 240, 0.86)';
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(quad.spineTop.x, quad.spineTop.y);
      ctx.quadraticCurveTo(proj.ctrlTopX, proj.ctrlTopY, quad.outerTop.x, quad.outerTop.y);
      ctx.stroke();

      if (proj.sinPhi > 0.35) {
        ctx.globalAlpha = proj.sinPhi * 0.42;
        ctx.strokeStyle = 'rgba(218, 178, 96, 0.85)';
        ctx.lineWidth = 1.0;
        const gleam = Math.sin(now * 0.01) * 1.1;
        ctx.beginPath();
        ctx.arc(quad.outerTop.x + proj.cosPhi * 2, quad.outerTop.y - 4 + gleam, 5.5, -Math.PI * 0.88, -Math.PI * 0.18);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Angled espresso-leather hardcover wings IN FRONT of the turning sheet base
    ctx.shadowColor = 'rgba(14, 10, 8, 0.45)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;

    const leftCover = ctx.createLinearGradient(topL, outerTopY, centerX, spineBotY);
    leftCover.addColorStop(0, '#3a2b27');
    leftCover.addColorStop(1, '#261b18');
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
    rightCover.addColorStop(1, '#2c201c');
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

    // Gold spine crease & cover trim
    ctx.strokeStyle = 'rgba(218, 180, 108, 0.58)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(topL, outerTopY);
    ctx.lineTo(centerX, spineTopY);
    ctx.lineTo(topR, outerTopY);
    ctx.moveTo(centerX, spineTopY);
    ctx.lineTo(centerX, spineBotY);
    ctx.stroke();

    // Raised gold-foil spine binding bands
    ctx.strokeStyle = 'rgba(224, 186, 110, 0.52)';
    ctx.lineWidth = 1.25;
    for (const frac of [0.44, 0.62, 0.80] as const) {
      const by = y + h * frac;
      ctx.beginPath();
      ctx.moveTo(centerX - 4.5, by);
      ctx.lineTo(centerX + 4.5, by);
      ctx.stroke();
    }

    // Subtle gilded corner flourishes on both angled hardcover wings
    ctx.strokeStyle = 'rgba(220, 182, 108, 0.34)';
    ctx.lineWidth = 0.85;
    // Left cover corner brackets
    ctx.beginPath();
    ctx.moveTo(topL + 8, outerTopY + 12);
    ctx.lineTo(topL + 7, outerTopY + 5);
    ctx.lineTo(topL + 16, outerTopY + 5.5);
    ctx.moveTo(botL + 9, outerBotY - 12);
    ctx.lineTo(botL + 8, outerBotY - 5);
    ctx.lineTo(botL + 17, outerBotY - 4.5);
    // Right cover corner brackets
    ctx.moveTo(topR - 8, outerTopY + 12);
    ctx.lineTo(topR - 7, outerTopY + 5);
    ctx.lineTo(topR - 16, outerTopY + 5.5);
    ctx.moveTo(botR - 9, outerBotY - 12);
    ctx.lineTo(botR - 8, outerBotY - 5);
    ctx.lineTo(botR - 17, outerBotY - 4.5);
    ctx.stroke();

    // Left cover wing: delicate gold-foil filigree oval with miniature ♫
    const leftWingX = centerX - w * 0.255;
    const wingY = y + h * 0.52;
    ctx.save();
    ctx.translate(leftWingX, wingY);
    ctx.rotate(0.04);
    ctx.strokeStyle = 'rgba(226, 188, 112, 0.42)';
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.ellipse(0, 0, 15, 11, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(232, 196, 122, 0.62)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 10.5px Georgia, serif';
    ctx.fillText('♫', 0, 0.5);
    ctx.restore();

    // Right cover wing: gold-foil embossed cat-crest + OPUS typography
    const rightWingX = centerX + w * 0.255;
    ctx.save();
    ctx.translate(rightWingX, wingY - 4);
    ctx.rotate(-0.04);
    // Cute embossed gold cat silhouette crest
    ctx.fillStyle = 'rgba(232, 196, 122, 0.78)';
    ctx.beginPath();
    ctx.ellipse(0, 1, 8.5, 6.6, 0, 0, Math.PI * 2);
    ctx.fill();
    // Pointed cat ears on crest
    ctx.beginPath();
    ctx.moveTo(-7.2, -2);
    ctx.lineTo(-6.2, -9.5);
    ctx.lineTo(-1.8, -4.5);
    ctx.moveTo(7.2, -2);
    ctx.lineTo(6.2, -9.5);
    ctx.lineTo(1.8, -4.5);
    ctx.fill();
    // Tiny dark cutout ♪ inside the gold crest
    ctx.fillStyle = '#382924';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 8.5px Georgia, serif';
    ctx.fillText('♪', 0, 1.4);
    // Gold-foil cover title below crest
    ctx.fillStyle = 'rgba(232, 196, 122, 0.72)';
    ctx.font = '600 6.5px Georgia, serif';
    ctx.fillText('O P U S', 0, 15);
    ctx.restore();

    // 5. Center-spine crimson silk bookmark ribbon draped cleanly from the top spine
    // above the embossed title — never piercing the shelf or hanging past the piano.
    const sway = this.ribbonSwing.x * 3.8;
    const ribTopY = spineTopY - 2;
    const ribLen = 25;
    ctx.fillStyle = '#9d2030';
    ctx.beginPath();
    ctx.moveTo(centerX - 2.4, ribTopY);
    ctx.lineTo(centerX + 2.4, ribTopY);
    ctx.quadraticCurveTo(centerX + 2.8 + sway * 0.5, ribTopY + ribLen * 0.5, centerX + 2.6 + sway, ribTopY + ribLen);
    ctx.lineTo(centerX + sway * 0.9, ribTopY + ribLen - 4.0);
    ctx.lineTo(centerX - 2.6 + sway, ribTopY + ribLen);
    ctx.quadraticCurveTo(centerX - 2.8 + sway * 0.5, ribTopY + ribLen * 0.5, centerX - 2.4, ribTopY);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(228, 190, 110, 0.65)';
    ctx.lineWidth = 0.65;
    ctx.stroke();

    ctx.restore();
  }

  private spineOptions(): SpineOptions {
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
    const options = this.spineOptions();
    const head = spinePoint(0.24, breath, options);
    const tilt = this.headTilt.x;
    const leftPts: Vec2[] = [];
    const rightPts: Vec2[] = [];
    const bellySwell = 1 + this.typingEnergy * 0.035;

    for (const slice of BODY_SLICES) {
      const sp = spinePoint(slice.t, breath, options);
      const hw = slice.hw * (slice.t > 0.45 ? bellySwell : 1);
      leftPts.push({ x: sp.x - hw, y: sp.y });
      rightPts.push({ x: sp.x + hw, y: sp.y });
    }

    const neckTop = spinePoint(0.33, breath, options);
    const base = spinePoint(1, breath, options);

    // Pure-white fluffy tail behind the tuxedo body with subtle porcelain rim
    const hip = spinePoint(0.82, breath, options);
    const tailWave = Math.sin(now * 0.0028) * (10 + this.typingEnergy * 8);
    const flick = this.tailFlick.x * 16;
    const tailTipX = hip.x + 86 + tailWave + flick;
    const tailTipY = hip.y - 98 - Math.abs(flick) * 0.25;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(202, 190, 174, 0.48)';
    ctx.lineWidth = 19;
    ctx.beginPath();
    ctx.moveTo(hip.x + 38, hip.y - 4);
    ctx.bezierCurveTo(hip.x + 112, hip.y - 4, hip.x + 124, hip.y - 74, tailTipX, tailTipY);
    ctx.stroke();
    ctx.shadowColor = 'rgba(66, 50, 32, 0.14)';
    ctx.shadowBlur = 10;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 17;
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

    // Sleek slender-neck-to-tailored-shoulders torso & tuxedo
    ctx.save();
    ctx.shadowColor = 'rgba(66, 50, 32, 0.16)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;

    const traceTorso = () => {
      ctx.beginPath();
      ctx.moveTo(leftPts[0]!.x, leftPts[0]!.y);
      ctx.quadraticCurveTo(neckTop.x, neckTop.y - 5, rightPts[0]!.x, rightPts[0]!.y);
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

    traceTorso();
    ctx.fillStyle = '#fbf8f3';
    ctx.fill();
    ctx.shadowBlur = 0;

    // Tailored black evening tuxedo & crimson silk necktie
    const neckPoint = spinePoint(0.38, breath, options);
    const chestPoint = spinePoint(0.66, breath, options);
    ctx.save();
    traceTorso();
    ctx.clip();

    const tuxGrad = ctx.createLinearGradient(neckPoint.x, neckPoint.y, base.x, base.y);
    tuxGrad.addColorStop(0, '#1e2129');
    tuxGrad.addColorStop(0.55, '#171920');
    tuxGrad.addColorStop(1, '#101217');
    ctx.fillStyle = tuxGrad;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 75, neckPoint.y - 4);
    ctx.quadraticCurveTo(neckPoint.x, neckPoint.y + 7, neckPoint.x + 75, neckPoint.y - 4);
    ctx.lineTo(base.x + 90, base.y + 10);
    ctx.lineTo(base.x - 90, base.y + 10);
    ctx.closePath();
    ctx.fill();

    const shirtGrad = ctx.createLinearGradient(neckPoint.x, neckPoint.y, chestPoint.x, chestPoint.y + 72);
    shirtGrad.addColorStop(0, '#ffffff');
    shirtGrad.addColorStop(1, '#eef1f6');
    ctx.fillStyle = shirtGrad;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 19, neckPoint.y - 2);
    ctx.lineTo(neckPoint.x + 19, neckPoint.y - 2);
    ctx.lineTo(chestPoint.x + 11, chestPoint.y + 60);
    ctx.quadraticCurveTo(chestPoint.x, chestPoint.y + 74, chestPoint.x - 11, chestPoint.y + 60);
    ctx.closePath();
    ctx.fill();

    // Satin lapels framing the shirt cleanly
    ctx.fillStyle = '#2d323e';
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 34, neckPoint.y - 3);
    ctx.lineTo(neckPoint.x - 15, neckPoint.y - 1);
    ctx.lineTo(chestPoint.x - 4, chestPoint.y + 62);
    ctx.lineTo(chestPoint.x - 30, chestPoint.y + 40);
    ctx.lineTo(chestPoint.x - 21, chestPoint.y + 22);
    ctx.lineTo(chestPoint.x - 36, chestPoint.y + 16);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(neckPoint.x + 34, neckPoint.y - 3);
    ctx.lineTo(neckPoint.x + 15, neckPoint.y - 1);
    ctx.lineTo(chestPoint.x + 4, chestPoint.y + 62);
    ctx.lineTo(chestPoint.x + 30, chestPoint.y + 40);
    ctx.lineTo(chestPoint.x + 21, chestPoint.y + 22);
    ctx.lineTo(chestPoint.x + 36, chestPoint.y + 16);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(138, 150, 174, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 15, neckPoint.y);
    ctx.lineTo(chestPoint.x - 4, chestPoint.y + 61);
    ctx.moveTo(neckPoint.x + 15, neckPoint.y);
    ctx.lineTo(chestPoint.x + 4, chestPoint.y + 61);
    ctx.stroke();

    // Folded collar wings hugging the slender neck
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#d3d9e3';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(neckPoint.x - 17, neckPoint.y - 2);
    ctx.lineTo(neckPoint.x - 2, neckPoint.y + 3);
    ctx.lineTo(neckPoint.x - 12, neckPoint.y + 13);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(neckPoint.x + 17, neckPoint.y - 2);
    ctx.lineTo(neckPoint.x + 2, neckPoint.y + 3);
    ctx.lineTo(neckPoint.x + 12, neckPoint.y + 13);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Pocket square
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

    // Cute miniature gold lapel pin on the left satin lapel
    ctx.fillStyle = '#e5be64';
    ctx.beginPath();
    ctx.arc(chestPoint.x - 21, chestPoint.y + 14, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff5cf';
    ctx.beginPath();
    ctx.arc(chestPoint.x - 21.6, chestPoint.y + 13.4, 0.8, 0, Math.PI * 2);
    ctx.fill();

    // Royal crimson silk necktie + gold tie bar with specular glint sweep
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

    const pattingTie = now - this.tiePatStartAt < MANUAL_TIE_DURATION_MS;
    const sheen = this.settling
      ? 0.28 + this.settleProgress * 0.5
      : pattingTie
        ? 0.55
        : 0.22 + Math.sin(this.frameNow * 0.0022) * 0.08;
    ctx.strokeStyle = `rgba(255, 214, 218, ${sheen.toFixed(3)})`;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(-1.6, 16);
    ctx.lineTo(-2.6, 45);
    ctx.stroke();

    // Gold tie clip
    ctx.fillStyle = '#e1bc62';
    roundRect(ctx, -6, 29, 12, 2.6, 1.2);
    ctx.fill();

    const glintT = (now - this.tieGlintStartAt) / 420;
    if (glintT >= 0 && glintT <= 1) {
      ctx.save();
      roundRect(ctx, -6, 29, 12, 2.6, 1.2);
      ctx.clip();
      const gx = lerp(-9, 9, glintT);
      ctx.fillStyle = 'rgba(255, 252, 224, 0.92)';
      ctx.beginPath();
      ctx.moveTo(gx - 2, 28);
      ctx.lineTo(gx + 2, 28);
      ctx.lineTo(gx, 32.5);
      ctx.lineTo(gx - 4, 32.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    ctx.restore();
    ctx.restore();

    // Sculpted, cute pure-white plush cat head sitting naturally above the slender neck
    ctx.save();
    ctx.translate(head.x, head.y);
    ctx.rotate(tilt);

    for (const side of [-1, 1] as const) {
      const earOffset = side === -1 ? this.leftEarTwitch.x * 0.22 : this.rightEarTwitch.x * 0.22;
      ctx.save();
      ctx.translate(side * 34, -29);
      ctx.rotate(side * 0.15 + earOffset);
      ctx.shadowColor = 'rgba(66, 50, 32, 0.12)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 3;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(side * 20, 22);
      ctx.bezierCurveTo(side * 21, -8, side * 14, -26, side * 4, -24);
      ctx.bezierCurveTo(side * -9, -20, side * -18, -7, side * -22, 10);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.strokeStyle = 'rgba(202, 190, 174, 0.48)';
      ctx.lineWidth = 1.05;
      ctx.stroke();
      ctx.fillStyle = '#f6c5cd';
      ctx.beginPath();
      ctx.moveTo(side * 12, 12);
      ctx.bezierCurveTo(side * 12, -3, side * 7, -15, side * 2, -13);
      ctx.bezierCurveTo(side * -5, -10, side * -10, -2, side * -11, 9);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(side * -6, 12);
      ctx.quadraticCurveTo(side * 2, 1, side * 7, 10);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Unified plush cheek-to-chin head contour (distinct chin, zero swollen neck)
    ctx.save();
    ctx.shadowColor = 'rgba(54, 42, 28, 0.16)';
    ctx.shadowBlur = 11;
    ctx.shadowOffsetY = 4;
    const headFur = ctx.createRadialGradient(0, -4, 14, 0, 6, 68);
    headFur.addColorStop(0, '#ffffff');
    headFur.addColorStop(0.78, '#fdfbf7');
    headFur.addColorStop(1, '#f3eee4');
    ctx.fillStyle = headFur;
    ctx.beginPath();
    ctx.moveTo(0, -40);
    ctx.bezierCurveTo(26, -40, 48, -28, 53, -10);
    ctx.bezierCurveTo(59, 2, 62, 11, 56, 20);
    ctx.bezierCurveTo(47, 30, 24, 33, 0, 33);
    ctx.bezierCurveTo(-24, 33, -47, 30, -56, 20);
    ctx.bezierCurveTo(-62, 11, -59, 2, -53, -10);
    ctx.bezierCurveTo(-48, -28, -26, -40, 0, -40);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = 'rgba(202, 190, 174, 0.48)';
    ctx.lineWidth = 1.05;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(0, 14, 34, 15, 0, 0, Math.PI * 2);
    ctx.fill();

    const blinkElapsed = now - this.blinkStartAt;
    const blink =
      blinkElapsed >= 0 && blinkElapsed < this.blinkDuration
        ? Math.sin((blinkElapsed / this.blinkDuration) * Math.PI) * 0.96
        : 0;
    const petting = now < this.petUntil;
    const serene = now < this.sereneUntil && !this.flippingPage;
    const tieSatisfied =
      (this.settling && this.settleProgress > 0.56 && this.settleProgress < 0.80) ||
      (pattingTie && (now - this.tiePatStartAt) / MANUAL_TIE_DURATION_MS > 0.52);
    const content = petting || serene || tieSatisfied;
    const curious = this.flippingPage ? 0.72 : this.settling ? 0.42 : this.reading ? 0.56 : 0.30;

    drawLimeEyes(
      ctx,
      0,
      -5,
      this.gazeX.x,
      this.gazeY.x,
      blink,
      curious,
      '#4b87cf',
      content,
    );

    const blushAlpha = petting ? 0.55 : serene ? 0.48 : 0.38;
    ctx.fillStyle = `rgba(244, 162, 174, ${blushAlpha})`;
    ctx.beginPath();
    ctx.ellipse(-34, 11, 9.5, 5.2, 0, 0, Math.PI * 2);
    ctx.ellipse(34, 11, 9.5, 5.2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(155, 146, 136, 0.62)';
    ctx.lineWidth = 1.05;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const wy = 11 + i * 5;
      ctx.beginPath();
      ctx.moveTo(-36, wy);
      ctx.quadraticCurveTo(-46, wy - 1, -55, wy + 2 + i * 1.4);
      ctx.moveTo(36, wy);
      ctx.quadraticCurveTo(46, wy - 1, 55, wy + 2 + i * 1.4);
      ctx.stroke();
    }

    ctx.fillStyle = '#ef8f9b';
    ctx.beginPath();
    ctx.moveTo(-4.5, 8.5);
    ctx.quadraticCurveTo(0, 6.5, 4.5, 8.5);
    ctx.quadraticCurveTo(3.5, 13, 0, 13.8);
    ctx.quadraticCurveTo(-3.5, 13, -4.5, 8.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.beginPath();
    ctx.ellipse(-1.2, 9.3, 1.3, 0.7, -0.3, 0, Math.PI * 2);
    ctx.fill();

    if (content) {
      // Tiny cute pink tongue-tip peek when happily purring/petted
      ctx.fillStyle = '#f398a7';
      ctx.beginPath();
      ctx.ellipse(0, 20.8, 3.2, 2.5, 0, 0, Math.PI);
      ctx.fill();
    }

    ctx.strokeStyle = '#685954';
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    ctx.moveTo(-6.5, 16.5);
    ctx.quadraticCurveTo(-3.2, 20.2, 0, 16.6);
    ctx.quadraticCurveTo(3.2, 20.2, 6.5, 16.5);
    ctx.stroke();
    ctx.restore();
  }

  private drawPiano(ctx: CanvasRenderingContext2D, now: number): void {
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
    const keyslipGrad = ctx.createLinearGradient(0, PIANO.y, 0, PIANO.keyY - 2);
    keyslipGrad.addColorStop(0, '#1e1d22');
    keyslipGrad.addColorStop(1, '#121216');
    ctx.fillStyle = keyslipGrad;
    roundRect(ctx, PIANO.x + 10, PIANO.y + 4, PIANO.w - 20, PIANO.keyY - PIANO.y - 6, 4);
    ctx.fill();

    const bed = ctx.createLinearGradient(0, PIANO.keyY - 6, 0, PIANO.keyY + PIANO.keyH + 10);
    bed.addColorStop(0, '#0d0d10');
    bed.addColorStop(1, '#18171b');
    ctx.fillStyle = bed;
    roundRect(ctx, PIANO.x + 8, PIANO.keyY - 6, PIANO.w - 16, PIANO.keyH + 16, 5);
    ctx.fill();

    ctx.fillStyle = '#8b1d2b';
    ctx.fillRect(PIANO.x + 13, PIANO.keyY + PIANO.keyH + 1, PIANO.w - 26, 4);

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

    // Subtle warm golden keylight bounce onto the ebony fallboard above pressed keys
    for (const [midi, press] of this.keyPresses) {
      const pressAmount = clamp((press.until - now) / press.durationMs, 0, 1);
      if (pressAmount <= 0.05) continue;
      const key = keyGeometry(midi);
      const kx = projectPianoX(key.x + key.w * 0.5);
      const bounceGrad = ctx.createRadialGradient(kx, PIANO.keyY - 4, 2, kx, PIANO.keyY - 8, 28);
      bounceGrad.addColorStop(0, `rgba(240, 194, 92, ${(pressAmount * 0.18).toFixed(3)})`);
      bounceGrad.addColorStop(1, 'rgba(240, 194, 92, 0)');
      ctx.fillStyle = bounceGrad;
      ctx.fillRect(kx - 28, PIANO.y + 4, 56, 26);
    }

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

    ctx.fillStyle = 'rgba(224, 188, 114, 0.78)';
    ctx.textAlign = 'center';
    ctx.font = '600 8.5px Georgia, serif';
    ctx.fillText('♫  PIANO  CAT  ♫', PIANO.centerX, PIANO.y + PIANO.h - 14);
    ctx.restore();
  }

  private drawArms(ctx: CanvasRenderingContext2D, now: number): void {
    const breath = Math.sin(now * 0.0022) * 1.7;
    const options = this.spineOptions();
    const shoulder = spinePoint(0.47, breath, options);

    const drawArm = (paw: Paw) => {
      const sideSign = paw.side === 'left' ? -1 : 1;
      const sx = shoulder.x + sideSign * 48;
      const sy = shoulder.y + 4;
      const px = paw.x.x;
      const py = paw.y.x;

      // Adaptive elbow kinematics: naturally bend elbow outward for tie/page gestures
      const playMidX = (sx + px) * 0.5 + sideSign * 24;
      const playMidY = Math.max(sy, py) + 18;
      let gestureMidX = playMidX;
      let gestureMidY = playMidY;
      if (paw.side === 'left' && py < sy + 24) {
        gestureMidX = sx - 32;
        gestureMidY = sy + 28;
      } else if (paw.side === 'right') {
        gestureMidX = (sx + px) * 0.5 + 32;
        gestureMidY = Math.max(sy, py) + 10;
      }
      const midX = lerp(playMidX, gestureMidX, paw.poseBlend);
      const midY = lerp(playMidY, gestureMidY, paw.poseBlend);

      const tangentAngle = Math.atan2(py - midY, px - midX);
      const dirX = Math.cos(tangentAngle);
      const dirY = Math.sin(tangentAngle);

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
      ctx.moveTo(sx + sideSign * 5, sy + 6);
      ctx.quadraticCurveTo(midX, midY + 4, px, py - 2);
      ctx.stroke();

      // Tangent-aligned white shirt cuff & gold cufflink right behind the wrist
      const cuffX = px - dirX * 9;
      const cuffY = py - dirY * 9;
      ctx.save();
      ctx.translate(cuffX, cuffY);
      ctx.rotate(tangentAngle);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(0, 0, 5.2, 11.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(205, 212, 224, 0.85)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.fillStyle = '#e0bc64';
      ctx.beginPath();
      ctx.arc(-0.5, sideSign * -6.5, 1.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Articulated pure-white paw blending cleanly from key orientation to gesture angle
      const playPawAngle = sideSign * -0.14;
      const gesturePawAngle = sideSign * 0.28;
      const pawAngle = lerp(playPawAngle, gesturePawAngle, paw.poseBlend);

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(pawAngle);

      const pawGrad = ctx.createRadialGradient(-2, -3, 2, 0, 0, 16);
      pawGrad.addColorStop(0, '#ffffff');
      pawGrad.addColorStop(1, '#f0ebe2');
      ctx.fillStyle = pawGrad;
      ctx.beginPath();
      ctx.ellipse(0, 0, 15.5, 10.5, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle toe crease lines
      ctx.strokeStyle = 'rgba(195, 184, 170, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-4, 2);
      ctx.lineTo(-5, 7);
      ctx.moveTo(4, 2);
      ctx.lineTo(5, 7);
      ctx.stroke();

      if (paw.glow > 0.02) {
        ctx.globalAlpha = paw.glow * 0.45;
        ctx.fillStyle = '#e5b54d';
        ctx.beginPath();
        ctx.ellipse(0, -2, 7.2, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      ctx.restore();
    };

    drawArm(this.leftPaw);
    drawArm(this.rightPaw);
  }

  private drawDancingNotes(ctx: CanvasRenderingContext2D, now: number): void {
    for (const note of this.dancingNotes) {
      const t = clamp((now - note.createdAt) / note.lifetime, 0, 1);
      const popX =
        t < 0.08
          ? lerp(0.72, 1.15, t / 0.08)
          : t < 0.16
            ? lerp(1.15, 1.0, (t - 0.08) / 0.08)
            : 1.0;
      const popY =
        t < 0.08
          ? lerp(1.26, 0.88, t / 0.08)
          : t < 0.16
            ? lerp(0.88, 1.0, (t - 0.08) / 0.08)
            : 1.0;
      const shrink = t > 0.66 ? lerp(1.0, 0.72, (t - 0.66) / 0.34) : 1.0;
      const bobY = Math.sin(t * Math.PI * 3.4 + note.phase) * 5.2 * (1 - t * 0.6);
      const tiltRad = Math.sin(t * Math.PI * 3.6 + note.phase) * 0.24 * note.spinDir;
      const alpha = t < 0.10 ? t / 0.10 : 1 - Math.max(0, (t - 0.66) / 0.34);

      const isMelody = note.hand === 'right';
      const topColor = isMelody
        ? note.highRegister
          ? '#fff2b2'
          : '#ffe082'
        : '#fbc3cc';
      const bottomColor = isMelody
        ? note.highRegister
          ? '#e3a83b'
          : '#c98827'
        : '#c45368';
      const glowColor = isMelody
        ? note.highRegister
          ? 'rgba(255, 215, 110, 0.56)'
          : 'rgba(235, 180, 72, 0.50)'
        : 'rgba(225, 120, 140, 0.42)';

      drawDancingNote(ctx, {
        x: note.x,
        y: note.y + bobY,
        variant: note.variant,
        accidental: note.accidental,
        topColor,
        bottomColor,
        glowColor,
        tiltRad,
        scaleX: note.baseScale * popX * shrink,
        scaleY: note.baseScale * popY * shrink,
        alpha: Math.max(0, alpha),
      });
    }
  }

  private drawSparkles(ctx: CanvasRenderingContext2D, now: number): void {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const sparkle of this.sparkles) {
      const t = clamp((now - sparkle.createdAt) / sparkle.lifetime, 0, 1);
      ctx.globalAlpha = (1 - t) * 0.82;
      if (sparkle.kind === 'heart') {
        ctx.fillStyle = '#eb8497';
      } else if (sparkle.kind === 'glint') {
        ctx.fillStyle = t < 0.5 ? '#f5d27a' : '#d5a448';
      } else {
        ctx.fillStyle = t < 0.5 ? '#c89a48' : '#9f7b3f';
      }
      ctx.font = `700 ${sparkle.size}px Georgia, serif`;
      ctx.fillText(sparkle.glyph, sparkle.x, sparkle.y);
    }
    ctx.restore();
  }
}
