import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SCORE_ID, SCORES, UNIT_BEATS, getDefaultScore } from '../src/music/scores.ts';
import { ENTRANCE_PRELUDE_SEC, RESET_AFTER_MS, ScorePlayer } from '../src/music/ScorePlayer.ts';

class FakePiano {
  constructor() {
    this.time = 0;
    this.scheduled = [];
    this.stopCalls = 0;
  }

  now() { return this.time; }
  resume() {}
  schedule(midi, startSec, durationSec, velocity) {
    this.scheduled.push({ midi, startSec, durationSec, velocity });
  }
  stopAll() { this.stopCalls += 1; }
  setVolume() {}
}

test('ten structured scores compile with valid note events', () => {
  assert.equal(SCORES.length, 10);
  assert.equal(new Set(SCORES.map((score) => score.id)).size, 10);
  assert.equal(getDefaultScore().id, DEFAULT_SCORE_ID);
  assert.equal(getDefaultScore().id, SCORES[0].id);
  assert.equal(getDefaultScore().title, 'D 大调卡农');

  const expectedFlats = new Set(['nocturne-op9-2', 'clair-de-lune', 'liebestraum', 'pathetique']);
  for (const score of SCORES) {
    assert.equal(
      score.accidentalStyle,
      expectedFlats.has(score.id) ? 'flat' : 'sharp',
      `${score.id} should specify matching key accidental style`,
    );
    const barCount = score.totalBeats / score.barBeats;
    assert.ok(barCount >= 24, `${score.id} should be a complete 24+ bar piece (got ${barCount} bars)`);
    assert.ok(score.totalBeats >= 64, `${score.id} should be a complete multi-phrase piece`);
    assert.ok(score.barBeats >= 2, `${score.id} needs a valid meter`);
    assert.equal(score.totalBeats % score.barBeats, 0, `${score.id} should end on a bar line`);
    assert.ok(score.phrases.length >= 4, `${score.id} must have complete multi-section phrase segmentation`);
    assert.equal(score.phrases[0].startBeat, 0, `${score.id} first phrase starts at beat 0`);
    assert.equal(score.phrases.at(-1).endBeat, score.totalBeats, `${score.id} final phrase ends at totalBeats`);
    for (let i = 0; i < score.phrases.length; i++) {
      const p = score.phrases[i];
      assert.equal(p.startBeat % score.barBeats, 0, `${score.id} phrase ${i} starts on bar line`);
      assert.equal(p.endBeat % score.barBeats, 0, `${score.id} phrase ${i} ends on bar line`);
      assert.ok(p.endBeat - p.startBeat >= 8, `${score.id} phrase ${i} should be a full musical phrase`);
      if (i > 0) assert.equal(p.startBeat, score.phrases[i - 1].endBeat);
    }
    assert.ok(score.meterLabel.length > 0);
    assert.ok(score.notes.length > 60, `${score.id} should contain full melody and accompaniment`);
    assert.ok(score.notes.every((note) => note.beat >= 0 && note.beat < score.totalBeats));
    assert.ok(score.notes.every((note) => note.duration > 0 && note.duration <= 16));
    assert.ok(score.notes.every((note) => Number.isInteger(note.midi) && note.midi >= 36 && note.midi <= 96));

    const bass = score.notes.filter((note) => note.hand === 'left');
    assert.ok(
      bass.every((note) => Math.abs(note.beat * 2 - Math.round(note.beat * 2)) < 0.001),
      `${score.id} bass must stay on the eighth-note grid`,
    );
    for (let bar = 0; bar < score.totalBeats; bar += score.barBeats) {
      assert.ok(
        bass.some((note) => Math.abs(note.beat - bar) < 0.001),
        `${score.id} bar at beat ${bar} should anchor a left-hand downbeat`,
      );
    }
    const melodyEnd = Math.max(0, ...score.notes.filter((note) => note.hand === 'right').map((note) => note.beat + note.duration));
    assert.ok(Math.abs(score.totalBeats - melodyEnd) < 0.01, `${score.id} should sustain to the final bar line`);

    // Verify harmonic consonance on the final resolution bar: melody tonic/chord tones must match bass root scale
    const lastBarBeat = score.totalBeats - score.barBeats;
    const finalBass = bass.filter((n) => Math.abs(n.beat - lastBarBeat) < 0.01);
    const finalMelody = score.notes.filter((n) => n.hand === 'right' && n.beat >= lastBarBeat);
    assert.ok(finalBass.length > 0 && finalMelody.length > 0, `${score.id} must have final bar cadence`);
    const rootPc = finalBass[0].midi % 12;
    const finalPcs = new Set(finalMelody.map((n) => n.midi % 12));
    assert.ok(
      finalPcs.has(rootPc) || finalPcs.has((rootPc + 7) % 12),
      `${score.id} final cadence melody must resolve to tonic chord`,
    );
  }
});

