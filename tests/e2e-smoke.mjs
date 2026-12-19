/**
 * GV Agenda — tests/e2e-smoke.mjs · Smoke E2E real con Playwright (chromium headless).
 *
 * Homólogo del de kairos-agenda (homologación kairos→gv 2026-10-07). Verifica EN
 * RUNTIME de navegador:
 *   1. La app carga y el server responde (health ok:true aún con DB vacía).
 *   2. Eventos recurrentes renderizan MÚLTIPLES chips en el calendario.
 *   3. Configuración abre y Preferencias monta días hábiles + plantillas WhatsApp.
 *
 * Corre: `npm run test:e2e` (requiere chromium de playwright instalado).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let child;
let base;
let dataDir;
let browser;
let page;

async function availableLoopbackPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('No se pudo reservar puerto loopback');
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

before(async () => {
  // ── Server efímero con DB temporal (mismo patrón que api.test.mjs) ──
  dataDir = mkdtempSync(join(tmpdir(), 'gvag-e2e-'));
  const port = await availableLoopbackPort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      KAIROS_PORT: String(port),
      KAIROS_DATA_DIR: '',
      GV_AGENDA_DATA_DIR: join(dataDir, 'data'),
      KAIROS_RUNTIME_DIR: join(dataDir, 'runtime'),
      KAIROS_HOST: '127.0.0.1',
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  let up = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) { up = true; break; }
    } catch { /* reintentar */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(up, 'el server no arrancó para E2E');

  const { chromium } = await import('playwright');
  browser = await chromium.launch();
  // These smoke cases don't exercise PWA behavior; avoid the first-install
  // controllerchange reload while the page is being asserted.
  page = await browser.newPage({ serviceWorkers: 'block' });
});

after(async () => {
  await browser?.close();
  if (child?.pid && child.exitCode === null) {
    await new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill();
    });
  }
  rmSync(dataDir, { recursive: true, force: true });
});

test('E2E: health ok:true con DB vacía y la app renderiza el shell GV', async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.ok(existsSync(join(dataDir, 'data', 'gv-agenda.db')));
  assert.equal(health.ok, true, 'health debe ser ok:true (bug 2026-10-06 homologado)');
  await page.goto(base);
  await page.waitForSelector('#contextSwitcher', { timeout: 10_000 });
  const hasTopbar = await page.evaluate(() => !!document.querySelector('.topbar'));
  assert.ok(hasTopbar, 'el shell GV (topbar) debe montar');
  const brand = await page.evaluate(() => ({
    wordmark: document.querySelector('.gv-topbar .gv-brand-wordmark')?.textContent,
    logoWidth: document.querySelector('.gv-topbar .gv-brand-logo')?.getBoundingClientRect().width,
  }));
  assert.equal(brand.wordmark, 'GentleVanguard', 'la marca del topbar debe usar el wordmark oficial');
  assert.equal(brand.logoWidth, 32, 'el icono oficial del topbar debe medir 32px');
});

test('E2E: una dirección mal formada no interrumpe el servicio', async () => {
  assert.equal((await fetch(base + '/%')).status, 400);
  assert.equal((await fetch(base + '/api/health')).status, 200);
});

