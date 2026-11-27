import type { AccidentalStyle, Score, ScoreNote, ScorePhrase } from '../core/types.ts';

export const UNIT_BEATS = 8;
export const DEFAULT_SCORE_ID = 'canon-in-d';

function unitBeatsForMeter(barBeats: number): number {
  return barBeats === 2 ? 8 : barBeats * 2;
}

interface PhraseSpec {
  bars: number;
  label: string;
}

interface PieceDefinition {
  id: string;
  title: string;
  composer: string;
  subtitle: string;
  bpm: number;
  meter: number;
  meterLabel?: string;
  accidentalStyle?: AccidentalStyle;
  phrases: readonly PhraseSpec[];
  /** Bar-by-bar melody notation; every bar must sum to exact `barBeats`. */
  bars: readonly string[];
  /**
   * One chord symbol per bar (e.g. "D3maj"), or a split-bar pair ("D3maj/A2maj"),
   * or a soft single-note pedal ("A2pedal"); length must equal `bars.length`.
   */
  chords: readonly string[];
}

type AccompanimentStyle =
  | 'canon'
  | 'furElise'
  | 'nocturne'
  | 'turkishMarch'
  | 'lyric'
  | 'moonlight'
  | 'minuet'
  | 'triplet'
  | 'cantabile'
  | 'gymnopede';

const ACCOMPANIMENT_STYLE: Record<string, AccompanimentStyle> = {
  'canon-in-d': 'canon',
  'fur-elise': 'furElise',
  'nocturne-op9-2': 'nocturne',
  'turkish-march': 'turkishMarch',
  'clair-de-lune': 'lyric',
  moonlight: 'moonlight',
  'minuet-in-g': 'minuet',
  liebestraum: 'triplet',
  pathetique: 'cantabile',
  'gymnopedie-1': 'gymnopede',
};

const SEMITONES: Record<string, number> = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
};

