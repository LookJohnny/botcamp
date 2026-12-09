/*
 * Lightweight WebAudio tactile foley synthesizer (inspired by Mini Motorways,
 * News Tower, and Papers, Please). Generates organic clicks, pneumatic air-tube
 * whooshes, warm dispatch chimes, and rubber-stamp thuds with zero audio assets.
 */

export interface OfficeAudioEngine {
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  playDeskSelect(): void;
  playPaperPickup(): void;
  playDispatchChime(matchScore?: number): void;
  playPneumaticWhoosh(): void;
  playStampApprove(): void;
  playStampRevise(): void;
  dispose(): void;
}

export function createOfficeAudio(initialEnabled: boolean = true): OfficeAudioEngine {
  let enabled = initialEnabled;
  let ctx: AudioContext | null = null;

  const ensureCtx = (): AudioContext | null => {
    if (!enabled || typeof window === "undefined") return null;
    if (!ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  };

  const tone = (
    freq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    type: OscillatorType = "sine",
    delay: number = 0,
  ) => {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  };

  const noiseBurst = (
    duration: number,
    gainPeak: number,
    bandFreq: number,
    q: number = 1.4,
    sweepTo?: number,
  ) => {
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime;
    const sampleCount = Math.max(256, Math.floor(ac.sampleRate * duration));
    const buffer = ac.createBuffer(1, sampleCount, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    const src = ac.createBufferSource();
    src.buffer = buffer;

    const filter = ac.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(bandFreq, now);
    if (sweepTo) {
      filter.frequency.exponentialRampToValueAtTime(sweepTo, now + duration);
    }
    filter.Q.setValueAtTime(q, now);

    const gain = ac.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ac.destination);
    src.start(now);
    src.stop(now + duration + 0.02);
  };

  return {
    setEnabled(next) {
      enabled = next;
      if (!next && ctx && ctx.state === "running") {
        void ctx.suspend().catch(() => {});
      }
    },
    isEnabled() {
      return enabled;
    },
    playDeskSelect() {
      tone(340, 260, 0.055, 0.045, "triangle");
    },
    playPaperPickup() {
      noiseBurst(0.085, 0.05, 1900, 1.2, 2900);
    },
    playDispatchChime(matchScore = 80) {
      const root = matchScore >= 90 ? 523.25 : 440; // C5 for best match, A4 otherwise
      tone(root, root, 0.16, 0.055, "sine", 0);
      tone(root * 1.25, root * 1.25, 0.22, 0.05, "sine", 0.07);
      if (matchScore >= 90) {
        tone(root * 1.5, root * 1.5, 0.26, 0.04, "triangle", 0.14);
      }
    },
    playPneumaticWhoosh() {
      // News Tower inspired pneumatic tube fwoop + soft cap pop
      noiseBurst(0.28, 0.075, 520, 2.2, 1650);
      tone(190, 420, 0.14, 0.04, "sine", 0.02);
      tone(660, 520, 0.09, 0.045, "triangle", 0.22);
    },
    playStampApprove() {
      // Papers, Please chunky wooden stamp thud + warm approval harmonic
      tone(150, 52, 0.13, 0.12, "triangle", 0);
      noiseBurst(0.06, 0.08, 420, 0.9);
      tone(392, 392, 0.18, 0.045, "sine", 0.09);
      tone(523.25, 523.25, 0.28, 0.05, "sine", 0.16);
    },
    playStampRevise() {
      tone(185, 92, 0.11, 0.09, "triangle", 0);
      noiseBurst(0.09, 0.06, 1300, 1.3, 850);
      tone(311.13, 277.18, 0.16, 0.038, "sine", 0.08);
    },
    dispose() {
      if (ctx) {
        void ctx.close().catch(() => {});
        ctx = null;
      }
    },
  };
}
