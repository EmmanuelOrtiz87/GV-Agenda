/**
 * Kairós — views/entity-forms.js
 * Formularios de alta/edición + fichas de detalle y cambios de estado.
 * Compartidos por calendario, contactos, notas, recordatorios y dashboard.
 */
import { el, openModal, toast, confirmDialog, reasonDialog, ico, typeBadge, fmtWhen } from '../ui.js';
import { formModal } from '../forms.js';
import { t } from '../i18n.js';
import {
  api, state, canEdit, canManage, contextBusiness, businessByKey, withActor, waLink,
  refreshCounts, loadPendings, todayISO, fmtDate, relativeDay,
} from '../store.js';
import { buildAttachmentSection, loadAttachments, uploadAttachment, MAX_FILE_MB } from './attachments-ui.js';
import { deleteLocalAttachment } from '../core/local-attachments.mjs';
import { parseNaturalEvent } from '../core/natural-event.mjs';

const EVENT_TYPES = [
  { value: 'evento', label: 'Evento' },
  { value: 'cita', label: 'Cita' },
  { value: 'reunion', label: 'Reunión' },
  { value: 'entrega', label: 'Acuerdo de entrega' },
  { value: 'live', label: 'Live / transmisión' },
  { value: 'bloque', label: 'Franja reservada' },
];

const CONTACT_CATS = {
  general: ['cliente', 'empresa', 'proveedor', 'emprendedor', 'otros'],
};

/** Loader de contactos para el picker (se re-ejecuta al cambiar emprendimiento). */
function contactsLoader() {
  return async (bizId) => {
    if (!bizId) return [];
    const key = bizKeyById(bizId);
    if (!key) return [];
    try {
      const { items } = await api.get(`contacts?limit=300&business=${key}`);
      return items;
    } catch {
      return [];
    }
  };
}

function businessOptions(selectedKey) {
  return state.businesses.map((b) => ({ value: String(b.id), label: b.name, key: b.key }))
    .map((o) => ({ ...o, selected: o.key === (selectedKey || state.context) }));
}

function isOutOfHoursClient(dateIso, time) {
  try {
    // Horario del emprendimiento activo si definió los suyos; si no, el global.
    const biz = contextBusiness();
    let wh = null;
    if (biz?.work_hours) {
      try { const parsed = JSON.parse(biz.work_hours); if (parsed && typeof parsed === 'object') wh = parsed; } catch { /* global */ }
    }
    if (!wh) wh = JSON.parse(state.settings.work_hours || '{}');
    const start = wh.start || '09:00';
    const end = wh.end || '22:00';
    const days = Array.isArray(wh.days) && wh.days.length ? wh.days : [1, 2, 3, 4, 5, 6];
    const d = new Date(`${dateIso}T12:00:00`);
    if (!days.includes(d.getDay())) return true;
    return time < start || time >= end;
  } catch {
    return false;
  }
}

// ── Eventos ──────────────────────────────────────────────────────────────────

export function canMoveDate(item) {
  return item.recurring && item.original_date && !item.archived &&
    !['cancelado','completado'].includes(item.status);
}

export async function moveDate(item, onSaved) {
  const hint = [t('Se mantiene la hora. El recordatorio vinculado de ese día también se mueve.')];
  if (!('Notification' in window) || Notification.permission !== 'granted')
    hint.push(t('Avisos del navegador desactivados. Consultá Recordatorios.'));
  const result = await formModal({
    title: t('Mover solo esta cita'),
    fields: [{name:'to', type:'date', label:t('Nueva fecha'), required:true,
      value:item.date, hint:hint.join(' ')}],
    submitLabel:t('Mover cita'),
    onSubmit: async ({to}) => {
      try {
        return await api.post(`events/${item.id}/occurrence`, withActor({
          business_id:item.business_id, original:item.original_date, from:item.date, to,
        }));
      } catch (err) {
        throw new Error(t(err.message), {cause:err});
      }
    },
  });
  if (!result) return;
  toast(result.reminders ? t('Cita y recordatorio reprogramados') : t('Cita reprogramada'));
  try {
    await Promise.all([refreshCounts(), loadPendings()]);
  } catch {
    toast(t('El cambio se guardó. Actualizá el calendario.'), 'warn');
  }
  onSaved?.();
}

