export const MAX_LOCAL_ATTACHMENTS_PER_ENTITY = 1;
export const MAX_LOCAL_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const DB_NAME = 'gv-agenda-local-attachments';
const STORE_NAME = 'attachments';

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo acceder al almacenamiento de adjuntos.'));
  });
}

function openDatabase() {
  if (!globalThis.indexedDB) throw new Error('Este navegador no permite guardar adjuntos localmente.');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'entity_key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el almacenamiento de adjuntos.'));
  });
}

function entityKey(entityType, entityId) {
  if (!['note', 'reminder'].includes(entityType) || entityId == null || String(entityId) === '') {
    throw new Error('El adjunto debe pertenecer a una nota o recordatorio válido.');
  }
  return `${entityType}:${entityId}`;
}

async function withStore(mode, action) {
  const db = await openDatabase();
  const tx = db.transaction(STORE_NAME, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('No se pudo guardar el adjunto.'));
    tx.onabort = () => reject(tx.error || new Error('La operación del adjunto fue cancelada.'));
  });
  try {
    const result = await action(tx.objectStore(STORE_NAME));
    await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* la transacción ya terminó */ }
    await done.catch(() => {});
    throw error;
  } finally {
    db.close();
  }
}

function metadata(record) {
  if (!record) return null;
  const { data, ...rest } = record;
  return rest;
}

export async function listLocalAttachments(entityType, entityId) {
  const record = await withStore('readonly', (store) => requestValue(store.get(entityKey(entityType, entityId))));
  return { items: record ? [metadata(record)] : [], max: MAX_LOCAL_ATTACHMENTS_PER_ENTITY };
}

export async function getLocalAttachment(entityType, entityId) {
  return withStore('readonly', (store) => requestValue(store.get(entityKey(entityType, entityId))));
}

export async function saveLocalAttachment(entityType, entityId, file) {
  if (!file || !file.size) throw new Error('Elegí un archivo para adjuntar.');
  if (file.size > MAX_LOCAL_ATTACHMENT_BYTES) throw new Error('El archivo supera el máximo de 8 MB.');
  const key = entityKey(entityType, entityId);
  const name = String(file.name || 'archivo').slice(0, 120);
  const now = new Date().toISOString();
  const record = {
    entity_key: key,
    id: `local-${key}`,
    entity_type: entityType,
    entity_id: entityId,
    original_name: name,
    display_name: name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    created_at: now,
    updated_at: now,
    data: file.slice(0, file.size, file.type || 'application/octet-stream'),
  };
  try {
    await withStore('readwrite', (store) => requestValue(store.add(record)));
  } catch (error) {
    if (error?.name === 'ConstraintError') {
      throw new Error('Esta nota o recordatorio ya tiene un adjunto. Eliminá el actual para reemplazarlo.');
    }
    throw error;
  }
  return metadata(record);
}

export async function deleteLocalAttachment(att) {
  return withStore('readwrite', (store) => requestValue(store.delete(entityKey(att.entity_type, att.entity_id))));
}
