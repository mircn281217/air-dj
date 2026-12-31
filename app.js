import { startTracking } from "./tracking.js";
import { classify, label, realHand, isPinching } from "./gestures.js";
import * as backend from "./backend.js";

const state = {
  engine: null,
  hands: { left: null, right: null },
  hold: { left: { shape: "", since: 0 }, right: { shape: "", since: 0 } },
  fired: { left: "", right: "" },
  scratch: { left: false, right: false },
  echo: { left: false, right: false },
  pinchX: { left: null, right: null },
  pinchPos: { left: null, right: null },
  pinchReady: { left: false, right: false },
  lastScratchPos: { left: null, right: null },
  fade: null,
  lastT: performance.now(),
  tap: { 0: [], 1: [] },
  handsOn: false,
  trackingStarted: false,
  testMode: false,
  lastCmd: "none",
  lastHands: [],
  drag: null,
  toneHold: { left: { shape: "", until: 0 }, right: { shape: "", until: 0 } },
  peaks: { 0: null, 1: null },
  scrub: { left: null, right: null },
  mouseScrub: null,
  pendingSeek: { 0: null, 1: null },
};

function cmd(action, extra = {}) {
  state.lastCmd = action + (extra.deck != null ? " song " + (extra.deck + 1) : "") +
    (extra.pos != null ? " @ " + Number(extra.pos).toFixed(2) + "s" : "");
  const el = document.getElementById("testCmd");
  if (el) el.textContent = state.lastCmd;
  backend.send({ type: "cmd", action, ...extra });
}

backend.onMessage((msg) => {
  if (msg.type === "error") setStatus(msg.message);
  else applyState(msg);
});
backend.ready.catch(() => setStatus("Sound could not start in this browser. Try the latest Chrome, Edge or Safari."));

function applyState(msg) {
  state.engine = msg.engine;
  for (let d = 0; d < 2; d++) {
    const deck = msg.engine.decks[d];
    document.getElementById("title" + d).textContent = deck.title || "Empty";
    document.getElementById("artist" + d).textContent = deck.artist || "";
    const link = document.getElementById("link" + d);
    if (deck.link) {
      link.href = deck.link;
      link.classList.remove("hidden");
    } else link.classList.add("hidden");
    const cover = document.getElementById("cover" + d);
    if (deck.cover) cover.src = deck.cover;
    else cover.removeAttribute("src");
    const left = Math.max(0, (deck.duration || 0) - (deck.position || 0));
    document.getElementById("time" + d).textContent = formatTime(left) + " left" + (deck.playing ? " · playing" : " · paused");
    if (deck.peaks && deck.peaks.length) state.peaks[d] = deck.peaks;
    if (!isScrubbing(d)) {
      const pending = state.pendingSeek[d];
      if (pending != null && Math.abs((deck.position || 0) - pending) > 0.2) {
        drawPlayBar(d, pending, deck.duration || 0);
      } else {
        state.pendingSeek[d] = null;
        drawPlayBar(d, deck.position || 0, deck.duration || 0);
      }
    }
    document.getElementById("play" + d).textContent = deck.playing ? "Pause" : "Play";
    const bpm = document.getElementById("bpm" + d);
    const tap = document.getElementById("tap" + d);
    if (deck.bpmUncertain) {
      bpm.textContent = "BPM is uncertain";
      tap.classList.remove("hidden");
    } else {
      const speed = deck.tempo && Math.abs(deck.tempo - 1) > 0.001 ? " · " + deck.tempo.toFixed(2) + "x" : " · 1.00x";
      bpm.textContent = (deck.bpm || 0).toFixed(1) + " BPM" + speed + (deck.loopOn ? " · loop on" : "");
      tap.classList.add("hidden");
    }
    document.getElementById("speed" + d).textContent = deck.speedNote || "";
    if (!state.drag || state.drag.deck !== d || state.drag.param !== "volume") {
      document.getElementById("vol" + d).style.width = Math.round((deck.volume || 0) * 100) + "%";
    }
    if (!state.drag || state.drag.deck !== d || state.drag.param !== "low") {
      document.getElementById("bass" + d).style.width = Math.round((((deck.low || 0) + 24) / 36) * 100) + "%";
    }
    if (!state.drag || state.drag.deck !== d || state.drag.param !== "filter") {
      document.getElementById("bright" + d).style.width = Math.round(((1 - (deck.filter || 0)) / 2) * 100) + "%";
    }
    const load = document.getElementById("load" + d);
    const pct = (msg.loadPct && msg.loadPct[d]) || 0;
    const text = (msg.loadMsg && msg.loadMsg[d]) || "";
    if (pct > 0 && pct < 100) {
      load.classList.remove("hidden");
      load.querySelector("span").style.width = pct + "%";
      load.querySelector("em").textContent = text || ("Loading " + pct + "%");
    } else load.classList.add("hidden");
  }
  document.getElementById("dAud").textContent = (msg.periodMs || 0).toFixed(0) + " ms";
  document.getElementById("btWarn").classList.toggle("hidden", !msg.bluetooth);
}

function formatTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}
function setStatus(text) {
  const el = document.getElementById("status");
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
}

document.getElementById("searchForm").onsubmit = async (ev) => {
  ev.preventDefault();
  const q = document.getElementById("search").value.trim();
  if (!q) return;
  setStatus("Searching Internet Archive…");
  try {
    const tracks = await backend.search(q);
    setStatus(tracks.length ? "" : "No free songs matched that search.");
    showResults(tracks);
  } catch (err) {
    setStatus("Internet Archive is not reachable right now. The songs already loaded keep playing.");
  }
};

function showResults(tracks) {
  const box = document.getElementById("results");
  box.innerHTML = "";
  if (!tracks.length) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  tracks.forEach((t) => {
    const row = document.createElement("div");
    row.className = "result";
    const img = document.createElement("img");
    if (t.cover) img.src = t.cover;
    const meta = document.createElement("div");
    const bpm = t.bpmKnown ? ` · ${Number(t.bpm).toFixed(0)} BPM` : "";
    meta.innerHTML = `<strong>${escapeHtml(t.title)}</strong><br><small>${escapeHtml(t.artist)} · ${formatTime(t.duration || 0)}${bpm}</small><br>`;
    if (t.link) {
      const a = document.createElement("a");
      a.href = t.link; a.target = "_blank"; a.rel = "noopener";
      a.textContent = "Open on Internet Archive";
      meta.appendChild(a);
    }
    const buttons = document.createElement("div");
    [0, 1].forEach((deck) => {
      const b = document.createElement("button");
      b.textContent = deck === 0 ? "Song 1" : "Song 2";
      b.onclick = () => loadTrack(t, deck);
      buttons.appendChild(b);
    });
    row.append(img, meta, buttons);
    box.appendChild(row);
  });
}

