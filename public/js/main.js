/**
 * GV Agenda — main.js · Boot, hash-router, switcher de contexto de marca,
 * navegación (sidebar/bottom-nav), búsqueda global, temas y preferencias.
 * Tema/idioma usan las claves globales del stack (`gv-cc-theme`/`gv-cc-lang`,
 * compartidas con las demás apps nativas) con fallback a las legacy `gvag-*`.
 */
import { el, clear, ico, toast, openModal, confirmDialog, entityBadge, contextMenu, businessAvatarEl } from './ui.js';
import { formModal } from './forms.js';
import { t, getLang, setLang, LANGS } from './i18n.js';
import {
  api, state, subscribe, setContext, loadBootstrap, loadPendings,
  businessByKey, contextBusiness, withActor, todayISO, canManage,
} from './store.js';
import { openDetail } from './views/entity-forms.js';
import { openBusinessManager, renderBusinessManagerInto } from './views/businesses.js';
import { exportDialog, importDialog } from './views/data-transfer.js';
import { dashboardPage } from './views/dashboard.js';
import { calendarPage } from './views/calendar.js';
import { contactsPage } from './views/contacts.js';
import { notesPage } from './views/notes.js';
import { remindersPage } from './views/reminders.js';
import { calculatorPage } from './views/calculator.js';
import { historyPage } from './views/history.js';

const view = document.getElementById('view');
document.documentElement.lang = getLang();
const sidenav = document.getElementById('sidenav');
const bottomnav = document.getElementById('bottomnav');

const ROUTES = [
  { hash: 'general', label: 'Inicio', icon: 'dashboard', render: dashboardPage },
  { hash: 'calendario', label: 'Calendario', icon: 'calendar', render: calendarPage },
  { hash: 'contactos', label: 'Contactos', icon: 'contacts', render: contactsPage },
  { hash: 'notas', label: 'Notas', icon: 'note', render: notesPage },
  { hash: 'recordatorios', label: 'Recordatorios', icon: 'bell', render: remindersPage, badge: () => state.pendings?.total || 0 },
  { hash: 'calculadora', label: 'Calculadora', icon: 'calc', render: calculatorPage },
  { hash: 'historial', label: 'Historial', icon: 'history', render: historyPage },
];

