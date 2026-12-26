// Isolated world, top frame only. Report activity, never URLs or page content.
(() => {
  const origin = "https://minsundhedsplatform.dk";
  const base = origin + "/MyChartPPR1";
  const home = base + "/app/home";
  const sections = /^\/MyChartPPR1\/(?:Visits\/?|app\/(?:visits|test-results|results|testresults|track-my-health|referrals)(?:\/[\w-]+)*\/?)$/i;
  const reads = new Set([
    "test-results/GetList", "test-results/GetDetailsByCSN", "test-results/GetInpatientDetailsByCSN",
    "track-my-health/GetFlowsheets", "track-my-health/GetFlowsheetReadings",
    "visits/past-details/GetVisitDetailsPast", "visit-notes/GetVisitNotes",
    "report-content/LoadReportContent", "referrals/listReferrals", "referrals/getReferralDetails",
  ].map(path => "/MyChartPPR1/api/" + path));
  const visible = el => el.checkVisibility({opacityProperty: true, visibilityProperty: true});
  const dialogs = () => [...document.querySelectorAll(
    'dialog[open], [role="dialog"], [role="alertdialog"]'
  )].filter(visible);
  const normalize = value => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const supported = () => location.origin === origin &&
    (sections.test(location.pathname) || ["/MyChartPPR1/Home", "/MyChartPPR1/app/home"].includes(location.pathname));
  const eligible = () => supported() &&
    !document.querySelector('input[type="password"], form[action*="Authentication" i]') &&
    [...document.querySelectorAll("button")].some(b => visible(b) &&
      normalize(b.getAttribute("aria-label") || b.innerText) === "menu");

  let stopped = false;
  let pendingPage = sections.test(location.pathname);
  const observer = new MutationObserver(checkWarning);
  const activity = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (!["fetch", "xmlhttprequest"].includes(entry.initiatorType)) continue;
      const url = new URL(entry.name);
      if (url.origin !== origin || !reads.has(url.pathname)) continue;
      if (entry.responseStatus >= 400) return stop();
      if (entry.responseStatus === 200) void progress();
    }
  });

  function stop() {
    stopped = true;
    activity.disconnect();
    observer.disconnect();
    void chrome.runtime.sendMessage({minsp: "stop"}).catch(() => {});
  }

  async function progress() {
    if (stopped || !eligible()) return;
    try {
      if (!await chrome.runtime.sendMessage({minsp: "read"})) return;
      if (stopped || !eligible() || dialogs().length ||
          document.activeElement?.matches("input, textarea, select, [contenteditable=true]")) return;
      // The portal home page is a normal navigation target. Discard its body,
      // don't follow a login redirect, and leave the export document intact.
      const response = await fetch(home, {
        method: "GET", mode: "same-origin", credentials: "same-origin", redirect: "manual",
        referrerPolicy: "no-referrer", cache: "no-store", keepalive: true,
        signal: AbortSignal.timeout(10000),
      });
      await response.body?.cancel();
      if (response.status !== 200 || response.redirected || response.url !== home) stop();
    } catch {
      stop();
    }
  }

  function stayButton() {
    const open = dialogs();
    if (open.length !== 1) return;
    const dialog = open[0];
    const text = normalize(dialog.innerText);
    if (!/(?:din session (?:er ved at udløbe|udløber)|du (?:vil blive|bliver) logget (?:af|ud) om|your session (?:is about to expire|will expire)|you will be logged (?:out|off) in)/.test(text)) return;
    const options = [...dialog.querySelectorAll('button, [role="button"]')].filter(button =>
      visible(button) && !button.matches(":disabled, [aria-disabled=true]") &&
      /^(?:forbliv logget (?:på|ind)|bliv logget (?:på|ind)|forlæng session(?:en)?|stay (?:logged|signed) (?:in|on)|extend session)$/.test(normalize(button.innerText))
    );
    if (options.length === 1) return options[0];
  }

  let pending = false;
  let confirmed;
  async function checkWarning() {
    if (pending || stopped || !supported()) return;
    // On a client-rendered route the menu may appear after document_idle.
    if (pendingPage && sections.test(location.pathname) && eligible()) {
      pendingPage = false;
      void progress();
    }
    const button = stayButton();
    if (!button) { confirmed = undefined; return; }
    if (button === confirmed || !eligible()) return;
    pending = true;
    try {
      const active = await chrome.runtime.sendMessage({minsp: "warning"});
      if (active && !stopped && eligible() && stayButton() === button) {
        confirmed = button;
        button.click();
      }
    } catch {
      stop();
    } finally {
      pending = false;
    }
  }

  if (!supported()) return;
  activity.observe({type: "resource", buffered: true});
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ["class", "style", "hidden", "disabled", "aria-disabled", "open"],
  });
  void checkWarning();
})();
