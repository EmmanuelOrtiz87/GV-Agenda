export function parseVcf(text) {
  const out = [];
  if (!text) return out;
  const unfolded = String(text)
    .replace(/\r\n[ \t]/g, ' ')
    .replace(/\n[ \t]/g, ' ')
    .replace(/=\r?\n/g, '');

  for (const block of unfolded.split(/BEGIN:VCARD/i)) {
    if (!/END:VCARD/i.test(block)) continue;
    const entry = { name: '', phone: '', address: '', note: '' };
    const phones = [];
    for (const line of block.split(/\r?\n/)) {
      if (/^BEGIN:VCARD|^VERSION:|^END:VCARD|^PRODID:|^REV:/i.test(line)) continue;
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const head = line.slice(0, colon);
      let value = line.slice(colon + 1).trim();
      if (/encoding=quoted-printable/i.test(head)) value = decodeQuotedPrintable(value);
      const key = head.split(';')[0].toUpperCase();
      if (key === 'FN') entry.name = unescapeVcard(value) || entry.name;
      else if (key === 'N' && !entry.name) {
        const [last, first] = value.split(';');
        entry.name = `${(first || '').trim()} ${(last || '').trim()}`.trim();
      } else if (key === 'TEL' && value) phones.push({ value: unescapeVcard(value), label: head });
      else if (key === 'NOTE') entry.note = unescapeVcard(value);
      else if (key === 'ADR') {
        const parts = value.split(';');
        entry.address = unescapeVcard(parts[2] || '');
      }
    }
    const phone = phones.find((item) => /cell|mobile/i.test(item.label)) || phones[0];
    entry.phone = phone?.value || '';
    if (entry.name || entry.phone) out.push(entry);
  }
  return out;
}

function decodeQuotedPrintable(value) {
  let decoded = value.replace(/=(..)/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  try { decoded = decodeURIComponent(escape(decoded)); } catch { /* ASCII puro */ }
  return decoded;
}

function unescapeVcard(value) {
  return String(value).replace(/\\([,;\\n])/g, (_, char) => (char === 'n' ? ' ' : char));
}
