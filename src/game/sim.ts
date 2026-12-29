import { forward, insideRoundRect, pointAt, projectS, rightOf, segmentsIntersect, sideOf } from "./geom";
import { CAR_R, LAPS, PAINTS, type Input, type Jump, type Paint, type Race, type Racer, type SnapCar, type Track } from "./types";
import { TRACKS, jumpAlong } from "./tracks";

const ACCEL = 520;
const MAX_SPEED = 430;
const BOOST_MAX = 620;
const TURN = 3.35;
const REVERSE_RATE = (MAX_SPEED * 2) / 0.5;
const MIN_JUMP = 220;

const originX: number[] = [];
const originY: number[] = [];
const originFall: number[] = [];

export function paintOf(p: Paint): Pick<Racer, "color" | "dark" | "glass"> {
  return { color: p.body, dark: p.dark, glass: p.glass };
}

export function gridPose(track: Track, index: number): { x: number; y: number; yaw: number } {
  const row = Math.floor(index / 3);
  const col = index % 3;
  const back = 78 + row * 64;
  const lateral = (col - 1) * 56;
  const p = pointAt(track.poly, track.anchor - back);
  return {
    x: p.x - p.ty * lateral,
    y: p.y + p.tx * lateral,
    yaw: p.yaw,
  };
}

export function makeRacer(opts: {
  id: string;
  name: string;
  color: string;
  dark: string;
  glass: string;
  bot: boolean;
}): Racer {
  return {
    id: opts.id,
    name: opts.name,
    color: opts.color,
    dark: opts.dark,
    glass: opts.glass,
    bot: opts.bot,
    x: 0,
    y: 0,
    yaw: 0,
    speed: 0,
    slide: 0,
    wheel: 0,
    along: -1,
    lap: 0,
    nextCp: 1,
    lastGate: 0,
    finished: false,
    finishTime: 0,
    fall: 0,
    air: 0,
    boost: 0,
    boostCd: 0,
    invuln: 0,
    wrong: 0,
    place: 1,
    lapStart: 0,
    lastLap: 0,
    bestLap: 0,
  };
}

export function placeGrid(race: Race): void {
  race.cars.forEach((car, i) => {
    const p = gridPose(race.track, i);
    car.x = p.x;
    car.y = p.y;
    car.yaw = p.yaw;
    car.speed = 0;
    car.slide = 0;
  });
}

export function createRace(track: Track, entrants: Array<Parameters<typeof makeRacer>[0]>): Race {
  const race: Race = { track, cars: [], time: 0, phase: "grid", shake: 0, fx: [] };
  for (const e of entrants) race.cars.push(makeRacer(e));
  placeGrid(race);
  return race;
}

export function startRace(race: Race): void {
  race.phase = "racing";
  race.time = 0;
  for (const car of race.cars) car.lapStart = 0;
}

function respawn(race: Race, car: Racer): void {
  const gateIndex = car.lastGate;
  let dist = (race.track.poly.total * gateIndex) / race.track.gates.length + 36;
  let p = pointAt(race.track.poly, dist);
  for (let n = 0; n < 8; n++) {
    const blocked = race.track.jumps.some((j) => {
      const along = Math.abs(jumpAlong(j, p.x, p.y));
      const lat = Math.abs((p.x - j.x) * j.px + (p.y - j.y) * j.py);
      return along < j.span / 2 + 30 && lat < j.cut + 20;
    });
    if (!blocked) break;
    dist += 80;
    p = pointAt(race.track.poly, dist);
  }
  car.x = p.x;
  car.y = p.y;
  car.yaw = p.yaw;
  car.speed = 140;
  car.slide = 0;
  car.wheel = 0;
  car.along = -1;
  car.fall = 0;
  car.air = 0;
  car.invuln = 0.7;
  car.wrong = 0;
}

function onRamp(j: Jump, x: number, y: number): boolean {
  const along = jumpAlong(j, x, y);
  const lat = Math.abs((x - j.x) * j.px + (y - j.y) * j.py);
  const lip = -j.span / 2;
  return along >= lip - j.rampLen && along <= lip + 10 && lat <= j.rampHalf;
}

function dropOff(race: Race, car: Racer): void {
  car.fall = 0.85;
  car.speed = 0;
  car.slide = 0;
  car.air = 0;
  if (race.time > 1.1) race.shake = Math.min(0.6, race.shake + 0.22);
}

