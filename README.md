<div align="center">

# FocusVeil

**macOS focus app: usage tracking, Pomodoro sessions, veil/block overlays, and ambient sound**


</div>

Native macOS app that tracks active application usage, monitors browser domains, runs Pomodoro-style focus sessions with `block`/`veil`/`allow` rules, overlays a grayscale veil or full block on distracting windows, and generates procedural ambient and lofi soundscapes. Catppuccin Mocha UI with glassmorphism panels and a lavender accent.

## ■ Features

- ❖ **App usage tracking** — native AppKit detection via `NSWorkspace` with Quartz top-window sampling, categorized as deep / neutral / distracting
- ❖ **Browser domain tracking** — unpacked extension streams active tab hostnames from Chromium-based browsers (Chrome, Arc, Edge, Opera) into the desktop app
- ❖ **Focus sessions** — per-profile work / break / rounds Pomodoro timer with `block`, `veil`, and `allow` rule modes for work and break phases
- ❖ **Focus profiles** — Deep Work / Study / Personal presets, each mapped to an optional Apple Focus name and seeded with default rules
- ❖ **Apple Focus Filter** — Swift App Intents extension toggles a FocusVeil profile when a macOS Focus turns on, shared via an App Group
- ❖ **Veil / block overlays** — always-on-top transparent windows driven by a separate accessory overlay daemon, with per-window geometry sync
- ❖ **Ambient + lofi sound** — procedural multi-layer soundscapes (Web Audio engine, Tone.js dependency) with intensity, motion, and per-layer controls
- ❖ **Usage analytics** — daily / weekly / monthly / yearly summaries, hourly and timeline charts, plus per-app color tags
- ❖ **SQLite persistence** — usage, focus profiles, rules, sessions, browser activity, and tags stored locally
- ❖ **Permission management** — live status and entry points for Accessibility, Screen Recording, and Automation

## ■ Stack

<div align="center">

| Component | Technology |
|-----------|-----------|
| Runtime | Tauri 2 (Rust, `macos-private-api`) |
| Frontend | React 18 + TypeScript + Vite 5 |
| Native APIs | AppKit (`objc2-app-kit`), Quartz / Core Graphics, Application Services (Accessibility) |
| Database | rusqlite 0.32 (bundled SQLite, WAL) |
| Browser bridge | localhost HTTP server on `127.0.0.1:17654` |
| Extension | MV3 service worker (unpacked, in `browser-extension/`) |
| Focus Filter | Swift App Intents extension (`SetFocusFilterIntent`) |
| Sound | Web Audio API engine + Tone.js |
| Icons | lucide-react |
| Styling | Catppuccin Mocha, lavender accent, glassmorphism |
| Fonts | Montserrat Alternates |

</div>

## ■ How It Works

```
1. AppKit NSWorkspace detects the frontmost application; Quartz top-window sampling
   enriches it with external window metadata (requires Screen Recording permission).
2. The MV3 browser extension samples the active http/https tab every 15 s and POSTs
   the hostname to the desktop app via the localhost bridge on 127.0.0.1:17654.
3. During a focus session the Pomodoro timer applies per-profile block/veil/allow
   rules to each tracked app and domain for both work and break phases.
4. A separate accessory overlay daemon renders always-on-top transparent windows
   (grayscale veil or full block) with per-window geometry sync over distracting apps.
5. Usage events, session history, profiles, and rules are persisted locally in SQLite
   (WAL mode) for daily/weekly/monthly/yearly analytics and timeline charts.
6. The Swift App Intents extension integrates with macOS Focus: when a system Focus
   activates, it sets the matching FocusVeil profile via the shared App Group.
```

## ■ Screenshots

<div align="center">

![Screenshot](screenshots/main.png)

*Main application window showing focus session and usage tracking*

</div>

## ■ Usage

```bash
# Install dependencies
npm install

# Development (Tauri + native window)
npm run tauri:dev

# Frontend-only preview (mock app activity)
npm run dev

# Production build
npm run tauri:build
```

### Browser Extension

1. Run the desktop app
2. Open the Browser section
3. Load the unpacked extension from `browser-extension/`

The extension samples the active `http`/`https` tab every 15s while the browser window is focused and POSTs the hostname to the desktop app.

### Apple Focus Filter

The Swift App Intents extension under `src-tauri/macos/FocusVeilFocusFilterExtension/` lets a macOS Focus activate a FocusVeil profile. Build and embed it with `scripts/build-focus-filter-extension.sh` and `scripts/embed-focus-filter-extension.sh`; profiles and state are exchanged through the `group.dev.focusveil.desktop` App Group.

### macOS Permissions

Screen Recording is required for Quartz to expose external window metadata (`CGPreflightScreenCaptureAccess`). Accessibility (`AXIsProcessTrusted`) and Automation are surfaced in the UI for current and upcoming blocking features.

## ■ Repository Structure

```
src/                          React frontend (App, sound engine, Tauri bridge, types)
src-tauri/src/lib.rs          Tauri commands, SQLite, usage sampler, browser bridge, overlays
src-tauri/src/bin/            focusveil-overlayd accessory overlay daemon
src-tauri/macos/              Swift Apple Focus Filter App Intents extension
browser-extension/            MV3 browser bridge (manifest + service worker)
scripts/                      Build / embed scripts for the Focus Filter extension
docs/                         Native overlay design notes and MVP roadmap
```

## ■ License

MIT © [pluttan](https://github.com/pluttan)
