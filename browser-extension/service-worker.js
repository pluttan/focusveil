const BRIDGE_URL = "http://127.0.0.1:17654/track";
const SAMPLE_SECONDS = 15;
let lastKey = "";
let lastSentAt = 0;

async function activeTabSample() {
  const windowInfo = await chrome.windows.getLastFocused({ populate: false });
  if (!windowInfo || !windowInfo.focused) return null;

  const [tab] = await chrome.tabs.query({ active: true, windowId: windowInfo.id });
  if (!tab || !tab.url) return null;

  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return null;
  }

  if (!["http:", "https:"].includes(url.protocol)) return null;

  return {
    hostname: url.hostname,
    title: tab.title || "",
    browser: browserName(),
    seconds: SAMPLE_SECONDS
  };
}

function browserName() {
  const agent = navigator.userAgent;
  if (agent.includes("Edg/")) return "Edge";
  if (agent.includes("OPR/")) return "Opera";
  if (agent.includes("Firefox/")) return "Firefox";
  return "Chromium";
}

async function sendSample() {
  const sample = await activeTabSample();
  if (!sample) return;

  const now = Date.now();
  const key = `${sample.hostname}:${sample.title}`;
  if (key === lastKey && now - lastSentAt < SAMPLE_SECONDS * 900) return;

  await fetch(BRIDGE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sample)
  });

  lastKey = key;
  lastSentAt = now;
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("focusveil-sample", { periodInMinutes: 0.25 });
  sendSample().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create("focusveil-sample", { periodInMinutes: 0.25 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "focusveil-sample") {
    sendSample().catch(() => {});
  }
});

chrome.tabs.onActivated.addListener(() => {
  sendSample().catch(() => {});
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.status === "complete") {
    sendSample().catch(() => {});
  }
});
