/**
 * Kairós — forms.js · Fábrica de formularios con validación inline.
 * Espeja las reglas del server (D-13) y muestra errores por campo (400).
 * Incluye picker de contactos con búsqueda incremental (RF-48) que se
 * re-carga al cambiar el emprendimiento del formulario (fix bug notas).
 */
import { el, openModal, toast, ico } from './ui.js';
import { ApiError, withActor, api } from './store.js';

/**
 * fields: [{name, label, type: text|textarea|select|date|time|number|hidden|contact,
 *           required, requiredIf, placeholder, options:[{value,label}], half, min, max, hint, value,
 *           loader: async (bizId) => [{id,name,phone}], businessRef: 'business_id'}]
 * onSubmit: async (values) => entidad guardada (throw ApiError → errores inline).
 */
export function formModal({ title, fields, submitLabel = 'Guardar', onSubmit }) {
  return new Promise((resolve) => {
    const form = el('form', { novalidate: true });
    const inputs = {};
    const pickers = [];

    for (const f of fields) {
      if (f.type === 'hidden') continue;

      let input;
      if (f.type === 'textarea') {
        input = el('textarea', { placeholder: f.placeholder || '', maxlength: f.maxlength || null });
        input.value = f.value ?? '';
      } else if (f.type === 'select') {
        input = el('select', {}, (f.options || []).map((o) =>
          el('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)));
      } else if (f.type === 'contact') {
        input = buildContactPicker(f, pickers);
      } else if (f.type === 'logo') {
        input = buildLogoPicker(f);
      } else if (f.type === 'emoji') {
        input = buildEmojiPicker(f);
      } else if (f.type === 'combo') {
        input = buildComboPicker(f);
      } else if (f.type === 'days') {
        input = buildDaysPicker(f);
      } else if (f.type === 'file') {
        input = el('input', { type: 'file', accept: f.accept || '*/*', multiple: !!f.multiple });
        if (f.capture) input.addEventListener('change', () => { f.capture.file = input.files?.[0] || null; });
      } else {
        input = el('input', { type: f.type || 'text', placeholder: f.placeholder || '', min: f.min, max: f.max });
        input.value = f.value ?? '';
      }
      input.name = f.name;
      inputs[f.name] = input;

      const labelChildren = [f.label];
      if (f.required) labelChildren.push(el('span', { class: 'req' }, ' *'));
      const fieldEl = el('div', { class: `field ${f.half ? 'half' : ''}` },
        el('label', {}, ...labelChildren),
        input,
        f.hint ? el('div', { style: { fontSize: '11.5px', color: 'var(--k-ink-3)', marginTop: '3px' } }, f.hint) : null,
        el('div', { class: 'field-err' }, 'Valor inválido.'));
      form.append(fieldEl);
    }
    for (const f of fields) {
      if (f.type === 'hidden') inputs[f.name] = { value: f.value, name: f.name };
    }
    // Los pickers necesitan el form montado para conectarse al select de negocio.
    for (const p of pickers) p.connect(form);

    // Campos condicionales (visibleIf): se muestran/ocultan según los valores actuales.
    const conditionalFields = fields.filter((f) => typeof f.visibleIf === 'function');
    function refreshVisibility() {
      const valuesNow = {};
      for (const f of fields) valuesNow[f.name] = inputs[f.name]?.value ?? '';
      for (const f of conditionalFields) {
        const input = inputs[f.name];
        const fieldEl = typeof input === 'object' && input?.closest
          ? input.closest('.field')
          : form.querySelector(`[data-field-name="${f.name}"]`)?.closest('.field');
        if (!fieldEl) continue;
        const show = !!f.visibleIf(valuesNow);
        fieldEl.style.display = show ? '' : 'none';
        fieldEl.dataset.hidden = show ? '' : '1';
      }
    }
    form.addEventListener('input', refreshVisibility);
    form.addEventListener('change', refreshVisibility);
    refreshVisibility();

    const footer = el('div', { class: 'form-actions' });
    const submit = el('button', { type: 'submit', class: 'btn' }, submitLabel);
    footer.append(
      el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { close(); resolve(null); } }, 'Cancelar'),
      submit,
    );
    // El footer vive DENTRO del form para que el submit (y Enter) funcionen.
    form.append(footer);
    const { close } = openModal({ title, body: form });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearErrors(form);

      const values = {};
      const missing = [];
      for (const f of fields) {
        const hidden = form.querySelector(`[data-field-name="${f.name}"]`)?.dataset.hidden === '1'
          || form.querySelector(`.field:has(> [name="${CSS.escape(f.name)}"])`)?.dataset.hidden === '1';
        if (hidden) continue;
        const raw = f.type === 'file' ? '' : (inputs[f.name]?.value ?? '').toString().trim();
        values[f.name] = raw;
        const required = typeof f.requiredIf === 'function' ? f.requiredIf(values) : f.required;
        if (required && !raw) missing.push(f.name);
      }
      if (missing.length) {
        for (const name of missing) markError(form, name, 'Este campo es obligatorio.');
        return;
      }

      submit.disabled = true;
      try {
        const result = await onSubmit(withActor(values));
        close();
        resolve(result);
      } catch (err) {
        submit.disabled = false;
        if (err instanceof ApiError && Object.keys(err.errors || {}).length) {
          for (const [field, msg] of Object.entries(err.errors)) markError(form, field, msg);
        } else {
          toast(err.message || 'No se pudo guardar', 'err');
        }
      }
    });

    // Foco inicial: saltear combos y pickers de contactos para no desplegar
    // listas tapando el formulario recién abierto (solo precarga el valor).
    setTimeout(() => {
      const all = form.querySelectorAll('input, textarea, select');
      const target = [...all].find((n) => !n.closest('.contact-picker')) || all[0];
      target?.focus();
    }, 60);
  });
}

