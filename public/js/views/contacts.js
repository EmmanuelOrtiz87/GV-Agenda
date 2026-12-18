/**
 * Kairós — views/contacts.js · Contactos por emprendimiento (RF-02/06/07) con
 * redirect a WhatsApp, filtro por categoría, búsqueda local y menú contextual.
 */
import { el, clear, ico, onContext, contextMenu, toast, entityBadge, businessAvatarEl, openModal } from '../ui.js';
import {
  api, state, canEdit, canManage, contextBusiness, bizQuery, waLink, businessByKey, refreshCounts,
} from '../store.js';
import { openContactForm, openDetail, openEventForm, deleteEntity, archiveEntity, unarchiveEntity, cloneEntity } from './entity-forms.js';
import { device } from '../core/device.mjs';
import { parseVcf } from '../core/vcard.mjs';
import { takeSharedContacts } from '../core/shared-contact-store.mjs';

const CAT_COLORS = {
  mayorista: 'var(--k-gold)',
  minorista: 'var(--k-blue)',
  cliente: 'var(--k-cita, #2E7D6B)',
  prospecto: 'var(--k-t-live)',
  proveedor: 'var(--k-t-bloque)',
  otros: 'var(--k-ink-3)',
};

export async function contactsPage(container) {
  const ctxBiz = contextBusiness();
  const bizFilter = state.context !== 'general';
  let category = '';
  let q = '';
  let mode = 'activos'; // activos | archivados

  const head = el('div', { class: 'page-head' },
    el('h1', { class: 'page-title' },
      bizFilter && ctxBiz ? businessAvatarEl(ctxBiz, 34) : ico('contacts', 'ico'),
      el('span', {}, 'Contactos')),
    el('div', { class: 'page-actions' },
      el('button', { class: 'btn btn-ghost', onclick: openImportDialog }, ico('upload'), 'Importar contactos'),
      el('button', { class: 'btn', onclick: () => openContactForm({ onSaved: refresh }) }, ico('plus'), 'Nuevo contacto')));

  const toolbar = el('div', { class: 'list-toolbar' });
  const rows = el('div', { class: 'rows' });
  container.append(head, toolbar, rows);

  async function refresh() {
    const params = bizQuery({ limit: 500 });
    if (mode === 'archivados') params.set('archived', '1');
    if (category && mode === 'activos') params.set('category', category);
    if (q) params.set('q', q);
    const { items } = await api.get(`contacts?${params}`);
    renderToolbar(items);
    renderRows(items);
  }

  function renderToolbar(items) {
    clear(toolbar);
    // Categorías presentes (o sugeridas del emprendimiento activo)
    const cats = bizFilter && ctxBiz
      ? ['cliente', 'prospecto', 'proveedor', 'emprendedor', 'otros']
      : [...new Set(items.map((c) => c.category).filter(Boolean))];
    const search = el('input', {
      type: 'search', placeholder: 'Filtrar contactos…', value: q,
      style: { flex: '1', minWidth: '160px', maxWidth: '300px', padding: '8px 14px', border: '1px solid var(--k-line-strong)', borderRadius: '999px', background: 'var(--k-surface-2)' },
      oninput: (e) => { q = e.target.value.trim(); refreshDebounced(); },
    });
    toolbar.append(search);
    if (mode === 'activos') {
      toolbar.append(
        el('button', { class: `filter-chip${category === '' ? ' active' : ''}`, onclick: () => { category = ''; refresh(); } }, 'Todos'));
      for (const c of cats) {
        toolbar.append(el('button', {
          class: `filter-chip${category === c ? ' active' : ''}`,
          onclick: () => { category = category === c ? '' : c; refresh(); },
        }, c.charAt(0).toUpperCase() + c.slice(1)));
      }
    }
    toolbar.append(
      el('button', { class: `filter-chip${mode === 'archivados' ? ' active' : ''}`, onclick: () => { mode = mode === 'archivados' ? 'activos' : 'archivados'; category = ''; refresh(); } }, 'Archivados'),
      el('span', { style: { marginLeft: 'auto', fontSize: '12px', color: 'var(--k-ink-3)' } }, `${items.length} contacto${items.length === 1 ? '' : 's'}`));
  }

  function renderRows(items) {
    clear(rows);
    if (!items.length) {
      rows.append(el('div', { class: 'empty card' },
        el('div', { class: 'empty-ico' }, ico('contacts', 'ico')),
        el('p', {}, mode === 'archivados' ? 'No hay contactos archivados.' : (q || category ? 'No hay contactos que coincidan con el filtro.' : 'Todavía no hay contactos cargados. Creá el primero con el botón de arriba o desde el menú contextual del calendario.'))));
      return;
    }
    for (const c of items) {
      rows.append(contactRow(c));
    }
  }

  function contactRow(c) {
    const biz = businessByKey(c.business_key);
    const initial = (c.name || '?').trim().charAt(0).toUpperCase();
    const color = CAT_COLORS[c.category] || 'var(--k-accent)';
    const archived = mode === 'archivados';
    const row = el('div', { class: `row-card card${archived ? ' strike' : ''}` },
      el('div', { class: 'avatar', style: { '--av-c': color } }, initial),
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title' },
          c.name,
          c.category ? el('span', { class: 'badge', style: { '--badge-c': color } }, el('span', { class: 'dot' }), c.category) : null,
          !bizFilter && biz ? el('span', { class: 'badge badge-biz' }, biz.name) : null,
          archived ? el('span', { class: 'badge', style: { '--badge-c': 'var(--k-t-bloque)' } }, el('span', { class: 'dot' }), 'archivado') : null),
        el('div', { class: 'row-sub' }, c.phone,
          c.address ? ` · ${c.address}` : '',
          c.category_detail ? ` · ${c.category_detail}` : '',
          c.note ? ` · ${c.note}` : '')),
      el('div', { class: 'row-actions' },
        el('a', {
          class: 'wa-btn',
          href: waLink(c.phone, { key: 'contact', contact_name: c.name }),
          target: '_blank',
          rel: 'noopener',
          onclick: (e) => e.stopPropagation()
        }, waIcon(), 'WhatsApp'),
        archived ? [
          el('button', { class: 'btn-icon', title: 'Restaurar', onclick: (e) => { e.stopPropagation(); unarchiveEntity('contact', c, refresh); } }, ico('undo')),
          canManage() ? el('button', { class: 'btn-icon', title: 'Eliminar definitivamente', style: { color: 'var(--k-danger)' }, onclick: (e) => { e.stopPropagation(); deleteEntity('contact', c, refresh); } }, ico('trash')) : null,
        ] : [
          canEdit() ? el('button', { class: 'btn-icon', title: 'Agendar cita', onclick: (e) => { e.stopPropagation(); openEventForm({ defaults: { contact_id: c.id, title: `Cita con ${c.name}` }, onSaved: refresh }); } }, ico('calendar')) : null,
          canEdit() ? el('button', { class: 'btn-icon', title: 'Editar', onclick: (e) => { e.stopPropagation(); openContactForm({ entity: c, onSaved: refresh }); } }, ico('edit')) : null,
          canEdit() ? el('button', { class: 'btn-icon', title: 'Archivar', onclick: (e) => { e.stopPropagation(); archiveEntity('contact', c, refresh); } }, ico('save')) : null,
          canManage() ? el('button', { class: 'btn-icon', title: 'Eliminar', style: { color: 'var(--k-danger)' }, onclick: (e) => { e.stopPropagation(); deleteEntity('contact', c, refresh); } }, ico('trash')) : null,
        ]),
    );
    row.addEventListener('click', () => openDetail('contact', c, { onChanged: refresh }));
    onContext(row, (x, y) => rowMenu(x, y, c));
    return row;
  }

  function rowMenu(x, y, c) {
    const editable = canEdit();
    const archived = mode === 'archivados';
    contextMenu(x, y, [
      { head: c.name },
      { label: 'Ver ficha', icon: 'user', action: () => openDetail('contact', c, { onChanged: refresh }) },
      { label: 'Enviar WhatsApp', icon: 'user', action: () => window.open(waLink(c.phone), '_blank') },
      { label: 'Duplicar', icon: 'plus', action: () => cloneEntity('contact', c, refresh) },
      ...(archived ? [
        { label: 'Restaurar', icon: 'undo', action: () => unarchiveEntity('contact', c, refresh) },
        ...(canManage() ? [{ label: 'Eliminar definitivamente', icon: 'trash', danger: true, action: () => deleteEntity('contact', c, refresh) }] : []),
      ] : [
        { label: 'Agendar cita', icon: 'calendar', action: () => openEventForm({ defaults: { contact_id: c.id, title: `Cita con ${c.name}` }, onSaved: refresh }) },
        ...(editable ? [
          'sep',
          { label: 'Editar', icon: 'edit', action: () => openContactForm({ entity: c, onSaved: refresh }) },
          { label: 'Archivar', icon: 'save', action: () => archiveEntity('contact', c, refresh) },
          ...(canManage() ? [{ label: 'Eliminar', icon: 'trash', danger: true, action: () => deleteEntity('contact', c, refresh) }] : []),
        ] : []),
      ]),
    ]);
  }

  async function openImportDialog() {
    if (device.hasContactPicker && device.isSecure) {
      try {
        const picked = await navigator.contacts.select(['name', 'tel'], { multiple: true });
        if (picked?.length) {
          openImportReview(picked.map((contact) => ({
            name: Array.isArray(contact.name) ? contact.name[0] : '',
            phone: Array.isArray(contact.tel) ? contact.tel[0] : '',
          })));
        }
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
        if (error?.name === 'NotAllowedError') {
          toast('Dale permiso a Contactos e intentá de nuevo, o usá un archivo vCard.', 'err', 5000);
          return;
        }
        toast('El navegador bloqueó Contactos; podés importar un archivo vCard.', 'err', 4500);
      }
    }
    importVcfFile();
  }

  function importVcfFile() {
    const input = el('input', { type: 'file', accept: '.vcf,text/vcard,text/x-vcard', multiple: true });
    input.style.display = 'none';
    document.body.append(input);
    input.click();
    const cleanup = () => input.remove();
    input.addEventListener('cancel', cleanup);
    input.addEventListener('change', async () => {
      const files = [...(input.files || [])];
      if (!files.length) return cleanup();
      try {
        const entries = [];
        for (const file of files) entries.push(...parseVcf(await file.text()));
        openImportReview(entries);
      } catch (error) {
        toast(error.message || 'No se pudo leer el archivo vCard', 'err');
      } finally {
        cleanup();
      }
    });
  }

  function openImportReview(entries) {
    const candidates = entries.map((contact) => ({
      name: String(contact.name || '').trim(),
      phone: String(contact.phone || '').trim(),
      address: String(contact.address || '').trim(),
      note: String(contact.note || '').trim(),
    })).filter((contact) => contact.name.length >= 2 && contact.phone);
    if (!candidates.length) {
      toast('Ningún contacto con nombre y teléfono — nada que importar', 'err');
      return;
    }

    const selectAll = el('input', { type: 'checkbox', checked: true, 'data-import-select-all': '1' });
    const count = el('span', {}, `${candidates.length} seleccionados`);
    const rows = el('div', { class: 'contact-import-list', style: { display: 'grid', gap: '8px', maxHeight: '48vh', overflow: 'auto', marginTop: '12px' } });
    const checks = candidates.map((contact, index) => {
      const checkbox = el('input', { type: 'checkbox', checked: true, 'data-import-contact': String(index) });
      checkbox.addEventListener('change', updateCount);
      rows.append(el('label', {
        class: 'card',
        style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', cursor: 'pointer' },
      }, checkbox, el('span', { style: { minWidth: '0' } },
        el('strong', { style: { display: 'block' } }, contact.name),
        el('span', { style: { color: 'var(--k-ink-3)', fontSize: '12px' } }, contact.phone))));
      return checkbox;
    });
    const confirm = el('button', { type: 'button', class: 'btn', 'data-import-confirm': '1' }, `Importar ${candidates.length} contactos`);
    function updateCount() {
      const selected = checks.filter((check) => check.checked).length;
      count.textContent = `${selected} seleccionado${selected === 1 ? '' : 's'}`;
      selectAll.checked = selected === checks.length;
      selectAll.indeterminate = selected > 0 && selected < checks.length;
      confirm.disabled = selected === 0;
      confirm.textContent = `Importar ${selected} contacto${selected === 1 ? '' : 's'}`;
    }
    selectAll.addEventListener('change', () => {
      for (const check of checks) check.checked = selectAll.checked;
      updateCount();
    });
    const footer = el('div', { class: 'form-actions' });
    const cancel = el('button', { type: 'button', class: 'btn btn-ghost' }, 'Cancelar');
    const { close } = openModal({
      title: 'Revisar contactos para importar',
      body: el('div', {},
        el('label', { style: { display: 'flex', alignItems: 'center', gap: '9px', fontWeight: '600' } }, selectAll, 'Seleccionar todos'),
        el('div', { style: { color: 'var(--k-ink-3)', fontSize: '12px', marginTop: '5px' } }, count),
        rows),
      footer,
      wide: true,
    });
    cancel.addEventListener('click', close);
    confirm.addEventListener('click', async () => {
      const selected = candidates.filter((_, index) => checks[index].checked);
      confirm.disabled = true;
      try {
        await importContacts(selected);
        close();
      } catch (error) {
        toast(`No se pudieron importar los contactos: ${error.message || 'error'}`, 'err');
        updateCount();
      }
    });
    footer.append(cancel, confirm);
    updateCount();
  }

  async function consumeSharedContacts() {
    const params = new URLSearchParams(location.search);
    const shareError = params.get('share-error');
    if (shareError) {
      history.replaceState(null, '', '/#/contactos');
      toast(shareError === 'unsupported'
        ? 'El contenido compartido no es un archivo vCard ni contiene un contacto.'
        : 'No se pudo guardar el contacto compartido. Revisá el espacio e intentá otra vez.', 'err', 5000);
      return;
    }
    if (params.get('shared-contact') !== '1') return;
    history.replaceState(null, '', '/#/contactos');
    try {
      const shared = await takeSharedContacts();
      if (!shared) {
        toast('El contacto compartido venció o ya fue importado. Compartilo otra vez desde Contactos.', 'err', 5000);
        return;
      }
      const entries = [];
      for (const file of shared.files || []) entries.push(...parseVcf(await file.blob.text()));
      if (shared.text) entries.push(...parseVcf(shared.text));
      if (!entries.length) {
        toast('No se encontraron contactos vCard con nombre o teléfono en lo compartido.', 'err', 5000);
        return;
      }
      openImportReview(entries);
    } catch (error) {
      toast(`No se pudo leer el contacto compartido: ${error.message || 'error'}`, 'err', 5000);
    }
  }

  async function importContacts(entries) {
    const { items: existing } = await api.get(`contacts?${bizQuery({ limit: 2000 })}`);
    const phoneKey = (phone) => String(phone || '').replace(/\D/g, '').replace(/^0+/, '').slice(-10);
    const seen = new Set(existing.map((contact) => phoneKey(contact.phone)).filter(Boolean));
    const fresh = [];
    let duplicates = 0;
    for (const contact of entries) {
      const key = phoneKey(contact.phone);
      if (key && seen.has(key)) { duplicates++; continue; }
      if (key) seen.add(key);
      fresh.push(contact);
    }
    let created = 0;
    const failed = [];
    for (const contact of fresh) {
      try {
        await api.post('contacts', {
          business_id: ctxBiz?.id ? Number(ctxBiz.id) : null,
          name: contact.name,
          phone: contact.phone,
          address: contact.address,
          category: '',
          note: contact.note,
        });
        created++;
      } catch (error) {
        failed.push(error.message || 'error');
      }
    }
    await refreshCounts();
    await refresh();
    const summary = [`${created} importado${created === 1 ? '' : 's'}`];
    if (duplicates) summary.push(`${duplicates} ya estaban`);
    if (failed.length) summary.push(`${failed.length} fallaron`);
    toast(`Contactos: ${summary.join(' · ')}`, failed.length ? 'err' : undefined, failed.length ? 5000 : undefined);
    if (failed.length) console.warn('[gv-agenda import] fallos:', failed.slice(0, 5));
  }

  let debounce;
  function refreshDebounced() {
    clearTimeout(debounce);
    debounce = setTimeout(refresh, 220);
  }

  await refresh();
  await consumeSharedContacts();
}

export function waIcon() {
  const s = el('span', { style: { display: 'inline-flex', width: '15px', height: '15px' } });
  s.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 2a8 8 0 1 1-4.1 14.9l-.5-.3-2.9.8.8-2.8-.3-.5A8 8 0 0 1 12 4Zm-3.1 4.2c-.2 0-.5 0-.7.3-.2.3-.9.9-.9 2.1s.9 2.5 1 2.6c.1.2 1.8 2.9 4.4 3.9 2.2.9 2.6.7 3.1.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3l-1.7-.8c-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1-.7-.3-1.4-.7-2-1.3-.5-.5-1-1.1-1.4-1.7-.1-.2 0-.4.1-.5l.5-.6c.1-.2.2-.3.3-.5.1-.2 0-.4 0-.5L9.6 8.6c-.2-.4-.4-.4-.6-.4h-.1Z"/></svg>';
  return s.firstElementChild;
}