function overGap(race: Race, x: number, y: number): boolean {
  return race.track.jumps.some((j) => {
    const along = Math.abs(jumpAlong(j, x, y));
    const lat = Math.abs((x - j.x) * j.px + (y - j.y) * j.py);
    return along < j.span / 2 && lat < j.cut;
  });
}

function settleSurface(race: Race, car: Racer, prevX: number, prevY: number, dt: number): void {
  if (car.fall > 0) return;
  const track = race.track;
  let launched = false;
  for (const j of track.jumps) {
    const a0 = jumpAlong(j, prevX, prevY);
    const a1 = jumpAlong(j, car.x, car.y);
    const lip = -j.span / 2;
    if (a0 < lip - 1 && a1 >= lip - 6 && car.speed >= MIN_JUMP) {
      if (onRamp(j, prevX, prevY) || onRamp(j, car.x, car.y)) {
        car.air = j.span / Math.max(car.speed, 260) + 0.36;
        launched = true;
      }
    }
  }
  if (launched) return;
  const gap = overGap(race, car.x, car.y);
  const onTable = insideRoundRect(car.x, car.y, track.table, CAR_R * 0.2);
  if (gap) {
    if (car.air > 0) {
      let lat = Infinity;
      for (const j of track.jumps) {
        if (Math.abs(jumpAlong(j, car.x, car.y)) >= j.span / 2) continue;
        lat = Math.min(lat, Math.abs((car.x - j.x) * j.px + (car.y - j.y) * j.py));
      }
      if (lat > track.pathWidth * 0.72) {
        dropOff(race, car);
        return;
      }
      car.air = Math.max(0, car.air - dt);
      if (car.air === 0) dropOff(race, car);
      return;
    }
    dropOff(race, car);
    return;
  }
  if (car.air > 0 && onTable) car.air = 0;
  if (!onTable) dropOff(race, car);
}

function bodyVelocity(car: Racer): { x: number; y: number } {
  const f = forward(car.yaw);
  const r = rightOf(car.yaw);
  return { x: f.x * car.speed + r.x * car.slide, y: f.y * car.speed + r.y * car.slide };
}

function bounce(car: Racer, nx: number, ny: number): void {
  const f = forward(car.yaw);
  const r = rightOf(car.yaw);
  let vx = f.x * car.speed + r.x * car.slide;
  let vy = f.y * car.speed + r.y * car.slide;
  const vn = vx * nx + vy * ny;
  if (vn >= 0) return;
  vx -= 1.45 * vn * nx;
  vy -= 1.45 * vn * ny;
  car.speed = vx * f.x + vy * f.y;
  car.slide = Math.max(-180, Math.min(180, vx * r.x + vy * r.y));
  car.speed *= 0.9;
}

function impact(car: Racer, nx: number, ny: number): number {
  const f = forward(car.yaw);
  const r = rightOf(car.yaw);
  const vx = f.x * car.speed + r.x * car.slide;
  const vy = f.y * car.speed + r.y * car.slide;
  const vn = vx * nx + vy * ny;
  if (vn >= -90) {
    if (vn < 0) {
      const wx = vx - vn * nx;
      const wy = vy - vn * ny;
      car.speed = wx * f.x + wy * f.y;
      car.slide = Math.max(-180, Math.min(180, wx * r.x + wy * r.y));
    }
    return 0;
  }
  bounce(car, nx, ny);
  return -vn;
}

function collideCircle(car: Racer, x: number, y: number, rad: number): number {
  const dx = car.x - x;
  const dy = car.y - y;
  const dist = Math.hypot(dx, dy) || 0.0001;
  const min = CAR_R + rad;
  if (dist >= min) return 0;
  const nx = dx / dist;
  const ny = dy / dist;
  const pen = min - dist;
  car.x += nx * pen;
  car.y += ny * pen;
  return impact(car, nx, ny);
}

