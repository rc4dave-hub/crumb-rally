import type { PeerInfo } from "./p2p";

/** What the Android shell exposes. Absent in a normal browser. */
export type CrumbLan = {
  startHost(json: string): void;
  updateHost(json: string): void;
  stopHost(): void;
  /** JSON array of hosts heard on the Wi-Fi in the last few seconds. */
  scan(): string;
  /** Direct race link to the host phone. The UDP beacon is only for finding it. */
  connect?(host: string, port: number): void;
  hangup?(): void;
  send?(json: string): void;
  /** Broadcast a small JSON packet to every phone on this Wi-Fi. */
  shout?(json: string): void;
  /** Queued packets since the last frame. A JSON array. */
  drain?(): string;
};

declare global {
  interface Window {
    CrumbLan?: CrumbLan;
  }
}

export function crumbLan(): CrumbLan | null {
  if (typeof window === "undefined") return null;
  return window.CrumbLan ?? null;
}

/** Same methods the race loop uses on a WebRTC room. */
export type RaceLink = {
  join(): Promise<void>;
  close(): void;
  broadcast(data: unknown): void;
  send(data: unknown, peerId?: string): void;
  pump?(): void;
};

let lanBase = "";

export function setLanBase(url: string): void {
  lanBase = url.replace(/\/$/, "");
}

export function getLanBase(): string {
  return lanBase;
}

export const GAME_PORT = 8789;

/** Open the direct link used for the race. Discovery stays on the beacon. */
export function linkHost(ip: string, port = GAME_PORT): void {
  crumbLan()?.connect?.(ip, port);
}

export function unlinkHost(): void {
  crumbLan()?.hangup?.();
}

type LanOpts = {
  base: string;
  room: string;
  selfId: string;
  name?: string;
  onPeersChanged?: (peers: PeerInfo[]) => void;
  onMessage?: (from: string, data: unknown) => void;
};

type LanMsg = { id: number; from: string; stamp?: string; data: unknown };
type LanPoll = { peers: { id: string; name: string }[]; msgs: LanMsg[] };

const POLL_MS = 250;

type PushFn = (room: string, from: string, to: string, stamp: string, raw: string) => void;

/**
 * Game traffic through the host phone's LAN server. No STUN, no internet.
 * The host announces itself with a UDP beacon; everyone else polls that phone.
 * On Android, UDP packets are handed to the page the moment they arrive.
 */
export class LanRoom implements RaceLink {
  private cursor = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private fingerprint = "";
  private localSeq = 1;
  private seen = new Set<string>();

  constructor(private readonly opts: LanOpts) {}

  async join(): Promise<void> {
    const hook = window as Window & { __crumbPush?: PushFn };
    hook.__crumbPush = (room, from, to, stamp, raw) => this.takePush(room, from, to, stamp, raw);
    const native = crumbLan();
    const host = window.location.hostname;
    if (native?.connect && host && host !== "127.0.0.1" && host !== "localhost") {
      linkHost(host, GAME_PORT);
    }
    await this.poll();
  }

  close(): void {
    this.closed = true;
    unlinkHost();
    const hook = window as Window & { __crumbPush?: PushFn };
    if (hook.__crumbPush) delete hook.__crumbPush;
    if (this.timer) clearTimeout(this.timer);
    void fetch(`${this.opts.base}/api/lan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "leave", room: this.opts.room, from: this.opts.selfId }),
      keepalive: true,
    }).catch(() => {});
  }

  broadcast(data: unknown): void {
    this.say("*", data);
  }

  send(data: unknown, peerId?: string): void {
    this.say(peerId ?? "*", data);
  }

  pump(): void {
    const raw = crumbLan()?.drain?.();
    if (!raw || raw === "[]") return;
    let batch: { room: string; from: string; to: string; stamp: string; data: string }[];
    try {
      batch = JSON.parse(raw) as { room: string; from: string; to: string; stamp: string; data: string }[];
    } catch {
      return;
    }
    for (const item of batch) this.takePush(item.room, item.from, item.to, item.stamp, item.data);
  }

  private say(to: string, data: unknown): void {
    const id = `${this.opts.selfId}-${this.localSeq++}`;
    const native = crumbLan();
    const packet = JSON.stringify({ op: "say", room: this.opts.room, from: this.opts.selfId, to, id, data });
    if (native?.send) {
      native.send(packet);
      return;
    }
    native?.shout?.(packet);
    void fetch(`${this.opts.base}/api/lan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        op: "say",
        room: this.opts.room,
        from: this.opts.selfId,
        to,
        data,
      }),
    }).catch(() => {});
  }

  private async poll(): Promise<void> {
    if (this.closed) return;
    const native = crumbLan();
    const packet = JSON.stringify({
      op: "peer",
      room: this.opts.room,
      id: this.opts.selfId,
      name: this.opts.name ?? "",
    });
    if (native?.send) native.send(packet);
    else native?.shout?.(packet);
    try {
      const params = new URLSearchParams({
        room: this.opts.room,
        peer: this.opts.selfId,
        name: this.opts.name ?? "",
        since: String(this.cursor),
      });
      const res = await fetch(`${this.opts.base}/api/lan?${params}`);
      if (res.ok && !this.closed) {
        const body = (await res.json()) as LanPoll;
        const fingerprint = body.peers.map((peer) => `${peer.id}:${peer.name}`).join("|");
        if (fingerprint !== this.fingerprint) {
          this.fingerprint = fingerprint;
          this.opts.onPeersChanged?.(
            body.peers
              .filter((peer) => peer.id !== this.opts.selfId)
              .map((peer) => ({
                id: peer.id,
                name: peer.name,
                connectionState: "connected",
                candidateType: "host",
                rttMs: null,
              })),
          );
        }
        for (const msg of body.msgs) {
          this.cursor = Math.max(this.cursor, msg.id);
          this.deliver(msg.stamp || `n${msg.id}`, msg.from, msg.data);
        }
      }
    } catch {
      // The next poll retries. A missing host just means nobody is beaconing.
    }
    if (!this.closed) this.timer = setTimeout(() => void this.poll(), POLL_MS);
  }

  private takePush(room: string, from: string, to: string, stamp: string, raw: string): void {
    if (this.closed || room !== this.opts.room) return;
    if (to !== "*" && to !== this.opts.selfId) return;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    this.deliver(stamp, from, data);
  }

  private deliver(stamp: string, from: string, data: unknown): void {
    if (stamp) {
      if (this.seen.has(stamp)) return;
      if (this.seen.size > 500) this.seen.clear();
      this.seen.add(stamp);
    }
    if (from !== this.opts.selfId) this.opts.onMessage?.(from, data);
  }
}
