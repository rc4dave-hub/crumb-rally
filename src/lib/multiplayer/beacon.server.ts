/**
 * Same-network host directory. Phones never see a room code.
 * A host beacons; joiners only receive hosts that share their public address,
 * and a private /24 when both sides managed to learn one.
 * The race itself is WebRTC between the phones — this route only lists hosts.
 */
import { z } from "zod";
import { getSql, type Sql } from "@/lib/db";

const ID = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const TRACK = z.string().regex(/^[a-z0-9-]{1,32}$/);
const SUBNET = z
  .string()
  .regex(/^(?:10\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3})$/)
  .nullable();

const pulseSchema = z.object({
  op: z.literal("pulse"),
  hostId: ID,
  room: ID,
  name: z.string().trim().min(1).max(24),
  track: TRACK,
  players: z.number().int().min(1).max(6),
  status: z.enum(["lobby", "racing"]),
  subnet: SUBNET.optional(),
});
const leaveSchema = z.object({ op: z.literal("leave"), hostId: ID });
const postSchema = z.discriminatedUnion("op", [pulseSchema, leaveSchema]);

const TTL_SECONDS = 10;

const globalRef = globalThis as typeof globalThis & {
  __beaconSchemaPromise__?: Promise<void>;
};

function ensureSchema(sql: Sql): Promise<void> {
  globalRef.__beaconSchemaPromise__ ??= (async () => {
    await sql.query(
      `CREATE TABLE IF NOT EXISTS lan_beacons (
         host_id TEXT PRIMARY KEY,
         room TEXT NOT NULL,
         name TEXT NOT NULL,
         track TEXT NOT NULL,
         net_key TEXT NOT NULL,
         subnet TEXT,
         players INTEGER NOT NULL,
         status TEXT NOT NULL,
         last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    await sql.query(`CREATE INDEX IF NOT EXISTS lan_beacons_net ON lan_beacons (net_key, last_seen)`);
  })().catch((err) => {
    globalRef.__beaconSchemaPromise__ = undefined;
    throw err;
  });
  return globalRef.__beaconSchemaPromise__;
}

function clientIp(request: Request): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  return "local";
}

async function netKey(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`crumb-rally|${ip}`));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export type BeaconRow = {
  hostId: string;
  room: string;
  name: string;
  track: string;
  players: number;
  status: "lobby" | "racing";
};

async function handleGet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const subnetRaw = url.searchParams.get("subnet");
  const subnet = subnetRaw && SUBNET.safeParse(subnetRaw).success ? subnetRaw : null;
  const sql = await getSql();
  await ensureSchema(sql);
  await sql.query(`DELETE FROM lan_beacons WHERE last_seen < now() - make_interval(secs => $1)`, [TTL_SECONDS]);
  const key = await netKey(clientIp(request));
  const rows = await sql.query<{
    host_id: string;
    room: string;
    name: string;
    track: string;
    players: number;
    status: string;
  }>(
    `SELECT host_id, room, name, track, players, status FROM lan_beacons
     WHERE net_key = $1
       AND last_seen > now() - make_interval(secs => $2)
       AND ($3::text IS NULL OR subnet IS NULL OR subnet = $3)
     ORDER BY last_seen DESC
     LIMIT 8`,
    [key, TTL_SECONDS, subnet],
  );
  const hosts: BeaconRow[] = rows.map((r) => ({
    hostId: r.host_id,
    room: r.room,
    name: r.name,
    track: r.track,
    players: Number(r.players),
    status: r.status === "racing" ? "racing" : "lobby",
  }));
  return json({ hosts });
}

async function handlePost(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid JSON" }, 400);
  }
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) return json({ error: "invalid request" }, 400);
  const sql = await getSql();
  await ensureSchema(sql);
  const msg = parsed.data;
  if (msg.op === "leave") {
    await sql.query(`DELETE FROM lan_beacons WHERE host_id = $1`, [msg.hostId]);
    return json({ ok: true });
  }
  const key = await netKey(clientIp(request));
  await sql.query(
    `INSERT INTO lan_beacons (host_id, room, name, track, net_key, subnet, players, status, last_seen)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
     ON CONFLICT (host_id) DO UPDATE SET
       room = EXCLUDED.room,
       name = EXCLUDED.name,
       track = EXCLUDED.track,
       net_key = EXCLUDED.net_key,
       subnet = EXCLUDED.subnet,
       players = EXCLUDED.players,
       status = EXCLUDED.status,
       last_seen = now()`,
    [msg.hostId, msg.room, msg.name.slice(0, 24), msg.track, key, msg.subnet ?? null, msg.players, msg.status],
  );
  return json({ ok: true });
}

export async function handleBeacon(request: Request): Promise<Response> {
  try {
    if (request.method === "GET") return await handleGet(request);
    if (request.method === "POST") return await handlePost(request);
    return json({ error: "method not allowed" }, 405);
  } catch (error) {
    console.error("[beacon] error:", error);
    return json({ error: "beacon failed" }, 500);
  }
}
