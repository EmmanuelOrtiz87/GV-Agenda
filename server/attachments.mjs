import { mkdirSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_ENTITY = 1;

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf',
};

export function safeFilename(original = '') {
  const base = String(original).split(/[\\/]/).pop() || 'archivo';
  return (base.replace(/[^\w.\-() áéíóúüñÁÉÍÓÚÜÑ]/g, '_').trim() || 'archivo').slice(0, 120);
}

function mimeFor(filename = '') {
  const match = /\.([a-z0-9]+)$/i.exec(safeFilename(filename));
  return MIME_BY_EXT[match?.[1]?.toLowerCase()] || 'application/octet-stream';
}

export async function readMultipart(req, { maxBytes = 2 * MAX_FILE_BYTES + 64 * 1024 } = {}) {
  const contentType = String(req.headers['content-type'] || '');
  const boundaryMatch = /multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!boundaryMatch) return { ok: false, reason: 'no_boundary' };

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) return { ok: false, reason: 'too_large' };
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  if (!raw.length) return { ok: false, reason: 'empty' };

  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const fields = {};
  const files = [];
  let start = raw.indexOf(boundary);
  while (start !== -1) {
    const next = raw.indexOf(boundary, start + boundary.length);
    if (next === -1) break;
    const partStart = start + boundary.length + 2;
    const partEnd = next - 2;
    if (partStart < partEnd) {
      const part = raw.subarray(partStart, partEnd);
      const headEnd = part.indexOf('\r\n\r\n');
      if (headEnd !== -1) {
        const head = part.subarray(0, headEnd).toString('utf8');
        const body = part.subarray(headEnd + 4);
        const name = /name="([^"]*)"/i.exec(head)?.[1] || '';
        const filename = /filename="([^"]*)"/i.exec(head)?.[1];
        const contentTypeMatch = /content-type:\s*([^\r\n]+)/i.exec(head);
        if (filename !== undefined) {
          files.push({
            name,
            filename: filename || 'archivo',
            contentType: contentTypeMatch?.[1].trim() || '',
            data: body,
          });
        } else {
          fields[name] = body.toString('utf8');
        }
      }
    }
    start = next;
  }
  return files.length || Object.keys(fields).length
    ? { ok: true, fields, files }
    : { ok: false, reason: 'no_parts' };
}

export function storeFile(uploadsDir, file) {
  const meta = { size: file.data.length, filename: file.filename };
  if (!file.data?.length) return { ok: false, error: 'El archivo está vacío.' };
  if (file.data.length > MAX_FILE_BYTES) return { ok: false, error: 'El archivo supera el máximo de 8 MB.' };
  mkdirSync(uploadsDir, { recursive: true });
  const storedName = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${safeFilename(file.filename)}`;
  try {
    writeFileSync(join(uploadsDir, storedName), file.data, { flag: 'wx' });
  } catch (error) {
    return { ok: false, error: `No se pudo guardar el archivo: ${error.message}` };
  }
  return {
    ok: true,
    meta: { ...meta, stored_name: storedName, mime: mimeFor(file.filename) },
  };
}

export function removeFile(uploadsDir, storedName) {
  if (!storedName) return;
  try {
    const safeName = String(storedName).split(/[\\/]/).pop();
    const path = join(uploadsDir, safeName);
    if (existsSync(path)) unlinkSync(path);
  } catch { /* la fila de DB ya registra el estado */ }
}