export async function openEventForm({ entity, defaults = {}, onSaved } = {}) {
  const editing = !!entity;
  const ctxBiz = contextBusiness();
  const bizIdDefault = entity?.business_id ?? ctxBiz?.id ?? '';

  const fields = [
    ...(!ctxBiz ? [{
      name: 'business_id', label: 'Emprendimiento (opcional — vacío = General)', type: 'select',
      options: [{ value: '', label: 'General (sin emprendimiento)' }, ...businessOptions(entity ? bizKeyById(entity.business_id) : null)], value: String(bizIdDefault ?? ''),
    }] : [{ name: 'business_id', type: 'hidden', value: String(bizIdDefault ?? '') }]),
    { name: 'type', label: 'Tipo', type: 'combo', required: true, options: EVENT_TYPES, value: entity?.type || defaults.type || 'evento' },
    { name: 'natural_text', label: 'Descripción rápida (opcional)', type: 'textarea', placeholder: 'Ej: Reunión con Ana mañana de 14:00 a 15:30', value: defaults.natural_text || '', hint: 'Propone título, fecha, hora y tipo. Revisás el resumen antes de guardar.' },
    { name: 'title', label: 'Título', type: 'text', required: true, requiredIf: (v) => !v.natural_text, placeholder: 'Ej: Entrega boutique Pérez', value: entity?.title || defaults.title || '' },
    { name: 'date', label: 'Fecha', type: 'date', required: true, requiredIf: (v) => !v.natural_text, value: entity?.date || defaults.date || todayISO() },
    { name: 'start_time', label: 'Hora de inicio', type: 'time', required: true, requiredIf: (v) => !v.natural_text, value: entity?.start_time || defaults.start_time || '10:00' },
    { name: 'end_time', label: 'Hora de fin (opcional)', type: 'time', value: entity?.end_time || defaults.end_time || '' },
    { name: 'duration_min', label: 'Duración en minutos (opcional)', type: 'number', min: 5, max: 1440, placeholder: 'Ej: 90', value: entity?.duration_min || defaults.duration_min || '' },
    { name: 'contact_id', label: 'Contacto vinculado (opcional)', type: 'contact', value: entity?.contact_id || defaults.contact_id || '', selectedLabel: entity?.contact_name || '', businessId: bizIdDefault, loader: contactsLoader() },
    { name: 'recurrence', label: 'Repetir', type: 'select', value: entity?.recurrence || 'none', options: [
      { value: 'none', label: 'No repite' },
      { value: 'daily', label: 'Todos los días' },
      { value: 'weekly', label: 'Semanalmente' },
      { value: 'monthly', label: 'Mensualmente' },
    ] },
    { name: 'recurrence_end', label: 'Repetir hasta (opcional)', type: 'date', value: entity?.recurrence_end || '', visibleIf: (v) => v.recurrence && v.recurrence !== 'none' },
    { name: 'details', label: 'Detalles', type: 'textarea', placeholder: 'Notas de la reunión, productos, montos…', value: entity?.details || defaults.details || '' },
  ];

  const result = await formModal({
    title: editing ? (entity.recurrence && entity.recurrence !== 'none' ? t('Editar serie') : 'Editar evento') : 'Nuevo en el calendario',
    fields,
    submitLabel: editing ? 'Guardar cambios' : 'Agendar',
    onSubmit: async (values) => {
      if (!editing && values.natural_text) {
        const parsed = parseNaturalEvent(values.natural_text);
        if (!parsed.ok) throw new Error(parsed.errors.join(' '));
        const summary = [
          `Tipo: ${parsed.fields.type}`,
          `Título: ${parsed.fields.title || '(completar)'}`,
          `Fecha: ${parsed.fields.date || '(completar)'}`,
          `Inicio: ${parsed.fields.start_time || '(completar)'}`,
          parsed.fields.end_time ? `Fin: ${parsed.fields.end_time}` : null,
          parsed.fields.recurrence !== 'none' ? `Repetición: ${parsed.fields.recurrence}` : null,
          parsed.warnings.length ? `Avisos: ${parsed.warnings.join(' ')}` : null,
        ].filter(Boolean).join('\n');
        const approve = await confirmDialog({
          title: 'Revisar interpretación',
          message: summary,
          okLabel: 'Usar estos datos',
        });
        if (!approve) throw Object.assign(new Error('cancelled'), { silent: true });
        for (const [key, value] of Object.entries(parsed.fields)) {
          if (value) values[key] = value;
        }
      }
      if (isOutOfHoursClient(values.date, values.start_time)) {
        const go = await confirmDialog({
          title: 'Fuera del horario laboral',
          message: 'Estás agendando fuera de tu horario (lun–sáb 09:00–22:00 por defecto). ¿Programás igualmente?',
          okLabel: 'Programar igualmente',
        });
        if (!go) throw Object.assign(new Error('cancelled'), { silent: true });
      }
      const payload = { ...values };
      delete payload.natural_text;
      payload.business_id = values.business_id ? Number(values.business_id) : null;
      if (values.contact_id) payload.contact_id = Number(values.contact_id);
      if (editing) await api.put(`events/${entity.id}`, payload);
      else await api.post('events', payload);
      toast(editing ? 'Evento actualizado' : 'Evento agendado ✓');
      refreshCounts();
      return true;
    },
  });
  if (result && onSaved) onSaved();
}

