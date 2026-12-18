import { el, ico, toast, confirmDialog } from '../ui.js';
import { api, state, canEdit } from '../store.js';
import {
  MAX_LOCAL_ATTACHMENT_BYTES,
  deleteLocalAttachment,
  getLocalAttachment,
  listLocalAttachments,
  saveLocalAttachment,
} from '../core/local-attachments.mjs';

export const MAX_FILE_MB = MAX_LOCAL_ATTACHMENT_BYTES / (1024 * 1024);
export const MAX_ATTACHMENTS_PER_ENTITY = 1;

export async function loadAttachments(entityType, entityId) {
  if (state.mode === 'local') return listLocalAttachments(entityType, entityId);
  return api.get(`attachments?entity_type=${entityType}&entity_id=${entityId}`);
}

export async function uploadAttachment(entityType, entityId, file) {
  if (state.mode === 'local') return saveLocalAttachment(entityType, entityId, file);
  const form = new FormData();
  form.set('entity_type', entityType);
  form.set('entity_id', String(entityId));
  form.set('file', file);
  const response = await fetch('/api/attachments', { method: 'POST', body: form });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || result.errors?.file || 'No se pudo subir el adjunto.');
  return result;
}

export async function deleteAttachment(attachment) {
  if (state.mode === 'local') return deleteLocalAttachment(attachment);
  await api.del(`attachments/${attachment.id}`);
}

export async function buildAttachmentSection(entityType, entity, { onChanged } = {}) {
  let data;
  try {
    data = await loadAttachments(entityType, entity.id);
  } catch (error) {
    toast(`No se pudieron cargar los adjuntos: ${error.message || 'error'}`, 'err');
    return null;
  }
  const section = el('div', { class: 'attach-section' });
  const objectUrls = [];
  const observer = new MutationObserver(() => {
    if (!section.isConnected) {
      for (const url of objectUrls) URL.revokeObjectURL(url);
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const refresh = async () => {
    try {
      data = await loadAttachments(entityType, entity.id);
      await render();
      onChanged?.();
    } catch (error) {
      toast(`No se pudieron actualizar los adjuntos: ${error.message || 'error'}`, 'err');
    }
  };

  async function render() {
    section.replaceChildren();
    const items = data.items || [];
    section.append(el('div', { class: 'attach-head' },
      el('span', {}, ico('clip', 'ico'), `Adjunto (${items.length}/${data.max || MAX_ATTACHMENTS_PER_ENTITY})`),
      canEdit() && items.length < MAX_ATTACHMENTS_PER_ENTITY
        ? el('button', { class: 'btn-icon', title: 'Adjuntar archivo', onclick: () => chooseFile() }, ico('upload'))
        : null));
    if (items.length) {
      const attachment = items[0];
      let href = `/api/attachments/${attachment.id}/file`;
      if (state.mode === 'local') {
        const stored = await getLocalAttachment(entityType, entity.id);
        if (!stored?.data) {
          section.append(el('div', { class: 'attach-hint' }, 'No se encontró el archivo adjunto local.'));
          return;
        }
        href = URL.createObjectURL(stored.data);
        objectUrls.push(href);
      }
      const link = el('a', {
        class: 'attach-chip',
        href,
        download: attachment.display_name,
        title: 'Descargar archivo',
      }, ico('download', 'ico'), el('span', { class: 'attach-name' }, attachment.display_name));
      const remove = el('button', {
        class: 'attach-delete',
        type: 'button',
        title: `Eliminar ${attachment.display_name}`,
        'aria-label': `Eliminar ${attachment.display_name}`,
        onclick: async () => {
          const confirmed = await confirmDialog({
            title: 'Eliminar adjunto',
            message: `¿Eliminar "${attachment.display_name}"?`,
            okLabel: 'Eliminar',
            danger: true,
          });
          if (!confirmed) return;
          try {
            await deleteAttachment(attachment);
            toast('Adjunto eliminado');
            await refresh();
          } catch (error) {
            toast(error.message || 'No se pudo eliminar el adjunto', 'err');
          }
        },
      }, ico('trash', 'ico'));
      section.append(el('div', { class: 'attach-item' }, link, remove));
    }
  }

  function chooseFile() {
    const input = el('input', { type: 'file', style: { display: 'none' } });
    document.body.append(input);
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      try {
        await uploadAttachment(entityType, entity.id, file);
        toast('Archivo adjuntado ✓');
        await refresh();
      } catch (error) {
        toast(error.message || 'No se pudo adjuntar el archivo', 'err');
      }
    }, { once: true });
    input.click();
  }

  await render();
  return section;
}
