# Crumb Rally

Top-down toy-car racing for up to 6 players on the same Wi-Fi. One phone hosts and beacons. The others find that game and join. No room code and no internet required after the app is installed.

## Play

- **Host** starts a race and waits in the lobby.
- **Find a race** looks for a host on the local network.
- Steer with the on-screen arrows or A / D. Reverse is the middle button.
- Races are 3 laps. Falling off the table respawns you. Jumps need the ramp, not a boost.
- After a race, everyone still connected votes on the next track.
- **Track editor** saves custom tables on the device. If the host is on a custom track, joining offers to download it into Shared tracks.

## Develop

```bash
npm install
npm run dev
```

The dev server listens on port 8080.

```bash
npm run build
```

Android and desktop packages live under `packaging/`. The Android app is a WebView around this build, plus a local UDP beacon so phones can find each other offline. Version name is in `packaging/BUILD_VERSION`.