function collideAabb(car: Racer, cx: number, cy: number, w: number, h: number): number {
  const left = cx - w / 2;
  const right = cx + w / 2;
  const top = cy - h / 2;
  const bot = cy + h / 2;
  const qx = Math.max(left, Math.min(car.x, right));
  const qy = Math.max(top, Math.min(car.y, bot));
  let dx = car.x - qx;
  let dy = car.y - qy;
  const inside = dx === 0 && dy === 0;
  if (inside) {
    const dl = Math.abs(car.x - left);
    const dr = Math.abs(right - car.x);
    const dt = Math.abs(car.y - top);
    const db = Math.abs(bot - car.y);
    const m = Math.min(dl, dr, dt, db);
    if (m === dl) dx = -1;
    else if (m === dr) dx = 1;
    else if (m === dt) dy = -1;
    else dy = 1;
  }
  const dist = Math.hypot(dx, dy) || 0.0001;
  if (!inside && dist >= CAR_R) return 0;
  const nx = dx / dist;
  const ny = dy / dist;
  const pen = inside ? CAR_R : CAR_R - dist;
  car.x += nx * pen;
  car.y += ny * pen;
  return impact(car, nx, ny);
}

function awardGate(race: Race, car: Racer): void {
  const passed = car.nextCp;
  car.lastGate = passed;
  car.nextCp = (passed + 1) % race.track.gates.length;
  if (passed === 0) {
    car.lap += 1;
    car.lastLap = race.time - car.lapStart;
    if (car.bestLap === 0 || car.lastLap < car.bestLap) car.bestLap = car.lastLap;
    car.lapStart = race.time;
    if (car.lap >= LAPS) {
      car.finished = true;
      car.finishTime = race.time;
    }
  }
}

function wrappedForward(from: number, to: number, total: number): number {
  let d = to - from;
  if (d > total * 0.5) d -= total;
  if (d < -total * 0.5) d += total;
  return d;
}

function passGates(race: Race, car: Racer, x0: number, y0: number): void {
  const gates = race.track.gates;
  const n = gates.length;
  if (n === 0) return;
  const poly = race.track.poly;
  const total = poly.total || 1;
  const spacing = total / n;
  const corridor = race.track.pathWidth * 0.75;
  const s1 = projectS(poly, car.x, car.y);
  const q = pointAt(poly, s1);
  const onRoad = Math.hypot(car.x - q.x, car.y - q.y) <= corridor;
  if (onRoad) {
    if (car.along < 0) car.along = s1;
    else {
      const moved = wrappedForward(car.along, s1, total);
      if (moved <= spacing * 1.35 && moved >= -80) car.along = s1;
    }
  }
  for (let guard = 0; guard < n; guard++) {
    if (car.finished || car.fall > 0) return;
    const g = gates[car.nextCp];
    if (!g) return;
    const line =
      Math.hypot(car.x - x0, car.y - y0) < spacing * 0.8 &&
      segmentsIntersect(x0, y0, car.x, car.y, g.ax, g.ay, g.bx, g.by) &&
      sideOf(g, x0, y0) < 0 &&
      sideOf(g, car.x, car.y) >= 0;
    const last = car.nextCp === 0 ? n - 1 : car.nextCp - 1;
    let ahead = (car.along < 0 ? s1 : car.along) - spacing * last;
    ahead = ((ahead % total) + total) % total;
    const caughtUp = onRoad && car.along >= 0 && ahead >= spacing - 8 && ahead < total * 0.45;
    if (!line && !caughtUp) return;
    awardGate(race, car);
  }
}

function sweepCar(race: Race, id: string, x: number, y: number): void {
  const car = race.cars.find((c) => c.id === id);
  if (!car) return;
  const x0 = car.x;
  const y0 = car.y;
  car.x = x;
  car.y = y;
  passGates(race, car, x0, y0);
}

function scoreOf(car: Racer, race: Race): number {
  if (car.finished) return 1e6 - car.finishTime;
  const poly = race.track.poly;
  const n = race.track.gates.length || 1;
  const spacing = poly.total / n;
  const s = projectS(poly, car.x, car.y);
  const q = pointAt(poly, s);
  const lateral = Math.hypot(car.x - q.x, car.y - q.y);
  const last = car.nextCp === 0 ? n - 1 : car.nextCp - 1;
  let delta = s - spacing * last;
  delta = ((delta % poly.total) + poly.total) % poly.total;
  if (delta > spacing) delta = spacing * 0.98;
  if (lateral > race.track.pathWidth * 0.85) delta = Math.min(delta, spacing * 0.2);
  return car.lap * poly.total + last * spacing + delta;
}

function updatePlaces(race: Race): void {
  const ranked = [...race.cars].sort((a, b) => scoreOf(b, race) - scoreOf(a, race));
  ranked.forEach((car, i) => {
    car.place = i + 1;
  });
}

