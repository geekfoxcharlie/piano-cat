import type {
  PianoScheduler,
  PlaybackSnapshot,
  Score,
  VisualNoteEvent,
} from '../core/types.ts';

export const RESET_AFTER_MS = 60_000;
export const MAX_QUEUED_UNITS = 2;
/**
 * Quiet upbeat before a new sitting, long enough for the cat to straighten
 * its tie and only then let the hands fall. Continuing the same piece does
 * not bow again; a reset, a new score, or the long idle return does.
 */
export const ENTRANCE_PRELUDE_SEC = 0.72;

interface ScheduledUnit {
  startBeat: number;
  endBeat: number;
  phraseLabel: string;
  visualStartMs: number;
  visualEndMs: number;
  entrance: boolean;
}

/**
 * Score-driven playback, not an <audio> element.
 *
 * A keystroke schedules exactly one complete melody segment (8 beats by default).
 * The cursor is the exact score position to resume from; the scheduler only
 * queues notes whose starts and ends are inside that segment. Short pauses
 * therefore resume at the next segment, while a long idle waits for queued
 * music to finish before resetting the cursor to beat 0.
 */
export class ScorePlayer {
  public onNoteEvent: ((event: VisualNoteEvent) => void) | null = null;

  private score: Score;
  private scheduler: PianoScheduler;
  private cursorBeat = 0;
  private queueEndSec = 0;
  private lastInputAtMs = Number.NEGATIVE_INFINITY;
  private units: ScheduledUnit[] = [];
  /** Stays open until the score is reset, so a phrase boundary is not a new concert. */
  private sittingOpen = false;

  constructor(scheduler: PianoScheduler, score: Score) {
    this.scheduler = scheduler;
    this.score = score;
  }

  public getScore(): Score {
    return this.score;
  }

  public setScore(score: Score): void {
    this.score = score;
    this.reset();
  }

  public reset(): void {
    this.scheduler.stopAll();
    this.cursorBeat = 0;
    this.queueEndSec = this.scheduler.now();
    this.lastInputAtMs = Number.NEGATIVE_INFINITY;
    this.units = [];
    this.sittingOpen = false;
  }

  /** Called from the animation tick so an idle score visibly returns to its beginning. */
  public tick(nowMs: number): void {
    this.units = this.units.filter((unit) => unit.visualEndMs > nowMs - 1_000);
    const idleFor = nowMs - this.lastInputAtMs;
    const hasScheduledPlayback = this.units.some((unit) => unit.visualEndMs > nowMs);
    if (
      Number.isFinite(this.lastInputAtMs) &&
      idleFor >= RESET_AFTER_MS &&
      !hasScheduledPlayback &&
      this.cursorBeat !== 0
    ) {
      this.reset();
    }
  }