// ── Notas ────────────────────────────────────────────────────────────────────

export async function openNoteForm({ entity, defaults = {}, onSaved } = {}) {
  const editing = !!entity;
  const ctxBiz = contextBusiness();
  const bizIdDefault = entity?.business_id ?? ctxBiz?.id ?? '';
  const attachCapture = { file: null };
  const attachFields = await attachmentFields('note', entity, attachCapture);

  const result = await formModal({
    title: editing ? 'Editar nota' : 'Nueva nota',
    fields: [
      ...(!ctxBiz ? [{
        name: 'business_id', label: 'Emprendimiento (opcional — vacío = General)', type: 'select',
        options: [{ value: '', label: 'General (sin emprendimiento)' }, ...businessOptions(entity ? bizKeyById(entity.business_id) : null)], value: String(bizIdDefault ?? ''),
      }] : [{ name: 'business_id', type: 'hidden', value: String(bizIdDefault ?? '') }]),
      { name: 'title', label: 'Título (opcional)', type: 'text', placeholder: 'Ej: Idea para campaña', value: entity?.title || '' },
      { name: 'body', label: 'Nota', type: 'textarea', required: true, placeholder: 'Escribí acá…', value: entity?.body || defaults.body || '' },
      { name: 'date', label: 'Fecha (para reflejarla en el calendario)', type: 'date', value: entity?.date || defaults.date || '' },
      { name: 'contact_id', label: 'Contacto vinculado (opcional)', type: 'contact', value: entity?.contact_id || defaults.contact_id || '', selectedLabel: entity?.contact_name || '', businessId: bizIdDefault, loader: contactsLoader() },
      ...attachFields,
    ],
    submitLabel: editing ? 'Guardar cambios' : 'Guardar nota',
    onSubmit: async (values) => {
      const payload = { ...values };
      delete payload.attach_file;
      delete payload.attach_info;
      payload.business_id = payload.business_id ? Number(payload.business_id) : null;
      if (payload.contact_id) payload.contact_id = Number(payload.contact_id);
      const saved = editing ? await api.put(`notes/${entity.id}`, payload) : await api.post('notes', payload);
      if (attachCapture.file && saved?.id) {
        try {
          await uploadAttachment('note', saved.id, attachCapture.file);
          attachCapture.file = null;
        } catch (error) {
          toast(error.message || 'No se pudo subir el adjunto', 'err', 4500);
        }
      }
      toast(editing ? 'Nota actualizada' : 'Nota guardada ✓');
      refreshCounts();
      return true;
    },
  });
  if (result && onSaved) onSaved();
}

