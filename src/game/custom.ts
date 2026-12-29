import { forward, rightOf, yawFromDir } from "./geom";
import type { Pt } from "./geom";
import { assembleTrack, registerTrack, unregisterTrack } from "./tracks";
import type { Jump, Prop, PropKind, Track } from "./types";

export const ROAD_KINDS = ["straight", "left", "start", "jump"] as const;
export const PART_KINDS = ["boost", "block", "mug", "cereal", "toast", "pencil", "book", "plant", "jam", "butter"] as const;
export type RoadKind = (typeof ROAD_KINDS)[number];
export type PartKind = (typeof PART_KINDS)[number];
export type PieceKind = RoadKind | PartKind | "right";
export type JointEnd = "entry" | "exit";

export type Piece = {
  id: string;
  kind: PieceKind;
  x: number;
  y: number;
  rot: number;
  joint?: { end: JointEnd; otherId: string; otherEnd: JointEnd };
};

export type CustomLayout = {
  id: string;
  name: string;
  pieces: Piece[];
  shared?: boolean;
};

const KEY = "crumb-custom-tracks";
const STRAIGHT = 280;
const RADIUS = 220;
const JOIN = 78;

const cache = new Map<string, CustomLayout>();

function isRoad(kind: PieceKind): boolean {
  return kind === "straight" || kind === "left" || kind === "right" || kind === "start" || kind === "jump";
}

function isProp(kind: PieceKind): kind is PropKind {
  return kind !== "straight" && kind !== "left" && kind !== "right" && kind !== "start" && kind !== "jump" && kind !== "boost" && kind !== "block";
}

function locals(kind: PieceKind): Pt[] | null {
  if (!isRoad(kind)) return null;
  if (kind === "straight" || kind === "jump") {
    const pts: Pt[] = [];
    for (let i = 0; i <= 6; i++) pts.push({ x: 0, y: -STRAIGHT / 2 + (STRAIGHT * i) / 6 });
    return pts;
  }
  if (kind === "start") {
    const len = 200;
    const pts: Pt[] = [];
    for (let i = 0; i <= 4; i++) pts.push({ x: 0, y: -len / 2 + (len * i) / 4 });
    return pts;
  }
  const dir = kind === "left" ? 1 : -1;
  const pts: Pt[] = [];
  for (let i = 0; i <= 8; i++) {
    const a = -Math.PI / 4 + (Math.PI / 2) * (i / 8);
    pts.push({ x: -dir * RADIUS + dir * RADIUS * Math.cos(a), y: RADIUS * Math.sin(a) });
  }
  return pts;
}

export function toWorld(piece: Piece, local: Pt): Pt {
  const f = forward(piece.rot);
  const r = rightOf(piece.rot);
  return { x: piece.x + r.x * local.x + f.x * local.y, y: piece.y + r.y * local.x + f.y * local.y };
}

export function pieceEnds(piece: Piece): { entry: Pt; exit: Pt; samples: Pt[] } | null {
  const local = locals(piece.kind);
  if (!local) return null;
  const samples = local.map((p) => toWorld(piece, p));
  return { entry: samples[0]!, exit: samples[samples.length - 1]!, samples };
}

export function endPoint(piece: Piece, end: JointEnd): Pt | null {
  const ends = pieceEnds(piece);
  if (!ends) return null;
  return end === "entry" ? ends.entry : ends.exit;
}

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

type Node = { entry: Pt; exit: Pt; samples: Pt[] };