  /** One non-repeat keypress = one complete melody segment. */
  public async trigger(nowMs = performance.now()): Promise<ScheduledUnit | null> {
    this.tick(nowMs);
    await this.scheduler.resume();

    const audioNow = this.scheduler.now();
    const secPerBeat = 60 / this.score.bpm;
    const pending = this.units.filter((unit) => unit.visualEndMs > nowMs).length;
    if (pending >= MAX_QUEUED_UNITS) {
      this.lastInputAtMs = nowMs;
      return null;
    }

    const entrance = pending === 0 && !this.sittingOpen;
    const preludeSec = entrance ? ENTRANCE_PRELUDE_SEC : 0;
    this.queueEndSec = Math.max(this.queueEndSec, audioNow + 0.025 + preludeSec);
    const localStartBeat = this.cursorBeat % this.score.totalBeats;
    const phrase =
      this.score.phrases.find(
        (p) => Math.abs(p.startBeat - localStartBeat) < 0.01,
      ) ?? {
        startBeat: localStartBeat,
        endBeat: Math.min(this.score.totalBeats, localStartBeat + this.score.unitBeats),
        label: '乐段',
      };
    const phraseBeats = Math.max(this.score.barBeats, phrase.endBeat - phrase.startBeat);
    const unitDurationSec = phraseBeats * secPerBeat;
    const unitStartSec = this.queueEndSec;
    const unitStartMs = nowMs + Math.max(0, (unitStartSec - audioNow) * 1_000);
    const visualEndMs = unitStartMs + unitDurationSec * 1_000;
    const localEndBeat = localStartBeat + phraseBeats;

    for (const note of this.score.notes) {
      let noteBeat = note.beat;
      if (noteBeat < localStartBeat) noteBeat += this.score.totalBeats;

      while (noteBeat < localEndBeat) {
        const offsetBeats = noteBeat - localStartBeat;
        const clippedBeats = Math.min(note.duration, localEndBeat - noteBeat);
        if (clippedBeats > 0.01) {
          const atSec = unitStartSec + offsetBeats * secPerBeat;
          const durationSec = clippedBeats * secPerBeat;
          const atMs = unitStartMs + offsetBeats * secPerBeat * 1_000;
          this.scheduler.schedule(note.midi, atSec, durationSec, note.velocity);
          this.onNoteEvent?.({
            midi: note.midi,
            hand: note.hand,
            velocity: note.velocity,
            atMs,
            durationMs: durationSec * 1_000,
            durationBeats: clippedBeats,
            beat: noteBeat % this.score.totalBeats,
          });
        }
        noteBeat += this.score.totalBeats;
      }
    }

    const unit: ScheduledUnit = {
      startBeat: localStartBeat,
      endBeat: localEndBeat,
      phraseLabel: phrase.label,
      visualStartMs: unitStartMs,
      visualEndMs,
      entrance,
    };
    this.units.push(unit);
    this.sittingOpen = true;
    this.queueEndSec += unitDurationSec;
    this.cursorBeat = localEndBeat % this.score.totalBeats;
    this.lastInputAtMs = nowMs;
    return unit;
  }

  public getSnapshot(nowMs = performance.now()): PlaybackSnapshot {
    const activeUnit = this.units.find(
      (unit) => nowMs >= unit.visualStartMs && nowMs < unit.visualEndMs,
    );
    const queuedUnits = this.units.filter((unit) => unit.visualStartMs > nowMs).length;
    let state: PlaybackSnapshot['state'] = 'idle';
    if (activeUnit) state = 'playing';
    else if (queuedUnits > 0) state = 'queued';
    else if (this.cursorBeat !== 0) state = 'paused';

    let currentBeat = this.cursorBeat;
    if (activeUnit) {
      const progress = Math.max(0, Math.min(1,
        (nowMs - activeUnit.visualStartMs) / (activeUnit.visualEndMs - activeUnit.visualStartMs),
      ));
      const spanBeats = activeUnit.endBeat - activeUnit.startBeat;
      currentBeat = (activeUnit.startBeat + progress * spanBeats) % this.score.totalBeats;
    }

    const idleResetInMs = Number.isFinite(this.lastInputAtMs)
      ? Math.max(0, RESET_AFTER_MS - (nowMs - this.lastInputAtMs))
      : RESET_AFTER_MS;
    const playbackRemainingMs = Math.max(
      0,
      ...this.units.map((unit) => unit.visualEndMs - nowMs),
    );
    const entranceUnit = activeUnit
      ? undefined
      : this.units.find((unit) => unit.entrance && nowMs < unit.visualStartMs);
    const settleProgress = entranceUnit
      ? Math.max(0, Math.min(1, 1 - (entranceUnit.visualStartMs - nowMs) / (ENTRANCE_PRELUDE_SEC * 1_000)))
      : 0;

    const isFinalBar = Boolean(
      activeUnit && currentBeat >= this.score.totalBeats - this.score.barBeats,
    );

    return {
      state,
      score: this.score,
      cursorBeat: this.cursorBeat,
      currentBeat,
      queuedUnits,
      resetInMs: Math.max(idleResetInMs, playbackRemainingMs),
      activeUnitStartBeat: activeUnit?.startBeat ?? null,
      phraseLabel: activeUnit?.phraseLabel ?? null,
      isFinalBar,
      settling: Boolean(entranceUnit),
      settleProgress,
    };
  }
}
