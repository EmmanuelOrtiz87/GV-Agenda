/**
 * Kairós — views/notes.js · Notas vinculadas a contactos o sueltas (RF-15),
 * con fecha opcional que las refleja en el calendario; tachado con motivo (RF-18).
 */
import { el, clear, ico, onContext, contextMenu } from '../ui.js';
import { api, state, canEdit, contextBusiness, bizQuery, businessByKey, relativeDay } from '../store.js';
import { openNoteForm, openDetail, completeEntity, cancelWithReason, deleteEntity, archiveEntity, unarchiveEntity, cloneEntity, entityTitle } from './entity-forms.js';

export async function notesPage(container) {
  const ctxBiz = contextBusiness();
  const bizFilter = state.context !== 'general';
  let filter = 'activas'; // activas | resueltas | todas
  let mode = 'activos'; // activos | archivados

  const head = el('div', { class: 'page-head' },
    el('h1', { class: 'page-title' }, ico('note', 'ico'), el('span', {}, 'Notas')),
    el('div', { class: 'page-actions' },
      el('button', { class: 'btn', onclick: () => openNoteForm({ onSaved: refresh }) }, ico('plus'), 'Nueva nota')));

  const toolbar = el('div', { class: 'list-toolbar' });
  const rows = el('div', { class: 'rows' });
  container.append(head, toolbar, rows);

  async function refresh() {
    const params = bizQuery({ limit: 300 });
    if (mode === 'archivados') params.set('archived', '1');
    const { items } = await api.get(`notes?${params}`);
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
      activas: items.filter((n) => n.status === 'activa').length,
      resueltas: items.filter((n) => n.status === 'resuelta').length,
      todas: items.length,
    };
    for (const [key, label] of [['activas', `Activas (${counts.activas})`], ['resueltas', `Resueltas (${counts.resueltas})`], ['todas', `Todas (${counts.todas})`]]) {
      toolbar.append(el('button', {
        class: `filter-chip${filter === key ? ' active' : ''}`,
        onclick: () => { filter = key; refresh(); },
      }, label));
    }
  }

  function renderRows(items) {
    clear(rows);
    if (mode === 'archivados') {
      if (!items.length) {
        rows.append(el('div', { class: 'empty card' }, el('p', {}, 'No hay notas archivadas.')));
        return;
      }
      for (const n of items) rows.append(archivedRow(n));
      return;
    }
    const filtered = items.filter((n) => {
      if (filter === 'activas') return n.status === 'activa';
      if (filter === 'resueltas') return n.status !== 'activa';
      return true;
    });
    if (!filtered.length) {
      rows.append(el('div', { class: 'empty card' },
        el('div', { class: 'empty-ico' }, ico('note', 'ico')),
        el('p', {}, 'No hay notas acá. Las notas con fecha aparecen también en el calendario.')));
      return;
    }
    for (const n of filtered) rows.append(noteRow(n));
  }

  function archivedRow(n) {
    return el('div', { class: 'row-card card strike' },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title' }, n.title || 'Nota', el('span', { class: 'badge badge-biz' }, 'archivada')),
        el('div', { class: 'row-sub' }, n.body.slice(0, 120))),
      el('div', { class: 'row-actions' },
        el('button', { class: 'btn-icon', title: 'Restaurar', onclick: (e) => { e.stopPropagation(); unarchiveEntity('note', n, refresh); } }, ico('undo')),
        el('button', { class: 'btn-icon danger', title: 'Eliminar definitivamente', onclick: (e) => { e.stopPropagation(); deleteEntity('note', n, refresh); } }, ico('trash'))));
  }

  function noteRow(n) {
    const biz = businessByKey(n.business_key);
    const closed = ['resuelta', 'cancelada'].includes(n.status);
    const row = el('div', { class: `row-card card${closed ? ' strike' : ''}` },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title' },
          n.title || 'Nota',
          el('span', { class: 'badge', style: { '--badge-c': 'var(--k-t-note)' } }, el('span', { class: 'dot' }), n.status),
          !bizFilter && biz ? el('span', { class: 'badge badge-biz' }, biz.name) : null),
        el('div', { class: 'row-sub' }, n.body)),
      el('div', { class: 'row-actions' },
        n.date ? el('span', { class: 'badge badge-biz' }, ico('calendar', 'ico'), relativeDay(n.date)) : null,
        canEdit() ? el('button', { class: 'btn-icon', title: 'Editar', onclick: (e) => { e.stopPropagation(); openNoteForm({ entity: n, onSaved: refresh }); } }, ico('edit')) : null,
        canEdit() && n.status === 'activa' ? el('button', { class: 'btn-icon ok', title: 'Resolver', onclick: (e) => { e.stopPropagation(); completeEntity('note', n, refresh); } }, ico('check')) : null,
        canEdit() ? el('button', { class: 'btn-icon', title: 'Archivar', onclick: (e) => { e.stopPropagation(); archiveEntity('note', n, refresh); } }, ico('save')) : null,
        canEdit() && n.status !== 'cancelada' ? el('button', { class: 'btn-icon danger', title: 'Tachar con motivo', onclick: (e) => { e.stopPropagation(); cancelWithReason('note', n, refresh); } }, ico('x')) : null),
    );
    if (closed && (n.status_reason || n.status_at)) {
      row.append(el('div', { class: 'strike-reason', style: { flexBasis: '100%' } },
        ico('warn', 'ico'), `${n.status === 'cancelada' ? 'Cancelada' : 'Resuelta'}: ${n.status_reason || '—'} · ${n.status_at ? relativeDay(n.status_at.slice(0, 10)) : ''}`));
    }
    row.addEventListener('click', () => openDetail('note', n, { onChanged: refresh }));
    onContext(row, (x, y) => rowMenu(x, y, n));
    return row;
  }

  function rowMenu(x, y, n) {
    const editable = canEdit();
    contextMenu(x, y, [
      { head: entityTitle('note', n).slice(0, 30) },
      { label: 'Ver detalle', icon: 'dots', action: () => openDetail('note', n, { onChanged: refresh }) },
      { label: 'Duplicar', icon: 'plus', action: () => cloneEntity('note', n, refresh) },
      ...(editable ? [
        { label: 'Editar', icon: 'edit', action: () => openNoteForm({ entity: n, onSaved: refresh }) },
        ...(n.status === 'activa' ? [{ label: 'Resolver', icon: 'check', action: () => completeEntity('note', n, refresh) }] : []),
        ...(n.status !== 'cancelada' ? [{ label: 'Tachar (cancelar)', icon: 'x', action: () => cancelWithReason('note', n, refresh) }] : []),
        'sep',
        { label: 'Eliminar', icon: 'trash', danger: true, action: () => deleteEntity('note', n, refresh) },
      ] : []),
    ]);
  }

  await refresh();
}
