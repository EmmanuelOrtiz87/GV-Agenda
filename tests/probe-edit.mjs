/** Debug v2 — edición de evento: picker de contacto correcto (por placeholder), preselección, cambio, guardado. */
import { chromium } from 'playwright';
const BASE = process.env.APP_URL || 'http://127.0.0.1:4196';
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + String(e).slice(0, 200)));
page.on('response', async (r) => {
  if (r.url().includes('/api/events') && r.request().method() === 'PUT') {
    errors.push(`PUT event → ${r.status()} body: ${(r.request().postData() || '').slice(0, 250)}`);
  }
});
await page.goto(BASE);
await page.waitForSelector('#contextSwitcher', { timeout: 10000 });
await new Promise((r) => setTimeout(r, 900));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = Date.now().toString().slice(-5);
const biz = await (await fetch(`${BASE}/api/businesses`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'QA Edit2 ' + stamp }),
})).json();
const c1 = await (await fetch(`${BASE}/api/contacts`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ business_id: biz.id, name: 'QA Original ' + stamp, phone: '+5492645000001', category: 'cliente' }),
})).json();
const c2 = await (await fetch(`${BASE}/api/contacts`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ business_id: biz.id, name: 'QA Reemplazo ' + stamp, phone: '+5492645000002', category: 'cliente' }),
})).json();
const today = new Date();
const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const ev = await (await fetch(`${BASE}/api/events`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ business_id: biz.id, type: 'evento', title: 'QA evento edit ' + stamp, date: iso, start_time: '11:00', contact_id: c1.id }),
})).json();

await page.evaluate((k) => localStorage.setItem('gvag-context', k), biz.key);
await page.reload();
await new Promise((r) => setTimeout(r, 1000));
await page.evaluate(() => { [...document.querySelectorAll('aside button, nav button')].find((b) => b.textContent.trim() === 'Calendario')?.click(); });
await sleep(800);
await page.evaluate(() => {
  const chip = [...document.querySelectorAll('.cal-chip')].find((c) => /QA evento edit/.test(c.textContent));
  chip?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
});
await sleep(500);
await page.evaluate(() => { [...document.querySelectorAll('.ctx-menu')].at(-1).querySelectorAll('button').forEach((b) => { if (b.textContent.trim() === 'Editar') b.click(); }); });
await sleep(800);

// El picker de contacto REAL: input con placeholder que contiene 'contacto'
const pre = await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const fields = [...overlay.querySelectorAll('.field')];
  const contactField = fields.find((f) => f.querySelector('label')?.textContent.startsWith('Contacto'));
  const search = contactField?.querySelector('.contact-picker input');
  return { found: !!search, preselected: search?.value || '(vacío)' };
});

// Tipear y elegir reemplazo
await page.evaluate((needle) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const fields = [...overlay.querySelectorAll('.field')];
  const contactField = fields.find((f) => f.querySelector('label')?.textContent.startsWith('Contacto'));
  const search = contactField.querySelector('.contact-picker input');
  search.value = needle;
  search.dispatchEvent(new Event('input', { bubbles: true }));
}, 'Reemplazo');
await sleep(700);
const pick = await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const fields = [...overlay.querySelectorAll('.field')];
  const contactField = fields.find((f) => f.querySelector('label')?.textContent.startsWith('Contacto'));
  const hits = [...contactField.querySelectorAll('.search-hit')].filter((h) => /QA Reemplazo/.test(h.textContent));
  hits[0]?.click();
  return { hits: hits.length, clicked: hits.length > 0 };
});
await sleep(300);
await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  [...overlay.querySelectorAll('.form-actions button')].find((b) => /Guardar cambios/.test(b.textContent))?.click();
});
await sleep(1300);
const evAfter = await (await fetch(`${BASE}/api/events/${ev.id}`)).json();
console.log(JSON.stringify({ pre, pick, evContactAfter: evAfter.contact_id, contactNameAfter: evAfter.contact_name, expectedContactId: c2.id, errors }, null, 1));
await browser.close();