function markError(form, name, msg) {
  const input = form.querySelector(`[name="${CSS.escape(name)}"]`);
  const field = input?.closest?.('.field');
  if (!field) return;
  field.classList.add('invalid');
  const err = field.querySelector('.field-err');
  if (err) err.textContent = msg;
}

function clearErrors(form) {
  for (const f of form.querySelectorAll('.field.invalid')) f.classList.remove('invalid');
}

/**
 * Combo-picker genérico (RF-60): reemplaza a los <select> — escribir filtra,
 * clic selecciona. Con allowFree:true el valor tipeado se acepta tal cual
 * (categorías libres); con false solo se elige de la lista.
 */
/**
 * Selector de días de la semana (chips Dom–Sáb multi-elección). El valor es la
 * lista de días como string "0,1,2..." — usado para días de atención.
 */
function buildDaysPicker(field) {
  const selected = new Set(
    String(field.value ?? '1,2,3,4,5,6').split(',').map((s) => Number(s.trim()))
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
  );
  const NAMES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const wrap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
  for (let i = 0; i < 7; i++) {
    const chip = el('button', {
      type: 'button',
      class: `filter-chip${selected.has(i) ? ' active' : ''}`,
      onclick: () => {
        if (selected.has(i)) selected.delete(i);
        else selected.add(i);
        chip.classList.toggle('active', selected.has(i));
      },
    }, NAMES[i]);
    wrap.append(chip);
  }
  Object.defineProperty(wrap, 'value', {
    get: () => [...selected].sort((a, b) => a - b).join(','),
    set: (v) => {
      selected.clear();
      for (const d of String(v ?? '').split(',').map(Number)) if (d >= 0 && d <= 6) selected.add(d);
      for (const [i, chip] of [...wrap.children].entries()) chip.classList.toggle('active', selected.has(i));
    },
  });
  wrap.name = field.name;
  return wrap;
}

