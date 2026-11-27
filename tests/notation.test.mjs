import test from 'node:test';
import assert from 'node:assert/strict';

import { getDefaultScore } from '../src/music/scores.ts';
import {
  bassStaffPosition,
  classifyDuration,
  isSharp,
  pageSpanBars,
  pickDancingNoteVariant,
  samplePageMelody,
  shouldAutoTurnPage,
  spellMidi,
  trebleStaffPosition,
} from '../src/render/notation.ts';

test('treble and bass staff positions spell both sharps and flats accurately', () => {
  assert.equal(trebleStaffPosition(71), 0); // B4, middle line
  assert.equal(trebleStaffPosition(64), -4); // E4, bottom line
  assert.equal(trebleStaffPosition(77), 4); // F5, top line
  assert.equal(trebleStaffPosition(60), -6); // C4, first ledger below
  assert.equal(trebleStaffPosition(72), 1); // C5, space above middle
  assert.equal(trebleStaffPosition(69), -1); // A4

  // Sharp vs Flat enharmonic spelling
  assert.equal(trebleStaffPosition(66, 'sharp'), trebleStaffPosition(65, 'sharp')); // F#4 shares F4
  assert.equal(trebleStaffPosition(75, 'flat'), trebleStaffPosition(76, 'flat')); // Eb5 shares E5
  assert.equal(trebleStaffPosition(70, 'flat'), 0); // Bb4 sits on B4 line
  assert.deepEqual(spellMidi(75, 'flat'), { octave: 5, diatonic: 2, accidental: 'flat' });
  assert.deepEqual(spellMidi(75, 'sharp'), { octave: 5, diatonic: 1, accidental: 'sharp' });

  // Bass clef positions (middle line = D3 = midi 50)
  assert.equal(bassStaffPosition(50), 0); // D3
  assert.equal(bassStaffPosition(43), -4); // G2 bottom line
  assert.equal(bassStaffPosition(57), 4); // A3 top line
  assert.equal(bassStaffPosition(60), 6); // C4 first ledger above
  assert.equal(bassStaffPosition(46, 'flat'), bassStaffPosition(47, 'flat')); // Bb2 shares B2

  assert.equal(isSharp(66), true);
  assert.equal(isSharp(65), false);
  assert.equal(isSharp(61), true);
});

test('duration classification covers whole, half, quarter, eighth, sixteenth, and dotted values', () => {
  assert.deepEqual(classifyDuration(4), { kind: 'whole', dotted: false });
  assert.deepEqual(classifyDuration(3), { kind: 'half', dotted: true });
  assert.deepEqual(classifyDuration(2), { kind: 'half', dotted: false });
  assert.deepEqual(classifyDuration(1.5), { kind: 'quarter', dotted: true });
  assert.deepEqual(classifyDuration(1), { kind: 'quarter', dotted: false });
  assert.deepEqual(classifyDuration(0.75), { kind: 'eighth', dotted: true });
  assert.deepEqual(classifyDuration(0.5), { kind: 'eighth', dotted: false });
  assert.deepEqual(classifyDuration(0.25), { kind: 'sixteenth', dotted: false });

  assert.equal(pickDancingNoteVariant(2, 0), 'half');
  assert.equal(pickDancingNoteVariant(1, 0), 'quarter');
  assert.equal(pickDancingNoteVariant(0.5, 0), 'beamedEighth');
  assert.equal(pickDancingNoteVariant(0.5, 1), 'eighth');
  assert.equal(pickDancingNoteVariant(0.25, 0), 'beamedSixteenth');
});

test('a page holds about nine seconds and turns on the bar, not while busy', () => {
  assert.equal(pageSpanBars(74, 4), 3);
  assert.equal(pageSpanBars(60, 4), 2);
  assert.ok(pageSpanBars(148, 3) >= 6);
  assert.equal(pageSpanBars(112, 2) >= 8, true);

  assert.equal(shouldAutoTurnPage({ playing: true, barIndex: 4, nextBar: 4, busy: false }), true);
  assert.equal(shouldAutoTurnPage({ playing: true, barIndex: 3, nextBar: 4, busy: false }), false);
  assert.equal(shouldAutoTurnPage({ playing: true, barIndex: 6, nextBar: 4, busy: true }), false);
  assert.equal(shouldAutoTurnPage({ playing: false, barIndex: 8, nextBar: 4, busy: false }), false);
});

test('the open page samples melody notes with duration under the playhead', () => {
  const score = getDefaultScore();
  const page = samplePageMelody(score.notes, score.totalBeats, score.barBeats, 0, 4);
  assert.ok(page.length > 0);
  assert.ok(page.length <= 10);
  assert.ok(page.every((note) => note.t >= 0 && note.t <= 1 && note.duration > 0));
  const windowBeats = score.barBeats * 4;
  const melody = score.notes.filter((note) => note.hand === 'right' && note.beat < windowBeats);
  assert.ok(melody.length >= page.length);
});