// ── Recordatorios ────────────────────────────────────────────────────────────

export async function openReminderForm({ entity, defaults = {}, onSaved } = {}) {
  const editing = !!entity;
  const ctxBiz = contextBusiness();
  const bizIdDefault = entity?.business_id ?? ctxBiz?.id ?? '';
  const attachCapture = { file: null };
  const attachFields = await attachmentFields('reminder', entity, attachCapture);

  const result = await formModal({
    title: editing ? 'Editar recordatorio' : 'Nuevo recordatorio',
    fields: [
      ...(!ctxBiz ? [{
        name: 'business_id', label: 'Emprendimiento (opcional — vacío = General)', type: 'select',
        options: [{ value: '', label: 'General (sin emprendimiento)' }, ...businessOptions(entity ? bizKeyById(entity.business_id) : null)], value: String(bizIdDefault ?? ''),
      }] : [{ name: 'business_id', type: 'hidden', value: String(bizIdDefault ?? '') }]),
      { name: 'text', label: 'Recordatorio', type: 'text', required: true, placeholder: 'Ej: Enviar presupuesto a Boutique Pérez', value: entity?.text || defaults.text || '' },
      { name: 'due_date', label: 'Fecha límite (opcional)', type: 'date', value: entity?.due_date || defaults.due_date || '' },
      { name: 'contact_id', label: 'Contacto vinculado (opcional)', type: 'contact', value: entity?.contact_id || defaults.contact_id || '', selectedLabel: entity?.contact_name || '', businessId: bizIdDefault, loader: contactsLoader() },
      ...attachFields,
    ],
    submitLabel: editing ? 'Guardar cambios' : 'Crear recordatorio',
    onSubmit: async (values) => {
      const payload = { ...values };
      delete payload.attach_file;
      delete payload.attach_info;
      payload.business_id = payload.business_id ? Number(payload.business_id) : null;
      if (payload.contact_id) payload.contact_id = Number(payload.contact_id);
      const saved = editing ? await api.put(`reminders/${entity.id}`, payload) : await api.post('reminders', payload);
      if (attachCapture.file && saved?.id) {
        try {
          await uploadAttachment('reminder', saved.id, attachCapture.file);
          attachCapture.file = null;
        } catch (error) {
          toast(error.message || 'No se pudo subir el adjunto', 'err', 4500);
        }
      }
      toast(editing ? 'Recordatorio actualizado' : 'Recordatorio creado ✓');
      refreshCounts();
      loadPendings();
      return true;
    },
  });
  if (result && onSaved) onSaved();
}

async function attachmentFields(entityType, entity, capture) {
  if (entity) {
    try {
      const { items } = await loadAttachments(entityType, entity.id);
      if (items.length) {
        return [{
          name: 'attach_info',
          label: 'Adjunto (1/1)',
          type: 'text',
          value: 'Ya tiene un adjunto',
          hint: 'Eliminá el archivo desde la ficha de detalle para reemplazarlo.',
        }];
      }
    } catch (error) {
      toast(`No se pudo revisar el adjunto actual: ${error.message || 'error'}`, 'err');
    }
  }
  return [{
    name: 'attach_file',
    label: 'Adjuntar archivo',
    type: 'file',
    accept: '*/*',
    capture,
    hint: `Cualquier tipo de archivo, hasta ${MAX_FILE_MB} MB (1 archivo por ítem).`,
  }];
}

// ── Contactos ────────────────────────────────────────────────────────────────

