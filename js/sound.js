/**
 * Zero-asset Web Audio API synthesizer for realistic, cute bubble wrap pops.
 * Lazily initialized on first interaction so initial load costs 0 bytes of audio.
 */

let ctx = null;
let noiseBuffer = null;

function ensureContext() {
  if (!ctx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx();
  }
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  if (!noiseBuffer) {
    const length = Math.floor(ctx.sampleRate * 0.032);
    noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      // Exponentially decaying white noise for crisp plastic snap
      const env = Math.pow(1 - i / length, 2.4);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return ctx;
}

export function playPop({ isStar = false } = {}) {
  const audio = ensureContext();
  if (!audio) return;

  const now = audio.currentTime;
  const jitter = 0.88 + Math.random() * 0.26;

  // 1. Resonant air-pocket bloop-snap
  const osc = audio.createOscillator();
  const oscGain = audio.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(520 * jitter, now);
  osc.frequency.exponentialRampToValueAtTime(115 * jitter, now + 0.032);

  oscGain.gain.setValueAtTime(0.001, now);
  oscGain.gain.linearRampToValueAtTime(0.42, now + 0.003);
  oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.038);

  osc.connect(oscGain);
  oscGain.connect(audio.destination);
  osc.start(now);
  osc.stop(now + 0.042);

  // 2. Crisp plastic-film crackle burst
  const noise = audio.createBufferSource();
  noise.buffer = noiseBuffer;

  const filter = audio.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(2400 * jitter, now);
  filter.Q.setValueAtTime(2.0, now);

  const noiseGain = audio.createGain();
  noiseGain.gain.setValueAtTime(0.48, now);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);

  noise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(audio.destination);
  noise.start(now);
  noise.stop(now + 0.028);

  // 3. Cute sparkle twinkle for golden star bubble
  if (isStar) {
    const notes = [880, 1318.5];
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.055;
      const chime = audio.createOscillator();
      const gain = audio.createGain();
      chime.type = 'sine';
      chime.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      chime.connect(gain);
      gain.connect(audio.destination);
      chime.start(t);
      chime.stop(t + 0.24);
    });
  }
}

export function playSheetClear() {
  const audio = ensureContext();
  if (!audio) return;

  const now = audio.currentTime;
  const chord = [523.25, 659.25, 783.99, 1046.5];
  chord.forEach((freq, i) => {
    const t = now + i * 0.065;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.15, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  });
}

export function playInflate() {
  const audio = ensureContext();
  if (!audio) return;

  const now = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(240, now);
  osc.frequency.exponentialRampToValueAtTime(520, now + 0.11);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.linearRampToValueAtTime(0.14, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
  osc.connect(gain);
  gain.connect(audio.destination);
  osc.start(now);
  osc.stop(now + 0.14);
}
