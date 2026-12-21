import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { availableLoopbackPort } from './available-port.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC = join(ROOT, 'public');
const CONTENT_TYPES = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
let server;
let browser;
let page;
let base;
let serverChild;
let serverDataDir;
let serverBase;

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname.startsWith('/api/')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not_found"}');
      return;
    }
    const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const path = resolve(PUBLIC, `.${requested}`);
    if (path !== PUBLIC && !path.startsWith(`${PUBLIC}${sep}`)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if (!statSync(path).isFile()) throw new Error('not a file');
      res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(path)] || 'application/octet-stream' });
      res.end(readFileSync(path));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = await import('playwright');
  browser = await chromium.launch();
  page = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'allow' }).then((context) => context.newPage());
});

after(async () => {
  await browser?.close();
  if (server?.listening) await new Promise((resolveClose) => server.close(resolveClose));
  if (serverChild && serverChild.exitCode === null) {
    serverChild.kill();
    await new Promise((resolveExit) => serverChild.once('exit', resolveExit));
  }
  if (serverDataDir) rmSync(serverDataDir, { recursive: true, force: true });
});

test('PWA local recibe vCards para elegir uno o todos y conserva adjuntos descargables', async () => {
  const manifest = JSON.parse(readFileSync(join(PUBLIC, 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.share_target?.action, '/share-contact');
  assert.equal(manifest.share_target?.method, 'POST');
  assert.ok(manifest.share_target.params.files.some((file) => file.name === 'contactFiles'));

  await page.goto(`${base}/#/contactos`);
  await page.waitForFunction(() => document.body.dataset.mode === 'local');
  await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 15_000 });
  await page.waitForFunction(() =>
    navigator.serviceWorker.controller && performance.getEntriesByType('navigation')[0]?.type === 'reload',
    null,
    { timeout: 15_000 },
  );

  const vcf = [
    'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ana GV\r\nTEL;TYPE=CELL:+5491112345678\r\nEND:VCARD',
    'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Bruno GV\r\nTEL;TYPE=CELL:+5491187654321\r\nEND:VCARD',
  ].join('\r\n');
  const submitSharedVcf = async () => {
    await page.evaluate(() => {
      const form = document.createElement('form');
      form.method = 'POST';
      form.enctype = 'multipart/form-data';
      form.action = '/share-contact';
      form.dataset.testShareForm = 'true';
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'contactFiles';
      form.append(input);
      document.body.append(form);
    });
    const form = page.locator('form[data-test-share-form]');
    await form.locator('input[type="file"]').setInputFiles({
      name: 'contactos.vcf',
      mimeType: 'text/vcard',
      buffer: Buffer.from(vcf),
    });
    await Promise.all([
      page.waitForURL(/shared-contact=1/),
      form.evaluate((element) => element.requestSubmit()).catch((error) => {
        if (!/Execution context was destroyed/.test(error.message)) throw error;
      }),
    ]);
    await page.waitForSelector('[data-import-confirm]', { timeout: 15_000 });
  };

  await submitSharedVcf();
  assert.equal(await page.locator('[data-import-contact]').count(), 2);
  await page.locator('[data-import-contact]').nth(1).uncheck();
  assert.equal(await page.locator('[data-import-confirm]').textContent(), 'Importar 1 contacto');
  await page.locator('[data-import-select-all]').check();
  assert.equal(await page.locator('[data-import-confirm]').textContent(), 'Importar 2 contactos');
  await page.locator('[data-import-contact]').nth(1).uncheck();
  await page.locator('[data-import-confirm]').click();
  await page.waitForFunction(() => document.querySelectorAll('.rows .row-card').length === 1);

  await page.goto(`${base}/#/notas`);
  await page.getByRole('button', { name: 'Nueva nota' }).click();
  await page.locator('textarea[name="body"]').fill('Nota con archivo local');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'secreto.zip', mimeType: 'application/zip', buffer: Buffer.from('archivo arbitrario'),
  });
  await page.getByRole('button', { name: 'Guardar nota' }).click();
  await page.locator('.rows .row-card').filter({ hasText: 'Nota con archivo local' }).waitFor();
  await page.reload();
  await page.locator('.rows .row-card').filter({ hasText: 'Nota con archivo local' }).click();
  const attachment = page.locator('.attach-item').filter({ hasText: 'secreto.zip' });
  await attachment.waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    attachment.locator('a.attach-chip').click(),
  ]);
  assert.equal(download.suggestedFilename(), 'secreto.zip');
  assert.equal(await page.locator('.attach-delete[aria-label="Eliminar secreto.zip"]').count(), 1);
  await page.locator('.attach-delete[aria-label="Eliminar secreto.zip"]').click();
  await page.locator('.modal-overlay:last-child .btn-danger').click();
  await attachment.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');

  await page.goto(`${base}/#/recordatorios`);
  await page.getByRole('button', { name: 'Nuevo recordatorio' }).click();
  await page.locator('input[name="text"]').fill('Recordatorio con archivo local');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'respaldo.7z', mimeType: 'application/x-7z-compressed', buffer: Buffer.from('contenido'),
  });
  await page.getByRole('button', { name: 'Crear recordatorio' }).click();
  const reminder = page.locator('.rows .row-card').filter({ hasText: 'Recordatorio con archivo local' });
  await reminder.waitFor();
  await reminder.click();
  await page.locator('.attach-item').filter({ hasText: 'respaldo.7z' }).waitFor();
});

