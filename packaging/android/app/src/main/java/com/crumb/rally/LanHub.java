package com.crumb.rally;

import android.content.Context;
import android.net.wifi.WifiManager;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

/** Local HTTP game + UDP beacon. Nothing leaves the Wi-Fi. */
public final class LanHub {
    static final int PORT = 8787;
    static final int BEACON_PORT = 8788;
    static final int GAME_PORT = 8789;
    private static final String MARK = "CRUMB1";

    private final Context context;
    private final ExecutorService pool = Executors.newFixedThreadPool(6);
    private final Map<String, Peer> peers = new ConcurrentHashMap<>();
    private final Map<String, Heard> heard = new ConcurrentHashMap<>();
    private final List<Note> notes = Collections.synchronizedList(new ArrayList<>());
    private final AtomicInteger seq = new AtomicInteger();
    private final Map<String, RtcPeer> rtcPeers = new ConcurrentHashMap<>();
    private final Map<Long, RtcSignal> rtcSignals = new ConcurrentHashMap<>();
    private final AtomicLong rtcSeq = new AtomicLong(1);

    private volatile boolean running;
    private volatile boolean hosting;
    private volatile boolean shouting;
    private volatile String beacon = "{}";
    private ServerSocket http;
    private DatagramSocket ears;
    private DatagramSocket mouth;
    private WifiManager.MulticastLock multicast;

    LanHub(Context context) {
        this.context = context.getApplicationContext();
    }

