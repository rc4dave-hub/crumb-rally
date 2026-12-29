import type { Input } from "./types";

const keys = new Set<string>();

export type ControlsProbe = {
  getYaw: () => number;
  getSpeed: () => number;
  setSteer?: (v: number) => void;
  setKeys?: (codes: string[]) => void;
};

declare global {
  interface Window {
    __controlsTest?: ControlsProbe;
    __crumbSim?: {
      sweepLap: () => { lap: number; early: number };
      steerSign: () => number;
    };
  }
}

export function releaseDrive(touch?: { steer: number; brake: boolean }, keysToo = false): void {
  if (keysToo) {
    keys.delete("KeyA");
    keys.delete("KeyD");
    keys.delete("ArrowLeft");
    keys.delete("ArrowRight");
  }
  if (touch) {
    touch.steer = 0;
    touch.brake = false;
  }
}

export function heldKeys(): ReadonlySet<string> {
  return keys;
}

export function bindKeyListeners(): () => void {
  const down = (e: KeyboardEvent) => {
    keys.add(e.code);
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
  };
  const up = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };
  const blur = () => keys.clear();
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", blur);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
  };
}

export function installProbe(getYaw: () => number, getSpeed: () => number): void {
  const qa = new URLSearchParams(window.location.search).has("qa");
  if (!import.meta.env.DEV && !qa) return;
  window.__controlsTest = {
    getYaw,
    getSpeed,
    setKeys(codes: string[]) {
      keys.clear();
      for (const c of codes) keys.add(c);
    },
    setSteer(v: number) {
      keys.delete("KeyA");
      keys.delete("KeyD");
      keys.delete("ArrowLeft");
      keys.delete("ArrowRight");
      if (v > 0.2) keys.add("KeyA");
      if (v < -0.2) keys.add("KeyD");
    },
  };
}

export function readDrive(touch: { steer: number; brake: boolean }): Input {
  let steer = touch.steer;
  if (keys.has("KeyA") || keys.has("ArrowLeft")) steer += 1;
  if (keys.has("KeyD") || keys.has("ArrowRight")) steer -= 1;
  if (steer > 1) steer = 1;
  if (steer < -1) steer = -1;
  const reverse = touch.brake || keys.has("KeyS") || keys.has("ArrowDown") || keys.has("Space");
  return { throttle: reverse ? 0 : 1, steer, brake: 0, reverse: reverse ? 1 : 0 };
}
