import { invoke } from "@tauri-apps/api/core";
import type {
  ActiveApp,
  AppCatalogItem,
  BrowserBridgeStatus,
  FocusProfile,
  FocusRule,
  OverlayTarget,
  PermissionState,
  RuleMode,
  UsagePeriod,
  UsageSummary,
  WindowBounds
} from "./types";

const hasTauri = "__TAURI_INTERNALS__" in window;

const mockApps: ActiveApp[] = [
  { name: "Arc", bundleId: "company.thebrowser.Browser" },
  { name: "Telegram", bundleId: "ru.keepcoder.Telegram" },
  { name: "Xcode", bundleId: "com.apple.dt.Xcode" },
  { name: "Spotify", bundleId: "com.spotify.client" }
];

const mockSummary: UsageSummary = {
  apps: [
    { name: "Xcode", bundleId: "com.apple.dt.Xcode", category: "deep", minutes: 132, seconds: 7920 },
    { name: "Arc", bundleId: "company.thebrowser.Browser", category: "neutral", minutes: 78, seconds: 4680 },
    { name: "Telegram", bundleId: "ru.keepcoder.Telegram", category: "distracting", minutes: 41, seconds: 2460 },
    { name: "Spotify", bundleId: "com.spotify.client", category: "neutral", minutes: 24, seconds: 1440 }
  ],
  browser: [
    { hostname: "github.com", title: "Pull requests", browser: "Arc", minutes: 42, seconds: 2520 },
    { hostname: "linear.app", title: "Project board", browser: "Arc", minutes: 21, seconds: 1260 },
    { hostname: "youtube.com", title: "Video", browser: "Arc", minutes: 9, seconds: 540 }
  ],
  hourlyUsage: [
    { hour: 9, seconds: 1800 },
    { hour: 10, seconds: 3600 },
    { hour: 11, seconds: 5400 },
    { hour: 12, seconds: 2100 },
    { hour: 14, seconds: 4200 },
    { hour: 15, seconds: 5200 },
    { hour: 16, seconds: 3300 },
    { hour: 17, seconds: 900 }
  ],
  appHourlyUsage: [
    { bundleId: "com.apple.dt.Xcode", hour: 10, seconds: 3000 },
    { bundleId: "com.apple.dt.Xcode", hour: 11, seconds: 4200 },
    { bundleId: "com.apple.dt.Xcode", hour: 14, seconds: 2700 },
    { bundleId: "com.apple.dt.Xcode", hour: 15, seconds: 3900 },
    { bundleId: "company.thebrowser.Browser", hour: 9, seconds: 1800 },
    { bundleId: "company.thebrowser.Browser", hour: 12, seconds: 2100 },
    { bundleId: "company.thebrowser.Browser", hour: 16, seconds: 780 },
    { bundleId: "ru.keepcoder.Telegram", hour: 16, seconds: 2520 },
    { bundleId: "com.spotify.client", hour: 15, seconds: 1300 }
  ],
  timelineUsage: [
    { bucket: 9, label: "09", seconds: 1800 },
    { bucket: 10, label: "10", seconds: 3600 },
    { bucket: 11, label: "11", seconds: 5400 },
    { bucket: 12, label: "12", seconds: 2100 },
    { bucket: 14, label: "14", seconds: 4200 },
    { bucket: 15, label: "15", seconds: 5200 },
    { bucket: 16, label: "16", seconds: 3300 },
    { bucket: 17, label: "17", seconds: 900 }
  ],
  appTimelineUsage: [
    { bundleId: "com.apple.dt.Xcode", bucket: 10, label: "10", seconds: 3000 },
    { bundleId: "com.apple.dt.Xcode", bucket: 11, label: "11", seconds: 4200 },
    { bundleId: "com.apple.dt.Xcode", bucket: 14, label: "14", seconds: 2700 },
    { bundleId: "com.apple.dt.Xcode", bucket: 15, label: "15", seconds: 3900 },
    { bundleId: "company.thebrowser.Browser", bucket: 9, label: "09", seconds: 1800 },
    { bundleId: "company.thebrowser.Browser", bucket: 12, label: "12", seconds: 2100 },
    { bundleId: "company.thebrowser.Browser", bucket: 16, label: "16", seconds: 780 },
    { bundleId: "ru.keepcoder.Telegram", bucket: 16, label: "16", seconds: 2520 },
    { bundleId: "com.spotify.client", bucket: 15, label: "15", seconds: 1300 }
  ],
  focusIntervals: [
    { startMinute: 10 * 60 + 10, endMinute: 11 * 60 + 5, startPosition: 42.4, endPosition: 46.2, seconds: 3300, completed: true },
    { startMinute: 14 * 60 + 30, endMinute: 15 * 60 + 20, startPosition: 60.4, endPosition: 63.9, seconds: 3000, completed: false }
  ],
  totalMinutes: 275,
  deepMinutes: 132,
  distractionMinutes: 41,
  browserMinutes: 72,
  focusMinutes: 50,
  focusWorkMinutes: 45,
  focusBreakMinutes: 5,
  focusSessions: 2
};