export async function openContactForm({ entity, defaults = {}, onSaved } = {}) {
  const editing = !!entity;
  const ctxBiz = contextBusiness();
  const bizKey = entity ? bizKeyById(entity.business_id) : (ctxBiz?.key || state.businesses[0]?.key);
  const cats = CONTACT_CATS[bizKey] || CONTACT_CATS.general;

  const result = await formModal({
    title: editing ? 'Editar contacto' : 'Nuevo contacto',
    fields: [
      ...(!ctxBiz && !entity ? [{
        name: 'business_id', label: 'Emprendimiento (opcional — vacío = General)', type: 'select',
        options: [{ value: '', label: 'General (sin emprendimiento)' }, ...businessOptions(null)], value: String(entity?.business_id ?? ctxBiz?.id ?? ''),
      }] : [{ name: 'business_id', type: 'hidden', value: String(entity?.business_id ?? ctxBiz?.id ?? state.businesses[0]?.id ?? '') }]),
      { name: 'name', label: 'Nombre', type: 'text', required: true, placeholder: 'Ej: Boutique Pérez', value: entity?.name || defaults.name || '' },
      { name: 'phone', label: 'Teléfono (WhatsApp)', type: 'text', required: true, placeholder: 'Ej: 11 5555 4444', hint: 'Formato libre: normalizamos a WhatsApp automáticamente.', value: entity?.phone || defaults.phone || '' },
      { name: 'category', label: 'Categoría', type: 'combo', allowFree: true, options: cats.map((c) => ({ value: c, label: c.charAt(0).toUpperCase() + c.slice(1) })), value: entity?.category || defaults.category || cats[0], hint: 'Escribí para buscar o crear una categoría propia.' },
      { name: 'category_detail', label: 'Detalle de la categoría', type: 'text', placeholder: 'Ej: Revendedor del interior', maxlength: 120, value: entity?.category_detail || '', visibleIf: (v) => !!v.category && (v.category.toLowerCase() === 'otros' || !cats.includes(v.category.toLowerCase())) },
      { name: 'address', label: 'Dirección (opcional)', type: 'text', placeholder: 'Calle, ciudad', value: entity?.address || '' },
      { name: 'note', label: 'Nota interna (opcional)', type: 'textarea', value: entity?.note || '' },
    ],
    submitLabel: editing ? 'Guardar cambios' : 'Guardar contacto',
    onSubmit: async (values) => {
      const payload = { ...values };
      payload.business_id = payload.business_id ? Number(payload.business_id) : null;
      if (editing) await api.put(`contacts/${entity.id}`, payload);
      else await api.post('contacts', payload);
      toast(editing ? 'Contacto actualizado' : 'Contacto guardado ✓');
      refreshCounts();
      return true;
    },
  });
  if (result && onSaved) onSaved();
}

// ── Acciones de estado (RF-13/17/18) ─────────────────────────────────────────

export async function completeEntity(kind, entity, onDone) {
  const statusMap = { event: 'completado', note: 'resuelta', reminder: 'resuelto' };
  await api.post(`${kind}s/${entity.id}/status`, withActor({ status: statusMap[kind] }));
  toast('Marcado como resuelto ✓');
  afterChange(onDone);
}

export async function cancelWithReason(kind, entity, onDone, { okLabel = 'Tachar' } = {}) {
  const reason = await reasonDialog({
    title: `Tachar: ${entityTitle(kind, entity)}`,
    okLabel,
    placeholder: 'Ej: quedó acreditado, se reprogramó, se canceló…',
  });
  if (reason === null) return;
  const statusMap = { event: 'cancelado', note: 'cancelada', reminder: 'cancelado' };
  await api.post(`${kind}s/${entity.id}/status`, withActor({ status: statusMap[kind], reason }));
  toast('Tachado con motivo registrado');
  afterChange(onDone);
}

export async function pauseReminder(entity, onDone) {
  const reason = await reasonDialog({
    title: 'Pausar recordatorio',
    okLabel: 'Pausar',
    placeholder: 'Ej: el cliente pidió esperar hasta fin de mes…',
  });
  if (reason === null) return;
  await api.post(`reminders/${entity.id}/status`, withActor({ status: 'pausado', reason }));
  toast('Recordatorio pausado');
  afterChange(onDone);
}

