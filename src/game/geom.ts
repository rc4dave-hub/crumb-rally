export type Pt = { x: number; y: number };

export const TAU = Math.PI * 2;

export function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function angNorm(a: number): number {
  let x = a % TAU;
  if (x > Math.PI) x -= TAU;
  if (x < -Math.PI) x += TAU;
  return x;
}

/** yaw 0 faces up the screen. Positive yaw turns the nose left. */
export function forward(yaw: number): Pt {
  return { x: -Math.sin(yaw), y: -Math.cos(yaw) };
}

/** Screen-right of the nose. */
export function rightOf(yaw: number): Pt {
  return { x: Math.cos(yaw), y: -Math.sin(yaw) };
}

export function yawFromDir(tx: number, ty: number): number {
  return Math.atan2(-tx, -ty);
}

export type Poly = {
  pts: Pt[];
  segLen: number[];
  total: number;
};

export function measure(pts: Pt[]): Poly {
  const segLen: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segLen.push(len);
    total += len;
  }
  return { pts, segLen, total };
}

export function pointAt(poly: Poly, dist: number): Pt & { tx: number; ty: number; yaw: number } {
  const total = poly.total || 1;
  let d = ((dist % total) + total) % total;
  for (let i = 0; i < poly.pts.length; i++) {
    const len = poly.segLen[i]!;
    if (d <= len || i === poly.pts.length - 1) {
      const a = poly.pts[i]!;
      const b = poly.pts[(i + 1) % poly.pts.length]!;
      const t = len === 0 ? 0 : d / len;
      const tx = len === 0 ? 1 : (b.x - a.x) / len;
      const ty = len === 0 ? 0 : (b.y - a.y) / len;
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        tx,
        ty,
        yaw: yawFromDir(tx, ty),
      };
    }
    d -= len;
  }
  const a = poly.pts[0]!;
  return { x: a.x, y: a.y, tx: 1, ty: 0, yaw: yawFromDir(1, 0) };
}

export function projectS(poly: Poly, x: number, y: number): number {
  let best = 0;
  let bestD = Infinity;
  let acc = 0;
  for (let i = 0; i < poly.pts.length; i++) {
    const a = poly.pts[i]!;
    const b = poly.pts[(i + 1) % poly.pts.length]!;
    const len = poly.segLen[i]!;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const denom = len * len || 1;
    const t = clamp(((x - a.x) * vx + (y - a.y) * vy) / denom, 0, 1);
    const px = a.x + vx * t;
    const py = a.y + vy * t;
    const d = (px - x) ** 2 + (py - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = acc + len * t;
    }
    acc += len;
  }
  return best;
}

export type Gate = { ax: number; ay: number; bx: number; by: number };

export function makeGate(poly: Poly, dist: number, half: number): Gate {
  const p = pointAt(poly, dist);
  const px = -p.ty;
  const py = p.tx;
  return { ax: p.x - px * half, ay: p.y - py * half, bx: p.x + px * half, by: p.y + py * half };
}

export function sideOf(g: Gate, x: number, y: number): number {
  return (x - g.ax) * (g.by - g.ay) - (y - g.ay) * (g.bx - g.ax);
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
}

export function segmentsIntersect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  x4: number,
  y4: number,
): boolean {
  const d1 = orient(x3, y3, x4, y4, x1, y1);
  const d2 = orient(x3, y3, x4, y4, x2, y2);
  const d3 = orient(x1, y1, x2, y2, x3, y3);
  const d4 = orient(x1, y1, x2, y2, x4, y4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export type RoundRect = { x: number; y: number; w: number; h: number; r: number };

/** True when the point is inside a rounded rectangle (top-left x/y). */
export function insideRoundRect(px: number, py: number, t: RoundRect, inset = 0): boolean {
  const r = Math.max(0, t.r - inset);
  const w = t.w - inset * 2;
  const h = t.h - inset * 2;
  if (w <= 0 || h <= 0) return false;
  const cx = t.x + t.w / 2;
  const cy = t.y + t.h / 2;
  const dx = Math.abs(px - cx) - w / 2 + r;
  const dy = Math.abs(py - cy) - h / 2 + r;
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) <= r;
}

export function ovalLoop(cx: number, cy: number, rx: number, ry: number, count: number, pinch = 0): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i / count) * TAU;
    const waist = 1 - pinch * Math.sin(t) ** 2;
    pts.push({ x: cx + Math.sin(t) * rx * waist, y: cy + Math.cos(t) * ry });
  }
  return pts;
}

/** Closed loop with circular fillets so every corner keeps a real radius. */
export function filletLoop(controls: Pt[], radius: number, arcSamples = 7): Pt[] {
  const n = controls.length;
  const corners: {
    start: Pt;
    end: Pt;
    center: Pt;
    r: number;
    a0: number;
    a1: number;
    cw: boolean;
  }[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = controls[(i - 1 + n) % n]!;
    const p1 = controls[i]!;
    const p2 = controls[(i + 1) % n]!;
    const d1x = p1.x - p0.x;
    const d1y = p1.y - p0.y;
    const d2x = p2.x - p1.x;
    const d2y = p2.y - p1.y;
    const len1 = Math.hypot(d1x, d1y) || 1;
    const len2 = Math.hypot(d2x, d2y) || 1;
    const ux = d1x / len1;
    const uy = d1y / len1;
    const vx = d2x / len2;
    const vy = d2y / len2;
    const cross = ux * vy - uy * vx;
    const dot = clamp(ux * vx + uy * vy, -1, 1);
    const delta = Math.acos(dot);
    if (delta < 0.12 || Math.abs(cross) < 1e-3) {
      corners.push({ start: p1, end: p1, center: p1, r: 0, a0: 0, a1: 0, cw: false });
      continue;
    }
    let r = radius;
    let tangent = r * Math.tan(delta / 2);
    const maxL = Math.min(len1, len2) * 0.45;
    if (tangent > maxL) {
      tangent = maxL;
      r = tangent / Math.tan(delta / 2);
    }
    const start = { x: p1.x - ux * tangent, y: p1.y - uy * tangent };
    const end = { x: p1.x + vx * tangent, y: p1.y + vy * tangent };
    const nx = cross > 0 ? -uy : uy;
    const ny = cross > 0 ? ux : -ux;
    const center = { x: start.x + nx * r, y: start.y + ny * r };
    corners.push({
      start,
      end,
      center,
      r,
      a0: Math.atan2(start.y - center.y, start.x - center.x),
      a1: Math.atan2(end.y - center.y, end.x - center.x),
      cw: cross < 0,
    });
  }
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const c = corners[i]!;
    const next = corners[(i + 1) % n]!;
    if (c.r > 1) {
      let sweep = c.a1 - c.a0;
      if (c.cw) {
        if (sweep > 0) sweep -= TAU;
      } else if (sweep < 0) sweep += TAU;
      const steps = Math.max(3, Math.ceil((arcSamples * Math.abs(sweep)) / (Math.PI / 2)));
      for (let s = 0; s < steps; s++) {
        const a = c.a0 + sweep * (s / steps);
        pts.push({ x: c.center.x + Math.cos(a) * c.r, y: c.center.y + Math.sin(a) * c.r });
      }
    } else {
      pts.push({ x: c.start.x, y: c.start.y });
    }
    const from = c.r > 1 ? c.end : c.start;
    const to = next.start;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(1, Math.round(dist / 32));
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      pts.push({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    }
  }
  return pts;
}