function buildComboPicker(field) {
  const options = (field.options || []).map((o) => ({
    value: String(o.value ?? o),
    label: String(o.label ?? o.value ?? o),
  }));
  let selected = field.value != null ? String(field.value) : '';

  const input = el('input', {
    type: 'text',
    placeholder: field.placeholder || 'Escribí para buscar…',
    autocomplete: 'off',
  });
  const drop = el('div', {
    class: 'search-pop',
    style: { position: 'absolute', top: 'calc(100% + 4px)', left: '0', right: '0', display: 'none', zIndex: '80' },
  });

  function currentLabel() {
    const match = options.find((o) => o.value === selected);
    return match ? match.label : (field.allowFree ? selected : '');
  }
  input.value = currentLabel();

  function renderDrop(query) {
    const q = (query || '').trim().toLowerCase();
    const filtered = options.filter((o) => !q || o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q));
    drop.replaceChildren(
      ...filtered.map((o) => el('button', { type: 'button', class: 'search-hit', onclick: () => select(o.value, o.label) },
        el('span', { class: 'hit-title' }, o.label))),
    );
    if (!filtered.length && field.allowFree && q) {
      drop.append(el('button', { type: 'button', class: 'search-hit', onclick: () => select(q, q.charAt(0).toUpperCase() + q.slice(1)) },
        el('span', { class: 'hit-title' }, `Usar "${q}"`)));
    }
    if (!filtered.length && !field.allowFree) {
      drop.append(el('div', { class: 'search-empty' }, 'Sin coincidencias.'));
    }
  }

  function select(value, label) {
    selected = value;
    input.value = label;
    drop.style.display = 'none';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  input.addEventListener('focus', () => { renderDrop(input.value === currentLabel() ? '' : input.value); drop.style.display = 'block'; });
  input.addEventListener('input', () => {
    if (field.allowFree) selected = input.value.trim();
    else selected = '';
    renderDrop(input.value);
    drop.style.display = 'block';
  });
  input.addEventListener('blur', () => setTimeout(() => { drop.style.display = 'none'; }, 150));

  const wrap = el('div', { class: 'contact-picker', style: { position: 'relative' } }, input, drop);
  Object.defineProperty(wrap, 'value', {
    get: () => selected,
    set: (v) => { selected = String(v ?? ''); input.value = currentLabel(); },
  });
  wrap.name = field.name;
  return wrap;
}

/**
 * Campo de emoji (RF-53): entrada libre + sugerencias rápidas para identificar
 * al emprendimiento sin subir imagen. Si no se elige, el avatar usa la inicial.
 */
function buildEmojiPicker(field) {
  let emoji = field.value || '';
  const SUGGESTIONS = ['🛍️', '💄', '👗', '📈', '💼', '🎨', '📸', '🎵', '🌱', '✨', '🚀', '🏪', '💅', '🍰'];
  const input = el('input', {
    type: 'text',
    placeholder: 'Ej: 🛍️ (opcional)',
    maxlength: 8,
    autocomplete: 'off',
  });
  input.value = emoji;
  input.addEventListener('input', () => { emoji = input.value.trim(); });

  const sugg = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '7px' } });
  for (const s of SUGGESTIONS) {
    sugg.append(el('button', {
      type: 'button',
      class: 'filter-chip',
      style: { fontSize: '15px', padding: '3px 9px' },
      onclick: () => { emoji = s; input.value = s; },
    }, s));
  }

  const wrap = el('div', {}, input, sugg);
  Object.defineProperty(wrap, 'value', {
    get: () => emoji,
    set: (v) => { emoji = String(v || ''); input.value = emoji; },
  });
  wrap.name = field.name;
  return wrap;
}

/**
 * Selector de logo/ícono (RF-47): archivo → recorte circular 256px → data URL
 * (se guarda en DB, ≤400KB validado server-side).
 */
function buildLogoPicker(field) {
  let dataUrl = field.value || '';

  const preview = el('span', { class: 'preview' });
  const renderPreview = () => {
    preview.replaceChildren(
      dataUrl
        ? el('img', { src: dataUrl, alt: '', style: { width: '100%', height: '100%', objectFit: 'cover' } })
        : ico('user', 'ico'),
    );
  };
  renderPreview();

  const fileInput = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', style: { display: 'none' } });
  const choose = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => fileInput.click() }, 'Elegir imagen…');
  const removeBtn = el('button', {
    type: 'button', class: 'btn-icon', title: 'Quitar imagen',
    onclick: () => { dataUrl = ''; renderPreview(); },
  }, ico('trash'));

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { toast('La imagen pesa más de 8 MB', 'err'); return; }
    try {
      dataUrl = await fileToAvatarDataUrl(file);
      renderPreview();
    } catch {
      toast('No se pudo procesar la imagen', 'err');
    }
  });

  const wrap = el('div', { class: 'logo-upload' }, preview, el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, choose, removeBtn), fileInput);
  Object.defineProperty(wrap, 'value', {
    get: () => dataUrl,
    set: (v) => { dataUrl = String(v || ''); renderPreview(); },
  });
  wrap.name = field.name;
  return wrap;
}

