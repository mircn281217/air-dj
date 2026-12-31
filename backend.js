// Stands in for the Mac server: runs the sound engine, searches songs and loads them, all in this browser.
import { wavePeaks, detectBeat, demoLoop } from "./analysis.js";

const RATE = 48000;
const MAX_BYTES = 80 * 1024 * 1024;
const song = [0, 1].map(() => ({ title: "", artist: "", cover: "", link: "", duration: 0, peaks: null }));
const loadPct = [0, 0], loadMsg = ["", ""], loadTurn = [0, 0];
let ctx, node, engine = null, listener = () => {};

export const ready = start();

async function start() {
  ctx = new AudioContext({ sampleRate: RATE, latencyHint: 0.03 });
  await ctx.audioWorklet.addModule("./engine-worklet.js");
  node = new AudioWorkletNode(ctx, "air-dj", { numberOfInputs: 0, outputChannelCount: [2] });
  node.port.onmessage = (ev) => { engine = ev.data; emit(); };
  node.connect(ctx.destination);
  for (const deck of [0, 1]) {
    const demo = demoLoop(deck, RATE);
    put(deck, demo.l, demo.r, { title: deck ? "Demo Loop B" : "Demo Loop A", artist: "Air DJ" }, demo.bpm);
  }
}

// Browsers keep sound off until the visitor clicks, taps or presses a key.
for (const type of ["pointerdown", "pointerup", "keydown"]) {
  window.addEventListener(type, () => { if (ctx && ctx.state !== "running") ctx.resume().catch(() => {}); }, true);
}

export function onMessage(fn) { listener = fn; emit(); }

function emit() {
  if (!engine) return;
  listener({
    type: "state",
    engine: { crossfader: engine.crossfader, decks: engine.decks.map((d, i) => ({ ...d, ...song[i] })) },
    loadPct, loadMsg,
    periodMs: ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000,
    bluetooth: false,
  });
}
const fail = (message) => listener({ type: "error", message });

export function send(msg) {
  if (msg.type === "cmd" && node) node.port.postMessage(msg);
}

function put(deck, l, r, info, knownBPM) {
  const grid = detectBeat(l, r, RATE);
  let bpm = grid.bpm;
  if (knownBPM) {
    const near = [knownBPM, knownBPM * 2, knownBPM / 2].sort((a, b) => Math.abs(a - bpm) - Math.abs(b - bpm))[0];
    if (Math.abs(near - bpm) <= 8) bpm = near;
    else knownBPM = 0;
  }
  song[deck] = {
    title: info.title || "Untitled", artist: info.artist || "", cover: info.cover || "", link: info.link || "",
    duration: l.length / RATE, peaks: wavePeaks(l, r),
  };
  node.port.postMessage(
    { action: "load", deck, l, r, bpm, beat0: grid.beat0, uncertain: !knownBPM }, [l.buffer, r.buffer]);
}

function progress(deck, pct, text = "") {
  loadPct[deck] = pct;
  loadMsg[deck] = text;
  emit();
}

async function loadInto(deck, info, getBytes) {
  const turn = ++loadTurn[deck];
  const current = () => turn === loadTurn[deck];
  const text = "Loading " + info.title;
  progress(deck, 1, text);
  try {
    await ready;
    const bytes = await getBytes((pct) => { if (current()) progress(deck, pct, text); });
    if (!current()) return;
    progress(deck, 85, text);
    let audio;
    try { audio = await ctx.decodeAudioData(bytes); }
    catch { throw new Error("That file could not be read as music."); }
    if (!current()) return;
    const l = audio.getChannelData(0).slice();
    const r = audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0).slice();
    put(deck, l, r, info);
  } catch (err) {
    if (current()) fail((err.message || "That song could not be loaded.") + " The other song keeps playing.");
  } finally {
    if (current()) progress(deck, 0);
  }
}

