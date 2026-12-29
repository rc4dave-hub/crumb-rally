import { forward } from "./geom";
import type { Prop, Racer, Track } from "./types";
import { CAR_R } from "./types";

type WoodCache = { canvas: HTMLCanvasElement; key: string };

let woodCache: WoodCache | null = null;

function woodTexture(track: Track): HTMLCanvasElement {
  const key = track.id;
  if (woodCache?.key === key) return woodCache.canvas;
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const g = c.getContext("2d");
  if (!g) return c;
  const [a, b, d] = track.wood;
  g.fillStyle = b;
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 70; i++) {
    const y = (i * 37) % 512;
    g.strokeStyle = i % 3 === 0 ? d : a;
    g.globalAlpha = 0.18 + (i % 5) * 0.04;
    g.lineWidth = 2 + (i % 4);
    g.beginPath();
    g.moveTo(0, y);
    for (let x = 0; x <= 512; x += 32) {
      g.lineTo(x, y + Math.sin(x * 0.04 + i) * 3);
    }
    g.stroke();
  }
  g.globalAlpha = 0.08;
  for (let i = 0; i < 18; i++) {
    g.strokeStyle = "#6b3e1c";
    g.lineWidth = 1;
    const y = (i * 83) % 512;
    g.beginPath();
    g.moveTo(0, y);
    g.bezierCurveTo(120, y + 8, 280, y - 10, 512, y + 2);
    g.stroke();
  }
  g.globalAlpha = 1;
  woodCache = { canvas: c, key };
  return c;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function drawProp(ctx: CanvasRenderingContext2D, p: Prop): void {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rot);
  ctx.scale(p.scale, p.scale);
  if (p.kind === "mug") {
    ctx.fillStyle = "#f4f7fb";
    ctx.beginPath();
    ctx.ellipse(0, 0, 28, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#d5dde8";
    ctx.beginPath();
    ctx.ellipse(0, -2, 18, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#f4f7fb";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(30, 0, 12, -1.2, 1.2);
    ctx.stroke();
    ctx.fillStyle = "#7a4a2a";
    ctx.beginPath();
    ctx.ellipse(0, -2, 10, 6, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (p.kind === "cereal") {
    ctx.fillStyle = "#f0c14a";
    ctx.fillRect(-36, -48, 72, 96);
    ctx.fillStyle = "#e23b2b";
    ctx.fillRect(-36, -48, 72, 22);
    ctx.fillStyle = "#fff7e8";
    ctx.font = "700 16px Nunito, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("OATS", 0, 16);
  } else if (p.kind === "toast") {
    ctx.fillStyle = "#f7f4ef";
    ctx.beginPath();
    ctx.ellipse(0, 6, 46, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e6b15a";
    ctx.beginPath();
    ctx.ellipse(-8, -4, 22, 16, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(14, -2, 20, 15, 0.3, 0, Math.PI * 2);
    ctx.fill();
  } else if (p.kind === "jam") {
    ctx.fillStyle = "#f4efe6";
    ctx.fillRect(-16, -10, 32, 36);
    ctx.fillStyle = "#e23b2b";
    ctx.fillRect(-14, -6, 28, 16);
    ctx.fillStyle = "#c9a227";
    ctx.fillRect(-18, -18, 36, 8);
  } else if (p.kind === "butter") {
    ctx.fillStyle = "#f7e7a2";
    ctx.fillRect(-26, -16, 52, 32);
    ctx.strokeStyle = "#e6d48a";
    ctx.strokeRect(-26, -16, 52, 32);
  } else if (p.kind === "pencil") {
    ctx.fillStyle = "#f0c14a";
    ctx.fillRect(-40, -6, 70, 12);
    ctx.fillStyle = "#f4efe6";
    ctx.fillRect(30, -6, 10, 12);
    ctx.fillStyle = "#e07a5f";
    ctx.beginPath();
    ctx.moveTo(40, -6);
    ctx.lineTo(54, 0);
    ctx.lineTo(40, 6);
    ctx.fill();
    ctx.fillStyle = "#2a241c";
    ctx.fillRect(-46, -6, 8, 12);
  } else if (p.kind === "book") {
    ctx.fillStyle = "#2f6fed";
    ctx.fillRect(-40, -28, 80, 56);
    ctx.fillStyle = "#f4efe6";
    ctx.fillRect(-34, -22, 68, 44);
    ctx.fillStyle = "#2f6fed";
    ctx.fillRect(-6, -22, 8, 44);
  } else if (p.kind === "plant") {
    ctx.fillStyle = "#c46a3a";
    ctx.fillRect(-16, 4, 32, 26);
    ctx.fillStyle = "#2f8f55";
    ctx.beginPath();
    ctx.ellipse(0, -8, 26, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(-16, -2, 14, 12, -0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(16, 0, 14, 12, 0.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function drawCurb(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save();
  ctx.translate(x, y);
  const w = r * 1.7;
  const h = r * 1.15;
  ctx.fillStyle = "rgba(40, 22, 10, 0.28)";
  ctx.beginPath();
  ctx.ellipse(0, h * 0.42, w * 0.62, h * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#d8b07a";
  ctx.fillRect(-w / 2, -h * 0.55, w, h * 0.5);
  ctx.fillStyle = "#6b3e1c";
  ctx.fillRect(-w / 2, -h * 0.08, w, h * 0.55);
  ctx.restore();
}

const bodyCache = new Map<string, HTMLCanvasElement>();
const nameCache = new Map<string, HTMLCanvasElement>();

function bodySprite(car: Racer): HTMLCanvasElement {
  const key = `${car.color}|${car.dark}|${car.glass}`;
  const hit = bodyCache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 44;
  c.height = 56;
  const g = c.getContext("2d");
  if (!g) return c;
  g.translate(22, 30);
  g.fillStyle = car.dark;
  roundRectPath(g, -11, -16, 22, 36, 7);
  g.fill();
  g.fillStyle = car.color;
  roundRectPath(g, -10, -18, 20, 34, 7);
  g.fill();
  g.fillStyle = car.glass;
  g.fillRect(-7, -8, 14, 10);
  g.fillStyle = "#2a241c";
  g.beginPath();
  g.arc(0, -1, 3.2, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#f7e27a";
  g.fillRect(-8, -18, 5, 3);
  g.fillRect(3, -18, 5, 3);
  bodyCache.set(key, c);
  return c;
}

function nameSprite(name: string): HTMLCanvasElement {
  const hit = nameCache.get(name);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 22;
  const g = c.getContext("2d");
  if (!g) return c;
  g.font = "700 13px Nunito, sans-serif";
  g.textAlign = "center";
  g.lineWidth = 3;
  g.strokeStyle = "rgba(28,19,14,0.8)";
  g.fillStyle = "#f4ecdf";
  g.strokeText(name, 64, 15);
  g.fillText(name, 64, 15);
  nameCache.set(name, c);
  return c;
}

function drawCar(ctx: CanvasRenderingContext2D, car: Racer, now: number): void {
  const falling = car.fall > 0;
  const hop = !falling && car.air > 0 ? 16 : 0;
  const drop = falling ? 0.18 + 0.97 * (car.fall / 0.85) : 1;
  ctx.save();
  ctx.translate(car.x, car.y + 8 + hop);
  ctx.fillStyle = "rgba(40, 22, 10, 0.28)";
  ctx.beginPath();
  ctx.ellipse(0, 0, (16 + hop * 0.35) * drop, (10 + hop * 0.2) * drop, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(car.x, car.y - hop);
  ctx.rotate(-car.yaw);
  if (falling) ctx.rotate(car.fall * 9);
  if (hop > 0) ctx.scale(1.08, 1.08);
  ctx.scale(drop, drop);
  if (car.boost > 0) {
    ctx.fillStyle = "rgba(240, 193, 74, 0.85)";
    ctx.beginPath();
    ctx.ellipse(0, 18, 8, 16 + Math.sin(now * 0.04) * 4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  const wheels: ReadonlyArray<readonly [number, number, boolean]> = [
    [-12, -11, true],
    [12, -11, true],
    [-12, 11, false],
    [12, 11, false],
  ];
  for (const [wx, wy, front] of wheels) {
    ctx.save();
    ctx.translate(wx, wy);
    if (front) ctx.rotate(-car.wheel * 0.65);
    ctx.fillStyle = "#1c140f";
    ctx.fillRect(-3.1, -6.2, 6.2, 12.4);
    ctx.fillStyle = "#5c4636";
    ctx.fillRect(-1.2, -2.1, 2.4, 4.2);
    ctx.restore();
  }
  ctx.drawImage(bodySprite(car), -22, -30);
  ctx.restore();

  if (!falling) {
    ctx.drawImage(nameSprite(car.name), car.x - 64, car.y - 44 - hop);
  }
}

export type DrawOpts = {
  track: Track;
  cars: Racer[];
  focus: { x: number; y: number; yaw: number; speed: number };
  width: number;
  height: number;
  shake: number;
  now: number;
  skids: { x: number; y: number; life: number }[];
};

type Follow = { x: number; y: number; at: number; id: string };
let follow: Follow | null = null;
const drawOrder: Racer[] = [];

type Bake = { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number; key: string };
let sceneBake: Bake | null = null;
let miniBake: { key: string; canvas: HTMLCanvasElement } | null = null;

function trackKey(track: Track): string {
  const p = track.poly.pts[0];
  return `${track.id}:${track.poly.pts.length}:${Math.round(track.table.w)}:${Math.round(track.table.h)}:${track.solids.length}:${track.props.length}:${track.jumps.length}:${track.boosts.length}:${Math.round(p?.x ?? 0)}:${Math.round(p?.y ?? 0)}`;
}

function drawStatic(ctx: CanvasRenderingContext2D, track: Track): void {
  const table = track.table;
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  roundRectPath(ctx, table.x + 10, table.y + 14, table.w, table.h, table.r);
  ctx.fill();
  roundRectPath(ctx, table.x, table.y, table.w, table.h, table.r);
  ctx.fillStyle = "#c4843c";
  ctx.fill();
  ctx.save();
  roundRectPath(ctx, table.x, table.y, table.w, table.h, table.r);
  ctx.clip();
  ctx.drawImage(woodTexture(track), table.x, table.y, table.w, table.h);
  ctx.restore();

  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(90, 52, 24, 0.28)";
  ctx.lineWidth = track.pathWidth;
  ctx.beginPath();
  const pts = track.poly.pts;
  if (pts[0]) ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
  ctx.closePath();
  ctx.stroke();

  drawChasms(ctx, track);

  const g0 = track.gates[0];
  if (g0) {
    const cells = 8;
    const nx = g0.by - g0.ay;
    const ny = -(g0.bx - g0.ax);
    const len = Math.hypot(nx, ny) || 1;
    const ux = (nx / len) * 14;
    const uy = (ny / len) * 14;
    for (let i = 0; i < cells; i++) {
      const t0 = i / cells;
      const t1 = (i + 1) / cells;
      ctx.fillStyle = i % 2 === 0 ? "#f4ecdf" : "#1c130e";
      ctx.beginPath();
      ctx.moveTo(g0.ax + (g0.bx - g0.ax) * t0, g0.ay + (g0.by - g0.ay) * t0);
      ctx.lineTo(g0.ax + (g0.bx - g0.ax) * t1, g0.ay + (g0.by - g0.ay) * t1);
      ctx.lineTo(g0.ax + (g0.bx - g0.ax) * t1 + ux, g0.ay + (g0.by - g0.ay) * t1 + uy);
      ctx.lineTo(g0.ax + (g0.bx - g0.ax) * t0 + ux, g0.ay + (g0.by - g0.ay) * t0 + uy);
      ctx.fill();
    }
  }

  for (const pad of track.boosts) {
    ctx.fillStyle = "rgba(240, 193, 74, 0.9)";
    ctx.beginPath();
    ctx.arc(pad.x, pad.y, pad.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff7df";
    ctx.fillRect(pad.x - 3, pad.y - 8, 6, 16);
  }

  for (const solid of track.solids) {
    if (solid.kind === "aabb") {
      ctx.fillStyle = "rgba(244, 236, 223, 0.18)";
      ctx.fillRect(solid.x - solid.w / 2, solid.y - solid.h / 2, solid.w, solid.h);
    }
  }
  for (const prop of track.props) drawProp(ctx, prop);
  for (const solid of track.solids) {
    if (solid.kind === "circle") drawCurb(ctx, solid.x, solid.y, solid.r);
  }
}

function ensureScene(track: Track): Bake {
  const key = trackKey(track);
  if (sceneBake?.key === key) return sceneBake;
  const table = track.table;
  const pad = 48;
  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(table.w, table.h));
  const worldW = table.w + pad * 2;
  const worldH = table.h + pad * 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(worldW * scale));
  canvas.height = Math.max(1, Math.ceil(worldH * scale));
  const g = canvas.getContext("2d");
  if (g) {
    g.setTransform(scale, 0, 0, scale, -(table.x - pad) * scale, -(table.y - pad) * scale);
    drawStatic(g, track);
  }
  sceneBake = { canvas, x: table.x - pad, y: table.y - pad, w: worldW, h: worldH, key };
  miniBake = null;
  return sceneBake;
}

function ensureMini(track: Track, key: string): HTMLCanvasElement {
  if (miniBake?.key === key) return miniBake.canvas;
  const canvas = document.createElement("canvas");
  canvas.width = 110;
  canvas.height = 110;
  const g = canvas.getContext("2d");
  if (g) {
    const map = 110;
    const sx = map / track.table.w;
    const sy = map / track.table.h;
    const s = Math.min(sx, sy) * 0.82;
    const ox = map / 2 - (track.table.x + track.table.w / 2) * s;
    const oy = map / 2 - (track.table.y + track.table.h / 2) * s;
    const pts = track.poly.pts;
    g.strokeStyle = "rgba(244,236,223,0.7)";
    g.lineWidth = 2;
    g.lineJoin = "round";
    g.beginPath();
    if (pts[0]) g.moveTo(ox + pts[0].x * s, oy + pts[0].y * s);
    for (let i = 1; i < pts.length; i++) g.lineTo(ox + pts[i]!.x * s, oy + pts[i]!.y * s);
    g.closePath();
    g.stroke();
  }
  miniBake = { key, canvas };
  return canvas;
}

export function drawWorld(ctx: CanvasRenderingContext2D, opts: DrawOpts): void {
  const { track, cars, focus, width, height, shake, now, skids } = opts;
  const viewH = 820;
  const zoom = height / viewH;
  const aim = forward(focus.yaw);
  const lead = 58 + Math.min(22, Math.abs(focus.speed) * 0.04);
  const wantX = focus.x + aim.x * lead;
  const wantY = focus.y + aim.y * lead;
  if (!follow || follow.id !== track.id || Math.hypot(wantX - follow.x, wantY - follow.y) > 460) {
    follow = { x: wantX, y: wantY, at: now, id: track.id };
  } else {
    const dt = Math.min(0.05, Math.max(0.001, (now - follow.at) / 1000));
    follow.at = now;
    const k = 1 - Math.exp(-16 * dt);
    follow.x += (wantX - follow.x) * k;
    follow.y += (wantY - follow.y) * k;
  }
  const rumble = shake > 0.12 ? shake - 0.12 : 0;
  const tx = follow.x + Math.sin(now * 0.014) * rumble * 4;
  const ty = follow.y + Math.cos(now * 0.017) * rumble * 3;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = "#140e0a";
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(zoom, zoom);
  ctx.translate(-tx, -ty);

  const baked = ensureScene(track);
  ctx.drawImage(baked.canvas, baked.x, baked.y, baked.w, baked.h);

  if (skids.length > 0) {
    ctx.fillStyle = "rgba(40, 24, 12, 0.55)";
    for (let i = 0; i < skids.length; i++) {
      const sk = skids[i]!;
      if (sk.life < 0.12) continue;
      ctx.globalAlpha = sk.life;
      ctx.fillRect(sk.x - 2, sk.y - 2, 4, 4);
    }
    ctx.globalAlpha = 1;
  }

  drawOrder.length = 0;
  for (let i = 0; i < cars.length; i++) drawOrder.push(cars[i]!);
  drawOrder.sort((a, b) => a.y - b.y);
  for (let i = 0; i < drawOrder.length; i++) drawCar(ctx, drawOrder[i]!, now);

  ctx.restore();

  const map = 118;
  const mx = width - map - 16;
  const my = 16;
  ctx.fillStyle = "rgba(28, 19, 14, 0.72)";
  roundRectPath(ctx, mx, my, map, map, 12);
  ctx.fill();
  const key = sceneBake?.key ?? track.id;
  const mini = ensureMini(track, key);
  const sx = map / track.table.w;
  const sy = map / track.table.h;
  const s = Math.min(sx, sy) * 0.82;
  const ox = mx + map / 2 - (track.table.x + track.table.w / 2) * s;
  const oy = my + map / 2 - (track.table.y + track.table.h / 2) * s;
  ctx.drawImage(mini, mx + 4, my + 4, map - 8, map - 8);
  const me = focusId(cars, focus);
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i]!;
    ctx.fillStyle = car.color;
    ctx.fillRect(ox + car.x * s - 2, oy + car.y * s - 2, car.id === me ? 5 : 3.5, car.id === me ? 5 : 3.5);
  }
}

function drawChasms(ctx: CanvasRenderingContext2D, track: Track): void {
  const seen = new Set<string>();
  for (const j of track.jumps) {
    const len = Math.min(j.cut * 2, Math.hypot(track.table.w, track.table.h) + 520);
    const flip = j.nx < 0 || (Math.abs(j.nx) < 0.01 && j.ny < 0);
    const nx = flip ? -j.nx : j.nx;
    const ny = flip ? -j.ny : j.ny;
    const key = `${nx.toFixed(2)}:${ny.toFixed(2)}:${Math.round(j.x * nx + j.y * ny)}`;
    ctx.save();
    ctx.translate(j.x, j.y);
    ctx.rotate(Math.atan2(j.ny, j.nx));
    if (!seen.has(key)) {
      seen.add(key);
      ctx.fillStyle = "#140e0a";
      ctx.fillRect(-j.span / 2, -len / 2, j.span, len);
      ctx.fillStyle = "#4a2a16";
      ctx.fillRect(-j.span / 2 - 16, -len / 2, 16, len);
      ctx.fillRect(j.span / 2, -len / 2, 16, len);
      ctx.fillStyle = track.wood[0];
      ctx.fillRect(-j.span / 2 - 16, -len / 2, 6, len);
      ctx.fillRect(j.span / 2 + 10, -len / 2, 6, len);
    }
    const lip = -j.span / 2;
    const half = j.rampHalf;
    const nose = half * 0.78;
    ctx.fillStyle = "#8a5a28";
    ctx.beginPath();
    ctx.moveTo(lip - j.rampLen, -half - 4);
    ctx.lineTo(lip + 2, -nose - 3);
    ctx.lineTo(lip + 2, nose + 3);
    ctx.lineTo(lip - j.rampLen, half + 4);
    ctx.fill();
    ctx.fillStyle = "#f3d7a2";
    ctx.beginPath();
    ctx.moveTo(lip - j.rampLen + 6, -half);
    ctx.lineTo(lip - 2, -nose);
    ctx.lineTo(lip - 2, nose);
    ctx.lineTo(lip - j.rampLen + 6, half);
    ctx.fill();
    ctx.fillStyle = "#fff6df";
    ctx.fillRect(lip - 8, -nose, 8, nose * 2);
    ctx.fillStyle = "#e23b2b";
    for (const back of [18, 40]) {
      ctx.beginPath();
      ctx.moveTo(lip - back, -half * 0.45);
      ctx.lineTo(lip - back + 12, 0);
      ctx.lineTo(lip - back, half * 0.45);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}

function focusId(cars: Racer[], focus: { x: number; y: number }): string {
  let best = cars[0]?.id ?? "";
  let d = Infinity;
  for (const c of cars) {
    const dd = (c.x - focus.x) ** 2 + (c.y - focus.y) ** 2;
    if (dd < d) {
      d = dd;
      best = c.id;
    }
  }
  return best;
}

export function carRadius(): number {
  return CAR_R;
}