export async function resumeReminder(entity, onDone) {
  await api.post(`reminders/${entity.id}/status`, withActor({ status: 'activo', reason: 'Reactivado' }));
  toast('Recordatorio reactivado');
  afterChange(onDone);
}

export async function confirmEvent(entity, onDone) {
  await api.post(`events/${entity.id}/status`, withActor({ status: 'confirmado' }));
  toast('Evento confirmado ✓');
  afterChange(onDone);
}

export async function deleteEntity(kind, entity, onDone) {
  const go = await confirmDialog({
    title: 'Eliminar',
    message: `¿Eliminar "${entityTitle(kind, entity)}"? Podés deshacerlo después desde Historial.`,
    okLabel: 'Eliminar',
    danger: true,
  });
  if (!go) return;
  await api.del(`${kind}s/${entity.id}`);
  if (state.mode === 'local' && ['note', 'reminder'].includes(kind)) {
    await deleteLocalAttachment({ entity_type: kind, entity_id: entity.id });
  }
  toast('Eliminado — podés deshacerlo desde Historial', 'warn', 4200);
  afterChange(onDone);
}

export async function archiveEntity(kind, entity, onDone) {
  await api.post(`${kind}s/${entity.id}/archive`, withActor({}));
  toast('Archivado — lo encontrás en el filtro "Archivados"');
  afterChange(onDone);
}

export async function unarchiveEntity(kind, entity, onDone) {
  await api.post(`${kind}s/${entity.id}/unarchive`, withActor({}));
  toast('Restaurado ✓');
  afterChange(onDone);
}

/** Duplicar (RF-54): copia el ítem con estado fresco, pensado para agenda repetitiva. */
export async function cloneEntity(kind, entity, onDone) {
  const copy = await api.post(`${kind}s/${entity.id}/clone`, withActor({}));
  toast(`Duplicado: "${entityTitle(kind, copy)}" ✓`);
  afterChange(onDone);
  return copy;
}

function afterChange(onDone) {
  refreshCounts();
  loadPendings();
  onDone?.();
}

export function entityTitle(kind, e) {
  return e?.title || e?.name || e?.text || e?.label || (e?.body ? e.body.slice(0, 50) : `#${e?.id}`);
}

// ── Ficha de detalle ─────────────────────────────────────────────────────────

