// Keepalive only on supported e-Boks pages in an existing session.
// No persistent page scripts, cookies, private APIs, or MitID interaction.
const ALARM = "eboks-inbox-keepalive";
const URL_PATTERNS = [
  "https://e-boks.dk/*",
  "https://*.e-boks.dk/*",
  "https://eboks.dk/*",
  "https://*.eboks.dk/*",
  "https://e-boks.com/*",
  "https://*.e-boks.com/*",
  "https://eboks.com/*",
  "https://*.eboks.com/*",
];

function keepalivePage(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname;
    if (host === "www.e-boks.dk" || host === "e-boks.dk") {
      return parsed.pathname === "/privat/" && /^#\/overview\/?$/.test(parsed.hash)
        ? "overview"
        : null;
    }
    if (host === "digitalpost.e-boks.dk" && /^\/mailbox(?:\/|$)/.test(parsed.pathname)) {
      return "inbox";
    }
    if (host === "private.e-boks.com" && /^#\/mailbox(?:\/|$)/.test(parsed.hash)) {
      return "inbox";
    }
  } catch (_) {
    // Tabs may disappear or have no URL.
  }
  return null;
}

function clickKeepaliveInPage(page, expectedUrl) {
  if (location.href !== expectedUrl) {
    return {ok: false, clicked: false, reason: "page_changed"};
  }

  // A scheduled refresh must never disrupt a selected batch or an export dialog.
  if ([...document.querySelectorAll('[role="dialog"], dialog[open]')].some(
    (dialog) => dialog.checkVisibility({opacityProperty: true, visibilityProperty: true})
  )) {
    return {ok: false, clicked: false, reason: "dialog_open"};
  }
  if ([...document.querySelectorAll('input[type="checkbox"], [role="checkbox"]')].some(
    (el) => el.checked === true || el.getAttribute("aria-checked") === "true"
  )) {
    return {ok: false, clicked: false, reason: "selection_active"};
  }
  if (document.activeElement?.matches?.(
    'input:not([type="checkbox"]), textarea, select, [contenteditable="true"]'
  )) {
    return {ok: false, clicked: false, reason: "user_editing"};
  }
  function isClickable(el) {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" &&
      rect.width > 0 && rect.height > 0 &&
      !el.disabled && el.getAttribute("aria-disabled") !== "true";
  }

  if (page === "overview") {
    const overview = [...document.querySelectorAll('a[href]')].find((link) =>
      link.origin === location.origin && link.pathname === location.pathname &&
      /^#\/overview\/?$/.test(link.hash) && isClickable(link)
    );
    if (!overview) {
      return {ok: false, clicked: false, reason: "overview_not_found"};
    }
    overview.click();
    return {ok: true, clicked: true, reason: "clicked_overview"};
  }

  const norm = (value) =>
    (value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const labels = ["indbakke", "inbox", "posta in arrivo"];
  const candidates = [...document.querySelectorAll(
    'a, button, [role="button"], [role="link"], [role="menuitem"], li, span, div'
  )].filter(isClickable);

  const scored = candidates.map((el) => {
    const text = norm(el.innerText || el.textContent);
    const aria = norm(el.getAttribute("aria-label"));
    const title = norm(el.getAttribute("title"));
    const values = [text, aria, title].filter(Boolean);
    const exact = values.some((v) => labels.includes(v));
    const partial = values.some((v) => v.length <= 48 &&
      labels.some((label) => v.startsWith(label)));
    const score = exact ? 100 : partial ? 50 : 0;
    return {el, score};
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);

  if (!scored.length) {
    return {ok: false, clicked: false, reason: "inbox_not_found"};
  }
  const chosen = scored[0].el;
  (chosen.closest?.('a, button, [role="button"], [role="link"], [role="menuitem"]') || chosen).click();
  return {ok: true, clicked: true, reason: "clicked"};
}

async function runKeepalive() {
  // Never target login, MitID or other browser pages.
  const tabs = await chrome.tabs.query({url: URL_PATTERNS});
  for (const tab of tabs) {
    const page = keepalivePage(tab.url);
    if (tab.id == null || !page) continue;
    try {
      const results = await chrome.scripting.executeScript({
        target: {tabId: tab.id},
        func: clickKeepaliveInPage,
        args: [page, tab.url],
      });
      console.info("e-Boks keepalive", results[0]?.result?.reason || "no_result");
    } catch (error) {
      console.warn("e-Boks keepalive skipped:", error.message);
    }
  }
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(ALARM);
  if (!existing) {
    await chrome.alarms.create(ALARM, {delayInMinutes: 1, periodInMinutes: 1});
  }
}

chrome.runtime.onInstalled.addListener(() => { void ensureAlarm(); });
chrome.runtime.onStartup.addListener(() => { void ensureAlarm(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void runKeepalive();
});
chrome.action.onClicked.addListener(() => { void runKeepalive(); });
// Also repair missing alarms when a previously-installed service worker wakes up.
void ensureAlarm();
