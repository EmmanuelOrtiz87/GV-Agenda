const DB_NAME = 'gv-agenda-share-target';
const STORE_NAME = 'shared';
const MAX_AGE_MS = 30 * 60 * 1000;

function openDatabase() {
  if (!globalThis.indexedDB) throw new Error('Este navegador no permite recibir contactos compartidos.');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el buzón de contactos compartidos.'));
  });
}

export async function takeSharedContacts() {
  const db = await openDatabase();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('No se pudo leer el contacto compartido.'));
    tx.onabort = () => reject(tx.error || new Error('La lectura del contacto compartido fue cancelada.'));
  });
  try {
    const data = await new Promise((resolve, reject) => {
      const request = store.get('pending');
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('No se pudo leer el contacto compartido.'));
    });
    await new Promise((resolve, reject) => {
      const deletion = store.delete('pending');
      deletion.onsuccess = resolve;
      deletion.onerror = () => reject(deletion.error || new Error('No se pudo limpiar el contacto compartido.'));
    });
    await done;
    return !data || Date.now() - data.receivedAt > MAX_AGE_MS ? null : data;
  } catch (error) {
    try { tx.abort(); } catch { /* la transacción ya terminó */ }
    await done.catch(() => {});
    throw error;
  } finally {
    db.close();
  }
}
