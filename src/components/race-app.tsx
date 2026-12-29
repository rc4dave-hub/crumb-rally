import { P2PRoom, crumbLan, setLanBase, type PeerInfo, type RaceLink } from "@/lib/multiplayer";
import { ArrowLeft, Flag, Radio, Search, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { botInput } from "@/game/ai";
import { createMixer, type Mixer } from "@/game/audio";
import { forward } from "@/game/geom";
import { bindKeyListeners, installProbe, readDrive, releaseDrive } from "@/game/input";
import { drawWorld } from "@/game/render";
import {
  applySnap,
  createRace,
  driveCar,
  formatTime,
  makeRacer,
  ordinal,
  placeGrid,
  selfTest,
  snapshotCars,
  startRace,
  stepRace,
} from "@/game/sim";
import { trackById, listTracks, TRACKS } from "@/game/tracks";
import { copyCustom, deleteCustom, installShared, layoutById, loadCustoms, refreshRegistered, suggestCopyName, upsertCustom, type CustomLayout } from "@/game/custom";
import { TrackEditor } from "@/components/track-editor";
import {
  BOT_NAMES,
  LAPS,
  MAX_RACERS,
  PAINTS,
  type Input,
  type Paint,
  type Race,
  type Racer,
  type RosterCar,
  type SnapCar,
} from "@/game/types";

type Screen = "title" | "find" | "lobby" | "play" | "results" | "edit";
type Role = "demo" | "solo" | "host" | "guest";

type Profile = { name: string; paint: string; track: string };

type HostListing = {
  hostId: string;
  room: string;
  name: string;
  track: string;
  players: number;
  status: "lobby" | "racing";
  ip?: string;
  port?: number;
  game?: number;
};

type WireCar = RosterCar & { dark: string; glass: string; x: number; y: number; yaw: number };

type Msg =
  | { t: "hello"; name: string; color: string; dark: string; glass: string }
  | { t: "roster"; cars: WireCar[] }
  | { t: "count"; n: number }
  | { t: "snap"; tick: number; phase: Race["phase"]; cars: SnapCar[]; time?: number }
  | { t: "in"; seq?: number; steer: number; throttle: number; brake: number; reverse?: number }
  | { t: "full" }
  | { t: "rematch" }
  | { t: "vote"; track: string }
  | { t: "ballot"; votes: { id: string; track: string }[] }
  | { t: "share"; layout: CustomLayout }
  | { t: "grid"; track: string; cars: WireCar[]; layout?: CustomLayout }
  | { t: "next"; track: string; cars: WireCar[]; layout?: CustomLayout };

type SnapPose = { x: number; y: number; yaw: number; speed: number; wheel: number };

type SnapSample = {
  at: number;
  tick: number;
  poses: Record<string, SnapPose>;
};

type World = {
  mode: Role;
  race: Race;
  selfId: string;
  hostId: string;
  room: string;
  snapAt: number;
  snapTick: number;
  clock0: number;
  samples: SnapSample[];
  predict: Racer | null;
  visual: Map<string, SnapPose>;
  inputSeq: number;
  corr?: { x: number; y: number; yaw: number; speed: number } | null;
  held?: Map<string, Input>;
  touch: { steer: number; brake: boolean };
  remote: Map<string, Input & { at: number; seq: number }>;
  p2p: RaceLink | null;
  tick: number;
  skids: { x: number; y: number; life: number }[];
  finishedLocal: boolean;
  seenLap: number;
  welcomed: boolean;
};

const NAMES = ["Piston", "Jelly", "Biscuit", "Sprocket", "Noodle", "Crumb"];
const touchPad = { steer: 0, brake: false };

function makeId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function loadProfile(): Profile {
  const fallback: Profile = { name: "Racer", paint: "cherry", track: "breakfast" };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem("crumb-rally");
    if (!raw) {
      const name = NAMES[Math.floor(Math.random() * NAMES.length)] ?? "Racer";
      return { ...fallback, name };
    }
    const parsed = JSON.parse(raw) as Partial<Profile>;
    return {
      name: (parsed.name || fallback.name).slice(0, 16),
      paint: PAINTS.some((p) => p.id === parsed.paint) ? parsed.paint! : fallback.paint,
      track: TRACKS.some((t) => t.id === parsed.track) || layoutById(parsed.track || "") ? parsed.track! : fallback.track,
    };
  } catch {
    return fallback;
  }
}

const INITIAL_PROFILE: Profile = { name: "Racer", paint: "cherry", track: "breakfast" };

function paintById(id: string): Paint {
  return PAINTS.find((p) => p.id === id) ?? PAINTS[0]!;
}

function rosterOf(race: Race): WireCar[] {
  return race.cars.map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    dark: c.dark,
    glass: c.glass,
    bot: c.bot,
    x: Math.round(c.x * 10) / 10,
    y: Math.round(c.y * 10) / 10,
    yaw: Math.round(c.yaw * 1000) / 1000,
  }));
}

function applyRoster(race: Race, cars: WireCar[], grid: boolean): void {
  const prev = new Map(race.cars.map((car) => [car.id, car]));
  race.cars = cars.map((meta) => {
    const existing = prev.get(meta.id);
    const car = existing ?? makeRacer(entrantFrom(meta));
    car.name = meta.name;
    car.color = meta.color;
    car.dark = meta.dark;
    car.glass = meta.glass;
    car.bot = meta.bot;
    if (!existing) {
      car.x = meta.x;
      car.y = meta.y;
      car.yaw = meta.yaw;
    }
    return car;
  });
  if (grid) {
    cars.forEach((meta) => {
      const car = race.cars.find((item) => item.id === meta.id);
      if (!car || typeof meta.x !== "number") return;
      car.x = meta.x;
      car.y = meta.y;
      car.yaw = meta.yaw;
      car.speed = 0;
      car.slide = 0;
      car.wheel = 0;
    });
  }
}

function entrantFrom(meta: WireCar) {
  return {
    id: meta.id,
    name: meta.name,
    color: meta.color,
    dark: meta.dark,
    glass: meta.glass,
    bot: meta.bot,
  };
}

function makeDemo(selfId: string): World {
  const entrants = PAINTS.map((p, i) => ({
    id: `bot-${i}`,
    name: BOT_NAMES[i] ?? "Toy",
    color: p.body,
    dark: p.dark,
    glass: p.glass,
    bot: true,
  }));
  const race = createRace(TRACKS[0]!, entrants);
  startRace(race);
  return {
    mode: "demo",
    race,
    selfId,
    hostId: "",
    room: "",
    snapAt: 0,
    snapTick: -1,
    clock0: 0,
    samples: [],
    predict: null,
    visual: new Map(),
    inputSeq: 0,
    touch: touchPad,
    remote: new Map(),
    p2p: null,
    tick: 0,
    skids: [],
    finishedLocal: false,
    seenLap: 0,
    welcomed: false,
  };
}

function sniffSubnet(): Promise<string | null> {
  return new Promise((resolve) => {
    let pc: RTCPeerConnection;
    try {
      pc = new RTCPeerConnection({ iceServers: [] });
    } catch {
      resolve(null);
      return;
    }
    let found: string | null = null;
    const finish = () => {
      try {
        pc.close();
      } catch {
        /* already closed */
      }
      resolve(found);
    };
    const timer = window.setTimeout(finish, 900);
    pc.onicecandidate = (event) => {
      const cand = event.candidate?.candidate ?? "";
      const match = cand.match(
        /\b(10\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3})\.\d{1,3}\b/,
      );
      if (match?.[1]) {
        found = match[1];
        window.clearTimeout(timer);
        finish();
      }
    };
    try {
      pc.createDataChannel("b");
      void pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(finish);
    } catch {
      finish();
    }
  });
}

function isMsg(data: unknown): data is Msg {
  return !!data && typeof data === "object" && "t" in data;
}

