import { filletLoop, insideRoundRect, makeGate, measure, pointAt, projectS, type Poly, type Pt } from "./geom";
import type { BoostPad, Jump, Prop, PropKind, Solid, Track } from "./types";

const TABLE: Track["table"] = { x: 40, y: 36, w: 1920, h: 1248, r: 72 };
const ANCHOR = 168;

function rollToStraight(pts: Pt[]): Poly {
  const rough = measure(pts);
  const total = rough.total || 1;
  let best = 0;
  let bestS = 0;
  for (let s = 0; s < total; s += 16) {
    const y0 = pointAt(rough, s).yaw;
    let len = 0;
    for (let u = 24; u <= 2000; u += 24) {
      const y = pointAt(rough, s + u).yaw;
      const turn = Math.abs(Math.atan2(Math.sin(y - y0), Math.cos(y - y0)));
      if (turn > 0.1) break;
      len = u;
    }
    if (len > best) {
      best = len;
      bestS = s;
    }
  }
  const n = Math.max(pts.length, 120);
  const rolled: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const p = pointAt(rough, bestS + 12 + (total * i) / n);
    rolled.push({ x: p.x, y: p.y });
  }
  return measure(rolled);
}

function inwardSign(poly: Poly): number {
  let cx = 0;
  let cy = 0;
  for (const p of poly.pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= poly.pts.length;
  cy /= poly.pts.length;
  let acc = 0;
  for (let i = 0; i < 20; i++) {
    const p = pointAt(poly, (poly.total * i) / 20);
    acc += (cx - p.x) * -p.ty + (cy - p.y) * p.tx;
  }
  return acc >= 0 ? 1 : -1;
}

function distToPath(poly: Poly, x: number, y: number): number {
  const s = projectS(poly, x, y);
  const q = pointAt(poly, s);
  return Math.hypot(q.x - x, q.y - y);
}

function buildCurbs(poly: Poly, sign: number, table: Track["table"]): Solid[] {
  const inset = 132;
  const spacing = 38;
  const r = 15;
  const solids: Solid[] = [];
  for (let d = spacing * 0.5; d < poly.total; d += spacing) {
    const p = pointAt(poly, d);
    const x = p.x + -p.ty * sign * inset;
    const y = p.y + p.tx * sign * inset;
    if (!insideRoundRect(x, y, table, r + 6)) continue;
    if (distToPath(poly, x, y) < inset * 0.78) continue;
    solids.push({ kind: "circle", x, y, r });
  }
  return solids;
}

function laneBlocks(poly: Poly, dists: number[]): Solid[] {
  return dists.map((dist, i) => {
    const p = pointAt(poly, dist);
    const side = i % 2 === 0 ? 50 : -50;
    return { kind: "circle" as const, x: p.x - p.ty * side, y: p.y + p.tx * side, r: 18 };
  });
}

function infieldProps(poly: Poly, sign: number, kinds: PropKind[], table: Track["table"]): Prop[] {
  const props: Prop[] = [];
  const step = poly.total / (kinds.length + 1);
  for (let i = 0; i < kinds.length; i++) {
    const p = pointAt(poly, step * (i + 0.7));
    const x = p.x + -p.ty * sign * 210;
    const y = p.y + p.tx * sign * 210;
    if (!insideRoundRect(x, y, table, 40)) continue;
    if (distToPath(poly, x, y) < 150) continue;
    props.push({ kind: kinds[i]!, x, y, rot: i * 0.55 - 0.3, scale: 0.95 + (i % 3) * 0.08 });
  }
  return props;
}

function clusterS(ss: number[]): { s0: number; s1: number }[] {
  if (ss.length === 0) return [];
  const sorted = [...ss].sort((a, b) => a - b);
  const runs: { s0: number; s1: number }[] = [];
  let a = sorted[0]!;
  let b = a;
  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i]!;
    if (s - b > 42) {
      runs.push({ s0: a, s1: b });
      a = s;
    }
    b = s;
  }
  runs.push({ s0: a, s1: b });
  return runs;
}

const GAP = 140;
const RAMP_LEN = 78;
const RAMP_HALF = 48;

function nearGate(s0: number, s1: number, total: number): boolean {
  const n = Math.min(24, Math.max(12, Math.round(total / 380)));
  for (let i = 0; i < n; i++) {
    const g = (total * i) / n;
    if (g > s0 - 46 && g < s1 + 46) return true;
  }
  return false;
}