test('búsqueda global ofrece resultados aproximados y una lista completa seleccionable', async () => {
  // La prueba de vCards cubre la activación y la recarga del service worker.
  // Aislamos la búsqueda de esa recarga, que puede borrar el texto introducido.
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addInitScript(async () => {
    const { LocalApi } = await import(new URL('/js/local-api.mjs', location.href).href);
    const localApi = new LocalApi('gvag-local-db-v1');
    const contacts = (await localApi.handle('GET', 'contacts')).payload.items;
    if (!contacts.some((contact) => contact.name === 'María Pérez')) {
      await localApi.handle('POST', 'contacts', {
        name: 'María Pérez',
        phone: '+5491122334400',
        note: 'Proveedor de indumentaria',
      });
    }
    window.__gvAgendaTestContactsReady = true;
  });
  const searchPage = await context.newPage();
  try {
    await searchPage.goto(`${base}/#/general`);
    await searchPage.waitForFunction(() => document.body.dataset.mode === 'local');
    await searchPage.waitForFunction(() => window.__gvAgendaTestContactsReady === true);
    await searchPage.locator('#searchInput').fill('marai perez');
    const hit = searchPage.locator('#searchbox .search-hit').filter({ hasText: 'María Pérez' }).first();
    await hit.waitFor();
    await searchPage.getByRole('button', { name: /ver todos los resultados/i }).click();
    const results = searchPage.locator('.search-results');
    await results.waitFor();
    assert.match(await results.innerText(), /Resultados para “marai perez”/i);
    await results.getByRole('button', { name: /María Pérez/ }).first().click();
    await searchPage.locator('.modal-title').filter({ hasText: 'María Pérez' }).waitFor();
  } finally {
    await context.close();
  }
});

test('el resumen identifica como General los contactos sin emprendimiento al reabrir', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const home = await context.newPage();
    await home.goto(base + '/#/general');
    await home.waitForFunction(() => document.body.dataset.mode === 'local');
    await home.evaluate(async () => {
      const { LocalApi } = await import('/js/local-api.mjs');
      const api = new LocalApi('gvag-local-db-v1');
      await api.handle('POST', 'contacts', { name: 'Contacto general', phone: '5550100000' });
    });
    await home.reload();
    const card = home.locator('.kpi').filter({ hasText: 'Contactos' }).first();
    await card.waitFor();
    assert.match(await card.innerText(), /General: 1/);
  } finally {
    await context.close();
  }
});