async function loadTrack(t, deck) {
  document.getElementById("results").classList.add("hidden");
  setStatus("");
  await backend.loadTrack(t, deck);
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function openGuide() {
  document.getElementById("guide").classList.remove("hidden");
}
document.getElementById("helpBtn").onclick = openGuide;
document.getElementById("gestureBtn").onclick = openGuide;
document.getElementById("helpClose").onclick = () => document.getElementById("guide").classList.add("hidden");
document.getElementById("tap0").onclick = () => tapTempo(0);
document.getElementById("tap1").onclick = () => tapTempo(1);
document.getElementById("play0").onclick = () => cmd("playpause", { deck: 0 });
document.getElementById("play1").onclick = () => cmd("playpause", { deck: 1 });
document.getElementById("restart0").onclick = () => cmd("restart", { deck: 0 });
document.getElementById("restart1").onclick = () => cmd("restart", { deck: 1 });
const panicBtn = document.getElementById("panicBtn");
if (panicBtn) panicBtn.onclick = () => cmd("panic");
document.getElementById("testBtn").onclick = () => setTestMode(!state.testMode);
document.getElementById("handsToggle").onchange = (ev) => setHandsOn(ev.target.checked);
bindToneBars();
bindPlayBars();
window.addEventListener("resize", () => { drawPlayBar(0); drawPlayBar(1); });

function setTestMode(on) {
  state.testMode = on;
  document.getElementById("testPanel").classList.toggle("hidden", !on);
  document.getElementById("testBtn").textContent = on ? "Test mode on" : "Test mode";
  updateTestPanel();
}

async function setHandsOn(on) {
  state.handsOn = on;
  document.getElementById("handsToggle").checked = on;
  if (!on) {
    cancelScrub("left");
    cancelScrub("right");
    releaseHand("left");
    releaseHand("right");
    setStatus("Hands are off. Use the buttons or keys to play.");
    updateTestPanel();
    return;
  }
  setStatus("Hands are on. Allow the camera if asked.");
  if (!state.trackingStarted) {
    state.trackingStarted = true;
    try {
      await startTracking(document.getElementById("cam"), document.getElementById("hands"), onHands);
    } catch (err) {
      state.trackingStarted = false;
      state.handsOn = false;
      document.getElementById("handsToggle").checked = false;
      setStatus("Camera or hand tracking could not start: " + err.message);
    }
  }
}

function tapTempo(deck) {
  const now = performance.now() / 1000;
  const arr = state.tap[deck];
  arr.push(now);
  while (arr.length > 6) arr.shift();
  if (arr.length < 2) return;
  let sum = 0, n = 0;
  for (let i = 1; i < arr.length; i++) {
    const d = arr[i] - arr[i - 1];
    if (d > 0.2 && d < 2) { sum += d; n++; }
  }
  if (n) cmd("tap", { deck, bpm: 60 / (sum / n) });
}

["card0", "card1"].forEach((id, deck) => {
  const el = document.getElementById(id);
  el.addEventListener("dragover", (e) => e.preventDefault());
  el.addEventListener("drop", async (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) await backend.loadFile(file, deck);
  });
});

window.addEventListener("keydown", (ev) => {
  if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA")) return;
  const key = ev.key.toLowerCase();
  if (key === "1") cmd("playpause", { deck: 0 });
  else if (key === "2") cmd("playpause", { deck: 1 });
  else if (key === "q") cmd("restart", { deck: 0 });
  else if (key === "w") cmd("restart", { deck: 1 });
  else if (key === "p") cmd("panic");
  else if (key === "h") setHandsOn(!state.handsOn);
  else if (key === "t") setTestMode(!state.testMode);
});

function deckOf(hand) { return hand === "left" ? 0 : 1; }