function currentHash() {
  return (location.hash || '#/general').replace(/^#\//, '') || 'general';
}

function currentRoute() {
  const route = ROUTES.find((r) => r.hash === currentHash()) || ROUTES[0];
  if (route.hash === 'historial' && !canManage()) return ROUTES[0]; // D-25
  return route;
}

// ── Render de navegación ─────────────────────────────────────────────────────

function renderNav() {
  const route = currentRoute();
  const pending = state.pendings?.total || 0;
  const routes = ROUTES.filter((r) => r.hash !== 'historial' || canManage());
  const mobileRoutes = routes.filter((r) => ['general', 'calendario', 'contactos', 'recordatorios'].includes(r.hash));
  const moreRoutes = routes.filter((r) => !mobileRoutes.includes(r));
  clear(sidenav);
  sidenav.append(el('div', { class: 'sidenav-label' }, t('Agenda')));
  for (const r of routes) {
    sidenav.append(el('button', {
      class: `nav-item${route.hash === r.hash ? ' active' : ''}`,
      onclick: () => { location.hash = `#/${r.hash}`; },
    }, ico(r.icon), t(r.label),
      r.badge?.() ? el('span', { class: 'count' }, String(r.badge())) : null));
  }
  sidenav.append(
    el('div', { class: 'sidenav-label' }, t('Emprendimientos')),
    ...state.businesses.map((b) => el('button', {
      class: `nav-item${state.context === b.key ? ' active' : ''}`,
      onclick: () => setContextAndGo(b.key, 'dashboard'),
    }, businessAvatarEl(b, 19), b.name)),
    el('button', {
      class: `nav-item${state.context === 'general' ? ' active' : ''}`,
      onclick: () => setContextAndGo('general', 'dashboard'),
    }, el('img', { src: '/assets/brand/gv/favicon.svg', alt: '', style: { width: '19px', height: '19px' } }), t('Vista general')),
  );

  clear(bottomnav);
  for (const r of mobileRoutes) {
    bottomnav.append(el('button', {
      class: `nav-item${route.hash === r.hash ? ' active' : ''}`,
      onclick: () => { location.hash = `#/${r.hash}`; },
    }, ico(r.icon), t(r.label),
      r.badge?.() ? el('span', { class: 'count' }, String(r.badge())) : null));
  }
  bottomnav.append(el('button', {
    class: `nav-item nav-more${moreRoutes.some((r) => r.hash === route.hash) ? ' active' : ''}`,
    'aria-haspopup': 'menu',
    onclick: (event) => {
      const rect = event.currentTarget.getBoundingClientRect();
      contextMenu(rect.left + rect.width / 2, rect.top - 8,
        moreRoutes.map((r) => ({
          label: t(r.label),
          icon: r.icon,
          action: () => { location.hash = `#/${r.hash}`; },
        })));
    },
  }, ico('dots'), 'Más'));
}

async function renderRoute() {
  const route = currentRoute();
  renderNav();
  clear(view);
  view.classList.remove('view-enter');
  void view.offsetWidth; // reinicia la animación
  view.classList.add('view-enter');
  view.append(el('div', { class: 'skeleton' }), el('div', { class: 'skeleton', style: { minHeight: '120px' } }));
  try {
    view.replaceChildren();
    await route.render(view);
  } catch (err) {
    console.error(err);
    view.replaceChildren(el('div', { class: 'empty card' }, el('p', {}, 'No se pudo cargar esta sección. ', err.message || '')));
  }
  renderNav(); // refresca badges tras cargar datos
}

export async function setContextAndGo(bizKey, target = 'dashboard') {
  setContext(bizKey);
  const wanted = `#/${target === 'dashboard' ? 'general' : target}`;
  if (location.hash !== wanted) location.hash = wanted;
  else renderRoute();
  toastContext(bizKey);
}

function toastContext(key) {
  if (key === 'general') { toast('Vista General: los emprendimientos juntos', 'info'); return; }
  const b = businessByKey(key);
  if (b) toast(`Trabajando en ${b.name}`, 'info', 1800);
}

// ── Switcher de contexto (topbar) ────────────────────────────────────────────

// ── Switcher de contexto (topbar): dropdown con logo + nombre ────────────────

function renderContextSwitcher() {
  const host = document.getElementById('contextSwitcher');
  clear(host);
  const current = state.context === 'general' ? null : businessByKey(state.context);

  const btn = el('button', {
    class: 'ctx-dd-btn',
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    title: 'Cambiar de emprendimiento',
  });
  if (current) btn.append(businessAvatarEl(current, 24));
  else btn.append(el('img', { src: '/assets/brand/gv/gv-icon-official-transparent.png', alt: '', style: { width: '24px', height: '24px', borderRadius: '50%', boxShadow: '0 0 0 1px var(--k-line-strong)' } }));
  btn.append(
    el('span', { class: 'ctx-dd-label' }, current ? current.name : 'General'),
    ico('chevD', 'ico ctx-dd-chev'),
  );

  const panel = el('div', { class: 'ctx-dd-panel', role: 'menu' });
  const onDoc = (e) => { if (!panel.contains(e.target) && !btn.contains(e.target)) closePanel(); };
  const onKey = (e) => { if (e.key === 'Escape') closePanel(); };
  function closePanel() {
    panel.remove();
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('click', onDoc);
    document.removeEventListener('keydown', onKey);
  }
  function openPanel() {
    clear(panel);
    const item = (key, node, label, sub, isActive, action) => el('button', {
      class: `ctx-dd-item${isActive ? ' active' : ''}`,
      role: 'menuitem',
      onclick: () => { closePanel(); action(); },
    }, node,
      el('span', { style: { flex: '1', minWidth: 0, textAlign: 'left' } },
        el('span', { class: 'ctx-dd-item-label' }, label),
        sub ? el('span', { class: 'ctx-dd-item-sub' }, sub) : null),
      isActive ? ico('check') : null);
    for (const b of state.businesses) {
      panel.append(item(b.key, businessAvatarEl(b, 28), b.name, b.tagline || '', state.context === b.key,
        () => setContextAndGo(b.key, 'dashboard')));
    }
    panel.append(item('general',
      el('img', { src: '/assets/brand/gv/gv-icon-official-transparent.png', alt: '', style: { width: '28px', height: '28px', borderRadius: '50%', boxShadow: '0 0 0 1px var(--k-line-strong)' } }),
      'Vista general', 'Todos los emprendimientos', state.context === 'general',
      () => setContextAndGo('general', 'dashboard')));
    panel.append(el('div', { class: 'ctx-dd-sep' }));
    panel.append(el('button', {
      class: 'ctx-dd-item',
      role: 'menuitem',
      onclick: () => { closePanel(); openBusinessManager({}); },
    }, ico('plus'), el('span', { class: 'ctx-dd-item-label' }, 'Gestionar emprendimientos…')));
    host.append(panel);
    btn.setAttribute('aria-expanded', 'true');
    setTimeout(() => {
      document.addEventListener('click', onDoc);
      document.addEventListener('keydown', onKey);
    }, 0);
  }
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (panel.isConnected) closePanel();
    else openPanel();
  });

  host.append(btn);
}

function renderOperatorChip() {
  const chip = document.getElementById('operatorChip');
  if (!chip) return;
  const generic = !state.settings.active_operator && !state.settings.operator_name;
  chip.replaceChildren(
    el('span', { class: 'op-avatar' }, state.operator.charAt(0).toUpperCase()),
    el('span', { class: 'op-name', style: generic ? { color: 'var(--k-ink-3)', fontStyle: 'italic' } : null }, state.operator),
  );
}

// ── Búsqueda global (RF-23/24) ───────────────────────────────────────────────

