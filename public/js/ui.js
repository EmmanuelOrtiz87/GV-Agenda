/**
 * Kairós — ui.js · Helpers DOM, iconos, toasts, modales, menú contextual,
 * long-press táctil y utilidades de presentación.
 */
import { fmtDate, businessAvatar } from './store.js';

// ── Hiperscript mínimo ───────────────────────────────────────────────────────

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'value') node.value = v; // propiedad, NO atributo: setAttribute('value') no setea el valor de <textarea> ni selecciona <select>
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) node.style.setProperty(prop, val); // custom props no aplican por asignación
        else node.style[prop] = val;
      }
    }
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

// ── Iconos (SVG stroke inline) ───────────────────────────────────────────────

const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M8 2v4M16 2v4M3 9h18"/>',
  contacts: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><circle cx="17" cy="10" r="2.5"/><path d="M16 15.5c2.5.2 4.6 1.7 5.5 4.5"/>',
  note: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M8.5 7.5h7M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 15.5h.01M12 15.5h.01M15.5 15.5h.01M8.5 19h.01M12 19h.01M15.5 19h.01"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  trash: '<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  pause: '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
  play: '<path d="M7 4.5v15l12-7.5Z"/>',
  chevL: '<path d="m14.5 5-7 7 7 7"/>',
  chevR: '<path d="m9.5 5 7 7-7 7"/>',
  chevD: '<path d="m5 9 7 7 7-7"/>',
  warn: '<path d="M12 3 2.5 20h19Z"/><path d="M12 9v5M12 17.5h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  pin: '<path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11Z"/><circle cx="12" cy="10" r="2.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 21c1-4 4-6 7.5-6s6.5 2 7.5 6"/>',
  tag: '<path d="M3 11V3h8l10 10-8 8L3 11Z"/><circle cx="8" cy="8" r="1.5"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8M7 3v5h8"/>',
  download: '<path d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5"/><path d="M4 19h16"/>',
  upload: '<path d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5"/><path d="M4 19h16"/>',
  clip: '<path d="m8 12.5 6.7-6.7a3 3 0 0 1 4.2 4.2l-8.5 8.5a5 5 0 0 1-7.1-7.1l8.5-8.5"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
  sun: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8"/>',
  dots: '<circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55h.01a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z"/>',
  repeat: '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
};

export function ico(name, cls = 'ico') {
  const span = document.createElement('span');
  span.innerHTML = `<svg class="${cls}" viewBox="0 0 24 24">${ICONS[name] || ICONS.dots}</svg>`;
  return span.firstElementChild;
}

// ── Colores por tipo (sincronizado con tokens.css) ──────────────────────────

export const TYPE_META = {
  evento: { label: 'Evento', color: 'var(--k-t-evento)', icon: 'pin' },
  reunion: { label: 'Reunión', color: 'var(--k-t-reunion)', icon: 'contacts' },
  entrega: { label: 'Entrega', color: 'var(--k-t-entrega)', icon: 'tag' },
  live: { label: 'Live', color: 'var(--k-t-live)', icon: 'play' },
  cita: { label: 'Cita', color: 'var(--k-t-cita)', icon: 'clock' },
  bloque: { label: 'Franja reservada', color: 'var(--k-t-bloque)', icon: 'pause' },
  note: { label: 'Nota', color: 'var(--k-t-note)', icon: 'note' },
  reminder: { label: 'Recordatorio', color: 'var(--k-t-reminder)', icon: 'bell' },
  calculation: { label: 'Cálculo / Pago', color: 'var(--k-t-calc)', icon: 'calc' },
};

export const ENTITY_META = {
  contact: { label: 'Contacto', color: 'var(--k-accent)', icon: 'user' },
  event: { label: 'Evento', color: 'var(--k-t-evento)', icon: 'calendar' },
  note: { label: 'Nota', color: 'var(--k-t-note)', icon: 'note' },
  reminder: { label: 'Recordatorio', color: 'var(--k-t-reminder)', icon: 'bell' },
  calculation: { label: 'Cálculo', color: 'var(--k-t-calc)', icon: 'calc' },
};

export function typeBadge(type) {
  const meta = TYPE_META[type] || { label: type, color: 'var(--k-accent)' };
  const b = el('span', { class: 'badge', style: { '--badge-c': meta.color } },
    el('span', { class: 'dot' }), meta.label);
  return b;
}

