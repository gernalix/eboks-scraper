// Run only through OpenCode Browse on an explicitly shared, authenticated e-Boks tab.
const names = {
  publicMail: /^(Post fra det offentlige|Posta pubblica|Post from public authorities)/i,
  companyMail: /^(Post fra virksomheder|Posta dalle aziende|Post from companies)/i,
  inbox: /^(Indbakke|Posta in arrivo|Inbox)(?:\s*\(\d+\))?$/i,
  moreRows: /^(Vis flere|Mostra altro|Show more)$/i,
  moreActions: /^(Mere|Di più|More)\s*▼/i,
  copy: /^(Gem en lokal kopi|Salva una copia locale|Save a local copy)$/i,
  cancel: /^(Annuller|Annulla|Cancellare|Cancel)$/i,
};
const months = ['jan', 'feb', 'mar', 'apr', 'maj|mag|may', 'jun|giu', 'jul|lug',
  'aug|ago', 'sep|set', 'okt|ott|oct', 'nov', 'dec|dic'];
const publicRows = 'li[class*=mailitem_mailItem]';
const companyRows = 'li.mail';
const timeout = { timeout: 10000 };

function receivedDate(text) {
  if (/^\d{1,2}:\d{2}$/.test(text) || /^(i dag|oggi|today)$/i.test(text)) return settings.today;
  if (/^(i går|ieri|yesterday)$/i.test(text)) {
    return new Date(Date.parse(settings.today) - 86400000).toISOString().slice(0, 10);
  }
  const match = /^(\d{1,2})\.?\s+(\p{L}+)\.?\s+(\d{4})$/iu.exec(text);
  if (!match) throw new Error('Inbox receipt date is unreadable');
  const key = match[2].slice(0, 3).toLowerCase();
  const month = months.findIndex(group => group.split('|').includes(key)) + 1;
  if (month === 0) throw new Error('Inbox receipt month is unreadable');
  return `${match[3]}-${String(month).padStart(2, '0')}-${match[1].padStart(2, '0')}`;
}

async function visibleRows(kind) {
  return await page.evaluate(({ selector, kind }) => [...document.querySelectorAll(selector)].map(row => {
    const control = row.querySelector('input[type=checkbox]');
    const fields = kind === 'public'
      ? [...row.querySelectorAll('p')].map(part => part.textContent.trim())
      : row.innerText.split('\n').map(part => part.trim()).filter(Boolean).slice(1);
    if (!control || fields.length < 3) throw new Error('Unexpected e-Boks inbox row');
    return { control: control.id, checked: control.checked, sender: fields[0],
      subject: fields[1], displayedDate: fields.at(-1) };
  }), { selector: kind === 'public' ? publicRows : companyRows, kind });
}

async function scanSection(kind) {
  const selector = kind === 'public' ? publicRows : companyRows;
  const heading = page.getByRole('heading', { name: names.inbox });
  await heading.waitFor({ state: 'visible', ...timeout });
  const more = page.getByRole(kind === 'public' ? 'button' : 'link', { name: names.moreRows });
  let rows = await visibleRows(kind);
  if (!rows.length) {
    // The title can render before messages are received from the service.
    const empty = page.getByText(/^(Du har ingen post|Der er ingen post|Nessun messaggio|No messages)$/i);
    await Promise.any([page.locator(selector).first(), empty]
      .map(locator => locator.waitFor({ state: 'visible', ...timeout })));
    rows = await visibleRows(kind);
  }
  while (rows.length) {
    const dates = rows.map(row => receivedDate(row.displayedDate));
    if (dates.some((day, i) => day > settings.today || (i && day > dates[i - 1]))) {
      throw new Error('Sort the inbox by reception date, newest first');
    }
    if (dates.at(-1) < settings.since || !await more.isVisible()) break;
    await more.press('Enter', timeout);
    await page.locator(selector).nth(rows.length).waitFor({ state: 'visible', ...timeout });
    rows = await visibleRows(kind);
  }
  if (rows.some(row => row.checked)) throw new Error('The inbox already has a selection');
  return rows.map(row => ({ ...row, received_date: receivedDate(row.displayedDate) }));
}