function pinchPoint(lm) {
  return { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
}

function releaseHand(hand) {
  if (state.scrub[hand]) cancelScrub(hand);
  const deck = deckOf(hand);
  if (state.scratch[hand]) {
    cmd("scratchend", { deck });
    state.scratch[hand] = false;
  }
  if (state.echo[hand]) {
    cmd("echo", { deck, on: false });
    state.echo[hand] = false;
  }
  state.hold[hand] = { shape: "", since: 0 };
  state.fired[hand] = "";
  state.pinchX[hand] = null;
  state.pinchPos[hand] = null;
  state.pinchReady[hand] = false;
  state.lastScratchPos[hand] = null;
  state.hands[hand] = null;
  document.getElementById(hand === "left" ? "labelL" : "labelR").style.display = "none";
}

function onHands({ hands, cameraMs, trackingMs }) {
  document.getElementById("dCam").textContent = cameraMs.toFixed(0) + " ms";
  document.getElementById("dTrk").textContent = trackingMs.toFixed(0) + " ms";
  state.lastHands = hands || [];
  updateTestPanel();
  if (!state.handsOn) {
    if (state.scratch.left || state.scratch.right || state.echo.left || state.echo.right) {
      releaseHand("left");
      releaseHand("right");
    }
    return;
  }

  const now = performance.now();
  const dt = Math.min(0.05, (now - state.lastT) / 1000);
  state.lastT = now;

  const seen = { left: null, right: null };
  for (const hand of hands) {
    const real = realHand(hand.label, false);
    if (real !== "left" && real !== "right") continue;
    // If two detections claim the same hand, keep the first and ignore the rest.
    if (!seen[real]) seen[real] = hand;
  }

  const leftPinch = seen.left && isPinching(seen.left.lm, state.scratch.left || state.pinchReady.left);
  const rightPinch = seen.right && isPinching(seen.right.lm, state.scratch.right || state.pinchReady.right);
  if (leftPinch && rightPinch) {
    const lx = (seen.left.lm[4].x + seen.left.lm[8].x) / 2;
    const rx = (seen.right.lm[4].x + seen.right.lm[8].x) / 2;
    if (!state.fade) state.fade = { lx, rx, xf: state.engine ? state.engine.crossfader : 0.5 };
    const dl = lx - state.fade.lx;
    const dr = rx - state.fade.rx;
    if (Math.sign(dl) === Math.sign(dr) || Math.abs(dl) < 0.004 || Math.abs(dr) < 0.004) {
      const move = (dl + dr) / 2;
      const xf = Math.max(0, Math.min(1, state.fade.xf + move * 1.4));
      cmd("param", { name: "crossfader", value: xf, deck: -1 });
      state.fade.xf = xf;
    }
    state.fade.lx = lx;
    state.fade.rx = rx;
    showLabel("left", seen.left.lm, "Fade");
    showLabel("right", seen.right.lm, "Fade");
    if (state.scratch.left) { cmd("scratchend", { deck: 0 }); state.scratch.left = false; }
    if (state.scratch.right) { cmd("scratchend", { deck: 1 }); state.scratch.right = false; }
    cancelScrub("left");
    cancelScrub("right");
  } else {
    state.fade = null;
  }

  for (const hand of ["left", "right"]) {
    if (!seen[hand]) {
      if (state.scrub[deckOf(hand)]) cancelScrub(hand);
      if (state.hands[hand]) releaseHand(hand);
      document.getElementById("playbar" + deckOf(hand)).classList.remove("near");
      continue;
    }
    state.hands[hand] = seen[hand];
    if (leftPinch && rightPinch) continue;
    act(hand, seen[hand].lm, now, dt);
  }
}

function showLabel(hand, lm, text) {
  const el = document.getElementById(hand === "left" ? "labelL" : "labelR");
  if (!text) { el.style.display = "none"; return; }
  el.style.display = "block";
  el.style.left = (lm[0].x * innerWidth + 18) + "px";
  el.style.top = (lm[0].y * innerHeight - 10) + "px";
  el.textContent = text;
}

function updateTestPanel() {
  if (!state.testMode) return;
  const describe = (handName) => {
    const found = (state.lastHands || []).find((h) => realHand(h.label, false) === handName);
    if (!found) return "none";
    return classify(found.lm) || "unclear";
  };
  document.getElementById("testLeft").textContent = state.handsOn ? describe("left") : "hands off";
  document.getElementById("testRight").textContent = state.handsOn ? describe("right") : "hands off";
  document.getElementById("testCmd").textContent = state.lastCmd;
  const lines = [];
  for (const hand of state.lastHands || []) {
    const real = realHand(hand.label, false);
    const pts = (hand.lm || []).map((p, i) => i + ":" + p.x.toFixed(2) + "," + p.y.toFixed(2)).join(" ");
    lines.push(real + " · " + (classify(hand.lm) || "unclear") + "\n" + pts);
  }
  document.getElementById("testPoints").textContent = lines.length ? lines.join("\n\n") : (state.handsOn ? "No hand points yet." : "Hands are off.");
}

function bindToneBars() {
  document.querySelectorAll(".bars label").forEach((label) => {
    const deck = Number(label.dataset.deck);
    const param = label.dataset.param;
    const apply = (ev) => {
      const bar = label.querySelector("i");
      const rect = bar.getBoundingClientRect();
      const ratio = rect.width ? (ev.clientX - rect.left) / rect.width : 0;
      const value = toneFromRatio(param, ratio);
      setBarWidth(deck, param, ratio);
      cmd("param", { deck, name: param, value });
    };
    label.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      label.setPointerCapture(ev.pointerId);
      state.drag = { deck, param };
      apply(ev);
    });
    label.addEventListener("pointermove", (ev) => {
      if (!state.drag || state.drag.deck !== deck || state.drag.param !== param) return;
      apply(ev);
    });
    const end = () => { if (state.drag && state.drag.deck === deck && state.drag.param === param) state.drag = null; };
    label.addEventListener("pointerup", end);
    label.addEventListener("pointercancel", end);
  });
}

