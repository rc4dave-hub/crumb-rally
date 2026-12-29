import type { Gate, Poly, Pt, RoundRect } from "./geom";

export type Paint = {
  id: string;
  label: string;
  body: string;
  dark: string;
  glass: string;
};

export const PAINTS: Paint[] = [
  { id: "cherry", label: "Cherry", body: "#e23b2b", dark: "#8f1f16", glass: "#ffd8cc" },
  { id: "cobalt", label: "Cobalt", body: "#2f6fed", dark: "#17367a", glass: "#d7e6ff" },
  { id: "butter", label: "Butter", body: "#f0c14a", dark: "#8a6810", glass: "#fff1c2" },
  { id: "mint", label: "Mint", body: "#2fa36a", dark: "#145536", glass: "#d4f5e4" },
  { id: "pearl", label: "Pearl", body: "#f4efe6", dark: "#8c8378", glass: "#dce8f6" },
  { id: "tangerine", label: "Tangerine", body: "#f07a2a", dark: "#8a3d0c", glass: "#ffe1c8" },
];

export const BOT_NAMES = ["Toaster", "Biscuit", "Pickle", "Marble", "Sprocket", "Jelly", "Crayon", "Noodle"];

export const LAPS = 3;
export const MAX_RACERS = 6;
export const CAR_R = 16;

export type Solid =
  | { kind: "aabb"; x: number; y: number; w: number; h: number }
  | { kind: "circle"; x: number; y: number; r: number };

export type PropKind = "mug" | "cereal" | "toast" | "pencil" | "book" | "plant" | "jam" | "butter";

export type Prop = {
  kind: PropKind;
  x: number;
  y: number;
  rot: number;
  scale: number;
};

export type BoostPad = { x: number; y: number; r: number };

export type Jump = {
  s0: number;
  s1: number;
  x: number;
  y: number;
  nx: number;
  ny: number;
  px: number;
  py: number;
  span: number;
  rampLen: number;
  rampHalf: number;
  cut: number;
};

export type Track = {
  id: string;
  name: string;
  blurb: string;
  table: RoundRect;
  poly: Poly;
  gates: Gate[];
  pathWidth: number;
  solids: Solid[];
  props: Prop[];
  boosts: BoostPad[];
  jumps: Jump[];
  anchor: number;
  wood: [string, string, string];
};

export type Input = { throttle: number; steer: number; brake: number; reverse?: number };

export type Racer = {
  id: string;
  name: string;
  color: string;
  dark: string;
  glass: string;
  bot: boolean;
  x: number;
  y: number;
  yaw: number;
  speed: number;
  slide: number;
  wheel: number;
  along: number;
  lap: number;
  nextCp: number;
  lastGate: number;
  finished: boolean;
  finishTime: number;
  fall: number;
  air: number;
  boost: number;
  boostCd: number;
  invuln: number;
  wrong: number;
  place: number;
  lapStart: number;
  lastLap: number;
  bestLap: number;
};

export type Fx = { kind: "bump" | "boost"; x: number; y: number };

export type Race = {
  track: Track;
  cars: Racer[];
  time: number;
  phase: "grid" | "racing" | "done";
  shake: number;
  fx: Fx[];
};

export type SnapCar = {
  id: string;
  x: number;
  y: number;
  yaw: number;
  speed: number;
  lap: number;
  next: number;
  fin: number;
  fall: number;
  air: number;
  boost: number;
  place: number;
  wheel: number;
};

export type RosterCar = {
  id: string;
  name: string;
  color: string;
  bot: boolean;
};

export type Pt2 = Pt;
