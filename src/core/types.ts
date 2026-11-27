export type Hand = 'left' | 'right';
export type AccidentalStyle = 'sharp' | 'flat';

export interface ScoreNote {
  beat: number;
  midi: number;
  duration: number;
  hand: Hand;
  velocity: number;
}

export interface ScorePhrase {
  startBeat: number;
  endBeat: number;
  label: string;
}

export interface Score {
  id: string;
  title: string;
  composer: string;
  subtitle: string;
  bpm: number;
  meter: number;
  meterLabel: string;
  barBeats: number;
  totalBeats: number;
  unitBeats: number;
  accidentalStyle: AccidentalStyle;
  phrases: ScorePhrase[];
  notes: ScoreNote[];
}

export interface VisualNoteEvent {
  midi: number;
  hand: Hand;
  velocity: number;
  atMs: number;
  durationMs: number;
  durationBeats: number;
  beat: number;
}

export interface PianoScheduler {
  now(): number;
  resume(): Promise<void> | void;
  schedule(midi: number, startSec: number, durationSec: number, velocity: number): void;
  stopAll(): void;
  setVolume(volume: number): void;
}

export type PlaybackState = 'idle' | 'queued' | 'playing' | 'paused';

export interface PlaybackSnapshot {
  state: PlaybackState;
  score: Score;
  cursorBeat: number;
  currentBeat: number;
  queuedUnits: number;
  resetInMs: number;
  activeUnitStartBeat: number | null;
  phraseLabel: string | null;
  isFinalBar: boolean;
  /** True during the breath before the first note of a sitting. */
  settling: boolean;
  /** 0 when the tie ritual begins, 1 as the hands are about to fall. */
  settleProgress: number;
}