async function companyCopyPreview(expected, read) {
  const rows = await visibleRows('company');
  if (rows.some(row => row.checked)) throw new Error('The company inbox already has a selection');
  for (const item of expected) {
    const current = rows.find(row => row.control === item.control);
    if (!current || !/^MailCheckbox\d+$/.test(item.control) ||
        current.displayedDate !== item.displayedDate || current.subject !== item.subject ||
        current.sender !== item.sender) throw new Error('Company inbox changed during the scan');
  }
  const actions = page.getByRole('link', { name: names.moreActions });
  const copy = page.getByRole('menuitem', { name: names.copy });
  const dialog = page.getByRole('dialog');
  const heading = dialog.getByRole('heading', { name: names.copy });
  try {
    for (const item of expected) await page.locator(`#${item.control}`).press('Space', timeout);
    const selected = (await visibleRows('company')).filter(row => row.checked).map(row => row.control);
    if (selected.length !== expected.length || expected.some(row => !selected.includes(row.control))) {
      throw new Error('Company message selection changed');
    }
    await actions.press('Enter', timeout);
    await copy.press('Enter', timeout);
    await heading.waitFor({ state: 'visible', ...timeout });
    return await read(dialog);
  } finally {
    if (await heading.isVisible()) await dialog.getByRole('button', { name: names.cancel }).click(timeout);
    if (!await dialog.isVisible()) {
      for (const row of await visibleRows('company')) {
        if (row.checked && expected.some(item => item.control === row.control)) {
          await page.locator(`#${row.control}`).press('Space', timeout);
        }
      }
    }
  }
}

async function companyIdentity(row, index, rows) {
  // The official dialog hides IDs for a single file. Preview with one other row.
  if (rows.length < 2) throw new Error('Company identity needs a second row in the official preview');
  const anchor = rows.at(-1);
  let first = 0;
  let selection = [row, anchor];
  if (index === rows.length - 1) {
    const previous = rows[index - 1];
    first = await companyCopyPreview([previous], async dialog => await dialog.locator('ul > li').count());
    if (!first) throw new Error('Unable to count originals for the adjacent company message');
    selection = [previous, row];
  }
  return await companyCopyPreview(selection, async dialog => {
    const original = dialog.locator('input[id^=DownloadDocumentsCopy]').nth(first);
    await original.waitFor({ state: 'attached', ...timeout });
    return await original.getAttribute('id');
  });
}

async function switchMailbox(name, destination) {
  const href = await page.getByRole('link', { name }).last().getAttribute('href');
  if (!href || !href.startsWith(destination)) throw new Error('Unexpected e-Boks mailbox link');
  await page.goto(href);
}

function metadata(row, section, id) {
  const { sender, subject, received_date } = row;
  return { section, id, sender, subject, received_date, folder: 'Indbakke' };
}

await snapshot();
const start = await page.url();
if (!/^https:\/\/(?:www\.e-boks\.dk\/privat\/#\/(?:overview|mailbox)|digitalpost\.e-boks\.dk\/mailbox)/i.test(start)) {
  throw new Error('Open the authenticated e-Boks overview or inbox');
}
if (!start.startsWith('https://digitalpost.e-boks.dk/mailbox')) {
  await switchMailbox(names.publicMail, 'https://digitalpost.e-boks.dk/mailbox');
}
await page.getByRole('button', { name: names.inbox }).press('Enter', timeout);
const publicMail = (await scanSection('public')).filter(row => row.received_date >= settings.since)
  .map(row => metadata(row, 'posta-pubblica', row.control));
await switchMailbox(names.companyMail, 'https://www.e-boks.dk/privat/#/mailbox');
await page.getByRole('link', { name: names.inbox }).press('Enter', timeout);
const companies = await scanSection('company');
const companyMail = [];
for (const [index, row] of companies.entries()) {
  if (row.received_date < settings.since) break;
  companyMail.push(metadata(row, 'posta-aziende', await companyIdentity(row, index, companies)));
}
await switchMailbox(names.publicMail, 'https://digitalpost.e-boks.dk/mailbox');
await page.getByRole('button', { name: names.inbox }).waitFor({ state: 'visible', ...timeout });
return `EBOKS_INVENTORY:${JSON.stringify([...publicMail, ...companyMail])}`;
