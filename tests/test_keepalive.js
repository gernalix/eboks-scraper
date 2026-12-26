// Focused MV3 keepalive test: no browser profile or e-Boks access needed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

(async function test() {
  const source = fs.readFileSync(__dirname + "/../extension/inbox-keepalive/worker.js", "utf8");
  const manifest = JSON.parse(fs.readFileSync(__dirname + "/../extension/inbox-keepalive/manifest.json"));
  assert(manifest.permissions.includes("alarms"));
  assert(!manifest.permissions.includes("nativeMessaging"));

  const listeners = {};
  const alarms = [];
  const executed = [];
  const overviewUrl = "https://www.e-boks.dk/privat/#/overview/";
  const companiesUrl = "https://www.e-boks.dk/privat/#/mailbox/";
  const pageUrls = new Map([
    [1, "https://digitalpost.e-boks.dk/mailbox"],
    [2, "https://digitalpost.e-boks.dk/login"],
    [3, overviewUrl],
    [4, "https://mitid.dk/login"],
    [5, companiesUrl],
    [6, "https://www.e-boks.dk/privat/#/overview/details"],
  ]);
  let overviewClickCount = 0;
  let companiesClickCount = 0;
  let showOverview = true;
  let overviewTabUrl = overviewUrl;
  let clicked = 0;
  let selectionActive = false;
  let dialogOpen = false;
  let userEditing = false;
  const inbox = {
    innerText: "Posta in arrivo (55)",
    getAttribute() {return "";},
    getBoundingClientRect() {return {width: 100, height: 22};},
    click() {clicked++;},
    closest() {return this;},
    disabled: false,
  };
  const checkbox = {
    get checked() {return selectionActive;},
    getAttribute() {return null;},
  };
  const overview = {
    ...inbox,
    origin: "https://www.e-boks.dk",
    pathname: "/privat/",
    hash: "#/overview/",
    click() {overviewClickCount++;},
  };
  const companies = {
    ...overview,
    hash: "#/mailbox/",
    click() {companiesClickCount++;},
  };
  // e-Boks keeps a hidden dialog in the DOM even when no dialog is open.
  const dialogs = [
    {checkVisibility() {return false;}},
    {checkVisibility() {return dialogOpen;}},
  ];
  const doc = {
    get activeElement() {
      return {matches() {return userEditing;}};
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      if (selector.includes("dialog")) return dialogs;
      if (selector.includes("input[type=\"checkbox\"]")) return [checkbox];
      if (selector === "a[href]") return showOverview ? [companies, overview] : [companies];
      return [inbox];
    },
  };
  const context = {
    URL, console, document: doc,
    getComputedStyle() {return {display: "block", visibility: "visible"};},
    chrome: {
      runtime: {
        onMessage: {addListener() {}},
        onInstalled: {addListener(fn) {listeners.installed = fn;}},
        onStartup: {addListener(fn) {listeners.startup = fn;}},
      },
      alarms: {
        async get() {return null;},
        async create(name, options) {alarms.push({name, options});},
        onAlarm: {addListener(fn) {listeners.alarm = fn;}},
      },
      action: {onClicked: {addListener(fn) {listeners.action = fn;}}},
      tabs: {
        onRemoved: {addListener() {}},
        onUpdated: {addListener() {}},
        async query() {
          return [...pageUrls].map(([id, url]) => ({id, url}));
        },
      },
      scripting: {
        async executeScript({target, func, args}) {
          executed.push(target.tabId);
          context.location = new URL(target.tabId === 3 ? overviewTabUrl : pageUrls.get(target.tabId));
          return [{result: func(...args)}];
        },
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  await tick();
  assert.equal(alarms.length, 1, "Must register exactly one alarm");
  assert.equal(alarms[0].options.periodInMinutes, 1);
  assert.equal(alarms[0].options.delayInMinutes, 1);
  assert.equal(typeof listeners.startup, "function");
  assert.equal(typeof listeners.installed, "function");
  assert.equal(typeof listeners.alarm, "function");
  assert.equal(typeof listeners.action, "function");
  listeners.alarm({name: "some-other-alarm"});
  await tick();
  assert.equal(executed.length, 0);
  listeners.alarm({name: "eboks-inbox-keepalive"});
  await tick();
  assert.deepEqual(executed, [1, 3], "Inject only into the public inbox and the private overview");
  assert.equal(clicked, 1, "A hidden dialog must not block the click");
  assert.equal(overviewClickCount, 1, "Click the overview link even when the companies link appears first");
  assert.equal(companiesClickCount, 0);

  for (const state of ["selectionActive", "dialogOpen", "userEditing"]) {
    if (state === "selectionActive") selectionActive = true;
    if (state === "dialogOpen") dialogOpen = true;
    if (state === "userEditing") userEditing = true;
    listeners.alarm({name: "eboks-inbox-keepalive"});
    await tick();
    assert.equal(clicked, 1, "Must not disrupt ongoing user interaction");
    assert.equal(overviewClickCount, 1, "Apply the same interaction guards to the overview");
    selectionActive = dialogOpen = userEditing = false;
  }
  showOverview = false;
  listeners.alarm({name: "eboks-inbox-keepalive"});
  await tick();
  assert.equal(companiesClickCount, 0, "Never fall back to the companies link");

  showOverview = true;
  overviewTabUrl = companiesUrl;
  listeners.alarm({name: "eboks-inbox-keepalive"});
  await tick();
  assert.equal(overviewClickCount, 1, "Skip if the tab navigates before injection");
  console.log("PASS: 1-minute alarm; overview and public inbox; skips unrelated pages and active interactions");
})().catch(error => {console.error(error); process.exitCode = 1;});
