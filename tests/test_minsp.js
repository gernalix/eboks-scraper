// Synthetic MV3 documents and a restartable worker. No live patient session.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const read = file => readFileSync(__dirname + "/../extension/inbox-keepalive/" + file, "utf8");
const manifest = JSON.parse(read("manifest.json"));
const origin = "https://minsundhedsplatform.dk";
const root = origin + "/MyChartPPR1";
const home = root + "/app/home";
const script = manifest.content_scripts.find(item => item.js.includes("minsp.js"));
assert(script && !script.all_frames);
assert(script.matches.every(u => u.startsWith(root + "/")));
assert(!manifest.permissions.includes("cookies"));

let now = 1000000;
const memory = {};
const actions = {};
function start() {
  const event = name => ({addListener(handler) {actions[name] = handler;}});
  const chrome = {
    tabs: {onRemoved: event("closed"), onUpdated: event("navigate")},
    alarms: {get: async () => ({}), onAlarm: event("alarm")},
    runtime: {onInstalled: event("install"), onStartup: event("startup"), onMessage: event("receive")},
    action: {onClicked: event("click")},
    storage: {session: {
      async get(k) {return {[k]: memory[k]};},
      async set(items) {Object.assign(memory, items);},
      async remove(k) {delete memory[k];},
    }},
  };
  vm.runInNewContext(read("worker.js"), {chrome, URL, Date: {now: () => now}});
}
const settle = () => new Promise(resolve => setImmediate(resolve));
let requests = 0;
let clicks = 0;
function open(path, id = 7, status = 200) {
  const location = new URL(path, root);
  const sender = {origin: location.origin, tab: {id}, frameId: 0};
  const tab = {modal: [], menu: true, editing: false, location, status};
  const document = {
    documentElement: {},
    get activeElement() {return {matches() {return tab.editing;}};},
    querySelector() {return null;},
    querySelectorAll(selector) {
      if (selector === "button") return tab.menu ? [{
        innerText: "Menu", checkVisibility: () => true, getAttribute: () => null,
      }] : [];
      return tab.modal;
    },
  };
  vm.runInNewContext(read("minsp.js"), {
    URL, document, location, AbortSignal,
    chrome: {runtime: {sendMessage(msg) {
      assert.deepEqual(Object.keys(msg), ["minsp"]);
      return new Promise(resolve => actions.receive(msg, sender, resolve));
    }}},
    async fetch(url, opts) {
      requests++;
      tab.last = {url, ...opts};
      if (tab.status === "timeout") throw Error("offline");
      return {url, status: tab.status, redirected: false, body: {cancel() {tab.discarded = true;}}};
    },
    MutationObserver: class {
      constructor(fn) {tab.check = fn;}
      observe() {}
      disconnect() {}
    },
    PerformanceObserver: class {
      constructor(fn) {
        tab.read = (path, responseStatus = 200) => fn({getEntries: () =>
          [{name: root + path, initiatorType: "fetch", responseStatus}]});
      }
      observe() {}
      disconnect() {}
    },
  });
  return tab;
}

function warning(label = "Forbliv logget på", text = "Din session udløber om 1 minut") {
  const button = {
    innerText: label, checkVisibility: () => true, matches: () => false,
    click() {clicks++;}
  };
  return {innerText: text, checkVisibility: () => true, querySelectorAll: () => [button]};
}

(async () => {
  start();
  open(root + "/Visits", 23);
  for (const path of ["/Authentication/Login", "/app/login", "/app/messages", "/app/visits-evil",
    "https://minsundhedsplatform.dk.example.org/MyChartPPR1/Visits", "https://mitid.dk/login"]) {
    open(path.startsWith("https:") ? path : root + path);
    await settle();
  }
  assert.equal(memory["minsp:7"], undefined);
  assert.equal(actions.receive({minsp:"read"}, {frameId: 1, tab:{id:7}, origin}, () => {}), undefined);
  open(root + "/Visits");
  open(root + "/app/visits/past-details?csn=synthetic");
  await settle();
  assert.equal(requests, 0);
  start();
  const tab = open(root + "/app/visits/note?id=synthetic");
  await settle();
  assert.equal(requests, 1);
  assert.equal(tab.last.url, home);
  assert.equal(tab.last.method, "GET");
  assert.equal(tab.last.credentials, "same-origin");
  assert.equal(tab.last.redirect, "manual");
  assert.equal(tab.last.referrerPolicy, "no-referrer");
  assert(tab.discarded);
  assert(!JSON.stringify(memory).includes("synthetic"));
  const prompt = warning();
  for (const modal of [[warning("OK")], [warning("Log ud")], [warning("Stay logged in","Confirm consent")],
    [prompt, warning()], [{...prompt, checkVisibility: () => false}],
    [{...prompt, querySelectorAll: () => [...prompt.querySelectorAll(), ...prompt.querySelectorAll()]}]]) {
    tab.modal = modal;
    await tab.check();
  }
  assert.equal(clicks, 0);
  tab.modal = [prompt];
  await tab.check();
  await tab.check();
  assert.equal(clicks, 1);
  now += 90001;
  tab.modal = [warning()];
  await tab.check();
  assert.equal(clicks, 1, "Stale activity cannot confirm a warning");
  tab.modal = [];
  const read = "/api/visit-notes/GetVisitNotes";
  const lastActive = memory["minsp:7"].at;
  for (const path of ["/app/home", "/api/unknown", "/api/visit-notes/GetVisitNotesExtra"]) tab.read(path);
  await settle();
  assert.equal(memory["minsp:7"].at, lastActive);
  tab.read(read);
  await settle();
  assert.equal(memory["minsp:7"].count, 1);
  now += 45000;
  tab.read(read);
  tab.read(read);
  await settle();
  assert.equal(requests, 1, "Worker restarts and navigation preserve the cooldown");
  now += 50000;
  const refused = open(root + "/app/results", 7, 429);
  await settle();
  assert.equal(requests, 2);
  assert(memory["minsp:7"].stopped);
  refused.read(read);
  open(root + "/Visits");
  await settle();
  assert(memory["minsp:7"].stopped);
  actions.navigate(7, {url: root + "/Authentication/Login"});
  actions.closed(23);
  await settle();
  assert.deepEqual(memory, {});
  const fresh = open(root + "/Home");
  fresh.read(read, 403);
  await settle();
  assert(memory["minsp:7"].stopped);
  assert.equal(requests, 2);
  for (const code of [0, 401, 403, 429, 503, "timeout"]) {
    const example = open(home, 25, code);
    for (let j = 0; j < 3; j++) example.read(read);
    await settle();
    assert(memory["minsp:25"].stopped);
    example.modal = [warning()];
    await example.check();
    assert.equal(clicks, 1, "Do not confirm anything after losing the session");
    actions.closed(25);
    await settle();
  }
  for (const id of [31, 32, 33]) {
    const example = open(home, id);
    if (id === 31) example.editing = true;
    if (id === 32) example.menu = false;
    if (id === 33) example.modal = [warning("OK")];
    for (let j = 0; j < 3; j++) example.read(read);
    await settle();
    assert(!example.last, "Guard editing, signed-out UI and unrelated dialogs");
    actions.closed(id);
  }
  console.log("PASS: MinSP scope, activity, warning, cooldown, expiry and refusal");
})().catch(error => {console.error(error); process.exitCode = 1;});
