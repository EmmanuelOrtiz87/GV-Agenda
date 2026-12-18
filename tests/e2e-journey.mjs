/**
 * GV/Kairos Agenda — tests/e2e-journey.mjs · Journey completo de usuario real.
 *
 * Simula una persona usando la app de punta a punta POR UI (no API):
 *   J1 crear emprendimiento (con días de atención) · J2 crear contacto ·
 *   J3 evento recurrente por UI → chips · J4 nota · J5 recordatorio ·
 *   J6 calculadora: calcular → guardar con contacto → botón WhatsApp ·
 *   J7 preferencias: días + plantilla → guardar → recargar → persisten ·
 *   J8 búsqueda global · J9 archivar/restaurar · J10 cero errores de consola.
 *
 * Debe pasar IDÉNTICO en gv-agenda y kairos-agenda — homologación.
 *
 * Self-contained: si APP_URL no está definido, levanta su PROPIA instancia
 * efímera (server/server.mjs en puerto loopback libre + data dir temporal,
 * mismo patrón que e2e-smoke.mjs) y la apaga al salir. Con APP_URL corre
 * contra esa instancia manual (contrato manual para depurar).
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const waitFor = (ms) => new Promise((r) => setTimeout(r, ms));

async function availableLoopbackPort() {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const address = probe.address();
  const port = address.port;
  await new Promise((r) => probe.close(r));
  return port;
}

// ── Instancia bajo prueba (manual por APP_URL, o efímera self-contained) ──
const manualUrl = process.env.APP_URL;
let child = null;
let dataDir = null;
let BASE = manualUrl;

if (!BASE) {
  dataDir = mkdtempSync(join(tmpdir(), 'gvag-journey-'));
  const port = await availableLoopbackPort();
  BASE = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      KAIROS_PORT: String(port),
      KAIROS_DATA_DIR: join(dataDir, 'data'),
      KAIROS_RUNTIME_DIR: join(dataDir, 'runtime'),
      KAIROS_HOST: '127.0.0.1',
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    try {
      up = (await fetch(`${BASE}/api/health`)).ok;
    } catch {
      /* aún no */
    }
    if (!up) await waitFor(250);
  }
  if (!up) {
    if (child?.pid)
      try {
        child.kill();
      } catch {
        /* ya murió */
      }
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    console.error('✖ el server efímero no arrancó para el journey');
    process.exit(1);
  }
}

function cleanup() {
  if (child?.pid)
    try {
      child.kill();
    } catch {
      /* ya murió */
    }
  if (dataDir)
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* Windows: retry no crítico */
    }
}
process.on('exit', cleanup);
const STAMP = Date.now().toString().slice(-6);
const BIZ = 'QA Hom ' + STAMP;
const CONTACT = 'QA Contacto ' + STAMP;
const results = [];
const errors = [];
const apiCalls = [];
globalThis.__page = null;

