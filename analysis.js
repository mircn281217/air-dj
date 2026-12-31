// Waveform, beat detection and the two demo loops. Follows internal/audio/bpm.go and demo.go.

export function wavePeaks(l, r, buckets = 400) {
  const out = new Array(buckets).fill(0);
  for (let i = 0; i < buckets; i++) {
    const start = Math.floor((i * l.length) / buckets);
    const end = Math.floor(((i + 1) * l.length) / buckets);
    let peak = 0;
    for (let f = start; f < end; f++) peak = Math.max(peak, Math.abs(l[f]), Math.abs(r[f]));
    out[i] = peak;
  }
  return out;
}

export function detectBeat(l, r, rate) {
  const hop = 512, n = Math.floor(l.length / hop);
  if (l.length < rate || n < 32) return { bpm: 120, beat0: 0 };
  const env = new Float64Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let f = i * hop; f < (i + 1) * hop; f++) e += l[f] * l[f] + r[f] * r[f];
    e = Math.sqrt(e / (hop * 2 + 1));
    env[i] = Math.max(0, e - prev);
    prev = e;
  }
  const minLag = Math.max(1, Math.floor((rate * 60) / 180 / hop));
  const maxLag = Math.min(Math.floor((rate * 60) / 70 / hop), Math.floor(n / 2) - 1);
  let bestLag = minLag, best = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += env[i] * env[i + lag];
    const bpm = (60 * rate) / (lag * hop);
    const score = sum * (0.75 + 0.25 * (1 - Math.abs(bpm - 120) / 240));
    if (score > best) { best = score; bestLag = lag; }
  }
  let bpm = (60 * rate) / (bestLag * hop);
  if (bpm < 80) { bpm *= 2; bestLag = Math.max(1, Math.floor(bestLag / 2)); }
  if (bpm > 160) bpm /= 2;
  let peakI = 0, peakV = -1;
  for (let i = 0; i < Math.min(n, bestLag * 2); i++) if (env[i] > peakV) { peakV = env[i]; peakI = i; }
  return { bpm, beat0: peakI * hop };
}

const noise = (i) => ((Math.imul(i, 1664525) + 1013904223) | 0) / 2147483648;
const NOTES = [[55, 55, 65.4, 49, 55, 73.4, 65.4, 49], [61.7, 61.7, 73.4, 55, 82.4, 73.4, 61.7, 55]];
const CHORDS = [[220, 261.6, 329.6], [246.9, 311.1, 370]];

export function demoLoop(kind, rate) {
  const bpm = kind ? 124 : 120;
  const beatLen = (rate * 60) / bpm;
  const frames = Math.floor(beatLen * 128);
  const L = new Float32Array(frames), R = new Float32Array(frames);
  const sin = (hz, t) => Math.sin(2 * Math.PI * hz * t);
  for (let i = 0; i < frames; i++) {
    const t = i / rate, beatPos = i / beatLen, beat = Math.floor(beatPos), frac = beatPos - beat, step = beat % 16;
    let l = 0, r = 0;
    if (frac < 0.18) l = r = sin(Math.max(42, 140 - 720 * frac), t) * Math.exp(-frac * 28) * 0.9;
    if (!kind) {
      const h = (beatPos * 2) % 1;
      if (h < 0.08 && frac > 0.45) { const n = noise(i * 3 + 11) * Math.exp(-h * 40) * 0.18; l += n * 0.8; r += n; }
    } else {
      const h = (beatPos * 4) % 1;
      if (h < 0.05) { const n = noise(i * 5 + 3) * Math.exp(-h * 50) * 0.14; l += n; r += n * 0.7; }
    }
    if (step % 8 === 4 && frac < 0.2) {
      const env = Math.exp(-frac * 22), n = noise(i * 7 + 19) * env * 0.35, tone = sin(180, t) * env * 0.2;
      l += n + tone; r += n * 0.9 + tone;
    }
    const note = NOTES[kind][Math.floor(beat / 2) % 8], env = 0.55 + 0.45 * Math.sin(2 * Math.PI * frac);
    const bass = (sin(note, t) * 0.28 + (kind ? sin(note * 2, t) * 0.08 : 0)) * env;
    l += bass; r += bass;
    if (step % 4 === 0 && frac < 0.35) {
      const s = CHORDS[kind].reduce((sum, hz) => sum + sin(hz, t), 0) * Math.exp(-frac * 8) * 0.07;
      l += s * 0.9; r += s;
    }
    L[i] = Math.max(-0.95, Math.min(0.95, l));
    R[i] = Math.max(-0.95, Math.min(0.95, r));
  }
  return { l: L, r: R, bpm };
}
