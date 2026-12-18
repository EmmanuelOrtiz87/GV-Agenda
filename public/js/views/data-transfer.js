/**
 * Kairós — views/data-transfer.js · Diálogos de export/import (RF-46).
 * Reusados por Historial y por el panel Configuración → Datos.
 */
import { el, ico, toast, openModal } from '../ui.js';
import { api, state, loadBootstrap } from '../store.js';

export function exportDialog({ onChanged } = {}) {
  const PARTS = [
    ['businesses', 'Emprendimientos (con logos)'],
    ['contacts', 'Contactos'],
    ['events', 'Eventos del calendario'],
    ['notes', 'Notas'],
    ['reminders', 'Recordatorios'],
    ['calculations', 'Cálculos guardados'],
  ];
  let format = 'json';
  const boxes = [];

  const partsBox = el('div', { class: 'export-parts' });
  for (const [key, label] of PARTS) {
    const cb = el('input', { type: 'checkbox', checked: true });
    boxes.push({ key, cb });
    partsBox.append(el('label', {}, cb, label));
  }
  const seg = el('div', { class: 'seg', style: { marginBottom: '14px' } });
  const fmtBtns = {};
  for (const f of ['json', 'csv', 'xml']) {
    fmtBtns[f] = el('button', {
      class: f === format ? 'active' : '',
      onclick: () => {
        format = f;
        for (const [k, b] of Object.entries(fmtBtns)) b.classList.toggle('active', k === f);
        if (format !== 'json') {
          let firstSet = false;
          for (const { cb } of boxes) {
            if (cb.checked && !firstSet) firstSet = true;
            else cb.checked = false;
          }
        }
      },
    }, f.toUpperCase());
    seg.append(fmtBtns[f]);
  }

  const warn = el('p', { style: { fontSize: '12px', color: 'var(--k-ink-3)', marginTop: '10px' } },
    format === 'json'
      ? 'JSON: elegí las partes que quieras — es el formato de ida y vuelta para backup/migración.'
      : 'CSV/XML exportan una sola parte por archivo (ideal para planillas y otras herramientas).');

  const footer = el('div', { class: 'form-actions' });
  const { close } = openModal({ title: 'Exportar datos', body: el('div', {}, seg, partsBox, warn), footer });
  footer.append(
    el('button', { class: 'btn btn-ghost', onclick: close }, 'Cancelar'),
    el('button', {
      class: 'btn',
      onclick: () => {
        const parts = boxes.filter(({ cb }) => cb.checked).map(({ key }) => key);
        if (!parts.length) { toast('Elegí al menos una parte', 'warn'); return; }
        const url = `/api/export?format=${format}&parts=${parts.join(',')}`;
        const a = el('a', { href: url, download: '' });
        document.body.append(a);
        a.click();
        a.remove();
        close();
        toast(`Exportado (${format.toUpperCase()}: ${parts.join(', ')})`);
      },
    }, ico('download'), 'Descargar'),
  );
}

export function importDialog({ onChanged } = {}) {
  const input = el('input', { type: 'file', accept: '.json,.csv,application/json,text/csv' });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.csv')) return importCsvFile(file, { onChanged });
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      toast('El archivo no es JSON válido', 'err');
      return;
    }
    const PARTS = [
      ['businesses', 'Emprendimientos'],
      ['contacts', 'Contactos'],
      ['events', 'Eventos'],
      ['notes', 'Notas'],
      ['reminders', 'Recordatorios'],
      ['calculations', 'Cálculos'],
    ];
    const available = PARTS.filter(([key]) => Array.isArray(data[key]));
    if (!available.length) { toast('El JSON no tiene partes reconocidas', 'err'); return; }

    const partsBox = el('div', { class: 'export-parts' });
    for (const [key, label] of available) {
      partsBox.append(el('label', {},
        el('input', { type: 'checkbox', checked: true, 'data-part': key }),
        `${label} (${data[key].length})`));
    }
    const footer = el('div', { class: 'form-actions' });
    const { close } = openModal({
      title: 'Importar desde JSON',
      body: el('div', {},
        el('div', { class: 'alert-inline' }, ico('warn'),
          el('span', {}, 'Las partes que elijas se ', el('b', {}, 'reemplazan por completo'), ` con lo que venga en "${file.name}". Las partes NO marcadas quedan intactas.`)),
        partsBox),
      footer,
    });
    footer.append(
      el('button', { class: 'btn btn-ghost', onclick: close }, 'Cancelar'),
      el('button', {
        class: 'btn',
        onclick: async () => {
          const parts = [...partsBox.querySelectorAll('input:checked')].map((i) => i.dataset.part);
          if (!parts.length) { toast('Elegí al menos una parte', 'warn'); return; }
          try {
            await api.post('import', { data, parts, actor: state.operator });
            toast(`Importado: ${parts.join(', ')} ✓`);
            await loadBootstrap();
            close();
            onChanged?.();
          } catch (e) {
            toast(`Error al importar: ${e.payload?.message || e.message}`, 'err', 5000);
          }
        },
      }, ico('upload'), 'Importar'),
    );
  });
  input.click();
}

async function importCsvFile(file, { onChanged } = {}) {
  const text = await file.text();
  const ENTITIES = [
    ['contacts', 'Contactos (name, phone, address, category, business)'],
    ['events', 'Eventos (type, title, date, start_time, end_time, duration_min, details)'],
    ['notes', 'Notas (title, body, date)'],
    ['reminders', 'Recordatorios (text, due_date)'],
  ];
  const bizSel = el('select', {},
    state.businesses.map((b) => el('option', { value: String(b.id) }, b.name)));
  const entitySel = el('select', {}, ENTITIES.map(([v, l]) => el('option', { value: v }, l)));
  const bizField = el('div', { class: 'field' }, el('label', {}, 'Emprendimiento destino *'), bizSel);
  const footer = el('div', { class: 'form-actions' });
  const { close } = openModal({
    title: 'Importar CSV',
    body: el('div', {},
      el('div', { class: 'alert-inline' }, ico('warn'),
        el('span', {}, 'Se agregan filas nuevas (las existentes no se tocan). Las filas inválidas se reportan y se omiten.')),
      el('div', { class: 'field' }, el('label', {}, 'Qué importá'), entitySel),
      bizField),
    footer,
  });
  entitySel.addEventListener('change', () => { bizField.style.display = entitySel.value === 'contacts' ? 'none' : 'block'; });
  footer.append(
    el('button', { class: 'btn btn-ghost', onclick: close }, 'Cancelar'),
    el('button', {
      class: 'btn',
      onclick: async () => {
        try {
          const res = await api.post('import/csv', { entity: entitySel.value, text, business_id: Number(bizSel.value), actor: state.operator });
          toast(`CSV importado: ${res.imported} filas${res.errors.length ? ` · ${res.errors.length} con error (líneas ${res.errors.map((e) => e.line).join(', ')})` : ''}`, res.errors.length ? 'warn' : 'ok', 6000);
          await loadBootstrap();
          close();
          onChanged?.();
        } catch (e) {
          toast(`Error: ${e.errors ? Object.values(e.errors).join('; ') : e.message}`, 'err', 5000);
        }
      },
    }, ico('upload'), 'Importar CSV'),
  );
}
