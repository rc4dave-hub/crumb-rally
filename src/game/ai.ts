import { clamp, forward, pointAt, projectS, rightOf } from "./geom";
import { jumpAlong } from "./tracks";
import type { Input, Racer, Track } from "./types";

function hash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export function botInput(track: Track, car: Racer, time: number): Input {
  if (car.fall > 0 || car.finished) return { throttle: 0, steer: 0, brake: 0 };
  const personality = hash(car.id);
  const look = 86 + Math.min(110, Math.abs(car.speed) * 0.22) + personality * 24;
  const s = projectS(track.poly, car.x, car.y);
  const aim = pointAt(track.poly, s + look);
  const r = rightOf(car.yaw);
  const f = forward(car.yaw);
  const dx = aim.x - car.x;
  const dy = aim.y - car.y;
  const localRight = dx * r.x + dy * r.y;
  const localFwd = dx * f.x + dy * f.y;
  let steer = clamp(-localRight / (70 + localFwd * 0.02), -1, 1);
  const wobble = Math.sin(time * (1.4 + personality * 2.2) + personality * 12) * (0.08 + personality * 0.12);
  steer = clamp(steer + wobble, -1, 1);
  const sharp = Math.abs(steer);
  let throttle = sharp > 0.82 ? 0.35 : sharp > 0.55 ? 0.7 : 1;
  let brake = sharp > 0.9 && car.speed > 260 ? 1 : 0;
  for (const j of track.jumps) {
    let ahead = j.s0 - s;
    if (ahead < -80) ahead += track.poly.total;
    if (ahead > -30 && ahead < 260) {
      throttle = 1;
      brake = 0;
      steer = clamp(steer * 0.2, -0.2, 0.2);
      break;
    }
    if (Math.abs(jumpAlong(j, car.x, car.y)) < j.span / 2 + 20) {
      throttle = 1;
      brake = 0;
      steer *= 0.25;
      break;
    }
  }
  return { throttle, steer, brake };
}
