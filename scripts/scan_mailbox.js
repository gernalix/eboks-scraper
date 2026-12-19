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
    await more.evaluate(button => button.click());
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
    for (const item of expected) await page.locator(`#${item.control}`).evaluate(control => control.click());
    const selected = (await visibleRows('company')).filter(row => row.checked).map(row => row.control);
    if (selected.length !== expected.length || expected.some(row => !selected.includes(row.control))) {
      throw new Error('Company message selection changed');
    }
    await actions.evaluate(control => control.click());
    await copy.evaluate(control => control.click());
    await heading.waitFor({ state: 'visible', ...timeout });
    return await read(dialog);
  } finally {
    if (await heading.isVisible()) await dialog.getByRole('button', { name: names.cancel }).evaluate(control => control.click());
    if (!await dialog.isVisible()) {
      for (const row of await visibleRows('company')) {
        if (row.checked && expected.some(item => item.control === row.control)) {
          await page.locator(`#${row.control}`).evaluate(control => control.click());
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

async function openSection(kind) {
  const start = await page.url();
  if (!/^https:\/\/(?:www\.e-boks\.dk\/privat\/#\/(?:overview|mailbox)|digitalpost\.e-boks\.dk\/mailbox)/i.test(start)) {
    throw new Error('Open the authenticated e-Boks overview or inbox');
  }
  if (kind === 'public' && !start.startsWith('https://digitalpost.e-boks.dk/mailbox')) {
    await switchMailbox(names.publicMail, 'https://digitalpost.e-boks.dk/mailbox');
  } else if (kind === 'company' && !start.includes('www.e-boks.dk/privat/#/mailbox')) {
    if (!start.startsWith('https://digitalpost.e-boks.dk/mailbox')) {
      await switchMailbox(names.publicMail, 'https://digitalpost.e-boks.dk/mailbox');
    }
    await switchMailbox(names.companyMail, 'https://www.e-boks.dk/privat/#/mailbox');
  }
  const heading = page.getByRole('heading', { name: names.inbox });
  if (!await heading.isVisible()) await page.getByRole(kind === 'public'?'button':'link', {name:names.inbox}).evaluate(node=>node.click());
  await heading.waitFor({state:'visible', ...timeout});
  await page.waitForTimeout(1500);
}

async function selectPublic(item) {
  const rows = await scanSection('public');
  const row = rows.find(row => row.control === item.id);
  if (!row || row.received_date !== item.received_date) throw new Error('Public message no longer matches');
  const control = page.locator(`input[id="${item.id}"]`);
  await control.evaluate(node => node.click());
  if (!await control.isChecked()) throw new Error('Unable to select public message');
  await page.getByRole('button', {name:names.copy}).evaluate(node => node.click());
  const dialog = page.getByRole('dialog').filter({has:page.getByRole('heading',{name:names.copy})});
  await dialog.waitFor({state:'visible', ...timeout});
  return dialog;
}

async function publicPreview(dialog) {
  return await dialog.evaluate(node => {
    const list = node.querySelector('[class*=save_messageList]');
    if (!list || list.children.length !== 1) throw new Error('Unexpected public copy preview');
    const entries = [...list.querySelectorAll('.py-2')];
    return entries.map(entry => {
      const checkbox = entry.querySelector('input[type=checkbox]');
      if (checkbox && !checkbox.checked) throw new Error('An original is not selected');
      const title = entry.querySelector('.text-truncate');
      const details = entry.querySelector('.pr-1');
      if (!title || !details) throw new Error('An original lacks preview details');
      return {title:title.innerText.trim(), details:details.innerText.trim()};
    });
  });
}

if (settings.action === 'prepare') {
  const item = settings.item;
  const kind = item.section === 'posta-pubblica' ? 'public' : 'company';
  await openSection(kind);
  if (kind === 'public') {
    const dialog = await selectPublic(item);
    const preview = await publicPreview(dialog);
    if (!preview.length) throw new Error('Empty copy preview');
    return `EBOKS_PREVIEW:${JSON.stringify(preview)}`;
  }
  const rows = await scanSection('company');
  let target;
  for (const [index, row] of rows.entries()) {
    if (row.received_date !== item.received_date) continue;
    if (await companyIdentity(row,index,rows) === item.id) { target = row; break; }
  }
  if (!target) throw new Error('Company message no longer matches');
  await page.locator(`#${target.control}`).evaluate(node => node.click());
  await page.getByRole('link', {name:names.moreActions}).evaluate(node=>node.click());
  await page.getByRole('menuitem', {name:names.copy}).evaluate(node=>node.click());
  const dialog = page.getByRole('dialog').filter({has:page.getByRole('heading',{name:names.copy})});
  await dialog.waitFor({state:'visible',...timeout});
  const preview = await dialog.locator('ul > li').allTextContents();
  if (!preview.length) throw new Error('Empty company copy preview');
  return `EBOKS_PREVIEW:${JSON.stringify(preview.map(name=>name.trim()))}`;
}
if (settings.action === 'save') {
  const dialog=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:names.copy})});
  const item = settings.item;
  if (item.section === 'posta-pubblica') {
    const selected = (await visibleRows('public')).filter(row => row.checked);
    if (selected.length !== 1 || selected[0].control !== item.id) throw new Error('Public selection changed before save');
    if (JSON.stringify(await publicPreview(dialog)) !== JSON.stringify(settings.preview)) throw new Error('Public copy preview changed before save');
  } else {
    const preview = (await dialog.locator('ul > li').allTextContents()).map(name=>name.trim());
    if (JSON.stringify(preview) !== JSON.stringify(settings.preview)) throw new Error('Company copy preview changed before save');
  }
  await dialog.getByRole('button',{name:/^(Gem|Salva|Save)$/i}).evaluate(node=>node.click());
  const confirm=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:/^(Bekræft|Conferma|Confirm)$/i})});
  if(await confirm.isVisible()) await confirm.getByRole('button',{name:/^OK$/i}).evaluate(node=>node.click());
  return 'EBOKS_SAVED:true';
}

await openSection('public');
const publicMail = (await scanSection('public')).filter(row => row.received_date >= settings.since)
  .map(row => metadata(row, 'posta-pubblica', row.control));
await openSection('company');
const companies = await scanSection('company');
const companyMail = [];
for (const [index, row] of companies.entries()) {
  if (row.received_date < settings.since) break;
  companyMail.push(metadata(row, 'posta-aziende', await companyIdentity(row, index, companies)));
}
await openSection('public');
return `EBOKS_INVENTORY:${JSON.stringify([...publicMail, ...companyMail])}`;
