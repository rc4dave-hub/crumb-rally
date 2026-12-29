# Crumb Rally test builds

Automated test packages are produced by the **Cross-platform test builds** GitHub Actions workflow.

## Downloading a test build

1. Open the repository's **Actions** tab.
2. Select the latest successful **Cross-platform test builds** run.
3. Scroll to **Artifacts** at the bottom of the run summary.
4. Download the platform package:
   - `crumb-rally-android-apk` — Android APK
   - `crumb-rally-windows-portable` — Windows portable executable
   - `crumb-rally-linux-appimage` — Linux AppImage

Artifacts are retained for 30 days. Published GitHub Releases can also be used for longer-lived, versioned downloads.

## Installing

- **Android:** transfer the APK to the device, open it, and allow installation from that source if Android asks.
- **Windows:** download and run the portable EXE. Windows may show a SmartScreen warning for an unsigned test build.
- **Linux:** mark the AppImage executable in its file properties, then launch it.

## LAN multiplayer testing

Connect all devices to the same local Wi-Fi network. For initial testing, allow Crumb Rally through Windows/Linux firewall prompts on private networks. Test Android, Windows, and Linux as both host and guest.

These are development test packages, not signed production releases. A successful package build does not by itself certify cross-platform LAN multiplayer; test each host/guest combination on physical devices.
