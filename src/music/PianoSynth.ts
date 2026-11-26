import type { PianoScheduler } from '../core/types.ts';

interface Voice {
  env: GainNode;
  oscillators: OscillatorNode[];
}

interface PartialSpec {
  ratio: number;
  gain: number;
  type: OscillatorType;
}

const PARTIALS: readonly PartialSpec[] = [
  { ratio: 1, gain: 1.0, type: 'sine' },
  { ratio: 2, gain: 0.34, type: 'sine' },
  { ratio: 3, gain: 0.13, type: 'triangle' },
  { ratio: 4.01, gain: 0.055, type: 'sine' },
  { ratio: 5.96, gain: 0.022, type: 'sine' },
];

/** A compact additive-synthesis piano. Notes are scheduled from score data. */
export class WebAudioPiano implements PianoScheduler {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private voices = new Set<Voice>();
  private volume = 0.72;

  private ensureContext(): AudioContext {
    if (this.context && this.master) return this.context;

    const ctor = window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!ctor) throw new Error('Web Audio is not available in this browser');

    const ctx = new ctor();
    const master = ctx.createGain();
    master.gain.value = this.volume * 0.55;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 16;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.25;

    const convolver = ctx.createConvolver();
    convolver.buffer = this.createImpulse(ctx, 1.55);
    const wet = ctx.createGain();
    wet.gain.value = 0.17;

    master.connect(compressor);
    master.connect(convolver);
    convolver.connect(wet);
    wet.connect(compressor);
    compressor.connect(ctx.destination);

    this.context = ctx;
    this.master = master;
    return ctx;
  }

  private createImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < length; i++) {
        const decay = Math.pow(1 - i / length, 2.7);
        data[i] = (Math.random() * 2 - 1) * decay * 0.45;
      }
    }
    return buffer;
  }

  public now(): number {
    return this.context?.currentTime ?? 0;
  }

  public async resume(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state !== 'running') {
      // In WKWebView without an in-window user gesture, ctx.resume() can stay pending;
      // never block ScorePlayer.trigger() so visual cat animations still run.
      await Promise.race([
        ctx.resume().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 25)),
      ]);
    }
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.volume * 0.55, this.context.currentTime, 0.015);
    }
  }

  public schedule(midi: number, startSec: number, durationSec: number, velocity: number): void {
    const ctx = this.ensureContext();
    const master = this.master;
    if (!master) return;

    const frequency = 440 * Math.pow(2, (midi - 69) / 12);
    const env = ctx.createGain();
    const peak = Math.max(0.0002, Math.min(1, velocity) * 0.13);
    const start = Math.max(startSec, ctx.currentTime);
    const releaseSec = Math.min(2.1, Math.max(0.42, durationSec * 1.65 + 0.24));
    const end = start + releaseSec;

    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(peak, start + 0.011);
    env.gain.exponentialRampToValueAtTime(peak * 0.44, start + 0.18);
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    env.connect(master);

    // Gentle high-register warmth rolloff so long writing sessions stay fatigue-free.
    const brightness = Math.max(0.45, Math.min(1, 1.15 - (midi - 48) / 60));
    const oscillators: OscillatorNode[] = [];
    for (let i = 0; i < PARTIALS.length; i++) {
      const partial = PARTIALS[i]!;
      const osc = ctx.createOscillator();
      const partialGain = ctx.createGain();
      osc.type = partial.type;
      osc.frequency.setValueAtTime(frequency * partial.ratio, start);
      osc.detune.setValueAtTime(i % 2 === 0 ? -1.5 : 1.5, start);
      partialGain.gain.value = i === 0 ? partial.gain : partial.gain * brightness;
      osc.connect(partialGain);
      partialGain.connect(env);
      osc.start(start);
      osc.stop(end + 0.05);
      oscillators.push(osc);
    }

    const voice: Voice = { env, oscillators };
    this.voices.add(voice);
    oscillators[0]!.onended = () => {
      this.voices.delete(voice);
      try { env.disconnect(); } catch { /* already disconnected */ }
    };
  }

  public stopAll(): void {
    const ctx = this.context;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const voice of [...this.voices]) {
      voice.env.gain.cancelScheduledValues(now);
      voice.env.gain.setTargetAtTime(0.0001, now, 0.012);
      for (const osc of voice.oscillators) {
        try { osc.stop(now + 0.045); } catch { /* oscillator already ended */ }
      }
      this.voices.delete(voice);
    }
  }
}
