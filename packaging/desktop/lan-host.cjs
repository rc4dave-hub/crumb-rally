"use strict";

const dgram = require("node:dgram");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");

const HTTP_PORT = 8787;
const BEACON_PORT = 8788;
const GAME_PORT = 8789;
const BEACON_MARK = "CRUMB1";
const GAME_MARK = "CRUMB2";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isLocalAddress(address) {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const item of entries || []) {
      if (item.family === "IPv4" && item.address === address) return true;
    }
  }
  return address === "127.0.0.1" || address === "0.0.0.0";
}

function makeLanHost() {
  let httpServer;
  let udp;
  let tcpServer;
  let upstream;
  let hosting = false;
  let running = false;
  let beacon = {};
  let beaconTimer;
  let udpTargets = [];
  let targetsAt = 0;
  let sequence = 0;
  let localSequence = 1;
  const peers = new Map();
  const heard = new Map();
  const notes = [];
  const clients = new Set();
  const inbox = [];
  const udpSeen = new Set();

  function validId(value) {
    return typeof value === "string" && ID_RE.test(value);
  }

  function prune() {
    const now = Date.now();
    for (const [key, peer] of peers) if (now - peer.seen > 8000) peers.delete(key);
    for (const [key, item] of heard) if (now - item.at > 5000) heard.delete(key);
    while (notes.length && now - notes[0].at > 12000) notes.shift();
    while (notes.length > 400) notes.shift();
  }

  function getBroadcastAddresses() {
    const now = Date.now();
    if (now - targetsAt < 2000 && udpTargets.length) return udpTargets;
    const found = [];
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const item of entries || []) {
        if (item.family !== "IPv4" || item.internal || !item.address || !item.netmask) continue;
        const address = item.address.split(".").map(Number);
        const mask = item.netmask.split(".").map(Number);
        if (address.length !== 4 || mask.length !== 4) continue;
        const broadcast = address.map((octet, i) => (octet & mask[i]) | (255 ^ mask[i])).join(".");
        if (broadcast !== "0.0.0.0" && !found.includes(broadcast)) found.push(broadcast);
      }
    }
    if (!found.length) found.push("255.255.255.255");
    udpTargets = found;
    targetsAt = now;
    return found;
  }

  function udpSend(payload) {
    if (!udp || !running) return;
    const bytes = Buffer.from(payload, "utf8");
    for (const address of getBroadcastAddresses()) {
      udp.send(bytes, BEACON_PORT, address, () => {});
    }
  }

  function broadcastBeacon() {
    if (hosting) udpSend(BEACON_MARK + JSON.stringify(beacon));
  }

  function appendNote(room, from, to, data, stamp) {
    const id = ++sequence;
    notes.push({ id, room, from, to: to || "*", data, stamp: stamp || "h" + id, at: Date.now() });
    prune();
  }

  function queuePush(room, from, to, stamp, data) {
    inbox.push({ room, from, to, stamp, data: JSON.stringify(data) });
    while (inbox.length > 90) inbox.shift();
  }

  function relayTcp(line, except) {
    if (!hosting) return;
    const data = line.endsWith("\n") ? line : line + "\n";
    for (const socket of clients) {
      if (socket === except || socket.destroyed) continue;
      if (!socket.write(data)) socket.once("drain", () => {});
    }
  }

  function takeGame(raw, sourceSocket) {
    let packet;
    try { packet = JSON.parse(raw); } catch { return; }
    if (!packet || typeof packet !== "object" || !validId(packet.room)) return;
    const now = Date.now();
    if (packet.op === "peer") {
      if (!validId(packet.id)) return;
      peers.set(packet.room + "|" + packet.id, {
        id: packet.id,
        name: String(packet.name || "").slice(0, 64),
        seen: now
      });
      return;
    }
    if (packet.op !== "say" || !validId(packet.from)) return;
    const stamp = String(packet.id || "");
    if (!stamp || udpSeen.has(stamp)) return;
    udpSeen.add(stamp);
    if (udpSeen.size > 800) udpSeen.clear();
    if (!packet.data || typeof packet.data !== "object" || Array.isArray(packet.data)) return;
    const data = JSON.stringify(packet.data);
    if (data.length > 64000) return;
    const to = packet.to === "*" ? "*" : String(packet.to || "*");
    appendNote(packet.room, packet.from, to, packet.data, stamp);
    queuePush(packet.room, packet.from, to, stamp, packet.data);
    if (hosting && sourceSocket) relayTcp(JSON.stringify({
      op: "say", room: packet.room, from: packet.from, to, id: stamp, data: packet.data
    }), sourceSocket);
    else if (hosting) relayTcp(JSON.stringify({
      op: "say", room: packet.room, from: packet.from, to, id: stamp, data: packet.data
    }));
  }

  function closeUpstream() {
    if (upstream) {
      const old = upstream;
      upstream = undefined;
      old.destroy();
    }
  }

  function attachTcp(socket, isUpstream) {
    socket.setNoDelay(true);
    socket.setKeepAlive(true);
    if (!isUpstream) clients.add(socket);
    let pending = "";
    socket.on("data", chunk => {
      pending += chunk.toString("utf8");
      if (pending.length > 256000) { socket.destroy(); return; }
      let index;
      while ((index = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, index).trim();
        pending = pending.slice(index + 1);
        if (line) takeGame(line, socket);
      }
    });
    socket.on("close", () => {
      clients.delete(socket);
      if (socket === upstream) upstream = undefined;
    });
    socket.on("error", () => {
      clients.delete(socket);
      if (socket === upstream) upstream = undefined;
    });
  }

  function sendGameLine(json) {
    if (typeof json !== "string" || !json || json.length > 12000) return;
    const line = json.replace(/[\r\n]/g, " ") + "\n";
    if (hosting) {
      relayTcp(line);
    } else if (upstream && !upstream.destroyed) {
      upstream.write(line);
    }
  }

  function shoutGame(json) {
    if (typeof json !== "string" || json.length > 12000) return;
    udpSend(GAME_MARK + json);
  }

  function scan() {
    prune();
    return JSON.stringify(Array.from(heard.values(), item => item.body));
  }

  function drain() {
    const batch = inbox.splice(0, inbox.length);
    return JSON.stringify(batch);
  }

  function startHost(json) {
    hosting = true;
    updateHost(json);
  }

  function updateHost(json) {
    try {
      const value = JSON.parse(json || "{}");
      beacon = { ...value, port: HTTP_PORT, game: GAME_PORT };
    } catch {
      beacon = { port: HTTP_PORT, game: GAME_PORT };
    }
    if (hosting) broadcastBeacon();
  }

  function stopHost() {
    hosting = false;
    closeUpstream();
    for (const socket of clients) socket.destroy();
    clients.clear();
  }

  function connect(host, port = GAME_PORT) {
    if (upstream && !upstream.destroyed) return;
    closeUpstream();
    if (typeof host !== "string" || !host || !Number.isInteger(Number(port))) return;
    const socket = net.createConnection({ host, port: Number(port) });
    upstream = socket;
    attachTcp(socket, true);
    socket.on("error", () => { if (upstream === socket) upstream = undefined; });
  }

  function httpResponse(res, status, body) {
    const data = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": data.length,
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Allow-Private-Network": "true",
      "Cache-Control": "no-store",
      "Connection": "close"
    });
    res.end(data);
  }

  function poll(url) {
    prune();
    const room = url.searchParams.get("room") || "";
    const peer = url.searchParams.get("peer") || "";
    const name = (url.searchParams.get("name") || "").slice(0, 64);
    const since = Math.max(0, Number.parseInt(url.searchParams.get("since") || "0", 10) || 0);
    if (!validId(room) || !validId(peer)) return { peers: [], msgs: [] };
    peers.set(room + "|" + peer, { id: peer, name, seen: Date.now() });
    const roster = [];
    for (const [key, item] of peers) {
      if (key.startsWith(room + "|") && Date.now() - item.seen <= 8000) {
        roster.push({ id: item.id, name: item.name });
      }
    }
    const msgs = notes.filter(note =>
      note.id > since && note.room === room && note.from !== peer &&
      (note.to === "*" || note.to === peer)
    ).map(note => ({ id: note.id, from: note.from, stamp: note.stamp, data: note.data }));
    return { peers: roster, msgs };
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 200000) throw new Error("Request body too large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  async function post(req, res) {
    let message;
    try { message = JSON.parse(await readBody(req)); }
    catch { httpResponse(res, 400, { ok: false }); return; }
    const op = String(message.op || "");
    const room = String(message.room || "");
    const from = String(message.from || "");
    if (!validId(room) || !validId(from)) { httpResponse(res, 400, { ok: false }); return; }
    if (op === "leave") {
      peers.delete(room + "|" + from);
    } else if (op === "say") {
      const data = message.data;
      const encoded = JSON.stringify(data);
      if (!data || typeof data !== "object" || encoded.length > 64000) {
        httpResponse(res, 400, { ok: false }); return;
      }
      appendNote(room, from, String(message.to || "*"), data);
    }
    httpResponse(res, 200, { ok: true });
  }

  async function handleHttp(req, res) {
    if (req.method === "OPTIONS") { httpResponse(res, 204, ""); return; }
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/beacon" && req.method === "GET") {
      httpResponse(res, 200, hosting ? { hosts: [beacon] } : { hosts: [] });
      return;
    }
    if (url.pathname === "/api/lan" && req.method === "GET") {
      httpResponse(res, 200, poll(url));
      return;
    }
    if (url.pathname === "/api/lan" && req.method === "POST") {
      await post(req, res);
      return;
    }
    httpResponse(res, 404, { error: "not found" });
  }

  async function start() {
    if (running) return;
    running = true;
    udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
    udp.on("message", (buffer, remote) => {
      if (isLocalAddress(remote.address)) return;
      const text = buffer.toString("utf8");
      if (text.startsWith(GAME_MARK)) {
        takeGame(text.slice(GAME_MARK.length));
        return;
      }
      if (!text.startsWith(BEACON_MARK)) return;
      try {
        const body = JSON.parse(text.slice(BEACON_MARK.length));
        heard.set(remote.address, { body: { ...body, ip: remote.address, port: body.port || HTTP_PORT }, at: Date.now() });
      } catch {}
    });
    await new Promise((resolve, reject) => {
      udp.once("error", reject);
      udp.bind(BEACON_PORT, "0.0.0.0", () => {
        udp.removeListener("error", reject);
        udp.setBroadcast(true);
        resolve();
      });
    });
    tcpServer = net.createServer(socket => attachTcp(socket, false));
    await new Promise((resolve, reject) => {
      tcpServer.once("error", reject);
      tcpServer.listen(GAME_PORT, "0.0.0.0", () => resolve());
    });
    httpServer = http.createServer((req, res) => {
      handleHttp(req, res).catch(() => {
        if (!res.headersSent) httpResponse(res, 500, { error: "server error" });
        else res.destroy();
      });
    });
    await new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(HTTP_PORT, "0.0.0.0", () => resolve());
    });
    beaconTimer = setInterval(broadcastBeacon, 1000);
  }

  async function stop() {
    running = false;
    stopHost();
    if (beaconTimer) clearInterval(beaconTimer);
    beaconTimer = undefined;
    for (const socket of clients) socket.destroy();
    clients.clear();
    if (udp) { try { udp.close(); } catch {} udp = undefined; }
    for (const server of [tcpServer, httpServer]) {
      if (server) await new Promise(resolve => server.close(() => resolve())).catch(() => {});
    }
    tcpServer = undefined;
    httpServer = undefined;
  }

  return { start, stop, startHost, updateHost, stopHost, scan, drain, connect, hangup: closeUpstream, send: sendGameLine, shout: shoutGame };
}

module.exports = { makeLanHost };