let mockIndex = 0;

const mockProfiles: FocusProfile[] = [
  {
    id: "deep-work",
    name: "Deep Work",
    color: "#f4f4f5",
    workMinutes: 25,
    breakMinutes: 5,
    rounds: 1,
    defaultWorkMode: "allow",
    defaultBreakMode: "allow",
    enabled: true
  },
  {
    id: "study",
    name: "Study",
    color: "#a1a1aa",
    workMinutes: 20,
    breakMinutes: 5,
    rounds: 5,
    defaultWorkMode: "allow",
    defaultBreakMode: "allow",
    enabled: true
  },
  {
    id: "personal",
    name: "Personal",
    color: "#71717a",
    workMinutes: 15,
    breakMinutes: 5,
    rounds: 2,
    defaultWorkMode: "allow",
    defaultBreakMode: "allow",
    enabled: true
  }
];

const mockAppCatalog: AppCatalogItem[] = mockSummary.apps.map((app) => ({
  name: app.name,
  bundleId: app.bundleId,
  category: app.category,
  totalMinutes: app.minutes,
  totalSeconds: app.seconds,
  todayMinutes: app.minutes,
  todaySeconds: app.seconds,
  tags: app.category === "deep" ? [{ name: "work", color: "#a6e3a1" }] : app.category === "distracting" ? [{ name: "social", color: "#f38ba8" }] : []
}));

export async function getActiveApp(): Promise<ActiveApp> {
  if (!hasTauri) {
    mockIndex = (mockIndex + 1) % mockApps.length;
    return mockApps[mockIndex];
  }

  return invoke<ActiveApp>("get_active_app");
}

export async function getAppIcon(bundleId: string, appName?: string): Promise<string | null> {
  if (!hasTauri) return null;
  return invoke<string | null>("get_app_icon", { bundleId, appName });
}

export async function getPermissions(): Promise<PermissionState> {
  if (!hasTauri) {
    return {
      accessibility: "needed",
      screenRecording: "needed",
      automation: "unknown"
    };
  }

  return invoke<PermissionState>("get_permissions");
}

export async function getBrowserBridgeStatus(): Promise<BrowserBridgeStatus> {
  if (!hasTauri) {
    return {
      running: true,
      port: 17654,
      extensionPath: "/Volumes/pr/pets/FocusVeil/browser-extension"
    };
  }

  return invoke<BrowserBridgeStatus>("get_browser_bridge_status");
}

export async function revealBrowserExtension(): Promise<void> {
  if (!hasTauri) return;
  await invoke("reveal_browser_extension");
}

export async function openBrowserExtensionsPage(browser: "arc" | "chrome" | "edge"): Promise<void> {
  if (!hasTauri) return;
  await invoke("open_browser_extensions_page", { browser });
}