function toneFromRatio(param, ratio) {
  const x = Math.max(0, Math.min(1, ratio));
  if (param === "volume") return x;
  if (param === "low") return -24 + x * 36;
  return 1 - x * 2;
}

function setBarWidth(deck, param, ratio) {
  const id = param === "volume" ? "vol" : param === "low" ? "bass" : "bright";
  document.getElementById(id + deck).style.width = Math.round(Math.max(0, Math.min(1, ratio)) * 100) + "%";
}

function isScrubbing(deck) {
  return !!(state.mouseScrub && state.mouseScrub.deck === deck) ||
    !!(state.scrub.left && state.scrub.left.deck === deck) ||
    !!(state.scrub.right && state.scrub.right.deck === deck);
}

function barPoint(deck) {
  const bar = document.getElementById("playbar" + deck);
  const canvas = document.getElementById("wave" + deck);
  return { bar, canvas, rect: canvas.getBoundingClientRect() };
}

function nearPlayBar(deck, x, y) {
  const { rect } = barPoint(deck);
  const px = x * innerWidth;
  const py = y * innerHeight;
  const mid = rect.top + rect.height / 2;
  return px >= rect.left - 16 && px <= rect.right + 16 && py >= mid - 40 && py <= mid + 40;
}

function handNearPlayBar(deck, lm) {
  for (let i = 0; i < lm.length; i++) {
    if (nearPlayBar(deck, lm[i].x, lm[i].y)) return true;
  }
  return false;
}

function secondsAt(deck, xNorm) {
  const { rect } = barPoint(deck);
  const dur = state.engine?.decks[deck]?.duration || 0;
  const ratio = rect.width ? (xNorm * innerWidth - rect.left) / rect.width : 0;
  return Math.max(0, Math.min(dur, ratio * dur));
}

function drawPlayBar(deck, position, duration) {
  const deckState = state.engine?.decks[deck];
  if (position == null) position = deckState?.position || 0;
  if (duration == null) duration = deckState?.duration || 0;
  const canvas = document.getElementById("wave" + deck);
  const handle = document.getElementById("handle" + deck);
  const tip = document.getElementById("tip" + deck);
  if (!canvas || !handle) return;
  const width = canvas.clientWidth || 1;
  const height = canvas.clientHeight || 56;
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const peaks = state.peaks[deck] || [];
  const mid = height / 2;
  ctx.fillStyle = deck === 0 ? "#4cc3ff" : "#ffb14a";
  if (peaks.length) {
    const step = width / peaks.length;
    for (let i = 0; i < peaks.length; i++) {
      const h = Math.max(2, peaks[i] * (height - 8));
      ctx.fillRect(i * step, mid - h / 2, Math.max(1, step - 0.5), h);
    }
  }
  const ratio = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  handle.style.left = (ratio * width) + "px";
  document.getElementById("now" + deck).textContent = formatTime(position);
  document.getElementById("dur" + deck).textContent = formatTime(duration);
  if (tip) tip.textContent = formatTime(position);
}

