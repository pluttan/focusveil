import {
  Activity,
  AppWindow,
  Blocks,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  ExternalLink,
  EyeOff,
  FolderOpen,
  Focus,
  Globe2,
  Lock,
  Music2,
  Moon,
  Pause,
  PieChart,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  SlidersHorizontal,
  Table2,
  Tag,
  TimerReset,
  Trash2,
  X
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import {
  soundLayers,
  soundScenes,
  startSoundScene,
  type RunningToneEngine,
  type SoundLayerId,
  type SoundLayerLevels,
  type SoundSceneId
} from "./soundEngine";
import {
  addActiveWindowRule,
  addAppTag,
  deleteRule,
  finishFocusSession,
  getActiveApp,
  getAppIcon,
  getBrowserBridgeStatus,
  getExternalWindows,
  getPermissions,
  getUsageSummary,
  hideNativeOverlay,
  listApps,
  listFocusProfiles,
  listRules,
  openBrowserExtensionsPage,
  openMacOsPermissionPane,
  revealBrowserExtension,
  deleteProfile,
  saveProfile,
  saveRule,
  setAppTagColor,
  startFocusSession,
  syncNativeOverlays,
  removeAppTag
} from "./tauri";
import type {
  ActiveApp,
  AppCatalogItem,
  AppTag,
  BrowserActivity,
  BrowserBridgeStatus,
  FocusInterval,
  FocusProfile,
  FocusRule,
  OverlayTarget,
  PermissionState,
  RuleMode,
  TrackedApp,
  UsagePeriod,
  UsageSummary,
  WindowBounds
} from "./types";

type View = "apps" | "usage" | "focus" | "sound" | "lofi" | "settings";

const emptySummary: UsageSummary = {
  apps: [],
  browser: [],
  hourlyUsage: [],
  appHourlyUsage: [],
  timelineUsage: [],
  appTimelineUsage: [],
  focusIntervals: [],
  totalMinutes: 0,
  deepMinutes: 0,
  distractionMinutes: 0,
  browserMinutes: 0,
  focusMinutes: 0,
  focusWorkMinutes: 0,
  focusBreakMinutes: 0,
  focusSessions: 0
};

const usageColors: Record<TrackedApp["category"], string> = {
  deep: "#a6e3a1",
  neutral: "#89b4fa",
  distracting: "#f38ba8"
};
const chartPalette = ["#b4befe", "#a6e3a1", "#89dceb", "#f9e2af", "#f38ba8", "#fab387", "#cba6f7", "#94e2d5"];
const hoursOfDay = Array.from({ length: 24 }, (_, hour) => hour);
const usagePeriods: Array<{ id: UsagePeriod; label: string; eyebrow: string }> = [
  { id: "all", label: "All", eyebrow: "All time" },
  { id: "year", label: "Year", eyebrow: "Last 365 days" },
  { id: "month", label: "Month", eyebrow: "Last 30 days" },
  { id: "week", label: "Week", eyebrow: "Last 7 days" },
  { id: "day", label: "Day", eyebrow: "Today" }
];
const catppuccinTagColors = [
  { name: "Rosewater", value: "#f5e0dc" },
  { name: "Flamingo", value: "#f2cdcd" },
  { name: "Pink", value: "#f5c2e7" },
  { name: "Mauve", value: "#cba6f7" },
  { name: "Red", value: "#f38ba8" },
  { name: "Maroon", value: "#eba0ac" },
  { name: "Peach", value: "#fab387" },
  { name: "Yellow", value: "#f9e2af" },
  { name: "Green", value: "#a6e3a1" },
  { name: "Teal", value: "#94e2d5" },
  { name: "Sky", value: "#89dceb" },
  { name: "Sapphire", value: "#74c7ec" },
  { name: "Blue", value: "#89b4fa" },
  { name: "Lavender", value: "#b4befe" }
];

type FocusPhase = "work" | "break";

type FocusStep = {
  phase: FocusPhase;
  round: number;
  minutes: number;
};

function clampTimerMinutes(value: number, fallback: number, min: number, max: number) {
  if (!Number.isFinite(value)) return fallback;
  const nextValue = Math.round(value);
  return Math.min(max, Math.max(min, nextValue));
}

function clampFocusRounds(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.min(12, Math.max(1, Math.round(value)));
}

function focusWorkMinutes(profile: FocusProfile | null | undefined) {
  return clampTimerMinutes(profile?.workMinutes ?? 25, 25, 1, 180);
}

function focusBreakMinutes(profile: FocusProfile | null | undefined) {
  return clampTimerMinutes(profile?.breakMinutes ?? 5, 5, 0, 60);
}

function focusRounds(profile: FocusProfile | null | undefined) {
  return clampFocusRounds(profile?.rounds ?? 1);
}

function buildFocusPlan(profile: FocusProfile | null | undefined): FocusStep[] {
  const workMinutes = focusWorkMinutes(profile);
  const breakMinutes = focusBreakMinutes(profile);
  const rounds = focusRounds(profile);
  const steps: FocusStep[] = [];

  for (let round = 1; round <= rounds; round += 1) {
    steps.push({ phase: "work", round, minutes: workMinutes });
    if (breakMinutes > 0) steps.push({ phase: "break", round, minutes: breakMinutes });
  }

  return steps.length > 0 ? steps : [{ phase: "work", round: 1, minutes: 25 }];
}

function focusPhaseLabel(phase: FocusPhase) {
  return phase === "work" ? "Work" : "Rest";
}

const focusSoundScenes = soundScenes.filter((scene) => scene.mode === "focus");
const defaultSoundLayerLevels: SoundLayerLevels = { harmony: 78, pulse: 42, texture: 58, rhythm: 0, bass: 0, dust: 0 };
const defaultLofiLayerLevels: SoundLayerLevels = { harmony: 42, pulse: 0, texture: 30, rhythm: 70, bass: 58, dust: 48 };
const layerLabels: Record<SoundLayerId, string> = {
  harmony: "Harmony",
  pulse: "Pulse",
  texture: "Texture",
  rhythm: "Rhythm",
  bass: "Bass",
  dust: "Dust"
};
const sharedSoundSession: {
  engine: RunningToneEngine | null;
  sceneId: SoundSceneId;
  intensity: number;
  motion: number;
  layers: SoundLayerLevels;
  playing: boolean;
} = {
  engine: null,
  sceneId: "deep",
  intensity: soundScenes.find((scene) => scene.id === "deep")?.defaultIntensity ?? 52,
  motion: soundScenes.find((scene) => scene.id === "deep")?.defaultMotion ?? 34,
  layers: { ...defaultSoundLayerLevels },
  playing: false
};

function formatMinutes(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatTimer(seconds: number) {
  const m = Math.floor(seconds / 60).toString().padStart(2, "0");
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function formatTrackedTime(item: { minutes: number; seconds: number }) {
  if (item.minutes === 0 && item.seconds > 0) return "<1m";
  return formatMinutes(item.minutes);
}

function formatSeconds(seconds: number) {
  if (seconds <= 0) return "0m";
  if (seconds < 60) return "<1m";
  return formatMinutes(Math.ceil(seconds / 60));
}

function polarPoint(cx: number, cy: number, radius: number, angle: number) {
  const radians = ((angle - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(radians),
    y: cy + radius * Math.sin(radians)
  };
}

function donutSegmentPath(startAngle: number, endAngle: number, outerRadius = 50, innerRadius = 34) {
  const safeEndAngle = Math.min(endAngle, startAngle + 359.99);
  const largeArc = safeEndAngle - startAngle > 180 ? 1 : 0;
  const outerStart = polarPoint(60, 60, outerRadius, startAngle);
  const outerEnd = polarPoint(60, 60, outerRadius, safeEndAngle);
  const innerEnd = polarPoint(60, 60, innerRadius, safeEndAngle);
  const innerStart = polarPoint(60, 60, innerRadius, startAngle);

  return [
    `M ${outerStart.x} ${outerStart.y}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${outerEnd.x} ${outerEnd.y}`,
    `L ${innerEnd.x} ${innerEnd.y}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${innerStart.x} ${innerStart.y}`,
    "Z"
  ].join(" ");
}

function categoryLabel(category: TrackedApp["category"]) {
  if (category === "deep") return "Deep work";
  return "";
}

function focusIntervalBands(interval: FocusInterval) {
  if (typeof interval.startPosition === "number" && typeof interval.endPosition === "number") {
    const start = Math.max(0, Math.min(100, interval.startPosition));
    const end = Math.max(0, Math.min(100, interval.endPosition));
    if (end > start) return [{ left: start, width: end - start, completed: interval.completed }];
  }

  const startMinute = Math.max(0, Math.min(1439, interval.startMinute));
  let endMinute = Math.max(0, Math.min(1440, interval.endMinute));

  if (endMinute === startMinute && interval.seconds > 0) {
    endMinute = Math.min(1440, startMinute + Math.max(1, Math.ceil(interval.seconds / 60)));
  }

  if (endMinute <= startMinute) {
    return [
      { left: (startMinute / 1440) * 100, width: ((1440 - startMinute) / 1440) * 100, completed: interval.completed },
      { left: 0, width: (endMinute / 1440) * 100, completed: interval.completed }
    ].filter((band) => band.width > 0);
  }

  return [
    {
      left: (startMinute / 1440) * 100,
      width: ((endMinute - startMinute) / 1440) * 100,
      completed: interval.completed
    }
  ];
}

function tagBackground(color: string) {
  return /^#[0-9a-f]{6}$/i.test(color) ? `${color}22` : "rgba(180, 190, 254, 0.1)";
}

function normalizeDisplayTag(tag: AppTag | string): AppTag {
  if (typeof tag === "string") return { name: tag, color: "#b4befe" };
  return { name: tag.name, color: tag.color || "#b4befe" };
}

function appDisplayTags(app: AppCatalogItem) {
  return app.tags.map((tag) => normalizeDisplayTag(tag as AppTag | string));
}

function permissionLabel(value: PermissionState[keyof PermissionState]) {
  if (value === "granted") return "Granted";
  if (value === "needed") return "Needed";
  return "Unknown";
}

function ruleModeForPhase(rule: FocusRule, phase: FocusPhase): RuleMode {
  return phase === "work" ? rule.workMode ?? rule.mode : rule.breakMode ?? "allow";
}

function focusDefaultMode(profile: FocusProfile | null | undefined, phase: FocusPhase): RuleMode {
  return phase === "work" ? profile?.defaultWorkMode ?? "allow" : profile?.defaultBreakMode ?? "allow";
}

function legacyModeForRule(workMode: RuleMode, breakMode: RuleMode): RuleMode {
  return workMode !== "allow" ? workMode : breakMode;
}

type OverlayRect = Pick<WindowBounds, "height" | "width" | "x" | "y">;

function subtractRect(source: OverlayRect, blocker: OverlayRect): OverlayRect[] {
  const sourceLeft = source.x;
  const sourceTop = source.y;
  const sourceRight = source.x + source.width;
  const sourceBottom = source.y + source.height;
  const blockerLeft = blocker.x;
  const blockerTop = blocker.y;
  const blockerRight = blocker.x + blocker.width;
  const blockerBottom = blocker.y + blocker.height;

  const left = Math.max(sourceLeft, blockerLeft);
  const top = Math.max(sourceTop, blockerTop);
  const right = Math.min(sourceRight, blockerRight);
  const bottom = Math.min(sourceBottom, blockerBottom);

  if (left >= right || top >= bottom) return [source];

  return [
    { x: sourceLeft, y: sourceTop, width: source.width, height: top - sourceTop },
    { x: sourceLeft, y: bottom, width: source.width, height: sourceBottom - bottom },
    { x: sourceLeft, y: top, width: left - sourceLeft, height: bottom - top },
    { x: right, y: top, width: sourceRight - right, height: bottom - top }
  ].filter((rect) => rect.width >= 32 && rect.height >= 32);
}

function visibleRectsForWindow(window: WindowBounds, windowsAbove: WindowBounds[]) {
  let visibleRects: OverlayRect[] = [window];

  windowsAbove.forEach((blocker) => {
    visibleRects = visibleRects.flatMap((rect) => subtractRect(rect, blocker));
  });

  return visibleRects;
}

function findMatchingRule(window: WindowBounds, rules: FocusRule[], phase: FocusPhase, profile: FocusProfile | null | undefined) {
  const appName = window.appName.toLowerCase();

  const matchingRules = rules.filter((rule) => {
    if (!rule.enabled) return false;

    const label = rule.label.toLowerCase();
    const sameBundle = window.bundleId !== "unknown.quartz-window" && rule.bundleId === window.bundleId;
    const sameName = label.includes(appName) || appName.includes(label);

    return sameBundle || sameName;
  });

  if (matchingRules.some((rule) => ruleModeForPhase(rule, phase) === "allow")) {
    return undefined;
  }

  const explicitRule = matchingRules.find((rule) => ruleModeForPhase(rule, phase) !== "allow");
  if (explicitRule) {
    const mode = ruleModeForPhase(explicitRule, phase);
    return { ...explicitRule, mode };
  }

  const mode = focusDefaultMode(profile, phase);
  if (mode === "allow") return undefined;

  return {
    id: `default-${profile?.id ?? "focus"}-${window.bundleId}`,
    focusId: profile?.id ?? "default",
    label: `${profile?.name ?? "Focus"} default`,
    bundleId: window.bundleId,
    mode,
    workMode: phase === "work" ? mode : "allow",
    breakMode: phase === "break" ? mode : "allow",
    enabled: true
  } satisfies FocusRule;
}

export function App() {
  const isOverlayWindow = new URLSearchParams(window.location.search).has("overlay");

  if (isOverlayWindow) {
    return <OverlayWindow />;
  }

  const [view, setView] = useState<View>("usage");
  const [activeApp, setActiveApp] = useState<ActiveApp>({ name: "Loading", bundleId: "unknown" });
  const [rules, setRules] = useState<FocusRule[]>([]);
  const [focusProfiles, setFocusProfiles] = useState<FocusProfile[]>([]);
  const [activeFocusId, setActiveFocusId] = useState("deep-work");
  const [permissions, setPermissions] = useState<PermissionState>({
    accessibility: "unknown",
    screenRecording: "unknown",
    automation: "unknown"
  });
  const [browserBridge, setBrowserBridge] = useState<BrowserBridgeStatus | null>(null);
  const [windowFullscreen, setWindowFullscreen] = useState(false);
  const [focusActive, setFocusActive] = useState(false);
  const [focusStepIndex, setFocusStepIndex] = useState(0);
  const [remaining, setRemaining] = useState(25 * 60);
  const [activeOverlayKey, setActiveOverlayKey] = useState<string | null>(null);
  const [coveredWindow, setCoveredWindow] = useState<WindowBounds | null>(null);
  const [coveredRule, setCoveredRule] = useState<FocusRule | null>(null);
  const [rulesBusy, setRulesBusy] = useState(false);
  const [summary, setSummary] = useState<UsageSummary>(emptySummary);
  const [usagePeriod, setUsagePeriod] = useState<UsagePeriod>("day");
  const [appCatalog, setAppCatalog] = useState<AppCatalogItem[]>([]);
  const [appIcons, setAppIcons] = useState<Record<string, string | null>>({});
  const [focusSessionId, setFocusSessionId] = useState<string | null>(null);
  const [newFocus, setNewFocus] = useState<FocusProfile>({
    id: "",
    name: "",
    color: "#f4f4f5",
    workMinutes: 25,
    breakMinutes: 5,
    rounds: 1,
    defaultWorkMode: "allow",
    defaultBreakMode: "allow",
    enabled: true
  });
  const focusSessionRef = useRef<string | null>(null);
  const focusPlanRef = useRef<FocusStep[]>(buildFocusPlan(null));
  const focusStepIndexRef = useRef(0);
  const usagePeriodRef = useRef<UsagePeriod>(usagePeriod);
  const advancingFocusRef = useRef(false);
  const activeFocus = focusProfiles.find((profile) => profile.id === activeFocusId) ?? focusProfiles[0] ?? null;
  const focusPlan = useMemo(() => buildFocusPlan(activeFocus), [activeFocus]);
  const currentFocusStepIndex = Math.min(focusStepIndex, Math.max(0, focusPlan.length - 1));
  const currentFocusStep = focusPlan[currentFocusStepIndex] ?? { phase: "work" as FocusPhase, round: 1, minutes: 25 };
  const activeFocusRounds = focusRounds(activeFocus);
  const activeFocusWorkTotalMinutes = focusPlan.filter((step) => step.phase === "work").reduce((total, step) => total + step.minutes, 0);
  const activeFocusBreakTotalMinutes = focusPlan.filter((step) => step.phase === "break").reduce((total, step) => total + step.minutes, 0);
  const activeFocusTotalMinutes = activeFocusWorkTotalMinutes + activeFocusBreakTotalMinutes;

  async function refreshSystemState() {
    const [nextProfiles, nextRules, nextPermissions, nextSummary, nextBridge, nextCatalog] = await Promise.all([
      listFocusProfiles(),
      listRules(activeFocusId),
      getPermissions(),
      getUsageSummary(usagePeriod),
      getBrowserBridgeStatus(),
      listApps()
    ]);
    setFocusProfiles(nextProfiles);
    setRules(nextRules);
    setPermissions(nextPermissions);
    setSummary(nextSummary);
    setBrowserBridge(nextBridge);
    setAppCatalog(nextCatalog);
  }

  useEffect(() => {
    refreshSystemState().catch(console.error);
  }, []);

  useEffect(() => {
    getUsageSummary(usagePeriod).then(setSummary).catch(console.error);
  }, [usagePeriod]);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let cancelled = false;
    let removeResizeListener: (() => void) | undefined;

    const syncFullscreen = () => {
      appWindow
        .isFullscreen()
        .then((fullscreen) => {
          if (!cancelled) setWindowFullscreen(fullscreen);
        })
        .catch(console.error);
    };

    syncFullscreen();
    appWindow.onResized(syncFullscreen).then((unlisten) => {
      removeResizeListener = unlisten;
    });
    const timer = window.setInterval(syncFullscreen, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      removeResizeListener?.();
    };
  }, []);

  useEffect(() => {
    listRules(activeFocusId).then(setRules).catch(console.error);
    focusStepIndexRef.current = 0;
    setFocusStepIndex(0);
  }, [activeFocusId]);

  useEffect(() => {
    focusPlanRef.current = focusPlan;
  }, [focusPlan]);

  useEffect(() => {
    focusStepIndexRef.current = currentFocusStepIndex;
    if (focusStepIndex !== currentFocusStepIndex) setFocusStepIndex(currentFocusStepIndex);
  }, [currentFocusStepIndex, focusStepIndex]);

  useEffect(() => {
    usagePeriodRef.current = usagePeriod;
  }, [usagePeriod]);

  useEffect(() => {
    setRemaining(currentFocusStep.minutes * 60);
  }, [activeFocusId, currentFocusStepIndex, currentFocusStep.minutes]);

  useEffect(() => {
    const tick = async () => {
      const nextApp = await getActiveApp();
      setActiveApp(nextApp);
      getUsageSummary(usagePeriod).then(setSummary).catch(console.error);
    };

    tick().catch(console.error);
    const timer = window.setInterval(() => tick().catch(console.error), 3000);
    return () => window.clearInterval(timer);
  }, [usagePeriod]);

  useEffect(() => {
    listApps().then(setAppCatalog).catch(console.error);
    const timer = window.setInterval(() => listApps().then(setAppCatalog).catch(console.error), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      getPermissions().then(setPermissions).catch(console.error);
      getBrowserBridgeStatus().then(setBrowserBridge).catch(console.error);
    }, 10000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!focusActive) {
      setCoveredWindow(null);
      setCoveredRule(null);
      return;
    }

    let cancelled = false;
    let busy = false;
    let currentOverlayKey: string | null = activeOverlayKey;

    const tick = async () => {
      if (busy) return;
      busy = true;

      try {
        const externalWindows = await getExternalWindows();
        if (cancelled) return;

        const classifiedWindows = externalWindows.map((window, index) => ({
          index,
          window,
          rule: findMatchingRule(window, rules, currentFocusStep.phase, activeFocus)
        }));
        const matches = classifiedWindows
          .filter((match): match is { index: number; window: WindowBounds; rule: FocusRule } => Boolean(match.rule));
        const targets: OverlayTarget[] = matches
          .flatMap(({ index, window, rule }) => {
            const windowsAbove = externalWindows.slice(0, index);
            const visibleRects = visibleRectsForWindow(window, windowsAbove);
            const baseKey = window.tauriWindowLabel ? `tauri-${window.tauriWindowLabel}` : window.windowId ?? window.pid ?? window.bundleId;

            return visibleRects.map((rect, rectIndex) => ({
              key: `${baseKey}-${rectIndex}`,
              mode: (rule.mode === "block" ? "block" : "veil") as OverlayTarget["mode"],
              targetWindowId: window.windowId,
              parentLabel: window.tauriWindowLabel,
              alwaysOnTop: true,
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height
            }));
          })
          .sort((left, right) => Number(Boolean(left.parentLabel)) - Number(Boolean(right.parentLabel)));

        if (targets.length === 0) {
          setCoveredWindow(null);
          setCoveredRule(null);

          if (currentOverlayKey) {
            await hideNativeOverlay();
            currentOverlayKey = null;
            setActiveOverlayKey(null);
          }

          return;
        }

        const nextOverlayKey = targets
          .map((target) => `${target.key}:${target.mode}`)
          .sort()
          .join("|");
        const primaryMatch = matches[0];

        setCoveredWindow(primaryMatch.window);
        setCoveredRule(primaryMatch.rule);
        await syncNativeOverlays(targets);

        if (currentOverlayKey !== nextOverlayKey) {
          currentOverlayKey = nextOverlayKey;
          setActiveOverlayKey(nextOverlayKey);
        }
      } catch (error) {
        console.error(error);
        setCoveredWindow(null);
        setCoveredRule(null);

        if (currentOverlayKey) {
          await hideNativeOverlay();
          currentOverlayKey = null;
          setActiveOverlayKey(null);
        }
      } finally {
        busy = false;
      }
    };

    tick().catch(console.error);
    const timer = window.setInterval(() => tick().catch(console.error), 500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeFocus, activeOverlayKey, currentFocusStep.phase, focusActive, rules]);

  useEffect(() => {
    if (!focusActive) return;

    const timer = window.setInterval(() => {
      setRemaining((value) => {
        if (value <= 1) {
          advanceFocusStep().catch(console.error);
          return 0;
        }
        return value - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [focusActive]);

  const trackedApps = useMemo(
    () =>
      summary.apps.map((app) => ({
        ...app,
        color: usageColors[app.category]
      })),
    [summary.apps]
  );

  const iconTargets = useMemo(() => {
    const targets = new Map<string, string>();
    const addTarget = (bundleId?: string, name?: string) => {
      if (!bundleId || bundleId.startsWith("unknown.")) return;
      targets.set(bundleId, name?.trim() || bundleId);
    };

    addTarget(activeApp.bundleId, activeApp.name);
    addTarget(coveredWindow?.bundleId, coveredWindow?.appName);
    summary.apps.forEach((app) => addTarget(app.bundleId, app.name));
    rules.forEach((rule) => addTarget(rule.bundleId, rule.label));

    return Array.from(targets, ([bundleId, appName]) => ({ bundleId, appName }));
  }, [activeApp, coveredWindow, rules, summary.apps]);

  useEffect(() => {
    const missingTargets = iconTargets.filter(({ bundleId }) => appIcons[bundleId] === undefined);
    if (missingTargets.length === 0) return;

    let cancelled = false;
    missingTargets.forEach(({ bundleId, appName }) => {
      getAppIcon(bundleId, appName)
        .then((icon) => {
          if (cancelled) return;
          setAppIcons((current) => {
            if (current[bundleId] !== undefined) return current;
            return { ...current, [bundleId]: icon };
          });
        })
        .catch(() => {
          if (cancelled) return;
          setAppIcons((current) => {
            if (current[bundleId] !== undefined) return current;
            return { ...current, [bundleId]: null };
          });
        });
    });

    return () => {
      cancelled = true;
    };
  }, [appIcons, iconTargets]);

  const totals = useMemo(
    () => ({
      total: summary.totalMinutes,
      deep: summary.deepMinutes,
      distractions: summary.distractionMinutes
    }),
    [summary]
  );

  const blockedRules = rules.filter((rule) => rule.enabled && (rule.workMode === "block" || rule.breakMode === "block")).length;
  const veilRules = rules.filter((rule) => rule.enabled && (rule.workMode === "veil" || rule.breakMode === "veil")).length;

  function selectFocusStep(index: number) {
    const nextIndex = Math.min(Math.max(0, index), Math.max(0, focusPlan.length - 1));
    const nextStep = focusPlan[nextIndex] ?? currentFocusStep;
    focusStepIndexRef.current = nextIndex;
    setFocusStepIndex(nextIndex);
    setRemaining(nextStep.minutes * 60);
  }

  function selectFocusPhase(phase: FocusPhase) {
    if (focusActive) return;
    const sameRoundIndex = focusPlan.findIndex((step) => step.phase === phase && step.round === currentFocusStep.round);
    const nextIndex = sameRoundIndex >= 0 ? sameRoundIndex : focusPlan.findIndex((step) => step.phase === phase);
    if (nextIndex >= 0) selectFocusStep(nextIndex);
  }

  function changeFocusTimer(field: "workMinutes" | "breakMinutes", nextMinutes: number) {
    const fallback = field === "workMinutes" ? focusWorkMinutes(activeFocus) : focusBreakMinutes(activeFocus);
    const nextValue = clampTimerMinutes(nextMinutes, fallback, field === "workMinutes" ? 1 : 0, field === "workMinutes" ? 180 : 60);
    const patch = field === "workMinutes" ? { workMinutes: nextValue } : { breakMinutes: nextValue };
    updateFocusProfile(activeFocusId, patch).catch(console.error);
    if (currentFocusStep.phase === (field === "workMinutes" ? "work" : "break")) setRemaining(nextValue * 60);
  }

  function changeFocusRounds(nextRounds: number) {
    const nextValue = clampFocusRounds(nextRounds);
    updateFocusProfile(activeFocusId, { rounds: nextValue }).catch(console.error);
  }

  async function advanceFocusStep() {
    if (advancingFocusRef.current) return;
    advancingFocusRef.current = true;

    try {
      const sessionId = focusSessionRef.current;
      if (sessionId) {
        await finishFocusSession(sessionId, true);
        focusSessionRef.current = null;
        setFocusSessionId(null);
      }

      const plan = focusPlanRef.current.length > 0 ? focusPlanRef.current : buildFocusPlan(activeFocus);
      const nextIndex = focusStepIndexRef.current + 1;

      if (nextIndex < plan.length) {
        const nextStep = plan[nextIndex];
        const nextSessionId = await startFocusSession(nextStep.minutes * 60, nextStep.phase);
        focusSessionRef.current = nextSessionId;
        focusStepIndexRef.current = nextIndex;
        setFocusSessionId(nextSessionId);
        setFocusStepIndex(nextIndex);
        setRemaining(nextStep.minutes * 60);
        setFocusActive(true);
      } else {
        setFocusActive(false);
        setActiveOverlayKey(null);
        hideNativeOverlay().catch(console.error);
        focusStepIndexRef.current = 0;
        setFocusStepIndex(0);
        setRemaining((plan[0]?.minutes ?? 25) * 60);
      }

      getUsageSummary(usagePeriodRef.current).then(setSummary).catch(console.error);
    } finally {
      advancingFocusRef.current = false;
    }
  }

  async function startFocus() {
    const step = focusPlan[focusStepIndexRef.current] ?? currentFocusStep;
    const sessionId = await startFocusSession(step.minutes * 60, step.phase);
    focusSessionRef.current = sessionId;
    setFocusSessionId(sessionId);
    setFocusActive(true);
    setRemaining(step.minutes * 60);
    getUsageSummary(usagePeriod).then(setSummary).catch(console.error);
  }

  function stopFocus() {
    setFocusActive(false);
    setActiveOverlayKey(null);
    hideNativeOverlay().catch(console.error);
    const sessionId = focusSessionRef.current ?? focusSessionId;
    if (sessionId) {
      finishFocusSession(sessionId, false)
        .then(() => getUsageSummary(usagePeriod))
        .then(setSummary)
        .catch(console.error);
    }
    focusSessionRef.current = null;
    setFocusSessionId(null);
  }

  async function updateRule(id: string, patch: Partial<FocusRule>) {
    const current = rules.find((item) => item.id === id);
    if (!current) return;

    const nextRule = { ...current, ...patch };
    nextRule.mode = patch.mode ?? legacyModeForRule(nextRule.workMode, nextRule.breakMode);
    setRules((items) => items.map((item) => (item.id === id ? nextRule : item)));

    try {
      const saved = await saveRule(nextRule);
      setRules((items) => items.map((item) => (item.id === id ? saved : item)));
    } catch (error) {
      console.error(error);
      setRules((items) => items.map((item) => (item.id === id ? current : item)));
    }
  }

  async function addRuleForFrontWindow(mode: RuleMode = "veil", phase: FocusPhase = currentFocusStep.phase) {
    setRulesBusy(true);
    try {
      const rule = await addActiveWindowRule(mode, activeFocusId, phase);
      setRules((items) => {
        const existing = items.some((item) => item.id === rule.id);
        if (existing) return items.map((item) => (item.id === rule.id ? rule : item));
        return [rule, ...items];
      });
    } catch (error) {
      console.error(error);
    } finally {
      setRulesBusy(false);
    }
  }

  async function setAppRule(app: AppCatalogItem, patch: Partial<FocusRule>) {
    const existing = rules.find((rule) => rule.bundleId === app.bundleId);
    if (existing) {
      await updateRule(existing.id, patch);
      return;
    }

    const workMode = patch.workMode ?? activeFocus?.defaultWorkMode ?? "allow";
    const breakMode = patch.breakMode ?? activeFocus?.defaultBreakMode ?? "allow";
    const rule: FocusRule = {
      id: "",
      focusId: activeFocusId,
      label: app.name,
      bundleId: app.bundleId,
      mode: legacyModeForRule(workMode, breakMode),
      workMode,
      breakMode,
      enabled: patch.enabled ?? true
    };

    setRulesBusy(true);
    try {
      const saved = await saveRule(rule);
      setRules((items) => {
        const alreadySaved = items.some((item) => item.id === saved.id);
        if (alreadySaved) return items.map((item) => (item.id === saved.id ? saved : item));
        return [saved, ...items];
      });
    } finally {
      setRulesBusy(false);
    }
  }

  async function setTagRules(apps: AppCatalogItem[], patch: Partial<FocusRule>) {
    if (apps.length === 0) return;

    setRulesBusy(true);
    try {
      const savedRules: FocusRule[] = [];

      for (const app of apps) {
        const existing = rules.find((rule) => rule.bundleId === app.bundleId);
        if (existing) {
          const nextRule = { ...existing, ...patch };
          nextRule.mode = patch.mode ?? legacyModeForRule(nextRule.workMode, nextRule.breakMode);
          savedRules.push(await saveRule(nextRule));
          continue;
        }

        const workMode = patch.workMode ?? activeFocus?.defaultWorkMode ?? "allow";
        const breakMode = patch.breakMode ?? activeFocus?.defaultBreakMode ?? "allow";
        savedRules.push(
          await saveRule({
            id: "",
            focusId: activeFocusId,
            label: app.name,
            bundleId: app.bundleId,
            mode: legacyModeForRule(workMode, breakMode),
            workMode,
            breakMode,
            enabled: patch.enabled ?? true
          })
        );
      }

      setRules((items) => {
        const byId = new Map(items.map((item) => [item.id, item]));
        savedRules.forEach((rule) => byId.set(rule.id, rule));
        return Array.from(byId.values());
      });
    } finally {
      setRulesBusy(false);
    }
  }

  async function removeRule(id: string) {
    const previous = rules;
    setRules((items) => items.filter((item) => item.id !== id));
    try {
      await deleteRule(id);
    } catch (error) {
      console.error(error);
      setRules(previous);
    }
  }

  async function createAppTag(bundleId: string, tag: string, color?: string) {
    if (!tag.trim()) return;
    const nextCatalog = await addAppTag(bundleId, tag, color);
    setAppCatalog(nextCatalog);
  }

  async function deleteAppTag(bundleId: string, tag: string) {
    const nextCatalog = await removeAppTag(bundleId, tag);
    setAppCatalog(nextCatalog);
  }

  async function updateAppTagColor(tag: string, color: string) {
    const nextCatalog = await setAppTagColor(tag, color);
    setAppCatalog(nextCatalog);
  }

  async function openBrowserSetup(browser: "arc" | "chrome" | "edge") {
    await revealBrowserExtension();
    await openBrowserExtensionsPage(browser);
    getBrowserBridgeStatus().then(setBrowserBridge).catch(console.error);
  }

  async function createFocusProfile() {
    if (!newFocus.name.trim()) return;
    const saved = await saveProfile(newFocus);
    setFocusProfiles((items) => {
      const existing = items.some((item) => item.id === saved.id);
      if (existing) return items.map((item) => (item.id === saved.id ? saved : item));
      return [...items, saved];
    });
    setActiveFocusId(saved.id);
    setFocusStepIndex(0);
    focusStepIndexRef.current = 0;
    setNewFocus({
      id: "",
      name: "",
      color: "#f4f4f5",
      workMinutes: 25,
      breakMinutes: 5,
      rounds: 1,
      defaultWorkMode: "allow",
      defaultBreakMode: "allow",
      enabled: true
    });
  }

  async function removeFocusProfile(id: string) {
    if (focusProfiles.length <= 1) return;
    const previousProfiles = focusProfiles;
    const previousActiveId = activeFocusId;
    const nextProfiles = focusProfiles.filter((profile) => profile.id !== id);
    const nextActiveId = previousActiveId === id ? nextProfiles[0]?.id ?? "deep-work" : previousActiveId;

    setFocusProfiles(nextProfiles);
    setActiveFocusId(nextActiveId);
    setFocusStepIndex(0);
    focusStepIndexRef.current = 0;
    try {
      await deleteProfile(id);
      setRules(await listRules(nextActiveId));
    } catch (error) {
      console.error(error);
      setFocusProfiles(previousProfiles);
      setActiveFocusId(previousActiveId);
    }
  }

  async function updateFocusProfile(
    id: string,
    patch: Partial<Pick<FocusProfile, "breakMinutes" | "color" | "defaultBreakMode" | "defaultWorkMode" | "rounds" | "workMinutes">>
  ) {
    const current = focusProfiles.find((profile) => profile.id === id);
    if (!current) return;

    const nextProfile = { ...current, ...patch };
    setFocusProfiles((items) => items.map((profile) => (profile.id === id ? nextProfile : profile)));
    try {
      const saved = await saveProfile(nextProfile);
      setFocusProfiles((items) => items.map((profile) => (profile.id === id ? saved : profile)));
    } catch (error) {
      console.error(error);
      setFocusProfiles((items) => items.map((profile) => (profile.id === id ? current : profile)));
    }
  }

  async function updateFocusProfileColor(id: string, color: string) {
    await updateFocusProfile(id, { color });
  }

  function startTitlebarDrag(event: ReactMouseEvent) {
    if (event.button !== 0) return;
    getCurrentWindow().startDragging().catch(console.error);
  }

  return (
    <main className="app-shell">
      <div className="window-drag" data-tauri-drag-region />
      <div className={windowFullscreen ? "titlebar-brand fullscreen" : "titlebar-brand"} data-tauri-drag-region onMouseDown={startTitlebarDrag}>
        <strong>FocusVeil</strong>
      </div>

      <aside className="sidebar">
        <nav className="nav-list" aria-label="Primary">
          <NavButton icon={<AppWindow size={17} />} label="Apps" active={view === "apps"} onClick={() => setView("apps")} />
          <NavButton icon={<PieChart size={17} />} label="Usage" active={view === "usage"} onClick={() => setView("usage")} />
          <NavButton icon={<Focus size={17} />} label="Focus" active={view === "focus"} onClick={() => setView("focus")} />
          <NavButton icon={<SlidersHorizontal size={17} />} label="Sound" active={view === "sound"} onClick={() => setView("sound")} />
          <NavButton icon={<Music2 size={17} />} label="Lofi" active={view === "lofi"} onClick={() => setView("lofi")} />
          <NavButton icon={<Settings size={17} />} label="Settings" active={view === "settings"} onClick={() => setView("settings")} />
        </nav>
      </aside>

      <section className="content">
        {view === "apps" && (
          <AppsDashboard apps={appCatalog} onAddTag={createAppTag} onRemoveTag={deleteAppTag} onSetTagColor={updateAppTagColor} />
        )}

        {view === "usage" && (
          <UsageDashboard
            appCatalog={appCatalog}
            appIcons={appIcons}
            apps={trackedApps}
            onPeriodChange={setUsagePeriod}
            period={usagePeriod}
            summary={summary}
            totalMinutes={totals.total}
          />
        )}

        {view === "focus" && (
          <section className="focus-workspace">
            <div className="focus-panel glass large">
              <div className="panel-title">
                <div>
                  <p className="eyebrow">{activeFocus?.name ?? "Session"}</p>
                  <h2>{formatTimer(remaining)}</h2>
                  <span className="focus-step-badge">
                    {focusPhaseLabel(currentFocusStep.phase)} {currentFocusStep.round}/{activeFocusRounds}
                  </span>
                </div>
                <Clock3 size={24} />
              </div>
              <FocusProfilesPanel
                activeFocusId={activeFocusId}
                newFocus={newFocus}
                profiles={focusProfiles}
                onColorChange={(id, color) => updateFocusProfileColor(id, color).catch(console.error)}
                onCreate={() => createFocusProfile().catch(console.error)}
                onDelete={(id) => removeFocusProfile(id).catch(console.error)}
                onNewFocusChange={setNewFocus}
                onSelect={setActiveFocusId}
              />
              <div className="focus-phase-row">
                {(["work", "break"] as FocusPhase[]).map((phase) => (
                  <button
                    className={currentFocusStep.phase === phase ? "active" : ""}
                    disabled={focusActive || (phase === "break" && focusBreakMinutes(activeFocus) === 0)}
                    key={phase}
                    onClick={() => selectFocusPhase(phase)}
                    type="button"
                  >
                    <span>{focusPhaseLabel(phase)}</span>
                    <b>{phase === "work" ? focusWorkMinutes(activeFocus) : focusBreakMinutes(activeFocus)}m</b>
                  </button>
                ))}
              </div>
              <div className="focus-plan-summary">
                <span>{focusPlan.length} steps</span>
                <span>
                  <b>Total</b> {formatMinutes(activeFocusTotalMinutes)}
                </span>
                <span>
                  <b>Work</b> {formatMinutes(activeFocusWorkTotalMinutes)}
                </span>
                <span>
                  <b>Rest</b> {formatMinutes(activeFocusBreakTotalMinutes)}
                </span>
              </div>
              <div className="focus-total-grid">
                <span>
                  Today work <b>{formatMinutes(summary.focusWorkMinutes)}</b>
                </span>
                <span>
                  Today rest <b>{formatMinutes(summary.focusBreakMinutes)}</b>
                </span>
              </div>
              <div className="pomodoro-grid">
                <label>
                  <span>Work</span>
                  <input
                    max={180}
                    min={1}
                    onChange={(event) => changeFocusTimer("workMinutes", Number(event.target.value))}
                    type="number"
                    value={focusWorkMinutes(activeFocus)}
                  />
                </label>
                <label>
                  <span>Rest</span>
                  <input
                    max={60}
                    min={0}
                    onChange={(event) => changeFocusTimer("breakMinutes", Number(event.target.value))}
                    type="number"
                    value={focusBreakMinutes(activeFocus)}
                  />
                </label>
                <label>
                  <span>Rounds</span>
                  <input max={12} min={1} onChange={(event) => changeFocusRounds(Number(event.target.value))} type="number" value={activeFocusRounds} />
                </label>
              </div>
              <div className="focus-defaults-grid">
                <label>
                  <span>Work default</span>
                  <ModeSelect
                    value={activeFocus?.defaultWorkMode ?? "allow"}
                    onChange={(mode) => updateFocusProfile(activeFocusId, { defaultWorkMode: mode }).catch(console.error)}
                  />
                </label>
                <label>
                  <span>Rest default</span>
                  <ModeSelect
                    value={activeFocus?.defaultBreakMode ?? "allow"}
                    onChange={(mode) => updateFocusProfile(activeFocusId, { defaultBreakMode: mode }).catch(console.error)}
                  />
                </label>
              </div>
              <div className="focus-actions">
                {focusActive ? (
                  <button className="primary danger" onClick={stopFocus}>
                    <Pause size={18} />
                    Stop
                  </button>
                ) : (
                  <button className="primary" onClick={() => startFocus().catch(console.error)}>
                    <Play size={18} />
                    Start focus
                  </button>
                )}
                <button className="icon-button" onClick={() => setRemaining(currentFocusStep.minutes * 60)} aria-label="Reset timer">
                  <TimerReset size={18} />
                </button>
              </div>
            </div>
            <div className="panel glass rules-panel">
              <div className="panel-header">
                <div>
                  <p className="eyebrow">{activeFocus?.name ?? "Focus"}</p>
                  <h2>Rules</h2>
                </div>
                <button className="ghost icon-label" onClick={() => addRuleForFrontWindow("block")} disabled={rulesBusy}>
                  <Blocks size={16} />
                  Front app
                </button>
              </div>
              <RulesPanel
                activeFocus={activeFocus}
                appCatalog={appCatalog}
                rules={rules}
                rulesBusy={rulesBusy}
                onDelete={removeRule}
                onAddTag={(bundleId, tag, color) => createAppTag(bundleId, tag, color)}
                onRemoveTag={(bundleId, tag) => deleteAppTag(bundleId, tag)}
                onSetAppRule={(app, patch) => setAppRule(app, patch).catch(console.error)}
                onSetTagRules={(apps, patch) => setTagRules(apps, patch).catch(console.error)}
                onUpdate={updateRule}
              />
            </div>
          </section>
        )}

        <div className={view === "sound" ? "view-panel active" : "view-panel"} aria-hidden={view !== "sound"}>
          <SoundGenerator />
        </div>

        <div className={view === "lofi" ? "view-panel active" : "view-panel"} aria-hidden={view !== "lofi"}>
          <LofiGenerator />
        </div>

        {view === "settings" && (
          <section className="settings-workspace">
            <div className="panel glass">
              <div className="panel-header">
                <div>
                  <p className="eyebrow">System</p>
                  <h2>Permissions</h2>
                </div>
                <RefreshCw size={18} />
              </div>
              <div className="permission-list">
                <button className={`permission ${permissions.accessibility}`} onClick={() => openMacOsPermissionPane("accessibility")}>
                  <Lock size={15} />
                  <span>Accessibility</span>
                  <b>{permissionLabel(permissions.accessibility)}</b>
                </button>
                <button className={`permission ${permissions.screenRecording}`} onClick={() => openMacOsPermissionPane("screenRecording")}>
                  <EyeOff size={15} />
                  <span>Screen capture</span>
                  <b>{permissionLabel(permissions.screenRecording)}</b>
                </button>
                <button className="permission" onClick={() => refreshSystemState().catch(console.error)}>
                  <RefreshCw size={15} />
                  <span>Refresh</span>
                  <b>Status</b>
                </button>
              </div>
            </div>
            <div className="panel glass">
              <div className="panel-header">
                <div>
                  <p className="eyebrow">Browser</p>
                  <h2>Extension</h2>
                </div>
                <div className={`live-pill ${browserBridge?.running ? "active" : ""}`}>
                  <span />
                  {browserBridge?.running ? `Port ${browserBridge.port}` : "Offline"}
                </div>
              </div>
              <div className="browser-actions">
                <button className="primary" onClick={() => openBrowserSetup("arc").catch(console.error)}>
                  <ExternalLink size={18} />
                  Open Arc setup
                </button>
                <button className="ghost" onClick={() => openBrowserSetup("chrome").catch(console.error)}>
                  <ExternalLink size={16} />
                  Chrome
                </button>
                <button className="ghost" onClick={() => revealBrowserExtension().catch(console.error)}>
                  <FolderOpen size={16} />
                  Folder
                </button>
              </div>
              <div className="path-box">{browserBridge?.extensionPath ?? "Resolving extension path..."}</div>
            </div>
          </section>
        )}
      </section>
    </main>
  );
}

function NavButton(props: { icon: ReactNode; label: string; active: boolean; onClick: () => void }) {
  return (
    <button className={props.active ? "nav-item active" : "nav-item"} onClick={props.onClick}>
      {props.icon}
      {props.label}
    </button>
  );
}

type VisibleUsageApp = TrackedApp & { color: string; sourceBundleIds: string[] };

type UsageChartSegment = {
  key: string;
  label: string;
  value: number;
  color: string;
  icon?: string | null;
  iconName: string;
  kind: "app" | "tag";
  timeline: number[];
};

type UsageChartHover = {
  period: UsagePeriod;
  segment: UsageChartSegment;
  x: number;
  y: number;
};

type TimelineHover = {
  items: Array<{ color: string; label: string; seconds: number }>;
  label: string;
  total: number;
  x: number;
  y: number;
};

function pad2(value: number) {
  return value.toString().padStart(2, "0");
}

function shortDateLabel(date: Date) {
  return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

function shortMonthLabel(date: Date) {
  return `${pad2(date.getMonth() + 1)}/${date.getFullYear().toString().slice(-2)}`;
}

function labelsForPeriod(period: UsagePeriod, timeline: UsageSummary["timelineUsage"]) {
  if (period === "day") return hoursOfDay.map((hour) => pad2(hour));

  if (period === "week" || period === "month") {
    const length = period === "week" ? 7 : 30;
    return Array.from({ length }, (_, index) => {
      const date = new Date();
      date.setDate(date.getDate() - (length - 1 - index));
      return shortDateLabel(date);
    });
  }

  if (period === "year") {
    return Array.from({ length: 12 }, (_, index) => {
      const date = new Date();
      date.setDate(1);
      date.setMonth(date.getMonth() - (11 - index));
      return shortMonthLabel(date);
    });
  }

  const labels = [...timeline]
    .sort((left, right) => left.bucket - right.bucket)
    .map((point) => point.label);
  return labels.length > 0 ? labels : ["All"];
}

function emptyTimelineSeries(length: number): number[] {
  return Array.from<number>({ length: Math.max(1, length) }).fill(0);
}

function addTimelineSeries(target: number[], source: number[]) {
  source.forEach((seconds, index) => {
    if (index < target.length) target[index] = (target[index] ?? 0) + seconds;
  });
}

function shouldShowTimelineLabel(index: number, total: number, period: UsagePeriod) {
  if (period === "day") return index % 3 === 0 || index === total - 1;
  if (period === "week") return true;
  if (period === "month") return index % 5 === 0 || index === total - 1;
  if (period === "year") return true;
  return index === 0 || index === total - 1 || index % Math.ceil(total / 6) === 0;
}

function UsageDashboard(props: {
  appCatalog: AppCatalogItem[];
  appIcons: Record<string, string | null>;
  apps: Array<TrackedApp & { color: string }>;
  onPeriodChange: (period: UsagePeriod) => void;
  period: UsagePeriod;
  summary: UsageSummary;
  totalMinutes: number;
}) {
  const [chartMode, setChartMode] = useState<"apps" | "tags">("apps");
  const [hoveredSegment, setHoveredSegment] = useState<UsageChartHover | null>(null);

  const visibleApps = useMemo<VisibleUsageApp[]>(() => {
    if (props.apps.length <= 7) return props.apps.map((app) => ({ ...app, sourceBundleIds: [app.bundleId] }));

    const top = props.apps.slice(0, 7).map((app) => ({ ...app, sourceBundleIds: [app.bundleId] }));
    const rest = props.apps.slice(7);
    const otherSeconds = rest.reduce((sum, app) => sum + app.seconds, 0);
    const otherMinutes = Math.ceil(otherSeconds / 60);

    return [
      ...top,
      {
        name: "Others",
        bundleId: "focusveil.others",
        category: "neutral" as const,
        minutes: otherMinutes,
        seconds: otherSeconds,
        color: usageColors.neutral,
        sourceBundleIds: rest.map((app) => app.bundleId)
      }
    ];
  }, [props.apps]);

  const tagLookup = useMemo(() => {
    const lookup = new Map<string, string[]>();
    props.appCatalog.forEach((app) => lookup.set(app.bundleId, appDisplayTags(app).map((tag) => tag.name)));
    return lookup;
  }, [props.appCatalog]);
  const tagColorLookup = useMemo(() => {
    const lookup = new Map<string, string>();
    props.appCatalog.forEach((app) => {
      appDisplayTags(app).forEach((tag) => lookup.set(tag.name, tag.color));
    });
    return lookup;
  }, [props.appCatalog]);
  const timelineLabels = useMemo(
    () => labelsForPeriod(props.period, props.summary.timelineUsage ?? []),
    [props.period, props.summary.timelineUsage]
  );
  const timelineByBundle = useMemo(() => {
    const lookup = new Map<string, number[]>();
    (props.summary.appTimelineUsage ?? []).forEach((entry) => {
      if (entry.bucket < 0 || entry.bucket >= timelineLabels.length) return;
      const series = lookup.get(entry.bundleId) ?? emptyTimelineSeries(timelineLabels.length);
      series[entry.bucket] += entry.seconds;
      lookup.set(entry.bundleId, series);
    });

    if (lookup.size === 0 && props.period === "day") {
      (props.summary.appHourlyUsage ?? []).forEach((entry) => {
        if (entry.hour < 0 || entry.hour > 23) return;
        const series = lookup.get(entry.bundleId) ?? emptyTimelineSeries(timelineLabels.length);
        series[entry.hour] += entry.seconds;
        lookup.set(entry.bundleId, series);
      });
    }

    return lookup;
  }, [props.period, props.summary.appHourlyUsage, props.summary.appTimelineUsage, timelineLabels.length]);

  function timelineForBundleIds(bundleIds: string[], fallbackSeconds = 0) {
    const series = emptyTimelineSeries(timelineLabels.length);
    bundleIds.forEach((bundleId) => {
      const source = timelineByBundle.get(bundleId);
      if (source) addTimelineSeries(series, source);
    });

    const hasTimelineData = series.some((seconds) => seconds > 0);
    if (!hasTimelineData && fallbackSeconds > 0) {
      series[Math.min(series.length - 1, props.period === "day" ? new Date().getHours() : series.length - 1)] = fallbackSeconds;
    }

    return series;
  }

  const chartSegments = useMemo(() => {
    if (chartMode === "apps") {
      return visibleApps
        .filter((app) => app.seconds > 0)
        .map((app, index) => ({
          key: app.name,
          label: app.name,
          value: app.seconds,
          color: app.bundleId === "focusveil.others" ? "#6c7086" : chartPalette[index % chartPalette.length],
          icon: props.appIcons[app.bundleId],
          iconName: app.name,
          kind: "app" as const,
          timeline: timelineForBundleIds(app.sourceBundleIds, app.seconds)
        }));
    }

    const tagSeconds = new Map<string, number>();
    const tagTimeline = new Map<string, number[]>();
    props.apps.forEach((app) => {
      const tags = tagLookup.get(app.bundleId)?.filter(Boolean) ?? [];
      const bucketTags = tags.length > 0 ? tags : ["untagged"];
      const appTimeline = timelineForBundleIds([app.bundleId], app.seconds);
      bucketTags.forEach((tag) => {
        tagSeconds.set(tag, (tagSeconds.get(tag) ?? 0) + app.seconds);
        const series = tagTimeline.get(tag) ?? emptyTimelineSeries(timelineLabels.length);
        addTimelineSeries(series, appTimeline);
        tagTimeline.set(tag, series);
      });
    });

    const sortedTags = Array.from(tagSeconds, ([key, value]) => ({ key, value }))
      .sort((left, right) => right.value - left.value)
      .filter((segment) => segment.key !== "untagged");
    const untagged = tagSeconds.has("untagged") ? { key: "untagged", value: tagSeconds.get("untagged") ?? 0 } : null;
    const visibleTags = untagged ? [...sortedTags.slice(0, 7), untagged] : sortedTags.slice(0, 8);

    return visibleTags
      .map((segment, index) => ({
        ...segment,
        label: segment.key,
        iconName: segment.key,
        kind: "tag" as const,
        timeline: tagTimeline.get(segment.key) ?? emptyTimelineSeries(timelineLabels.length),
        color: tagColorLookup.get(segment.key) ?? chartPalette[index % chartPalette.length]
      }));
  }, [chartMode, props.appIcons, props.apps, tagColorLookup, tagLookup, timelineByBundle, timelineLabels.length, visibleApps]);
  const timelineStacks = useMemo(
    () =>
      visibleApps.map((app, index) => ({
        key: app.bundleId,
        label: app.name,
        color: app.bundleId === "focusveil.others" ? "#6c7086" : chartPalette[index % chartPalette.length],
        series: timelineForBundleIds(app.sourceBundleIds, app.seconds)
      })),
    [timelineByBundle, timelineLabels.length, visibleApps]
  );
  const chartTotalSeconds = chartSegments.reduce((sum, segment) => sum + segment.value, 0);
  const chartSlices = useMemo(() => {
    let angleOffset = 0;
    return chartSegments.map((segment) => {
      const segmentAngle = chartTotalSeconds > 0 ? (segment.value / chartTotalSeconds) * 360 : 0;
      const startAngle = angleOffset;
      const endAngle = angleOffset + segmentAngle;
      angleOffset = endAngle;
      return { ...segment, startAngle, endAngle, path: donutSegmentPath(startAngle, endAngle) };
    });
  }, [chartSegments, chartTotalSeconds]);
  const periodMeta = usagePeriods.find((period) => period.id === props.period) ?? usagePeriods[0];

  function moveTooltip(segment: UsageChartSegment, event: ReactPointerEvent) {
    setHoveredSegment({ period: props.period, segment, x: event.clientX, y: event.clientY });
  }

  return (
    <section className="usage-dashboard">
      <div className="panel glass radial-panel">
        <div className="panel-header">
          <div>
            <p className="eyebrow">{periodMeta.eyebrow}</p>
            <h2>{chartMode === "apps" ? "Apps mix" : "Tags mix"}</h2>
          </div>
          <div className="usage-controls">
            <div className="period-toggle" aria-label="Usage period">
              {usagePeriods.map((period) => (
                <button className={props.period === period.id ? "active" : ""} key={period.id} onClick={() => props.onPeriodChange(period.id)}>
                  {period.label}
                </button>
              ))}
            </div>
            <div className="chart-toggle" aria-label="Usage chart mode">
              <button className={chartMode === "apps" ? "active" : ""} onClick={() => setChartMode("apps")}>
                Apps
              </button>
              <button className={chartMode === "tags" ? "active" : ""} onClick={() => setChartMode("tags")}>
                Tags
              </button>
            </div>
          </div>
        </div>
        <div className="radial-chart-wrap">
          <svg className="radial-chart" viewBox="0 0 120 120" role="img" aria-label="Usage radial chart">
            <circle className="radial-track" cx="60" cy="60" r="44" />
            {chartSlices.map((segment) => (
              <path
                className="radial-segment"
                d={segment.path}
                fill={segment.color}
                key={segment.key}
                onPointerEnter={(event) => moveTooltip(segment, event)}
                onPointerLeave={() => setHoveredSegment(null)}
                onPointerMove={(event) => moveTooltip(segment, event)}
              />
            ))}
          </svg>
          <div className="radial-center">
            <strong>{formatMinutes(props.summary.totalMinutes)}</strong>
          </div>
        </div>
        <div className="radial-legend">
          {chartSegments.length === 0 ? (
            <span>
              <i style={{ background: "#6c7086" }} />
              No data
            </span>
          ) : null}
          {chartSegments.map((segment) => (
            <span
              key={segment.key}
              onPointerEnter={(event) => moveTooltip(segment, event)}
              onPointerLeave={() => setHoveredSegment(null)}
              onPointerMove={(event) => moveTooltip(segment, event)}
            >
              <i style={{ background: segment.color }} />
              {segment.key}
            </span>
          ))}
        </div>
        <UsageTimelineStackedChart
          focusIntervals={props.summary.focusIntervals ?? []}
          labels={timelineLabels}
          period={props.period}
          stacks={timelineStacks}
        />
      </div>

      <UsagePanel appIcons={props.appIcons} apps={visibleApps} totalMinutes={props.totalMinutes} />
      {hoveredSegment ? createPortal(<UsageChartTooltip hover={hoveredSegment} />, document.body) : null}
    </section>
  );
}

function UsageChartTooltip(props: { hover: UsageChartHover }) {
  const left = Math.min(props.hover.x + 16, Math.max(16, window.innerWidth - 260));
  const top = Math.min(props.hover.y + 16, Math.max(16, window.innerHeight - 178));

  return (
    <div className="usage-chart-tooltip" style={{ left, top }}>
      <div className="tooltip-head">
        <div className="tooltip-title">
          {props.hover.segment.kind === "app" ? (
            <AppIconBadge icon={props.hover.segment.icon} name={props.hover.segment.iconName} />
          ) : (
            <span className="tooltip-tag-icon">
              <Tag size={13} />
            </span>
          )}
          <strong>{props.hover.segment.label}</strong>
        </div>
        <span>{formatSeconds(props.hover.segment.value)}</span>
      </div>
      <MiniTimelineChart period={props.hover.period} series={props.hover.segment.timeline} />
    </div>
  );
}

function timelineScaleMax(period: UsagePeriod, totals: number[]) {
  if (period === "day") return 60 * 60;
  return Math.max(...totals, 1);
}

function MiniTimelineChart(props: { period: UsagePeriod; series: number[] }) {
  const max = timelineScaleMax(props.period, props.series);

  return (
    <div className="mini-timeline-chart" aria-hidden="true">
      {props.series.map((seconds, index) => (
        <i
          key={index}
          style={{
            height: `${seconds > 0 ? Math.max(3, Math.min(100, (seconds / max) * 100)) : 0}%`,
            opacity: seconds > 0 ? 1 : 0
          }}
        />
      ))}
    </div>
  );
}

function UsageTimelineStackedChart(props: {
  focusIntervals: FocusInterval[];
  labels: string[];
  period: UsagePeriod;
  stacks: Array<{ key: string; label: string; color: string; series: number[] }>;
}) {
  const [hover, setHover] = useState<TimelineHover | null>(null);
  const totals = props.labels.map((_, index) => props.stacks.reduce((sum, stack) => sum + (stack.series[index] ?? 0), 0));
  const max = timelineScaleMax(props.period, totals);
  const focusBands = props.focusIntervals.flatMap((interval, intervalIndex) =>
    focusIntervalBands(interval).map((band, bandIndex) => ({ ...band, key: `${intervalIndex}-${bandIndex}` }))
  );

  function moveTimelineTooltip(index: number, event: ReactPointerEvent) {
    const total = totals[index] ?? 0;
    if (total <= 0) {
      setHover(null);
      return;
    }

    const items = props.stacks
      .map((stack) => ({ color: stack.color, label: stack.label, seconds: stack.series[index] ?? 0 }))
      .filter((item) => item.seconds > 0)
      .sort((left, right) => right.seconds - left.seconds);

    setHover({ items, label: props.labels[index], total, x: event.clientX, y: event.clientY });
  }

  return (
    <div className="timeline-stack-wrap">
      <div className="timeline-stack-chart" role="img" aria-label="Usage timeline by app">
        {focusBands.map((band) => (
          <i
            className={band.completed ? "timeline-focus-band completed" : "timeline-focus-band"}
            key={band.key}
            style={{ left: `${band.left}%`, width: `${Math.max(0.45, band.width)}%` }}
          />
        ))}
        <div className="timeline-bars" style={{ gridTemplateColumns: `repeat(${props.labels.length}, minmax(0, 1fr))` }}>
          {props.labels.map((label, index) => {
            const total = totals[index];
            const height = total > 0 ? Math.max(2, Math.min(100, (total / max) * 100)) : 0;
            const segments = props.stacks
              .map((stack) => ({ key: stack.key, label: stack.label, color: stack.color, seconds: stack.series[index] ?? 0 }))
              .filter((segment) => segment.seconds > 0);

            return (
              <div
                className="timeline-bar-shell"
                key={`${label}-${index}`}
                onPointerEnter={(event) => moveTimelineTooltip(index, event)}
                onPointerLeave={() => setHover(null)}
                onPointerMove={(event) => moveTimelineTooltip(index, event)}
              >
                <div className="timeline-bar" style={{ height: `${height}%` }}>
                  {segments.map((segment) => (
                    <span
                      key={segment.key}
                      style={{
                        height: `${Math.max(7, total > 0 ? (segment.seconds / total) * 100 : 0)}%`,
                        background: segment.color
                      }}
                      title={`${segment.label}: ${formatSeconds(segment.seconds)}`}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="timeline-axis" style={{ gridTemplateColumns: `repeat(${props.labels.length}, minmax(0, 1fr))` }}>
        {props.labels.map((label, index) => (
          <span key={`${label}-${index}`}>{shouldShowTimelineLabel(index, props.labels.length, props.period) ? label : ""}</span>
        ))}
      </div>
      {hover ? createPortal(<TimelineColumnTooltip hover={hover} />, document.body) : null}
    </div>
  );
}

function TimelineColumnTooltip(props: { hover: TimelineHover }) {
  const width = 264;
  const estimatedHeight = Math.min(220, 46 + props.hover.items.slice(0, 8).length * 24);
  const left = props.hover.x + width + 16 > window.innerWidth ? props.hover.x - width - 12 : props.hover.x + 12;
  const top = props.hover.y + estimatedHeight + 44 > window.innerHeight ? props.hover.y - estimatedHeight - 12 : props.hover.y + 44;

  return (
    <div className="timeline-column-tooltip" style={{ left: Math.max(10, left), top: Math.max(10, top) }}>
      <div className="tooltip-head">
        <strong>{props.hover.label}</strong>
        <span>{formatSeconds(props.hover.total)}</span>
      </div>
      <div className="timeline-tooltip-list">
        {props.hover.items.length === 0 ? (
          <span className="timeline-tooltip-empty">No usage</span>
        ) : (
          props.hover.items.slice(0, 8).map((item) => (
            <div className="timeline-tooltip-row" key={item.label}>
              <i style={{ background: item.color }} />
              <span>{item.label}</span>
              <b>{formatSeconds(item.seconds)}</b>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function AppsDashboard(props: {
  apps: AppCatalogItem[];
  onAddTag: (bundleId: string, tag: string, color?: string) => Promise<void>;
  onRemoveTag: (bundleId: string, tag: string) => Promise<void>;
  onSetTagColor: (tag: string, color: string) => Promise<void>;
}) {
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [activeTagInput, setActiveTagInput] = useState<string | null>(null);
  const [tagMenuRect, setTagMenuRect] = useState<DOMRect | null>(null);
  const [tagColorMenu, setTagColorMenu] = useState<{ rect: DOMRect; tag: AppTag } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const existingTags = useMemo(() => {
    const tags = new Map<string, AppTag>();
    props.apps.forEach((app) => {
      appDisplayTags(app).forEach((tag) => {
        if (!tags.has(tag.name)) tags.set(tag.name, tag);
      });
    });
    return Array.from(tags.values()).sort((left, right) => left.name.localeCompare(right.name));
  }, [props.apps]);
  const filteredApps = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return props.apps;

    return props.apps.filter((app) => {
      const haystack = `${app.name} ${app.bundleId} ${appDisplayTags(app).map((tag) => tag.name).join(" ")}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [props.apps, query]);

  function suggestionsFor(app: AppCatalogItem) {
    const draft = tagDrafts[app.bundleId]?.trim().toLowerCase() ?? "";
    if (activeTagInput !== app.bundleId) return [];

    const appTags = new Set(appDisplayTags(app).map((tag) => tag.name));
    return existingTags
      .filter((tag) => !appTags.has(tag.name) && (!draft || tag.name.toLowerCase().includes(draft)))
      .slice(0, 6);
  }

  const activeSuggestionApp = activeTagInput ? filteredApps.find((app) => app.bundleId === activeTagInput) ?? null : null;
  const activeSuggestions = activeSuggestionApp ? suggestionsFor(activeSuggestionApp) : [];

  function openTagMenu(bundleId: string, input: HTMLInputElement) {
    setActiveTagInput(bundleId);
    setTagMenuRect(input.getBoundingClientRect());
  }

  function openTagColorMenu(tag: AppTag, button: HTMLButtonElement) {
    setTagColorMenu({ rect: button.getBoundingClientRect(), tag });
  }

  async function submitTag(app: AppCatalogItem, selectedTag?: AppTag) {
    const draft = selectedTag?.name ?? tagDrafts[app.bundleId] ?? "";
    if (!draft.trim()) return;
    setBusyKey(app.bundleId);
    try {
      await props.onAddTag(app.bundleId, draft, selectedTag?.color);
      setTagDrafts((current) => ({ ...current, [app.bundleId]: "" }));
      setActiveTagInput(null);
    } finally {
      setBusyKey(null);
    }
  }

  async function removeTag(app: AppCatalogItem, tag: string) {
    setBusyKey(`${app.bundleId}:${tag}`);
    try {
      await props.onRemoveTag(app.bundleId, tag);
    } finally {
      setBusyKey(null);
    }
  }

  async function changeTagColor(tag: AppTag, color: string) {
    setBusyKey(`color:${tag.name}`);
    try {
      await props.onSetTagColor(tag.name, color);
      setTagColorMenu(null);
    } finally {
      setBusyKey(null);
    }
  }

  useEffect(() => {
    if (!activeTagInput && !tagColorMenu) return;

    const close = () => {
      setActiveTagInput(null);
      setTagColorMenu(null);
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [activeTagInput, tagColorMenu]);

  return (
    <section className="apps-workspace">
      <div className="panel glass apps-panel">
        <div className="panel-header">
          <div>
            <p className="eyebrow">Catalog</p>
            <h2>Apps</h2>
          </div>
          <div className="apps-count">
            <Table2 size={16} />
            <span>{filteredApps.length}/{props.apps.length}</span>
          </div>
        </div>

        <label className="apps-search">
          <Search size={16} />
          <input placeholder="Search apps, bundle ids, tags" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>

        <div className="apps-table" role="table" aria-label="Tracked applications">
          {filteredApps.length === 0 ? (
            <div className="empty-state">
              <AppWindow size={18} />
              <span>{props.apps.length === 0 ? "Apps appear here after FocusVeil scans macOS." : "No apps found."}</span>
            </div>
          ) : (
            filteredApps.map((app) => {
              const tags = appDisplayTags(app);

              return (
                <article className="app-table-row" key={app.bundleId} role="row">
                  <div className="app-cell">
                    <LazyAppIconBadge bundleId={app.bundleId} name={app.name} />
                    <div>
                      <strong>{app.name}</strong>
                      <span>{app.bundleId}</span>
                    </div>
                  </div>
                  <div className="app-time-cell">
                    <strong>{formatTrackedTime({ minutes: app.totalMinutes, seconds: app.totalSeconds })}</strong>
                    <span>today {formatTrackedTime({ minutes: app.todayMinutes, seconds: app.todaySeconds })}</span>
                  </div>
                  <form
                    className="tag-input-row"
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitTag(app).catch(console.error);
                    }}
                  >
                    <input
                      placeholder="Add tag"
                      value={tagDrafts[app.bundleId] ?? ""}
                      onBlur={() => window.setTimeout(() => setActiveTagInput((current) => (current === app.bundleId ? null : current)), 140)}
                      onChange={(event) => setTagDrafts((current) => ({ ...current, [app.bundleId]: event.target.value }))}
                      onFocus={(event) => openTagMenu(app.bundleId, event.currentTarget)}
                    />
                    <button className="icon-button" disabled={busyKey === app.bundleId} aria-label={`Add tag to ${app.name}`}>
                      <Plus size={16} />
                    </button>
                  </form>
                  <div className="app-tags-cell">
                    {tags.length === 0 ? <span className="tag-empty">No tags</span> : null}
                    {tags.map((tag) => (
                      <span className="tag-pill" key={tag.name} style={{ background: tagBackground(tag.color), borderColor: tag.color }}>
                        <button
                          aria-label={`Set ${tag.name} color`}
                          className="tag-color-button"
                          disabled={busyKey === `color:${tag.name}`}
                          onClick={(event) => openTagColorMenu(tag, event.currentTarget)}
                          style={{ background: tag.color }}
                          type="button"
                        />
                        <Tag size={12} />
                        <span>{tag.name}</span>
                        <button className="tag-remove" onClick={() => removeTag(app, tag.name).catch(console.error)} disabled={busyKey === `${app.bundleId}:${tag.name}`} type="button">
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
      {activeSuggestionApp && tagMenuRect && activeSuggestions.length > 0
        ? createPortal(
            <div
              className="tag-suggestions"
              style={{
                left: tagMenuRect.left,
                top: tagMenuRect.bottom + 6,
                width: Math.max(tagMenuRect.width + 34 + 6, 220)
              }}
            >
              {activeSuggestions.map((tag) => (
                <button
                  key={tag.name}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    submitTag(activeSuggestionApp, tag).catch(console.error);
                  }}
                  type="button"
                >
                  <i style={{ background: tag.color }} />
                  <span>{tag.name}</span>
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
      {tagColorMenu
        ? createPortal(
            <div
              className="tag-color-menu"
              style={{
                left: tagColorMenu.rect.left,
                top: tagColorMenu.rect.bottom + 6
              }}
            >
              {catppuccinTagColors.map((color) => (
                <button
                  aria-label={color.name}
                  className={tagColorMenu.tag.color.toLowerCase() === color.value ? "active" : ""}
                  key={color.value}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    changeTagColor(tagColorMenu.tag, color.value).catch(console.error);
                  }}
                  title={color.name}
                  type="button"
                >
                  <i style={{ background: color.value }} />
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </section>
  );
}

function FocusProfilesPanel(props: {
  activeFocusId: string;
  newFocus: FocusProfile;
  profiles: FocusProfile[];
  onColorChange: (id: string, color: string) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  onNewFocusChange: (profile: FocusProfile) => void;
  onSelect: (id: string) => void;
}) {
  const [colorMenu, setColorMenu] = useState<{ rect: DOMRect; profile: FocusProfile } | null>(null);
  const [newFocusColorRect, setNewFocusColorRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!colorMenu && !newFocusColorRect) return;
    const close = () => {
      setColorMenu(null);
      setNewFocusColorRect(null);
    };
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [colorMenu, newFocusColorRect]);

  return (
    <div className="focus-profiles">
      <div className="profile-tabs">
        {props.profiles.map((profile) => (
          <div
            className={profile.id === props.activeFocusId ? "profile-tab active" : "profile-tab"}
            key={profile.id}
            onClick={() => props.onSelect(profile.id)}
            role="button"
            tabIndex={0}
          >
            <button
              aria-label={`Set ${profile.name} color`}
              className="profile-color-button"
              onClick={(event) => {
                event.stopPropagation();
                setColorMenu({ rect: event.currentTarget.getBoundingClientRect(), profile });
              }}
              style={{ background: profile.color }}
              type="button"
            />
            <b>{profile.name}</b>
            {props.profiles.length > 1 ? (
              <button
                aria-label={`Delete ${profile.name}`}
                className="profile-delete"
                onClick={(event) => {
                  event.stopPropagation();
                  props.onDelete(profile.id);
                }}
                type="button"
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <div className="focus-sync-row">
        <button
          aria-label="Set new focus color"
          className="profile-color-button new-focus-color"
          onClick={(event) => setNewFocusColorRect(event.currentTarget.getBoundingClientRect())}
          style={{ background: props.newFocus.color }}
          type="button"
        />
        <input
          placeholder="New focus"
          value={props.newFocus.name}
          onChange={(event) => props.onNewFocusChange({ ...props.newFocus, name: event.target.value })}
        />
        <button className="icon-button" onClick={props.onCreate} aria-label="Create focus">
          <Plus size={17} />
        </button>
      </div>
      {colorMenu
        ? createPortal(
            <div
              className="tag-color-menu focus-color-menu"
              style={{
                left: colorMenu.rect.left,
                top: colorMenu.rect.bottom + 6
              }}
            >
              {catppuccinTagColors.map((color) => (
                <button
                  aria-label={color.name}
                  className={colorMenu.profile.color.toLowerCase() === color.value ? "active" : ""}
                  key={color.value}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    props.onColorChange(colorMenu.profile.id, color.value);
                    setColorMenu(null);
                  }}
                  title={color.name}
                  type="button"
                >
                  <i style={{ background: color.value }} />
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
      {newFocusColorRect
        ? createPortal(
            <div
              className="tag-color-menu focus-color-menu"
              style={{
                left: newFocusColorRect.left,
                top: newFocusColorRect.bottom + 6
              }}
            >
              {catppuccinTagColors.map((color) => (
                <button
                  aria-label={color.name}
                  className={props.newFocus.color.toLowerCase() === color.value ? "active" : ""}
                  key={color.value}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    props.onNewFocusChange({ ...props.newFocus, color: color.value });
                    setNewFocusColorRect(null);
                  }}
                  title={color.name}
                  type="button"
                >
                  <i style={{ background: color.value }} />
                </button>
              ))}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

function SoundGenerator() {
  const [sceneId, setSceneId] = useState<SoundSceneId>(sharedSoundSession.sceneId);
  const [intensity, setIntensity] = useState(sharedSoundSession.intensity);
  const [motion, setMotion] = useState(sharedSoundSession.motion);
  const [layers, setLayers] = useState<SoundLayerLevels>(sharedSoundSession.layers);
  const [playing, setPlaying] = useState(sharedSoundSession.playing);
  const engineRef = useRef<RunningToneEngine | null>(sharedSoundSession.engine);
  const activeScene = soundScenes.find((scene) => scene.id === sceneId) ?? focusSoundScenes[0];
  const enabledCount = soundLayers.filter((layer) => (layers[layer.id] ?? 0) > 0).length;

  function stop() {
    const engine = sharedSoundSession.engine ?? engineRef.current;
    engine?.stop();
    engineRef.current = null;
    sharedSoundSession.engine = null;
    sharedSoundSession.playing = false;
    setPlaying(false);
  }

  async function start() {
    stop();
    engineRef.current = await startSoundScene({ sceneId, intensity, motion, layers });
    sharedSoundSession.engine = engineRef.current;
    sharedSoundSession.sceneId = sceneId;
    sharedSoundSession.intensity = intensity;
    sharedSoundSession.motion = motion;
    sharedSoundSession.layers = layers;
    sharedSoundSession.playing = true;
    setPlaying(true);
  }

  function updateLayer(layerId: SoundLayerId, value: number) {
    setLayers((current) => {
      const next = { ...current, [layerId]: value };
      sharedSoundSession.layers = next;
      return next;
    });
    if (sharedSoundSession.playing) sharedSoundSession.engine?.setLayerVolume(layerId, value);
  }

  function toggleLayer(layerId: SoundLayerId) {
    const current = layers[layerId] ?? 0;
    const fallback = defaultLofiLayerLevels[layerId] ?? defaultSoundLayerLevels[layerId] ?? 62;
    updateLayer(layerId, current > 0 ? 0 : Math.max(36, fallback));
  }

  useEffect(() => {
    sharedSoundSession.intensity = intensity;
    if (!playing) return;
    sharedSoundSession.engine?.setIntensity(intensity);
  }, [intensity, playing]);

  useEffect(() => {
    sharedSoundSession.motion = motion;
    if (!playing) return;
    sharedSoundSession.engine?.setMotion(motion);
  }, [motion, playing]);

  useEffect(() => {
    sharedSoundSession.sceneId = sceneId;
    if (!playing) return;
    if (sharedSoundSession.engine?.getSceneId() === sceneId) return;
    sharedSoundSession.engine?.crossfadeTo(sceneId, { intensity, motion, layers }).catch(console.error);
  }, [sceneId]);

  useEffect(() => {
    engineRef.current = sharedSoundSession.engine;
    setPlaying(sharedSoundSession.playing);
  }, []);

  return (
    <section className="sound-workspace">
      <div className="panel glass sound-card">
        <div className="panel-header">
          <div>
            <p className="eyebrow">{activeScene.label}</p>
            <h2>Sound stack</h2>
          </div>
          <SlidersHorizontal size={18} />
        </div>
        <div className={playing ? "wave-bars active" : "wave-bars"}>
          {Array.from({ length: 18 }).map((_, index) => (
            <i key={index} style={{ animationDelay: `${index * 70}ms` }} />
          ))}
        </div>
        <div className="scene-grid">
          {focusSoundScenes.map((item) => (
            <button
              className={item.id === sceneId ? "scene-card active" : "scene-card"}
              key={item.id}
              onClick={() => {
                setSceneId(item.id);
                setIntensity(item.defaultIntensity);
                setMotion(item.defaultMotion);
              }}
            >
              <strong>{item.label}</strong>
              <span>{item.mood}</span>
            </button>
          ))}
        </div>
        <div className="slider-row">
          <span>Intensity</span>
          <input max="100" min="0" onChange={(event) => setIntensity(Number(event.target.value))} type="range" value={intensity} />
          <b>{intensity}</b>
        </div>
        <div className="slider-row">
          <span>Motion</span>
          <input max="100" min="0" onChange={(event) => setMotion(Number(event.target.value))} type="range" value={motion} />
          <b>{motion}</b>
        </div>
        <button className={playing ? "primary danger" : "primary"} onClick={playing ? stop : () => start().catch(console.error)}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
          {playing ? "Stop" : "Start sound"}
        </button>
      </div>
      <div className="panel glass">
        <div className="panel-header">
          <div>
            <p className="eyebrow">{enabledCount} active</p>
            <h2>Sound overlays</h2>
          </div>
          <Music2 size={18} />
        </div>
        <div className="overlay-layer-grid">
          {soundLayers.map((layer) => {
            const value = layers[layer.id] ?? 0;
            const enabled = value > 0;
            return (
              <div className={enabled ? "overlay-layer active" : "overlay-layer"} key={layer.id}>
                <button className="layer-toggle" onClick={() => toggleLayer(layer.id)} aria-label={`Toggle ${layer.label}`}>
                  {enabled ? <Check size={14} /> : null}
                </button>
                <div className="layer-copy">
                  <strong>{layer.label}</strong>
                  <span>{layer.description}</span>
                </div>
                <b>{value}</b>
                <input
                  max="100"
                  min="0"
                  onChange={(event) => updateLayer(layer.id, Number(event.target.value))}
                  type="range"
                  value={value}
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

const lofiStations = [
  { label: "Lofi Girl", videoId: "jfKfPfyJRdk" },
  { label: "Synthwave", videoId: "4xDzrJKXOOY" },
  { label: "Coffee shop", videoId: "lTRiuFIWV54" }
];

function youtubeEmbedUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return `https://www.youtube.com/embed/${lofiStations[0].videoId}`;

  const idMatch =
    trimmed.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/) ??
    trimmed.match(/[?&]v=([a-zA-Z0-9_-]{6,})/) ??
    trimmed.match(/embed\/([a-zA-Z0-9_-]{6,})/) ??
    trimmed.match(/^([a-zA-Z0-9_-]{6,})$/);

  return `https://www.youtube.com/embed/${idMatch?.[1] ?? lofiStations[0].videoId}`;
}

function LofiGenerator() {
  const [input, setInput] = useState(lofiStations[0].videoId);
  const [embedUrl, setEmbedUrl] = useState(youtubeEmbedUrl(lofiStations[0].videoId));

  function loadStation(videoId: string) {
    setInput(videoId);
    setEmbedUrl(youtubeEmbedUrl(videoId));
  }

  return (
    <section className="lofi-workspace">
      <div className="panel glass lofi-player">
        <div className="panel-header">
          <div>
            <p className="eyebrow">YouTube</p>
            <h2>Lofi stream</h2>
          </div>
          <Music2 size={18} />
        </div>
        <div className="youtube-frame">
          <iframe
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            src={embedUrl}
            title="Lofi stream"
          />
        </div>
      </div>
      <div className="panel glass lofi-controls">
        <div className="panel-header">
          <div>
            <p className="eyebrow">Source</p>
            <h2>Real music</h2>
          </div>
          <ExternalLink size={18} />
        </div>
        <div className="station-grid">
          {lofiStations.map((station) => (
            <button className={embedUrl.includes(station.videoId) ? "station active" : "station"} key={station.videoId} onClick={() => loadStation(station.videoId)}>
              <Play size={15} />
              {station.label}
            </button>
          ))}
        </div>
        <div className="youtube-input">
          <input
            placeholder="YouTube URL or video id"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") setEmbedUrl(youtubeEmbedUrl(input));
            }}
          />
          <button className="primary" onClick={() => setEmbedUrl(youtubeEmbedUrl(input))}>
            Load
          </button>
        </div>
      </div>
    </section>
  );
}

function HeroGrid(props: {
  activeApp: ActiveApp;
  appIcons: Record<string, string | null>;
  coveredRule: FocusRule | null;
  coveredWindow: WindowBounds | null;
  focusActive: boolean;
  onStart: () => void;
  onStop: () => void;
  remaining: number;
  summary: UsageSummary;
  totals: { total: number; deep: number; distractions: number };
}) {
  return (
    <section className="hero-grid">
      <MetricCard
        icon={<Clock3 size={19} />}
        label="Session"
        value={formatTimer(props.remaining)}
        detail={props.focusActive ? "Running now" : "Ready"}
        action={props.focusActive ? props.onStop : props.onStart}
        actionLabel={props.focusActive ? "Stop" : "Start"}
      />

      <div className="metric glass">
        <AppIconBadge icon={props.appIcons[props.activeApp.bundleId]} name={props.activeApp.name} />
        <span>Active app</span>
        <strong>{props.activeApp.name}</strong>
        <small>{props.activeApp.bundleId}</small>
      </div>

      <div className="metric glass">
        <Focus size={19} />
        <span>Deep work</span>
        <strong>{formatMinutes(props.totals.deep)}</strong>
        <small>{props.totals.total > 0 ? `${Math.round((props.totals.deep / props.totals.total) * 100)}%` : "No tracked time"}</small>
      </div>

      <div className="metric glass">
        {props.coveredWindow ? <AppIconBadge icon={props.appIcons[props.coveredWindow.bundleId]} name={props.coveredWindow.appName} /> : <Shield size={19} />}
        <span>Overlay</span>
        <strong>{props.coveredWindow?.appName ?? "Standby"}</strong>
        <small>{props.coveredRule ? `${props.coveredRule.mode} rule active` : `${props.summary.focusSessions} sessions today`}</small>
      </div>
    </section>
  );
}

function MetricCard(props: {
  icon: ReactNode;
  label: string;
  value: string;
  detail: string;
  action?: () => void;
  actionLabel?: string;
}) {
  return (
    <div className="metric glass">
      {props.icon}
      <span>{props.label}</span>
      <strong>{props.value}</strong>
      <small>{props.detail}</small>
      {props.action && props.actionLabel ? (
        <button className="metric-action" onClick={props.action}>
          {props.actionLabel}
        </button>
      ) : null}
    </div>
  );
}

function AppIconBadge(props: { icon?: string | null; name: string }) {
  const letter = props.name.trim().charAt(0).toUpperCase() || "?";

  return (
    <div className="app-icon-badge" aria-hidden="true">
      {props.icon ? <img src={props.icon} alt="" /> : <span>{letter}</span>}
    </div>
  );
}

function LazyAppIconBadge(props: { bundleId: string; name: string }) {
  const [icon, setIcon] = useState<string | null | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: element.closest(".apps-table"), rootMargin: "220px" }
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || icon !== undefined || props.bundleId.startsWith("unknown.")) return;

    let cancelled = false;
    getAppIcon(props.bundleId, props.name)
      .then((nextIcon) => {
        if (!cancelled) setIcon(nextIcon);
      })
      .catch(() => {
        if (!cancelled) setIcon(null);
      });

    return () => {
      cancelled = true;
    };
  }, [icon, props.bundleId, props.name, visible]);

  return (
    <div ref={ref}>
      <AppIconBadge icon={icon} name={props.name} />
    </div>
  );
}

function UsagePanel(props: { appIcons: Record<string, string | null>; apps: Array<TrackedApp & { color: string }>; totalMinutes: number }) {
  return (
    <div className="panel glass">
      <div className="panel-header">
        <div>
          <p className="eyebrow">Usage</p>
          <h2>Most used</h2>
        </div>
        <Table2 size={18} />
      </div>

      <div className="usage-list">
        {props.apps.length === 0 ? (
          <div className="empty-state">
            <AppWindow size={18} />
            <span>Usage appears here after the app runs for a few seconds.</span>
          </div>
        ) : (
          props.apps.map((app) => {
            const label = categoryLabel(app.category);

            return (
              <article className="usage-row" key={app.bundleId}>
                <AppIconBadge icon={props.appIcons[app.bundleId]} name={app.name} />
                <div className="usage-copy">
                  <strong>{app.name}</strong>
                  {label ? <span>{label}</span> : null}
                </div>
                <div className="usage-track">
                  <i
                    style={{
                      width: `${Math.max(12, props.totalMinutes > 0 ? (app.minutes / props.totalMinutes) * 100 : 0)}%`,
                      background: app.color
                    }}
                  />
                </div>
                <time>{formatTrackedTime(app)}</time>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}

function OverviewStatusPanel(props: {
  blockedRules: number;
  browserBridge: BrowserBridgeStatus | null;
  browserMinutes: number;
  coveredRule: FocusRule | null;
  coveredWindow: WindowBounds | null;
  onBrowser: () => void;
  onRules: () => void;
  permissions: PermissionState;
  veilRules: number;
}) {
  return (
    <div className="panel glass overview-status">
      <div className="panel-header">
        <div>
          <p className="eyebrow">System</p>
          <h2>Status</h2>
        </div>
        <Shield size={18} />
      </div>
      <div className="status-list compact">
        <StatusLine label="Rules" value={`${props.blockedRules} block / ${props.veilRules} veil`} />
        <StatusLine label="Overlay" value={props.coveredWindow ? `${props.coveredWindow.appName} / ${props.coveredRule?.mode}` : "Standby"} />
        <StatusLine label="Browser" value={props.browserBridge?.running ? `${formatMinutes(props.browserMinutes)} tracked` : "Offline"} />
        <StatusLine label="Permissions" value={`${permissionLabel(props.permissions.accessibility)} / ${permissionLabel(props.permissions.screenRecording)}`} />
      </div>
      <div className="quick-actions">
        <button className="ghost" onClick={props.onRules}>
          <Shield size={16} />
          Rules
        </button>
        <button className="ghost" onClick={props.onBrowser}>
          <Globe2 size={16} />
          Browser
        </button>
      </div>
    </div>
  );
}

function BrowserUsagePanel(props: { browser: BrowserActivity[]; totalMinutes: number }) {
  return (
    <div className="panel glass">
      <div className="panel-header">
        <div>
          <p className="eyebrow">Domains</p>
          <h2>Browser timeline</h2>
        </div>
        <Globe2 size={18} />
      </div>
      <div className="usage-list">
        {props.browser.length === 0 ? (
          <div className="empty-state">
            <Globe2 size={18} />
            <span>Domain activity appears after the extension reports active tabs.</span>
          </div>
        ) : (
          props.browser.map((site) => (
            <article className="usage-row browser-row" key={site.hostname}>
              <div className="app-dot" style={{ background: "#b4befe" }} />
              <div className="usage-copy">
                <strong>{site.hostname}</strong>
                <span>{site.title || site.browser}</span>
              </div>
              <div className="usage-track">
                <i
                  style={{
                    width: `${Math.max(12, props.totalMinutes > 0 ? (site.minutes / props.totalMinutes) * 100 : 0)}%`,
                    background: "#b4befe"
                  }}
                />
              </div>
              <time>{formatTrackedTime(site)}</time>
            </article>
          ))
        )}
      </div>
    </div>
  );
}

function RulesPanel(props: {
  activeFocus: FocusProfile | null;
  appCatalog: AppCatalogItem[];
  rules: FocusRule[];
  rulesBusy: boolean;
  onDelete: (id: string) => void | Promise<void>;
  onAddTag: (bundleId: string, tag: string, color?: string) => void | Promise<void>;
  onRemoveTag: (bundleId: string, tag: string) => void | Promise<void>;
  onSetAppRule: (app: AppCatalogItem, patch: Partial<FocusRule>) => void | Promise<void>;
  onSetTagRules: (apps: AppCatalogItem[], patch: Partial<FocusRule>) => void | Promise<void>;
  onUpdate: (id: string, patch: Partial<FocusRule>) => void | Promise<void>;
}) {
  const [ruleView, setRuleView] = useState<"apps" | "tags">("apps");
  const [query, setQuery] = useState("");
  const [activeTagEditor, setActiveTagEditor] = useState<{ app: AppCatalogItem; rect: DOMRect } | null>(null);
  const [tagDraftColor, setTagDraftColor] = useState("#b4befe");
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [tagBusyBundle, setTagBusyBundle] = useState<string | null>(null);
  const [tagRemoveBusyKey, setTagRemoveBusyKey] = useState<string | null>(null);
  const ruleByBundle = useMemo(() => new Map(props.rules.map((rule) => [rule.bundleId, rule])), [props.rules]);
  const defaultWorkMode = props.activeFocus?.defaultWorkMode ?? "allow";
  const defaultBreakMode = props.activeFocus?.defaultBreakMode ?? "allow";
  const catalogRows = useMemo(() => {
    const seen = new Set<string>();
    const rows = props.appCatalog.map((app) => {
      seen.add(app.bundleId);
      return app;
    });

    props.rules.forEach((rule) => {
      if (seen.has(rule.bundleId)) return;
      rows.push({
        name: rule.label,
        bundleId: rule.bundleId,
        category: "neutral",
        totalMinutes: 0,
        totalSeconds: 0,
        todayMinutes: 0,
        todaySeconds: 0,
        tags: []
      });
    });

    return rows;
  }, [props.appCatalog, props.rules]);
  const filteredApps = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return catalogRows;

    return catalogRows.filter((app) => {
      const tags = appDisplayTags(app).map((tag) => tag.name).join(" ");
      return `${app.name} ${app.bundleId} ${tags}`.toLowerCase().includes(needle);
    });
  }, [catalogRows, query]);
  const sortedApps = useMemo(() => {
    return [...filteredApps].sort((left, right) => {
      const leftRule = ruleByBundle.get(left.bundleId);
      const rightRule = ruleByBundle.get(right.bundleId);
      const leftPriority = leftRule?.enabled ? 0 : leftRule ? 1 : 2;
      const rightPriority = rightRule?.enabled ? 0 : rightRule ? 1 : 2;

      return (
        leftPriority - rightPriority ||
        right.totalSeconds - left.totalSeconds ||
        left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
        left.bundleId.localeCompare(right.bundleId)
      );
    });
  }, [filteredApps, ruleByBundle]);
  const tagGroups = useMemo(() => {
    const groups = new Map<string, { tag: AppTag; apps: AppCatalogItem[] }>();

    catalogRows.forEach((app) => {
      appDisplayTags(app).forEach((tag) => {
        const group = groups.get(tag.name) ?? { tag, apps: [] };
        group.apps.push(app);
        groups.set(tag.name, group);
      });
    });

    const needle = query.trim().toLowerCase();
    return Array.from(groups.values())
      .filter((group) => {
        if (!needle) return true;
        const appText = group.apps.map((app) => `${app.name} ${app.bundleId}`).join(" ");
        return `${group.tag.name} ${appText}`.toLowerCase().includes(needle);
      })
      .map((group) => {
        const enabledCount = group.apps.filter((app) => ruleByBundle.get(app.bundleId)?.enabled).length;
        const customCount = group.apps.filter((app) => ruleByBundle.has(app.bundleId)).length;
        const totalSeconds = group.apps.reduce((sum, app) => sum + app.totalSeconds, 0);
        return { ...group, enabledCount, customCount, totalSeconds };
      })
      .sort((left, right) => {
        const leftPriority = left.enabledCount > 0 ? 0 : left.customCount > 0 ? 1 : 2;
        const rightPriority = right.enabledCount > 0 ? 0 : right.customCount > 0 ? 1 : 2;
        return leftPriority - rightPriority || right.totalSeconds - left.totalSeconds || right.apps.length - left.apps.length || left.tag.name.localeCompare(right.tag.name);
      });
  }, [catalogRows, query, ruleByBundle]);

  function modeFor(app: AppCatalogItem, phase: FocusPhase) {
    const rule = ruleByBundle.get(app.bundleId);
    if (rule) return ruleModeForPhase(rule, phase);
    return phase === "work" ? defaultWorkMode : defaultBreakMode;
  }

  function tagModeFor(apps: AppCatalogItem[], phase: FocusPhase): RuleMode | "mixed" {
    const modes = new Set(apps.map((app) => modeFor(app, phase)));
    return modes.size === 1 ? Array.from(modes)[0] : "mixed";
  }

  function setMode(app: AppCatalogItem, phase: FocusPhase, mode: RuleMode) {
    props.onSetAppRule(app, phase === "work" ? { workMode: mode } : { breakMode: mode });
  }

  function setTagMode(apps: AppCatalogItem[], phase: FocusPhase, mode: RuleMode) {
    props.onSetTagRules(apps, phase === "work" ? { workMode: mode } : { breakMode: mode });
  }

  function toggleRule(app: AppCatalogItem, enabled: boolean) {
    const rule = ruleByBundle.get(app.bundleId);
    if (rule) {
      props.onUpdate(rule.id, { enabled });
      return;
    }

    if (enabled) props.onSetAppRule(app, { enabled: true });
  }

  function toggleTagRules(apps: AppCatalogItem[], enabled: boolean) {
    if (enabled) {
      props.onSetTagRules(apps, { enabled: true });
      return;
    }

    props.onSetTagRules(
      apps.filter((app) => ruleByBundle.has(app.bundleId)),
      { enabled: false }
    );
  }

  async function submitRuleTag(app: AppCatalogItem) {
    const tag = tagDrafts[app.bundleId]?.trim() ?? "";
    if (!tag) return;

    setTagBusyBundle(app.bundleId);
    try {
      await props.onAddTag(app.bundleId, tag, tagDraftColor);
      setTagDrafts((current) => ({ ...current, [app.bundleId]: "" }));
      setActiveTagEditor(null);
    } finally {
      setTagBusyBundle(null);
    }
  }

  async function removeRuleTag(app: AppCatalogItem, tag: string) {
    const key = `${app.bundleId}:${tag}`;
    setTagRemoveBusyKey(key);
    try {
      await props.onRemoveTag(app.bundleId, tag);
    } finally {
      setTagRemoveBusyKey(null);
    }
  }

  useEffect(() => {
    if (!activeTagEditor) return;

    const close = () => setActiveTagEditor(null);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [activeTagEditor]);

  return (
    <div className="rules-section">
      <div className="rule-toolbar">
        <div className="chart-toggle rule-view-toggle" aria-label="Rule view">
          <button className={ruleView === "apps" ? "active" : ""} onClick={() => setRuleView("apps")} type="button">
            Apps
          </button>
          <button className={ruleView === "tags" ? "active" : ""} onClick={() => setRuleView("tags")} type="button">
            Tags
          </button>
        </div>
        <label className="rule-search">
          <Search size={15} />
          <input
            placeholder={ruleView === "apps" ? "Search apps and tags" : "Search tags and apps"}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>

      <div className="rule-list catalog">
        {ruleView === "apps" && sortedApps.length === 0 ? (
          <div className="empty-state">
            <Shield size={18} />
            <span>No apps found.</span>
          </div>
        ) : null}
        {ruleView === "apps"
          ? sortedApps.map((app) => {
            const rule = ruleByBundle.get(app.bundleId);
            const tags = appDisplayTags(app);

            return (
              <article className={rule ? "rule catalog-rule explicit" : "rule catalog-rule"} key={app.bundleId}>
                <label className="rule-main">
                  <input type="checkbox" checked={rule?.enabled ?? false} onChange={(event) => toggleRule(app, event.target.checked)} />
                  <LazyAppIconBadge bundleId={app.bundleId} name={app.name} />
                  <span>
                    <strong>{app.name}</strong>
                    <small>{rule ? app.bundleId : `${app.bundleId} · default`}</small>
                    <small>
                      total {formatTrackedTime({ minutes: app.totalMinutes, seconds: app.totalSeconds })} · today{" "}
                      {formatTrackedTime({ minutes: app.todayMinutes, seconds: app.todaySeconds })}
                    </small>
                  </span>
                </label>
                <div className="rule-tags">
                  {tags.length === 0 ? <span className="tag-empty">No tags</span> : null}
                  {tags.map((tag) => (
                    <span className="tag-pill rule-tag" key={tag.name} style={{ background: tagBackground(tag.color), borderColor: tag.color }}>
                      <Tag size={11} />
                      <span>{tag.name}</span>
                      <button
                        className="tag-remove"
                        onClick={() => removeRuleTag(app, tag.name).catch(console.error)}
                        disabled={tagRemoveBusyKey === `${app.bundleId}:${tag.name}`}
                        type="button"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                  <button
                    className="rule-tag-add"
                    onClick={(event) => {
                      setTagDraftColor(catppuccinTagColors[catppuccinTagColors.length - 1].value);
                      setActiveTagEditor({ app, rect: event.currentTarget.getBoundingClientRect() });
                    }}
                    aria-label={`Add tag to ${app.name}`}
                    type="button"
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <div className="rule-mode-pair">
                  <label>
                    <span>Work</span>
                    <ModeSelect disabled={props.rulesBusy} value={modeFor(app, "work")} onChange={(mode) => setMode(app, "work", mode)} />
                  </label>
                  <label>
                    <span>Rest</span>
                    <ModeSelect disabled={props.rulesBusy} value={modeFor(app, "break")} onChange={(mode) => setMode(app, "break", mode)} />
                  </label>
                </div>
                <div className="rule-state">
                  <b>{formatTrackedTime({ minutes: app.totalMinutes, seconds: app.totalSeconds })}</b>
                  <span>{rule ? (rule.enabled ? "Custom" : "Off") : "Default"}</span>
                </div>
                {rule ? (
                  <button className="rule-delete" onClick={() => props.onDelete(rule.id)} aria-label={`Delete ${app.name}`}>
                    <Trash2 size={15} />
                  </button>
                ) : (
                  <span className="rule-delete-placeholder" />
                )}
              </article>
            );
          })
          : null}
        {ruleView === "tags" && tagGroups.length === 0 ? (
          <div className="empty-state">
            <Tag size={18} />
            <span>No tags found.</span>
          </div>
        ) : null}
        {ruleView === "tags"
          ? tagGroups.map((group) => (
              <article className={group.enabledCount > 0 ? "rule catalog-rule explicit tag-rule-row" : "rule catalog-rule tag-rule-row"} key={group.tag.name}>
                <label className="rule-main">
                  <input
                    type="checkbox"
                    checked={group.enabledCount > 0}
                    onChange={(event) => toggleTagRules(group.apps, event.target.checked)}
                  />
                  <span className="tag-rule-icon" style={{ background: group.tag.color }}>
                    <Tag size={14} />
                  </span>
                  <span>
                    <strong>{group.tag.name}</strong>
                    <small>
                      {group.apps.length} apps · {group.enabledCount} on
                    </small>
                    <small>total {formatSeconds(group.totalSeconds)}</small>
                  </span>
                </label>
                <div className="rule-tags">
                  {group.apps.slice(0, 5).map((app) => (
                    <span className="tag-pill rule-tag" key={app.bundleId} style={{ background: tagBackground(group.tag.color), borderColor: group.tag.color }}>
                      <span>{app.name}</span>
                    </span>
                  ))}
                  {group.apps.length > 5 ? <span className="tag-empty">+{group.apps.length - 5}</span> : null}
                </div>
                <div className="rule-mode-pair">
                  <label>
                    <span>Work</span>
                    <ModeSelect disabled={props.rulesBusy} value={tagModeFor(group.apps, "work")} onChange={(mode) => setTagMode(group.apps, "work", mode)} />
                  </label>
                  <label>
                    <span>Rest</span>
                    <ModeSelect disabled={props.rulesBusy} value={tagModeFor(group.apps, "break")} onChange={(mode) => setTagMode(group.apps, "break", mode)} />
                  </label>
                </div>
                <div className="rule-state">
                  <b>{formatSeconds(group.totalSeconds)}</b>
                  <span>{group.enabledCount > 0 ? "Enabled" : group.customCount > 0 ? "Custom" : "Default"}</span>
                </div>
                <span className="rule-delete-placeholder" />
              </article>
            ))
          : null}
        {activeTagEditor
          ? createPortal(
              <form
                className="rule-tag-popover"
                style={{
                  left: Math.min(activeTagEditor.rect.left, Math.max(12, window.innerWidth - 248)),
                  top: activeTagEditor.rect.bottom + 6
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  submitRuleTag(activeTagEditor.app).catch(console.error);
                }}
              >
                <input
                  autoFocus
                  placeholder="Tag"
                  value={tagDrafts[activeTagEditor.app.bundleId] ?? ""}
                  onChange={(event) => setTagDrafts((current) => ({ ...current, [activeTagEditor.app.bundleId]: event.target.value }))}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setActiveTagEditor(null);
                  }}
                />
                <button className="icon-button" disabled={tagBusyBundle === activeTagEditor.app.bundleId} aria-label={`Add tag to ${activeTagEditor.app.name}`} type="submit">
                  <Plus size={14} />
                </button>
                <div className="rule-tag-popover-colors">
                  {catppuccinTagColors.map((color) => (
                    <button
                      aria-label={color.name}
                      className={tagDraftColor.toLowerCase() === color.value ? "active" : ""}
                      key={color.value}
                      onClick={() => setTagDraftColor(color.value)}
                      title={color.name}
                      type="button"
                    >
                      <i style={{ background: color.value }} />
                    </button>
                  ))}
                </div>
              </form>,
              document.body
            )
          : null}
      </div>
    </div>
  );
}

function ModeSelect(props: { value: RuleMode | "mixed"; onChange: (mode: RuleMode) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const options: Array<{ value: RuleMode; label: string; icon: ReactNode }> = [
    { value: "block", label: "Block", icon: <Blocks size={15} /> },
    { value: "veil", label: "Veil", icon: <EyeOff size={15} /> },
    { value: "allow", label: "Allow", icon: <CheckCircle2 size={15} /> }
  ];
  const selected =
    props.value === "mixed"
      ? { value: "mixed", label: "Mixed", icon: <SlidersHorizontal size={15} /> }
      : options.find((option) => option.value === props.value) ?? options[1];

  return (
    <div className="mode-select">
      <button className="mode-trigger" disabled={props.disabled} onClick={() => setOpen((value) => !value)} type="button">
        {selected.icon}
        <span>{selected.label}</span>
        <ChevronDown size={14} />
      </button>
      {open && !props.disabled ? (
        <div className="mode-menu">
          {options.map((option) => (
            <button
              className={option.value === props.value ? "mode-option active" : "mode-option"}
              key={option.value}
              onClick={() => {
                props.onChange(option.value);
                setOpen(false);
              }}
              type="button"
            >
              {option.icon}
              <span>{option.label}</span>
              {option.value === props.value ? <Check size={14} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function StatusLine(props: { label: string; value: string }) {
  return (
    <div className="status-line">
      <span>{props.label}</span>
      <strong>{props.value}</strong>
    </div>
  );
}

function OverlayWindow() {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode") === "block" ? "block" : "veil";

  if (mode === "veil") {
    return (
      <main className="native-overlay native-veil" aria-hidden="true">
        <div className="native-overlay-scrim" />
      </main>
    );
  }

  return (
    <main className="native-overlay native-block">
      <div className="native-overlay-scrim" />
      <section className="native-overlay-card">
        <Shield size={34} />
        <h1>Blocked during focus</h1>
        <p>This app is covered by your active focus rule.</p>
        <button onClick={() => hideNativeOverlay().catch(console.error)}>Dismiss</button>
      </section>
    </main>
  );
}