export function openDetail(kind, item, { onChanged } = {}) {
  const biz = businessByKey(bizKeyById(item.business_id));
  const occurrence = kind === 'event' && item.recurring && item.original_date;
  const footer = el('div', { class: 'form-actions', style: { flexWrap: 'wrap', justifyContent: 'flex-start', gap: '8px' } });
  const { close } = openModal({
    title: el('span', {}, 'Cargando…'),
    footer,
  });

  const refresh = async () => {
    const fresh = await api.get(`${kind}s/${item.id}`).catch(() => null);
    if (!fresh) { close(); onChanged?.(); return; }
    render(fresh);
  };

  const action = async (fn) => { await fn(kind, item, () => { close(); onChanged?.(); }); };

  async function renderBody(e) {
    const isCancelled = ['cancelado', 'cancelada'].includes(e.status);
    const isPaused = e.status === 'pausado';
    const rows = [];
    rows.push([el('span', {}, 'Tipo'), el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
      typeBadge(kind === 'event' ? e.type : kind),
      biz ? el('span', { class: 'badge badge-biz' }, biz.name) : null,
      el('span', { class: 'badge badge-biz' }, statusLabel(e.status)),
    )]);
    if (kind === 'event') {
      rows.push(['Cuándo', `${fmtDate(occurrence ? item.date : e.date, { dow: true })} · ${e.start_time}${e.end_time ? `–${e.end_time}` : e.duration_min ? ` (${e.duration_min} min)` : ''}`]);
      if (occurrence && item.date !== item.original_date)
        rows.push([t('Fecha original'),fmtDate(item.original_date)]);
      const REPEATS = { daily: 'Todos los días', weekly: 'Semanalmente', monthly: 'Mensualmente' };
      if (e.recurrence && e.recurrence !== 'none') {
        rows.push(['Repite', `${REPEATS[e.recurrence] || e.recurrence}${e.recurrence_end ? ` — hasta ${fmtDate(e.recurrence_end)}` : ' (sin fecha de fin)'}`]);
      }
    }
    if (kind === 'note') {
      rows.push(['Nota', e.body]);
      if (e.date) rows.push(['Fecha', fmtDate(e.date, { dow: true })]);
    }
    if (kind === 'reminder') {
      rows.push(['Vence', e.due_date ? relativeDay(e.due_date) : 'sin fecha límite']);
    }
    if (kind === 'contact') {
      rows.push(['Teléfono', e.phone]);
      if (e.address) rows.push(['Dirección', e.address]);
      if (e.category) rows.push(['Categoría', e.category_detail ? `${e.category} — ${e.category_detail}` : e.category]);
      if (e.note) rows.push(['Nota', e.note]);
    }
    if (e.details) rows.push(['Detalles', e.details]);
    if (e.contact_name) rows.push(['Contacto', e.contact_name]);
    if (isCancelled || isPaused || ['completado', 'resuelto', 'resuelta'].includes(e.status)) {
      rows.push([isPaused ? 'Pausado' : 'Cierre', `${e.status_reason || '—'} · ${e.status_at ? fmtDate(e.status_at.slice(0, 10)) : ''}`]);
    }
    rows.push(['Creado', fmtDate((e.created_at || '').slice(0, 10))]);

    const body = el('div', {});
    if (occurrence) body.append(el('p', {class:'alert-inline'}, t('Las demás acciones afectan a toda la serie.')));
    if (isCancelled || isPaused) {
      body.append(el('div', { class: 'alert-inline' }, ico('warn'), el('span', {},
        el('b', {}, isPaused ? 'Pausado: ' : 'Tachado: '), e.status_reason || '—',
        el('span', { style: { color: 'var(--k-ink-3)' } }, e.status_at ? ` · ${fmtDate(e.status_at.slice(0, 10))}` : ''))));
    }
    const dl = el('dl', { class: 'detail-grid', style: { margin: '8px 0 4px' } });
    for (const [k, v] of rows) {
      dl.append(el('dt', {}, k), el('dd', {}, v));
    }
    body.append(dl);
    if (kind === 'note' || kind === 'reminder') {
      const section = await buildAttachmentSection(kind, e, { onChanged: () => refresh() });
      if (section) body.append(section);
    }
    return body;
  }

  // Reconstruir modal con contenido dinámico
  const modalBox = document.querySelector('.modal-overlay:last-child .modal');
  async function render(e) {
    modalBox.querySelector('.modal-title').replaceChildren(entityTitle(kind, e));
    // limpiar todo excepto título y footer
    for (const child of [...modalBox.children]) {
      if (!child.classList.contains('modal-title') && child !== footer) child.remove();
    }
    modalBox.insertBefore(await renderBody(e), footer);
    footer.replaceChildren();

    const canManageNow = canManage(); // D-25: eliminar es solo admin (D-21 mantiene la edición universal)
    if (kind === 'contact') {
      footer.append(el('a', { class: 'wa-btn', href: waLink(e.phone), target: '_blank', rel: 'noopener' }, waSvg(), 'WhatsApp'));
    }
    if (kind !== 'calculation') {
      footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(cloneEntity) }, ico('plus'), 'Duplicar'));
    }
    if (kind === 'event') {
      if (canEdit() && canMoveDate(item)) footer.append(el('button', {class:'btn', onclick:() => {
        close();
        moveDate(item, onChanged);
      }}, ico('calendar'), t('Mover solo esta cita')));
      footer.append(el('button', { class: 'btn btn-ghost', onclick: () => { close(); openEventForm({ entity: e, onSaved: onChanged }); } }, ico('edit'), e.recurrence && e.recurrence !== 'none' ? t('Editar serie') : 'Editar'));
      if (e.status === 'pendiente') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(confirmEvent) }, ico('check'), 'Confirmar'));
      if (!['completado', 'cancelado'].includes(e.status)) footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action((k, ent, done) => completeEntity(k, ent, done)) }, ico('save'), 'Completar'));
      if (e.status !== 'cancelado') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(cancelWithReason) }, ico('x'), 'Tachar'));
    }
    if (kind === 'note') {
      footer.append(el('button', { class: 'btn btn-ghost', onclick: () => { close(); openNoteForm({ entity: e, onSaved: onChanged }); } }, ico('edit'), 'Editar'));
      if (e.status === 'activa') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action((k, ent, done) => completeEntity(k, ent, done)) }, ico('check'), 'Resolver'));
      if (e.status !== 'cancelada') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(cancelWithReason) }, ico('x'), 'Tachar'));
    }
    if (kind === 'reminder') {
      footer.append(el('button', { class: 'btn btn-ghost', onclick: () => { close(); openReminderForm({ entity: e, onSaved: onChanged }); } }, ico('edit'), 'Editar'));
      if (e.status === 'activo') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(pauseReminder) }, ico('pause'), 'Pausar'));
      if (e.status === 'pausado') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(resumeReminder) }, ico('play'), 'Reactivar'));
      if (!['resuelto', 'cancelado'].includes(e.status)) footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action((k, ent, done) => completeEntity(k, ent, done)) }, ico('check'), 'Resolver'));
      if (e.status !== 'cancelado') footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(cancelWithReason) }, ico('x'), 'Tachar'));
    }
    if (kind === 'contact') {
      footer.append(el('button', { class: 'btn btn-ghost', onclick: () => { close(); openContactForm({ entity: e, onSaved: onChanged }); } }, ico('edit'), 'Editar'));
      footer.append(el('button', { class: 'btn btn-ghost', onclick: () => { close(); openEventForm({ defaults: { contact_id: e.id, title: `Cita con ${e.name}` }, onSaved: onChanged }); } }, ico('calendar'), 'Agendar cita'));
    }
    if (!e.archived) footer.append(el('button', { class: 'btn btn-ghost', onclick: () => action(archiveEntity) }, ico('save'), 'Archivar'));
    if (canManageNow) footer.append(el('button', { class: 'btn btn-ghost', style: { color: 'var(--k-danger)' }, onclick: () => action(deleteEntity) }, ico('trash'), 'Eliminar'));
  }

  api.get(`${kind}s/${item.id}`).then((fresh) => render(fresh || item)).catch(() => render(item));
}