function previewScrub(deck, seconds) {
  const dur = state.engine?.decks[deck]?.duration || 0;
  const bar = document.getElementById("playbar" + deck);
  bar.classList.add("grabbed");
  drawPlayBar(deck, seconds, dur);
}

function finishScrub(deck, seconds) {
  document.getElementById("playbar" + deck).classList.remove("grabbed");
  state.pendingSeek[deck] = seconds;
  cmd("seek", { deck, pos: seconds });
  drawPlayBar(deck, seconds, state.engine?.decks[deck]?.duration || 0);
}

function cancelScrub(hand) {
  const scrub = state.scrub[hand];
  if (!scrub) return;
  state.scrub[hand] = null;
  document.getElementById("playbar" + scrub.deck).classList.remove("grabbed");
  const deck = state.engine?.decks[scrub.deck];
  drawPlayBar(scrub.deck, deck?.position || 0, deck?.duration || 0);
}

function bindPlayBars() {
  document.querySelectorAll(".playbar").forEach((bar) => {
    const deck = Number(bar.dataset.deck);
    const posFromEvent = (ev) => {
      const { rect } = barPoint(deck);
      const dur = state.engine?.decks[deck]?.duration || 0;
      const ratio = rect.width ? (ev.clientX - rect.left) / rect.width : 0;
      return Math.max(0, Math.min(dur, ratio * dur));
    };
    bar.addEventListener("pointerdown", (ev) => {
      if (ev.target.closest(".bars")) return;
      ev.preventDefault();
      try { bar.setPointerCapture(ev.pointerId); } catch (err) {}
      const seconds = posFromEvent(ev);
      state.mouseScrub = { deck, seconds };
      previewScrub(deck, seconds);
    });
    bar.addEventListener("pointermove", (ev) => {
      if (!state.mouseScrub || state.mouseScrub.deck !== deck) return;
      state.mouseScrub.seconds = posFromEvent(ev);
      previewScrub(deck, state.mouseScrub.seconds);
    });
  });
  window.addEventListener("pointermove", (ev) => {
    if (!state.mouseScrub) return;
    const deck = state.mouseScrub.deck;
    const { rect } = barPoint(deck);
    const dur = state.engine?.decks[deck]?.duration || 0;
    const ratio = rect.width ? (ev.clientX - rect.left) / rect.width : 0;
    state.mouseScrub.seconds = Math.max(0, Math.min(dur, ratio * dur));
    previewScrub(deck, state.mouseScrub.seconds);
  });
  const endMouse = () => {
    if (!state.mouseScrub) return;
    const deck = state.mouseScrub.deck;
    const seconds = state.mouseScrub.seconds;
    state.mouseScrub = null;
    finishScrub(deck, seconds);
  };
  window.addEventListener("pointerup", endMouse);
  window.addEventListener("pointercancel", () => {
    if (!state.mouseScrub) return;
    const deck = state.mouseScrub.deck;
    state.mouseScrub = null;
    document.getElementById("playbar" + deck).classList.remove("grabbed");
    const d = state.engine?.decks[deck];
    drawPlayBar(deck, d?.position || 0, d?.duration || 0);
  });
}