export function entityBadge(entity) {
  const meta = ENTITY_META[entity] || { label: entity, color: 'var(--k-accent)', icon: 'dots' };
  return el('span', { class: 'badge', style: { '--badge-c': meta.color } },
    el('span', { class: 'dot' }), meta.label);
}

/** Avatar de un emprendimiento: img del logo, emoji elegido o inicial con acento. */
export function businessAvatarEl(b, size = 26, cls = '') {
  const av = businessAvatar(b);
  if (av.type === 'img') {
    return el('img', { src: av.src, alt: '', class: cls, style: { width: `${size}px`, height: `${size}px`, borderRadius: '50%', objectFit: 'cover', boxShadow: '0 0 0 1px var(--k-line-strong)' } });
  }
  const content = av.type === 'emoji' ? av.emoji : av.letter;
  return el('span', {
    class: `avatar ${cls}`,
    style: {
      '--av-c': av.color,
      width: `${size}px`,
      height: `${size}px`,
      fontSize: `${Math.round(size * (av.type === 'emoji' ? 0.55 : 0.45))}px`,
      lineHeight: 1,
    },
  }, content);
}

// ── Toasts ───────────────────────────────────────────────────────────────────

export function toast(message, type = 'ok', ms = 3200) {
  const root = document.getElementById('toast-root');
  const colors = { ok: 'var(--k-ok)', warn: '#E5A83C', err: '#E08A7C', info: '#7FA3D0' };
  const t = el('div', { class: `toast ${type === 'ok' ? '' : type}`, role: type === 'err' ? 'alert' : 'status', 'data-tone': type === 'ok' ? 'success' : type },
    el('span', { class: 't-dot', style: { background: colors[type] || colors.ok } }),
    message);
  root.append(t);
  setTimeout(() => {
    t.classList.add('leaving');
    setTimeout(() => t.remove(), 220);
  }, ms);
}

// ── Modales ──────────────────────────────────────────────────────────────────

/** Cierra todos los dropdowns/pickers abiertos en la página */
export function closeAllDropdowns() {
  document.querySelectorAll('.search-pop, .contact-picker > div[style*="block"]').forEach((drop) => {
    if (drop.style && drop.style.display !== 'none') {
      drop.style.display = 'none';
    }
  });
}

export function openModal({ title, body, footer, wide, onDismiss }) {
  // FIX: Cerrar todos los dropdowns abiertos antes de mostrar el modal
  closeAllDropdowns();

  const root = document.getElementById('modal-root');
  const overlay = el('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true' });
  const box = el('div', { class: 'modal', style: wide ? { width: 'min(760px, 100%)' } : null });
  const opener = document.activeElement;
  overlay.tabIndex = -1;
  if (title) overlay.setAttribute('aria-label', typeof title === 'string' ? title : title.textContent);
  const close = () => {
    if (!overlay.isConnected) return;
    const top = root.lastElementChild === overlay;
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    if (top && opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const dismiss = () => { close(); onDismiss?.(); };
  const onKey = (event) => {
    if (event.defaultPrevented || event.isComposing || root.lastElementChild !== overlay) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
    } else if (event.key === 'Tab') {
      const items = Array.from(box.querySelectorAll('button, a[href], input, select, textarea, [tabindex]'))
        .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length);
      const first = items[0] || overlay;
      const last = items.at(-1) || overlay;
      if (!items.includes(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) dismiss(); });
  if (title) box.append(el('h2', { class: 'modal-title' }, title));
  const bodyWrap = el('div', {});
  if (typeof body === 'string') bodyWrap.innerHTML = body;
  else if (body) bodyWrap.append(body);
  box.append(bodyWrap);
  if (footer) box.append(footer);
  overlay.append(box);
  root.append(overlay);
  overlay.focus({ preventScroll: true });
  return { close, box };
}

export function confirmDialog({ title = '¿Confirmás?', message, okLabel = 'Confirmar', danger = false, cancelLabel = 'Volver' }) {
  return new Promise((resolve) => {
    const footer = el('div', { class: 'form-actions' });
    const { close } = openModal({
      title,
      onDismiss: () => resolve(false),
      body: el('p', { style: { color: 'var(--k-ink-2)', fontSize: '14px' } }, message || ''),
      footer,
    });
    const cancel = el('button', { class: 'btn btn-ghost', onclick: () => { close(); resolve(false); } }, cancelLabel);
    const ok = el('button', {
      class: `btn ${danger ? 'btn-danger' : ''}`,
      onclick: () => { close(); resolve(true); },
    }, okLabel);
    footer.append(cancel, ok);
    (danger ? cancel : ok).focus();
  });
}