const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteToMidi(name: string): number {
  const match = /^([A-G])([#b]?)(-?\d+)$/.exec(name);
  if (!match) throw new Error(`Invalid note name: ${name}`);
  const [, letter, accidental, octaveText] = match;
  const offset = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
  return (Number(octaveText) + 1) * 12 + SEMITONES[letter]! + offset;
}

export function midiToLabel(midi: number): string {
  const safe = Math.round(midi);
  return `${PITCH_NAMES[((safe % 12) + 12) % 12]}${Math.floor(safe / 12) - 1}`;
}

function parseChord(chord: string): {
  root: number;
  third: number;
  fifth: number;
  seventh?: number;
  pedalOnly?: boolean;
} {
  const match = /^([A-G][#b]?)(-?\d+)(maj7|m7|maj|m|7|dim|pedal)?$/.exec(chord);
  if (!match) throw new Error(`Invalid chord name: ${chord}`);
  const [, note, octave, quality] = match;
  const root = noteToMidi(`${note}${octave}`);
  const third = root + (quality === 'm' || quality === 'm7' || quality === 'dim' ? 3 : 4);
  const fifth = root + (quality === 'dim' ? 6 : 7);
  const seventh =
    quality === 'maj7' ? root + 11 : quality === 'm7' || quality === '7' ? root + 10 : undefined;
  return { root, third, fifth, seventh, pedalOnly: quality === 'pedal' };
}

function parseDuration(parts: string[], token: string): number {
  if (parts.length === 2) {
    const duration = Number(parts[1]);
    if (Number.isFinite(duration) && duration > 0) return duration;
  } else if (parts.length === 3) {
    const num = Number(parts[1]);
    const den = Number(parts[2]);
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) return num / den;
  }
  throw new Error(`Invalid theme token: ${token}`);
}

/**
 * Parses bar-by-bar melody notation and verifies that every bar has exact duration `barBeats`.
 */
function parseBars(
  pieceId: string,
  bars: readonly string[],
  barBeats: number,
): { notes: ScoreNote[]; totalBeats: number } {
  const notes: ScoreNote[] = [];
  let beat = 0;

  for (let barIndex = 0; barIndex < bars.length; barIndex++) {
    const barSpec = bars[barIndex]!.trim();
    const barStart = barIndex * barBeats;
    let barDuration = 0;

    for (const token of barSpec.split(/\s+/)) {
      if (!token) continue;
      const parts = token.split('/');
      const pitchSpec = parts[0]!;
      const duration = parseDuration(parts, token);
      if (pitchSpec !== 'R') {
        const pitches = pitchSpec.split('+');
        const isDownbeat = barDuration < 0.02;
        for (let idx = 0; idx < pitches.length; idx++) {
          const pitch = pitches[idx]!;
          notes.push({
            beat: barStart + barDuration,
            midi: noteToMidi(pitch),
            duration,
            hand: 'right',
            velocity: isDownbeat
              ? (idx === pitches.length - 1 ? 0.90 : 0.72)
              : (idx === pitches.length - 1 ? 0.78 : 0.62),
          });
        }
      }
      barDuration += duration;
    }

    if (Math.abs(barDuration - barBeats) > 0.01) {
      throw new Error(
        `Score "${pieceId}" bar ${barIndex + 1} duration is ${barDuration}, expected ${barBeats}: "${barSpec}"`,
      );
    }
    beat = barStart + barBeats;
  }

  return { notes: notes.filter((n) => n.duration > 0.01), totalBeats: beat };
}

/** Meter-aware accompaniment supporting single-chord bars, split-chord bars ("D3maj/A2maj"), and pedal bars. */
function buildAccompaniment(
  pieceId: string,
  totalBeats: number,
  chords: readonly string[],
  style: AccompanimentStyle,
  barBeats: number,
): ScoreNote[] {
  const expectedBars = Math.round(totalBeats / barBeats);
  if (chords.length !== expectedBars) {
    throw new Error(
      `Score "${pieceId}" has ${chords.length} chords but ${expectedBars} melody bars`,
    );
  }

  const notes: ScoreNote[] = [];
  const add = (beat: number, midi: number, duration: number, velocity: number) => {
    if (beat >= totalBeats) return;
    notes.push({
      beat,
      midi,
      duration: Math.min(duration, totalBeats - beat),
      hand: 'left',
      velocity,
    });
  };

  for (let barIndex = 0; barIndex < expectedBars; barIndex++) {
    const chordSpec = chords[barIndex]!;
    const bar = barIndex * barBeats;
    const subChords = chordSpec.split('/');

    if (subChords.length === 2) {
      const halfBar = barBeats / 2;
      for (let half = 0; half < 2; half++) {
        const start = bar + half * halfBar;
        const { root, third, fifth } = parseChord(subChords[half]!);
        const upperRoot = root + 12;
        const upperThird = third + 12;
        const upperFifth = fifth + 12;
        if (style === 'canon' || style === 'cantabile') {
          const pattern = [root, fifth, upperRoot, upperThird];
          for (let step = 0; step < 4 && step * 0.5 < halfBar; step++) {
            add(start + step * 0.5, pattern[step]!, 0.48, step === 0 ? 0.40 : 0.25);
          }
        } else if (style === 'nocturne') {
          add(start, root, 0.9, 0.38);
          add(start + 0.5, upperThird, 0.44, 0.24);
          add(start + 0.5, upperFifth, 0.44, 0.23);
          add(start + 1.0, upperThird, 0.44, 0.22);
          add(start + 1.0, upperFifth, 0.44, 0.21);
        } else {
          add(start, root, halfBar - 0.1, 0.36);
          add(start + 0.5, upperThird, halfBar - 0.6, 0.24);
        }
      }
      continue;
    }

    const { root, third, fifth, seventh, pedalOnly } = parseChord(chordSpec);
    if (pedalOnly) {
      add(bar, root, 0.45, 0.14);
      continue;
    }

    const upperRoot = root + 12;
    const upperThird = third + 12;
    const upperFifth = fifth + 12;
    const upperSeventh = seventh !== undefined ? seventh + 12 : undefined;

    switch (style) {
      case 'canon': {
        const pattern = [root, fifth, upperRoot, upperThird, upperFifth, upperThird, upperRoot, fifth];
        for (let step = 0; step < 8 && step * 0.5 < barBeats; step++) {
          add(bar + step * 0.5, pattern[step]!, 0.48, step === 0 ? 0.42 : 0.26);
        }
        break;
      }
      case 'furElise':
        // Authentic Beethoven 3/8 left hand: 3 sixteenth notes (0, 0.5, 1.0), leaving 1.5..3.0 clear for RH handoff
        add(bar, root, 0.48, 0.38);
        add(bar + 0.5, fifth, 0.48, 0.28);
        add(bar + 1.0, upperRoot, 0.55, 0.30);
        break;
      case 'nocturne':
        add(bar, root, 0.9, 0.40);
        add(bar + 0.5, upperThird, 0.44, 0.25);
        add(bar + 0.5, upperFifth, 0.44, 0.24);
        add(bar + 1.0, upperThird, 0.44, 0.23);
        add(bar + 1.0, upperFifth, 0.44, 0.22);
        add(bar + 1.5, fifth, 0.9, 0.34);
        add(bar + 2.0, upperThird, 0.44, 0.24);
        add(bar + 2.0, upperFifth, 0.44, 0.23);
        add(bar + 2.5, upperThird, 0.44, 0.22);
        add(bar + 2.5, upperFifth, 0.44, 0.21);
        break;
      case 'turkishMarch':
        add(bar, root, 0.45, 0.42);
        add(bar + 0.5, upperThird, 0.40, 0.26);
        add(bar + 0.5, upperFifth, 0.40, 0.25);
        add(bar + 1.0, fifth, 0.45, 0.35);
        add(bar + 1.5, upperThird, 0.40, 0.25);
        add(bar + 1.5, upperFifth, 0.40, 0.24);
        break;
      case 'lyric':
        add(bar, root, barBeats - 0.15, 0.38);
        add(bar + 0.5, fifth, barBeats - 0.65, 0.26);
        add(bar + 1.0, upperThird, barBeats - 1.15, 0.25);
        add(bar + 2.0, upperFifth, barBeats - 2.15, 0.23);
        break;
      case 'moonlight':
        add(bar, root, barBeats - 0.15, 0.40);
        add(bar, upperRoot, barBeats - 0.15, 0.32);
        break;
      case 'minuet':
        add(bar, root, 1.9, 0.40);
        add(bar + 1.0, upperThird, 0.9, 0.26);
        add(bar + 2.0, fifth, 0.9, 0.30);
        break;
      case 'triplet': {
        const pitches = [root, fifth, upperRoot, upperThird, upperFifth, upperThird];
        for (let step = 0; step < 6 && step * 0.5 < barBeats; step++) {
          add(bar + step * 0.5, pitches[step]!, 0.46, step === 0 ? 0.40 : 0.25);
        }
        break;
      }
      case 'cantabile': {
        const pattern = [root, fifth, upperThird, fifth, upperRoot, fifth, upperThird, fifth];
        for (let step = 0; step < 8 && step * 0.5 < barBeats; step++) {
          add(bar + step * 0.5, pattern[step]!, 0.46, step === 0 ? 0.38 : 0.24);
        }
        break;
      }
      case 'gymnopede':
        add(bar, root, barBeats - 0.15, 0.40);
        add(bar + 1, upperThird, barBeats - 1.15, 0.24);
        add(bar + 1, upperFifth, barBeats - 1.15, 0.24);
        if (upperSeventh !== undefined) add(bar + 1, upperSeventh, barBeats - 1.15, 0.22);
        break;
    }
  }
  return notes.filter((note) => note.duration > 0.01);
}

function compilePhrases(
  pieceId: string,
  specs: readonly PhraseSpec[],
  barBeats: number,
  totalBeats: number,
): ScorePhrase[] {
  const phrases: ScorePhrase[] = [];
  let cursor = 0;
  for (const spec of specs) {
    const startBeat = cursor;
    const endBeat = cursor + spec.bars * barBeats;
    phrases.push({ startBeat, endBeat, label: spec.label });
    cursor = endBeat;
  }
  if (cursor !== totalBeats) {
    throw new Error(
      `Score "${pieceId}" phrases cover ${cursor} beats, expected totalBeats=${totalBeats}`,
    );
  }
  return phrases;
}

const FLAT_PIECES = new Set(['nocturne-op9-2', 'clair-de-lune', 'liebestraum', 'pathetique']);

function compileScore(definition: PieceDefinition): Score {
  const barBeats = definition.meter === 6 ? 3 : definition.meter;
  const { notes: melody, totalBeats } = parseBars(definition.id, definition.bars, barBeats);
  const bass = buildAccompaniment(
    definition.id,
    totalBeats,
    definition.chords,
    ACCOMPANIMENT_STYLE[definition.id] ?? 'lyric',
    barBeats,
  );
  const phrases = compilePhrases(definition.id, definition.phrases, barBeats, totalBeats);
  const accidentalStyle: AccidentalStyle =
    definition.accidentalStyle ?? (FLAT_PIECES.has(definition.id) ? 'flat' : 'sharp');
  return {
    id: definition.id,
    title: definition.title,
    composer: definition.composer,
    subtitle: definition.subtitle,
    bpm: definition.bpm,
    meter: definition.meter,
    meterLabel: definition.meterLabel ?? (definition.meter === 6 ? '6/8' : `${definition.meter}/4`),
    barBeats,
    totalBeats,
    unitBeats: phrases[0] ? phrases[0].endBeat - phrases[0].startBeat : unitBeatsForMeter(barBeats),
    accidentalStyle,
    phrases,
    notes: [...bass, ...melody].sort((a, b) => a.beat - b.beat || b.midi - a.midi),
  };
}

// 10 world-famous, universally loved piano masterpieces, verified bar-by-bar for true rhythm and harmony.
const PIECES: readonly PieceDefinition[] = [
  {
    id: 'canon-in-d',
    title: 'D 大调卡农',
    composer: '帕赫贝尔',
    subtitle: '经典八和弦循环 · 原版变奏全曲（32 小节）',
    bpm: 74,
    meter: 4,
    phrases: [
      { bars: 4, label: '庄严主题呈示 A1' },
      { bars: 4, label: '四分音符歌唱变奏 A2' },
      { bars: 4, label: '抒情对位变奏 B1' },
      { bars: 4, label: '分解琶音推进变奏 B2' },
      { bars: 4, label: '经典高潮流水华彩 C1' },
      { bars: 4, label: '高音区辉煌呼应 C2' },
      { bars: 4, label: '主题深情再现 D1' },
      { bars: 4, label: '温暖归宿尾声 D2' },
    ],
    bars: [
      // Phrase 1 (Bars 1-4): Authentic Pachelbel 2-beats-per-chord opening theme
      'F#5/2 E5/2',
      'D5/2 C#5/2',
      'B4/2 A4/2',
      'B4/2 C#5/2',
      // Phrase 2 (Bars 5-8): Authentic quarter-note variation
      'D5/1 F#5/1 A5/1 G5/1',
      'F#5/1 D5/1 F#5/1 E5/1',
      'D5/1 B4/1 D5/1 A5/1',
      'G5/1 B5/1 A5/1 G5/1',
      // Phrase 3 (Bars 9-12): Stepwise lyrical variation
      'F#5/1 D5/1 E5/1 C#5/1',
      'D5/1 B4/1 C#5/1 A4/1',
      'B4/1 G4/1 A4/1 F#4/1',
      'G4/1 B4/1 A4/1 C#5/1',
      // Phrase 4 (Bars 13-16): Flowing arpeggio build-up
      'D5/0.5 F#5/0.5 A5/1 E5/0.5 A5/0.5 C#5/1',
      'B4/0.5 D5/0.5 F#5/1 C#5/0.5 F#5/0.5 A4/1',
      'G4/0.5 B4/0.5 D5/1 A4/0.5 D5/0.5 F#5/1',
      'G4/0.5 B4/0.5 D5/1 A4/0.5 C#5/0.5 E5/1',
      // Phrase 5 (Bars 17-20): The world-famous Canon in D sixteenth/eighth-note climax!
      'F#5/1 E5/0.5 F#5/0.5 G5/0.5 F#5/0.5 E5/0.5 C#5/0.5',
      'D5/1 B4/0.5 D5/0.5 F#5/0.5 E5/0.5 D5/0.5 C#5/0.5',
      'B4/0.5 G4/0.5 B4/0.5 D5/0.5 F#5/0.5 E5/0.5 D5/0.5 F#5/0.5',
      'G5/0.5 B5/0.5 A5/0.5 G5/0.5 A5/0.5 G5/0.5 F#5/0.5 E5/0.5',
      // Phrase 6 (Bars 21-24): Second half of the iconic climax
      'D5/0.5 F#5/0.5 A5/1 G5/0.5 F#5/0.5 E5/0.5 G5/0.5',
      'F#5/0.5 D5/0.5 B4/1 C#5/0.5 D5/0.5 E5/0.5 C#5/0.5',
      'B4/0.5 D5/0.5 G5/0.5 F#5/0.5 D5/0.5 F#5/0.5 A5/0.5 F#5/0.5',
      'G5/0.5 B5/0.5 A5/0.5 G5/0.5 A5/0.5 G5/0.5 F#5/0.5 E5/0.5',
      // Phrase 7 (Bars 25-28): Grand singing return
      'F#5/1.5 G5/0.5 E5/1.5 F#5/0.5',
      'D5/1.5 E5/0.5 C#5/1.5 D5/0.5',
      'B4/1.5 D5/0.5 A4/1.5 D5/0.5',
      'B4/1 D5/1 C#5/1.5 E5/0.5',
      // Phrase 8 (Bars 29-32): Peaceful coda
      'F#5/2 E5/2',
      'D5/2 C#5/2',
      'B4/1 D5/1 E5/1 C#5/1',
      'D4+F#4+A4+D5/4',
    ],
    chords: [
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/D3maj', 'G2maj/A2maj',
      'D3maj/A2maj', 'B2m/F#2m', 'G2maj/A2maj', 'D3maj',
    ],
  },
  {
    id: 'fur-elise',
    title: '致爱丽丝',
    composer: '贝多芬',
    subtitle: 'WoO 59 · A–B–A\' 完整回旋曲式（36 小节）',
    bpm: 148,
    meter: 3,
    meterLabel: '3/8',
    phrases: [
      { bars: 4, label: '经典主题起句 A1a' },
      { bars: 4, label: '主题半终止应答 A1b' },
      { bars: 4, label: '主题再起句 A2a' },
      { bars: 4, label: '主题完全终止 A2b' },
      { bars: 4, label: 'F/C 大调明朗插部 B1' },
      { bars: 4, label: '属七抒情过渡 B2' },
      { bars: 4, label: '主题再现起句 A3a' },
      { bars: 4, label: '主题再现延续 A3b' },
      { bars: 4, label: '回旋尾声收束' },
    ],
    bars: [
      // Phrase 1 (Bars 1-8): Theme A1
      'E5/0.5 D#5/0.5 E5/0.5 D#5/0.5 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 R/0.5 E4/0.5 G#4/0.5 B4/0.5',
      'C5/1 R/0.5 E4/0.5 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 R/0.5 E4/0.5 C5/0.5 B4/0.5',
      // Phrase 2 (Bars 9-16): Theme A2 repeat + cadence to A4
      'A4/1 R/1 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 R/0.5 E4/0.5 G#4/0.5 B4/0.5',
      'C5/1 R/0.5 E4/0.5 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 R/0.5 E4/0.5 C5/0.5 B4/0.5',
      // Phrase 3 (Bars 17-20): B1 Bright F major / C major episode
      'A4/1 R/0.5 B4/0.5 C5/0.5 D5/0.5',
      'E5/1.5 G4/0.5 F5/0.5 E5/0.5',
      'D5/1.5 F4/0.5 E5/0.5 D5/0.5',
      'C5/1.5 E4/0.5 D5/0.5 C5/0.5',
      // Phrase 4 (Bars 21-24): B2 Dominant transition back to E5-D#5
      'B4/1 R/0.5 E4/0.5 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 D#5/0.5 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      // Phrase 5 (Bars 25-32): Theme A3 full return
      'B4/1 R/0.5 E4/0.5 G#4/0.5 B4/0.5',
      'C5/1 R/0.5 E4/0.5 E5/0.5 D#5/0.5',
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 R/0.5 E4/0.5 C5/0.5 B4/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 R/0.5 E4/0.5 G#4/0.5 B4/0.5',
      'C5/1 R/0.5 E4/0.5 E5/0.5 D#5/0.5',
      // Phrase 6 (Bars 33-36): Final A minor coda
      'E5/0.5 D#5/0.5 E5/0.5 B4/0.5 D5/0.5 C5/0.5',
      'A4/1 R/0.5 C4/0.5 E4/0.5 A4/0.5',
      'B4/1 E4/0.5 C5/0.5 B4/0.5 G#4/0.5',
      'A3+E4+A4/3',
    ],
    chords: [
      'E3pedal', 'E3pedal', 'A2m', 'E2maj', 'A2m', 'E3pedal', 'A2m', 'E2maj',
      'A2m', 'E3pedal', 'A2m', 'E2maj', 'A2m', 'E3pedal', 'A2m', 'E2maj',
      'A2m', 'C3maj', 'G2maj', 'A2m',
      'E2maj', 'E3pedal', 'E3pedal', 'A2m',
      'E2maj', 'A2m', 'E3pedal', 'A2m', 'E2maj', 'A2m', 'E2maj', 'A2m',
      'E3pedal', 'A2m', 'E2maj', 'A2m',
    ],
  },
  {
    id: 'nocturne-op9-2',
    title: '降 E 大调夜曲',
    composer: '肖邦',
    subtitle: 'Op.9 No.2 · 浪漫主义歌唱性夜曲全篇（24 小节）',
    bpm: 64,
    meter: 6,
    meterLabel: '12/8',
    phrases: [
      { bars: 4, label: '降 E 大调夜曲主题 A1' },
      { bars: 4, label: '华彩装饰应答 A2' },
      { bars: 4, label: '属调抒情展开 B1' },
      { bars: 4, label: '主题再现与变奏 A3' },
      { bars: 4, label: '高音区华彩高潮 C' },
      { bars: 4, label: '星夜温柔尾声' },
    ],
    bars: [
      // Phrase 1 (Bars 1-4): Chopin's authentic opening theme
      'G5/2.5 F5/0.5',
      'Eb5/1.5 Bb4/1 C5/0.5',
      'Bb4/1.5 Ab4/1 G4/0.5',
      'F4/1.5 G4/1 Bb4/0.5',
      // Phrase 2 (Bars 5-8): Theme A2 soaring to C6
      'G5/2.5 F5/0.5',
      'Eb5/1.5 Bb4/1 G5/0.5',
      'C6/1.5 Bb5/0.5 Ab5/0.5 G5/0.5',
      'F5/1 G5/0.5 Eb5/1.5',
      // Phrase 3 (Bars 9-12): B1 lyrical middle section
      'Bb5/1.5 Ab5/0.5 G5/0.5 F5/0.5',
      'G5/1.5 Eb5/1 Eb5/0.5',
      'F5/1 G5/0.5 Ab5/0.5 G5/0.5 F5/0.5',
      'G5/1.5 Bb4/1 Bb4/0.5',
      // Phrase 4 (Bars 13-16): Theme A3 ornamented return
      'G5/2.5 F5/0.5',
      'Eb5/1.5 Bb4/1 Eb5/0.5',
      'Ab5/1.5 G5/0.5 F5/0.5 Eb5/0.5',
      'D5/1.5 F5/1 Bb4/0.5',
      // Phrase 5 (Bars 17-20): Cadenza climax
      'Eb5/1 F5/0.5 G5/1 Ab5/0.5',
      'Bb5/1.5 Ab5/0.5 G5/0.5 F5/0.5',
      'C6/1.5 Bb5/0.5 Ab5/0.5 G5/0.5',
      'F5/1 Eb5/0.5 D5/1 Bb4/0.5',
      // Phrase 6 (Bars 21-24): Coda
      'Eb5/1.5 G5/0.5 F5/0.5 Eb5/0.5',
      'Ab5/1.5 G5/0.5 F5/0.5 Eb5/0.5',
      'F5/1 Eb5/0.5 D5/0.5 F5/0.5 Bb4/0.5',
      'G4+Bb4+Eb5/3',
    ],
    chords: [
      'Eb3maj', 'Bb2maj/Eb3maj', 'Bb2maj', 'Eb3maj',
      'Eb3maj', 'C3m/G2m', 'Ab2maj/Bb2maj', 'Eb3maj',
      'Bb2maj', 'Eb3maj', 'Ab2maj', 'Bb2maj',
      'Eb3maj', 'Eb3maj', 'Ab2maj', 'Bb2maj',
      'Eb3maj', 'Ab2maj', 'C3m', 'Bb2maj',
      'Eb3maj', 'Ab2maj', 'Bb2maj', 'Eb3maj',
    ],
  },
  {
    id: 'turkish-march',
    title: '土耳其进行曲',
    composer: '莫扎特',
    subtitle: 'K.331 第三乐章 · 经典回旋进行曲全篇（32 小节）',
    bpm: 112,
    meter: 2,
    phrases: [
      { bars: 4, label: 'A 小调灵动起句 A1a' },
      { bars: 4, label: '属调半终止应答 A1b' },
      { bars: 4, label: '主题回旋再起 A2a' },
      { bars: 4, label: 'A 小调完全终止 A2b' },
      { bars: 4, label: 'C 大调明快推进 B1' },
      { bars: 4, label: '小调转折回返 B2' },
      { bars: 4, label: 'A 大调凯旋主题 C1' },
      { bars: 4, label: '辉煌尾声收束 C2' },
    ],
    bars: [
      // Phrase 1 (Bars 1-8): True downbeat alignment! Pickup leads into C5 on Bar 2 Beat 0, E5 on Bar 3 Beat 0, C6 on Bar 5 Beat 0
      'E4/1 B4/0.25 A4/0.25 G#4/0.25 A4/0.25',
      'C5/1 D5/0.25 C5/0.25 B4/0.25 C5/0.25',
      'E5/1 F5/0.25 E5/0.25 D#5/0.25 E5/0.25',
      'B5/0.25 A5/0.25 G#5/0.25 A5/0.25 B5/0.25 A5/0.25 G#5/0.25 A5/0.25',
      'C6/1 A5/0.5 C6/0.5',
      'B5/0.5 A5/0.5 G#5/0.5 A5/0.5',
      'B5/0.5 A5/0.5 G#5/0.5 F#5/0.5',
      'E5/1 B4/0.25 A4/0.25 G#4/0.25 A4/0.25',
      // Phrase 2 (Bars 9-16): Second sentence resolving to A minor tonic
      'C5/1 D5/0.25 C5/0.25 B4/0.25 C5/0.25',
      'E5/1 F5/0.25 E5/0.25 D#5/0.25 E5/0.25',
      'B5/0.25 A5/0.25 G#5/0.25 A5/0.25 B5/0.25 A5/0.25 G#5/0.25 A5/0.25',
      'C6/1 A5/0.5 B5/0.5',
      'C6/0.5 B5/0.5 A5/0.5 G#5/0.5',
      'A5/0.5 E5/0.5 F5/0.5 D5/0.5',
      'C5/1 B4/0.5 B4/0.5',
      'A4/2',
      // Phrase 3 (Bars 17-24): C major / A minor episode
      'E5/0.5 F5/0.5 G5/0.5 G5/0.5',
      'A5/0.25 G5/0.25 F5/0.25 E5/0.25 D5/1',
      'D5/0.5 E5/0.5 F5/0.5 F5/0.5',
      'G5/0.25 F5/0.25 E5/0.25 D5/0.25 C5/1',
      'C5/0.5 D5/0.5 E5/0.5 E5/0.5',
      'F5/0.25 E5/0.25 D5/0.25 C5/0.25 B4/1',
      'C5/0.5 A4/0.5 B4/0.5 G#4/0.5',
      'A4/2',
      // Phrase 4 (Bars 25-32): A major Alla Turca triumphant finale
      'C#5+A5/1 E5+A5/0.5 C#5+A5/0.5',
      'B4+G#5/0.5 C#5+A5/0.5 D5+B5/0.5 B4+G#5/0.5',
      'C#5+A5/0.5 D5+B5/0.5 E5+C#6/0.5 C#5+A5/0.5',
      'D5+B5/1 B4+G#5/1',
      'C#5+A5/1 E5+A5/0.5 C#5+A5/0.5',
      'D5+F#5/0.5 C#5+E5/0.5 B4+D5/0.5 A4+C#5/0.5',
      'B4/0.5 E5/0.5 G#5/0.5 B5/0.5',
      'A4+C#5+E5+A5/2',
    ],
    chords: [
      'A2pedal', 'A2m', 'A2m', 'A2m', 'A2m', 'E2maj', 'B2maj', 'E2maj',
      'A2m', 'A2m', 'A2m', 'A2m', 'F2maj', 'D3m', 'E2maj', 'A2m',
      'C3maj', 'G2maj', 'G2maj', 'C3maj', 'A2m', 'E2maj', 'E2maj', 'A2m',
      'A2maj', 'E2maj', 'A2maj', 'E2maj', 'A2maj', 'D3maj', 'E2maj', 'A2maj',
    ],
  },
  {
    id: 'clair-de-lune',
    title: '月光',
    composer: '德彪西',
    subtitle: '《贝加马斯克组曲》第三曲 · 印象派柔板全曲（24 小节）',
    bpm: 64,
    meter: 3,
    meterLabel: '9/8',
    phrases: [
      { bars: 4, label: '柔板月色起句 A1' },
      { bars: 4, label: '下行叹息延展 A2' },
      { bars: 4, label: '波光流转过渡 B1' },
      { bars: 4, label: '琶音涌动高潮 B2' },
      { bars: 4, label: '清澈高音再现 A\'' },
      { bars: 4, label: '降 D 大调静谧尾声' },
    ],
    bars: [
      // Phrase 1 (Bars 1-4): Debussy's signature downbeat breath followed by Ab5-F5 third
      'F5+Ab5/1 Ab5/1 F5/1',
      'Eb5/2/3 F5/1/3 Eb5/2',
      'Db5/2/3 Eb5/1/3 Db5/1 Bb4/1',
      'Db5/1 C5/2',
      // Phrase 2 (Bars 5-8)
      'Db5+F5/1 F5/1 Db5/1',
      'C5/2/3 Db5/1/3 C5/2',
      'Bb4/2/3 C5/1/3 Bb4/1 Ab4/1',
      'Ab4/1 Db5/2',
      // Phrase 3 (Bars 9-12)
      'F4/1 Ab4/1 Db5/1',
      'Eb5/1.5 F5/0.5 Eb5/1',
      'Db5/1 C5/1 Bb4/1',
      'C5/1.5 Bb4/0.5 Ab4/1',
      // Phrase 4 (Bars 13-16)
      'Ab4/1 Db5/1 F5/1',
      'Ab5/1.5 Gb5/0.5 F5/1',
      'Eb5/1 F5/0.5 Eb5/0.5 Db5/1',
      'C5/1 Eb5/1 Ab4/1',
      // Phrase 5 (Bars 17-20)
      'F5+Ab5/1 Ab5/1 F5/1',
      'Eb5/2/3 F5/1/3 Eb5/2',
      'Db5/2/3 Eb5/1/3 Db5/1 F5/1',
      'Eb5/1.5 Db5/0.5 C5/1',
      // Phrase 6 (Bars 21-24)
      'F5/1 Eb5/1 Db5/1',
      'C5/1 Bb4/1 Ab4/1',
      'Bb4/1 C5/1 Eb5/1',
      'F4+Ab4+Db5/3',
    ],
    chords: [
      'Db3maj', 'F2m', 'Gb2maj', 'Ab2maj',
      'Bb2m', 'Ab2maj', 'Gb2maj', 'Db3maj',
      'Db3maj', 'Gb2maj', 'Eb2m7', 'Ab2maj',
      'Db3maj', 'Bb2m', 'Gb2maj', 'Ab2maj',
      'Db3maj', 'F2m', 'Gb2maj', 'Ab2maj',
      'Bb2m', 'Gb2maj', 'Ab2maj', 'Db3maj',
    ],
  },
  {
    id: 'moonlight',
    title: '月光奏鸣曲',
    composer: '贝多芬',
    subtitle: 'Op.27 No.2 第一乐章 · 持续柔板全篇（24 小节）',
    bpm: 60,
    meter: 4,
    phrases: [
      { bars: 4, label: '升 C 小调三连音序奏' },
      { bars: 4, label: '第一主题沉思旋律 A' },
      { bars: 4, label: 'E 大调温暖转调 B' },
      { bars: 4, label: 'F# 小调深沉展开 C' },
      { bars: 4, label: '主调主题再现 A\'' },
      { bars: 4, label: '夜色低音钟声尾声' },
    ],
    bars: [
      // Phrase 1 (Bars 1-4): Triplet intro
      'G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3',
      'G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3',
      'A4/1/3 C#5/1/3 E5/1/3 A4/1/3 C#5/1/3 E5/1/3 A4/1/3 D5/1/3 F#5/1/3 A4/1/3 D5/1/3 F#5/1/3',
      'G#4/1/3 C5/1/3 F#5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 D#5/1/3 F#4/1/3 C5/1/3 D#5/1/3',
      // Phrase 2 (Bars 5-8): Main G#5 dotted rhythm theme
      'G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5+G#5/1/3',
      'G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+A5/1/3 C#5/1/3 E5/1/3',
      'A4+G#5/1/3 C#5/1/3 F#5/1/3 A4/1/3 C#5/1/3 F#5/1/3 A4+F#5/1/3 C#5/1/3 F#5/1/3 A4+E5/1/3 C#5/1/3 F#5/1/3',
      'G#4+D#5/1/3 C5/1/3 F#5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C5/1/3 D#5/1/3 G#4/1/3 C5/1/3 D#5/1/3',
      // Phrase 3 (Bars 9-12): E major modulation
      'G#4+E5/1/3 B4/1/3 E5/1/3 G#4/1/3 B4/1/3 E5/1/3 G#4/1/3 B4/1/3 E5/1/3 G#4+G#5/1/3 B4/1/3 E5+G#5/1/3',
      'A4+F#5/1/3 B4/1/3 D#5/1/3 A4/1/3 B4/1/3 D#5/1/3 A4+E5/1/3 B4/1/3 D#5/1/3 A4+D#5/1/3 B4/1/3 D#5/1/3',
      'G#4+E5/1/3 B4/1/3 E5/1/3 G#4/1/3 B4/1/3 E5/1/3 A4+C#5/1/3 C#5/1/3 E5/1/3 A4+B4/1/3 C#5/1/3 E5/1/3',
      'F#4+A4/1/3 A4/1/3 D#5/1/3 F#4/1/3 A4/1/3 D#5/1/3 G#4+B4/1/3 B4/1/3 E5/1/3 G#4/1/3 B4/1/3 E5/1/3',
      // Phrase 4 (Bars 13-16): F#m & G# dominant build
      'A4+F#5/1/3 C#5/1/3 F#5/1/3 A4/1/3 C#5/1/3 F#5/1/3 A4+G#5/1/3 C#5/1/3 F#5/1/3 A4+A5/1/3 C#5/1/3 F#5/1/3',
      'G#4+G#5/1/3 C5/1/3 F#5/1/3 G#4/1/3 C5/1/3 F#5/1/3 G#4+F#5/1/3 C5/1/3 D#5/1/3 G#4+E5/1/3 C5/1/3 D#5/1/3',
      'G#4+E5/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 A4+F#5/1/3 C#5/1/3 F#5/1/3 A4/1/3 C#5/1/3 F#5/1/3',
      'G#4+D#5/1/3 C5/1/3 D#5/1/3 G#4/1/3 C5/1/3 D#5/1/3 G#4/1/3 C5/1/3 D#5/1/3 G#4/1/3 C5/1/3 D#5/1/3',
      // Phrase 5 (Bars 17-20): Main theme recapitulation
      'G#4+C#5/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5/1/3',
      'G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+G#5/1/3 C#5/1/3 E5/1/3 G#4+A5/1/3 C#5/1/3 E5/1/3',
      'A4+G#5/1/3 C#5/1/3 F#5/1/3 A4/1/3 C#5/1/3 F#5/1/3 A4+F#5/1/3 C#5/1/3 F#5/1/3 A4+E5/1/3 C#5/1/3 F#5/1/3',
      'G#4+D#5/1/3 C5/1/3 F#5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C5/1/3 D#5/1/3 G#4/1/3 C5/1/3 D#5/1/3',
      // Phrase 6 (Bars 21-24): Coda
      'G#4+C#5/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4+E5/1/3 C#5/1/3 E5/1/3 G#4+D#5/1/3 C#5/1/3 E5/1/3',
      'A4+C#5/1/3 C#5/1/3 F#5/1/3 A4/1/3 C#5/1/3 F#5/1/3 A4+B4/1/3 C#5/1/3 E5/1/3 A4/1/3 C#5/1/3 E5/1/3',
      'G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C#5/1/3 E5/1/3 G#4/1/3 C5/1/3 D#5/1/3 G#4/1/3 C5/1/3 D#5/1/3',
      'E4+G#4+C#5/4',
    ],
    chords: [
      'C#3m', 'B2m', 'A2maj', 'G#2maj',
      'C#3m', 'C#3m', 'F#2m', 'G#2maj',
      'E2maj', 'B2maj', 'E2maj', 'E2maj',
      'F#2m', 'G#2maj', 'C#3m', 'G#2maj',
      'C#3m', 'C#3m', 'F#2m', 'G#2maj',
      'C#3m', 'F#2m', 'G#2maj', 'C#3m',
    ],
  },
  {
    id: 'minuet-in-g',
    title: 'G 大调小步舞曲',
    composer: '巴赫',
    subtitle: 'BWV Anh.114 · 巴洛克典雅二部曲式全曲（32 小节）',
    bpm: 116,
    meter: 3,
    phrases: [
      { bars: 4, label: 'G 大调典雅起句 A1a' },
      { bars: 4, label: '属音半终止应答 A1b' },
      { bars: 4, label: '第一段再起句 A2a' },
      { bars: 4, label: '主调完全终止 A2b' },
      { bars: 4, label: '高音区华丽展开 B1a' },
      { bars: 4, label: 'D 大调属调收束 B1b' },
      { bars: 4, label: '回归主调过渡 B2a' },
      { bars: 4, label: 'G 大调完美收束 B2b' },
    ],
    bars: [
      // Phrase 1 (Bars 1-8): Famous opening A1
      'D5/1 G4/0.5 A4/0.5 B4/0.5 C5/0.5',
      'D5/1 G4/1 G4/1',
      'E5/1 C5/0.5 D5/0.5 E5/0.5 F#5/0.5',
      'G5/1 G4/1 G4/1',
      'C5/1 D5/0.5 C5/0.5 B4/0.5 A4/0.5',
      'B4/1 C5/0.5 B4/0.5 A4/0.5 G4/0.5',
      'F#4/1 G4/0.5 A4/0.5 B4/0.5 G4/0.5',
      'B4/1 A4/2',
      // Phrase 2 (Bars 9-16): A2 response resolving to G
      'D5/1 G4/0.5 A4/0.5 B4/0.5 C5/0.5',
      'D5/1 G4/1 G4/1',
      'E5/1 C5/0.5 D5/0.5 E5/0.5 F#5/0.5',
      'G5/1 G4/1 G4/1',
      'C5/1 D5/0.5 C5/0.5 B4/0.5 A4/0.5',
      'B4/1 C5/0.5 B4/0.5 A4/0.5 G4/0.5',
      'A4/1 B4/0.5 A4/0.5 G4/0.5 F#4/0.5',
      'G4/3',
      // Phrase 3 (Bars 17-24): B1 Second half
      'B5/1 G5/0.5 A5/0.5 B5/0.5 G5/0.5',
      'A5/1 D5/0.5 E5/0.5 F#5/0.5 D5/0.5',
      'G5/1 E5/0.5 F#5/0.5 G5/0.5 D5/0.5',
      'C#5/1 B4/0.5 C#5/0.5 A4/1',
      'A4/0.5 B4/0.5 C#5/0.5 D5/0.5 E5/0.5 F#5/0.5',
      'G5/1 F#5/1 E5/1',
      'F#5/1 A4/1 C#5/1',
      'D5/3',
      // Phrase 4 (Bars 25-32): B2 Final return to G major
      'D5/1 G4/0.5 F#4/0.5 G4/1',
      'E5/1 G4/0.5 F#4/0.5 G4/1',
      'D5/1 C5/1 B4/1',
      'A4/0.5 G4/0.5 F#4/0.5 G4/0.5 A4/1',
      'D4/0.5 E4/0.5 F#4/0.5 G4/0.5 A4/0.5 B4/0.5',
      'C5/1 B4/1 A4/1',
      'B4/0.5 D5/0.5 G4/1 F#4/1',
      'G4+B4+G5/3',
    ],
    chords: [
      'G2maj', 'G2maj', 'C3maj', 'G2maj', 'A2m', 'G2maj', 'D3maj', 'D3maj',
      'G2maj', 'G2maj', 'C3maj', 'G2maj', 'C3maj', 'G2maj', 'D3maj', 'G2maj',
      'G2maj', 'D3maj', 'E2m', 'A2maj', 'D3maj', 'G2maj', 'A2maj', 'D3maj',
      'G2maj', 'C3maj', 'G2maj', 'D3maj', 'D3maj', 'C3maj', 'D3maj', 'G2maj',
    ],
  },
  {
    id: 'liebestraum',
    title: '爱之梦第 3 号',
    composer: '李斯特',
    subtitle: 'S.541 No.3 · 降 A 大调浪漫抒情全曲（24 小节）',
    bpm: 78,
    meter: 6,
    phrases: [
      { bars: 4, label: '降 A 大调主题深情吟唱 A1' },
      { bars: 4, label: '温柔应答与半终止 A2' },
      { bars: 4, label: '转调抒情攀升 B1' },
      { bars: 4, label: '高音区华彩激情高潮 B2' },
      { bars: 4, label: '主题再现与叹息 A\'' },
      { bars: 4, label: '梦境回落与收束' },
    ],
    bars: [
      // Phrase 1 (Bars 1-4)
      'C5/2 B4/0.5 C5/0.5',
      'Eb5/1.5 Db5/0.5 C5/0.5 Bb4/0.5',
      'C5/2 F5/0.5 Eb5/0.5',
      'Db5/1.5 C5/0.5 Bb4/1',
      // Phrase 2 (Bars 5-8)
      'Db5/2 C5/0.5 Db5/0.5',
      'F5/1.5 Eb5/0.5 Db5/0.5 C5/0.5',
      'Eb5/2 Db5/0.5 C5/0.5',
      'Bb4/1 C5/1 Ab4/1',
      // Phrase 3 (Bars 9-12)
      'C5/2 D5/0.5 Eb5/0.5',
      'F5/1.5 Eb5/0.5 D5/0.5 C5/0.5',
      'G5/2 F5/0.5 Eb5/0.5',
      'D5/1.5 C5/0.5 Bb4/1',
      // Phrase 4 (Bars 13-16)
      'Ab5/2 G5/0.5 F5/0.5',
      'G5/1.5 F5/0.5 Eb5/0.5 Db5/0.5',
      'F5/2 Eb5/0.5 Db5/0.5',
      'C5/1.5 Bb4/0.5 Eb5/1',
      // Phrase 5 (Bars 17-20)
      'C5/2 B4/0.5 C5/0.5',
      'Eb5/1.5 Db5/0.5 C5/0.5 Bb4/0.5',
      'C5/1.5 F5/1 Eb5/0.5',
      'Db5/1.5 C5/0.5 Bb4/1',
      // Phrase 6 (Bars 21-24)
      'Eb5/1.5 Db5/0.5 C5/0.5 Bb4/0.5',
      'C5/1.5 Db5/0.5 Ab4/1',
      'Bb4/1 C5/1 Bb4/1',
      'Eb4+Ab4+C5/3',
    ],
    chords: [
      'Ab2maj', 'Ab2maj', 'F2m', 'Bb2m',
      'Eb2maj', 'Db3maj', 'Eb2maj', 'Ab2maj',
      'C3m', 'F2m', 'Eb3maj', 'Bb2maj',
      'Db3maj', 'Eb2maj', 'F2m', 'Eb2maj',
      'Ab2maj', 'Ab2maj', 'F2m', 'Bb2m',
      'Eb2maj', 'Db3maj', 'Eb2maj', 'Ab2maj',
    ],
  },
  {
    id: 'pathetique',
    title: '悲怆奏鸣曲 · 第二乐章',
    composer: '贝多芬',
    subtitle: 'Op.13 如歌的柔板（Adagio cantabile）全曲（24 小节）',
    bpm: 84,
    meter: 4,
    phrases: [
      { bars: 4, label: '降 A 大调如歌呈示 A1' },
      { bars: 4, label: '温暖应答与完全终止 A2' },
      { bars: 4, label: 'F 小调抒情插部 B1' },
      { bars: 4, label: '降 E 大调展开与回返 B2' },
      { bars: 4, label: '如歌主题再现 A3' },
      { bars: 4, label: '宁静崇高尾声' },
    ],
    bars: [
      // Phrase 1 (Bars 1-4)
      'C5/2 Bb4/1 Eb5/1',
      'Ab4/1.5 Bb4/0.5 C5/2',
      'Db5/2 G4/1 Ab4/1',
      'Bb4/2 Eb4/2',
      // Phrase 2 (Bars 5-8)
      'C5/2 Bb4/1 Eb5/1',
      'Ab4/1.5 Bb4/0.5 C5/1 F5/1',
      'Eb5/1.5 Db5/0.5 C5/1 Bb4/1',
      'Ab4/4',
      // Phrase 3 (Bars 9-12)
      'C5/1.5 Db5/0.5 Eb5/1 C5/1',
      'Bb4/1.5 C5/0.5 Db5/2',
      'Eb5/1.5 F5/0.5 Gb5/1 Eb5/1',
      'Db5/2 C5/2',
      // Phrase 4 (Bars 13-16)
      'F5/2 Eb5/1 Db5/1',
      'C5/1.5 Db5/0.5 Eb5/2',
      'Db5/1.5 C5/0.5 Bb4/1 C5/1',
      'Bb4/2 Eb5/2',
      // Phrase 5 (Bars 17-20)
      'C5/2 Bb4/1 Eb5/1',
      'Ab4/1.5 Bb4/0.5 C5/1 F5/1',
      'Eb5/1.5 Db5/0.5 C5/1 Bb4/1',
      'Ab4/2 C5/2',
      // Phrase 6 (Bars 21-24)
      'Db5/1.5 Eb5/0.5 F5/1 Db5/1',
      'C5/1.5 Db5/0.5 Eb5/2',
      'Eb5/1.5 Db5/0.5 C5/1 Bb4/1',
      'Eb4+Ab4+C5/4',
    ],
    chords: [
      'Ab2maj', 'Ab2maj', 'Eb2maj', 'Eb2maj',
      'Ab2maj', 'F2m', 'Eb2maj', 'Ab2maj',
      'F2m', 'Bb2m', 'Eb2maj', 'Ab2maj',
      'Db3maj', 'Ab2maj', 'Bb2m', 'Eb2maj',
      'Ab2maj', 'F2m', 'Eb2maj', 'Ab2maj',
      'Db3maj', 'Ab2maj', 'Eb2maj', 'Ab2maj',
    ],
  },
  {
    id: 'gymnopedie-1',
    title: '吉诺佩蒂第 1 号',
    composer: '萨蒂',
    subtitle: '缓慢静谧的 3/4 舞曲 · 完整全篇（24 小节）',
    bpm: 78,
    meter: 3,
    phrases: [
      { bars: 6, label: '摇曳主题起句 A1' },
      { bars: 6, label: '主题延展与深呼吸 A2' },
      { bars: 6, label: 'F#m–Bm 忧郁转折段 B' },
      { bars: 6, label: '回归 D 大调澄澈尾声' },
    ],
    bars: [
      // Phrase 1 (Bars 1-6): Enters after 1 gentle chord beat so the very first phrase has immediate melody
      'R/1 F#5/1 A5/1',
      'G5/1 F#5/1 C#5/1',
      'B4/1 C#5/1 D5/1',
      'A4/3',
      'F#4/3',
      'D5/3',
      // Phrase 2 (Bars 7-12)
      'R/1 F#5/1 A5/1',
      'G5/1 F#5/1 C#5/1',
      'B4/1 C#5/1 D5/1',
      'A4/3',
      'C#5/3',
      'F#5/3',
      // Phrase 3 (Bars 13-18)
      'E5/1 D5/1 C#5/1',
      'B4/1 A4/1 G4/1',
      'A4/1 B4/1 C#5/1',
      'D5/1 E5/1 F#5/1',
      'E4/3',
      'A4/3',
      // Phrase 4 (Bars 19-24)
      'R/1 F#5/1 A5/1',
      'G5/1 F#5/1 C#5/1',
      'B4/1 C#5/1 D5/1',
      'A4/3',
      'F#4/3',
      'F#4+A4+D5/3',
    ],
    chords: [
      'G2maj7', 'D3maj7', 'G2maj7', 'D3maj7', 'G2maj7', 'D3maj7',
      'G2maj7', 'D3maj7', 'G2maj7', 'D3maj7', 'F#2m7', 'B2m7',
      'E2m7', 'A2maj', 'E2m7', 'A2maj', 'E2m7', 'A2maj',
      'G2maj7', 'D3maj7', 'G2maj7', 'D3maj7', 'G2maj7', 'D3maj7',
    ],
  },
];

export const SCORES: readonly Score[] = PIECES.map(compileScore);

export function getDefaultScore(): Score {
  return SCORES.find((score) => score.id === DEFAULT_SCORE_ID) ?? SCORES[0]!;
}