const mockRules: FocusRule[] = [
  {
    id: "telegram",
    focusId: "deep-work",
    label: "Telegram",
    bundleId: "ru.keepcoder.Telegram",
    mode: "block",
    workMode: "block",
    breakMode: "allow",
    enabled: true
  },
  {
    id: "spotify",
    focusId: "deep-work",
    label: "Spotify",
    bundleId: "com.spotify.client",
    mode: "veil",
    workMode: "veil",
    breakMode: "allow",
    enabled: true
  },
  {
    id: "browser",
    focusId: "deep-work",
    label: "Arc / browser",
    bundleId: "company.thebrowser.Browser",
    mode: "veil",
    workMode: "veil",
    breakMode: "allow",
    enabled: true
  }
];

export async function listFocusProfiles(): Promise<FocusProfile[]> {
  if (!hasTauri) return [...mockProfiles];
  return invoke<FocusProfile[]>("list_focus_profiles");
}

export async function saveProfile(profile: FocusProfile): Promise<FocusProfile> {
  if (!hasTauri) {
    const index = mockProfiles.findIndex((item) => item.id === profile.id);
    if (index === -1) mockProfiles.push(profile);
    else mockProfiles[index] = profile;
    return profile;
  }

  return invoke<FocusProfile>("save_profile", { profile });
}

export async function deleteProfile(id: string): Promise<void> {
  if (!hasTauri) {
    const index = mockProfiles.findIndex((item) => item.id === id);
    if (index !== -1) mockProfiles.splice(index, 1);
    return;
  }

  await invoke("delete_profile", { id });
}

export async function listRules(focusId = "deep-work"): Promise<FocusRule[]> {
  if (!hasTauri) {
    return mockRules.filter((rule) => rule.focusId === focusId);
  }

  return invoke<FocusRule[]>("list_rules", { focusId });
}

export async function recordUsageSample(activeApp: ActiveApp, seconds: number): Promise<UsageSummary> {
  if (!hasTauri) return mockSummary;
  return invoke<UsageSummary>("record_usage_sample", { activeApp, seconds });
}

export async function getTodaySummary(): Promise<UsageSummary> {
  if (!hasTauri) return mockSummary;
  return invoke<UsageSummary>("get_today_summary");
}

export async function getUsageSummary(period: UsagePeriod): Promise<UsageSummary> {
  if (!hasTauri) return mockSummary;
  return invoke<UsageSummary>("get_usage_summary", { period });
}

export async function listApps(): Promise<AppCatalogItem[]> {
  if (!hasTauri) return [...mockAppCatalog];
  return invoke<AppCatalogItem[]>("list_apps");
}

export async function addAppTag(bundleId: string, tag: string, color?: string): Promise<AppCatalogItem[]> {
  if (!hasTauri) {
    const app = mockAppCatalog.find((item) => item.bundleId === bundleId);
    const clean = tag.trim().toLowerCase();
    if (app && clean && !app.tags.some((item) => item.name === clean)) app.tags.push({ name: clean, color: color ?? "#b4befe" });
    return [...mockAppCatalog];
  }

  return invoke<AppCatalogItem[]>("add_app_tag", { bundleId, tag, color: color ?? null });
}

export async function removeAppTag(bundleId: string, tag: string): Promise<AppCatalogItem[]> {
  if (!hasTauri) {
    const app = mockAppCatalog.find((item) => item.bundleId === bundleId);
    if (app) app.tags = app.tags.filter((item) => item.name !== tag);
    return [...mockAppCatalog];
  }

  return invoke<AppCatalogItem[]>("remove_app_tag", { bundleId, tag });
}

