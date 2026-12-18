/**
 * Kairós — views/calendar.js
 * Calendario unificado (D-16): vistas Mes / Semana / Día, zona laboral sombreada,
 * menú contextual de creación sobre slots (RF-27) y gestión sobre ítems (RF-28),
 * leyenda de colores al pie (RF-14). Widget reutilizable por el dashboard.
 */
import { el, clear, ico, contextMenu, onContext, TYPE_META, toast, openModal } from '../ui.js';
import { t } from '../i18n.js';
import {
  api, state, canEdit, todayISO, addDays, startOfWeek, parseISODate, fmtDowShort, contextBusiness,
} from '../store.js';
import {
  openEventForm, openNoteForm, openReminderForm, openContactForm, canMoveDate, moveDate,
  openDetail, entityTitle, deleteEntity, confirmEvent, completeEntity,
  cancelWithReason, pauseReminder, unarchiveEntity, cloneEntity,
} from './entity-forms.js';
import { waLink } from '../store.js';

const HOUR_H = 48;
const DAY_START = 7;
const DAY_END = 23;

export function calendarPage(container) {
  const widget = calendarWidget({ onChanged: () => widget.refresh(), showArchived: true });
  container.append(widget.root);
  widget.refresh();
}

/**
 * Crea el widget de calendario. Devuelve {root, refresh}.
 */
