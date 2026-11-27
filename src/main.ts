import './style.css';
import { attachBrowserInput, attachTauriInput, type PianoInputEvent } from './core/input.ts';
import type { Score } from './core/types.ts';
import { WebAudioPiano } from './music/PianoSynth.ts';
import { ScorePlayer } from './music/ScorePlayer.ts';
import { getDefaultScore, SCORES } from './music/scores.ts';
import { PianoCatCanvas } from './render/PianoCatCanvas.ts';

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id) as T | null;
  if (!element) throw new Error(`Missing DOM element: #${id}`);
  return element;
}

const isTauri = Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
if (!isTauri) {
  document.body.classList.add('browser-preview');
}

const canvas = must<HTMLCanvasElement>('stage');
const scoreSelect = must<HTMLSelectElement>('score-select');
const statePill = must<HTMLSpanElement>('state-pill');
const beatLabel = must<HTMLSpanElement>('beat-label');
const playButton = must<HTMLButtonElement>('play-button');
const resetButton = must<HTMLButtonElement>('reset-button');
const volume = must<HTMLInputElement>('volume');

let currentScore: Score = getDefaultScore();
const synth = new WebAudioPiano();
const player = new ScorePlayer(synth, currentScore);
const renderer = new PianoCatCanvas(canvas, () => player.getSnapshot(), currentScore, { petMode: true });
player.onNoteEvent = (event) => renderer.onNoteEvent(event);
renderer.start();

for (const [index, score] of SCORES.entries()) {
  const option = document.createElement('option');
  option.value = score.id;
  option.textContent = `${String(index + 1).padStart(2, '0')} · ${score.title}`;
  scoreSelect.appendChild(option);
}
scoreSelect.value = currentScore.id;

function blurControl(): void {
  (document.activeElement as HTMLElement | null)?.blur();
}

async function advance(atMs = performance.now()): Promise<void> {
  player.tick(atMs);
  await player.trigger(atMs);
  updateUI();
}

function updateUI(now = performance.now()): void {
  player.tick(now);
  const snapshot = player.getSnapshot(now);
  const stateText: Record<typeof snapshot.state, string> = {
    idle: '等待第一击',
    queued: '乐谱已排队',
    playing: '正在演奏',
    paused: '暂停点已保留',
  };
  statePill.textContent = snapshot.settling ? '正了正领带' : stateText[snapshot.state];
  statePill.className = `hud-pill${snapshot.state === 'playing' ? ' playing' : snapshot.state === 'paused' ? ' paused' : ''}`;
  beatLabel.textContent = `${snapshot.currentBeat.toFixed(1)} / ${snapshot.score.totalBeats} 拍`;
  beatLabel.title = snapshot.phraseLabel ?? snapshot.score.subtitle;
}

function selectScore(id: string): void {
  const next = SCORES.find((score) => score.id === id);
  if (!next) return;
  currentScore = next;
  scoreSelect.value = next.id;
  player.setScore(next);
  renderer.setScore(next);
  updateUI();
}

function resetScore(): void {
  player.reset();
  renderer.setScore(currentScore);
  updateUI();
}

scoreSelect.addEventListener('change', () => {
  selectScore(scoreSelect.value);
  blurControl();
});

playButton.addEventListener('click', () => {
  blurControl();
  void advance();
});

resetButton.addEventListener('click', () => {
  blurControl();
  resetScore();
});

volume.addEventListener('input', () => {
  synth.setVolume(Number(volume.value) / 100);
});

function handleInput(event: PianoInputEvent): void {
  switch (event.kind) {
    case 'keyDown':
      if (!event.repeat) void advance();
      break;
    case 'mouseMove':
      renderer.onMouseMove(event.nx, event.ny);
      break;
    case 'mouseDown':
      renderer.onMouseDown(event.button, {
        nx: event.nx,
        ny: event.ny,
        local: event.local,
      });
      break;
  }
}

let startDragging: () => void = () => {};
attachBrowserInput(canvas, handleInput, () => startDragging());
void attachTauriInput({
  onInput: handleInput,
  onSelectScore: selectScore,
  onReset: resetScore,
})
  .then((bridge) => {
    startDragging = bridge.startDragging;
  })
  .catch(() => {
    // Browser preview does not expose Tauri's global input bridge.
  });

updateUI();
window.setInterval(() => updateUI(), 100);
