/**
 * Kairós — views/history.js · Históricos (RF-25/26/63):
 * tabla compacta con paginación (10/20/50/100), selección individual y
 * seleccionar todo, eliminar seleccionados (solo admin, D-25/26) y
 * deshacer último cambio. Export/import viven en Configuración → Datos.
 */
import { el, clear, ico, toast, confirmDialog, ENTITY_META } from '../ui.js';
import { api, state, fmtDate, canManage } from '../store.js';
import { exportDialog, importDialog } from './data-transfer.js';

const ACTION_META = {
  create: { label: 'Creó', icon: 'plus', color: 'var(--k-ok)' },
  update: { label: 'Editó', icon: 'edit', color: 'var(--k-info)' },
  delete: { label: 'Eliminó', icon: 'trash', color: 'var(--k-danger)' },
  status: { label: 'Estado', icon: 'dots', color: 'var(--k-warn)' },
  undo: { label: 'Deshecho', icon: 'undo', color: 'var(--k-ink-3)' },
  import: { label: 'Importó', icon: 'upload', color: 'var(--k-info)' },
};

export async function historyPage(container) {
  let page = 1;
  let pageSize = Number(localStorage.getItem('gvag-hist-limit')) || 20;
  const selected = new Set();

  const head = el('div', { class: 'page-head' },
    el('h1', { class: 'page-title' }, ico('history', 'ico'), el('span', {}, 'Historial')),
    el('div', { class: 'page-actions' },
      el('button', { class: 'btn btn-ghost', onclick: () => exportDialog({ onChanged: () => {} }) }, ico('download'), 'Exportar'),
      el('button', { class: 'btn btn-ghost', onclick: () => importDialog({ onChanged: refresh }) }, ico('upload'), 'Importar')));

  const toolbar = el('div', { class: 'list-toolbar' });
  const tableCard = el('div', { class: 'card', style: { padding: '0', overflow: 'hidden' } });
  const pagerBar = el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px', flexWrap: 'wrap' } });
  container.append(
    head,
    el('p', { style: { color: 'var(--k-ink-3)', fontSize: '13px', margin: '-8px 0 14px' } },
      'Registro de todos los movimientos con fecha y operador. Seleccioná filas para eliminarlas (solo admin).'),
    toolbar,
    tableCard,
    pagerBar);

  async function refresh() {
    const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
    const data = await api.get('audit?' + params);
    renderToolbar(data);
    renderTable(data);
    renderPager(data);
  }

  function renderToolbar(data) {
    clear(toolbar);
    const allChecked = data.items.length > 0 && data.items.every((h) => selected.has(h.id));
    const checkAll = el('input', {
      type: 'checkbox',
      checked: allChecked,
      onchange: (e) => {
        for (const h of data.items) {
          if (e.target.checked) selected.add(h.id);
          else selected.delete(h.id);
        }
        refresh();
      },
    });
    toolbar.append(
      el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: 'var(--k-ink-2)', cursor: 'pointer' } },
        checkAll, 'Seleccionar todo (página)'),
      ...(canManage() && selected.size ? [el('button', {
        class: 'btn btn-danger btn-sm',
        onclick: deleteSelected,
      }, ico('trash'), 'Eliminar seleccionados (' + selected.size + ')')] : []),
      ...(canManage() ? [el('button', { class: 'btn btn-ghost btn-sm', id: 'undoBtn', onclick: undoLast }, ico('undo'), 'Deshacer último cambio')] : []),
      el('span', { style: { marginLeft: 'auto', fontSize: '12px', color: 'var(--k-ink-3)' } }, data.total + ' registros en total'),
    );
  }

  function renderTable(data) {
    clear(tableCard);
    if (!data.items.length) {
      tableCard.append(el('div', { class: 'empty' }, el('p', {}, 'No hay registros en esta página.')));
      return;
    }

    const header = el('div', { class: 'hist-row hist-head' },
      el('div', { class: 'hist-check' }),
      el('div', {}, 'Movimiento'),
      el('div', {}, 'Detalle'),
      el('div', {}, 'Operador'),
      el('div', {}, 'Fecha'));
    tableCard.append(header);

    for (const h of data.items) {
      const meta = ACTION_META[h.action] || ACTION_META.update;
      const ent = ENTITY_META[h.entity_type];
      const checked = selected.has(h.id);
      const row = el('div', { class: 'hist-row' + (checked ? ' selected' : '') },
        el('div', { class: 'hist-check' },
          el('input', {
            type: 'checkbox',
            checked,
            onchange: (e) => { if (e.target.checked) selected.add(h.id); else selected.delete(h.id); refresh(); },
          })),
        el('div', { class: 'hist-action' },
          el('span', { class: 'hist-dot', style: { '--h-c': meta.color } }, ico(meta.icon, 'ico')),
          el('span', { class: 'badge', style: { '--badge-c': (ent && ent.color) || meta.color } }, meta.label)),
        el('div', { class: 'hist-summary' }, h.summary || (meta.label + ' ' + h.entity_type)),
        el('div', { class: 'hist-actor' }, h.actor || '—'),
        el('div', { class: 'hist-date' }, fmtDate(h.ts.slice(0, 10), { short: true }) + ' ' + h.ts.slice(11, 16)));
      row.addEventListener('click', (e) => {
        if (e.target.matches('input, button, a')) return;
        const cb = row.querySelector('input[type="checkbox"]');
        cb.checked = !cb.checked;
        if (cb.checked) selected.add(h.id); else selected.delete(h.id);
        refresh();
      });
      tableCard.append(row);
    }
  }

  function renderPager(data) {
    const pages = Math.max(1, Math.ceil(data.total / data.limit));
    clear(pagerBar);
    const sizeSel = el('select', {
      class: 'cal-jump',
      'aria-label': 'Registros por página',
      onchange: (e) => {
        pageSize = Number(e.target.value);
        localStorage.setItem('gvag-hist-limit', String(pageSize));
        page = 1;
        refresh();
      },
    }, [10, 20, 50, 100].map((n) => el('option', { value: String(n), selected: n === data.limit }, n + ' por página')));

    pagerBar.append(
      sizeSel,
      el('div', { style: { display: 'flex', gap: '4px', marginLeft: 'auto', alignItems: 'center' } },
        el('button', { class: 'btn-icon', disabled: page <= 1, onclick: () => { page--; refresh(); } }, ico('chevL')),
        el('span', { style: { fontSize: '12.5px', color: 'var(--k-ink-2)', minWidth: '90px', textAlign: 'center' } }, 'Página ' + data.page + ' de ' + pages),
        el('button', { class: 'btn-icon', disabled: page >= pages, onclick: () => { page++; refresh(); } }, ico('chevR'))),
    );
  }

  async function deleteSelected() {
    if (!selected.size) return;
    const go = await confirmDialog({
      title: 'Eliminar registros del historial',
      message: 'Se van a eliminar ' + selected.size + ' registro(s) del historial. Esta limpieza queda registrada con una entrada nueva. ¿Continuamos?',
      okLabel: 'Eliminar',
      danger: true,
    });
    if (!go) return;
    try {
      const res = await api.post('audit/delete', { ids: [...selected], actor: state.operator });
      toast(res.deleted + ' registro(s) eliminados del historial');
      selected.clear();
      page = 1;
      refresh();
    } catch (e) {
      toast(e.payload && e.payload.message ? e.payload.message : 'No se pudo eliminar', 'err');
    }
  }

  async function undoLast() {
    const go = await confirmDialog({
      title: 'Deshacer último cambio',
      message: 'Se va a revertir la última operación registrada (vuelve al estado previo). ¿Continuamos?',
      okLabel: 'Sí, deshacer',
    });
    if (!go) return;
    try {
      const res = await api.post('undo', {});
      toast('Deshecho: ' + res.summary, 'warn', 4200);
      refresh();
    } catch (e) {
      toast((e.payload && e.payload.message) || 'No hay cambios para deshacer', 'warn');
    }
  }

  await refresh();
}