    private final ExecutorService udpSend = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "crumb-udp");
        thread.setDaemon(true);
        return thread;
    });
    private final java.util.Set<String> udpSeen = java.util.Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    private volatile InetAddress[] targets = new InetAddress[0];
    private volatile long targetsAt;
    private final ArrayDeque<String> inbox = new ArrayDeque<>();
    private final ArrayDeque<byte[]> outbound = new ArrayDeque<>();
    private final List<Socket> clients = Collections.synchronizedList(new ArrayList<>());
    private volatile Socket upstream;
    private volatile GameSink sink;
    private DatagramSocket game;
    private ServerSocket gameListen;

    interface GameSink {
        void onGame(String room, String from, String to, String stamp, String data);
    }

    void setSink(GameSink sink) {
        this.sink = sink;
    }

    void start() {
        if (running) return;
        running = true;
        try {
            WifiManager wifi = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                multicast = wifi.createMulticastLock("crumb-rally");
                multicast.setReferenceCounted(false);
                multicast.acquire();
            }
        } catch (RuntimeException ignored) {
            // Beacon still works on many devices without the lock.
        }
        try {
            http = new ServerSocket();
            http.setReuseAddress(true);
            http.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), PORT));
        } catch (Exception ignored) {
            return;
        }
        pool.execute(this::acceptLoop);
        pool.execute(this::listenBeacons);
        Thread games = new Thread(this::acceptGames, "crumb-games");
        games.setDaemon(true);
        games.start();
        Thread writer = new Thread(this::writeLoop, "crumb-write");
        writer.setDaemon(true);
        writer.start();
    }

    void startHost(String json) {
        hosting = true;
        updateHost(json);
    }

    void updateHost(String json) {
        try {
            JSONObject obj = new JSONObject(json);
            obj.put("port", PORT);
            obj.put("game", GAME_PORT);
            beacon = obj.toString();
        } catch (Exception ignored) {
            beacon = json == null ? "{}" : json;
        }
        if (!shouting) {
            shouting = true;
            pool.execute(this::shout);
        }
    }

    void stopHosting() {
        hosting = false;
        disconnect();
        List<Socket> copy;
        synchronized (clients) {
            copy = new ArrayList<>(clients);
            clients.clear();
        }
        for (Socket socket : copy) {
            try {
                socket.close();
            } catch (Exception ignored) {
            }
        }
    }

    void connectHost(String host, int port) {
        Socket current = upstream;
        if (current != null && current.isConnected() && !current.isClosed()) return;
        disconnect();
        if (host == null || host.isEmpty()) return;
        try {
            Socket socket = new Socket();
            socket.setTcpNoDelay(true);
            socket.setKeepAlive(true);
            socket.connect(new InetSocketAddress(host, port), 2500);
            upstream = socket;
            Thread thread = new Thread(() -> readSocket(socket), "crumb-up");
            thread.setDaemon(true);
            thread.start();
        } catch (Exception ignored) {
        }
    }

    void disconnect() {
        Socket socket = upstream;
        upstream = null;
        if (socket != null) {
            try {
                socket.close();
            } catch (Exception ignored) {
            }
        }
    }

    /** Race traffic. UDP is only the beacon; this is a direct link to the host. */
    void sendGameLine(String json) {
        if (json == null || json.isEmpty() || json.length() > 12000) return;
        byte[] data = (json.replace('\n', ' ') + "\n").getBytes(StandardCharsets.UTF_8);
        synchronized (outbound) {
            outbound.add(data);
            while (outbound.size() > 40) outbound.removeFirst();
            outbound.notifyAll();
        }
    }

    String scan() {
        long now = System.currentTimeMillis();
        JSONArray list = new JSONArray();
        for (Heard item : heard.values()) {
            if (now - item.at > 5000) continue;
            list.put(item.body);
        }
        return list.toString();
    }

    private void acceptLoop() {
        try {
            while (running) {
                Socket socket = http.accept();
                pool.execute(() -> handle(socket));
            }
        } catch (Exception ignored) {
            // The activity is going away, or the port is already ours.
        }
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(4000);
            InputStream in = socket.getInputStream();
            ByteArrayOutputStream head = new ByteArrayOutputStream();
            int matched = 0;
            int b;
            while ((b = in.read()) >= 0 && head.size() < 16384) {
                head.write(b);
                if (b == "\r\n\r\n".charAt(matched)) {
                    matched += 1;
                    if (matched == 4) break;
                } else {
                    matched = b == '\r' ? 1 : 0;
                }
            }
            String header = head.toString(StandardCharsets.UTF_8);
            String[] lines = header.split("\r?\n");
            if (lines.length == 0) return;
            String[] parts = lines[0].split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String target = parts[1];
            int q = target.indexOf('?');
            String path = q >= 0 ? target.substring(0, q) : target;
            String query = q >= 0 ? target.substring(q + 1) : "";
            int length = 0;
            for (String line : lines) {
                int colon = line.indexOf(':');
                if (colon > 0 && line.substring(0, colon).trim().equalsIgnoreCase("Content-Length")) {
                    length = Integer.parseInt(line.substring(colon + 1).trim());
                }
            }
            byte[] body = length > 0 && length < 200_000 ? readFully(in, length) : new byte[0];
            if ("OPTIONS".equals(method)) {
                write(socket, 204, "text/plain", new byte[0]);
                return;
            }
            if ("/api/lan".equals(path)) {
                byte[] json = "GET".equals(method) ? poll(query) : post(body);
                write(socket, 200, "application/json", json);
                return;
            }
            if ("/api/rtc".equals(path)) {
                byte[] json = "GET".equals(method) ? rtcGet(query) : rtcPost(body);
                write(socket, 200, "application/json", json);
                return;
            }
            if ("/api/beacon".equals(path) && hosting) {
                write(socket, 200, "application/json", ("{\"hosts\":[" + beacon + "]}").getBytes(StandardCharsets.UTF_8));
                return;
            }
            serveFile(socket, path);
        } catch (Exception ignored) {
            // One bad request should not take down the hub.
        } finally {
            try {
                socket.close();
            } catch (Exception ignored) {
            }
        }
    }

    private byte[] poll(String query) throws Exception {
        String room = param(query, "room");
        String peer = param(query, "peer");
        String name = param(query, "name");
        int since = 0;
        try {
            since = Integer.parseInt(param(query, "since"));
        } catch (NumberFormatException ignored) {
        }
        if (!okId(room) || !okId(peer)) return "{\"peers\":[],\"msgs\":[]}".getBytes(StandardCharsets.UTF_8);
        long now = System.currentTimeMillis();
        peers.put(room + "|" + peer, new Peer(peer, name == null ? "" : name, now));
        prune(now);
        JSONArray roster = new JSONArray();
        for (Map.Entry<String, Peer> entry : peers.entrySet()) {
            if (!entry.getKey().startsWith(room + "|")) continue;
            Peer item = entry.getValue();
            if (now - item.seen > 8000) continue;
            JSONObject row = new JSONObject();
            row.put("id", item.id);
            row.put("name", item.name);
            roster.put(row);
        }
        JSONArray msgs = new JSONArray();
        synchronized (notes) {
            for (Note note : notes) {
                if (note.id <= since || !note.room.equals(room)) continue;
                if (note.from.equals(peer)) continue;
                if (!"*".equals(note.to) && !peer.equals(note.to)) continue;
                JSONObject row = new JSONObject();
                row.put("id", note.id);
                row.put("from", note.from);
                row.put("stamp", note.stamp);
                try {
                    row.put("data", new JSONObject(note.data));
                } catch (Exception bad) {
                    continue;
                }
                msgs.put(row);
            }
        }
        JSONObject out = new JSONObject();
        out.put("peers", roster);
        out.put("msgs", msgs);
        return out.toString().getBytes(StandardCharsets.UTF_8);
    }

    private byte[] post(byte[] raw) throws Exception {
        JSONObject msg = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        String op = msg.optString("op");
        String room = msg.optString("room");
        String from = msg.optString("from");
        if (!okId(room) || !okId(from)) return "{\"ok\":false}".getBytes(StandardCharsets.UTF_8);
        if ("leave".equals(op)) {
            peers.remove(room + "|" + from);
        } else if ("say".equals(op)) {
            String data = msg.optJSONObject("data") != null ? msg.getJSONObject("data").toString() : msg.opt("data").toString();
            if (data.length() > 64_000) return "{\"ok\":false}".getBytes(StandardCharsets.UTF_8);
            int id = seq.incrementAndGet();
            notes.add(new Note(id, room, from, msg.optString("to", "*"), data, System.currentTimeMillis(), "h" + id));
        }
        return "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
    }

    private byte[] rtcGet(String query) {
        try {
            pruneRtc();
            Map<String, String> q = queryMap(query);
            String room = q.getOrDefault("room", "");
            String peer = q.getOrDefault("peer", "");
            String name = q.getOrDefault("name", "");
            long since = 0;
            try {
                since = Long.parseLong(q.getOrDefault("since", "0"));
            } catch (NumberFormatException ignored) {
            }
            if (!okId(room) || !okId(peer) || name.length() > 64) return "{\"error\":\"invalid query\"}".getBytes(StandardCharsets.UTF_8);
            rtcPeers.put(room + "|" + peer, new RtcPeer(room, peer, name, System.currentTimeMillis()));
            JSONArray roster = new JSONArray();
            long now = System.currentTimeMillis();
            for (RtcPeer item : rtcPeers.values()) {
                if (item.room.equals(room) && now - item.at < 30_000) {
                    roster.put(new JSONObject().put("id", item.id).put("name", item.name));
                }
            }
            List<RtcSignal> mine = new ArrayList<>();
            for (RtcSignal signal : rtcSignals.values()) {
                if (signal.room.equals(room) && signal.to.equals(peer) && signal.id > since && now - signal.at < 60_000) {
                    mine.add(signal);
                }
            }
            mine.sort((a, b) -> Long.compare(a.id, b.id));
            JSONArray inbox = new JSONArray();
            int n = Math.min(200, mine.size());
            for (int i = 0; i < n; i++) {
                RtcSignal signal = mine.get(i);
                Object payload;
                try {
                    payload = new JSONTokener(signal.payload).nextValue();
                } catch (Exception bad) {
                    payload = signal.payload;
                }
                inbox.put(new JSONObject().put("id", signal.id).put("from", signal.from).put("kind", signal.kind).put("payload", payload));
            }
            return new JSONObject().put("peers", roster).put("signals", inbox).toString().getBytes(StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "{\"error\":\"rtc\"}".getBytes(StandardCharsets.UTF_8);
        }
    }

    private byte[] rtcPost(byte[] raw) {
        try {
            JSONObject msg = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            String op = msg.optString("op");
            if ("leave".equals(op)) {
                rtcPeers.remove(msg.optString("room") + "|" + msg.optString("peer"));
                return "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
            }
            if (!"signal".equals(op)) return "{\"error\":\"invalid request\"}".getBytes(StandardCharsets.UTF_8);
            String room = msg.optString("room");
            String from = msg.optString("from");
            String to = msg.optString("to");
            String kind = msg.optString("kind");
            if (!okId(room) || !okId(from) || !okId(to)) return "{\"error\":\"invalid request\"}".getBytes(StandardCharsets.UTF_8);
            if (!"offer".equals(kind) && !"answer".equals(kind) && !"ice".equals(kind)) {
                return "{\"error\":\"invalid request\"}".getBytes(StandardCharsets.UTF_8);
            }
            Object payload = msg.opt("payload");
            if (payload == null) return "{\"error\":\"invalid request\"}".getBytes(StandardCharsets.UTF_8);
            String encoded = String.valueOf(payload);
            if (encoded.length() > 32768) return "{\"error\":\"invalid request\"}".getBytes(StandardCharsets.UTF_8);
            long id = rtcSeq.getAndIncrement();
            rtcSignals.put(id, new RtcSignal(id, room, to, from, kind, encoded, System.currentTimeMillis()));
            return "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "{\"error\":\"invalid JSON\"}".getBytes(StandardCharsets.UTF_8);
        }
    }

    private void pruneRtc() {
        long now = System.currentTimeMillis();
        rtcPeers.values().removeIf(peer -> now - peer.at > 30_000);
        rtcSignals.values().removeIf(signal -> now - signal.at > 60_000);
    }

    private static Map<String, String> queryMap(String query) {
        Map<String, String> out = new ConcurrentHashMap<>();
        if (query == null || query.isEmpty()) return out;
        for (String part : query.split("&")) {
            int eq = part.indexOf('=');
            String key = eq >= 0 ? part.substring(0, eq) : part;
            String value = eq >= 0 ? part.substring(eq + 1) : "";
            try {
                key = java.net.URLDecoder.decode(key, "UTF-8");
                value = java.net.URLDecoder.decode(value, "UTF-8");
            } catch (Exception ignored) {
            }
            out.put(key, value);
        }
        return out;
    }

    private void prune(long now) {
        peers.entrySet().removeIf(entry -> now - entry.getValue().seen > 8000);
        synchronized (notes) {
            Iterator<Note> it = notes.iterator();
            while (it.hasNext()) {
                if (now - it.next().at > 12_000) it.remove();
            }
            while (notes.size() > 400) notes.remove(0);
        }
    }

    private void serveFile(Socket socket, String path) throws Exception {
        String rel = path.equals("/") ? "index.html" : path.replaceFirst("^/", "");
        if (rel.contains("..")) {
            write(socket, 404, "text/plain", "no".getBytes(StandardCharsets.UTF_8));
            return;
        }
        try (InputStream asset = context.getAssets().open(rel)) {
            write(socket, 200, mime(rel), readFully(asset, Integer.MAX_VALUE));
        } catch (Exception missing) {
            write(socket, 404, "text/plain", "missing".getBytes(StandardCharsets.UTF_8));
        }
    }

    private void write(Socket socket, int status, String type, byte[] body) throws Exception {
        String text = status == 204 ? "No Content" : status == 404 ? "Not Found" : "OK";
        String head = "HTTP/1.1 " + status + " " + text + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                + "Access-Control-Allow-Headers: content-type\r\n"
                + "Access-Control-Allow-Private-Network: true\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        OutputStream out = socket.getOutputStream();
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    private void listenBeacons() {
        try {
            ears = new DatagramSocket(null);
            ears.setReuseAddress(true);
            ears.setBroadcast(true);
            ears.bind(new InetSocketAddress(BEACON_PORT));
            byte[] buf = new byte[8192];
            while (running) {
                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                try {
                    ears.receive(packet);
                } catch (Exception closed) {
                    if (!running) break;
                    continue;
                }
                try {
                    if (isSelf(packet.getAddress())) continue;
                    String text = new String(packet.getData(), packet.getOffset(), packet.getLength(), StandardCharsets.UTF_8);
                    if (text.startsWith("CRUMB2")) {
                        takeGame(text.substring(6));
                        continue;
                    }
                    if (!text.startsWith(MARK)) continue;
                    JSONObject obj = new JSONObject(text.substring(MARK.length()));
                    String ip = packet.getAddress().getHostAddress();
                    obj.put("ip", ip);
                    if (!obj.has("port")) obj.put("port", PORT);
                    heard.put(ip, new Heard(obj, System.currentTimeMillis()));
                } catch (Exception ignored) {
                    // One bad packet should not stop discovery.
                }
            }
        } catch (Exception ignored) {
        }
    }

    void shoutGame(String json) {
        if (json == null || json.length() > 12000) return;
        byte[] data = ("CRUMB2" + json).getBytes(StandardCharsets.UTF_8);
        udpSend.execute(() -> sendGame(data));
    }

    private void sendGame(byte[] data) {
        try {
            if (game == null || game.isClosed()) {
                game = new DatagramSocket();
                game.setBroadcast(true);
            }
            refreshTargets();
            boolean sent = false;
            for (InetAddress address : targets) {
                game.send(new DatagramPacket(data, data.length, address, BEACON_PORT));
                sent = true;
            }
            if (!sent) {
                game.send(new DatagramPacket(data, data.length, InetAddress.getByName("255.255.255.255"), BEACON_PORT));
            }
        } catch (Exception ignored) {
        }
    }

    private void refreshTargets() {
        long now = System.currentTimeMillis();
        if (now - targetsAt < 2000 && targets.length > 0) return;
        ArrayList<InetAddress> list = new ArrayList<>();
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (java.net.InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    if (ia.getBroadcast() != null) list.add(ia.getBroadcast());
                }
            }
        } catch (Exception ignored) {
        }
        if (list.isEmpty()) {
            try {
                list.add(InetAddress.getByName("255.255.255.255"));
            } catch (Exception ignored) {
            }
        }
        targets = list.toArray(new InetAddress[0]);
        targetsAt = now;
    }

    private void takeGame(String json) throws Exception {
        JSONObject obj = new JSONObject(json);
        String op = obj.optString("op");
        String room = obj.optString("room");
        if (!okId(room)) return;
        long now = System.currentTimeMillis();
        if ("peer".equals(op)) {
            String id = obj.optString("id");
            if (!okId(id)) return;
            peers.put(room + "|" + id, new Peer(id, obj.optString("name"), now));
            return;
        }
        if (!"say".equals(op)) return;
        String from = obj.optString("from");
        if (!okId(from)) return;
        String stamp = obj.optString("id");
        if (stamp.isEmpty() || !udpSeen.add(stamp)) return;
        if (udpSeen.size() > 800) udpSeen.clear();
        JSONObject data = obj.optJSONObject("data");
        if (data == null) return;
        String raw = data.toString();
        if (raw.length() > 64_000) return;
        int id = seq.incrementAndGet();
        String to = obj.optString("to", "*");
        notes.add(new Note(id, room, from, to, raw, now, stamp));
        JSONObject wrap = new JSONObject();
        wrap.put("room", room);
        wrap.put("from", from);
        wrap.put("to", to);
        wrap.put("stamp", stamp);
        wrap.put("data", raw);
        synchronized (inbox) {
            inbox.add(wrap.toString());
            while (inbox.size() > 90) inbox.removeFirst();
        }
        GameSink current = sink;
        if (current != null) current.onGame(room, from, to, stamp, raw);
    }

    String drain() {
        StringBuilder sb = new StringBuilder();
        sb.append('[');
        synchronized (inbox) {
            boolean first = true;
            while (!inbox.isEmpty()) {
                if (!first) sb.append(',');
                first = false;
                sb.append(inbox.removeFirst());
            }
        }
        sb.append(']');
        return sb.toString();
    }

    private void acceptGames() {
        try {
            gameListen = new ServerSocket();
            gameListen.setReuseAddress(true);
            gameListen.bind(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), GAME_PORT));
            while (running) {
                Socket socket = gameListen.accept();
                socket.setTcpNoDelay(true);
                socket.setKeepAlive(true);
                synchronized (clients) {
                    clients.add(socket);
                }
                Thread thread = new Thread(() -> readSocket(socket), "crumb-peer");
                thread.setDaemon(true);
                thread.start();
            }
        } catch (Exception ignored) {
        }
    }

    private void readSocket(Socket socket) {
        try {
            BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
            String line;
            while ((line = in.readLine()) != null) {
                if (!line.isEmpty()) {
                    try {
                        takeGame(line);
                    } catch (Exception ignored) {
                    }
                }
            }
        } catch (Exception ignored) {
        }
        synchronized (clients) {
            clients.remove(socket);
        }
        if (socket == upstream) upstream = null;
        try {
            socket.close();
        } catch (Exception ignored) {
        }
    }

    private void writeLoop() {
        while (running) {
            byte[] data = null;
            synchronized (outbound) {
                while (outbound.isEmpty() && running) {
                    try {
                        outbound.wait(1000);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                if (!outbound.isEmpty()) data = outbound.removeFirst();
            }
            if (data != null) flushLine(data);
        }
    }

    private void flushLine(byte[] data) {
        if (hosting) {
            List<Socket> copy;
            synchronized (clients) {
                copy = new ArrayList<>(clients);
            }
            for (Socket socket : copy) {
                try {
                    OutputStream out = socket.getOutputStream();
                    out.write(data);
                    out.flush();
                } catch (Exception ignored) {
                    synchronized (clients) {
                        clients.remove(socket);
                    }
                    try {
                        socket.close();
                    } catch (Exception closed) {
                    }
                }
            }
            return;
        }
        Socket socket = upstream;
        if (socket == null) return;
        try {
            OutputStream out = socket.getOutputStream();
            out.write(data);
            out.flush();
        } catch (Exception ignored) {
            upstream = null;
            try {
                socket.close();
            } catch (Exception closed) {
            }
        }
    }

    private void shout() {
        try {
            mouth = new DatagramSocket();
            mouth.setBroadcast(true);
            while (running) {
                if (hosting) {
                    byte[] data = (MARK + beacon).getBytes(StandardCharsets.UTF_8);
                    sendTo(data, InetAddress.getByName("255.255.255.255"));
                    for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                        if (!nif.isUp() || nif.isLoopback()) continue;
                        for (java.net.InterfaceAddress ia : nif.getInterfaceAddresses()) {
                            if (ia.getBroadcast() != null) sendTo(data, ia.getBroadcast());
                        }
                    }
                }
                Thread.sleep(1000);
            }
        } catch (Exception ignored) {
        }
    }

    private void sendTo(byte[] data, InetAddress address) {
        try {
            mouth.send(new DatagramPacket(data, data.length, address, BEACON_PORT));
        } catch (Exception ignored) {
        }
    }

    private boolean isSelf(InetAddress address) {
        if (address.isAnyLocalAddress() || address.isLoopbackAddress()) return true;
        try {
            Enumeration<NetworkInterface> faces = NetworkInterface.getNetworkInterfaces();
            while (faces.hasMoreElements()) {
                Enumeration<InetAddress> addrs = faces.nextElement().getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress local = addrs.nextElement();
                    if (local instanceof Inet4Address && local.equals(address)) return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static String param(String query, String key) {
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq < 0) continue;
            if (decode(pair.substring(0, eq)).equals(key)) return decode(pair.substring(eq + 1));
        }
        return "";
    }

    private static String decode(String value) {
        try {
            return java.net.URLDecoder.decode(value, "UTF-8");
        } catch (Exception error) {
            return value;
        }
    }

    private static boolean okId(String value) {
        return value != null && value.matches("[A-Za-z0-9_-]{1,64}");
    }

    private static byte[] readFully(InputStream in, int max) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int left = max;
        while (left > 0) {
            int n = in.read(buf, 0, Math.min(buf.length, left));
            if (n < 0) break;
            out.write(buf, 0, n);
            left -= n;
            if (max == Integer.MAX_VALUE && n == 0) break;
        }
        return out.toByteArray();
    }

    private static String mime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        return "application/octet-stream";
    }

    private static final class Peer {
        final String id;
        final String name;
        final long seen;
        final String roomKey;

        Peer(String id, String name, long seen) {
            this.id = id;
            this.name = name;
            this.seen = seen;
            this.roomKey = "";
        }
    }

    private static final class Note {
        final int id;
        final String room;
        final String from;
        final String to;
        final String data;
        final long at;
        final String stamp;

        Note(int id, String room, String from, String to, String data, long at, String stamp) {
            this.id = id;
            this.room = room;
            this.from = from;
            this.to = to;
            this.data = data;
            this.at = at;
            this.stamp = stamp;
        }
    }

    private static final class Heard {
        final JSONObject body;
        final long at;

        Heard(JSONObject body, long at) {
            this.body = body;
            this.at = at;
        }
    }

    private static final class RtcPeer {
        final String room;
        final String id;
        final String name;
        final long at;

        RtcPeer(String room, String id, String name, long at) {
            this.room = room;
            this.id = id;
            this.name = name;
            this.at = at;
        }
    }

    private static final class RtcSignal {
        final long id;
        final String room;
        final String to;
        final String from;
        final String kind;
        final String payload;
        final long at;

        RtcSignal(long id, String room, String to, String from, String kind, String payload, long at) {
            this.id = id;
            this.room = room;
            this.to = to;
            this.from = from;
            this.kind = kind;
            this.payload = payload;
            this.at = at;
        }
    }
}