function fileToAvatarDataUrl(file, size = 256) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        resolve(canvas.toDataURL(file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.86));
      };
      img.onerror = () => reject(new Error('imagen inválida'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('lectura fallida'));
    reader.readAsDataURL(file);
  });
}

/**
 * Picker de contactos con búsqueda incremental (RF-48): input de texto que
 * filtra mientras se escribe; se reconecta al select de emprendimiento para
 * recargar la lista cuando cambia (fix: en Notas la lista no se actualizaba).
 */
function buildContactPicker(field, pickers) {
  let contacts = [];
  let selectedId = field.value ? String(field.value) : '';
  let selectedLabel = field.selectedLabel || '';

  const search = el('input', {
    type: 'text',
    placeholder: field.placeholder || 'Escribí para buscar un contacto…',
    autocomplete: 'off',
  });
  search.value = selectedLabel;

  const drop = el('div', {
    class: 'search-pop',
    style: { position: 'absolute', top: 'calc(100% + 4px)', left: '0', right: '0', display: 'none', zIndex: '80' },
  });

  function renderDrop(query) {
    const q = (query || '').trim().toLowerCase();
    const filtered = contacts.filter((c) =>
      !q || c.name.toLowerCase().includes(q) || String(c.phone || '').includes(q)).slice(0, 30);
    drop.replaceChildren(
      el('button', { type: 'button', class: 'search-hit', onclick: () => select('', '— Sin contacto —') },
        el('span', { class: 'hit-title', style: { color: 'var(--k-ink-3)' } }, '— Sin contacto —')),
      ...filtered.map((c) => el('button', { type: 'button', class: 'search-hit', onclick: () => select(String(c.id), c.name) },
        el('span', { style: { flex: '1', minWidth: 0 } },
          el('div', { class: 'hit-title' }, c.name),
          c.phone ? el('div', { class: 'hit-sub' }, c.phone) : null))),
    );
    if (!filtered.length && q) {
      drop.append(el('div', { class: 'search-empty' }, 'Sin contactos que coincidan.'));
    }
  }

  function select(id, label) {
    selectedId = id;
    selectedLabel = label;
    search.value = label;
    drop.style.display = 'none';
  }

  search.addEventListener('input', () => {
    selectedId = '';
    renderDrop(search.value);
    drop.style.display = 'block';
  });
  search.addEventListener('focus', () => { renderDrop(search.value); drop.style.display = 'block'; });
  search.addEventListener('blur', () => setTimeout(() => { drop.style.display = 'none'; }, 150));

  async function load(bizId) {
    if (!field.loader) return;
    try {
      contacts = await field.loader(bizId || null);
    } catch {
      contacts = [];
    }
    const current = contacts.find((c) => String(c.id) === selectedId);
    if (selectedId && !current) { selectedId = ''; }
    if (current) search.value = current.name;
  }

  const wrap = el('div', { class: 'contact-picker', style: { position: 'relative' } }, search, drop);

  // Interfaz compatible con "input": .value devuelve el id seleccionado.
  Object.defineProperty(wrap, 'value', {
    get: () => selectedId,
    set: (v) => { selectedId = String(v ?? ''); },
  });
  wrap.name = field.name;

  pickers.push({
    connect(form) {
      const bizSelect = form.querySelector('select[name="business_id"]');
      const currentBiz = () => (bizSelect ? bizSelect.value : field.businessId || '');
      load(currentBiz());
      if (bizSelect) {
        bizSelect.addEventListener('change', () => {
          selectedId = '';
          selectedLabel = '';
          search.value = '';
          load(bizSelect.value);
        });
      }
    },
  });

  return wrap;
}
