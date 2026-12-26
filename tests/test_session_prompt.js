const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");

const extension = `${__dirname}/../extension/inbox-keepalive`;
const script = readFileSync(`${extension}/session-prompt.js`, "utf8");
const manifest = JSON.parse(readFileSync(`${extension}/manifest.json`, "utf8"));
assert.deepEqual(manifest.content_scripts.filter(entry => entry.js.includes("session-prompt.js")), [{
  matches: ["https://digitalpost.e-boks.dk/mailbox*"],
  js: ["session-prompt.js"],
}]);

let dialogs = [];
let check;
const context = {
  location: new URL("https://digitalpost.e-boks.dk/mailbox"),
  document: {
    documentElement: {},
    querySelectorAll(selector) {
      assert.equal(selector, '[role="dialog"][aria-modal="true"][aria-labelledby="headerPopupLabel"][aria-describedby="innerPopup"]');
      return dialogs;
    },
  },
  MutationObserver: class {
    constructor(callback) {check = callback;}
    observe() {}
  },
};

function prompt(title, bodyText, {visible = true, disabled = false, ambiguous = false} = {}) {
  let clicks = 0;
  const button = {
    innerText: "OK",
    disabled,
    getAttribute() {return null;},
    checkVisibility() {return true;},
    click() {clicks++;}
  };
  const body = {
    innerText: bodyText,
    querySelectorAll() {return ambiguous ? [button, button] : [button];},
  };
  return {
    get clicks() {return clicks;},
    checkVisibility() {return visible;},
    querySelector(selector) {
      return selector === "#headerPopupLabel h2" ? {innerText: title} : body;
    },
  };
}

const italianTitle = "La tua sessione scadrà a breve.";
const italianBody = "Fai clic su OK per rimanere connesso. Se non fai nulla, verrai disconnesso tra 2 minuti.";
const italian = prompt(italianTitle, italianBody);
dialogs = [italian];
vm.runInNewContext(script, context);
assert.equal(italian.clicks, 1, "Confirm an already visible prompt on load");
check();
assert.equal(italian.clicks, 1, "Ignore subsequent changes to the same prompt");

const english = prompt("Your session will expire shortly", "Press OK stay logged on. If you do not react, you will be logged off in 2 minutes.");
const danish = prompt("Din session udløber snart", "Klik på OK for at forblive logget på. Gør du intet, bliver du logget af om 2 minutter.");
const ignored = [
  prompt("Salva una copia locale", italianBody),
  prompt(italianTitle, "Fai clic su OK per scaricare tutti i documenti."),
  prompt(italianTitle, italianBody, {visible: false}),
  prompt(italianTitle, italianBody, {disabled: true}),
  prompt(italianTitle, italianBody, {ambiguous: true}),
];
dialogs = [english, danish, ...ignored];
check();
assert.equal(english.clicks, 1);
assert.equal(danish.clicks, 1);
assert(ignored.every((dialog) => dialog.clicks === 0));

context.location = new URL("https://digitalpost.e-boks.dk/mailbox-other");
const outsideMailbox = prompt(italianTitle, italianBody);
dialogs = [outsideMailbox];
check();
assert.equal(outsideMailbox.clicks, 0, "Skip if the tab left the mailbox");
check = undefined;
vm.runInNewContext(script, context);
assert.equal(check, undefined, "Do not observe similar URLs outside the mailbox");
console.log("PASS: keepalive confirms only the visible Digital Post session warning");