function approachOk(poly: Poly, s0: number, need: number, maxTurn: number): boolean {
  const yawDelta = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const end = s0 - 18;
  const y0 = pointAt(poly, end - 40).yaw;
  for (let u = 0; u <= need; u += 16) {
    if (yawDelta(pointAt(poly, end - u).yaw, y0) > maxTurn) return false;
  }
  return true;
}

function buildJumps(poly: Poly, pathWidth: number): Jump[] {
  const total = poly.total;
  const samples: { s: number; x: number; y: number }[] = [];
  for (let s = 0; s < total; s += 14) {
    const p = pointAt(poly, s);
    samples.push({ s, x: p.x, y: p.y });
  }
  const yawDelta = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  let best: { score: number; jumps: Jump[] } | null = null;

  const search = (need: number, maxTurn: number) => {
    for (let s = 340; s < total - 280; s += 22) {
      const c = pointAt(poly, s);
      if (yawDelta(pointAt(poly, s - 70).yaw, c.yaw) > 0.16) continue;
      if (yawDelta(pointAt(poly, s + 70).yaw, c.yaw) > 0.16) continue;
      const nx = c.tx;
      const ny = c.ty;
      const half = GAP / 2;
      let blocksStart = false;
      for (let u = 0; u < 240; u += 16) {
        const q = pointAt(poly, u);
        const along = (q.x - c.x) * nx + (q.y - c.y) * ny;
        if (Math.abs(along) < half + 70) {
          blocksStart = true;
          break;
        }
      }
      if (blocksStart) continue;
      const hit: number[] = [];
      for (const q of samples) {
        const along = (q.x - c.x) * nx + (q.y - c.y) * ny;
        if (Math.abs(along) <= half) hit.push(q.s);
      }
      const runs = clusterS(hit);
      if (runs.length < 2 || runs.length > 3) continue;
      const jumps: Jump[] = [];
      let minDot = 1;
      let ok = true;
      let straight = 0;
      for (const run of runs) {
        const spanS = run.s1 - run.s0;
        if (spanS < GAP * 0.5 || spanS > GAP * 1.55) {
          ok = false;
          break;
        }
        if (run.s0 < 440 || run.s1 > total - 80) {
          ok = false;
          break;
        }
        if (!approachOk(poly, run.s0, need, maxTurn)) {
          ok = false;
          break;
        }
        if (nearGate(run.s0, run.s1, total)) {
          ok = false;
          break;
        }
        const lipYaw = pointAt(poly, run.s0).yaw;
        const runYaw = pointAt(poly, run.s0 - 48).yaw;
        if (yawDelta(lipYaw, runYaw) > 0.14) {
          ok = false;
          break;
        }
        straight += need;
        const midS = (run.s0 + run.s1) / 2;
        const mid = pointAt(poly, midS);
        const alongMid = (mid.x - c.x) * nx + (mid.y - c.y) * ny;
        const travel = mid.tx * nx + mid.ty * ny;
        if (Math.abs(travel) < 0.84) {
          ok = false;
          break;
        }
        const dir = travel >= 0 ? 1 : -1;
        minDot = Math.min(minDot, Math.abs(travel));
        jumps.push({
          s0: run.s0,
          s1: run.s1,
          x: mid.x - nx * alongMid,
          y: mid.y - ny * alongMid,
          nx: nx * dir,
          ny: ny * dir,
          px: -ny * dir,
          py: nx * dir,
          span: GAP,
          rampLen: RAMP_LEN,
          rampHalf: RAMP_HALF,
          cut: 5000,
        });
      }
      if (!ok || jumps.length === 0) continue;
      const sep = jumps.length === 1 ? 180 : Math.min(...jumps.slice(1).map((j, i) => Math.abs(j.s0 - jumps[i]!.s0)));
      const score = minDot * 8 + jumps.length * 5 + straight / 200 + Math.min(sep, 1200) / 500;
      if (!best || score > best.score) best = { score, jumps };
    }
  };

  search(170, 0.12);
  if (!best || best.jumps.length < 2) {
    const locals: Jump[] = best?.jumps ?? [];
    for (let s = 320; s < total - 200 && locals.length < 2; s += 26) {
      const c = pointAt(poly, s);
      if (yawDelta(pointAt(poly, s - 70).yaw, c.yaw) > 0.12) continue;
      const hit: number[] = [];
      for (const q of samples) {
        const along = (q.x - c.x) * c.tx + (q.y - c.y) * c.ty;
        if (Math.abs(along) <= GAP / 2) hit.push(q.s);
      }
      for (const run of clusterS(hit)) {
        if (run.s0 < 440 || !approachOk(poly, run.s0, 150, 0.12)) continue;
        if (nearGate(run.s0, run.s1, total)) continue;
        const lipYaw = pointAt(poly, run.s0).yaw;
        const runYaw = pointAt(poly, run.s0 - 50).yaw;
        if (Math.abs(Math.atan2(Math.sin(lipYaw - runYaw), Math.cos(lipYaw - runYaw))) > 0.14) continue;
        if (locals.some((k) => Math.abs(k.s0 - run.s0) < 320)) continue;
        const mid = pointAt(poly, (run.s0 + run.s1) / 2);
        const travel = mid.tx * c.tx + mid.ty * c.ty;
        if (Math.abs(travel) < 0.86) continue;
        const alongMid = (mid.x - c.x) * c.tx + (mid.y - c.y) * c.ty;
        const dir = travel >= 0 ? 1 : -1;
        const jump: Jump = {
          s0: run.s0,
          s1: run.s1,
          x: mid.x - c.tx * alongMid,
          y: mid.y - c.ty * alongMid,
          nx: c.tx * dir,
          ny: c.ty * dir,
          px: -c.ty * dir,
          py: c.tx * dir,
          span: GAP,
          rampLen: RAMP_LEN,
          rampHalf: RAMP_HALF,
          cut: pathWidth * 0.62,
        };
        let grid = false;
        for (let u = 0; u < 240; u += 16) {
          const q = pointAt(poly, u);
          const along = jumpAlong(jump, q.x, q.y);
          const lat = (q.x - jump.x) * jump.px + (q.y - jump.y) * jump.py;
          if (Math.abs(along) < jump.span / 2 + 30 && Math.abs(lat) < jump.cut + 20) grid = true;
        }
        if (grid) continue;
        locals.push(jump);
        if (locals.length === 2) break;
      }
    }
    return locals;
  }
  return best.jumps;
}

