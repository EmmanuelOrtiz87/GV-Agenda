/**
 * Kairós — views/reminders.js · Recordatorios diarios (RF-16) con pausa,
 * reactivación, resolución y tachado con motivo + fecha (RF-17).
 */
import { el, clear, ico, onContext, contextMenu } from '../ui.js';
import { api, state, canEdit, contextBusiness, bizQuery, businessByKey, relativeDay } from '../store.js';
import {
  openReminderForm, openDetail, completeEntity, cancelWithReason,
  pauseReminder, resumeReminder, deleteEntity, archiveEntity, unarchiveEntity, cloneEntity, entityTitle,
} from './entity-forms.js';

export async function remindersPage(container) {
  const ctxBiz = contextBusiness();
  const bizFilter = state.context !== 'general';
  let filter = 'pendientes'; // pendientes | pausados | cerrados | todos
  let mode = 'activos'; // activos | archivados

  const head = el('div', { class: 'page-head' },
    el('h1', { class: 'page-title' }, ico('bell', 'ico'), el('span', {}, 'Recordatorios')),
    el('div', { class: 'page-actions' },
      el('button', { class: 'btn', onclick: () => openReminderForm({ onSaved: refresh }) }, ico('plus'), 'Nuevo recordatorio')));

  const toolbar = el('div', { class: 'list-toolbar' });
  const rows = el('div', { class: 'rows' });
  container.append(head, toolbar, rows);

  async function refresh() {
    const params = bizQuery({ limit: 300 });
    if (mode === 'archivados') params.set('archived', '1');
    const { items } = await api.get(`reminders?${params}`);
    renderToolbar(items);
    renderRows(items);
  }

  function renderToolbar(items) {
    clear(toolbar);
    toolbar.append(el('button', {
      class: `filter-chip${mode === 'archivados' ? ' active' : ''}`,
      onclick: () => { mode = mode === 'archivados' ? 'activos' : 'archivados'; refresh(); },
    }, 'Archivados'));
    if (mode === 'archivados') return;
    const counts = {
      pendientes: items.filter((r) => r.status === 'activo').length,
      pausados: items.filter((r) => r.status === 'pausado').length,
      cerrados: items.filter((r) => ['resuelto', 'cancelado'].includes(r.status)).length,
      todos: items.length,
    };
    const defs = [['pendientes', `Pendientes (${counts.pendientes})`], ['pausados', `Pausados (${counts.pausados})`], ['cerrados', `Cerrados (${counts.cerrados})`], ['todos', `Todos (${counts.todos})`]];
    for (const [key, label] of defs) {
      toolbar.append(el('button', {
        class: `filter-chip${filter === key ? ' active' : ''}`,
        onclick: () => { filter = key; refresh(); },
      }, label));
    }
  }

  function renderRows(items) {
    clear(rows);
    const today = state.today || new Date().toISOString().slice(0, 10);
    if (mode === 'archivados') {
      if (!items.length) {
        rows.append(el('div', { class: 'empty card' }, el('p', {}, 'No hay recordatorios archivados.')));
        return;
      }
      for (const r of items) rows.append(archivedRow(r));
      return;
    }
    const filtered = items.filter((r) => {
      if (filter === 'pendientes') return r.status === 'activo';
      if (filter === 'pausados') return r.status === 'pausado';
      if (filter === 'cerrados') return ['resuelto', 'cancelado'].includes(r.status);
      return true;
    });
    if (!filtered.length) {
      rows.append(el('div', { class: 'empty card' },
        el('div', { class: 'empty-ico' }, ico('bell', 'ico')),
        el('p', {}, 'Nada por acá. Los recordatorios activos aparecen todos los días hasta que los resolvás.')));
      return;
    }
    for (const r of filtered) rows.append(reminderRow(r, today));
  }

  function archivedRow(r) {
    return el('div', { class: 'row-card card strike' },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title' }, r.text, el('span', { class: 'badge badge-biz' }, 'archivado')),
        el('div', { class: 'row-sub' }, r.due_date ? `Vencía ${relativeDay(r.due_date)}` : '')),
      el('div', { class: 'row-actions' },
        el('button', { class: 'btn-icon', title: 'Restaurar', onclick: (e) => { e.stopPropagation(); unarchiveEntity('reminder', r, refresh); } }, ico('undo')),
        el('button', { class: 'btn-icon danger', title: 'Eliminar definitivamente', onclick: (e) => { e.stopPropagation(); deleteEntity('reminder', r, refresh); } }, ico('trash'))));
  }

  function reminderRow(r, today) {
    const biz = businessByKey(r.business_key);
    const closed = ['resuelto', 'cancelado', 'pausado'].includes(r.status);
    const overdue = r.status === 'activo' && r.due_date && r.due_date < today;
    const row = el('div', { class: `row-card card${closed ? ' strike' : ''}`, style: overdue ? { borderColor: 'color-mix(in srgb, var(--k-danger) 40%, transparent)' } : null },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title' },
          r.text,
          el('span', { class: 'badge', style: { '--badge-c': statusColor(r.status) } }, el('span', { class: 'dot' }), statusLabel(r)),
          !bizFilter && biz ? el('span', { class: 'badge badge-biz' }, biz.name) : null,
          overdue ? el('span', { class: 'badge', style: { '--badge-c': 'var(--k-danger)' } }, el('span', { class: 'dot' }), 'vencido') : null),
        el('div', { class: 'row-sub' },
          r.due_date ? `Vence ${relativeDay(r.due_date)}` : 'Sin fecha límite — se repite todos los días',
          r.contact_name ? ` · ${r.contact_name}` : '')),
      el('div', { class: 'row-actions' },
        canEdit() ? el('button', { class: 'btn-icon', title: 'Editar', onclick: (e) => { e.stopPropagation(); openReminderForm({ entity: r, onSaved: refresh }); } }, ico('edit')) : null,
        canEdit() && r.status === 'activo' ? el('button', { class: 'btn-icon', title: 'Pausar', onclick: (e) => { e.stopPropagation(); pauseReminder(r, refresh); } }, ico('pause')) : null,
        canEdit() && ['pausado', 'resuelto'].includes(r.status) ? el('button', { class: 'btn-icon ok', title: 'Reactivar', onclick: (e) => { e.stopPropagation(); resumeReminder(r, refresh); } }, ico('play')) : null,
        canEdit() && !['resuelto', 'cancelado'].includes(r.status) ? el('button', { class: 'btn-icon ok', title: 'Marcar resuelto', onclick: (e) => { e.stopPropagation(); completeEntity('reminder', r, refresh); } }, ico('check')) : null,
        canEdit() ? el('button', { class: 'btn-icon', title: 'Archivar', onclick: (e) => { e.stopPropagation(); archiveEntity('reminder', r, refresh); } }, ico('save')) : null,
        canEdit() && r.status !== 'cancelado' ? el('button', { class: 'btn-icon danger', title: 'Tachar con motivo', onclick: (e) => { e.stopPropagation(); cancelWithReason('reminder', r, refresh); } }, ico('x')) : null),
    );
    if (['pausado', 'resuelto', 'cancelado'].includes(r.status) && (r.status_reason || r.status_at)) {
      row.append(el('div', { class: 'strike-reason', style: { flexBasis: '100%' } },
        ico('warn', 'ico'), `${statusLabel(r)}: ${r.status_reason || '—'} · ${r.status_at ? relativeDay(r.status_at.slice(0, 10)) : ''}`));
    }
    row.addEventListener('click', () => openDetail('reminder', r, { onChanged: refresh }));
    onContext(row, (x, y) => rowMenu(x, y, r));
    return row;
  }

  function rowMenu(x, y, r) {
    const editable = canEdit();
    contextMenu(x, y, [
      { head: entityTitle('reminder', r).slice(0, 34) },
      { label: 'Ver detalle', icon: 'dots', action: () => openDetail('reminder', r, { onChanged: refresh }) },
      { label: 'Duplicar', icon: 'plus', action: () => cloneEntity('reminder', r, refresh) },
      ...(editable ? [
        { label: 'Editar', icon: 'edit', action: () => openReminderForm({ entity: r, onSaved: refresh }) },
        ...(r.status === 'activo' ? [{ label: 'Pausar', icon: 'pause', action: () => pauseReminder(r, refresh) }] : []),
        ...(r.status === 'pausado' || r.status === 'resuelto' ? [{ label: 'Reactivar', icon: 'play', action: () => resumeReminder(r, refresh) }] : []),
        ...(!['resuelto', 'cancelado'].includes(r.status) ? [{ label: 'Marcar resuelto', icon: 'check', action: () => completeEntity('reminder', r, refresh) }] : []),
        ...(r.status !== 'cancelado' ? [{ label: 'Tachar (cancelar)', icon: 'x', action: () => cancelWithReason('reminder', r, refresh) }] : []),
        'sep',
        { label: 'Eliminar', icon: 'trash', danger: true, action: () => deleteEntity('reminder', r, refresh) },
      ] : []),
    ]);
  }

  await refresh();
}

function statusColor(status) {
  return { activo: 'var(--k-warn)', pausado: 'var(--k-t-bloque)', resuelto: 'var(--k-ok)', cancelado: 'var(--k-danger)' }[status] || 'var(--k-accent)';
}
function statusLabel(r) {
  return { activo: 'activo', pausado: 'pausado', resuelto: 'resuelto', cancelado: 'cancelado' }[r.status] || r.status;
}
