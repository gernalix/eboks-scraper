(() => {
  const isMailbox = () => location.origin === "https://digitalpost.e-boks.dk" &&
    /^\/mailbox(?:\/|$)/.test(location.pathname);
  if (!isMailbox()) return;

  const messages = new Map([
    ["din session udløber snart", "klik på ok for at forblive logget på"],
    ["your session will expire shortly", "press ok stay logged on"],
    ["la tua sessione scadrà a breve", "fai clic su ok per rimanere connesso"],
  ]);
  const normalize = (text) => (text || "").normalize("NFKC").trim()
    .replace(/\s+/g, " ").replace(/[.!]$/, "").toLowerCase();
  const isVisible = (element) => element.checkVisibility({
    opacityProperty: true,
    visibilityProperty: true,
  });
  const confirmed = new WeakSet();

  function confirmSessionPrompt() {
    if (!isMailbox()) return;
    const dialogs = document.querySelectorAll(
      '[role="dialog"][aria-modal="true"][aria-labelledby="headerPopupLabel"][aria-describedby="innerPopup"]'
    );
    for (const dialog of dialogs) {
      if (confirmed.has(dialog) || !isVisible(dialog)) continue;
      const title = normalize(dialog.querySelector("#headerPopupLabel h2")?.innerText);
      const expectedBody = messages.get(title);
      const body = dialog.querySelector("#innerPopup");
      if (!expectedBody || !body || !normalize(body.innerText).startsWith(expectedBody + ".")) continue;

      const buttons = [...body.querySelectorAll('button[type="button"]')].filter((button) =>
        !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
        normalize(button.innerText) === "ok" && isVisible(button)
      );
      if (buttons.length !== 1) continue;

      // Mark before clicking because the site may update the dialog synchronously.
      confirmed.add(dialog);
      buttons[0].click();
    }
  }

  new MutationObserver(confirmSessionPrompt).observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "disabled", "aria-disabled"],
  });
  confirmSessionPrompt();
})();