function act(hand, lm, now, dt) {
  const deck = deckOf(hand);
  let shape = classify(lm);
  const pinch = pinchPoint(lm);
  document.getElementById("playbar" + deck).classList.toggle("near", handNearPlayBar(deck, lm));
  if (state.scrub[hand]) {
    if (shape === "pinch" || isPinching(lm, true)) {
      state.scrub[hand].seconds = secondsAt(deck, pinch.x);
      previewScrub(deck, state.scrub[hand].seconds);
      showLabel(hand, lm, "Play bar");
    } else {
      const seconds = state.scrub[hand].seconds;
      state.scrub[hand] = null;
      finishScrub(deck, seconds);
    }
    return;
  }
  if ((shape === "pinch" || isPinching(lm, false)) && nearPlayBar(deck, pinch.x, pinch.y) && !state.mouseScrub) {
    state.scrub[hand] = { deck, seconds: secondsAt(deck, pinch.x) };
    previewScrub(deck, state.scrub[hand].seconds);
    showLabel(hand, lm, "Play bar");
    return;
  }
  const tone = state.toneHold[hand];
  if (shape === "one-up" || shape === "one-down" || shape === "two-up" || shape === "two-down" || shape === "three-up" || shape === "three-down") {
    tone.shape = shape;
    tone.until = now + 120;
  } else if (!shape && tone.shape && now < tone.until) {
    shape = tone.shape;
  } else if (shape) {
    tone.shape = "";
    tone.until = 0;
  }
  const hold = state.hold[hand];
  if (shape !== hold.shape) {
    hold.shape = shape;
    hold.since = now;
    if (state.scratch[hand] && shape !== "pinch") {
      cmd("scratchend", { deck });
      state.scratch[hand] = false;
    }
    if (state.echo[hand] && shape !== "thumbs-up") {
      cmd("echo", { deck, on: false });
      state.echo[hand] = false;
    }
    if (!shape) state.fired[hand] = "";
    state.pinchReady[hand] = false;
    if (shape !== "pinch") {
      state.pinchX[hand] = null;
      state.pinchPos[hand] = null;
      state.lastScratchPos[hand] = null;
    }
  }

  const toneShape = shape === "one-up" || shape === "one-down" || shape === "two-up" || shape === "two-down" || shape === "three-up" || shape === "three-down";
  const wait = shape === "pinch" ? 120 : toneShape ? 80 : 150;
  const ready = shape && now - hold.since >= wait;
  showLabel(hand, lm, ready ? label(shape) : "");
  if (!ready) return;

  if (shape === "pinch") {
    const x = (lm[4].x + lm[8].x) / 2;
    const dur = state.engine?.decks[deck]?.duration || 1;
    if (!state.pinchReady[hand]) {
      state.pinchReady[hand] = true;
      state.pinchX[hand] = x;
      state.pinchPos[hand] = state.engine?.decks[deck]?.position || 0;
      return;
    }
    const startX = state.pinchX[hand];
    const startPos = state.pinchPos[hand] || 0;
    if (!state.scratch[hand]) {
      if (Math.abs(x - startX) < 0.018) return;
      cmd("scratchstart", { deck, pos: startPos });
      state.scratch[hand] = true;
      state.lastScratchPos[hand] = startPos;
    }
    const next = Math.max(0, Math.min(dur, startPos + (x - startX) * Math.max(4, dur * 0.35)));
    if (state.lastScratchPos[hand] == null || Math.abs(next - state.lastScratchPos[hand]) > 0.002) {
      cmd("scratchmove", { deck, pos: next });
      state.lastScratchPos[hand] = next;
    }
    return;
  }

  if (shape === "thumbs-up") {
    if (!state.echo[hand]) {
      cmd("echo", { deck, on: true });
      state.echo[hand] = true;
    }
    return;
  }

  if (shape === "palm" || shape === "fist" || shape === "rock") {
    if (state.fired[hand] === shape) return;
    state.fired[hand] = shape;
    if (shape === "palm") cmd("play", { deck });
    if (shape === "fist") cmd("pause", { deck });
    if (shape === "rock") {
      const looping = state.engine?.decks[deck]?.loopOn;
      if (!looping) cmd("loopbeats", { deck, beats: 4 });
      cmd("loop", { deck });
    }
    return;
  }

  const step = {
    "one-up": ["bass", 10 * dt],
    "one-down": ["bass", -10 * dt],
    "two-up": ["volume", 0.35 * dt],
    "two-down": ["volume", -0.35 * dt],
    "three-up": ["filter", -0.45 * dt],
    "three-down": ["filter", 0.45 * dt],
  }[shape];
  if (step) cmd("adjust", { deck, name: step[0], value: step[1] });
}

setHandsOn(false);