function setupSearch() {
  const input = document.getElementById('searchInput');
  const box = document.getElementById('searchbox');
  let pop = null;
  let debounce;
  let requestId = 0;

  const closePop = () => { pop?.remove(); pop = null; };
  document.addEventListener('click', (e) => { if (!box.contains(e.target)) closePop(); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); input.select(); }
    if (e.key === 'Escape') { closePop(); input.blur(); }
  });

  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(runSearch, 200);
  });
  input.addEventListener('focus', () => { if (input.value.trim().length >= 2) runSearch(); });

  async function runSearch() {
    const q = input.value.trim();
    closePop();
    if (q.length < 2) return;
    const request = ++requestId;
    const params = new URLSearchParams({ q });
    if (state.context !== 'general') params.set('business', state.context);
    const { items } = await api.get(`search?${params}`);
    if (request !== requestId || q !== input.value.trim()) return;
    pop = el('div', { class: 'search-pop', role: 'listbox' });
    if (!items.length) {
      pop.append(el('div', { class: 'search-empty' }, `Sin resultados para “${q}”`));
    }
    for (const hit of items.slice(0, 5)) pop.append(searchHit(hit, closePop));
    if (items.length) {
      pop.append(el('div', { class: 'search-pop-footer' },
        el('span', {}, `${items.length} resultado${items.length === 1 ? '' : 's'}`),
        el('button', {
          class: 'btn btn-ghost btn-sm',
          onclick: () => showSearchResults(q, items),
        }, 'Ver todos los resultados')));
    }
    box.append(pop);
  }

  function searchHit(hit, afterSelect) {
    const biz = businessByKey(hit.business_key);
    return el('button', {
      class: 'search-hit',
      onclick: () => {
        afterSelect();
        input.value = '';
        openDetail(hit.entity, { id: hit.id }, { onChanged: renderRoute });
      },
    },
      entityBadge(hit.entity),
      el('span', { style: { flex: 1, minWidth: 0 } },
        el('div', { class: 'hit-title' }, hit.title),
        el('div', { class: 'hit-sub' }, hit.subtitle || '')),
      hit.approximate ? el('span', { class: 'badge badge-biz' }, 'Aproximado') : null,
      biz ? el('span', { class: 'badge badge-biz' }, biz.name) : null);
  }

  function showSearchResults(q, items) {
    closePop();
    const results = el('div', { class: 'search-results' },
      el('p', { class: 'search-results-summary' }, `Resultados para “${q}” · ${items.length} resultado${items.length === 1 ? '' : 's'}`));
    const { close } = openModal({ title: `Resultados para “${q}”`, body: results, wide: true });
    for (const hit of items) results.append(searchHit(hit, close));
  }
}

// ── Tema (RF-32) ─────────────────────────────────────────────────────────────

/** Clave global del stack (gv-cc-theme) con fallback a la legacy gvag-theme. */
function storedTheme() {
  return localStorage.getItem('gv-cc-theme') || localStorage.getItem('gvag-theme') || 'dark';
}

function setupTheme() {
  const btn = document.getElementById('themeToggle');
  document.documentElement.dataset.theme = storedTheme();
  const apply = () => {
    const t = document.documentElement.dataset.theme;
    document.getElementById('themeIco').innerHTML = t === 'dark'
      ? '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/>'
      : '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0B1020' : '#EEF2F6');
  };
  btn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    // Clave global primero (homologación GV); la legacy se mantiene para
    // versiones viejas del SW/instalaciones previas.
    localStorage.setItem('gv-cc-theme', next);
    localStorage.setItem('gvag-theme', next);
    apply();
  });
  // Sync con las demás apps del stack: mismas claves en el mismo origin
  // (command-center / sandbox sirven las apps bajo puertos distintos, pero si
  // conviven bajo un origin compartido el cambio se propaga en vivo).
  window.addEventListener('storage', (e) => {
    if (e.key === 'gv-cc-theme' && (e.newValue === 'dark' || e.newValue === 'light')) {
      document.documentElement.dataset.theme = e.newValue;
      apply();
    }
  });
  apply();
}

// ── Idioma (topbar, homologado al shell GV) ──────────────────────────────────

function setupLangBtn() {
  const btn = document.getElementById('langBtn');
  if (!btn) return;
  const current = getLang();
  btn.setAttribute('aria-label', (current === 'en' ? 'Language' : 'Idioma') + ' · ' + current.toUpperCase());
  btn.addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    contextMenu(rect.left, rect.bottom + 6, LANGS.map((l) => ({
      label: l.value === getLang() ? `${l.label} · ✓` : l.label,
      action: () => {
        if (l.value === getLang()) return;
        setLang(l.value);
        toast('Idioma actualizado — recargando…');
        setTimeout(() => location.reload(), 600);
      },
    })));
  });
}

// ── Panel de Configuración (RF-53..57) ──────────────────────────────────────

function setupSettings() {
  const btn = document.getElementById('settingsBtn');
  btn.addEventListener('click', () => openConfig());
  applyRoleGating();
}