function tickCar(race: Race, car: Racer, dt: number, input: Input): { ox: number; oy: number; ofall: number } {
  const ox = car.x;
  const oy = car.y;
  const ofall = car.fall;
  if (car.boost > 0) car.boost = Math.max(0, car.boost - dt);
  if (car.boostCd > 0) car.boostCd = Math.max(0, car.boostCd - dt);
  if (car.invuln > 0) car.invuln = Math.max(0, car.invuln - dt);

  if (car.fall > 0) {
    car.fall = Math.max(0, car.fall - dt);
    car.speed = 0;
    car.slide = 0;
    if (car.fall === 0) respawn(race, car);
    return { ox, oy, ofall };
  }

  const steerTarget = car.finished ? 0 : input.steer;
  car.wheel += (steerTarget - car.wheel) * Math.min(1, dt * 14);
  const reversing = (input.reverse ?? 0) > 0.5 && !car.finished;
  const braking = input.brake > 0.5 && !car.finished && !reversing;
  const maxV = car.boost > 0 ? BOOST_MAX : MAX_SPEED;
  if (car.finished) {
    car.speed *= Math.exp(-1.4 * dt);
  } else if (reversing) {
    car.speed -= REVERSE_RATE * dt;
  } else if (braking) {
    car.speed *= Math.exp(-3.4 * dt);
  } else if (input.throttle > 0.2) {
    const rate = car.speed < 0 ? REVERSE_RATE : ACCEL;
    car.speed += rate * input.throttle * dt;
  } else {
    car.speed *= Math.exp(-1.1 * dt);
  }
  if (car.speed > maxV) car.speed = maxV;
  if (car.speed < -MAX_SPEED) car.speed = -MAX_SPEED;

  const sp = Math.min(1, Math.abs(car.speed) / 210);
  const reverse = car.speed < -8 ? -1 : 1;
  if (!car.finished) car.yaw += input.steer * TURN * sp * reverse * dt;

  const grip = car.air > 0 ? 0.85 : reversing || braking ? 1.3 : car.boost > 0 ? 2.4 : 5.5;
  car.slide += input.steer * Math.abs(car.speed) * 0.42 * dt;
  car.slide *= Math.exp(-grip * dt);
  car.slide = Math.max(-170, Math.min(170, car.slide));

  const f = forward(car.yaw);
  const r = rightOf(car.yaw);
  car.x += (f.x * car.speed + r.x * car.slide) * dt;
  car.y += (f.y * car.speed + r.y * car.slide) * dt;

  if (!car.finished && car.boostCd === 0) {
    for (const pad of race.track.boosts) {
      const dx = car.x - pad.x;
      const dy = car.y - pad.y;
      const reach = pad.r + CAR_R;
      if (dx * dx + dy * dy < reach * reach) {
        car.boost = 1.05;
        car.boostCd = 2.2;
        break;
      }
    }
  }

  let hit = 0;
  if (car.air <= 0) {
    for (const solid of race.track.solids) {
      if (solid.kind === "circle") {
        const dx = car.x - solid.x;
        const dy = car.y - solid.y;
        const reach = CAR_R + solid.r + 4;
        if (dx * dx + dy * dy > reach * reach) continue;
        hit = Math.max(hit, collideCircle(car, solid.x, solid.y, solid.r));
      } else {
        if (Math.abs(car.x - solid.x) > solid.w / 2 + CAR_R + 4) continue;
        if (Math.abs(car.y - solid.y) > solid.h / 2 + CAR_R + 4) continue;
        hit = Math.max(hit, collideAabb(car, solid.x, solid.y, solid.w, solid.h));
      }
    }
  }
  if (hit > 90 && race.time > 1.1) race.shake = Math.min(0.4, race.shake + 0.08);

  if (!car.finished && Math.abs(car.speed) > 50) {
    const s = projectS(race.track.poly, car.x, car.y);
    const tan = pointAt(race.track.poly, s);
    const vel = forward(car.yaw);
    if (vel.x * tan.tx + vel.y * tan.ty < -0.25 && car.speed > 0) car.wrong = Math.min(2, car.wrong + dt);
    else car.wrong = Math.max(0, car.wrong - dt * 2);
  } else car.wrong = Math.max(0, car.wrong - dt * 2);
  return { ox, oy, ofall };
}