export function jumpAlong(j: Jump, x: number, y: number): number {
  return (x - j.x) * j.nx + (y - j.y) * j.ny;
}

function segPointDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  return Math.hypot(ax + vx * t - px, ay + vy * t - py);
}

function makeTrack(opts: {
  id: string;
  name: string;
  blurb: string;
  controls: Pt[];
  pathWidth: number;
  wood: Track["wood"];
  kinds: PropKind[];
  hazardAt: number[];
  boostAt: number[];
  table?: Track["table"];
  autoJumps?: boolean;
  startAt?: Pt;
  startDir?: Pt;
}): Track {
  const table = opts.table ?? TABLE;
  let poly: Poly;
  if (opts.startAt) {
    const roll = (source: Poly, at: number) => {
      const count = Math.max(source.pts.length, 120);
      const rolled: Pt[] = [];
      for (let i = 0; i < count; i++) {
        const p = pointAt(source, at + (source.total * i) / count);
        rolled.push({ x: p.x, y: p.y });
      }
      return measure(rolled);
    };
    const raw = measure(filletLoop(opts.controls, 170));
    poly = roll(raw, projectS(raw, opts.startAt.x, opts.startAt.y));
    if (opts.startDir) {
      const tangent = pointAt(poly, 0);
      if (tangent.tx * opts.startDir.x + tangent.ty * opts.startDir.y < 0) {
        const flipped = measure([...poly.pts].reverse());
        poly = roll(flipped, projectS(flipped, opts.startAt.x, opts.startAt.y));
      }
    }
  } else {
    poly = rollToStraight(filletLoop(opts.controls, 170));
  }
  const sign = inwardSign(poly);
  let gateHalf = Math.round(opts.pathWidth * 0.62);
  const gateCount = Math.min(24, Math.max(12, Math.round(poly.total / 380)));
  const gates = Array.from({ length: gateCount }, (_, i) => makeGate(poly, (poly.total * i) / gateCount, gateHalf));
  for (let i = 0; i < gates.length; i++) {
    const dist = (poly.total * i) / gateCount;
    let half = gateHalf;
    let gate = gates[i]!;
    for (let attempt = 0; attempt < 4; attempt++) {
      let clash = false;
      for (let d = 0; d < poly.total; d += 28) {
        let delta = Math.abs(d - dist);
        delta = Math.min(delta, poly.total - delta);
        if (delta < 180) continue;
        const p = pointAt(poly, d);
        if (segPointDist(p.x, p.y, gate.ax, gate.ay, gate.bx, gate.by) < 36) {
          clash = true;
          break;
        }
      }
      if (!clash) break;
      half = Math.round(half * 0.82);
      gate = makeGate(poly, dist, half);
      gates[i] = gate;
    }
  }
  const boosts: BoostPad[] = opts.boostAt.map((frac) => {
    const p = pointAt(poly, poly.total * frac);
    return { x: p.x, y: p.y, r: 22 };
  });
  const jumps = opts.autoJumps === false ? [] : buildJumps(poly, opts.pathWidth);
  const clear = (x: number, y: number, pad: number) =>
    !jumps.some((j) => {
      const along = Math.abs(jumpAlong(j, x, y));
      const lat = Math.abs((x - j.x) * j.px + (y - j.y) * j.py);
      return along < j.span / 2 + pad && lat < j.cut + pad;
    });
  const solids = [...buildCurbs(poly, sign, table), ...laneBlocks(poly, opts.hazardAt.map((f) => poly.total * f))].filter(
    (s) => clear(s.x, s.y, 28),
  );
  return {
    id: opts.id,
    name: opts.name,
    blurb: opts.blurb,
    table,
    poly,
    gates,
    pathWidth: opts.pathWidth,
    solids,
    props: infieldProps(poly, sign, opts.kinds, table).filter((p) => clear(p.x, p.y, 12)),
    boosts: boosts.filter((b) => clear(b.x, b.y, 4)),
    jumps,
    anchor: ANCHOR,
    wood: opts.wood,
  };
}

