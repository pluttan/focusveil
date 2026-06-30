# MVP Roadmap

## Done in this scaffold

- UI shell and visual direction.
- Focus session timer.
- Rule model for `block`, `veil`, and `allow`.
- Tauri commands for native active app polling, usage summaries, default rules, and permission settings links.
- Mock fallback for browser-based UI development.
- First native overlay prototype: active-window bounds are read from Quartz and covered by a transparent Tauri always-on-top window.
- Focus watcher loop: while a session runs, the app polls the top external Quartz window, matches it against rules, and moves/hides the overlay.
- SQLite persistence for focus rules in the app data directory, with one-time default seeding and CRUD commands.
- SQLite persistence for daily app usage and focus sessions.
- Browser bridge server on `127.0.0.1:17654`.
- Chromium/Arc unpacked extension that reports active focused tabs into browser usage summaries.
- Real Overview, Focus, Rules, and Browser sections in the UI.

## Next native work

1. Add a menu bar controller.
2. Harden global overlay windows:
   - keep overlays stable when they become frontmost;
   - sync position, size, Space, fullscreen, hide/minimize state;
   - support click-through `veil` mode and click-blocking `block` mode separately.
3. Add ScreenCaptureKit experimental renderer for true grayscale preview:
   - capture target window;
   - apply grayscale shader;
   - draw processed frame in overlay;
   - cover original content with an opaque/blurred veil.
4. Package browser extensions for store distribution.

## Practical release order

1. Menu bar controller.
2. Better local reports.
3. Packaged browser extension.
4. Experimental true grayscale overlay.