function chain(nodes: Node[]): { samples: Pt[]; closed: boolean } {
  if (nodes.length === 0) return { samples: [], closed: false };
  let best: { samples: Pt[]; closed: boolean; used: number } = { samples: [], closed: false, used: 0 };
  for (let start = 0; start < nodes.length; start++) {
    for (const flipStart of [false, true]) {
      const used = new Set<number>([start]);
      const first = nodes[start]!;
      let samples = flipStart ? [...first.samples].reverse() : [...first.samples];
      let exit = flipStart ? first.entry : first.exit;
      let closed = false;
      while (used.size < nodes.length) {
        let pick: { i: number; flip: boolean; d: number } | null = null;
        for (let i = 0; i < nodes.length; i++) {
          if (used.has(i)) continue;
          const node = nodes[i]!;
          const dEntry = dist(exit, node.entry);
          const dExit = dist(exit, node.exit);
          const flip = dExit + 0.01 < dEntry;
          const d = flip ? dExit : dEntry;
          if (!pick || d < pick.d) pick = { i, flip, d };
        }
        if (!pick || pick.d > JOIN) break;
        const node = nodes[pick.i]!;
        const seg = pick.flip ? [...node.samples].reverse() : node.samples;
        samples = samples.concat(seg.slice(1));
        exit = pick.flip ? node.entry : node.exit;
        used.add(pick.i);
      }
      const entry = flipStart ? first.exit : first.entry;
      closed = used.size === nodes.length && dist(exit, entry) <= JOIN;
      if (used.size > best.used || (closed && !best.closed)) best = { samples, closed, used: used.size };
      if (closed && used.size === nodes.length) return { samples, closed };
    }
  }
  return { samples: best.samples, closed: best.closed };
}

export function previewLoop(pieces: Piece[]): { samples: Pt[]; closed: boolean } {
  const nodes = pieces.flatMap((piece) => {
    const ends = pieceEnds(piece);
    return ends ? [ends] : [];
  });
  return chain(nodes);
}

function endBusy(piece: Piece, end: JointEnd, others: Piece[], ignoreId?: string): boolean {
  if (piece.joint?.end === end) return true;
  return others.some((other) => other.id !== piece.id && other.id !== ignoreId && other.joint?.otherId === piece.id && other.joint.otherEnd === end);
}

export function snapPiece(piece: Piece, others: Piece[]): Piece {
  const mine = pieceEnds(piece);
  if (!mine) return { ...piece, joint: undefined };
  let best: { dx: number; dy: number; d: number; end: JointEnd; otherId: string; otherEnd: JointEnd } | null = null;
  for (const other of others) {
    if (other.id === piece.id) continue;
    const ends = pieceEnds(other);
    if (!ends) continue;
    const pairs: [JointEnd, Pt, JointEnd, Pt][] = [
      ["entry", mine.entry, "entry", ends.entry],
      ["entry", mine.entry, "exit", ends.exit],
      ["exit", mine.exit, "entry", ends.entry],
      ["exit", mine.exit, "exit", ends.exit],
    ];
    for (const [end, a, otherEnd, b] of pairs) {
      if (endBusy(piece, end, others)) continue;
      if (endBusy(other, otherEnd, others, piece.id)) continue;
      const d = dist(a, b);
      if (d < 64 && (!best || d < best.d)) {
        best = { dx: b.x - a.x, dy: b.y - a.y, d, end, otherId: other.id, otherEnd };
      }
    }
  }
  if (!best) return { ...piece, joint: undefined };
  return {
    ...piece,
    x: piece.x + best.dx,
    y: piece.y + best.dy,
    joint: { end: best.end, otherId: best.otherId, otherEnd: best.otherEnd },
  };
}

export function pivotPiece(piece: Piece, rot: number, others: Piece[]): Piece {
  const next = { ...piece, rot };
  if (!piece.joint) return next;
  const other = others.find((item) => item.id === piece.joint?.otherId);
  const anchor = other && piece.joint ? endPoint(other, piece.joint.otherEnd) : null;
  const moved = piece.joint ? endPoint(next, piece.joint.end) : null;
  if (!anchor || !moved) return { ...next, joint: undefined };
  return { ...next, x: next.x + anchor.x - moved.x, y: next.y + anchor.y - moved.y };
}