export function loadFile(file, deck) {
  const title = file.name.replace(/\.[^.]+$/, "");
  return loadInto(deck, { title, artist: "Your file" }, () => {
    if (file.size > MAX_BYTES) throw new Error("That file is too large to load.");
    return file.arrayBuffer();
  });
}

export function loadTrack(track, deck) {
  return loadInto(deck, track, async (onPct) => {
    const cut = track.id.indexOf("|");
    const path = track.id.slice(cut + 1).split("/").map(encodeURIComponent).join("/");
    let res;
    try { res = await fetch(`https://archive.org/download/${encodeURIComponent(track.id.slice(0, cut))}/${path}`); }
    catch { throw new Error("That song could not be downloaded."); }
    if (res.status === 401 || res.status === 403) throw new Error("That song is locked, so Air DJ will not load it.");
    if (!res.ok) throw new Error("That song could not be downloaded.");
    const total = Number(res.headers.get("content-length")) || 0;
    const reader = res.body.getReader(), parts = [];
    let done = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parts.push(chunk.value);
      done += chunk.value.length;
      if (done > MAX_BYTES) { reader.cancel(); throw new Error("That song is too large to load."); }
      onPct(total ? Math.min(80, Math.max(1, Math.floor((done * 80) / total))) : 40);
    }
    return new Blob(parts).arrayBuffer();
  });
}

const first = (v) => (Array.isArray(v) ? first(v[0]) : v == null ? "" : String(v).trim());

function seconds(text) {
  const total = String(text || "").split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return Number.isFinite(total) ? total : 0;
}

function pickMP3s(files) {
  return (files || []).filter((f) => {
    const name = String(f.name || "").toLowerCase(), size = Number(f.size) || 0;
    return name.endsWith(".mp3") && !name.includes("_sample") && !name.includes("sample.") &&
      !(size > 0 && size < 80 * 1024) && size <= MAX_BYTES && seconds(f.length) <= 20 * 60;
  }).slice(0, 3);
}

async function getJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error("Internet Archive search failed (" + res.status + ").");
  return res.json();
}

export async function search(query) {
  const safe = query.replace(/["():[\]{}^~\\]/g, " ").split(/\s+/).filter(Boolean).join(" ");
  if (!safe) return [];
  const q = `(title:(${safe}) OR creator:(${safe})) AND mediatype:audio AND -access-restricted-item:true`;
  const found = await getJSON("https://archive.org/advancedsearch.php?q=" + encodeURIComponent(q) +
    "&fl[]=identifier&fl[]=title&fl[]=creator&rows=12&page=1&output=json");
  const items = (await Promise.all((found.response?.docs || []).map(async (doc) => {
    try { return { doc, meta: await getJSON("https://archive.org/metadata/" + encodeURIComponent(doc.identifier)) }; }
    catch { return null; }
  }))).filter((it) => it && !/^(true|1)$/i.test(first(it.meta.metadata?.["access-restricted-item"])));

  const want = query.trim().toLowerCase();
  const matches = ({ doc, meta }) => [doc.title, meta.metadata?.title, doc.creator, meta.metadata?.creator]
    .some((v) => first(v).toLowerCase().includes(want));
  const ordered = [...items.filter(matches), ...items.filter((it) => !matches(it))];

  const out = [];
  for (const { doc, meta } of ordered) {
    const id = encodeURIComponent(doc.identifier);
    const itemTitle = first(meta.metadata?.title) || first(doc.title);
    const artist = first(meta.metadata?.creator) || first(doc.creator) || "Unknown artist";
    const files = pickMP3s(meta.files);
    for (const f of files) {
      out.push({
        id: doc.identifier + "|" + f.name,
        title: (files.length === 1 && itemTitle) || first(f.title) || f.name.replace(/\.mp3$/i, ""),
        artist: first(f.artist) || first(f.creator) || artist,
        duration: seconds(f.length),
        cover: "https://archive.org/services/img/" + id,
        link: "https://archive.org/details/" + id,
      });
    }
  }
  return out.slice(0, 20);
}