/** Guest-side prediction for one car. Laps stay with the host. */
export function driveCar(race: Race, car: Racer, dt: number, input: Input): void {
  const origin = tickCar(race, car, dt, input);
  if (car.fall > 0) return;
  settleSurface(race, car, origin.ox, origin.oy, dt);
}

export function stepRace(race: Race, dt: number, inputs: Record<string, Input>): void {
  race.shake *= Math.exp(-8 * dt);
  if (race.phase !== "racing") return;
  race.time += dt;

  for (let i = 0; i < race.cars.length; i++) {
    const car = race.cars[i]!;
    const input = inputs[car.id] ?? { throttle: 1, steer: 0, brake: 0 };
    const origin = tickCar(race, car, dt, input);
    originX[i] = origin.ox;
    originY[i] = origin.oy;
    originFall[i] = origin.ofall;
  }

  for (let i = 0; i < race.cars.length; i++) {
    const a = race.cars[i]!;
    if (a.fall > 0 || a.invuln > 0) continue;
    for (let j = i + 1; j < race.cars.length; j++) {
      const b = race.cars[j]!;
      if (b.fall > 0 || b.invuln > 0) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const min = CAR_R * 2;
      if (dx * dx + dy * dy >= min * min) continue;
      const dist = Math.hypot(dx, dy) || 0.0001;
      const nx = dx / dist;
      const ny = dy / dist;
      const pen = min - dist;
      const va = bodyVelocity(a);
      const vb = bodyVelocity(b);
      const closing = (va.x - vb.x) * nx + (va.y - vb.y) * ny;
      const corr = Math.max(0, pen - 0.35);
      a.x -= nx * corr * 0.5;
      a.y -= ny * corr * 0.5;
      b.x += nx * corr * 0.5;
      b.y += ny * corr * 0.5;
      if (closing > 70 && race.time > 0.85) {
        bounce(a, -nx, -ny);
        bounce(b, nx, ny);
        if (closing > 160) race.shake = Math.min(0.4, race.shake + Math.min(0.12, closing / 2400));
      }
    }
  }

  for (let i = 0; i < race.cars.length; i++) {
    const car = race.cars[i]!;
    if (car.fall > 0) continue;
    settleSurface(race, car, originX[i]!, originY[i]!, dt);
  }
  for (let i = 0; i < race.cars.length; i++) {
    const car = race.cars[i]!;
    if (car.fall > 0 || originFall[i]! > 0) continue;
    passGates(race, car, originX[i]!, originY[i]!);
  }

  updatePlaces(race);
  const humans = race.cars.filter((c) => !c.bot);
  const pool = humans.length > 0 ? humans : race.cars;
  if (race.phase === "racing" && pool.every((c) => c.finished)) race.phase = "done";
}

export function snapshotCars(race: Race): SnapCar[] {
  return race.cars.map((c) => ({
    id: c.id,
    x: Math.round(c.x * 10) / 10,
    y: Math.round(c.y * 10) / 10,
    yaw: Math.round(c.yaw * 1000) / 1000,
    speed: Math.round(c.speed * 10) / 10,
    lap: c.lap,
    next: c.nextCp,
    fin: c.finished ? Math.round(c.finishTime * 100) / 100 : 0,
    fall: Math.round(c.fall * 100) / 100,
    air: Math.round(c.air * 100) / 100,
    boost: Math.round(c.boost * 100) / 100,
    place: c.place,
    wheel: Math.round(c.wheel * 100) / 100,
  }));
}

export function applySnap(
  race: Race,
  cars: SnapCar[],
  rosterColor: (id: string) => { name: string; color: string; dark: string; glass: string; bot: boolean } | null,
): void {
  const seen = new Set<string>();
  for (const s of cars) {
    seen.add(s.id);
    let car = race.cars.find((c) => c.id === s.id);
    if (!car) {
      const meta = rosterColor(s.id);
      car = makeRacer({
        id: s.id,
        name: meta?.name ?? "Racer",
        color: meta?.color ?? "#e23b2b",
        dark: meta?.dark ?? "#8f1f16",
        glass: meta?.glass ?? "#ffd8cc",
        bot: meta?.bot ?? false,
      });
      race.cars.push(car);
    }
    car.x = s.x;
    car.y = s.y;
    car.yaw = s.yaw;
    car.speed = s.speed;
    car.lap = s.lap;
    car.nextCp = s.next;
    car.finished = s.fin > 0;
    car.finishTime = s.fin;
    car.fall = s.fall;
    car.air = s.air ?? 0;
    car.boost = s.boost;
    car.place = s.place;
    if (typeof s.wheel === "number") car.wheel = s.wheel;
  }
  race.cars = race.cars.filter((c) => seen.has(c.id));
}