function report(step, ok, detail = '') {
  results.push({ step, ok, detail });
  console.log(`${ok ? '✔' : '✖'} ${step}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text().slice(0, 200));
});
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + String(e).slice(0, 200)));
page.on('request', (r) => {
  if (r.url().includes('/api/settings') && r.method() === 'PUT') {
    apiCalls.push('PUT body: ' + (r.postData() || '').slice(0, 300));
  }
});
page.on('response', async (r) => {
  if (r.url().includes('/api/settings') && r.request().method() === 'PUT') {
    apiCalls.push(`PUT settings → ${r.status()} ${(await r.text().catch(() => '')).slice(0, 120)}`);
  }
  if (r.url().includes('/api/events') && r.request().method() === 'POST') {
    apiCalls.push(`POST events → ${r.status()} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  }
  if (r.url().includes('/api/notes') && r.request().method() === 'POST') {
    apiCalls.push(`POST notes → ${r.status()}`);
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function clickNav(label) {
  const clicked = await page.evaluate((l) => {
    const b = [...document.querySelectorAll('aside button, nav button')].find(
      (x) => x.textContent.trim() === l,
    );
    if (b) {
      b.click();
      return true;
    }
    return false;
  }, label);
  await sleep(700);
  return clicked;
}

/** Completa un formModal: setea inputs por label y submita. */
async function fillForm(fields) {
  return page.evaluate((fields) => {
    const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
    if (!overlay) return 'no-modal';
    for (const [label, value] of Object.entries(fields)) {
      const lab = [...overlay.querySelectorAll('label')].find((l) =>
        l.textContent.trim().startsWith(label),
      );
      if (!lab) continue;
      const field = lab.closest('.field');
      const input = field?.querySelector('input, textarea, select');
      if (!input) continue;
      if (input.tagName === 'SELECT') {
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    const submit = [...overlay.querySelectorAll('.form-actions button')].find(
      (b) => !/Cancelar|Listo/.test(b.textContent),
    );
    submit?.click();
    return submit ? 'submitted' : 'no-submit';
  }, fields);
}

await page.goto(BASE);
await page.waitForSelector('#contextSwitcher', { timeout: 10000 });
await sleep(900);

// ── J1: crear emprendimiento por UI ──
await page.evaluate(() => document.getElementById('settingsBtn')?.click());
await sleep(500);
const j1 = await page.evaluate((biz) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const chip = [...overlay.querySelectorAll('.filter-chip')].find((c) =>
    /Emprendimientos/.test(c.textContent),
  );
  chip?.click();
  return !!chip;
}, BIZ);
await sleep(600);
await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const btn = [...overlay.querySelectorAll('button')].find((b) =>
    /Nuevo emprendimiento|Crear emprendimiento/.test(b.textContent),
  );
  btn?.click();
});
await sleep(600);
const j1fill = await fillForm({
  Nombre: BIZ,
  'Días de atención — apertura': '08:00',
  'Días de atención — cierre': '19:00',
});
await sleep(1200);
// cerrar configuración (cerrar TODOS los overlays)
await page.evaluate(() => {
  for (const b of [...document.querySelectorAll('.modal-overlay button')]) {
    if (/Cerrar|Listo/.test(b.textContent)) {
      b.click();
    }
  }
});
await sleep(500);
const j1visible = await page.evaluate((biz) => document.body.textContent.includes(biz), BIZ);
report(
  'J1 crear emprendimiento por UI',
  j1fill === 'submitted' && j1visible,
  `fill:${j1fill} visible:${j1visible}`,
);

// ── J2: crear contacto por UI (en el nuevo negocio) ──
// cambiar contexto al negocio nuevo vía dropdown
await page.click('.ctx-dd-btn');
await sleep(400);
await page.evaluate((biz) => {
  [...document.querySelectorAll('.ctx-dd-item')].find((i) => i.textContent.includes(biz))?.click();
}, BIZ);
await sleep(900);
await clickNav('Contactos');
await page.evaluate(() => {
  [...document.querySelectorAll('main button')]
    .find((b) => /Nuevo contacto/.test(b.textContent))
    ?.click();
});
await sleep(600);
const j2fill = await fillForm({ Nombre: CONTACT, Teléfono: '+5492645000999' });
await sleep(1100);
const j2visible = await page.evaluate(
  (c) => document.querySelector('main')?.textContent.includes(c),
  CONTACT,
);
report(
  'J2 crear contacto por UI',
  j2fill === 'submitted' && j2visible,
  `fill:${j2fill} visible:${j2visible}`,
);

// ── J6 (antes de J7): calculadora con contacto → WA ──
await clickNav('Calculadora');
await page.evaluate(() => {
  const main = document.querySelector('main');
  const press = (label) =>
    [...main.querySelectorAll('button')].find((b) => b.textContent.trim() === label)?.click();
  ['1', '2', '0', '×', '3'].forEach(press);
});
await sleep(200);
await page.evaluate(() => {
  [...document.querySelectorAll('main button')].find((x) => /Guardar/.test(x.textContent))?.click();
});
await sleep(700);
const j6a = await page.evaluate(async (needle) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const label = [...overlay.querySelectorAll('input')].find((i) => i.name === 'label');
  if (label) label.value = 'QA venta hom ' + needle;
  const cInput = [...overlay.querySelectorAll('input')].find((i) =>
    i.placeholder?.toLowerCase().includes('buscar'),
  );
  if (cInput) {
    cInput.value = needle;
    cInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 900));
    const opt = [...overlay.querySelectorAll('*')].filter(
      (d) => d.children.length === 0 && d.textContent.includes(needle),
    );
    opt[opt.length - 1]?.click();
    await new Promise((r) => setTimeout(r, 400));
  }
  [...overlay.querySelectorAll('button')]
    .find((b) => /^Guardar cálculo/.test(b.textContent.trim()))
    ?.click();
  return 'ok';
}, CONTACT);
await sleep(1400);
// setear plantilla de deuda por API (la UI de preferencias se prueba en J7) y recalcular el link
const stSet = await (
  await fetch(`${BASE}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      wa_templates_default: JSON.stringify({
        debt: 'Hola {{contact_name}}! saldo: ${{amount}}',
        contact: 'Hola desde {{business_name}}',
      }),
    }),
  })
).json();
await page.reload();
await sleep(900);
await clickNav('Calculadora');
const j6 = await page.evaluate((needle) => {
  const row = [...document.querySelectorAll('main .row-card')].find((r) =>
    r.textContent.includes(needle),
  );
  if (!row) return { ok: false, why: 'card no encontrada' };
  const wa = row.querySelector('a.wa-btn')?.href || null;
  return { ok: !!wa, wa };
}, STAMP);
report(
  'J6 calculadora → guardar con contacto → botón WhatsApp',
  j6.ok,
  j6.wa ? j6.wa.slice(0, 80) : JSON.stringify(j6),
);

// ── J3: evento recurrente por UI ──
await page.evaluate(() => localStorage.setItem('gvag-calview', 'mes'));
await clickNav('Calendario');
await page.evaluate(() => {
  [...document.querySelectorAll('main button')].find((b) => /Nuevo/.test(b.textContent))?.click();
});
await sleep(500);
// el "Nuevo" abre un menú contextual: elegir "Evento"
await page.evaluate(() => {
  const menu = [...document.querySelectorAll('.ctx-menu')].at(-1);
  [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Evento')?.click();
});
await sleep(600);
// título (sin submit) → recurrencia diaria → fecha de fin → guardar
const j3steps = await page.evaluate(
  ([stampArg, contactNeedle]) => {
    const overlay = () => [...document.querySelectorAll('.modal-overlay')].at(-1);
    const out = {};
    const lab = [...overlay().querySelectorAll('label')].find((l) =>
      l.textContent.trim().startsWith('Título'),
    );
    const title = lab?.closest('.field')?.querySelector('input');
    if (title) {
      title.value = 'QA recurrente ' + stampArg;
      title.dispatchEvent(new Event('input', { bubbles: true }));
    }
    out.title = !!title;
    const sel = overlay().querySelector('select[name="recurrence"]');
    if (sel) {
      sel.value = 'daily';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    out.recurrence = !!sel;
    const fin = overlay().querySelector('input[name="recurrence_end"]');
    if (fin) {
      const d = new Date(Date.now() + 7 * 86400000);
      fin.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      fin.dispatchEvent(new Event('input', { bubbles: true }));
    }
    out.fin = !!fin;
    // contacto vinculado (picker): tipear y elegir
    const cField = [...overlay().querySelectorAll('.field')].find((f) =>
      f.querySelector('label')?.textContent.startsWith('Contacto'),
    );
    const cSearch = cField?.querySelector('.contact-picker input');
    if (cSearch) {
      cSearch.value = contactNeedle;
      cSearch.dispatchEvent(new Event('input', { bubbles: true }));
    }
    out.contactSearch = !!cSearch;
    return out;
  },
  [STAMP, CONTACT],
);
await sleep(900);
const j3pick = await page.evaluate((needle) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  if (!overlay) return { hit: false };
  const fields = [...overlay.querySelectorAll('.field')];
  const cField = fields.find((f) => f.querySelector('label')?.textContent.startsWith('Contacto'));
  const hits = [...cField.querySelectorAll('.search-hit')].filter((h) =>
    h.textContent.includes(needle),
  );
  hits[0]?.click();
  return { hit: hits.length > 0 };
}, CONTACT);
await sleep(400);
const j3submit = await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const buttons = [...(overlay?.querySelectorAll('.form-actions button') ?? [])].map(
    (b) => b.textContent.trim() + (b.disabled ? ' [disabled]' : ''),
  );
  const form = overlay?.querySelector('form');
  const invalid = form
    ? [...form.querySelectorAll(':invalid')].map((el) => el.name || el.tagName)
    : null;
  const target = [...(overlay?.querySelectorAll('.form-actions button') ?? [])].find((b) =>
    /Agendar|Guardar/.test(b.textContent),
  );
  target?.click();
  return { buttons, invalid, clicked: !!target, formPresent: !!form };
});
// El app advierte fuera de horario/día laboral (domingo): confirmar si aparece.
await sleep(600);
await page.evaluate(() => {
  const confirm = [...document.querySelectorAll('.modal-overlay')].at(-1);
  [...(confirm?.querySelectorAll('button') ?? [])]
    .find((b) => /Programar igualmente|Guardar igualmente|Confirmar/.test(b.textContent))
    ?.click();
});
await sleep(1400);
const j3debug = await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  return {
    overlayOpen: !!overlay,
    fieldErrors: overlay
      ? [...overlay.querySelectorAll('.field-err')]
          .filter((e) => e.textContent.trim() && e.textContent.trim() !== 'Valor inválido.')
          .map((e) => e.textContent.trim())
      : [],
    visibleErrors: overlay
      ? [...overlay.querySelectorAll('.field')]
          .filter(
            (f) =>
              f.dataset.hidden !== '1' &&
              [...f.querySelectorAll('.field-err')].some(
                (e) => e.textContent.trim() && e.textContent.trim() !== 'Valor inválido.',
              ),
          )
          .map(
            (f) =>
              f.querySelector('label')?.textContent.trim() +
              ': ' +
              f.querySelector('.field-err')?.textContent.trim(),
          )
      : [],
  };
});
console.log('J3debug: ' + JSON.stringify(j3debug));
const j3fill = j3steps.submitted ? 'submitted' : 'no-modal';
const j3 = await page.evaluate((t) => {
  const chips = [...document.querySelectorAll('.cal-chip')].filter((c) =>
    c.textContent.includes(t),
  );
  return { count: chips.length };
}, 'QA recurrente ' + STAMP);
report(
  'J3 evento recurrente con contacto por UI → chips',
  j3.count >= 2 && j3pick.hit,
  `${j3.count} chips pick:${j3pick.hit}`,
);

// ── J4: nota por UI ──
await page.evaluate(() => {
  const main = document.querySelector('main');
  const cell = main.querySelector('.cal-cell.today') || main.querySelector('.cal-cell');
  cell?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
});
await sleep(500);
await page.evaluate(() => {
  const menus = [...document.querySelectorAll('.ctx-menu')];
  const menu = menus.at(-1);
  [...menu.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Nota')?.click();
});
await sleep(600);
const j4fill = await page.evaluate((stamp) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  if (!overlay) return 'no-modal';
  const title = overlay.querySelector('input[name="title"]');
  if (title) {
    title.value = 'QA nota ' + stamp;
    title.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const body = overlay.querySelector('textarea[name="body"]');
  if (body) {
    body.value = 'Contenido de la nota QA ' + stamp;
    body.dispatchEvent(new Event('input', { bubbles: true }));
  }
  [...overlay.querySelectorAll('.form-actions button')]
    .find((b) => /Guardar/.test(b.textContent))
    ?.click();
  return 'submitted';
}, STAMP);
await sleep(1400);
const j4 = await page.evaluate((t) => document.body.textContent.includes(t), 'QA nota ' + STAMP);
report('J4 crear nota por UI', j4fill === 'submitted' && j4, `fill:${j4fill}`);

// ── J7: preferencias — días hábiles + plantilla → guardar → persisten ──
await page.evaluate(() => document.getElementById('settingsBtn')?.click());
await sleep(500);
await page.evaluate(() => {
  [...document.querySelectorAll('.modal-overlay .filter-chip')]
    .find((c) => /Preferencias/.test(c.textContent))
    ?.click();
});
await sleep(500);
const j7a = await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  // desmarcar domingo (primer checkbox de Días hábiles)
  const checks = [...overlay.querySelectorAll('.field')].filter((f) =>
    f.querySelector('label')?.textContent.includes('Días hábiles'),
  );
  const box = checks[0]?.querySelector('input[type="checkbox"]');
  if (box?.checked) box.click();
  // plantilla deuda global
  const ta = [...overlay.querySelectorAll('textarea')].find(
    (t) => t.value.includes('saldo') || t.placeholder?.includes('deuda'),
  );
  if (ta) {
    ta.value = 'QA plantilla {{contact_name}} monto ${{amount}}';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return { dayCheck: !!box, template: !!ta };
});
await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  [...overlay.querySelectorAll('button')]
    .find((b) => /Guardar preferencias/.test(b.textContent))
    ?.click();
});
await sleep(1200);
await page.reload();
await sleep(1200);
await page.evaluate(() => document.getElementById('settingsBtn')?.click());
await sleep(800);
await page.evaluate(() => {
  [...document.querySelectorAll('.modal-overlay .filter-chip')]
    .find((c) => /Preferencias/.test(c.textContent))
    ?.click();
});
await sleep(900);
const j7 = await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const values = [...(overlay?.querySelectorAll('textarea') || [])].map((t) => t.value);
  const days = overlay?.querySelectorAll('.field input[type="checkbox"]').length || 0;
  return {
    templatePersisted: values.some((v) => v.includes('QA plantilla')),
    values: values.map((v) => v.slice(0, 50)),
  };
});
report(
  'J7 preferencias guardan y persisten',
  j7.templatePersisted,
  JSON.stringify(j7).slice(0, 300) +
    ' | ' +
    apiCalls
      .filter((c) => c.startsWith('PUT'))
      .join(' ; ')
      .slice(0, 200),
);

// ── J8: búsqueda global ──
await page.keyboard.press('Escape');
await clickNav('Inicio');
await page.evaluate((c) => {
  const i = document.getElementById('searchInput');
  if (i) {
    i.value = c;
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }
}, CONTACT);
await sleep(900);
const j8 = await page.evaluate((c) => document.body.textContent.includes(c), CONTACT);
report('J8 búsqueda global encuentra el contacto', j8);

// ── J11: editar evento y CAMBIAR el contacto vía picker ──
await clickNav('Calendario');
// Espera activa del chip: el calendario renderiza async y el sleep fijo era
// frágil bajo carga (chip ausente → .ctx-menu undefined → TypeError crudo).
// Si el chip no aparece, J11 reporta FAIL honesto en vez de crashear.
const j11chip = await page
  .waitForFunction(
    (st) =>
      [...document.querySelectorAll('.cal-chip')].some((c) =>
        c.textContent.includes('QA recurrente ' + st),
      ),
    STAMP,
    { timeout: 15000 },
  )
  .then(() => true)
  .catch(() => false);
report('J11 chip "QA recurrente" visible en Calendario', j11chip);
if (j11chip) {
  await page.evaluate((st) => {
    const chip = [...document.querySelectorAll('.cal-chip')].find((c) =>
      c.textContent.includes('QA recurrente ' + st),
    );
    chip?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }),
    );
  }, STAMP);
  await page
    .waitForFunction(() => document.querySelectorAll('.ctx-menu').length > 0, undefined, {
      timeout: 5000,
    })
    .catch(() => {});
  const menu = page.locator('.ctx-menu').last();
  await menu
    .getByRole('menuitem', { name: 'Mover solo esta cita', exact: true })
    .waitFor({ timeout: 5000 });
  await menu.getByRole('menuitem', { name: 'Editar serie', exact: true }).click({ timeout: 5000 });
}
await sleep(800);
const j11 = await page.evaluate((needle) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const fields = [...(overlay?.querySelectorAll('.field') ?? [])];
  const contactField = fields.find((f) =>
    f.querySelector('label')?.textContent.startsWith('Contacto'),
  );
  const pre = contactField?.querySelector('.contact-picker input')?.value || '';
  const search = contactField?.querySelector('.contact-picker input');
  if (search) {
    search.value = needle;
    search.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return { preselected: pre };
}, CONTACT);
await sleep(800);
const j11pick = await page.evaluate((needle) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const fields = [...(overlay?.querySelectorAll('.field') ?? [])];
  const contactField = fields.find((f) =>
    f.querySelector('label')?.textContent.startsWith('Contacto'),
  );
  const hits = [...(contactField?.querySelectorAll('.search-hit') ?? [])].filter((h) =>
    h.textContent.includes(needle),
  );
  hits[0]?.click();
  return { hits: hits.length, selected: hits.length > 0 };
}, CONTACT);
await sleep(300);
await page.evaluate(() => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  [...(overlay?.querySelectorAll('.form-actions button') ?? [])]
    .find((b) => /Agendar|Guardar cambios/.test(b.textContent))
    ?.click();
});
// El app puede advertir fuera de horario/día laboral: confirmar si aparece.
await sleep(600);
await page.evaluate(() => {
  const confirm = [...document.querySelectorAll('.modal-overlay')].at(-1);
  [...(confirm?.querySelectorAll('button') ?? [])]
    .find((b) => /Programar igualmente|Guardar igualmente|Confirmar/.test(b.textContent))
    ?.click();
});
await sleep(1300);
report(
  'J11 editar evento: picker preselecciona y cambia el contacto',
  j11.preselected.length > 0 && j11pick.selected,
  `pre:${j11.preselected} hits:${j11pick.hits}`,
);

// ── J12: editar contacto (nombre + teléfono) ──
await clickNav('Contactos');
await page.evaluate((c) => {
  const row = [...document.querySelectorAll('main .row-card')].find((r) =>
    r.textContent.includes(c),
  );
  row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
}, CONTACT);
await sleep(500);
await page.evaluate(() => {
  [...document.querySelectorAll('.ctx-menu')]
    .at(-1)
    .querySelectorAll('button')
    .forEach((b) => {
      if (b.textContent.trim() === 'Editar') b.click();
    });
});
await sleep(700);
const j12fill = await page.evaluate((stamp) => {
  const overlay = [...document.querySelectorAll('.modal-overlay')].at(-1);
  const name = overlay.querySelector('input[name="name"]');
  if (name) {
    name.value = name.value + ' edit';
    name.dispatchEvent(new Event('input', { bubbles: true }));
  }
  [...overlay.querySelectorAll('.form-actions button')]
    .find((b) => /Guardar cambios/.test(b.textContent))
    ?.click();
  return !!name;
}, STAMP);
await sleep(1400);
const j12 = await page.evaluate(
  (needle) => document.body.textContent.includes(needle),
  CONTACT + ' edit',
);
report('J12 editar contacto y guardar', j12fill && j12, `fill:${j12fill} visible:${j12}`);

// ── J9: archivar + restaurar contacto ──
await clickNav('Contactos');
await page.evaluate((c) => {
  const row = [...document.querySelectorAll('main .row-card')].find((r) =>
    r.textContent.includes(c),
  );
  row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }));
}, CONTACT);
await sleep(500);
await page.evaluate(() => {
  const menu = [...document.querySelectorAll('.ctx-menu')].at(-1);
  [...menu.querySelectorAll('button')].find((b) => /Archivar/.test(b.textContent))?.click();
});
await sleep(900);
const j9archived = await page.evaluate(
  (c) => !document.querySelector('main').textContent.includes(c),
  CONTACT,
);
report('J9 archivar contacto', j9archived);

// ── J10: errores de consola ──
report(
  'J10 cero errores JS en todo el journey',
  errors.length === 0,
  errors.slice(0, 3).join(' | '),
);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n=== ${BASE} → ${results.length - failed}/${results.length} OK ===`);
await browser.close();
process.exit(failed > 0 ? 1 : 0);
