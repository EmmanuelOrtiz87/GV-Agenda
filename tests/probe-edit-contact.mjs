/** Debug v3 — editar CONTACTO desde la vista Contactos (nombre/teléfono/categoría). */
import { chromium } from 'playwright';
const BASE = process.env.APP_URL || 'http://127.0.0.1:4196';
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + String(e).slice(0, 200)));
page.on('response', async (r) => {
  if (r.url().match(/\/api\/contacts\/\d+$/) && r.request().method() === 'PUT') {
    errors.push(`PUT contact → ${r.status()} body: ${(r.request().postData() || '').slice(0, 250)}`);
  }
});
await page.goto(BASE);
await page.waitForSelector('#contextSwitcher', { timeout: 10000 });
await new Promise((r) => setTimeout(r, 900));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = Date.now().toString().slice(-5);
const biz = await (await fetch(`${BASE}/api/businesses`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ name: 'QA EditC ' + stamp }),
})).json();
const c = await (await fetch(`${BASE}/api/contacts`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ business_id: biz.id, name: 'QA Contacto Editar ' + stamp, phone: '+5492645000777', category: 'cliente' }),
})).json();

await page.evaluate((k) => localStorage.setItem('gvag-context', k), biz.key);
await page.reload();
await new Promise((r) => setTimeout(r, 1000));
await page.evaluate(() => { [...document.querySelectorAll('aside button, nav button')].find((b) => b.textContent.trim() === 'Contactos')?.click(); });
await sleep(800);

// Menú contextual de la fila → Editar
await page.evaluate((needle) => {
  const row = [...document.querySelectorAll('main .row-card')].find((r2) => r2.textContent.includes(needle));
  row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
}, 'QA Contacto Editar');
await sleep(500);
await page.evaluate(() => { [...document.querySelectorAll('.ctx-menu')].at(-1).querySelectorAll('button').forEach((b) => { if (b.textContent.trim() === 'Editar') b.click(); }); });
await sleep(700);

// Editar nombre y teléfono, guardar
const edit = await page.evaluate((stamp2) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const name = overlay.querySelector('input[name="name"]');
  const phone = overlay.querySelector('input[name="phone"]');
  name.value = 'QA Editado ' + stamp2;
  name.dispatchEvent(new Event('input', { bubbles: true }));
  phone.value = '+5492645000888';
  phone.dispatchEvent(new Event('input', { bubbles: true }));
  [...overlay.querySelectorAll('.form-actions button')].find((b) => /Guardar cambios/.test(b.textContent))?.click();
  return { nameFound: !!name, phoneFound: !!phone };
}, stamp);
await sleep(1300);
const listAfter = await page.evaluate((needle) => document.querySelector('main')?.textContent.includes(needle), 'QA Editado ' + stamp);
const cAfter = await (await fetch(`${BASE}/api/contacts/${c.id}`)).json();
console.log(JSON.stringify({ edit, listShowsEdited: listAfter, serverName: cAfter.name, serverPhone: cAfter.phone, errors }, null, 1));
await browser.close();