test('one keystroke schedules one complete musical phrase and clips notes at its boundary', async () => {
  const piano = new FakePiano();
  const score = getDefaultScore();
  const firstPhrase = score.phrases[0];
  const player = new ScorePlayer(piano, score);
  const visuals = [];
  player.onNoteEvent = (event) => visuals.push(event);

  const unit = await player.trigger(1_000);
  assert.equal(unit.startBeat, 0);
  assert.equal(unit.endBeat, firstPhrase.endBeat);
  assert.equal(player.getSnapshot(1_000).cursorBeat, firstPhrase.endBeat);
  assert.ok(piano.scheduled.length >= 10);
  assert.ok(visuals.length >= 10);
  assert.ok(visuals.every((event) => typeof event.durationBeats === 'number' && event.durationBeats > 0));

  const phraseBeats = firstPhrase.endBeat - firstPhrase.startBeat;
  const unitDurationSec = phraseBeats * (60 / score.bpm);
  const lead = 0.025 + ENTRANCE_PRELUDE_SEC;
  assert.ok(unitDurationSec > 3);
  assert.ok(piano.scheduled.every((note) => note.startSec >= lead - 0.0001));
  assert.ok(piano.scheduled.every((note) => note.startSec < lead + unitDurationSec + 0.0001));
  assert.ok(piano.scheduled.every((note) => note.durationSec <= unitDurationSec + 0.0001));
  assert.equal(player.getSnapshot(1_000).settling, true);
  assert.ok(player.getSnapshot(1_000).settleProgress < 0.05);
  const duringPrelude = 1_000 + ENTRANCE_PRELUDE_SEC * 500;
  assert.equal(player.getSnapshot(duringPrelude).settling, true);
  assert.ok(player.getSnapshot(duringPrelude).settleProgress > 0.4);
  assert.ok(player.getSnapshot(duringPrelude).settleProgress < 0.6);
  const afterPrelude = 1_000 + ENTRANCE_PRELUDE_SEC * 1_000 + 40;
  assert.equal(player.getSnapshot(afterPrelude).settling, false);
  assert.equal(player.getSnapshot(afterPrelude).state, 'playing');
  assert.equal(player.getSnapshot(afterPrelude).phraseLabel, firstPhrase.label);
  assert.equal(player.getSnapshot(afterPrelude).isFinalBar, false);
});

test('a new sitting straightens the tie once; the next phrase and a reset behave differently', async () => {
  const piano = new FakePiano();
  const score = getDefaultScore();
  const player = new ScorePlayer(piano, score);
  piano.time = 2;
  await player.trigger(2_000);

  const phraseBeats = score.phrases[0].endBeat - score.phrases[0].startBeat;
  const unitSec = phraseBeats * (60 / score.bpm);
  const visualEnd = 2_000 + (0.025 + ENTRANCE_PRELUDE_SEC + unitSec) * 1_000;
  const resumeAt = visualEnd + 500;
  piano.time = resumeAt / 1_000;
  const before = piano.scheduled.length;
  await player.trigger(resumeAt);
  const continued = piano.scheduled.slice(before);
  const continuedStart = Math.min(...continued.map((note) => note.startSec));
  assert.ok(Math.abs(continuedStart - (piano.time + 0.025)) < 0.02);
  assert.equal(player.getSnapshot(resumeAt).settling, false);

  player.reset();
  const restartAt = resumeAt + 20;
  piano.time = restartAt / 1_000;
  const marked = piano.scheduled.length;
  await player.trigger(restartAt);
  const restarted = piano.scheduled.slice(marked);
  const restartStart = Math.min(...restarted.map((note) => note.startSec));
  assert.ok(Math.abs(restartStart - (piano.time + 0.025 + ENTRANCE_PRELUDE_SEC)) < 0.02);
  assert.equal(player.getSnapshot(restartAt).settling, true);
});

