export type Mixer = {
  unlock: () => void;
  setSpeed: (speed: number, boost: boolean) => void;
  bump: () => void;
  tone: (freq: number, dur: number, vol: number) => void;
  toggle: () => boolean;
  muted: () => boolean;
};

export function createMixer(): Mixer {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let engine: OscillatorNode | null = null;
  let engineGain: GainNode | null = null;
  let mute = false;

  function unlock(): void {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    if (!ctx) {
      ctx = new AC({ latencyHint: "interactive" });
      master = ctx.createGain();
      master.gain.value = 0.8;
      master.connect(ctx.destination);
      engineGain = ctx.createGain();
      engineGain.gain.value = 0;
      engineGain.connect(master);
      engine = ctx.createOscillator();
      engine.type = "sawtooth";
      engine.frequency.value = 54;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 420;
      engine.connect(filter);
      filter.connect(engineGain);
      engine.start();
    }
    if (ctx.state === "suspended") void ctx.resume();
  }

  let lastAudio = 0;
  let lastSpeed = 0;
  let lastBoost = false;

  function setSpeed(speed: number, boost: boolean): void {
    if (!ctx || !engine || !engineGain || !master) return;
    const nowMs = performance.now();
    if (nowMs - lastAudio < 100 && Math.abs(speed - lastSpeed) < 24 && boost === lastBoost) return;
    lastAudio = nowMs;
    lastSpeed = speed;
    lastBoost = boost;
    const now = ctx.currentTime;
    if (mute) {
      engineGain.gain.setTargetAtTime(0, now, 0.04);
      return;
    }
    const s = Math.min(1, Math.abs(speed) / 460);
    engine.frequency.setTargetAtTime((boost ? 70 : 46) + s * 120, now, 0.08);
    engineGain.gain.setTargetAtTime(0.012 + s * 0.045, now, 0.08);
  }

  function tone(freq: number, dur: number, vol: number): void {
    if (!ctx || !master || mute) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start();
    osc.stop(ctx.currentTime + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
  }

  function bump(): void {
    if (!ctx || !master || mute) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(180, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(50, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.14);
    osc.connect(gain);
    gain.connect(master);
    osc.start();
    osc.stop(ctx.currentTime + 0.16);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
  }

  return {
    unlock,
    setSpeed,
    bump,
    tone,
    toggle: () => {
      mute = !mute;
      if (mute && engineGain && ctx) engineGain.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      return mute;
    },
    muted: () => mute,
  };
}