/** Pide motivo obligatorio (pausar/cancelar/tachar — RF-17/18). */
export function reasonDialog({ title, okLabel = 'Guardar', placeholder = 'Contá el motivo…' }) {
  return new Promise((resolve) => {
    const field = el('div', { class: 'field' },
      el('label', {}, 'Motivo ', el('span', { class: 'req' }, '*')),
      el('textarea', { placeholder, maxlength: 300 }));
    const err = el('div', { class: 'field-err', style: { display: 'none', color: 'var(--k-danger)', fontSize: '12px' } }, 'Indicá el motivo (mínimo 3 caracteres).');
    const footer = el('div', { class: 'form-actions' });
    const { close } = openModal({ title, body: el('div', {}, field, err), footer, onDismiss: () => resolve(null) });
    const input = field.querySelector('textarea');
    input.id = 'reason-' + document.querySelectorAll('.modal-overlay').length;
    field.querySelector('label').htmlFor = input.id;
    err.id = input.id + '-error';
    err.setAttribute('role','alert');
    input.setAttribute('aria-describedby',err.id);
    input.addEventListener('input', () => {
      if (input.value.trim().length >= 3) {
        input.removeAttribute('aria-invalid');
        err.style.display = 'none';
      }
    });
    const cancel = el('button', { class: 'btn btn-ghost', onclick: () => { close(); resolve(null); } }, 'Volver');
    const ok = el('button', {
      class: 'btn',
      onclick: () => {
        const reason = field.querySelector('textarea').value.trim();
        if (reason.length < 3) { err.style.display = 'block'; input.setAttribute('aria-invalid','true'); input.focus(); return; }
        close();
        resolve(reason);
      },
    }, okLabel);
    footer.append(cancel, ok);
    field.querySelector('textarea').focus();
  });
}

// ── Menú contextual (RF-27/28) ───────────────────────────────────────────────

export function contextMenu(x, y, items) {
  const root = document.getElementById('ctx-root');
  clear(root);
  const menu = el('div', { class: 'ctx-menu', role: 'menu' });
  for (const item of items) {
    if (!item) continue;
    if (item === 'sep') { menu.append(el('div', { class: 'ctx-sep' })); continue; }
    if (item.head) { menu.append(el('div', { class: 'ctx-head' }, item.head)); continue; }
    menu.append(el('button', {
      class: `ctx-item ${item.danger ? 'danger' : ''}`,
      role: 'menuitem',
      onclick: () => { closeCtxMenu(); item.action?.(); },
    }, item.icon ? ico(item.icon) : null, item.label));
  }
  root.append(menu);
  const rect = menu.getBoundingClientRect();
  const px = Math.min(x, window.innerWidth - rect.width - 8);
  const py = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, px)}px`;
  menu.style.top = `${Math.max(8, py)}px`;
  const close = (e) => {
    if (menu.contains(e.target)) return;
    closeCtxMenu();
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', close, { once: true });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeCtxMenu(); }, { once: true });
  }, 0);
}

export function closeCtxMenu() {
  clear(document.getElementById('ctx-root'));
}

/** Long-press universal (mouse: botón derecho; touch: mantener 500 ms). */
export function onContext(elNode, handler) {
  let timer = null;
  let startX = 0;
  let startY = 0;

  elNode.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // Evita que el menú del índice (ej. chip del calendario) sea pisado por el
    // menú del contenedor (la celda del día) al burbujear.
    e.stopPropagation();
    handler(e.clientX, e.clientY, e);
  });

  elNode.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    startX = t.clientX; startY = t.clientY;
    timer = setTimeout(() => {
      const ring = el('div', { class: 'press-ring', style: { left: `${startX}px`, top: `${startY}px` } });
      document.body.append(ring);
      setTimeout(() => ring.remove(), 600);
      if (navigator.vibrate) navigator.vibrate(18);
      handler(startX, startY, e);
    }, 500);
  }, { passive: true });

  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  elNode.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (Math.abs(t.clientX - startX) > 12 || Math.abs(t.clientY - startY) > 12) cancel();
  }, { passive: true });
  elNode.addEventListener('touchend', cancel);
  elNode.addEventListener('touchcancel', cancel);
}

// ── Avisos de formato ────────────────────────────────────────────────────────

export function fmtWhen(dateIso, time) {
  if (!dateIso) return '';
  const when = fmtDate(dateIso);
  return time ? `${when} · ${time}` : when;
}
