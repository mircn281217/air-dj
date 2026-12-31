// Air DJ sound engine for the browser. Follows internal/audio/engine.go.
const SR = sampleRate;
const GATE_STEP = 1 / (SR * 0.01); // 10 ms fade when a song starts, stops or is held still
const SEEK_LEN = Math.round(SR * 0.02);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const beatFrames = (bpm) => (SR * 60) / (bpm < 1 ? 120 : bpm);

class Smooth {
  constructor(ms, value) {
    this.value = value;
    this.coeff = 1 - Math.exp(-1 / Math.max(1, (SR * ms) / 1000));
  }
  next(target) { return (this.value += (target - this.value) * this.coeff); }
}

class Biquad {
  constructor() {
    this.z1L = this.z2L = this.z1R = this.z2R = 0;
    this.l = this.r = 0;
    this.set(1, 0, 0, 1, 0, 0);
  }
  set(b0, b1, b2, a0, a1, a2) {
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  process(l, r) {
    const outL = this.b0 * l + this.z1L;
    this.z1L = this.b1 * l - this.a1 * outL + this.z2L;
    this.z2L = this.b2 * l - this.a2 * outL;
    const outR = this.b0 * r + this.z1R;
    this.z1R = this.b1 * r - this.a1 * outR + this.z2R;
    this.z2R = this.b2 * r - this.a2 * outR;
    this.l = outL; this.r = outR;
  }
  pass(freq, q, high) {
    const w = (2 * Math.PI * clamp(freq, 40, 18000)) / SR;
    const cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
    if (high) this.set((1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
    else this.set((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
  }
  lowShelf(freq, db) {
    const A = Math.pow(10, db / 40), w = (2 * Math.PI * freq) / SR;
    const cos = Math.cos(w), t = 2 * Math.sqrt(A) * (Math.sin(w) / 2) * Math.SQRT2;
    this.set(
      A * (A + 1 - (A - 1) * cos + t), 2 * A * (A - 1 - (A + 1) * cos), A * (A + 1 - (A - 1) * cos - t),
      A + 1 + (A - 1) * cos + t, -2 * (A - 1 + (A + 1) * cos), A + 1 + (A - 1) * cos - t,
    );
  }
}

class Limiter {
  constructor() { this.gain = 1; }
  process(x) {
    const ax = Math.abs(x);
    const needed = ax > 0.95 ? 0.95 / ax : 1;
    if (needed < this.gain) this.gain = needed;
    else this.gain += (1 - this.gain) * 0.002;
    return clamp(x * this.gain, -0.99, 0.99);
  }
}

class Deck {
  constructor() {
    this.audio = null;
    this.playing = this.scratching = this.wasOn = this.loopOn = false;
    this.pos = this.scratchPos = this.loopStart = this.loopEnd = 0;
    this.loopBeats = 4;
    this.bpm = 120; this.beat0 = 0; this.uncertain = false; this.note = "";
    this.resetTone();
    this.volS = new Smooth(15, 0.9);
    this.lowS = new Smooth(20, 0);
    this.filtS = new Smooth(18, 0);
    this.echoS = new Smooth(20, 0);
    this.rateS = new Smooth(8, 1);
    this.eq = new Biquad();
    this.filt = new Biquad();
    this.lastLow = this.lastFilt = 99;
    this.delayLen = SR * 2;
    this.delayTime = Math.round(SR * 0.375);
    this.delayL = new Float32Array(this.delayLen);
    this.delayR = new Float32Array(this.delayLen);
    this.delayIdx = 0;
    this.lastTarget = 0; this.still = 0;
    this.seekTarget = null; this.seekPos = 0; this.seekLeft = 0;
    this.gate = 0;
    this.tailAudio = null; this.tailPos = 0; this.tailStep = 0;
    this.l = this.r = 0;
  }

  resetTone() {
    this.volume = 0.9; this.low = 0; this.filter = 0; this.echo = 0; this.tempo = 1;
  }

  updateTone() {
    const low = this.lowS.value, f = this.filtS.value;
    if (Math.abs(low - this.lastLow) > 0.02) { this.eq.lowShelf(200, low); this.lastLow = low; }
    if (Math.abs(f - this.lastFilt) > 0.005) {
      if (f > 0.04) this.filt.pass(18000 - f * 16000, 0.8, false);
      else if (f < -0.04) this.filt.pass(40 - f * 4000, 0.8, true);
      else this.filt.set(1, 0, 0, 1, 0, 0);
      this.lastFilt = f;
    }
  }

  render() {
    this.l = this.r = 0;
    const audio = this.audio;
    if (!audio) return;
    const rate = this.rateS.next(this.tempo);
    let pos = this.pos;
    const { scratching, playing } = this;

    if (this.seekTarget !== null) {
      if (playing || scratching) { this.seekPos = this.seekTarget; this.seekLeft = SEEK_LEN; }
      else pos = this.seekTarget;
      this.seekTarget = null;
    }
    const seekHalf = SEEK_LEN / 2;
    if (this.seekLeft === seekHalf) pos = this.seekPos;

    let held = false;
    if (scratching) {
      const target = this.scratchPos;
      if (Math.abs(target - this.lastTarget) < 1.5) this.still++;
      else { this.still = 0; this.lastTarget = target; }
      pos += clamp((target - pos) * 0.18, -12, 12);
      if (Math.abs(target - pos) < 0.8) pos = target;
      held = this.still > 480 && Math.abs(target - pos) < 1.5;
    } else if (playing) pos += rate;

    if (this.loopOn && this.loopEnd > this.loopStart + 8) {
      const len = this.loopEnd - this.loopStart;
      while (pos >= this.loopEnd) pos -= len;
      while (scratching && pos < this.loopStart) pos += len;
    }
    const last = audio.l.length - 1;
    if (pos >= last) { pos = last; if (!scratching) this.playing = false; }
    if (pos < 0) pos = 0;
    this.pos = pos;

    const vol = this.volS.next(this.volume);
    this.lowS.next(this.low);
    this.filtS.next(this.filter);
    const echo = this.echoS.next(this.echo);
    this.updateTone();

    const sounding = !held && (playing || scratching);
    if (!sounding && this.gate <= 0) return;
    if (sounding) {
      this.gate = Math.min(1, this.gate + GATE_STEP);
      this.tailStep = playing && !scratching ? rate : 0;
      this.tailAudio = audio;
      this.tailPos = pos;
    } else {
      // Let the last sound run on under the fade. The song position stays where it stopped.
      this.gate = Math.max(0, this.gate - GATE_STEP);
      this.tailPos = Math.min(this.tailPos + this.tailStep, this.tailAudio.l.length - 1);
    }

    const { l: srcL, r: srcR } = this.tailAudio;
    const i = Math.floor(this.tailPos), frac = this.tailPos - i;
    const j = Math.min(i + 1, srcL.length - 1);
    this.eq.process(srcL[i] + (srcL[j] - srcL[i]) * frac, srcR[i] + (srcR[j] - srcR[i]) * frac);
    this.filt.process(this.eq.l, this.eq.r);
    let l = this.filt.l, r = this.filt.r;

    const w = this.delayIdx;
    if (echo > 0.001) {
      const d = (w - this.delayTime + this.delayLen) % this.delayLen;
      const dl = this.delayL[d], dr = this.delayR[d];
      this.delayL[w] = l + dl * 0.45 * echo;
      this.delayR[w] = r + dr * 0.45 * echo;
      l += dl * echo * 0.7;
      r += dr * echo * 0.7;
    } else { this.delayL[w] = l; this.delayR[w] = r; }
    this.delayIdx = (w + 1) % this.delayLen;

    let g = vol * this.gate;
    if (this.seekLeft > 0) {
      g *= clamp(this.seekLeft > seekHalf
        ? (this.seekLeft - seekHalf) / seekHalf
        : (seekHalf - this.seekLeft + 1) / seekHalf, 0, 1);
      this.seekLeft--;
    }
    this.l = l * g;
    this.r = r * g;
  }
}

class AirDJ extends AudioWorkletProcessor {
  constructor() {
    super();
    this.decks = [new Deck(), new Deck()];
    this.crossfader = 0.5;
    this.xfS = new Smooth(12, 0.5);
    this.xfAt = -1; this.gA = this.gB = 0;
    this.limL = new Limiter(); this.limR = new Limiter();
    this.pending = null;
    this.sinceState = 0;
    this.port.onmessage = (ev) => { this.command(ev.data); this.postState(); };
  }

  // Play and Loop wait for the next beat. A paused song starts right away.
  arm(kind, deck) {
    const d = this.decks[deck], spb = beatFrames(d.bpm);
    const n = Math.max(0, Math.ceil((d.pos - d.beat0 + 1) / spb));
    this.pending = { kind, deck, when: d.beat0 + n * spb };
  }
  firePending() {
    const p = this.pending;
    if (!p) return;
    const d = this.decks[p.deck];
    if (d.playing && d.pos + 0.5 < p.when) return;
    this.pending = null;
    if (p.kind === "play") { d.playing = true; this.sync(p.deck); } else this.startLoop(d);
  }

  pause(deck) {
    if (this.pending && this.pending.kind === "play" && this.pending.deck === deck) this.pending = null;
    this.decks[deck].playing = false;
  }

  startLoop(d) {
    const spb = beatFrames(d.bpm);
    d.loopStart = Math.max(0, d.beat0 + Math.floor((d.pos - d.beat0) / spb + 0.0001) * spb);
    d.loopEnd = d.loopStart + beatFrames(d.bpm * d.tempo) * d.loopBeats;
    d.loopOn = true;
  }

  sync(deck) {
    const d = this.decks[deck], o = this.decks[1 - deck];
    d.tempo = 1;
    d.note = "";
    if (!o.playing) d.note = "Speed left at the original because the other song is not playing.";
    else if (d.uncertain || o.uncertain) d.note = "Speed left at the original because a BPM is uncertain.";
    else {
      const ratio = (o.bpm * o.tempo) / d.bpm;
      if (Math.abs(ratio - 1) > 0.08) d.note = "Speed left at the original because the songs are more than 8% apart.";
      else d.tempo = ratio;
    }
  }

  setParam(d, name, v) {
    if (!Number.isFinite(v)) return;
    if (name === "volume") d.volume = clamp(v, 0, 1);
    else if (name === "low" || name === "bass") d.low = clamp(v, -24, 12);
    else if (name === "filter") d.filter = clamp(v, -1, 1);
  }

  command(m) {
    if (m.action === "panic") {
      for (const d of this.decks) {
        d.playing = d.scratching = d.loopOn = false;
        d.resetTone();
        d.pos = 0;
      }
      this.crossfader = 0.5;
      this.pending = null;
      return;
    }
    if (m.action === "param" && m.name === "crossfader") { this.crossfader = clamp(m.value, 0, 1); return; }
    const d = this.decks[m.deck];
    if (!d) return;
    const at = (sec) => clamp(sec * SR, 0, d.audio ? d.audio.l.length - 1 : 0);
    switch (m.action) {
      case "load":
        if (this.pending && this.pending.deck === m.deck) this.pending = null;
        d.audio = { l: m.l, r: m.r };
        d.pos = 0; d.seekTarget = null; d.seekLeft = 0;
        d.bpm = m.bpm; d.beat0 = m.beat0; d.uncertain = m.uncertain;
        d.playing = d.loopOn = d.scratching = false;
        this.sync(m.deck);
        break;
      case "playpause": if (d.playing) this.pause(m.deck); else this.arm("play", m.deck); break;
      case "play": this.arm("play", m.deck); break;
      case "pause": this.pause(m.deck); break;
      case "restart": case "seek": {
        const pos = m.action === "seek" ? at(m.pos) : 0;
        d.scratchPos = pos;
        if (d.playing || d.scratching) d.seekTarget = pos;
        else { d.pos = pos; d.seekTarget = null; }
        break;
      }
      case "scratchstart":
        if (!d.scratching) d.wasOn = d.playing;
        d.scratchPos = at(m.pos);
        d.scratching = true; d.playing = false;
        break;
      case "scratchmove": if (d.scratching) d.scratchPos = at(m.pos); break;
      case "scratchend": if (d.scratching) { d.scratching = false; d.playing = d.wasOn; } break;
      case "loopbeats": d.loopBeats = Math.max(1, m.beats | 0); if (d.loopOn) this.startLoop(d); break;
      case "loop": if (d.loopOn) d.loopOn = false; else this.arm("loop", m.deck); break;
      case "param": this.setParam(d, m.name, m.value); break;
      case "adjust": this.setParam(d, m.name, (m.name === "bass" ? d.low : d[m.name]) + m.value); break;
      case "echo": d.echo = m.on ? 0.72 : 0; break;
      case "tap": if (m.bpm >= 40 && m.bpm <= 240) { d.bpm = m.bpm; d.uncertain = false; } break;
    }
  }

  postState() {
    this.sinceState = 0;
    this.port.postMessage({
      crossfader: this.crossfader,
      decks: this.decks.map((d) => ({
        playing: d.playing, position: d.pos / SR, bpm: d.bpm, tempo: d.tempo, volume: d.volume, low: d.low,
        filter: d.filter, echo: d.echo, loopOn: d.loopOn, scratching: d.scratching,
        bpmUncertain: d.uncertain, speedNote: d.note,
      })),
    });
  }

  process(inputs, outputs) {
    const [outL, outR = outL] = outputs[0];
    const [a, b] = this.decks;
    this.firePending();
    for (let f = 0; f < outL.length; f++) {
      const xf = this.xfS.next(this.crossfader);
      if (Math.abs(xf - this.xfAt) > 1e-6) {
        this.xfAt = xf;
        this.gA = Math.cos((xf * Math.PI) / 2) * 0.85;
        this.gB = Math.sin((xf * Math.PI) / 2) * 0.85;
      }
      a.render();
      b.render();
      outL[f] = this.limL.process(a.l * this.gA + b.l * this.gB);
      outR[f] = this.limR.process(a.r * this.gA + b.r * this.gB);
    }
    this.sinceState += outL.length;
    if (this.sinceState >= SR / 30) this.postState();
    return true;
  }
}
registerProcessor("air-dj", AirDJ);
