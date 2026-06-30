export type RuleMode = "block" | "veil" | "allow";

export type TrackedApp = {
  name: string;
  bundleId: string;
  category: "deep" | "neutral" | "distracting";
  minutes: number;
  seconds: number;
  color?: string;
};

export type UsageSummary = {
  apps: TrackedApp[];
  browser: BrowserActivity[];
  hourlyUsage: HourlyUsage[];
  appHourlyUsage: AppHourlyUsage[];
  timelineUsage: UsageTimelinePoint[];
  appTimelineUsage: AppUsageTimelinePoint[];
  focusIntervals: FocusInterval[];
  totalMinutes: number;
  deepMinutes: number;
  distractionMinutes: number;
  browserMinutes: number;
  focusMinutes: number;
  focusWorkMinutes: number;
  focusBreakMinutes: number;
  focusSessions: number;
};

export type UsagePeriod = "day" | "week" | "month" | "year" | "all";

export type HourlyUsage = {
  hour: number;
  seconds: number;
};

export type AppHourlyUsage = HourlyUsage & {
  bundleId: string;
};

export type UsageTimelinePoint = {
  bucket: number;
  label: string;
  seconds: number;
};

export type AppUsageTimelinePoint = UsageTimelinePoint & {
  bundleId: string;
};

export type FocusInterval = {
  startMinute: number;
  endMinute: number;
  startPosition?: number;
  endPosition?: number;
  seconds: number;
  completed: boolean;
};

export type AppTag = {
  name: string;
  color: string;
};

export type AppCatalogItem = {
  name: string;
  bundleId: string;
  category: "deep" | "neutral" | "distracting";
  totalMinutes: number;
  totalSeconds: number;
  todayMinutes: number;
  todaySeconds: number;
  tags: AppTag[];
};

export type BrowserActivity = {
  hostname: string;
  title: string;
  browser: string;
  minutes: number;
  seconds: number;
};

export type BrowserBridgeStatus = {
  running: boolean;
  port: number;
  extensionPath: string;
};

export type ActiveApp = {
  name: string;
  bundleId: string;
  pid?: number;
};

export type FocusProfile = {
  id: string;
  name: string;
  color: string;
  workMinutes: number;
  breakMinutes: number;
  rounds: number;
  defaultWorkMode: RuleMode;
  defaultBreakMode: RuleMode;
  enabled: boolean;
};

export type FocusRule = {
  id: string;
  focusId: string;
  label: string;
  bundleId: string;
  mode: RuleMode;
  workMode: RuleMode;
  breakMode: RuleMode;
  enabled: boolean;
};

export type PermissionState = {
  accessibility: "granted" | "needed" | "unknown";
  screenRecording: "granted" | "needed" | "unknown";
  automation: "granted" | "needed" | "unknown";
};

export type WindowBounds = {
  windowId?: number;
  appName: string;
  bundleId: string;
  pid?: number;
  tauriWindowLabel?: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type OverlayTarget = {
  key: string;
  mode: "block" | "veil";
  targetWindowId?: number;
  parentLabel?: string;
  alwaysOnTop?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
};