/** D-25: visibilidad de controles según el rol del operador activo. */
function applyRoleGating() {
  const btn = document.getElementById('settingsBtn');
  if (btn) btn.style.display = canManage() ? '' : 'none';
}

const CONFIG_SECTIONS = [
  ['emprendimientos', 'Emprendimientos', 'tag'],
  ['operadores', 'Operadores', 'user'],
  ['preferencias', 'Preferencias', 'settings'],
  ['datos', 'Datos · backup', 'save'],
];

export async function openConfig(initialTab = 'emprendimientos') {
  const nav = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '16px' } });
  const content = el('div', {});
  const footer = el('div', { class: 'form-actions' });
  const { close } = openModal({
    title: 'Configuración',
    body: el('div', {}, nav, content),
    footer,
    wide: true,
  });
  footer.append(el('button', { class: 'btn btn-ghost', onclick: close }, 'Cerrar'));

  let current = initialTab;
  function renderTabs() {
    clear(nav);
    for (const [key, label, icon] of CONFIG_SECTIONS) {
      nav.append(el('button', {
        class: `filter-chip${current === key ? ' active' : ''}`,
        onclick: () => { current = key; renderTabs(); renderSection(); },
      }, ico(icon, 'ico'), ' ', label));
    }
  }

  function renderSection() {
    clear(content);
    if (current === 'emprendimientos') {
      content.append(el('p', { style: { fontSize: '12.5px', color: 'var(--k-ink-3)', margin: '0 0 6px' } },
        'Creá, editá o eliminá emprendimientos. Cada uno tiene su logo o emoji, color y datos aislados.'));
      renderBusinessManagerInto(content, { onChanged: () => {} });
    }
    if (current === 'operadores') renderOperadores(content);
    if (current === 'preferencias') renderPreferencias(content);
    if (current === 'datos') renderDatos(content);
  }

  function renderOperadores(host) {
    const settings = state.settings;
    const operators = state.operators;
    const active = settings.active_operator || '';

    const nameInput = el('input', { type: 'text', placeholder: 'Nombre del operador', style: { flex: '1', minWidth: '150px' } });
    const roleAdd = el('select', { style: { padding: '8px 10px', border: '1px solid var(--k-line-strong)', borderRadius: '10px', background: 'var(--k-surface-2)' } },
      el('option', { value: 'admin' }, 'Admin'),
      el('option', { value: 'empleado' }, 'Empleado'));
    const addRow = el('div', { class: 'operator-add-row' },
      nameInput, roleAdd,
      el('button', {
        class: 'btn',
        type: 'button',
        onclick: async () => {
          const name = nameInput.value.trim();
          if (!name) { toast('Escribí un nombre', 'warn'); return; }
          if (operators.some((o) => o.name.toLowerCase() === name.toLowerCase())) { toast('Ese operador ya existe', 'warn'); return; }
          const next = [...operators, { name, role: roleAdd.value }];
          const first = !operators.length;
          await api.put('settings', { operators: JSON.stringify(next), ...(first ? { active_operator: name } : {}) });
          await loadBootstrap();
          toast(first ? `"${name}" agregado y activo ✓` : `"${name}" agregado ✓`);
          renderSection();
        },
      }, ico('plus'), 'Agregar'));

    const list = el('div', { class: 'biz-manager-list' });
    if (!operators.length) {
      list.append(el('div', { class: 'alert-inline' }, ico('warn'),
        el('span', {}, 'No hay operadores cargados: todas las operaciones se firman como ', el('b', {}, 'Usuario'), ' (genérico, permisos de admin). No es bloqueante — cargá nombres para saber quién hizo cada movimiento.')));
    }
    for (const op of operators) {
      const isActive = op.name === active;
      const roleSel = el('select', {
        style: { padding: '4px 8px', border: '1px solid var(--k-line-strong)', borderRadius: '8px', background: 'var(--k-surface-2)', fontSize: '12px' },
        onchange: (e) => setOperatorRole(op.name, e.target.value),
      },
        el('option', { value: 'admin', selected: op.role === 'admin' }, 'Admin'),
        el('option', { value: 'empleado', selected: op.role === 'empleado' }, 'Empleado'));
      list.append(el('div', { class: 'biz-row' },
        el('span', { class: 'avatar', style: { '--av-c': 'var(--k-accent)', width: '36px', height: '36px' } }, op.name.charAt(0).toUpperCase()),
        el('div', { style: { flex: '1', minWidth: 0 } },
          el('div', { style: { fontWeight: 600, display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
            op.name,
            isActive ? el('span', { class: 'badge' }, el('span', { class: 'dot' }), 'activo') : null)),
        el('div', { class: 'row-actions', style: { alignItems: 'center' } },
          el('span', { style: { fontSize: '11px', color: 'var(--k-ink-3)' } }, 'Rol:'),
          roleSel,
          !isActive ? el('button', { class: 'btn btn-ghost btn-sm', onclick: () => setActiveOperator(op.name) }, ico('check'), 'Hacer activo') : null,
          el('button', {
            class: 'btn-icon',
            title: `Editar operador ${op.name}`,
            'aria-label': `Editar operador ${op.name}`,
            onclick: () => editOperator(op),
          }, ico('edit')),
          el('button', { class: 'btn-icon danger', title: 'Quitar operador', onclick: () => removeOperator(op.name) }, ico('trash'))),
      ));
    }

    async function editOperator(operator) {
      const editName = el('input', { name: 'name', value: operator.name, required: true });
      const editRole = el('select', { name: 'role' },
        el('option', { value: 'admin', selected: operator.role === 'admin' }, 'Admin'),
        el('option', { value: 'empleado', selected: operator.role === 'empleado' }, 'Empleado'));
      const footer = el('div', { class: 'form-actions' });
      const { close, box } = openModal({
        title: 'Editar operador',
        body: el('div', {},
          el('div', { class: 'field' }, el('label', {}, 'Nombre'), editName),
          el('div', { class: 'field' }, el('label', {}, 'Rol'), editRole)),
      });
      footer.append(
        el('button', { class: 'btn btn-ghost', onclick: close }, 'Cancelar'),
        el('button', {
          class: 'btn',
          onclick: async () => {
            const name = editName.value.trim();
            if (!name) { toast('Escribí un nombre', 'warn'); return; }
            if (operators.some((o) => o.name.toLowerCase() === name.toLowerCase() && o.name !== operator.name)) {
              toast('Ese operador ya existe', 'warn');
              return;
            }
            const next = operators.map((o) => o.name === operator.name ? { ...o, name, role: editRole.value } : o);
            await api.put('settings', {
              operators: JSON.stringify(next),
              ...(active === operator.name ? { active_operator: name } : {}),
            });
            await loadBootstrap();
            close();
            toast(`Operador actualizado: ${name}`);
            renderSection();
          },
        }, 'Guardar operador'),
      );
      box.append(footer);
    }

    async function setOperatorRole(name, role) {
      const next = operators.map((o) => (o.name === name ? { ...o, role } : o));
      await api.put('settings', { operators: JSON.stringify(next) });
      await loadBootstrap();
      toast(`${name} ahora es ${role}`);
      if (active === name && role === 'empleado') {
        // El operador activo perdió permisos de admin: fuera de la configuración.
        document.querySelector('.modal-overlay')?.remove();
        return;
      }
      renderSection();
    }
    async function setActiveOperator(name) {
      await api.put('settings', { active_operator: name });
      await loadBootstrap();
      toast(`Operador activo: ${name}`);
      renderTabs(); renderSection();
    }
    async function removeOperator(name) {
      const next = operators.filter((o) => o.name !== name);
      const patch = { operators: JSON.stringify(next) };
      if (active === name) patch.active_operator = next[0]?.name || '';
      await api.put('settings', patch);
      await loadBootstrap();
      toast(`"${name}" quitado`);
      renderSection();
    }

    host.append(
      el('p', { style: { fontSize: '12.5px', color: 'var(--k-ink-3)', margin: '0 0 6px' } },
        'Firman los cálculos y el Historial. ', el('b', {}, 'Admin'), ' administra todo; ', el('b', {}, 'Empleado'),
        ' opera notas, calendario, calculadora y contactos (sin eliminar contactos ni ver el Historial). El operador activo se muestra en la barra superior.'),
      addRow, list);
  }

  function renderPreferencias(host) {
    const wh = JSON.parse(state.settings.work_hours || '{"start":"09:00","end":"22:00","days":[1,2,3,4,5,6]}');
    const form = el('form', { novalidate: true });
    const start = el('input', { type: 'time', value: wh.start || '09:00' });
    const end = el('input', { type: 'time', value: wh.end || '22:00' });
    const wa = el('input', { type: 'text', value: state.settings.wa_default_message || '', placeholder: 'Ej: Hola! Te escribo por' });

    // Días hábiles (checkboxes Dom-Sáb) — se usa para avisos fuera de horario y
    // el sombreado de días no laborables en el calendario.
    const DAY_NAMES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const dayChecks = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '6px', marginBottom: '8px' } });
    for (let i = 0; i < 7; i++) {
      const checked = wh.days.includes(i);
      dayChecks.append(el('label', {
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          fontSize: '12px',
          cursor: 'pointer',
          padding: '4px 8px',
          border: '1px solid var(--k-line-strong)',
          borderRadius: '8px',
          background: 'var(--k-surface-2)'
        }
      },
        el('input', {
          type: 'checkbox',
          checked,
          onchange: (e) => {
            if (e.target.checked) {
              if (!wh.days.includes(i)) wh.days.push(i);
            } else {
              const idx = wh.days.indexOf(i);
              if (idx > -1) wh.days.splice(idx, 1);
            }
          }
        }),
        ' ' + DAY_NAMES[i]
      ));
    }

    // Plantillas de WhatsApp: globales (vista General) o por emprendimiento (contexto de marca).
    const biz = contextBusiness();
    const parseTpl = (raw) => { try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
    const tplDefault = { debt: '', contact: '', ...parseTpl(state.settings.wa_templates_default) };
    const tplBiz = biz ? { debt: '', contact: '', ...(parseTpl(state.settings.wa_templates)[biz.key] || {}) } : null;
    const debtTemplate = el('textarea', {
      value: biz ? (tplBiz.debt || ('Hola {{contact_name}}! me comunico por ' + biz.name + '. Tenés un saldo pendiente de: ${{amount}}.'))
                 : (tplDefault.debt || 'Hola {{contact_name}}! me comunico porque tenemos un saldo pendiente: ${{amount}}.'),
      placeholder: 'Plantilla para mensajes de deuda',
    });
    const contactTemplate = el('textarea', {
      value: biz ? (tplBiz.contact || 'Hola! nos contactamos desde ' + biz.name + '.')
                 : (tplDefault.contact || 'Hola! nos contactamos desde {{business_name}}.'),
      placeholder: 'Plantilla para contactos',
    });
    const templateSection = el('div', {},
      el('div', { class: 'field' }, el('label', {}, `Plantilla de deuda${biz ? ` — ${biz.name}` : ' (global)'}`), debtTemplate),
      el('div', { class: 'field' }, el('label', {}, `Plantilla de contacto${biz ? ` — ${biz.name}` : ' (global)'}`), contactTemplate),
      el('div', { style: { fontSize: '12px', color: 'var(--k-ink-3)', marginTop: '4px', marginBottom: '8px' } },
        'Variables: {{contact_name}}, {{amount}}, {{business_name}}. La de deuda se usa en el botón WhatsApp de cada cálculo guardado; la de contacto, en la lista de contactos.',
        biz ? ' Estas plantillas solo aplican dentro de este emprendimiento.' : ' Se usan si el emprendimiento no define las suyas.'),
    );

    // ── Notificaciones del navegador: estados default / granted / denied ──────
    const notifState = 'Notification' in window ? Notification.permission : 'unsupported';
    const notifBtn = el('button', { class: 'btn btn-ghost', type: 'button' });
    const paintNotif = (perm) => {
      notifBtn.replaceChildren(ico('bell'));
      if (perm === 'granted') {
        notifBtn.className = 'btn btn-active';
        notifBtn.append('Notificaciones activas ✓ — tocá para probar');
      } else if (perm === 'denied') {
        notifBtn.className = 'btn btn-danger';
        notifBtn.append('Permiso bloqueado — habilitalo en el navegador');
      } else if (perm === 'unsupported') {
        notifBtn.className = 'btn btn-ghost';
        notifBtn.append('No soportadas por este navegador');
      } else {
        notifBtn.className = 'btn btn-ghost';
        notifBtn.append('Activar notificaciones del navegador');
      }
    };
    paintNotif(notifState);
    notifBtn.addEventListener('click', async () => {
      if (!('Notification' in window)) return;
      if (Notification.permission === 'granted') {
        // Prueba real: el owner verifica que las notificaciones funcionan.
        try { new Notification('GV Agenda — prueba', { body: 'Las notificaciones están funcionando ✓' }); } catch { /* algunos navegadores exigen SW */ }
        toast('Notificación de prueba enviada ✓', 'ok');
        return;
      }
      const perm = await Notification.requestPermission();
      paintNotif(perm);
      toast(perm === 'granted' ? 'Notificaciones activadas ✓' : 'Permiso de notificaciones: ' + perm, perm === 'granted' ? 'ok' : 'warn');
    });
    const lang = el('select', { onchange: (e) => { setLang(e.target.value); toast('Idioma actualizado — recargando…'); setTimeout(() => location.reload(), 600); } },
      ...LANGS.map((l) => el('option', { value: l.value, selected: getLang() === l.value }, l.label)));
    // Puente WhatsApp (recordatorios por WhatsApp vía Twilio): config local,
    // gating honesto — sin credenciales completas el server no envía nada.
    let waCfg = {};
    try { waCfg = JSON.parse(state.settings.wa_bridge || '{}') || {}; } catch { /* config vieja corrupta: empieza de cero */ }
    const waBridgeEnabled = el('input', { type: 'checkbox', id: 'waBridgeEnabled' });
    waBridgeEnabled.checked = !!waCfg.enabled;
    const waSid = el('input', { type: 'text', value: waCfg.accountSid || '', placeholder: 'AC… (Account SID)' });
    const waToken = el('input', { type: 'password', value: waCfg.authToken || '', placeholder: 'Auth Token de Twilio' });
    const waFrom = el('input', { type: 'text', value: waCfg.from || '', placeholder: '+14155238886 (sandbox Twilio)' });
    const waTo = el('input', { type: 'text', value: waCfg.to || '', placeholder: '+54911… (tu celular)' });
    const waBridgeObj = () => ({
      enabled: waBridgeEnabled.checked,
      accountSid: waSid.value.trim(),
      authToken: waToken.value.trim(),
      from: waFrom.value.trim(),
      to: waTo.value.trim(),
    });
    const waTestBtn = el('button', {
      type: 'button',
      class: 'btn btn-ghost btn-sm',
      onclick: async () => {
        try {
          const out = await api.post('wa/test', { wa_bridge: waBridgeObj() });
          toast(`WhatsApp operativo ✓ (sid ${String(out.sid).slice(0, 10)}…)`, 'ok');
        } catch (err) {
          const detail = err?.payload?.detail || Object.values(err?.errors || {})[0] || err?.message || err;
          toast('Prueba WhatsApp falló: ' + detail, 'warn', 5000);
        }
      },
    }, ico('bell'), 'Probar envío');
    form.append(
      el('div', { class: 'field-row' },
        el('div', { class: 'field' }, el('label', {}, 'Horario laboral — inicio'), start),
        el('div', { class: 'field' }, el('label', {}, 'Horario laboral — fin'), end)),
      el('div', { class: 'field' }, el('label', {}, 'Días hábiles'), dayChecks),
      el('div', { class: 'field-row' },
        el('div', { class: 'field' }, el('label', {}, t('Idioma')), lang)),
      templateSection,
      el('div', { class: 'field' }, el('label', {}, 'Mensaje pre-cargado de WhatsApp (global)'), wa),
      el('div', { style: { fontSize: '12px', color: 'var(--k-ink-3)', margin: '-4px 0 8px' } },
        'Se usa al abrir WhatsApp sin mensaje específico (ficha del contacto, menú del calendario).'),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', margin: '4px 0 8px' } },
        notifBtn,
        el('span', { style: { fontSize: '12px', color: 'var(--k-ink-3)' } }, 'Avisos de recordatorios pendientes mientras la app está abierta.')),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', margin: '16px 0 10px' } },
        el('strong', {}, 'Recordatorios por WhatsApp'),
        el('label', { for: 'waBridgeEnabled', style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--k-ink-2)', cursor: 'pointer' } }, waBridgeEnabled, 'Activado')),
      el('div', { class: 'field-row' },
        el('div', { class: 'field' }, el('label', {}, 'Twilio — Account SID'), waSid),
        el('div', { class: 'field' }, el('label', {}, 'Twilio — Auth Token'), waToken)),
      el('div', { class: 'field-row' },
        el('div', { class: 'field' }, el('label', {}, 'Desde (número emisor)'), waFrom),
        el('div', { class: 'field' }, el('label', {}, 'Hacia (tu celular)'), waTo)),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', margin: '4px 0 8px' } },
        waTestBtn,
        el('span', { style: { fontSize: '12px', color: 'var(--k-ink-3)' } }, 'Enviá un mensaje de prueba antes de guardar. 1 aviso por recordatorio y día.')),
      ('serviceWorker' in navigator && 'PushManager' in window) ? (() => {
        const pushBtn = el('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          onclick: async () => {
            try {
              const perm = await Notification.requestPermission();
              if (perm !== 'granted') return toast('Permiso de notificaciones denegado', 'warn');
              const { publicKey } = await api.get('push/vapid');
              const reg = await navigator.serviceWorker.ready;
              const raw = atob(publicKey.replace(/-/g, '+').replace(/_/g, '/'));
              const appKey = new Uint8Array([...raw].map((c) => c.charCodeAt(0)));
              const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey });
              const out = await api.post('push/subscribe', { subscription: sub.toJSON() });
              toast(`Notificaciones push activadas ✓ (${out.total} dispositivo${out.total === 1 ? '' : 's'})`, 'ok');
              pushBtn.disabled = true;
              pushBtn.className = 'btn btn-active btn-sm';
              pushBtn.replaceChildren(ico('bell'), 'Push activo en este dispositivo ✓');
            } catch (err) {
              toast('Push no disponible: ' + (err.message || err), 'warn', 5000);
            }
          },
        }, ico('bell'), 'Activar notificaciones push (app cerrada)');
        return el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', margin: '4px 0 8px' } },
          pushBtn,
          el('span', { style: { fontSize: '12px', color: 'var(--k-ink-3)' } }, 'Recordatorios del día en el celu aunque la app esté cerrada (requiere HTTPS).'));
      })() : null,
      el('p', { style: { fontSize: '12px', color: 'var(--k-ink-3)' } }, 'Fuera de ese horario la agenda avisa al agendar, pero no bloquea.'),
    );
    const actions = el('div', { class: 'form-actions' },
      el('button', {
        class: 'btn',
        onclick: async (e) => {
          e.preventDefault();
          const payload = {
            work_hours: JSON.stringify({ start: start.value, end: end.value, days: wh.days }),
            wa_default_message: wa.value,
            wa_bridge: JSON.stringify(waBridgeObj()),
          };
          if (biz) {
            const all = parseTpl(state.settings.wa_templates);
            all[biz.key] = { debt: debtTemplate.value, contact: contactTemplate.value };
            payload.wa_templates = JSON.stringify(all);
          } else {
            payload.wa_templates_default = JSON.stringify({ debt: debtTemplate.value, contact: contactTemplate.value });
          }
          await api.put('settings', payload);
          await loadBootstrap();
          toast('Preferencias guardadas ✓');
        },
      }, ico('save'), 'Guardar preferencias'));
    form.append(actions);
    host.append(form);
  }

  function renderDatos(host) {
    host.append(
      el('p', { style: { fontSize: '12.5px', color: 'var(--k-ink-3)', margin: '0 0 10px' } },
        'Backup manual y migración: elegí qué partes exportar y en qué formato (JSON, CSV o XML). Al importar JSON elegís qué partes reemplazar.'),
      el('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
        el('button', { class: 'btn btn-ghost', onclick: () => exportDialog({ onChanged: () => {} }) }, ico('download'), 'Exportar datos'),
        el('button', { class: 'btn btn-ghost', onclick: () => importDialog({ onChanged: () => {} }) }, ico('upload'), 'Importar datos')),
      el('p', { style: { fontSize: '12px', color: 'var(--k-ink-3)', marginTop: '12px' } },
        'Además podés copiar el archivo data/gv-agenda.db (con la app cerrada) o usar npm run backup.'));
  }

  renderTabs();
  renderSection();
}