export function calendarWidget({ onChanged, showArchived } = {}) {
  let view = localStorage.getItem('gvag-calview') || 'mes';
  let cursor = todayISO();
  let items = [];

  const root = el('div', { class: 'calendar-widget' });

  async function refresh() {
    const range = rangeFor(view, cursor);
    const q = new URLSearchParams({ from: range.from, to: range.to });
    if (state.context !== 'general') q.set('business', state.context);
    try {
      const data = await api.get(`calendar?${q}`);
      items = data.items;
    } catch {
      items = [];
    }
    render();
  }

  function render() {
    clear(root);
    root.append(toolbar());
    if (view === 'mes') root.append(monthGrid());
    else if (view === 'semana') root.append(weekGrid(7));
    else root.append(weekGrid(1));
    root.append(legend());
  }

  function rangeFor(v, c) {
    if (v === 'dia') return { from: c, to: c };
    if (v === 'semana') { const s = startOfWeek(c); return { from: s, to: addDays(s, 6) }; }
    // Mes: la grilla dibuja 42 celdas (6 semanas lunes-domingo) — el rango de
    // consulta cubre las 42 para que la última semana no quede vacía.
    const d = parseISODate(c);
    const first = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    const from = startOfWeek(first);
    return { from, to: addDays(from, 41) };
  }

  function shift(dir) {
    if (view === 'mes') {
      const d = parseISODate(cursor);
      const m = d.getMonth() + dir;
      d.setMonth(m);
      cursor = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    } else {
      cursor = addDays(cursor, dir * (view === 'semana' ? 7 : 1));
    }
    refresh();
  }

  // ── Toolbar ────────────────────────────────────────────────────────────────

  function toolbar() {
    const title = el('div', { class: 'cal-title' }, titleFor());
    const seg = el('div', { class: 'seg' });
    for (const [key, label] of [['mes', t('Mes')], ['semana', t('Semana')], ['dia', t('Día')]]) {
      seg.append(el('button', {
        class: key === view ? 'active' : '',
        // El cambio de vista cambia el rango visible: re-consultar, no solo re-renderizar.
        onclick: () => { view = key; localStorage.setItem('gvag-calview', key); refresh(); },
      }, label));
    }

    // Navegación directa por mes y año (solo vista Mes)
    let monthYear = null;
    if (view === 'mes') {
      const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
      const d = parseISODate(cursor);
      const monthSel = el('select', {
        class: 'cal-jump',
        'aria-label': 'Mes',
        onchange: (e) => {
          const nd = parseISODate(cursor);
          nd.setMonth(Number(e.target.value));
          cursor = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}-01`;
          refresh();
        },
      }, MONTHS.map((m, i) => el('option', { value: String(i), selected: i === d.getMonth() }, m)));
      const yearSel = el('select', {
        class: 'cal-jump',
        'aria-label': 'Año',
        onchange: (e) => {
          cursor = `${e.target.value}-${String(parseISODate(cursor).getMonth() + 1).padStart(2, '0')}-01`;
          refresh();
        },
      });
      const yNow = new Date().getFullYear();
      for (let y = yNow - 4; y <= yNow + 4; y++) {
        yearSel.append(el('option', { value: String(y), selected: y === d.getFullYear() }, String(y)));
      }
      monthYear = el('div', { class: 'cal-jump-wrap' }, monthSel, yearSel);
    }

    const bar = el('div', { class: 'cal-toolbar' },
      el('div', { class: 'cal-nav' },
        el('button', { class: 'btn-icon', 'aria-label': 'Anterior', onclick: () => shift(-1) }, ico('chevL')),
        el('button', { class: 'btn btn-ghost btn-sm', onclick: () => { cursor = todayISO(); refresh(); } }, t('Hoy')),
        el('button', { class: 'btn-icon', 'aria-label': 'Siguiente', onclick: () => shift(1) }, ico('chevR')),
      ),
      title,
      monthYear,
      seg,
      el('div', { style: { marginLeft: 'auto', display: 'flex', gap: '8px' } },
        showArchived ? el('button', { class: 'btn btn-ghost btn-sm', onclick: openArchivedModal, title: 'Ver elementos archivados' }, ico('save'), 'Archivados') : null,
        el('button', { class: 'btn btn-sm', onclick: (e) => createMenu(e.clientX, e.clientY, cursor, '10:00') }, ico('plus'), t('Nuevo'))),
    );
    return bar;
  }

  /** Listado de archivados con restaurar/eliminar (gestión completa, RF-45). */
  function openArchivedModal() {
    const body = el('div', { class: 'rows' });
    const { close } = openModal({ title: 'Archivados', body, wide: true });
    const bizQ = state.context !== 'general' ? `&business=${state.context}` : '';
    Promise.all([
      api.get(`events?archived=1&limit=200${bizQ}`),
      api.get(`notes?archived=1&limit=200${bizQ}`),
    ]).then(([ev, nt]) => {
      const all = [
        ...ev.items.map((i) => ({ kind: 'event', i })),
        ...nt.items.map((i) => ({ kind: 'note', i })),
      ];
      if (!all.length) {
        body.replaceChildren(el('div', { class: 'empty' }, el('p', {}, 'No hay elementos archivados.')));
        return;
      }
      for (const { kind, i } of all) {
        body.append(el('div', { class: 'row-card card' },
          el('div', { class: 'row-main' },
            el('div', { class: 'row-title' }, entityTitle(kind, i), el('span', { class: 'badge badge-biz' }, kind === 'event' ? 'Evento' : 'Nota')),
            el('div', { class: 'row-sub' }, i.date ? i.date : '')),
          el('div', { class: 'row-actions' },
            el('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await unarchiveEntity(kind, i, () => {}); close(); refresh(); } }, ico('undo'), 'Restaurar'),
            el('button', { class: 'btn btn-ghost btn-sm', style: { color: 'var(--k-danger)' }, onclick: async () => { await deleteEntity(kind, i, () => {}); close(); refresh(); } }, ico('trash'), 'Eliminar')),
        ));
      }
    });
  }

  function titleFor() {
    const d = parseISODate(cursor);
    const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    if (view === 'mes') return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    if (view === 'semana') {
      const s = parseISODate(startOfWeek(cursor));
      const e = parseISODate(addDays(startOfWeek(cursor), 6));
      return `${s.getDate()} – ${e.getDate()} ${MONTHS[e.getMonth()].slice(0, 3)}`;
    }
    return `${fmtDowShort(cursor)}, ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  }

  // ── Menú de creación (RF-27) ───────────────────────────────────────────────

  function createMenu(x, y, date, time) {
    const items = [
      { head: `Crear · ${fmtShort(date)}${time ? ` ${time}` : ''}` },
      { label: 'Evento', icon: 'calendar', action: () => openEventForm({ defaults: { date, start_time: time } , onSaved: refresh }) },
      { label: 'Cita', icon: 'clock', action: () => openEventForm({ defaults: { date, start_time: time, type: 'cita' }, onSaved: refresh }) },
      { label: 'Acuerdo de entrega', icon: 'pin', action: () => openEventForm({ defaults: { date, start_time: time, type: 'entrega' }, onSaved: refresh }) },
      { label: 'Live / transmisión', icon: 'play', action: () => openEventForm({ defaults: { date, start_time: time, type: 'live' }, onSaved: refresh }) },
      { label: 'Reservar franja', icon: 'pause', action: () => openEventForm({ defaults: { date, start_time: time, type: 'bloque' }, onSaved: refresh }) },
      'sep',
      { label: 'Nota', icon: 'note', action: () => openNoteForm({ defaults: { date }, onSaved: refresh }) },
      { label: 'Recordatorio', icon: 'bell', action: () => openReminderForm({ defaults: { due_date: date }, onSaved: refresh }) },
      { label: 'Contacto', icon: 'user', action: () => openContactForm({ onSaved: refresh }) },
    ];
    contextMenu(x, y, items);
  }

  function itemMenu(x, y, item) {
    const kind = kindOf(item);
    const editable = canEdit();
    const menu = [
      { head: entityTitle(kindOf(item), item) },
      { label: 'Ver detalle', icon: 'dots', action: () => openDetail(kind, item, { onChanged: refresh }) },
      { label: 'Duplicar', icon: 'plus', action: async () => cloneEntity(kind, await fullEntity(item), refresh) },
    ];
    if (item.contact_id && item.contact_name) {
      menu.push({ label: `WhatsApp · ${item.contact_name}`, icon: 'user', action: () => window.open(waLink(item.contact_phone || ''), '_blank') });
    }
    if (editable) {
      menu.push('sep');
      if (kind === 'event') {
        if (canMoveDate(item)) menu.push({label:t('Mover solo esta cita'), icon:'calendar', action:() => moveDate(item, refresh)});
        menu.push({ label: item.recurring ? t('Editar serie') : 'Editar', icon: 'edit', action: async () => openEventForm({ entity: await fullEntity(item), onSaved: () => { refresh(); }}) });
        if (item.status === 'pendiente') menu.push({ label: 'Confirmar', icon: 'check', action: async () => { await confirmEvent(await fullEntity(item), refresh); } });
        if (!['completado', 'cancelado'].includes(item.status)) menu.push({ label: 'Completar', icon: 'save', action: async () => { await completeEntity('event', await fullEntity(item), refresh); } });
        if (item.status !== 'cancelado') menu.push({ label: 'Tachar (cancelar)', icon: 'x', action: async () => { await cancelWithReason('event', await fullEntity(item), refresh); } });
      } else if (kind === 'note') {
        menu.push({ label: 'Editar', icon: 'edit', action: async () => openNoteForm({ entity: await fullEntity(item), onSaved: () => { refresh(); }}) });
        if (item.status === 'activa') menu.push({ label: 'Resolver', icon: 'check', action: async () => { await completeEntity('note', await fullEntity(item), refresh); } });
        menu.push({ label: 'Tachar (cancelar)', icon: 'x', action: async () => { await cancelWithReason('note', await fullEntity(item), refresh); } });
      } else if (kind === 'reminder') {
        menu.push({ label: 'Editar', icon: 'edit', action: async () => openReminderForm({ entity: await fullEntity(item), onSaved: refresh }) });
        if (item.status === 'activo') menu.push({ label: 'Pausar', icon: 'pause', action: async () => { await pauseReminder(await fullEntity(item), refresh); } });
        if (item.status === 'pausado') menu.push({ label: 'Reactivar', icon: 'play', action: async () => { const full = await fullEntity(item); await resumeReminder(full, refresh); } });
        menu.push({ label: 'Resolver', icon: 'check', action: async () => { await completeEntity('reminder', await fullEntity(item), refresh); } });
      } else if (kind === 'calculation') {
        menu.push({ label: 'Ver en Calculadora', icon: 'calc', action: () => { location.hash = '#/calculadora'; } });
      }
      if (kind !== 'calculation') {
        menu.push('sep');
        menu.push({ label: 'Eliminar', icon: 'trash', danger: true, action: async () => { await deleteEntity(kind, await fullEntity(item), refresh); } });
      }
    }
    contextMenu(x, y, menu);
  }

  /** Trae la entidad completa (el calendario devuelve una proyección). */
  async function fullEntity(item) {
    try { return await api.get(`${kindOf(item)}s/${item.id}`); }
    catch { return item; }
  }

  function kindOf(item) {
    return item.kind === 'event' ? 'event' : item.kind;
  }

  // ── Vista Mes ──────────────────────────────────────────────────────────────

  function monthGrid() {
    const { from } = rangeFor('mes', cursor);
    const d0 = parseISODate(cursor);
    const today = todayISO();
    const grid = el('div', { class: 'cal-grid' });
    const DOWS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom'];
    const dowRow = el('div', { class: 'cal-dow' }, DOWS.map((d) => el('div', {}, d)));

    for (let i = 0; i < 42; i++) {
      const date = addDays(from, i);
      const d = parseISODate(date);
      const cellDate = date;
      const dayItems = items.filter((it) => it.date === cellDate);
      const isOther = d.getMonth() !== d0.getMonth() && !(i >= 35 && dayItems.length);

      const chips = [];
      const shown = dayItems.slice(0, 3);
      for (const it of shown) chips.push(chipFor(it, (x, y) => itemMenu(x, y, it)));
      if (dayItems.length > 3) {
        chips.push(el('div', {
          class: 'cal-more',
          onclick: (e) => { e.stopPropagation(); view = 'dia'; cursor = cellDate; localStorage.setItem('gvag-calview', 'dia'); refresh(); },
        }, `+${dayItems.length - 3} más`));
      }

      const cell = el('div', {
        class: `cal-cell${d.getDay() === 0 || d.getDay() === 6 ? ' weekend' : ''}${date === today ? ' today' : ''}${isOther ? ' other' : ''}`,
        onclick: () => { view = 'dia'; cursor = cellDate; localStorage.setItem('gvag-calview', 'dia'); refresh(); },
      },
        el('div', { class: 'cal-daynum' }, String(d.getDate())),
        el('div', { class: 'cal-chips' }, chips),
      );
      onContext(cell, (x, y) => createMenu(x, y, cellDate, '10:00'));
      grid.append(cell);
    }

    return el('div', { class: 'cal-month' }, dowRow, grid);
  }

  function calendarAction(item) {
    return {
      role: 'button', tabindex: '0',
      'aria-label': [item.title, item.date, item.start_time].filter(Boolean).join(' · '),
      onkeydown(e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) e.currentTarget.click();
      },
    };
  }

  function chipFor(item, onMenu) {
    const kind = kindOf(item);
    const meta = TYPE_META[kind === 'event' ? item.type : kind] || TYPE_META.evento;
    const chip = el('div', {
      ...calendarAction(item),
      class: `cal-chip${item.status === 'cancelado' || item.status === 'cancelada' ? ' cancelled' : ''}${item.status === 'completado' || item.status === 'resuelto' || item.status === 'resuelta' ? ' done' : ''}${['pendiente', 'activo', 'activa'].includes(item.status) ? ' pending' : ''}`,
      style: { '--chip-c': meta.color },
      title: `${meta.label}: ${item.title}${item.start_time ? ` ${item.start_time}` : ''}`,
      onclick: (e) => { e.stopPropagation(); openDetail(kindOf(item), item, { onChanged: refresh }); },
    },
      ico(meta.icon, 'ico chip-ico'),
      item.recurring ? ico('repeat', 'ico chip-ico') : null,
      item.start_time ? el('span', { class: 'chip-time' }, item.start_time) : null,
      el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, item.title),
    );
    onContext(chip, (x, y) => onMenu(x, y));
    return chip;
  }

  // ── Vista Semana / Día (grilla horaria) ────────────────────────────────────

  function weekGrid(days) {
    const startBase = days === 1 ? cursor : startOfWeek(cursor);
    let startH = DAY_START;
    let endH = DAY_END;
    for (const it of items) {
      if (!it.start_time) continue;
      const h = parseInt(it.start_time.slice(0, 2), 10);
      const eh = it.end_time ? parseInt(it.end_time.slice(0, 2), 10) + 1 : h + 1;
      startH = Math.min(startH, h);
      endH = Math.max(endH, Math.min(23, eh));
    }
    const rows = endH - startH;
    const HEAD_H = 62; // header de día (28px) + fila todo-el-día (34px)

    const wrap = el('div', { class: 'cal-week-wrap' });
    const grid = el('div', { class: 'cal-week', style: { '--cols': days, '--rows': rows } });

    // Columna de horas (con espaciador que iguala header + todo-el-día)
    const hoursCol = el('div', {});
    hoursCol.append(el('div', { style: { height: `${HEAD_H}px` } }));
    for (let h = startH; h < endH; h++) {
      hoursCol.append(el('div', { class: 'cal-hour-label' }, `${String(h).padStart(2, '0')}:00`));
    }
    grid.append(hoursCol);

    const today = todayISO();
    for (let di = 0; di < days; di++) {
      const date = addDays(startBase, di);
      const d = parseISODate(date);
      const dow = d.getDay();
      const isWeekendDay = dow === 0;
      const workStart = workHour('start');
      const workEnd = workHour('end');
      const workDays = workDaysCfg();

      const col = el('div', { class: 'cal-day-col' });
      col.append(el('div', { class: `cal-day-head${date === today ? ' today' : ''}` },
        `${fmtDowShort(date)} ${d.getDate()}`, el('small', {}, days === 7 ? monthShort(d) : '')));

      const dayEvents = items.filter((it) => it.date === date && it.start_time);
      const allDay = items.filter((it) => it.date === date && !it.start_time);
      const allDayRow = el('div', {
        style: {
          display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '4px 6px',
          borderBottom: '1px solid var(--k-line)', height: '34px', overflow: 'hidden',
          alignContent: 'flex-start',
        },
      }, allDay.map((it) => chipFor(it, (x, y) => itemMenu(x, y, it))));
      col.append(allDayRow);

      for (let h = startH; h < endH; h++) {
        const out = isWeekendDay || !workDays.includes(dow) || h < parseInt(workStart, 10) || h >= parseInt(workEnd, 10);
        col.append(el('div', { class: `cal-hour-line${out ? ' out' : ''}` }));
      }

      for (const it of dayEvents) {
        col.append(slotFor(it, startH, () => itemMenu));
      }

      onContext(col, (x, y) => {
        const rect = col.getBoundingClientRect();
        const yRel = y - rect.top - 62;
        const hour = Math.max(startH, Math.min(endH - 1, startH + Math.floor(Math.max(0, yRel) / HOUR_H)));
        const minutes = Math.round((Math.max(0, yRel) % HOUR_H) / HOUR_H * 60 / 15) * 15;
        const time = `${String(hour).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
        createMenu(x, y, date, time);
      });
      grid.append(col);
    }

    wrap.append(grid);
    return wrap;
  }

  function slotFor(it, startH, getMenu) {
    const kind = kindOf(it);
    const meta = TYPE_META[kind === 'event' ? it.type : kind] || TYPE_META.evento;
    const [hh, mm] = it.start_time.split(':').map(Number);
    const startMin = hh * 60 + mm;
    let durMin = 45;
    if (it.end_time) {
      const [eh, em] = it.end_time.split(':').map(Number);
      durMin = Math.max(20, (eh * 60 + em) - startMin);
    } else if (it.duration_min) durMin = it.duration_min;
    const top = ((startMin - startH * 60) / 60) * HOUR_H + 62; // header + todo-el-día
    const height = Math.max(20, (durMin / 60) * HOUR_H - 3);

    const slot = el('div', {
      ...calendarAction(it),
      class: `cal-slot-ev${it.status === 'cancelado' ? ' cancelled' : ''}${it.status === 'completado' ? ' done' : ''}${it.status === 'pendiente' ? ' pending' : ''}`,
      style: { '--chip-c': meta.color, top: `${top}px`, height: `${height}px` },
      onclick: (e) => { e.stopPropagation(); openDetail(kind, it, { onChanged: refresh }); },
    },
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '5px' } },
        ico(meta.icon, 'ico chip-ico'),
        it.recurring ? ico('repeat', 'ico chip-ico') : null,
        el('div', { class: 'ev-time' }, it.start_time)),
      el('div', { style: { fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, it.title),
    );
    onContext(slot, (x, y) => getMenu(x, y, it));
    return slot;
  }

  // ── Leyenda (RF-14) ────────────────────────────────────────────────────────

  function legend() {
    const types = ['evento', 'cita', 'reunion', 'entrega', 'live', 'bloque'];
    const lg = el('div', { class: 'cal-legend' });
    const lgItem = (meta, label) => el('span', { class: 'lg' },
      el('span', { class: 'lg-ico', style: { color: meta.color } }, ico(meta.icon)),
      label ? t(label) : t(meta.label));
    for (const t of types) lg.append(lgItem(TYPE_META[t]));
    lg.append(el('span', { class: 'sep' }),
      lgItem(TYPE_META.note),
      lgItem(TYPE_META.reminder),
      lgItem(TYPE_META.calculation),
      el('span', { class: 'sep' }),
      el('span', { class: 'lg' }, el('span', { class: 'lg-state', style: { border: '2px dashed var(--k-t-evento)' } }), t('pendiente')),
      // Sin opacity sobre el texto: axe la compone con el color del token y rompe
      // contraste (2.45–2.69:1). El estado lo comunica el punto de la izquierda.
      el('span', { class: 'lg' }, el('span', { class: 'lg-state', style: { background: 'var(--k-t-evento)', opacity: .55 } }), t('completado')),
      el('span', { class: 'lg' }, el('span', { class: 'lg-state', style: { background: 'var(--k-t-evento)' } }), el('span', { style: { textDecoration: 'line-through' } }, t('cancelado'))));
    lg.append(el('span', { class: 'lg', style: { color: 'var(--k-ink-3)' } }, ico('warn', 'ico'), ` ${t('franja rayada = fuera de horario laboral')}`));
    return lg;
  }

  /** Horario y días laboral: del emprendimiento activo si configuró los suyos, si no los globales. */
  function bizWh() {
    const b = contextBusiness();
    if (b?.work_hours) {
      try {
        const wh = JSON.parse(b.work_hours);
        if (wh && typeof wh === 'object') return wh;
      } catch { /* global */ }
    }
    try { return JSON.parse(state.settings.work_hours || '{}'); } catch { return {}; }
  }
  function workHour(which) {
    const wh = bizWh();
    return wh[which] || (which === 'start' ? '09:00' : '22:00');
  }
  function workDaysCfg() {
    const days = bizWh().days;
    return Array.isArray(days) && days.length ? days : [1, 2, 3, 4, 5, 6];
  }

  return { root, refresh, getItems: () => items };
}

function monthShort(d) {
  const M = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return M[d.getMonth()];
}

function fmtShort(iso) {
  const d = parseISODate(iso);
  return `${d.getDate()}/${d.getMonth() + 1}`;
}