export const TRACKS: Track[] = [
  makeTrack({
    id: "breakfast",
    name: "Spoon Circuit",
    blurb: "A long straight, a hairpin, and a jump between tables.",
    pathWidth: 210,
    wood: ["#d7a15a", "#c4843c", "#a86a2e"],
    kinds: ["cereal", "mug", "toast", "jam", "butter"],
    controls: [
      { x: 480, y: 1000 },
      { x: 840, y: 1000 },
      { x: 1180, y: 980 },
      { x: 1440, y: 860 },
      { x: 1600, y: 680 },
      { x: 1580, y: 480 },
      { x: 1420, y: 320 },
      { x: 1180, y: 240 },
      { x: 1020, y: 460 },
      { x: 860, y: 700 },
      { x: 680, y: 460 },
      { x: 500, y: 240 },
      { x: 380, y: 400 },
      { x: 280, y: 580 },
      { x: 280, y: 780 },
      { x: 400, y: 940 },
    ],
    hazardAt: [0.46, 0.7, 0.88],
    boostAt: [0.34, 0.58, 0.8],
  }),
  makeTrack({
    id: "desk",
    name: "Pencil Peanut",
    blurb: "Two bulbs, a pinched waist, and a gap you have to jump.",
    pathWidth: 188,
    wood: ["#c9a27a", "#b18458", "#8d6844"],
    kinds: ["book", "pencil", "mug", "book", "pencil"],
    controls: [
      { x: 340, y: 820 },
      { x: 560, y: 980 },
      { x: 820, y: 900 },
      { x: 980, y: 800 },
      { x: 1240, y: 920 },
      { x: 1500, y: 1040 },
      { x: 1760, y: 1160 },
      { x: 1860, y: 980 },
      { x: 1760, y: 680 },
      { x: 1640, y: 440 },
      { x: 1420, y: 320 },
      { x: 1180, y: 400 },
      { x: 1000, y: 620 },
      { x: 780, y: 360 },
      { x: 540, y: 400 },
      { x: 340, y: 580 },
    ],
    hazardAt: [0.4, 0.63, 0.84],
    boostAt: [0.3, 0.55, 0.78],
  }),
  makeTrack({
    id: "patio",
    name: "Porch Triangle",
    blurb: "Three straights, a hairpin, and a jump to the next table.",
    pathWidth: 204,
    wood: ["#d8b48a", "#c49868", "#a97b48"],
    kinds: ["plant", "mug", "plant", "butter", "jam"],
    controls: [
      { x: 260, y: 1040 },
      { x: 980, y: 1100 },
      { x: 1720, y: 1040 },
      { x: 1280, y: 420 },
      { x: 860, y: 560 },
      { x: 480, y: 300 },
      { x: 220, y: 620 },
    ],
    hazardAt: [0.42, 0.66, 0.86],
    boostAt: [0.28, 0.52, 0.74],
  }),
  makeTrack({
    id: "ribbon",
    name: "Ribbon Counter",
    blurb: "Long straights, and jumps from one counter to the next.",
    pathWidth: 204,
    table: { x: 16, y: 12, w: 3360, h: 2140, r: 90 },
    wood: ["#e2b56e", "#c48a42", "#8a5828"],
    kinds: ["butter", "toast", "jam", "mug", "cereal"],
    controls: [
      { x: 900, y: 1780 },
      { x: 1600, y: 1820 },
      { x: 2300, y: 1760 },
      { x: 2720, y: 1600 },
      { x: 2800, y: 1360 },
      { x: 2500, y: 1200 },
      { x: 1700, y: 1140 },
      { x: 1000, y: 1180 },
      { x: 760, y: 1080 },
      { x: 680, y: 860 },
      { x: 980, y: 700 },
      { x: 1700, y: 680 },
      { x: 2400, y: 700 },
      { x: 2920, y: 700 },
      { x: 3120, y: 420 },
      { x: 2920, y: 170 },
      { x: 2000, y: 160 },
      { x: 1000, y: 180 },
      { x: 480, y: 240 },
      { x: 220, y: 480 },
      { x: 180, y: 1000 },
      { x: 200, y: 1500 },
      { x: 420, y: 1780 },
      { x: 700, y: 1880 },
    ],
    hazardAt: [0.22, 0.48, 0.7],
    boostAt: [0.16, 0.4, 0.62, 0.84],
  }),
  makeTrack({
    id: "noodle",
    name: "Noodle Bake",
    blurb: "The longest lap, with gaps between the tables.",
    pathWidth: 196,
    table: { x: 16, y: 12, w: 2860, h: 3120, r: 92 },
    wood: ["#d49274", "#b56548", "#7a3a2a"],
    kinds: ["jam", "butter", "mug", "toast", "plant"],
    controls: [
      { x: 900, y: 2740 },
      { x: 1600, y: 2780 },
      { x: 2140, y: 2700 },
      { x: 2380, y: 2520 },
      { x: 2260, y: 2300 },
      { x: 1600, y: 2180 },
      { x: 980, y: 2220 },
      { x: 760, y: 2060 },
      { x: 820, y: 1840 },
      { x: 1400, y: 1720 },
      { x: 2000, y: 1760 },
      { x: 2300, y: 1600 },
      { x: 2200, y: 1380 },
      { x: 1500, y: 1260 },
      { x: 980, y: 1300 },
      { x: 740, y: 1100 },
      { x: 900, y: 860 },
      { x: 1600, y: 820 },
      { x: 2200, y: 860 },
      { x: 2480, y: 860 },
      { x: 2620, y: 560 },
      { x: 2480, y: 280 },
      { x: 1700, y: 250 },
      { x: 900, y: 280 },
      { x: 480, y: 400 },
      { x: 220, y: 700 },
      { x: 180, y: 1400 },
      { x: 200, y: 2100 },
      { x: 320, y: 2620 },
      { x: 620, y: 2800 },
    ],
    hazardAt: [0.18, 0.4, 0.62, 0.82],
    boostAt: [0.12, 0.34, 0.55, 0.74],
  }),
];

export function assembleTrack(opts: Parameters<typeof makeTrack>[0]): Track {
  return makeTrack(opts);
}

const extraTracks = new Map<string, Track>();

export function registerTrack(track: Track): void {
  extraTracks.set(track.id, track);
}

export function unregisterTrack(id: string): void {
  extraTracks.delete(id);
}

export function listTracks(): Track[] {
  return [...TRACKS, ...extraTracks.values()];
}

export function trackById(id: string): Track {
  return extraTracks.get(id) ?? TRACKS.find((t) => t.id === id) ?? TRACKS[0]!;
}