export function statusLabel(status) {
  return {
    pendiente: 'Pendiente', confirmado: 'Confirmado', completado: 'Completado', cancelado: 'Cancelado',
    activa: 'Activa', resuelta: 'Resuelta', activo: 'Activo', resuelto: 'Resuelto', pausado: 'Pausado',
  }[status] || status;
}

// ── helpers ──────────────────────────────────────────────────────────────────

function bizKeyById(id) {
  return state.businesses.find((b) => Number(b.id) === Number(id))?.key || '';
}

export function waSvg() {
  const s = el('span', { style: { display: 'inline-flex' } });
  s.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 2a8 8 0 1 1-4.1 14.9l-.5-.3-2.9.8.8-2.8-.3-.5A8 8 0 0 1 12 4Zm-3.1 4.2c-.2 0-.5 0-.7.3-.2.3-.9.9-.9 2.1s.9 2.5 1 2.6c.1.2 1.8 2.9 4.4 3.9 2.2.9 2.6.7 3.1.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3l-1.7-.8c-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1-.7-.3-1.4-.7-2-1.3-.5-.5-1-1.1-1.4-1.7-.1-.2 0-.4.1-.5l.5-.6c.1-.2.2-.3.3-.5.1-.2 0-.4 0-.5L9.6 8.6c-.2-.4-.4-.4-.6-.4h-.1Z"/></svg>';
  return s.firstElementChild;
}