export function aimAroundJoint(piece: Piece, others: Piece[], target: Pt): Piece {
  if (!piece.joint) return piece;
  const other = others.find((item) => item.id === piece.joint?.otherId);
  const anchor = other ? endPoint(other, piece.joint.otherEnd) : null;
  if (!anchor) return { ...piece, joint: undefined };
  const heading = yawFromDir(target.x - anchor.x, target.y - anchor.y);
  const rot = piece.joint.end === "entry" ? heading : heading + Math.PI;
  return pivotPiece(piece, rot, others);
}

export function settle(pieces: Piece[]): Piece[] {
  let list = pieces.map((piece) => ({ ...piece }));
  for (let pass = 0; pass < list.length; pass++) {
    list = list.map((piece) => (piece.joint ? pivotPiece(piece, piece.rot, list) : piece));
  }
  return list;
}

export function detachPiece(pieces: Piece[], id: string): Piece[] {
  const piece = pieces.find((item) => item.id === id);
  if (!piece) return pieces;
  let ax = 0;
  let ay = 0;
  let n = 0;
  if (piece.joint) {
    const other = pieces.find((item) => item.id === piece.joint?.otherId);
    const anchor = other && piece.joint ? endPoint(other, piece.joint.otherEnd) : null;
    if (anchor) {
      ax += piece.x - anchor.x;
      ay += piece.y - anchor.y;
      n += 1;
    }
  }
  for (const other of pieces) {
    if (other.joint?.otherId !== id || !other.joint) continue;
    const anchor = endPoint(piece, other.joint.otherEnd);
    if (!anchor) continue;
    ax += piece.x - anchor.x;
    ay += piece.y - anchor.y;
    n += 1;
  }
  let dx = 0;
  let dy = 100;
  if (n > 0) {
    const len = Math.hypot(ax, ay) || 1;
    dx = (ax / len) * 100;
    dy = (ay / len) * 100;
  }
  return pieces.map((item) => {
    if (item.id === id) return { ...item, joint: undefined, x: item.x + dx, y: item.y + dy };
    if (item.joint?.otherId === id) return { ...item, joint: undefined };
    return item;
  });
}

function validLayout(value: unknown): value is CustomLayout {
  if (!value || typeof value !== "object") return false;
  const row = value as CustomLayout;
  return typeof row.id === "string" && typeof row.name === "string" && Array.isArray(row.pieces);
}

export function loadCustoms(): CustomLayout[] {
  if (typeof localStorage === "undefined") return [...cache.values()];
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const rows = Array.isArray(parsed) ? parsed.filter(validLayout) : [];
    cache.clear();
    for (const row of rows) cache.set(row.id, row);
    return rows;
  } catch {
    return [];
  }
}

function writeCustoms(rows: CustomLayout[]) {
  cache.clear();
  for (const row of rows) cache.set(row.id, row);
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(rows));
}

export function layoutById(id: string): CustomLayout | null {
  return cache.get(id) ?? loadCustoms().find((row) => row.id === id) ?? null;
}

export function upsertCustom(layout: CustomLayout): CustomLayout[] {
  const rows = loadCustoms().filter((row) => row.id !== layout.id);
  rows.push(layout);
  writeCustoms(rows);
  const built = compileLayout(layout);
  if (built.ok) registerTrack(built.track);
  return rows;
}

export function deleteCustom(id: string): CustomLayout[] {
  const rows = loadCustoms().filter((row) => row.id !== id);
  writeCustoms(rows);
  unregisterTrack(id);
  return rows;
}

export function nameTaken(name: string, exceptId?: string): boolean {
  const key = name.trim().toLowerCase();
  if (!key) return true;
  const builtIn = ["spoon circuit", "pencil peanut", "porch triangle", "ribbon counter", "noodle bake"];
  if (builtIn.includes(key)) return true;
  return loadCustoms().some((row) => row.id !== exceptId && row.name.trim().toLowerCase() === key);
}

export function suggestCopyName(name: string): string {
  const root = name.trim().replace(/\s+\d+$/, "") || "Track";
  for (let n = 2; n < 80; n++) {
    const next = `${root} ${n}`.slice(0, 24);
    if (!nameTaken(next)) return next;
  }
  return `${root} copy`.slice(0, 24);
}

