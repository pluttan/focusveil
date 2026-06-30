# Native Overlay Design

FocusVeil should treat filters and blocks as a native macOS overlay system, not as a mutation of another app's window.

## Blocking overlay

- Detect focused app and focused window.
- If focus mode is active and a matching rule is enabled, create an overlay window above the target bounds.
- The overlay intercepts pointer events and keyboard focus where possible.
- The rule decides visual treatment:
  - `block`: opaque glass panel with timer and unlock action;
  - `veil`: grayscale/dim/blur treatment;
  - `allow`: no overlay.

## APIs to use

- `NSWorkspace` for app activation events.
- `AXUIElement` for focused application/window and window geometry.
- `CGWindowListCopyWindowInfo` for fallback window enumeration.
- `NSWindow.Level` and borderless AppKit windows for overlays.
- `ScreenCaptureKit` for the later true grayscale renderer.

## Current prototype

- `get_active_window()` reads the top external window through `CGWindowListCopyWindowInfo`.
- Bundle id is resolved from pid through AppKit `NSRunningApplication` and cached.
- `show_overlay_for_active_window(mode)` creates or recreates the overlay for the current matching window.
- `sync_overlay_to_active_window()` moves and resizes the overlay during the watcher loop.
- It creates a transparent Tauri webview window labeled `focusveil-overlay`.
- The window is undecorated, always on top, skipped from the taskbar, and visible across workspaces.
- The overlay UI is rendered by the same React app via `index.html?overlay=1&mode=...`.

This is intentionally a bridge prototype. Active-app display polling now uses AppKit `NSWorkspace`; overlay matching uses Quartz plus AppKit pid-to-bundle resolution.

## Risks

- Fullscreen apps and Spaces need special handling.
- Protected video/content may not be capturable.
- ScreenCaptureKit adds latency and GPU/CPU cost.
- Screen Recording and Accessibility permissions must be explained clearly.
- App Store distribution may be constrained by private behavior and permissions.