test('navegación móvil no requiere scroll horizontal y muestra las demás secciones en Más', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const mobilePage = await context.newPage();
  try {
    await mobilePage.goto(`${base}/#/general`);
    await mobilePage.waitForFunction(() => document.body.dataset.mode === 'local');
    // Esperar el relevo del service worker igual que en la prueba de vCards.
    await mobilePage.waitForFunction(() =>
      navigator.serviceWorker.controller && performance.getEntriesByType('navigation')[0]?.type === 'reload',
      null, { timeout: 15_000 },
    );
    const search = mobilePage.locator('#searchInput');
    await search.waitFor({ state: 'visible' });
    await mobilePage.evaluate(() => document.fonts.ready);
    for (const width of [320, 360, 390, 640]) {
      await mobilePage.setViewportSize({ width, height: 844 });
      for (const focused of [false, true]) {
        if (focused) await search.focus();
        else await search.blur();
        const fits = await search.evaluate((input) => {
          const style = getComputedStyle(input);
          const context = document.createElement('canvas').getContext('2d');
          context.font = style.font;
          const available = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const rect = input.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= innerWidth && context.measureText(input.placeholder).width <= available;
        });
        assert.ok(fits, 'El buscador debe mostrar el texto completo a ' + width + ' px (foco ' + focused + ')');
      }
    }
    await search.blur();
    await mobilePage.setViewportSize({ width: 390, height: 844 });
    const nav = mobilePage.locator('#bottomnav');
    // Bajo carga del audit, el layout del bottomnav (fuentes/iconos) puede no
    // haber asentado al primer tick y la medición da un falso scroll
    // horizontal: esperar la condición con presupuesto generoso (la aserción
    // no cambia) en vez de medir una sola vez.
    await mobilePage.waitForFunction(
      () => {
        const n = document.querySelector('#bottomnav');
        return !!n && n.scrollWidth <= n.clientWidth;
      },
      { timeout: 15000 },
    );
    await nav.getByRole('button', { name: 'Más' }).click();
    await mobilePage.locator('.ctx-menu').getByRole('menuitem', { name: 'Notas' }).click();
    assert.equal(new URL(mobilePage.url()).hash, '#/notas');
  } finally {
    await context.close();
  }
});