function lapCheck(track: Track, entrant: Parameters<typeof makeRacer>[0]): { ok: boolean; message: string } {
  const race = createRace(track, [entrant]);
  const car = race.cars[0]!;
  const g0 = track.gates[0];
  if (!g0 || !(sideOf(g0, car.x, car.y) > 0)) return { ok: false, message: `${track.id}: spawn is behind the start gate` };
  let s = projectS(track.poly, car.x, car.y);
  const distance = track.poly.total + 40;
  const steps = Math.ceil(distance / 8);
  for (let i = 0; i < steps; i++) {
    s += 8;
    const p = pointAt(track.poly, s);
    sweepCar(race, "p", p.x, p.y);
  }
  if (car.lap !== 1) return { ok: false, message: `${track.id}: full loop should be 1 lap, got ${car.lap}` };
  const early = createRace(track, [entrant]);
  const ecar = early.cars[0]!;
  const behind = pointAt(track.poly, track.poly.total - 16);
  ecar.x = behind.x;
  ecar.y = behind.y;
  ecar.nextCp = 1;
  const ahead = pointAt(track.poly, 24);
  sweepCar(early, "p", ahead.x, ahead.y);
  if (ecar.lap !== 0) return { ok: false, message: `${track.id}: crossing the finish early counted a lap` };
  return { ok: true, message: "ok" };
}

export function selfTest(): { ok: boolean; message: string } {
  const paint = PAINTS[0]!;
  const entrant = {
    id: "p",
    name: "P",
    color: paint.body,
    dark: paint.dark,
    glass: paint.glass,
    bot: false,
  };
  for (const track of TRACKS) {
    const lap = lapCheck(track, entrant);
    if (!lap.ok) return lap;
  }
  const steer = createRace(TRACKS[0]!, [entrant]);
  startRace(steer);
  const sc = steer.cars[0]!;
  sc.speed = 220;
  const y0 = sc.yaw;
  for (let i = 0; i < 18; i++) stepRace(steer, 1 / 60, { p: { throttle: 1, steer: 1, brake: 0 } });
  if (!(sc.yaw > y0 + 0.05)) return { ok: false, message: "A / steer +1 did not turn left (yaw did not rise)" };

  const road = TRACKS[0]!;
  const pack = createRace(road, [entrant, { ...entrant, id: "b", name: "B", bot: true }]);
  startRace(pack);
  const leader = pack.cars[0]!;
  const trailer = pack.cars[1]!;
  const aheadP = pointAt(road.poly, 250);
  const back = pointAt(road.poly, 190);
  leader.x = aheadP.x;
  leader.y = aheadP.y;
  leader.speed = 0;
  trailer.x = back.x;
  trailer.y = back.y;
  trailer.speed = 0;
  const hold = { throttle: 0, steer: 0, brake: 1 };
  stepRace(pack, 1 / 60, { p: hold, b: hold });
  if (leader.place !== 1) return { ok: false, message: `car ahead on the straight ranked ${leader.place}` };

  const spacing = road.poly.total / road.gates.length;
  const missed = pointAt(road.poly, spacing + 36);
  leader.x = missed.x;
  leader.y = missed.y;
  leader.nextCp = 1;
  leader.lap = 0;
  leader.finished = false;
  leader.speed = 0;
  stepRace(pack, 1 / 60, { p: hold, b: hold });
  if (leader.nextCp !== 2 || leader.lap !== 0) {
    return { ok: false, message: `missed checkpoint did not catch up (next ${leader.nextCp}, lap ${leader.lap})` };
  }
  return { ok: true, message: "ok" };
}

export function ordinal(n: number): string {
  const v = n % 100;
  const suf = ["th", "st", "nd", "rd"];
  return `${n}${suf[(v - 20) % 10] || suf[v] || suf[0]}`;
}

export function formatTime(t: number): string {
  if (!Number.isFinite(t) || t <= 0) return "0:00.00";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const whole = Math.floor(s);
  const cs = Math.floor((s - whole) * 100);
  return `${m}:${String(whole).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}