export async function setAppTagColor(tag: string, color: string): Promise<AppCatalogItem[]> {
  if (!hasTauri) {
    mockAppCatalog.forEach((app) => {
      app.tags = app.tags.map((item) => (item.name === tag ? { ...item, color } : item));
    });
    return [...mockAppCatalog];
  }

  return invoke<AppCatalogItem[]>("set_app_tag_color", { tag, color });
}

export async function startFocusSession(plannedSeconds: number, phase: "work" | "break" = "work"): Promise<string> {
  if (!hasTauri) return `mock-focus-${Date.now()}`;
  return invoke<string>("start_focus_session", { plannedSeconds, phase });
}

export async function finishFocusSession(sessionId: string, completed: boolean): Promise<UsageSummary> {
  if (!hasTauri) return mockSummary;
  return invoke<UsageSummary>("finish_focus_session", { sessionId, completed });
}

export async function saveRule(rule: FocusRule): Promise<FocusRule> {
  if (!hasTauri) {
    const index = mockRules.findIndex((item) => item.id === rule.id);
    if (index === -1) {
      mockRules.push(rule);
    } else {
      mockRules[index] = rule;
    }
    return rule;
  }

  return invoke<FocusRule>("save_rule", { rule });
}

export async function deleteRule(id: string): Promise<void> {
  if (!hasTauri) {
    const index = mockRules.findIndex((item) => item.id === id);
    if (index !== -1) mockRules.splice(index, 1);
    return;
  }

  await invoke("delete_rule", { id });
}

export async function addActiveWindowRule(mode: RuleMode, focusId = "deep-work", phase: "work" | "break" = "work"): Promise<FocusRule> {
  if (!hasTauri) {
    const app = mockApps[mockIndex % mockApps.length];
    const workMode = phase === "work" ? mode : "allow";
    const breakMode = phase === "break" ? mode : "allow";
    const rule = {
      id: `${focusId}-${app.bundleId}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      focusId,
      label: app.name,
      bundleId: app.bundleId,
      mode: workMode !== "allow" ? workMode : breakMode,
      workMode,
      breakMode,
      enabled: true
    } satisfies FocusRule;
    return saveRule(rule);
  }

  return invoke<FocusRule>("add_active_window_rule", { mode, focusId, phase });
}

export async function openMacOsPermissionPane(kind: "accessibility" | "screenRecording") {
  if (!hasTauri) return;
  await invoke("open_permission_pane", { kind });
}

export async function getActiveWindow(): Promise<WindowBounds> {
  if (!hasTauri) {
    const app = mockApps[mockIndex % mockApps.length];
    return {
      appName: app.name,
      bundleId: app.bundleId,
      x: 120,
      y: 120,
      width: 720,
      height: 420
    };
  }

  return invoke<WindowBounds>("get_active_window");
}

export async function getExternalWindows(): Promise<WindowBounds[]> {
  if (!hasTauri) {
    return mockApps.map((app, index) => ({
      windowId: index + 1,
      appName: app.name,
      bundleId: app.bundleId,
      x: 80 + index * 54,
      y: 90 + index * 48,
      width: 720,
      height: 420
    }));
  }

  return invoke<WindowBounds[]>("get_external_windows");
}

export async function showOverlayForActiveWindow(mode: "block" | "veil"): Promise<WindowBounds | null> {
  if (!hasTauri) {
    return {
      appName: "Mock app",
      bundleId: "mock.overlay",
      x: 120,
      y: 120,
      width: 720,
      height: 420
    };
  }

  return invoke<WindowBounds>("show_overlay_for_active_window", { mode });
}

export async function syncOverlayToActiveWindow(): Promise<WindowBounds | null> {
  if (!hasTauri) return null;
  return invoke<WindowBounds>("sync_overlay_to_active_window");
}

export async function syncNativeOverlays(targets: OverlayTarget[]): Promise<void> {
  if (!hasTauri) return;
  await invoke("sync_overlays", { targets });
}

export async function hideNativeOverlay() {
  if (!hasTauri) return;
  await invoke("hide_overlay");
}