test('a short pause resumes from the exact score cursor', async () => {
  const piano = new FakePiano();
  const player = new ScorePlayer(piano, getDefaultScore());

  const score = getDefaultScore();
  const firstPhrase = score.phrases[0];
  const secondPhrase = score.phrases[1];
  piano.time = 1;
  await player.trigger(1_000);
  assert.equal(player.getSnapshot(1_100).cursorBeat, firstPhrase.endBeat);

  // Wait until the whole first phrase has finished, but stay under the reset threshold.
  const segmentMs = (firstPhrase.endBeat - firstPhrase.startBeat) * (60 / score.bpm) * 1_000;
  const resumeAt = 1_000 + ENTRANCE_PRELUDE_SEC * 1_000 + segmentMs + 700;
  piano.time = resumeAt / 1_000;
  player.tick(resumeAt);
  assert.equal(player.getSnapshot(resumeAt).state, 'paused');
  assert.equal(player.getSnapshot(resumeAt).cursorBeat, firstPhrase.endBeat);

  const secondUnit = await player.trigger(resumeAt);
  assert.equal(secondUnit.startBeat, secondPhrase.startBeat);
  assert.equal(player.getSnapshot(resumeAt).cursorBeat, secondPhrase.endBeat);
});

test('long inactivity stops queued voices and restarts at beat zero', async () => {
  const piano = new FakePiano();
  const score = getDefaultScore();
  const player = new ScorePlayer(piano, score);

  piano.time = 1;
  await player.trigger(1_000);
  assert.equal(player.getSnapshot(1_000).cursorBeat, score.phrases[0].endBeat);

  const idleAt = 1_000 + RESET_AFTER_MS + 10;
  piano.time = idleAt / 1_000;
  player.tick(idleAt);
  assert.equal(player.getSnapshot(idleAt).cursorBeat, 0);
  assert.equal(piano.stopCalls, 1);

  const restart = await player.trigger(idleAt);
  assert.equal(restart.startBeat, 0);
});

test('switching scores resets playback to the new score beginning', async () => {
  const piano = new FakePiano();
  const player = new ScorePlayer(piano, getDefaultScore());
  piano.time = 1;
  await player.trigger(1_000);

  const next = SCORES.find((score) => score.id === 'fur-elise');
  assert.ok(next);
  player.setScore(next);

  const snapshot = player.getSnapshot(1_000);
  assert.equal(snapshot.score.id, 'fur-elise');
  assert.equal(snapshot.cursorBeat, 0);
  assert.equal(snapshot.state, 'idle');
});

test('idle reset waits until queued melody segments finish', async () => {
  const piano = new FakePiano();
  const baseScore = SCORES.find((score) => score.id === 'gymnopedie-1');
  assert.ok(baseScore);
  // Slow tempo in test so two phrases span > 60s and stay playing past RESET_AFTER_MS.
  const slowScore = { ...baseScore, bpm: 24 };
  const player = new ScorePlayer(piano, slowScore);

  piano.time = 1;
  await player.trigger(1_000);
  piano.time = 1.2;
  await player.trigger(1_200);
  const expectedCursor = slowScore.phrases[1].endBeat;
  assert.equal(player.getSnapshot(1_200).cursorBeat, expectedCursor);

  // Input has been idle for over 60s, but the second slow phrase is still playing.
  const checkAt = RESET_AFTER_MS + 1_200 + 100;
  piano.time = checkAt / 1_000;
  player.tick(checkAt);
  assert.equal(player.getSnapshot(checkAt).state, 'playing');
  assert.equal(player.getSnapshot(checkAt).cursorBeat, expectedCursor);
  assert.equal(piano.stopCalls, 0);
  assert.ok(player.getSnapshot(checkAt).resetInMs > 0);
});

test('isFinalBar becomes true while playing the last bar of a score', async () => {
  const piano = new FakePiano();
  const score = getDefaultScore();
  const player = new ScorePlayer(piano, score);

  let currentMs = 1_000;
  for (let i = 0; i < score.phrases.length; i++) {
    piano.time = currentMs / 1_000;
    const unit = await player.trigger(currentMs);
    assert.ok(unit);
    currentMs = unit.visualEndMs - 120;
  }
  const finalBarMs = currentMs;
  const snapshot = player.getSnapshot(finalBarMs);
  assert.equal(snapshot.state, 'playing');
  assert.equal(snapshot.isFinalBar, true);
  assert.equal(snapshot.phraseLabel, score.phrases.at(-1).label);
});