test('E2E: descripción rápida propone datos y exige confirmar antes de guardar', async () => {
  await page.goto(`${base}/#/calendario`);
  await page.waitForSelector('.cal-cell', { timeout: 10_000 });
  await page.locator('.cal-cell').first().dispatchEvent('contextmenu', { bubbles: true, clientX: 240, clientY: 240 });
  await page.waitForSelector('.ctx-menu', { timeout: 5_000 });
  const createEvent = page.getByRole('menuitem', { name: 'Evento', exact: true });
  await createEvent.waitFor({ state: 'visible' });
  await createEvent.evaluate((node) => node.click());
  await page.locator('textarea[name="natural_text"]').fill('Reunión con QA mañana de 14:00 a 15:30');

  const submit = page.getByRole('button', { name: 'Agendar', exact: true });
  // The long form can place its submit button below the viewport. Trigger the
  // real DOM click and wait for the async preview instead of a fixed sleep.
  await submit.evaluate((node) => node.click());
  await page.locator('.modal-overlay').filter({ hasText: 'Revisar interpretación' }).waitFor({ state: 'visible', timeout: 5_000 });
  const eventResponse = page.waitForResponse((response) => response.url().includes('/api/events') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Usar estos datos', exact: true }).evaluate((node) => node.click());
  // The relative date can land on a non-working day (for example, Sunday).
  // In that case the form correctly requires a second, explicit confirmation.
  const outOfHoursConfirmation = page.getByRole('button', { name: 'Programar igualmente', exact: true });
  if (await outOfHoursConfirmation.count()) await outOfHoursConfirmation.evaluate((node) => node.click());
  const response = await eventResponse;
  assert.equal(response.status(), 201, 'la API debe aceptar el evento confirmado');
  const persisted = await (await fetch(`${base}/api/events?limit=100`)).json();
  assert.ok(persisted.items.some((item) => item.title === 'Reunión con QA'), `la confirmación debe persistir el evento: ${JSON.stringify(persisted.items)}`);
  await page.locator('.cal-chip[title*="Reunión con QA"]').waitFor();
});

test('E2E: evento recurrente renderiza múltiples chips en el calendario', async () => {
  const biz = await (await fetch(`${base}/api/businesses`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'GV E2E', key: 'gv-e2e' }),
  })).json();
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = new Date();
  const end = new Date(today.getTime() + 7 * 86400000);
  const created = await (await fetch(`${base}/api/events`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      business_id: null, type: 'evento', title: 'GV recurrente', date: iso(today),
      start_time: '09:00', recurrence: 'daily', recurrence_end: iso(end),
    }),
  })).json();
  assert.ok(created.id, 'el evento no se creó');
  const calendarApi = await (await fetch(`${base}/api/calendar?from=${iso(today)}&to=${iso(end)}`)).json();
  assert.ok(calendarApi.items.some((item) => item.title === 'GV recurrente'), `la API de calendario no devolvió la serie: ${JSON.stringify(calendarApi.items)}`);

  await page.evaluate(() => caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    .catch(() => undefined));
  await page.goto(`${base}/#/calendario`);
  await page.reload();
  await page.waitForFunction((title) => [...document.querySelectorAll('.cal-chip')].some((c) => c.textContent.includes(title)), 'GV recurrente', { timeout: 10_000 });
  const chips = await page.evaluate(() =>
    [...document.querySelectorAll('.cal-chip')].filter((c) => /GV recurrente/.test(c.textContent)).length,
  );
  assert.ok(chips >= 2, `se esperaban ≥2 ocurrencias del recurrente en la grilla, hay ${chips}`);
});

test('E2E: Preferencias monta días hábiles y plantillas WhatsApp (features homologadas)', async () => {
  await page.goto(base);
  await page.waitForSelector('#settingsBtn', { timeout: 10_000 });
  await page.click('#settingsBtn');
  await page.waitForSelector('.modal-overlay', { timeout: 5_000 });
  await page.evaluate(() => {
    [...document.querySelectorAll('.modal-overlay .filter-chip')]
      .find((c) => /Preferencias/.test(c.textContent))?.click();
  });
  const prefsText = await page.evaluate(() => document.querySelector('.modal-overlay .modal')?.textContent || '');
  assert.match(prefsText, /Días hábiles/, 'la pestaña Preferencias no muestra días hábiles');
  assert.match(prefsText, /Plantilla de deuda/, 'la pestaña Preferencias no muestra plantillas de WhatsApp');
  assert.match(prefsText, /Activar notificaciones del navegador|Notificaciones activas|Permiso bloqueado/, 'falta el botón de notificaciones');
});

test('Diálogos apilados, foco, validación y cancelación con Escape', {timeout:15000}, async () => {
  await page.goto(base);
  await page.locator('#settingsBtn').focus();
  await page.evaluate(async () => {
    const ui = await import('/js/ui.js');
    ui.toast('Error de prueba', 'err', 6000);
    window.reasonResult = ui.reasonDialog({title:'Motivo'});
    window.confirmResult = ui.confirmDialog({title:'Eliminar', danger:true});
  });
  assert.equal(await page.locator('#toast-root [role=alert]').innerText(),'Error de prueba');
  assert.equal(await page.locator(':focus').innerText(),'Volver');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator(':focus').innerText(),'Confirmar');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.confirmResult),false);
  assert.equal(await page.locator('.modal-overlay').count(),1);
  assert.equal(await page.locator('textarea:focus').count(),1);
  await page.locator('.modal .btn:not(.btn-ghost)').click();
  assert.equal(await page.locator('textarea:focus').getAttribute('aria-invalid'),'true');
  await page.locator('.modal textarea').fill('Revisar');
  assert.equal(await page.locator('.modal textarea').getAttribute('aria-invalid'),null);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.reasonResult),null);
  assert.equal(await page.locator('#settingsBtn:focus').count(),1);
});
