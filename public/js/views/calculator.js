/**
 * Kairós — views/calculator.js · Calculadora comercial (RF-19..22).
 * Parser server-side (sin eval, D-05); guardado con etiqueta, contacto,
 * vencimiento y recordatorio automático del acuerdo de pago.
 */
import { el, clear, ico, toast, typeBadge } from '../ui.js';
import { formModal } from '../forms.js';
import {
  api, state, canEdit, contextBusiness, bizQuery, businessByKey, relativeDay, withActor, waLink,
} from '../store.js';
import { openDetail, deleteEntity, archiveEntity, waSvg as waIcon } from './entity-forms.js';

function contactsLoader() {
  return async (bizId) => {
    if (!bizId) return [];
    const key = state.businesses.find((b) => Number(b.id) === Number(bizId))?.key;
    if (!key) return [];
    try {
      const { items } = await api.get(`contacts?limit=300&business=${key}`);
      return items;
    } catch { return []; }
  };
}

export async function calculatorPage(container) {
  const ctxBiz = contextBusiness();
  const bizFilter = state.context !== 'general';

  let expr = '';
  let result = null;
  let error = '';

  const head = el('div', { class: 'page-head' },
    el('h1', { class: 'page-title' }, ico('calc', 'ico'), el('span', {}, 'Calculadora')));

  const layout = el('div', { class: 'calc-layout' });

  // ── Calculadora ────────────────────────────────────────────────────────────
  const calcCard = el('div', { class: 'card card-pad' });
  const exprView = el('div', { class: 'calc-expr' }, '\u00A0');
  const resultView = el('div', { class: 'calc-result' }, '0');
  const errView = el('div', { class: 'calc-err', style: { display: 'none' } });
  const display = el('div', { class: 'calc-display' }, exprView, resultView, errView);
  const pad = el('div', { class: 'calc-pad' });

  const keys = [
    ['C', 'clear'], ['(', 'op'], [')', 'op'], ['÷', 'op'],
    ['7'], ['8'], ['9'], ['×', 'op'],
    ['4'], ['5'], ['6'], ['-', 'op'],
    ['1'], ['2'], ['3'], ['+', 'op'],
    ['%'], ['0'], ['.'], ['=', 'eq'],
  ];
  for (const [k, kind] of keys) {
    pad.append(el('button', {
      class: `calc-key ${kind || ''}`,
      'data-key': k,
      onclick: () => press(k),
    }, k));
  }

  const saveBtn = el('button', { class: 'btn btn-ghost', onclick: saveFlow }, ico('save'), 'Guardar');
  calcCard.append(display, pad, el('div', { class: 'calc-save' }, saveBtn));

  // ── Historial de cálculos ──────────────────────────────────────────────────
  const histCard = el('div', { class: 'card card-pad calc-history' });
  const histRows = el('div', { class: 'rows', style: { marginTop: '10px' } });
  histCard.append(el('h2', { style: { fontSize: '13px', letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--k-ink-3)', fontWeight: 700 } }, 'Cálculos guardados'), histRows);

  layout.append(calcCard, histCard);
  container.append(head, layout);

  function press(k) {
    errView.style.display = 'none';
    if (k === 'C') { expr = ''; result = null; }
    else if (k === '=') { evaluateRemote(); return; }
    else expr += k;
    renderDisplay();
  }

  function renderDisplay() {
    exprView.textContent = expr || '\u00A0';
    resultView.textContent = result !== null ? `$${result}` : '0';
  }

  async function evaluateRemote() {
    if (!expr.trim()) return;
    try {
      const res = await api.post('calc/evaluate', { expression: expr });
      result = res.result;
      error = '';
      renderDisplay();
    } catch (e) {
      result = null;
      errView.textContent = e.errors?.expression || e.message || 'Operación inválida';
      errView.style.display = 'block';
    }
  }

  async function saveFlow() {
    if (!expr.trim()) { toast('Ingresá una operación primero', 'warn'); return; }
    if (result === null) await evaluateRemote();
    if (result === null) return;
    const ctxBiz2 = contextBusiness();
    const saved = await formModal({
      title: 'Guardar cálculo',
      fields: [
        ...(bizFilter ? [] : [{
          name: 'business_id', label: 'Emprendimiento (opcional — vacío = General)', type: 'select',
          options: [{ value: '', label: 'General (sin emprendimiento)' }, ...state.businesses.map((b) => ({ value: String(b.id), label: b.name }))], value: '',
        }]),
        { name: 'label', label: 'Etiqueta', type: 'text', placeholder: 'Ej: Venta mayorista Laura / Seña depto', value: '' },
        { name: 'due_date', label: 'Vencimiento del acuerdo (opcional)', type: 'date', hint: 'Si lo indicás, podés crear un recordatorio diario del cobro.' },
        { name: 'contact_id', label: 'Contacto (opcional)', type: 'contact', value: '', selectedLabel: '', businessId: ctxBiz2?.id || '', loader: contactsLoader() },
        { name: 'create_reminder', label: 'Recordatorio diario hasta acreditar', type: 'select', options: [{ value: 'si', label: 'Sí, crear recordatorio' }, { value: 'no', label: 'No' }], value: 'no' },
      ],
      submitLabel: 'Guardar cálculo',
      onSubmit: async (values) => {
        const payload = {
          expression: expr,
          label: values.label,
          due_date: values.due_date || null,
          create_reminder: values.create_reminder === 'si' && !!values.due_date,
          business_id: (values.business_id || ctxBiz2?.id) ? Number(values.business_id || ctxBiz2?.id) : null,
          contact_id: values.contact_id ? Number(values.contact_id) : null,
        };
        await api.post('calculations', payload);
        toast('Cálculo guardado ✓' + (payload.create_reminder ? ' — recordatorio creado' : ''));
        refreshHistory();
        return true;
      },
    });
    if (saved) { expr = ''; result = null; renderDisplay(); }
  }

  // Atajos de teclado mientras la vista está activa
  const onKey = (e) => {
    if (e.target.matches('input, textarea, select')) return;
    if (/^[0-9+\-().%]$/.test(e.key)) { expr += e.key; renderDisplay(); e.preventDefault(); }
    else if (e.key === '*') { expr += '×'; renderDisplay(); e.preventDefault(); }
    else if (e.key === '/') { expr += '÷'; renderDisplay(); e.preventDefault(); }
    else if (e.key === 'Enter' || e.key === '=') { evaluateRemote(); e.preventDefault(); }
    else if (e.key === 'Backspace') { expr = expr.slice(0, -1); renderDisplay(); e.preventDefault(); }
    else if (e.key === 'Escape') { expr = ''; result = null; renderDisplay(); }
  };
  document.addEventListener('keydown', onKey);
  // Cleanup cuando la vista se reemplaza
  new MutationObserver((_, obs) => {
    if (!container.isConnected) { document.removeEventListener('keydown', onKey); obs.disconnect(); }
  }).observe(document.body, { childList: true });

  async function refreshHistory() {
    const { items } = await api.get(`calculations?${bizQuery({ limit: 60 })}`);
    clear(histRows);
    if (!items.length) {
      histRows.append(el('div', { class: 'empty' }, el('p', {}, 'Los cálculos que guardes aparecen acá con fecha, operador y su recordatorio si lo creaste.')));
      return;
    }
    for (const c of items) {
      const biz = businessByKey(c.business_key);
      histRows.append(el('div', { class: 'row-card card', style: { cursor: 'default' } },
        el('div', { class: 'row-main' },
          el('div', { class: 'row-title' },
            c.label || c.expression,
            typeBadge('calculation'),
            !bizFilter && biz ? el('span', { class: 'badge badge-biz' }, biz.name) : null),
          el('div', { class: 'row-sub' }, `${c.expression} = $${c.result}`),
          el('div', { class: 'row-sub', style: { fontSize: '11.5px' } },
            `${relativeDay(c.created_at.slice(0, 10))}`,
            c.due_date ? ` · vence ${relativeDay(c.due_date)}` : '',
            c.contact_name ? ` · ${c.contact_name}` : '',
            c.reminder_id ? ` · 🔔` : '')),
        el('div', { class: 'row-actions' },
          // FEATURE: Botón WhatsApp en la card con el mensaje de deuda del emprendimiento
          // ("Hola {contacto}! ... saldo pendiente: ${total}") — plantilla editable en Preferencias.
          c.contact_phone ? el('a', {
            class: 'wa-btn',
            href: waLink(c.contact_phone, { key: 'debt', contact_name: c.contact_name, amount: c.result }),
            target: '_blank',
            rel: 'noopener',
            title: `WhatsApp a ${c.contact_name}`,
            onclick: (e) => e.stopPropagation(),
          }, waIcon(), 'WhatsApp') : null,
          canEdit() ? el('button', { class: 'btn-icon', title: 'Editar', onclick: (e) => { e.stopPropagation(); openCalcEdit(c); } }, ico('edit')) : null,
          canEdit() ? el('button', { class: 'btn-icon', title: 'Archivar', onclick: (e) => { e.stopPropagation(); archiveEntity('calculation', c, refreshHistory); } }, ico('save')) : null,
          canEdit() ? el('button', { class: 'btn-icon', title: 'Eliminar', style: { color: 'var(--k-danger)' }, onclick: (e) => { e.stopPropagation(); deleteEntity('calculation', c, refreshHistory); } }, ico('trash')) : null),
      ));
    }
  }

  /** Edición de cálculo guardado (gestión completa RF-45): expresión, etiqueta, contacto y vencimiento. */
  async function openCalcEdit(c) {
    await formModal({
      title: 'Editar cálculo',
      fields: [
        { name: 'expression', label: 'Operación', type: 'text', required: true, value: c.expression, hint: 'Se re-valida y re-calcula al guardar.' },
        { name: 'label', label: 'Etiqueta', type: 'text', value: c.label || '' },
        { name: 'due_date', label: 'Vencimiento (opcional)', type: 'date', value: c.due_date || '' },
        { name: 'contact_id', label: 'Contacto (opcional)', type: 'contact', value: c.contact_id || '', selectedLabel: c.contact_name || '', businessId: c.business_id, loader: contactsLoader() },
        { name: 'create_reminder', label: 'Recordatorio diario hasta acreditar', type: 'select', options: [{ value: 'si', label: 'Sí, mantener/crear recordatorio' }, { value: 'no', label: 'No, quitar recordatorio' }], value: c.reminder_id ? 'si' : 'no', hint: 'Podés agregarlo, actualizarlo o quitarlo al editar el cobro.' },
      ],
      submitLabel: 'Guardar cambios',
      onSubmit: async (values) => {
        const payload = { ...values };
        if (payload.contact_id) payload.contact_id = Number(payload.contact_id);
        payload.create_reminder = payload.create_reminder === 'si';
        await api.put(`calculations/${c.id}`, payload);
        toast('Cálculo actualizado ✓');
        refreshHistory();
        return true;
      },
    });
  }

  await refreshHistory();
}