// Notificaciones del navegador (opt-in) para los pendientes de hoy
function maybeNotify() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const p = state.pendings;
  if (!p || !p.total) return;
  if (sessionStorage.getItem('gvag-notified')) return;
  const todayCount = (p.overdue?.length || 0) + (p.now?.length || 0);
  if (!todayCount) return;
  try {
    new Notification('GV Agenda — pendientes de hoy', {
      body: `${todayCount} recordatorio${todayCount === 1 ? '' : 's'} require${todayCount === 1 ? '' : 'n'} tu atención.`,
    });
    sessionStorage.setItem('gvag-notified', '1');
  } catch { /* algunos navegadores exigen SW */ }
}

// ── Boot ─────────────────────────────────────────────────────────────────────

async function boot() {
  document.documentElement.dataset.business = state.context;
  setupTheme();
  setupLangBtn();
  setupSearch();
  setupSettings();

  // D-33: detección de modo — server disponible o local-first en el dispositivo.
  try {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 2000);
    const r = await fetch('/api/health', { signal: ctl.signal });
    // Un hosting estático (SPA fallback) responde 200 con HTML — validar el JSON real.
    const j = r.ok ? await r.json().catch(() => null) : null;
    state.mode = j?.ok ? 'server' : 'local';
  } catch { state.mode = 'local'; }
  document.body.dataset.mode = state.mode;
  const modeBadge = document.getElementById('modeBadge');
  if (modeBadge) modeBadge.hidden = state.mode !== 'local';

  subscribe(() => {
    renderContextSwitcher();
    renderNav();
    renderOperatorChip();
    applyRoleGating();
  });

  // Selector rápido de operador (D-25): cambiar identidad es de todos; gestionar
  // la lista (roles/alta/baja) es de admin.
  document.getElementById('operatorChip').addEventListener('click', (e) => {
    const items = state.operators.map((op) => ({
      label: op.name === state.operator ? `${op.name} · activo` : op.name,
      icon: op.role === 'admin' ? 'settings' : 'user',
      action: async () => {
        await api.put('settings', { active_operator: op.name });
        await loadBootstrap();
        toast(`Operador activo: ${op.name}`);
      },
    }));
    if (canManage()) {
      items.push('sep', { label: 'Gestionar operadores…', icon: 'settings', action: () => openConfig('operadores') });
    } else {
      items.push('sep', { head: 'Solo un admin gestiona operadores' });
    }
    const rect = e.currentTarget.getBoundingClientRect();
    contextMenu(rect.left, rect.bottom + 6, items);
  });

  try {
    await loadBootstrap();
  } catch (err) {
    view.replaceChildren(el('div', { class: 'empty card' },
      el('h2', { style: { marginBottom: '8px' } }, 'GV Agenda no puede conectarse'),
      el('p', {}, 'El servidor no responde. Avisale a soporte o reintentá en unos segundos.'),
      el('button', { class: 'btn', style: { marginTop: '14px' }, onclick: () => location.reload() }, 'Reintentar')));
    return;
  }

  renderOperatorChip();
  await loadPendings();
  maybeNotify();
  setInterval(() => loadPendings().then(maybeNotify), 5 * 60 * 1000);

  window.addEventListener('hashchange', renderRoute);
  await renderRoute();

  // Botón "Instalar app" cuando el navegador lo ofrece (RF-43)
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then(() => { deferredPrompt = null; });
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* opcional */ });
    // Cuando un SW NUEVO toma el control (skipWaiting en install), recargar UNA vez
    // para que la pestaña/móvil corra el código actualizado — sin esto, una pestaña
    // abierta (o la PWA instalada) seguía para siempre con el JS viejo.
    let swRefreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swRefreshing) return;
      swRefreshing = true;
      location.reload();
    });
  }
}

boot();