test('un operador puede renombrarse y un recordatorio resuelto puede reactivarse', async () => {
  const context = await browser.newContext();
  const managementPage = await context.newPage();
  try {
    // Preparar IndexedDB en el mismo origen antes de que la app lea los ajustes.
    await managementPage.route('**/seed-operators', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await managementPage.goto(`${base}/seed-operators`);
    await managementPage.evaluate(async () => {
      const { LocalApi } = await import('/js/local-api.mjs');
      const localApi = new LocalApi('gvag-local-db-v1');
      await localApi.handle('PUT', 'settings', {
        operators: JSON.stringify([{ name: 'Ana Operadora', role: 'admin' }]),
        active_operator: 'Ana Operadora',
      });
      const reminders = (await localApi.handle('GET', 'reminders')).payload.items;
      if (!reminders.some((reminder) => reminder.text === 'Llamar para confirmar el pedido')) {
        const created = await localApi.handle('POST', 'reminders', { text: 'Llamar para confirmar el pedido' });
        await localApi.handle('POST', `reminders/${created.payload.id}/status`, { status: 'resuelto', reason: 'Se completó' });
      }
    });
    await managementPage.goto(`${base}/#/general`);
    await managementPage.waitForFunction(() => document.body.dataset.mode === 'local');
    await managementPage.locator('#settingsBtn').click();
    await managementPage.getByRole('button', { name: /operadores/i }).click();
    await managementPage.getByRole('button', { name: /editar operador ana operadora/i }).click();
    await managementPage.locator('.modal-overlay:last-child input[name="name"]').fill('Ana Gómez');
    await managementPage.getByRole('button', { name: 'Guardar operador' }).click();
    await managementPage.getByText('Ana Gómez', { exact: true }).waitFor();

    await managementPage.getByRole('button', { name: 'Cerrar' }).click();
    await managementPage.goto(`${base}/#/recordatorios`);
    await managementPage.waitForFunction(() => document.body.dataset.mode === 'local');
    await managementPage.getByRole('button', { name: /cerrados/i }).click();
    await managementPage.getByRole('button', { name: 'Reactivar' }).click();
    await managementPage.getByRole('button', { name: /pendientes/i }).click();
    await managementPage.locator('.row-card').filter({ hasText: 'Llamar para confirmar el pedido' }).waitFor();
  } finally {
    await context.close();
  }
});

test('la ficha separa mover esta cita de editar la serie y avisa si no hay notificaciones', async () => {
  for (const width of [390, 1440]) {
    const p = await browser.newPage({ viewport:{width, height:850}, serviceWorkers:'block' });
    p.setDefaultTimeout(3500);
    try {
      await p.goto(base + '/#/calendario');
      await p.waitForFunction(() => document.body.dataset.mode === 'local');
      const { from, to } = await p.evaluate(async () => {
        const { localApi } = await import('/js/local-api.mjs');
        const { todayISO } = await import('/js/store.js');
        const month = todayISO().slice(0,8);
        await localApi.handle('POST','events',{title:'Turno de prueba', type:'cita',
          date:month+'02', start_time:'11:00', recurrence:'weekly', recurrence_end:month+'23'});
        return {from:month+'09',to:month+'10'};
      });
      await p.reload();
      const chips = p.locator('.cal-chip').filter({hasText:'Turno de prueba'});
      if (width === 390) await chips.nth(1).click();
      else {
        assert.equal(await chips.nth(1).getAttribute('role'),'button');
        await chips.nth(1).press('Enter');
      }
      await p.getByRole('button',{name:'Editar serie',exact:true}).waitFor();
      await p.getByRole('button',{name:'Mover solo esta cita',exact:true}).click();
      await p.getByText(/Avisos del navegador desactivados/).waitFor();
      const field = p.locator('.modal input[name="to"]');
      assert.equal(await field.inputValue(),from);
      assert.ok(await p.locator('.modal').last().evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await field.fill(to);
      await p.getByRole('button',{name:'Mover cita',exact:true}).click();
      await field.waitFor({state:'hidden'});
      const dates = () => p.evaluate(async month => {
        const {localApi} = await import('/js/local-api.mjs');
        const res = await localApi.handle('GET','calendar?from='+month+'01&to='+month+'28');
        return res.payload.items.filter(i=>i.title==='Turno de prueba').map(i=>i.date).sort();
      },from.slice(0,8));
      assert.equal((await dates())[1],to);
      await p.goto(base + '/#/historial');
      await p.locator('#undoBtn').click();
      await p.getByRole('button',{name:'Sí, deshacer'}).click();
      await p.getByText(/Deshecho:/).first().waitFor();
      assert.equal((await dates())[1],from);
    } finally { await p.close(); }
  }
});

test('modo servidor sube, descarga y elimina adjuntos de una nota', async () => {
  serverDataDir = mkdtempSync(join(tmpdir(), 'gv-agenda-browser-'));
  const port = await availableLoopbackPort();
  serverBase = `http://127.0.0.1:${port}`;
  serverChild = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      KAIROS_PORT: String(port),
      KAIROS_DATA_DIR: join(serverDataDir, 'data'),
      KAIROS_RUNTIME_DIR: join(serverDataDir, 'runtime'),
      KAIROS_HOST: '127.0.0.1',
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`${serverBase}/api/health`);
      if (response.ok) { ready = true; break; }
    } catch { /* el proceso todavía está iniciando */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  assert.equal(ready, true, 'GV Agenda debe iniciar en modo servidor');

  const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'allow' });
  const serverPage = await context.newPage();
  await serverPage.goto(`${serverBase}/#/notas`);
  await serverPage.waitForFunction(() => document.body.dataset.mode === 'server');
  await serverPage.getByRole('button', { name: 'Nueva nota' }).click();
  await serverPage.locator('textarea[name="body"]').fill('Nota con archivo del servidor');
  await serverPage.locator('input[type="file"]').setInputFiles({
    name: 'respaldo.7z', mimeType: 'application/x-7z-compressed', buffer: Buffer.from('contenido servidor'),
  });
  await serverPage.getByRole('button', { name: 'Guardar nota' }).click();
  const note = serverPage.locator('.rows .row-card').filter({ hasText: 'Nota con archivo del servidor' });
  await note.waitFor();
  await note.click();
  const attachment = serverPage.locator('.attach-item').filter({ hasText: 'respaldo.7z' });
  await attachment.waitFor();
  const [download] = await Promise.all([
    serverPage.waitForEvent('download'),
    attachment.locator('a.attach-chip').click(),
  ]);
  assert.equal(download.suggestedFilename(), 'respaldo.7z');
  await serverPage.locator('.attach-delete[aria-label="Eliminar respaldo.7z"]').click();
  await serverPage.locator('.modal-overlay:last-child .btn-danger').click();
  await attachment.waitFor({ state: 'detached' });
  await context.close();
});
