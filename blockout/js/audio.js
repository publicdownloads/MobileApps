/* Tiny synthesised sound kit — no audio files to ship. */
(function (global) {
  'use strict';

  let ctx = null;
  let enabled = true;

  function ensure() {
    if (!enabled) return null;
    if (!ctx) {
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) { enabled = false; return null; }
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(freq, dur, type, gain, delay, slideTo) {
    const c = ensure();
    if (!c) return;
    const t0 = c.currentTime + (delay || 0);
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain || 0.16, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g); g.connect(c.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.03);
  }

  function noise(dur, gain) {
    const c = ensure();
    if (!c) return;
    const n = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, n, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = c.createBufferSource();
    src.buffer = buf;
    const g = c.createGain();
    g.gain.value = gain || 0.08;
    const f = c.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 1400;
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start();
  }

  const Sound = {
    setEnabled(v) { enabled = !!v; if (enabled) ensure(); },
    isEnabled() { return enabled; },
    unlock() { ensure(); },

    exit(colorIndex) {
      const base = 420 + (colorIndex % 6) * 55;
      tone(base, 0.16, 'triangle', 0.16, 0, base * 1.9);
      noise(0.10, 0.05);
    },
    reject() {
      tone(150, 0.14, 'sawtooth', 0.09, 0, 96);
    },
    slide() {
      noise(0.07, 0.045);
      tone(240, 0.07, 'sine', 0.05);
    },
    pick() {
      tone(560, 0.05, 'sine', 0.07);
    },
    undo() {
      tone(360, 0.12, 'sine', 0.10, 0, 240);
    },
    hint() {
      tone(880, 0.10, 'sine', 0.10);
      tone(1320, 0.12, 'sine', 0.08, 0.09);
    },
    spawn() {
      tone(300, 0.22, 'triangle', 0.13, 0, 780);
      tone(600, 0.16, 'sine', 0.07, 0.05, 900);
    },
    win() {
      [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.24, 'triangle', 0.15, i * 0.085));
    }
  };

  global.Sound = Sound;
})(window);