export function RaceApp() {
  const selfIdRef = useRef(makeId());
  const selfId = selfIdRef.current;
  const worldRef = useRef<World | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mixerRef = useRef<Mixer | null>(null);
  const profileRef = useRef<Profile>(INITIAL_PROFILE);
  const subnetRef = useRef<string | null>(null);
  const countTimer = useRef<number | null>(null);
  const skipSave = useRef(true);
  const [profile, setProfile] = useState<Profile>(INITIAL_PROFILE);
  const [screen, setScreen] = useState<Screen>("title");
  const [role, setRole] = useState<Role>("demo");
  const [muted, setMuted] = useState(false);
  const [hosts, setHosts] = useState<HostListing[]>([]);
  const [finding, setFinding] = useState(false);
  const [netError, setNetError] = useState("");
  const [fillBots, setFillBots] = useState(true);
  const [count, setCount] = useState<number | null>(null);
  const [links, setLinks] = useState<PeerInfo[]>([]);
  const [hud, setHud] = useState(0);
  const [votes, setVotes] = useState<Record<string, string>>({});
  const [customs, setCustoms] = useState<CustomLayout[]>([]);
  const [customOpen, setCustomOpen] = useState(false);
  const [sharedOpen, setSharedOpen] = useState(false);
  const [mapPrompt, setMapPrompt] = useState<HostListing | null>(null);
  const [editorInitial, setEditorInitial] = useState<CustomLayout | null>(null);
  const [note, setNote] = useState("");
  const votesRef = useRef(votes);
  const launchedRef = useRef(false);
  votesRef.current = votes;
  const screenRef = useRef(screen);
  const roleRef = useRef(role);
  const fillRef = useRef(fillBots);
  screenRef.current = screen;
  roleRef.current = role;
  fillRef.current = fillBots;
  profileRef.current = profile;

  useEffect(() => {
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    localStorage.setItem("crumb-rally", JSON.stringify(profile));
  }, [profile]);

  useEffect(() => {
    refreshRegistered();
    setCustoms(loadCustoms());
    const stored = loadProfile();
    profileRef.current = stored;
    setProfile(stored);
  }, []);

  useEffect(() => {
    const check = () => {
      const result = selfTest();
      if (!result.ok) console.error(`[crumb] ${result.message}`);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => check());
    else window.setTimeout(check, 500);
    void sniffSubnet().then((value) => {
      subnetRef.current = value;
    });
    mixerRef.current = createMixer();
    const mixer = mixerRef.current;
    if (!new URLSearchParams(window.location.search).get("join")) worldRef.current = makeDemo(selfId);
    const stopKeys = bindKeyListeners();
    const release = () => releaseDrive(touchPad);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    const onVis = () => {
      if (document.visibilityState === "visible") mixer.unlock();
      else release();
    };
    document.addEventListener("visibilitychange", onVis);
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let frame = 0;
    const posePrev = new Map<string, { x: number; y: number; yaw: number }>();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const world = worldRef.current;
      const canvas = canvasRef.current;
      if (!world || !canvas) return;
      world.p2p?.pump?.();
      acc += dt;
      const step = 1 / 60;
      while (acc >= step) {
        for (const car of world.race.cars) posePrev.set(car.id, { x: car.x, y: car.y, yaw: car.yaw });
        advance(world, step, mixer);
        acc -= step;
      }
      if (world.mode === "demo" && world.race.phase === "done") {
        worldRef.current = makeDemo(selfId);
      }
      const me = world.race.cars.find((car) => car.id === world.selfId);
      if (me && world.mode !== "demo" && me.finished && !world.finishedLocal) {
        world.finishedLocal = true;
        launchedRef.current = false;
        votesRef.current = {};
        setVotes({});
        setScreen("results");
      }
      if (me && me.lastLap > 0 && me.lastLap !== world.seenLap && world.mode !== "demo") {
        world.seenLap = me.lastLap;
        const key = `crumb-best-${world.race.track.id}`;
        const prev = Number(localStorage.getItem(key) || "0");
        if (!prev || me.lastLap < prev) localStorage.setItem(key, String(me.lastLap));
      }
      frame += 1;
      const meLive = world.race.cars.find((car) => car.id === world.selfId) ?? null;
      if (frame % 3 === 0) paintHud(meLive, world.race.time);
      const rect = fitCanvas(canvas);
      const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
      if (!ctx) return;
      const alpha = Math.min(1, acc / step);
      const cars =
        world.mode === "guest" ? presentGuest(world, dt) : blendCars(world.race.cars, posePrev, alpha);
      const focus = cars.find((car) => car.id === world.selfId) ?? cars[0];
      if (!focus) return;
      drawWorld(ctx, {
        track: world.race.track,
        cars,
        focus: { x: focus.x, y: focus.y, yaw: focus.yaw, speed: focus.speed },
        width: rect.w,
        height: rect.h,
        shake: world.race.shake,
        now,
        skids: world.skids,
      });
      if (me && world.mode !== "demo") mixer.setSpeed(me.speed, me.boost > 0);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      stopKeys();
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      document.removeEventListener("visibilitychange", onVis);
      worldRef.current?.p2p?.close();
      if (countTimer.current) window.clearInterval(countTimer.current);
    };
  }, [selfId]);

  useEffect(() => {
    if (role !== "host") return;
    let stop = false;
    const pulse = () => {
      if (stop) return;
      const world = worldRef.current;
      if (!world || world.mode !== "host") return;
      const humans = world.race.cars.filter((car) => !car.bot).length;
      const beacon = {
        hostId: world.selfId,
        room: world.room,
        name: profileRef.current.name,
        track: world.race.track.id,
        players: Math.max(1, humans),
        status: world.race.phase === "grid" && screenRef.current === "lobby" ? "lobby" : "racing",
      };
      const native = crumbLan();
      if (native) {
        native.updateHost(JSON.stringify(beacon));
        return;
      }
      void fetch("/api/beacon", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          op: "pulse",
          ...beacon,
          subnet: subnetRef.current,
        }),
      }).catch(() => {
        setNetError("This phone can't announce the race right now.");
      });
    };
    pulse();
    const iv = window.setInterval(pulse, 2000);
    return () => {
      stop = true;
      window.clearInterval(iv);
      const hostId = worldRef.current?.selfId;
      if (hostId && !crumbLan()) {
        void fetch("/api/beacon", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "leave", hostId }),
          keepalive: true,
        }).catch(() => {});
      }
    };
  }, [role]);

  useEffect(() => {
    if (screen !== "find") return;
    let stop = false;
    const look = async () => {
      setFinding(true);
      const native = crumbLan();
      if (native) {
        try {
          const found = JSON.parse(native.scan()) as HostListing[];
          if (stop) return;
          setHosts(found.filter((host) => host.hostId && host.hostId !== selfId));
          setNetError("");
        } catch {
          if (!stop) setNetError("Couldn't listen on this Wi-Fi.");
        } finally {
          if (!stop) setFinding(false);
        }
        return;
      }
      try {
        const params = new URLSearchParams();
        if (subnetRef.current) params.set("subnet", subnetRef.current);
        const res = await fetch(`/api/beacon?${params}`);
        if (!res.ok) throw new Error("bad");
        const body = (await res.json()) as { hosts: HostListing[] };
        if (stop) return;
        setHosts(body.hosts.filter((host) => host.hostId !== selfId));
        setNetError("");
      } catch {
        if (!stop) {
          setNetError(
            "No beacon yet. The Wi-Fi needs a connection long enough for phones to find each other — browsers can't shout on the air by themselves. The race still runs phone to phone once you're in.",
          );
          setHosts([]);
        }
      } finally {
        if (!stop) setFinding(false);
      }
    };
    void look();
    const iv = window.setInterval(() => void look(), 1000);
    return () => {
      stop = true;
      window.clearInterval(iv);
    };
  }, [screen, selfId]);

  function unlock() {
    mixerRef.current?.unlock();
  }

  function goTitle() {
    if (countTimer.current) window.clearInterval(countTimer.current);
    countTimer.current = null;
    worldRef.current?.p2p?.close();
    crumbLan()?.stopHost();
    setLanBase("");
    worldRef.current = makeDemo(selfId);
    setRole("demo");
    setScreen("title");
    setCount(null);
    setLinks([]);
    setNetError("");
    setVotes({});
    votesRef.current = {};
  }

  function startPractice(trackId?: string) {
    unlock();
    const paint = paintById(profile.paint);
    const track = trackById(trackId ?? profile.track);
    const entrants = [
      {
        id: selfId,
        name: profile.name.trim() || "Racer",
        color: paint.body,
        dark: paint.dark,
        glass: paint.glass,
        bot: false,
      },
    ];
    let bot = 0;
    for (const extra of PAINTS) {
      if (entrants.length >= MAX_RACERS) break;
      if (extra.id === paint.id) continue;
      entrants.push({
        id: `bot-${bot}`,
        name: BOT_NAMES[bot] ?? "Toy",
        color: extra.body,
        dark: extra.dark,
        glass: extra.glass,
        bot: true,
      });
      bot += 1;
    }
    const race = createRace(track, entrants);
    startRace(race);
    releaseDrive(touchPad, true);
    worldRef.current = {
      mode: "solo",
      race,
      selfId,
      hostId: selfId,
      room: "",
      snapAt: 0,
    snapTick: -1,
    clock0: 0,
    samples: [],
    predict: null,
    visual: new Map(),
    inputSeq: 0,
      touch: touchPad,
      remote: new Map(),
      p2p: null,
      tick: 0,
      skids: [],
      finishedLocal: false,
      seenLap: 0,
      welcomed: true,
    };
    installProbe(
      () => worldRef.current?.race.cars.find((car) => car.id === selfId)?.yaw ?? 0,
      () => worldRef.current?.race.cars.find((car) => car.id === selfId)?.speed ?? 0,
    );
    setRole("solo");
    setScreen("play");
    setCount(null);
    setVotes({});
    votesRef.current = {};
    launchedRef.current = false;
  }

  function attachRoom(world: World, room: string, name: string) {
    const link: RaceLink = new P2PRoom({
      room,
      selfId,
      name,
      iceServers: crumbLan() ? [] : undefined,
      onPeersChanged: (peers) => {
        setLinks(peers);
        onPeers(peers);
      },
      onMessage: (from, data) => {
        if (isMsg(data)) onNet(from, data);
      },
    });
    world.p2p = link;
    void link.join();
  }

  function hostRace() {
    unlock();
    const paint = paintById(profile.paint);
    const track = trackById(profile.track);
    const race = createRace(track, [
      {
        id: selfId,
        name: profile.name.trim() || "Racer",
        color: paint.body,
        dark: paint.dark,
        glass: paint.glass,
        bot: false,
      },
    ]);
    const room = makeId();
    const native = crumbLan();
    if (native) {
      setLanBase("http://127.0.0.1:8787");
      native.startHost(
        JSON.stringify({
          hostId: selfId,
          room,
          name: profile.name.trim() || "Racer",
          track: track.id,
          players: 1,
          status: "lobby",
        }),
      );
    } else {
      setLanBase("");
    }
    const world: World = {
      mode: "host",
      race,
      selfId,
      hostId: selfId,
      room,
      snapAt: 0,
    snapTick: -1,
    clock0: 0,
    samples: [],
    predict: null,
    visual: new Map(),
    inputSeq: 0,
      touch: touchPad,
      remote: new Map(),
      p2p: null,
      tick: 0,
      skids: [],
      finishedLocal: false,
      seenLap: 0,
      welcomed: true,
    };
    worldRef.current?.p2p?.close();
    worldRef.current = world;
    attachRoom(world, room, profile.name.trim() || "Racer");
    setRole("host");
    setScreen("lobby");
    setNetError("");
    setCount(null);
  }

  function joinHost(host: HostListing) {
    unlock();
    if (host.status !== "lobby") return;
    if (!TRACKS.some((track) => track.id === host.track)) {
      setMapPrompt(host);
      return;
    }
    enterHost(host);
  }

  function enterHost(host: HostListing) {
    if (crumbLan() && host.ip && host.port && window.location.hostname === "127.0.0.1") {
      const url = new URL(`http://${host.ip}:${host.port}/`);
      url.searchParams.set("join", host.room);
      url.searchParams.set("host", host.hostId);
      url.searchParams.set("name", profile.name.trim() || "Racer");
      url.searchParams.set("paint", profile.paint);
      url.searchParams.set("track", host.track);
      window.location.assign(url.toString());
      return;
    }
    const paint = paintById(profileRef.current.paint);
    const race = createRace(trackById(host.track), [
      {
        id: selfId,
        name: profileRef.current.name.trim() || "Racer",
        color: paint.body,
        dark: paint.dark,
        glass: paint.glass,
        bot: false,
      },
    ]);
    const world: World = {
      mode: "guest",
      race,
      selfId,
      hostId: host.hostId,
      room: host.room,
      snapAt: performance.now(),
      snapTick: -1,
      clock0: 0,
      samples: [],
    predict: null,
    visual: new Map(),
    inputSeq: 0,
      touch: touchPad,
      remote: new Map(),
      p2p: null,
      tick: 0,
      skids: [],
      finishedLocal: false,
      seenLap: 0,
      welcomed: false,
    };
    worldRef.current?.p2p?.close();
    worldRef.current = world;
    attachRoom(world, host.room, profileRef.current.name.trim() || "Racer");
    setRole("guest");
    setScreen("lobby");
    setNetError("");
    const hello = window.setInterval(() => {
      const current = worldRef.current;
      if (!current || current.mode !== "guest" || current.welcomed) {
        window.clearInterval(hello);
        return;
      }
      current.p2p?.send(
        {
          t: "hello",
          name: profileRef.current.name.trim() || "Racer",
          color: paintById(profileRef.current.paint).body,
          dark: paintById(profileRef.current.paint).dark,
          glass: paintById(profileRef.current.paint).glass,
        },
        current.hostId,
      );
    }, 400);
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const room = params.get("join");
    const hostId = params.get("host");
    if (!room || !hostId) return;
    const name = params.get("name")?.trim() || profileRef.current.name || "Racer";
    const paint = params.get("paint") || profileRef.current.paint;
    const track = params.get("track") || profileRef.current.track;
    const next = { ...profileRef.current, name, paint, track };
    profileRef.current = next;
    setProfile(next);
    enterHost({ hostId, room, name: "Host", track, players: 1, status: "lobby" });
  }, []);

  function onPeers(peers: PeerInfo[]) {
    const world = worldRef.current;
    if (!world || world.mode !== "host") return;
    const live = new Set(peers.map((peer) => peer.id));
    if (world.race.phase === "grid") {
      let added = false;
      for (const peer of peers) {
        if (world.race.cars.some((car) => car.id === peer.id)) continue;
        if (world.race.cars.filter((car) => !car.bot).length >= MAX_RACERS) continue;
        const paint = nextPaint(world.race);
        world.race.cars.push(
          makeRacer({
            id: peer.id,
            name: peer.name || "Racer",
            color: paint.body,
            dark: paint.dark,
            glass: paint.glass,
            bot: false,
          }),
        );
        added = true;
      }
      world.race.cars = world.race.cars.filter((car) => car.bot || car.id === selfId || live.has(car.id));
      placeGrid(world.race);
      if (added) world.p2p?.send({ t: "roster", cars: rosterOf(world.race) });
      setHud((n) => n + 1);
    } else {
      for (const car of world.race.cars) {
        if (!car.bot && car.id !== selfId && !live.has(car.id)) car.bot = true;
      }
      if (world.race.phase === "done") resolveBallot(world, votesRef.current);
    }
  }

  function onNet(from: string, msg: Msg) {
    const world = worldRef.current;
    if (!world) return;
    if (msg.t === "in" && world.mode === "host") {
      const seq = msg.seq ?? 0;
      const prev = world.remote.get(from);
      if (prev && seq > 0 && seq <= prev.seq) return;
      world.remote.set(from, {
        steer: msg.steer,
        throttle: msg.throttle,
        brake: msg.brake,
        reverse: msg.reverse ?? 0,
        at: performance.now(),
        seq,
      });
      return;
    }
    if (msg.t === "hello" && world.mode === "host") {
      if (world.race.phase !== "grid") {
        world.p2p?.send({ t: "full" }, from);
        return;
      }
      let car = world.race.cars.find((item) => item.id === from);
      if (!car) {
        if (world.race.cars.filter((item) => !item.bot).length >= MAX_RACERS) {
          world.p2p?.send({ t: "full" }, from);
          return;
        }
        car = makeRacer({
          id: from,
          name: msg.name || "Racer",
          color: msg.color,
          dark: msg.dark,
          glass: msg.glass,
          bot: false,
        });
        world.race.cars.push(car);
      } else if (!taken(world.race, msg.color, from)) {
        car.color = msg.color;
        car.dark = msg.dark;
        car.glass = msg.glass;
        car.name = msg.name || car.name;
      } else {
        car.name = msg.name || car.name;
      }
      placeGrid(world.race);
      const cars = rosterOf(world.race);
      world.p2p?.send({ t: "roster", cars }, from);
      world.p2p?.send({ t: "roster", cars });
      const layout = layoutById(world.race.track.id);
      if (layout) {
        world.p2p?.send({ t: "share", layout }, from);
        world.p2p?.send({ t: "grid", track: world.race.track.id, cars, layout }, from);
      }
      return;
    }
    if (msg.t === "roster" && world.mode === "guest") {
      world.welcomed = true;
      applyRoster(world.race, msg.cars, world.race.phase === "grid");
      setHud((n) => n + 1);
      return;
    }
    if (msg.t === "count") {
      setCount(msg.n);
      if (msg.n === 0) {
        mixerRef.current?.tone(660, 0.18, 0.07);
        window.setTimeout(() => setCount(null), 700);
        if (world.race.phase === "grid") {
          releaseDrive(touchPad, true);
          startRace(world.race);
        }
        setScreen("play");
      } else if (msg.n > 0) {
        mixerRef.current?.tone(420 + msg.n * 40, 0.1, 0.05);
        setScreen("play");
      }
      return;
    }
    if (msg.t === "snap" && world.mode === "guest" && from === world.hostId) {
      if (msg.tick <= world.snapTick) return;
      world.snapTick = msg.tick;
      applySnap(world.race, msg.cars, (id) => {
        const car = world.race.cars.find((item) => item.id === id);
        if (!car) return null;
        return { name: car.name, color: car.color, dark: car.dark, glass: car.glass, bot: car.bot };
      });
      if (typeof msg.time === "number") world.race.time = msg.time;
      const meSnap = msg.cars.find((car) => car.id === world.selfId);
      if (meSnap) reconcilePredict(world, meSnap);
      const now = performance.now();
      world.snapAt = now;
      const poses: SnapSample["poses"] = {};
      for (const car of msg.cars) {
        poses[car.id] = { x: car.x, y: car.y, yaw: car.yaw, speed: car.speed, wheel: car.wheel ?? 0 };
      }
      const prev = world.samples[world.samples.length - 1];
      const stepMs = 1000 / 60;
      let at = now;
      if (prev) {
        const ticks = Math.max(1, Math.min(8, msg.tick - prev.tick));
        at = prev.at + ticks * stepMs;
        if (at < now - 400) at = now - 90;
      }
      world.samples.push({ at, tick: msg.tick, poses });
      const cutoff = now - 1200;
      while (world.samples.length > 2 && world.samples[0]!.at < cutoff) world.samples.shift();
      world.race.phase = msg.phase;
      if (msg.phase === "racing" && screenRef.current === "lobby") setScreen("play");
      return;
    }
    if (msg.t === "full" && world.mode === "guest") {
      setNetError("That table is already full.");
      goTitle();
      return;
    }
    if (msg.t === "share") {
      if (world.mode === "guest" && from === world.hostId) {
        const rows = installShared(msg.layout);
        setCustoms(rows);
        setNote(`Saved ${msg.layout.name} to Shared tracks`);
      }
      return;
    }
    if (msg.t === "grid" && world.mode === "guest" && world.race.phase === "grid") {
      if (msg.layout) {
        setCustoms(installShared(msg.layout));
        setNote(`Saved ${msg.layout.name} to Shared tracks`);
      }
      world.race = createRace(trackById(msg.track), msg.cars.map(entrantFrom));
      applyRoster(world.race, msg.cars, true);
      world.samples = [];
      world.predict = null;
      world.visual.clear();
      world.clock0 = 0;
      world.snapTick = -1;
      return;
    }
    if (msg.t === "vote" && world.mode === "host") {
      if (world.race.phase !== "done" || launchedRef.current) return;
      const human = world.race.cars.some((car) => car.id === from && !car.bot);
      if (!human || (!TRACKS.some((track) => track.id === msg.track) && !layoutById(msg.track))) return;
      const next = { ...votesRef.current, [from]: msg.track };
      votesRef.current = next;
      setVotes(next);
      publishBallot(world, next);
      resolveBallot(world, next);
      return;
    }
    if (msg.t === "ballot") {
      const next: Record<string, string> = {};
      for (const vote of msg.votes) next[vote.id] = vote.track;
      votesRef.current = next;
      setVotes(next);
      return;
    }
    if (msg.t === "next" && world.mode === "guest") {
      if (msg.layout) setCustoms(installShared(msg.layout));
      world.race = createRace(trackById(msg.track), msg.cars.map(entrantFrom));
      applyRoster(world.race, msg.cars, true);
      world.samples = [];
      world.predict = null;
      world.visual.clear();
      world.clock0 = 0;
      world.snapTick = -1;
      world.finishedLocal = false;
      world.seenLap = 0;
      launchedRef.current = true;
      votesRef.current = {};
      setVotes({});
      setScreen("play");
      setCount(null);
      return;
    }
    if (msg.t === "rematch" && world.mode === "guest") {
      world.finishedLocal = false;
      world.predict = null;
      world.visual.clear();
      world.samples = [];
      world.race.phase = "grid";
      setScreen("lobby");
      setCount(null);
    }
  }

  function beginCountdown() {
    const world = worldRef.current;
    if (!world || world.mode !== "host" || world.race.phase !== "grid") return;
    if (fillRef.current) {
      let n = 0;
      while (world.race.cars.length < MAX_RACERS) {
        const paint = nextPaint(world.race);
        world.race.cars.push(
          makeRacer({
            id: `bot-${n}-${makeId().slice(0, 4)}`,
            name: BOT_NAMES[n % BOT_NAMES.length] ?? "Toy",
            color: paint.body,
            dark: paint.dark,
            glass: paint.glass,
            bot: true,
          }),
        );
        n += 1;
      }
      placeGrid(world.race);
    }
    world.p2p?.send({ t: "roster", cars: rosterOf(world.race) });
    world.p2p?.send({ t: "snap", tick: world.tick, phase: "grid", cars: snapshotCars(world.race) });
    let n = 3;
    const send = (value: number) => {
      world.p2p?.send({ t: "count", n: value });
      setCount(value);
      if (value === 0) mixerRef.current?.tone(660, 0.18, 0.07);
      else mixerRef.current?.tone(420 + value * 40, 0.1, 0.05);
    };
    send(3);
    setScreen("play");
    if (countTimer.current) window.clearInterval(countTimer.current);
    countTimer.current = window.setInterval(() => {
      n -= 1;
      send(n);
      if (n <= 0) {
        if (countTimer.current) window.clearInterval(countTimer.current);
        countTimer.current = null;
        releaseDrive(touchPad, true);
        startRace(world.race);
        world.p2p?.send({ t: "snap", tick: world.tick, phase: "racing", cars: snapshotCars(world.race) });
        window.setTimeout(() => setCount(null), 700);
      }
    }, 900);
  }

  function humansOf(world: World): Racer[] {
    return world.race.cars.filter((car) => !car.bot);
  }

  function publishBallot(world: World, ballot: Record<string, string>) {
    const votes = humansOf(world)
      .filter((car) => ballot[car.id])
      .map((car) => ({ id: car.id, track: ballot[car.id]! }));
    world.p2p?.send({ t: "ballot", votes });
  }

  function resolveBallot(world: World, ballot: Record<string, string>) {
    if (launchedRef.current || world.race.phase !== "done") return;
    const humans = humansOf(world);
    if (humans.length === 0 || humans.some((car) => !ballot[car.id])) return;
    const tally = new Map<string, number>();
    for (const car of humans) {
      const id = ballot[car.id]!;
      tally.set(id, (tally.get(id) ?? 0) + 1);
    }
    let best = 0;
    for (const count of tally.values()) best = Math.max(best, count);
    const tied = listTracks().map((track) => track.id).filter((id) => tally.get(id) === best);
    const hostPick = ballot[world.selfId];
    const winner = hostPick && tied.includes(hostPick) ? hostPick : tied[0];
    if (!winner) return;
    launchedRef.current = true;
    window.setTimeout(() => launchTrack(winner), 800);
  }

  function launchTrack(trackId: string) {
    const world = worldRef.current;
    if (!world || world.mode !== "host") return;
    const humans = humansOf(world).map(entrantFrom);
    world.race = createRace(trackById(trackId), humans);
    world.finishedLocal = false;
    world.seenLap = 0;
    world.remote.clear();
    votesRef.current = {};
    setVotes({});
    const layout = layoutById(trackId);
    if (layout) world.p2p?.send({ t: "share", layout });
    world.p2p?.send({ t: "next", track: trackId, cars: rosterOf(world.race), layout: layout ?? undefined });
    beginCountdown();
  }

  function castVote(trackId: string) {
    const world = worldRef.current;
    if (!world || !listTracks().some((track) => track.id === trackId)) return;
    if (world.mode === "solo") {
      startPractice(trackId);
      return;
    }
    if (world.race.phase !== "done" || launchedRef.current) return;
    if (world.mode === "guest") {
      world.p2p?.send({ t: "vote", track: trackId }, world.hostId);
      const next = { ...votesRef.current, [selfId]: trackId };
      votesRef.current = next;
      setVotes(next);
      return;
    }
    const next = { ...votesRef.current, [selfId]: trackId };
    votesRef.current = next;
    setVotes(next);
    publishBallot(world, next);
    resolveBallot(world, next);
  }

  const world = worldRef.current;
  const me = world?.race.cars.find((car) => car.id === selfId) ?? null;
  void hud;

  return (
    <div className="relative h-full w-full overflow-hidden bg-bg">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full touch-none" />
      <div className="pointer-events-none absolute inset-0 vignette" />

      {screen === "title" ? (
        <Title
          profile={profile}
          muted={muted}
          onProfile={setProfile}
          onStart={() => startPractice()}
          onHost={() => hostRace()}
          onFind={() => {
            unlock();
            setScreen("find");
          }}
          onEdit={(layout) => {
            setEditorInitial(layout);
            setScreen("edit");
          }}
          customs={customs}
          customOpen={customOpen}
          sharedOpen={sharedOpen}
          onToggleCustom={() => setCustomOpen((open) => !open)}
          onToggleShared={() => setSharedOpen((open) => !open)}
          onDeleteCustom={(id) => {
            setCustoms(deleteCustom(id));
            setProfile((prev) => (prev.track === id ? { ...prev, track: "breakfast" } : prev));
          }}
          onCopyCustom={(layout, name) => {
            const copied = copyCustom(layout, name);
            if (!copied.ok) return copied.error;
            setCustoms(copied.rows);
            setProfile((prev) => ({ ...prev, track: copied.layout.id }));
            return "";
          }}
          onMute={() => {
            unlock();
            const next = mixerRef.current?.toggle() ?? false;
            setMuted(next);
          }}
        />
      ) : null}

      {screen === "find" ? (
        <Find
          hosts={hosts}
          finding={finding}
          error={netError}
          onBack={goTitle}
          onJoin={joinHost}
        />
      ) : null}

      {screen === "lobby" && world ? (
        <Lobby
          role={role}
          cars={world.race.cars}
          trackName={world.race.track.name}
          fill={fillBots}
          links={links}
          hostId={world.hostId}
          error={netError || note}
          onFill={setFillBots}
          onStart={beginCountdown}
          onLeave={goTitle}
        />
      ) : null}

      {screen === "play" || screen === "results" ? (
        <Hud
          car={me}
          time={world?.race.time ?? 0}
          wrong={(me?.wrong ?? 0) > 0.35}
          fell={(me?.fall ?? 0) > 0}
          count={count}
          onLeave={goTitle}
          racing={world?.race.phase === "racing"}
        />
      ) : null}

      {screen === "results" && world && me ? (
        <Results
          cars={world.race.cars}
          me={me.id}
          open={role === "solo" || world.race.phase === "done"}
          votes={votes}
          choices={listTracks()}
          onVote={castVote}
          onMenu={goTitle}
        />
      ) : null}

      {screen === "edit" ? (
        <TrackEditor
          initial={editorInitial}
          onClose={() => setScreen("title")}
          onSave={(layout) => {
            setCustoms(upsertCustom(layout));
            setProfile((prev) => ({ ...prev, track: layout.id }));
            setCustomOpen(true);
            setScreen("title");
          }}
        />
      ) : null}
      {mapPrompt ? (
        <div className="absolute inset-0 z-30 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl border border-border bg-surface p-5 shadow-2xl">
            <h2 className="font-display text-3xl text-fg">Custom map</h2>
            <p className="mt-2 text-sm text-muted">
              The host is using a custom map{layoutById(mapPrompt.track) ? ` called ${layoutById(mapPrompt.track)!.name}` : ""}.
            </p>
            <div className="mt-4 grid gap-2">
              <button
                type="button"
                onClick={() => {
                  const host = mapPrompt;
                  setMapPrompt(null);
                  enterHost(host);
                }}
                className="toy-press h-14 rounded-2xl bg-primary px-3 text-base font-extrabold text-primary-fg"
              >
                Join and download the map
              </button>
              <button
                type="button"
                onClick={() => setMapPrompt(null)}
                className="toy-press h-14 rounded-2xl border border-border bg-raised px-3 text-base font-extrabold text-fg"
              >
                Don't join and don't download the map
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function advance(world: World, dt: number, mixer: Mixer) {
  world.tick += 1;
  if (world.mode !== "guest" && world.race.phase === "racing") {
    const inputs: Record<string, Input> = {};
    for (const car of world.race.cars) {
      if (car.id === world.selfId && !car.bot) inputs[car.id] = readDrive(world.touch);
      else if (!car.bot && world.mode === "host") {
        const remote = world.remote.get(car.id);
        inputs[car.id] = remote ? smoothRemote(world, car.id, remote, dt) : { throttle: 1, steer: 0, brake: 0 };
      } else inputs[car.id] = botInput(world.race.track, car, world.race.time);
    }
    const before = world.race.shake;
    stepRace(world.race, dt, inputs);
    if (world.race.shake > before + 0.2) mixer.bump();
  } else if (world.mode !== "guest") {
    world.race.shake *= Math.exp(-3 * dt);
  }
  if (world.mode === "host" && world.p2p && world.tick % (world.race.phase === "racing" ? 2 : 8) === 0) {
    world.p2p.broadcast({
      t: "snap",
      tick: world.tick,
      phase: world.race.phase,
      time: world.race.time,
      cars: snapshotCars(world.race),
    });
  }
  if (world.mode === "guest" && world.race.phase === "racing") {
    const me = world.race.cars.find((car) => car.id === world.selfId);
    if (me) {
      if (!world.predict) world.predict = { ...me };
      driveCar(world.race, world.predict, dt, readDrive(world.touch));
      bleedCorrection(world, dt);
      me.wheel = world.predict.wheel;
      me.wrong = world.predict.wrong;
      me.speed = world.predict.speed;
      me.boost = world.predict.boost;
    }
  }
  if (world.mode === "guest" && world.p2p && world.race.phase === "racing" && world.tick % 2 === 0) {
    const input = readDrive(world.touch);
    world.inputSeq += 1;
    world.p2p.broadcast({ t: "in", seq: world.inputSeq, ...input });
  }
  const leader = focusCar(world);
  if (world.tick % 3 === 0 && (Math.abs(leader.slide) > 70 || Math.abs(leader.wheel) > 0.45)) {
    world.skids.push({ x: leader.x, y: leader.y, life: 1 });
  }
  if (world.skids.length > 72) world.skids.splice(0, world.skids.length - 72);
  for (const skid of world.skids) skid.life -= dt * 0.35;
  world.skids = world.skids.filter((skid) => skid.life > 0);
}

function lerpYaw(a: number, b: number, t: number): number {
  let d = b - a;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function blendCars(cars: Racer[], prev: Map<string, { x: number; y: number; yaw: number }>, alpha: number): Racer[] {
  return cars.map((car) => {
    const from = prev.get(car.id);
    if (!from) return car;
    const dx = car.x - from.x;
    const dy = car.y - from.y;
    if (dx * dx + dy * dy > 70 * 70) return car;
    return { ...car, x: from.x + dx * alpha, y: from.y + dy * alpha, yaw: lerpYaw(from.yaw, car.yaw, alpha) };
  });
}

const RENDER_DELAY = 90;

function angleDelta(a: number, b: number): number {
  let d = b - a;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function smoothRemote(world: World, id: string, remote: Input, dt: number): Input {
  const held = world.held ?? (world.held = new Map());
  const prev = held.get(id) ?? remote;
  const k = 1 - Math.exp(-12 * dt);
  const next: Input = {
    throttle: prev.throttle + (remote.throttle - prev.throttle) * k,
    steer: prev.steer + (remote.steer - prev.steer) * k,
    brake: prev.brake + (remote.brake - prev.brake) * k,
    reverse: (prev.reverse ?? 0) + ((remote.reverse ?? 0) - (prev.reverse ?? 0)) * k,
  };
  held.set(id, next);
  return next;
}

function bleedCorrection(world: World, dt: number): void {
  const car = world.predict;
  const corr = world.corr;
  if (!car || !corr) return;
  const k = 1 - Math.exp(-4.5 * dt);
  car.x += corr.x * k;
  car.y += corr.y * k;
  car.yaw += corr.yaw * k;
  car.speed += corr.speed * k;
  corr.x *= 1 - k;
  corr.y *= 1 - k;
  corr.yaw *= 1 - k;
  corr.speed *= 1 - k;
}

function reconcilePredict(world: World, snap: SnapCar): void {
  const car = world.predict;
  if (!car) {
    const live = world.race.cars.find((item) => item.id === snap.id);
    world.predict = live ? { ...live } : null;
    world.corr = null;
    return;
  }
  car.lap = snap.lap;
  car.nextCp = snap.next;
  car.finished = snap.fin > 0;
  car.finishTime = snap.fin;
  car.place = snap.place;
  car.boost = snap.boost;
  const fell = Math.abs(car.fall - snap.fall) > 0.2;
  const nose = forward(snap.yaw);
  const lead = 0.1;
  const tx = snap.x + nose.x * snap.speed * lead;
  const ty = snap.y + nose.y * snap.speed * lead;
  const dx = tx - car.x;
  const dy = ty - car.y;
  if (fell || dx * dx + dy * dy > 200 * 200) {
    car.x = snap.x;
    car.y = snap.y;
    car.yaw = snap.yaw;
    car.speed = snap.speed;
    car.slide = 0;
    car.fall = snap.fall;
    car.air = snap.air ?? 0;
    if (typeof snap.wheel === "number") car.wheel = snap.wheel;
    world.corr = null;
    return;
  }
  world.corr = {
    x: dx,
    y: dy,
    yaw: angleDelta(car.yaw, snap.yaw),
    speed: snap.speed - car.speed,
  };
  car.fall += (snap.fall - car.fall) * 0.2;
  car.air += ((snap.air ?? 0) - car.air) * 0.2;
}

function chasePose(world: World, id: string, target: SnapPose, dt: number, rate = 26): SnapPose {
  const prev = world.visual.get(id);
  if (!prev) {
    world.visual.set(id, { ...target });
    return target;
  }
  const dx = target.x - prev.x;
  const dy = target.y - prev.y;
  if (dx * dx + dy * dy > 170 * 170) {
    const next = { ...target };
    world.visual.set(id, next);
    return next;
  }
  const k = 1 - Math.exp(-rate * dt);
  prev.x += dx * k;
  prev.y += dy * k;
  prev.yaw = lerpYaw(prev.yaw, target.yaw, k);
  prev.speed += (target.speed - prev.speed) * k;
  prev.wheel += (target.wheel - prev.wheel) * k;
  return prev;
}

function presentGuest(world: World, dt: number): Racer[] {
  const when = performance.now() - RENDER_DELAY;
  return world.race.cars.map((car) => {
    if (car.id === world.selfId && world.predict && world.race.phase === "racing") {
      const mine = world.predict;
      const pose = chasePose(
        world,
        car.id,
        { x: mine.x, y: mine.y, yaw: mine.yaw, speed: mine.speed, wheel: mine.wheel },
        dt,
        42,
      );
      return {
        ...car,
        x: pose.x,
        y: pose.y,
        yaw: pose.yaw,
        speed: pose.speed,
        wheel: pose.wheel,
        fall: mine.fall,
        air: mine.air,
        boost: mine.boost,
      };
    }
    const pose = chasePose(world, car.id, samplePose(world.samples, car, when), dt);
    return { ...car, x: pose.x, y: pose.y, yaw: pose.yaw, speed: pose.speed, wheel: pose.wheel };
  });
}

function samplePose(samples: SnapSample[], car: Racer, when: number): SnapPose {
  const here: SnapPose = { x: car.x, y: car.y, yaw: car.yaw, speed: car.speed, wheel: car.wheel };
  if (samples.length === 0) return here;
  let index = 0;
  while (index < samples.length - 1 && samples[index + 1]!.at <= when) index += 1;
  const left = samples[index]!;
  const from = left.poses[car.id];
  if (!from) return here;
  const right = samples[index + 1];
  const to = right?.poses[car.id];
  if (right && to && right.at > left.at && when < right.at) {
    const gap = (to.x - from.x) ** 2 + (to.y - from.y) ** 2;
    if (gap > 200 * 200) return when - left.at < right.at - when ? from : to;
    const t = Math.min(1, Math.max(0, (when - left.at) / (right.at - left.at)));
    return {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      yaw: lerpYaw(from.yaw, to.yaw, t),
      speed: from.speed + (to.speed - from.speed) * t,
      wheel: from.wheel + (to.wheel - from.wheel) * t,
    };
  }
  const newer = to ?? from;
  const older = samples.length > 1 ? samples[samples.length - 2]!.poses[car.id] : undefined;
  const newest = samples[samples.length - 1]!;
  const span = older && newest.at > (samples[samples.length - 2]?.at ?? 0) ? (newest.at - samples[samples.length - 2]!.at) / 1000 : 0.033;
  let vx = 0;
  let vy = 0;
  let yawRate = 0;
  if (older && span > 0.008) {
    vx = (newer.x - older.x) / span;
    vy = (newer.y - older.y) / span;
    yawRate = angleDelta(older.yaw, newer.yaw) / span;
  } else {
    const nose = forward(newer.yaw);
    vx = nose.x * newer.speed;
    vy = nose.y * newer.speed;
  }
  const extra = Math.min(0.12, Math.max(0, (when - (right?.at ?? left.at)) / 1000));
  return {
    x: newer.x + vx * extra,
    y: newer.y + vy * extra,
    yaw: newer.yaw + yawRate * extra,
    speed: newer.speed,
    wheel: newer.wheel,
  };
}

function focusCar(world: World): Racer {
  return (
    world.race.cars.find((car) => car.id === world.selfId) ??
    world.race.cars.find((car) => car.place === 1) ??
    world.race.cars[0]!
  );
}

function viewScale(): number {
  const dpr = window.devicePixelRatio || 1;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const mem = nav.deviceMemory ?? 4;
  const cores = navigator.hardwareConcurrency ?? 4;
  const phone = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
  let cap = 1.5;
  if (phone || mem <= 4 || cores <= 4) cap = 1.15;
  if (mem <= 2 || cores <= 2) cap = 1;
  return Math.min(dpr, cap);
}

function fitCanvas(canvas: HTMLCanvasElement): { w: number; h: number } {
  const dpr = viewScale();
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h };
}

function nextPaint(race: Race): Paint {
  const used = new Set(race.cars.map((car) => car.color));
  return PAINTS.find((paint) => !used.has(paint.body)) ?? PAINTS[race.cars.length % PAINTS.length]!;
}

function taken(race: Race, color: string, except: string): boolean {
  return race.cars.some((car) => car.id !== except && car.color === color);
}

function TrackFolder({
  title,
  empty,
  tracks,
  open,
  profile,
  onToggle,
  onProfile,
  onEdit,
  onCopy,
  onDelete,
  build,
}: {
  title: string;
  empty: string;
  tracks: CustomLayout[];
  open: boolean;
  profile: Profile;
  onToggle: () => void;
  onProfile: (profile: Profile) => void;
  onEdit?: (layout: CustomLayout) => void;
  onCopy: (layout: CustomLayout) => void;
  onDelete: (id: string) => void;
  build?: () => void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  return (
    <div className="rounded-2xl border border-border bg-bg/40">
      <button type="button" onClick={onToggle} className="flex w-full items-center justify-between px-3 py-3 text-left">
        <span className="font-extrabold text-fg">{title}</span>
        <span className="text-sm font-bold text-muted">{tracks.length}</span>
      </button>
      {open ? (
        <div className="grid gap-2 px-3 pb-3">
          {tracks.length === 0 ? <p className="text-sm text-muted">{empty}</p> : null}
          {tracks.map((track) => (
            <div key={track.id} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onProfile({ ...profile, track: track.id })}
                className={`toy-press min-w-0 flex-1 rounded-2xl border px-3 py-2 text-left ${profile.track === track.id ? "border-accent bg-raised" : "border-border bg-surface"}`}
              >
                <span className="block truncate font-extrabold text-fg">{track.name}</span>
                <span className="block text-sm text-muted">{track.shared ? "Shared to this phone" : "Made on this phone"}</span>
              </button>
              {onEdit ? (
                <button type="button" aria-label={`Edit ${track.name}`} onClick={() => onEdit(track)} className="toy-press h-11 shrink-0 rounded-xl bg-raised px-3 text-sm font-extrabold text-fg">
                  Edit
                </button>
              ) : null}
              <button type="button" aria-label={`Copy ${track.name}`} onClick={() => onCopy(track)} className="toy-press h-11 shrink-0 rounded-xl bg-raised px-3 text-sm font-extrabold text-fg">
                Copy
              </button>
              <button
                type="button"
                aria-label={confirmId === track.id ? `Confirm delete ${track.name}` : `Delete ${track.name}`}
                onClick={() => {
                  if (confirmId === track.id) {
                    onDelete(track.id);
                    setConfirmId(null);
                    return;
                  }
                  setConfirmId(track.id);
                }}
                className="toy-press h-11 shrink-0 rounded-xl bg-primary px-3 text-sm font-extrabold text-primary-fg"
              >
                {confirmId === track.id ? "Confirm" : "Delete"}
              </button>
            </div>
          ))}
          {build ? (
            <button type="button" onClick={build} className="toy-press h-11 rounded-2xl bg-accent font-extrabold text-accent-fg">
              Build a track
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Title({
  profile,
  muted,
  onProfile,
  onStart,
  onHost,
  onFind,
  onMute,
  customs,
  customOpen,
  sharedOpen,
  onToggleCustom,
  onToggleShared,
  onDeleteCustom,
  onCopyCustom,
  onEdit,
}: {
  profile: Profile;
  muted: boolean;
  onProfile: (profile: Profile) => void;
  onStart: () => void;
  onHost: () => void;
  onFind: () => void;
  onMute: () => void;
  customs: CustomLayout[];
  customOpen: boolean;
  sharedOpen: boolean;
  onToggleCustom: () => void;
  onToggleShared: () => void;
  onDeleteCustom: (id: string) => void;
  onCopyCustom: (layout: CustomLayout, name: string) => string;
  onEdit: (layout: CustomLayout | null) => void;
}) {
  const [copying, setCopying] = useState<CustomLayout | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copyError, setCopyError] = useState("");
  return (
    <div className="absolute inset-0 flex items-end justify-center p-4 pb-safe sm:items-center">
      <div className="pointer-events-none absolute inset-0 bg-bg/45" />
      <section className="relative z-10 flex max-h-full w-full max-w-md flex-col gap-4 overflow-y-auto rounded-3xl border border-border bg-surface/95 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-extrabold tracking-wide text-accent uppercase">Same Wi-Fi · no codes</p>
            <h1 className="font-display text-5xl leading-none text-fg">Crumb Rally</h1>
            <p className="mt-2 text-sm text-muted">Tiny toy cars. One table. Up to six phones.</p>
          </div>
          <button
            type="button"
            aria-label={muted ? "Unmute" : "Mute"}
            onClick={onMute}
            className="toy-press grid h-12 w-12 place-items-center rounded-2xl border border-border bg-raised text-fg"
          >
            {muted ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
          </button>
        </div>
        <label className="flex flex-col gap-1 text-sm font-bold text-muted">
          Racer name
          <input
            value={profile.name}
            maxLength={16}
            onChange={(event) => onProfile({ ...profile, name: event.target.value })}
            className="h-12 rounded-xl border border-border bg-raised px-3 text-base font-extrabold text-fg outline-none"
          />
        </label>
        <div className="flex gap-2">
          {PAINTS.map((paint) => (
            <button
              key={paint.id}
              type="button"
              aria-label={paint.label}
              onClick={() => onProfile({ ...profile, paint: paint.id })}
              className={`h-11 flex-1 rounded-xl border-2 ${profile.paint === paint.id ? "border-fg" : "border-transparent"}`}
              style={{ background: paint.body }}
            />
          ))}
        </div>
        <div className="grid gap-2">
          {TRACKS.map((track) => (
            <button
              key={track.id}
              type="button"
              onClick={() => onProfile({ ...profile, track: track.id })}
              className={`toy-press rounded-2xl border px-3 py-2 text-left ${profile.track === track.id ? "border-accent bg-raised" : "border-border bg-bg/40"}`}
            >
              <span className="block font-extrabold text-fg">{track.name}</span>
              <span className="block text-sm text-muted">{track.blurb}</span>
            </button>
          ))}
        </div>
        <TrackFolder
          title="Custom tracks"
          empty="No saved tables yet."
          tracks={customs.filter((track) => !track.shared)}
          open={customOpen}
          profile={profile}
          onToggle={onToggleCustom}
          onProfile={onProfile}
          onEdit={onEdit}
          onCopy={(track) => {
            setCopying(track);
            setCopyName(suggestCopyName(track.name));
            setCopyError("");
          }}
          onDelete={onDeleteCustom}
          build={() => onEdit(null)}
        />
        <TrackFolder
          title="Shared tracks"
          empty="No tracks shared to this phone yet."
          tracks={customs.filter((track) => track.shared)}
          open={sharedOpen}
          profile={profile}
          onToggle={onToggleShared}
          onProfile={onProfile}
          onCopy={(track) => {
            setCopying(track);
            setCopyName(suggestCopyName(track.name));
            setCopyError("");
          }}
          onDelete={onDeleteCustom}
        />
        <div className="grid gap-2">
          <button
            type="button"
            onClick={onStart}
            className="toy-press h-14 rounded-2xl bg-primary text-lg font-extrabold text-primary-fg"
          >
            Start
          </button>
          <button
            type="button"
            onClick={onHost}
            className="toy-press flex h-16 items-center justify-center gap-2 rounded-2xl bg-accent text-lg font-extrabold text-accent-fg"
          >
            <Radio className="size-5" />
            <span className="leading-tight">
              Host a race
              <span className="block text-xs font-bold">Beacons on this Wi-Fi · no internet</span>
            </span>
          </button>
          <button
            type="button"
            onClick={onFind}
            className="toy-press flex h-14 items-center justify-center gap-2 rounded-2xl border border-border bg-raised text-lg font-extrabold text-fg"
          >
            <Search className="size-5" />
            Find a race
          </button>
        </div>
      </section>
      {copying ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center p-4">
          <button type="button" aria-label="Close" className="absolute inset-0 bg-bg/70" onClick={() => setCopying(null)} />
          <form
            className="relative z-10 w-full max-w-sm rounded-3xl border border-border bg-surface p-5"
            onSubmit={(event) => {
              event.preventDefault();
              const error = onCopyCustom(copying, copyName);
              if (error) {
                setCopyError(error);
                return;
              }
              setCopying(null);
            }}
          >
            <h2 className="font-display text-3xl text-fg">Copy track</h2>
            <p className="mt-1 text-sm text-muted">Give the copy its own name. Two tracks cannot share a name.</p>
            <input
              value={copyName}
              maxLength={24}
              aria-label="Copied track name"
              onChange={(event) => {
                setCopyName(event.target.value);
                setCopyError("");
              }}
              className="mt-4 h-12 w-full rounded-xl border border-border bg-raised px-3 font-extrabold text-fg outline-none"
            />
            {copyError ? <p className="mt-2 text-sm font-bold text-accent">{copyError}</p> : null}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => setCopying(null)} className="toy-press h-12 flex-1 rounded-xl bg-raised font-extrabold text-fg">
                Cancel
              </button>
              <button type="submit" className="toy-press h-12 flex-1 rounded-xl bg-primary font-extrabold text-primary-fg">
                Save copy
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function Find({
  hosts,
  finding,
  error,
  onBack,
  onJoin,
}: {
  hosts: HostListing[];
  finding: boolean;
  error: string;
  onBack: () => void;
  onJoin: (host: HostListing) => void;
}) {
  return (
    <div className="absolute inset-0 flex items-end justify-center p-4 sm:items-center">
      <section className="w-full max-w-md rounded-3xl border border-border bg-surface/95 p-5">
        <button type="button" onClick={onBack} className="mb-3 flex items-center gap-2 text-sm font-extrabold text-muted">
          <ArrowLeft className="size-4" />
          Back
        </button>
        <h2 className="font-display text-4xl text-fg">Listening</h2>
        <p className="mt-1 text-sm text-muted">Looking for a host beaconing on this Wi-Fi. No code to type.</p>
        <div className="mt-4 grid gap-2">
          {hosts.length === 0 ? (
            <p className="rounded-2xl border border-border bg-bg/40 px-3 py-4 text-sm text-muted">
              {finding ? "Searching this network…" : "No host on this Wi-Fi yet. Ask someone to tap Host a race."}
            </p>
          ) : (
            hosts.map((host) => (
              <button
                key={host.hostId}
                type="button"
                disabled={host.status !== "lobby" || host.players >= MAX_RACERS}
                onClick={() => onJoin(host)}
                className="toy-press flex items-center justify-between gap-3 rounded-2xl border border-border bg-raised px-3 py-3 text-left disabled:opacity-50"
              >
                <span>
                  <span className="block font-extrabold text-fg">{host.name}'s table</span>
                  <span className="block text-sm text-muted">
                    {trackById(host.track).name} · {host.players}/{MAX_RACERS}
                    {host.status === "racing" ? " · already racing" : ""}
                  </span>
                </span>
                <span className="font-extrabold text-accent">{host.status === "lobby" ? "Join" : "Full"}</span>
              </button>
            ))
          )}
        </div>
        {error ? <p className="mt-3 text-sm text-muted">{error}</p> : null}
      </section>
    </div>
  );
}

function Lobby({
  role,
  cars,
  trackName,
  fill,
  links,
  hostId,
  error,
  onFill,
  onStart,
  onLeave,
}: {
  role: Role;
  cars: Racer[];
  trackName: string;
  fill: boolean;
  links: PeerInfo[];
  hostId: string;
  error: string;
  onFill: (value: boolean) => void;
  onStart: () => void;
  onLeave: () => void;
}) {
  const humans = cars.filter((car) => !car.bot);
  return (
    <div className="absolute inset-x-0 bottom-0 p-4 pb-safe">
      <section className="mx-auto w-full max-w-md rounded-3xl border border-border bg-surface/95 p-5">
        <div className="flex items-center gap-3">
          <span className="beacon-dot h-3 w-3 rounded-full bg-accent" />
          <div>
            <h2 className="font-display text-3xl leading-none text-fg">
              {role === "host" ? "Beaconing" : "At the table"}
            </h2>
            <p className="text-sm text-muted">
              {trackName} · {role === "host" ? "Other phones can tap Find a race." : "Waiting for the host."}
            </p>
          </div>
        </div>
        <ul className="mt-4 grid gap-2">
          {humans.map((car, index) => {
            const link = links.find((peer) => peer.id === car.id);
            return (
              <li key={car.id} className="flex items-center justify-between rounded-2xl bg-raised px-3 py-2">
                <span className="flex items-center gap-2 font-extrabold text-fg">
                  <span className="h-4 w-4 rounded-full" style={{ background: car.color }} />
                  {index + 1}. {car.name}
                </span>
                <span className="text-xs font-bold text-muted">
                  {car.id === hostId ? "Host" : link?.connectionState === "connected" ? "Linked" : "Joining"}
                </span>
              </li>
            );
          })}
        </ul>
        {role === "host" ? (
          <label className="mt-3 flex items-center justify-between gap-3 text-sm font-bold text-fg">
            Fill empty seats with toy rivals
            <input type="checkbox" checked={fill} onChange={(event) => onFill(event.target.checked)} className="size-5" />
          </label>
        ) : null}
        {error ? <p className="mt-2 text-sm text-muted">{error}</p> : null}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" onClick={onLeave} className="toy-press h-12 rounded-2xl border border-border bg-raised font-extrabold text-fg">
            Leave
          </button>
          {role === "host" ? (
            <button type="button" onClick={onStart} className="toy-press h-12 rounded-2xl bg-primary font-extrabold text-primary-fg">
              Begin race
            </button>
          ) : (
            <div className="grid h-12 place-items-center rounded-2xl bg-raised text-sm font-extrabold text-muted">Host starts</div>
          )}
        </div>
      </section>
    </div>
  );
}

const hudEls: {
  place: HTMLElement | null;
  lap: HTMLElement | null;
  clock: HTMLElement | null;
  wrong: HTMLElement | null;
  fell: HTMLElement | null;
} = { place: null, lap: null, clock: null, wrong: null, fell: null };

function paintHud(car: Racer | null, time: number): void {
  if (hudEls.place) hudEls.place.textContent = car ? ordinal(car.place) : "";
  const lap = Math.min(LAPS, (car?.lap ?? 0) + (car?.finished ? 0 : 1));
  if (hudEls.lap) hudEls.lap.textContent = `Lap ${lap}/${LAPS}`;
  const lapClock = car ? Math.max(0, time - car.lapStart) : 0;
  if (hudEls.clock) hudEls.clock.textContent = formatTime(car?.finished ? car.finishTime : lapClock);
  if (hudEls.wrong) hudEls.wrong.hidden = (car?.wrong ?? 0) <= 0.35;
  if (hudEls.fell) hudEls.fell.hidden = (car?.fall ?? 0) <= 0;
}

function Hud({
  car,
  time,
  wrong,
  fell,
  count,
  onLeave,
  racing,
}: {
  car: Racer | null;
  time: number;
  wrong: boolean;
  fell: boolean;
  count: number | null;
  onLeave: () => void;
  racing: boolean;
}) {
  const lapClock = car ? Math.max(0, time - car.lapStart) : 0;
  return (
    <>
      <div className="absolute top-4 left-4 z-10 flex flex-col gap-1 rounded-2xl bg-bg/80 px-3 py-2">
        <div ref={(node) => { hudEls.place = node; }} className="font-display text-5xl leading-none text-fg">{car ? ordinal(car.place) : ""}</div>
        <div ref={(node) => { hudEls.lap = node; }} className="text-sm font-extrabold text-fg">
          Lap {Math.min(LAPS, (car?.lap ?? 0) + (car?.finished ? 0 : 1))}/{LAPS}
        </div>
        <div ref={(node) => { hudEls.clock = node; }} className="text-sm font-bold text-muted tabular-nums">{formatTime(car?.finished ? car.finishTime : lapClock)}</div>
        <button type="button" onClick={onLeave} className="pointer-events-auto mt-1 h-10 w-fit rounded-xl bg-bg/70 px-3 text-sm font-extrabold text-fg">
          Leave
        </button>
      </div>
      <div ref={(node) => { hudEls.wrong = node; }} hidden={(car?.wrong ?? 0) <= 0.35} className="absolute top-24 left-1/2 -translate-x-1/2 rounded-full bg-primary px-4 py-2 text-sm font-extrabold text-primary-fg">
        Wrong way
      </div>
      <div ref={(node) => { hudEls.fell = node; }} hidden={(car?.fall ?? 0) <= 0} className="absolute top-24 left-1/2 -translate-x-1/2 rounded-full bg-bg/80 px-4 py-2 text-sm font-extrabold text-accent">
        Off the table
      </div>
      {count !== null ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="font-display text-8xl text-accent">{count === 0 ? "GO" : count}</span>
        </div>
      ) : null}
      {racing ? <SteerPad /> : null}
    </>
  );
}

function PadMark({ kind }: { kind: "left" | "right" | "reverse" }) {
  if (kind === "reverse") {
    return (
      <svg viewBox="0 0 64 64" className="pointer-events-none h-10 w-10" aria-hidden>
        <path d="M44 16 A16 16 0 1 0 44 48" fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
        <path d="M44 48 L34 40 L44 32" fill="none" stroke="currentColor" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  const d = kind === "left" ? "M42 12 L18 32 L42 52" : "M22 12 L46 32 L22 52";
  return (
    <svg viewBox="0 0 64 64" className="pointer-events-none h-12 w-12" aria-hidden>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SteerPad() {
  useEffect(() => {
    releaseDrive(touchPad, true);
    return () => releaseDrive(touchPad, true);
  }, []);
  const hold = (event: { preventDefault: () => void; currentTarget: HTMLButtonElement; pointerId: number }) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const press = (steer: number) => (event: { preventDefault: () => void; currentTarget: HTMLButtonElement; pointerId: number }) => {
    hold(event);
    touchPad.steer = steer;
  };
  const drop = () => {
    touchPad.steer = 0;
  };
  const pad =
    "pointer-events-auto touch-none select-none toy-press grid place-items-center rounded-2xl [-webkit-touch-callout:none] [-webkit-user-select:none]";
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-between p-4 pb-safe">
      <button
        type="button"
        aria-label="Steer left"
        className={`${pad} h-20 w-[6.25rem] bg-bg/75 text-fg`}
        onPointerDown={press(1)}
        onPointerUp={drop}
        onPointerCancel={drop}
        onContextMenu={(event) => event.preventDefault()}
      >
        <PadMark kind="left" />
      </button>
      <button
        type="button"
        aria-label="Reverse"
        className={`${pad} h-16 w-20 bg-primary text-primary-fg`}
        onPointerDown={(event) => {
          hold(event);
          touchPad.brake = true;
        }}
        onPointerUp={() => {
          touchPad.brake = false;
        }}
        onPointerCancel={() => {
          touchPad.brake = false;
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <PadMark kind="reverse" />
      </button>
      <button
        type="button"
        aria-label="Steer right"
        className={`${pad} h-20 w-[6.25rem] bg-bg/75 text-fg`}
        onPointerDown={press(-1)}
        onPointerUp={drop}
        onPointerCancel={drop}
        onContextMenu={(event) => event.preventDefault()}
      >
        <PadMark kind="right" />
      </button>
    </div>
  );
}

function Results({
  cars,
  me,
  open,
  votes,
  choices,
  onVote,
  onMenu,
}: {
  cars: Racer[];
  me: string;
  open: boolean;
  votes: Record<string, string>;
  choices: { id: string; name: string; blurb: string }[];
  onVote: (trackId: string) => void;
  onMenu: () => void;
}) {
  const ranked = [...cars].sort((a, b) => a.place - b.place);
  const humans = cars.filter((car) => !car.bot);
  const waiting = humans.filter((car) => !votes[car.id]);
  return (
    <div className="absolute inset-0 z-20 flex items-end justify-center bg-bg/55 p-4 sm:items-center">
      <section className="max-h-[88%] w-full max-w-md overflow-y-auto rounded-3xl border border-border bg-surface p-5">
        <div className="flex items-center gap-2 text-accent">
          <Flag className="size-5" />
          <p className="text-sm font-extrabold tracking-wide uppercase">Podium</p>
        </div>
        <h2 className="font-display text-4xl text-fg">That's the table</h2>
        <ol className="mt-3 grid gap-2">
          {ranked.map((car) => (
            <li
              key={car.id}
              className={`flex items-center justify-between rounded-2xl px-3 py-2 ${car.id === me ? "bg-accent text-accent-fg" : "bg-raised text-fg"}`}
            >
              <span className="font-extrabold">
                {ordinal(car.place)} {car.name}
              </span>
              <span className="text-sm font-bold tabular-nums">{car.finished ? formatTime(car.finishTime) : "DNF"}</span>
            </li>
          ))}
        </ol>
        <h3 className="mt-4 font-display text-2xl text-fg">Next table</h3>
        <p className="text-sm text-muted">
          {open
            ? humans.length > 1
              ? "Everyone still here gets a vote. The most votes wins."
              : "Pick the next table."
            : "Waiting for the rest of the table to finish."}
        </p>
        <div className="mt-3 grid gap-2">
          {choices.map((track) => {
            const picked = humans.filter((car) => votes[car.id] === track.id);
            const mine = votes[me] === track.id;
            return (
              <button
                key={track.id}
                type="button"
                disabled={!open}
                onClick={() => onVote(track.id)}
                className={`toy-press rounded-2xl border px-3 py-2 text-left disabled:opacity-50 ${mine ? "border-accent bg-raised" : "border-border bg-bg/40"}`}
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="font-extrabold text-fg">{track.name}</span>
                  <span className="rounded-full bg-accent px-2 py-0.5 text-sm font-extrabold text-accent-fg">{picked.length}</span>
                </span>
                <span className="block text-sm text-muted">{picked.length ? picked.map((car) => car.name).join(", ") : track.blurb}</span>
              </button>
            );
          })}
        </div>
        {open && humans.length > 1 ? (
          <p className="mt-3 text-sm font-bold text-muted">
            {waiting.length ? `Still voting: ${waiting.map((car) => car.name).join(", ")}` : "Votes are in."}
          </p>
        ) : null}
        <button type="button" onClick={onMenu} className="toy-press mt-4 h-12 w-full rounded-2xl border border-border bg-raised font-extrabold text-fg">
          Leave
        </button>
      </section>
    </div>
  );
}
