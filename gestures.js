const WRIST = 0, THUMB_CMC = 1, THUMB_MCP = 2, THUMB_IP = 3, THUMB = 4;
const INDEX_MCP = 5, INDEX_PIP = 6, INDEX_DIP = 7, INDEX = 8;
const MIDDLE_MCP = 9, MIDDLE_PIP = 10, MIDDLE_DIP = 11, MIDDLE = 12;
const RING_MCP = 13, RING_PIP = 14, RING_DIP = 15, RING = 16;
const PINKY_MCP = 17, PINKY_PIP = 18, PINKY_DIP = 19, PINKY = 20;

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function handScale(lm) {
  return Math.max(0.02, dist(lm[WRIST], lm[MIDDLE_MCP]));
}

function angleAt(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const n1 = Math.hypot(v1x, v1y), n2 = Math.hypot(v2x, v2y);
  if (n1 < 1e-6 || n2 < 1e-6) return 0;
  let cos = (v1x * v2x + v1y * v2y) / (n1 * n2);
  cos = Math.max(-1, Math.min(1, cos));
  return Math.acos(cos);
}

function straight(lm, mcp, pip, dip, tip) {
  return angleAt(lm[mcp], lm[pip], lm[dip]) > 2.35 && angleAt(lm[pip], lm[dip], lm[tip]) > 2.15;
}
function curled(lm, mcp, pip, dip, tip) {
  return angleAt(lm[mcp], lm[pip], lm[dip]) < 1.85 || angleAt(lm[pip], lm[dip], lm[tip]) < 1.7;
}
function thumbStraight(lm) {
  return angleAt(lm[THUMB_MCP], lm[THUMB_IP], lm[THUMB]) > 2.2 &&
    angleAt(lm[THUMB_CMC], lm[THUMB_MCP], lm[THUMB_IP]) > 2.0;
}

export function pinchAmount(lm) {
  return dist(lm[THUMB], lm[INDEX]) / handScale(lm);
}
function otherFingersOpen(lm) {
  return straight(lm, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_DIP, MIDDLE) &&
    straight(lm, RING_MCP, RING_PIP, RING_DIP, RING) &&
    straight(lm, PINKY_MCP, PINKY_PIP, PINKY_DIP, PINKY);
}
export function isPinching(lm, was) {
  if (!otherFingersOpen(lm)) return false;
  const p = pinchAmount(lm);
  return was ? p < 0.55 : p < 0.38;
}

function pointDir(lm, tips, mcps) {
  let dy = 0;
  for (let i = 0; i < tips.length; i++) dy += lm[tips[i]].y - lm[mcps[i]].y;
  dy /= tips.length;
  if (dy < -0.035) return -1;
  if (dy > 0.035) return 1;
  return 0;
}

export function classify(lm) {
  if (!lm || lm.length < 21) return "";
  const index = straight(lm, INDEX_MCP, INDEX_PIP, INDEX_DIP, INDEX);
  const middle = straight(lm, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_DIP, MIDDLE);
  const ring = straight(lm, RING_MCP, RING_PIP, RING_DIP, RING);
  const pinky = straight(lm, PINKY_MCP, PINKY_PIP, PINKY_DIP, PINKY);
  const indexCurl = curled(lm, INDEX_MCP, INDEX_PIP, INDEX_DIP, INDEX);
  const middleCurl = curled(lm, MIDDLE_MCP, MIDDLE_PIP, MIDDLE_DIP, MIDDLE);
  const ringCurl = curled(lm, RING_MCP, RING_PIP, RING_DIP, RING);
  const pinkyCurl = curled(lm, PINKY_MCP, PINKY_PIP, PINKY_DIP, PINKY);

  if (indexCurl && middleCurl && ringCurl && pinkyCurl && !thumbStraight(lm)) return "fist";
  if (isPinching(lm, false)) return "pinch";
  if (index && pinky && middleCurl && ringCurl) return "rock";
  if (thumbStraight(lm) && lm[THUMB].y < lm[THUMB_MCP].y - 0.02 && indexCurl && middleCurl && ringCurl && pinkyCurl) return "thumbs-up";
  if (index && middle && ring && pinky) return "palm";

  if (index && !middle && !ring && !pinky && middleCurl && ringCurl && pinkyCurl) {
    const d = pointDir(lm, [INDEX], [INDEX_MCP]);
    if (d < 0) return "one-up";
    if (d > 0) return "one-down";
  }
  if (index && middle && !ring && !pinky && ringCurl && pinkyCurl) {
    const d = pointDir(lm, [INDEX, MIDDLE], [INDEX_MCP, MIDDLE_MCP]);
    if (d < 0) return "two-up";
    if (d > 0) return "two-down";
  }
  if (index && middle && ring && !pinky && pinkyCurl) {
    const d = pointDir(lm, [INDEX, MIDDLE, RING], [INDEX_MCP, MIDDLE_MCP, RING_MCP]);
    if (d < 0) return "three-up";
    if (d > 0) return "three-down";
  }
  return "";
}

export function label(shape) {
  return {
    palm: "Play",
    fist: "Pause",
    "one-up": "Bass up",
    "one-down": "Bass down",
    "two-up": "Volume up",
    "two-down": "Volume down",
    "three-up": "Brighter",
    "three-down": "More muffled",
    pinch: "Scratch",
    rock: "Loop",
    "thumbs-up": "Echo",
  }[shape] || "";
}

export function realHand(label, imageMirrored) {
  let left = label === "Left";
  if (!imageMirrored) left = !left;
  return left ? "left" : "right";
}

export class OneEuro {
  constructor() { this.x = null; this.dx = 0; this.t = 0; }
  next(v, t) {
    if (this.x == null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(0.001, (t - this.t) / 1000);
    const edx = (v - this.x) / dt;
    const ad = 1 / (1 + 1 / (2 * Math.PI * 1.2 * dt));
    this.dx = ad * edx + (1 - ad) * this.dx;
    const cutoff = 1.4 + 0.02 * Math.abs(this.dx);
    const a = 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    this.x = a * v + (1 - a) * this.x;
    this.t = t;
    return this.x;
  }
}

export function smoothLandmarks(prevFilters, lm, t) {
  if (!prevFilters) prevFilters = lm.map(() => ({ x: new OneEuro(), y: new OneEuro() }));
  const out = lm.map((p, i) => ({
    x: prevFilters[i].x.next(p.x, t),
    y: prevFilters[i].y.next(p.y, t),
    z: p.z || 0,
  }));
  return { lm: out, filters: prevFilters };
}
