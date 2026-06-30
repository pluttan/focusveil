FocusVeil Focus Filter extension
================================

This directory contains the Swift/AppIntents source for the macOS Focus Filter integration.

Runtime contract:

- FocusVeil writes profile suggestions to `~/Library/Group Containers/group.dev.focusveil.desktop/FocusVeilFocusProfiles.json`.
- The AppIntents extension shows those profiles in Apple's Focus Filter picker.
- When macOS activates/deactivates the filter, the extension writes `FocusVeilFocusFilterState.json`.
- The Tauri app polls that state and switches the active FocusVeil profile.

To make this visible in `System Settings -> Focus -> Focus Filters -> Add Filter`, the extension must be added as a signed macOS App Intents extension target and embedded in the app bundle. Both the main app and extension need the same App Group entitlement:

`group.dev.focusveil.desktop`

The current Tauri/Cargo pipeline does not yet compile/embed this extension automatically.