export function copyCustom(
  source: CustomLayout,
  name: string,
): { ok: true; rows: CustomLayout[]; layout: CustomLayout } | { ok: false; error: string } {
  const trimmed = name.trim().slice(0, 24);
  if (!trimmed) return { ok: false, error: "Name the track." };
  if (nameTaken(trimmed)) return { ok: false, error: "That name is already used." };
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const layout: CustomLayout = {
    id: `custom-${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
    name: trimmed,
    shared: false,
    pieces: source.pieces.map((piece) => ({ ...piece, joint: piece.joint ? { ...piece.joint } : undefined })),
  };
  return { ok: true, rows: upsertCustom(layout), layout };
}

export function installShared(layout: CustomLayout): CustomLayout[] {
  const existing = layoutById(layout.id);
  if (existing && !existing.shared) return loadCustoms();
  let name = layout.name.slice(0, 24) || "Shared table";
  if (nameTaken(name, layout.id)) name = suggestCopyName(name);
  return upsertCustom({ ...layout, shared: true, name });
}

export function refreshRegistered(): void {
  for (const layout of loadCustoms()) {
    const built = compileLayout(layout);
    if (built.ok) registerTrack(built.track);
  }
}

export function compileLayout(layout: CustomLayout): { ok: true; track: Track } | { ok: false; error: string } {
  const pieces = layout.pieces.filter((piece) => piece && typeof piece.x === "number" && typeof piece.kind === "string");
  const starts = pieces.filter((piece) => piece.kind === "start");
  if (starts.length !== 1) {
    return { ok: false, error: starts.length === 0 ? "Add a starting line." : "Use only one starting line." };
  }
  const loop = previewLoop(pieces);
  if (!loop.closed || loop.samples.length < 8) {
    return { ok: false, error: "Join the road pieces into a loop. Ends need to touch." };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const piece of pieces) {
    const ends = pieceEnds(piece);
    const pts = ends ? ends.samples : [piece];
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  const pad = 280;
  const table = {
    x: minX - pad,
    y: minY - pad,
    w: Math.max(900, maxX - minX + pad * 2),
    h: Math.max(700, maxY - minY + pad * 2),
    r: 64,
  };
  const track = assembleTrack({
    id: layout.id,
    name: layout.name.slice(0, 24) || "Custom table",
    blurb: layout.shared ? "Shared from another phone." : "Built on this phone.",
    controls: loop.samples.filter((_, i) => i % 2 === 0),
    pathWidth: 188,
    wood: ["#d7a15a", "#c4843c", "#a86a2e"],
    kinds: [],
    hazardAt: [],
    boostAt: [],
    table,
    autoJumps: false,
    startAt: { x: starts[0]!.x, y: starts[0]!.y },
    startDir: forward(starts[0]!.rot),
  });
  const props: Prop[] = [];
  const jumps: Jump[] = [];
  for (const piece of pieces) {
    if (isProp(piece.kind)) {
      props.push({ kind: piece.kind, x: piece.x, y: piece.y, rot: piece.rot, scale: 1 });
      track.solids.push({ kind: "circle", x: piece.x, y: piece.y, r: piece.kind === "book" ? 28 : 18 });
    } else if (piece.kind === "block") {
      track.solids.push({ kind: "circle", x: piece.x, y: piece.y, r: 22 });
    } else if (piece.kind === "boost") {
      track.boosts.push({ x: piece.x, y: piece.y, r: 26 });
    } else if (piece.kind === "jump") {
      const f = forward(piece.rot);
      const r = rightOf(piece.rot);
      const jump: Jump = {
        s0: 0,
        s1: 0,
        x: piece.x,
        y: piece.y,
        nx: f.x,
        ny: f.y,
        px: r.x,
        py: r.y,
        span: 116,
        rampLen: 78,
        rampHalf: 64,
        cut: 210,
      };
      jumps.push(jump);
    }
  }
  track.props = props;
  track.jumps = jumps;
  return { ok: true, track };
}
