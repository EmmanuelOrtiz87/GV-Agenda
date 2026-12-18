/**
 * GV Agenda — store.js · Estado global + cliente API (fetch wrapper).
 * El server es la fuente de verdad; el store cachea lo mínimo y notifica.
 */

import { localApi } from './local-api.mjs';

export const state = {
  mode: 'server',
  context: localStorage.getItem('gvag-context') || 'general',
  view: 'dashboard',
  businesses: [],
  settings: {},
  today: '',
  counts: null,
  pendings: null,
  operator: localStorage.getItem('gvag-operator') || '',
};

const listeners = new Set();
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit() {
  for (const fn of listeners) fn(state);
}

export function setContext(key) {
  state.context = key;
  localStorage.setItem('gvag-context', key);
  document.documentElement.dataset.business = key;
  emit();
}

export function businessByKey(key) {
  return state.businesses.find((b) => b.key === key) || null;
}
export function contextBusiness() {
  return state.context === 'general' ? null : businessByKey(state.context);
}
/** ¿El contexto actual permite editar? (D-21: siempre — la edición es universal) */
export function canEdit() {
  return true;
}

// ── API ──────────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(status, payload) {
    super(payload?.error || 'api_error');
    this.status = status;
    this.payload = payload || {};
    this.errors = payload?.errors || {};
    this.warnings = payload?.warnings || [];
    this.message = payload?.message || payload?.error || 'Error inesperado';
  }
}

async function request(method, path, body) {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let payload = null;
  try { payload = await res.json(); } catch { /* vacío */ }
  if (!res.ok) throw new ApiError(res.status, payload);
  return payload;
}

async function unwrap(out) {
  if (out.status >= 400) throw new ApiError(out.status, out.payload);
  return out.payload;
}

export const api = {
  get: async (path) => (state.mode === 'local' ? unwrap(await localApi.handle('GET', path)) : request('GET', path)),
  post: async (path, body = {}) => (state.mode === 'local' ? unwrap(await localApi.handle('POST', path, body)) : request('POST', path, body)),
  put: async (path, body = {}) => (state.mode === 'local' ? unwrap(await localApi.handle('PUT', path, body)) : request('PUT', path, body)),
  del: async (path) => (state.mode === 'local' ? unwrap(await localApi.handle('DELETE', path, {})) : request('DELETE', path, {})),
};

/** Actor (operador) para sellar operaciones — D-02. */
export function withActor(body = {}) {
  return { actor: state.operator, ...body };
}

/** Query param de negocio según contexto activo. */
export function bizQuery(extra = {}) {
  const q = new URLSearchParams(extra);
  if (state.context !== 'general') q.set('business', state.context);
  return q;
}

export async function loadBootstrap() {
  const data = await api.get('bootstrap');
  state.businesses = data.businesses;
  state.settings = data.settings;
  state.today = data.today;
  state.counts = data.counts;
  // Operador activo (D-20): active_operator → operator_name (legacy) → genérico.
  state.operators = parseOperators(data.settings.operators);
  const activeEntry = state.operators.find((o) => o.name === (data.settings.active_operator || ''));
  state.operator = data.settings.active_operator
    || data.settings.operator_name
    || 'Usuario';
  // D-25: rol del operador activo ('admin' | 'empleado'); sin operadores → admin
  // (el genérico "Usuario" opera como admin: es una app local sin auth).
  state.role = activeEntry?.role || 'admin';
  localStorage.setItem('gvag-operator', state.operator);
  emit();
}

/** D-25: acepta ["Name"] (legacy → admin) o [{name, role}]. */
function parseOperators(json) {
  let v;
  try { v = JSON.parse(json || '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v
    .map((o) => (typeof o === 'string' ? { name: o, role: 'admin' } : { name: String(o?.name || ''), role: o?.role === 'empleado' ? 'empleado' : 'admin' }))
    .filter((o) => o.name);
}

/** D-25: ¿el operador activo tiene permisos de administración? */
export function canManage() {
  return state.role !== 'empleado';
}

export async function loadPendings() {
  const q = new URLSearchParams();
  if (state.context !== 'general') q.set('business', state.context);
  const qs = q.toString();
  state.pendings = await api.get(`reminders/due-today${qs ? `?${qs}` : ''}`);
  emit();
  return state.pendings;
}

/** Imagen/logo de un emprendimiento: logo cargado → emoji elegido → inicial. */
export function businessAvatar(b) {
  if (b?.logo) return { type: 'img', src: b.logo };
  if (b?.emoji) return { type: 'emoji', emoji: b.emoji, color: b?.accent || 'var(--k-accent)' };
  return { type: 'initial', letter: (b?.name || '?').charAt(0).toUpperCase(), color: b?.accent || 'var(--k-accent)' };
}

export async function refreshCounts() {
  await loadBootstrap();
}

// ── WhatsApp (D-15, RF-07) ───────────────────────────────────────────────────

/** Plantillas por defecto (usadas si el emprendimiento / preferencias no definen una). */
export const WA_DEFAULT_TEMPLATES = {
  debt: 'Hola {{contact_name}}! me comunico porque tenemos un saldo pendiente: ${{amount}}.',
  contact: 'Hola! nos contactamos desde {{business_name}}.',
};

function waTemplateSet() {
  const parse = (raw) => {
    try {
      const v = JSON.parse(raw || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch { return {}; }
  };
  const perBiz = parse(state.settings.wa_templates);
  const def = { ...WA_DEFAULT_TEMPLATES, ...parse(state.settings.wa_templates_default) };
  return { perBiz, def };
}

/** Mensaje de WhatsApp con variables: plantilla del emprendimiento → global → default. */
export function waFormatMessage(key, vars = {}) {
  const { perBiz, def } = waTemplateSet();
  const biz = contextBusiness();
  const template = perBiz[biz?.key]?.[key] || def[key] || '';
  if (!template) return '';
  const context = { ...vars, business_name: biz?.name || 'el emprendimiento' };
  return template
    .replace(/\{\{(\w+)\}\}/g, (match, name) => String(context[name] ?? '').trim())
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function waLink(phone, message = '') {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  let waId = digits;
  if (digits.startsWith('54') && (digits.length === 12 || digits.length === 13)) waId = digits;
  else if (digits.startsWith('9') && digits.length === 11) waId = `54${digits}`;
  else if (digits.length === 10) waId = `549${digits}`;

  // `message` string → texto directo; objeto {key, ...vars} → plantilla con variables;
  // vacío → mensaje pre-cargado global de Preferencias.
  let text = '';
  if (message && typeof message === 'object') text = waFormatMessage(message.key, message);
  else if (typeof message === 'string' && message) text = message;
  else text = state.settings.wa_default_message || '';
  const q = text ? `?text=${encodeURIComponent(text)}` : '';
  return `https://wa.me/${waId}${q}`;
}

// ── Utilidades de fecha (es-AR) ─────────────────────────────────────────────

const DOW = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function parseISODate(iso) {
  return new Date(`${iso}T12:00:00`);
}
export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function addDays(iso, n) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function startOfWeek(iso) {
  const d = parseISODate(iso);
  const dow = (d.getDay() + 6) % 7; // lunes = 0
  return addDays(iso, -dow);
}
export function fmtDate(iso, opts = {}) {
  if (!iso) return '';
  const d = parseISODate(iso);
  if (opts.dow) return `${DOW[d.getDay()]} ${d.getDate()} de ${MONTHS[d.getMonth()]}`;
  if (opts.short) return `${d.getDate()}/${d.getMonth() + 1}`;
  return `${d.getDate()} de ${MONTHS[d.getMonth()]}${d.getFullYear() !== parseISODate(todayISO()).getFullYear() ? ` de ${d.getFullYear()}` : ''}`;
}
export function fmtDowShort(iso) {
  const d = parseISODate(iso);
  return DOW[d.getDay()].slice(0, 3);
}
export function relativeDay(iso) {
  if (!iso) return '';
  const t = todayISO();
  if (iso === t) return 'hoy';
  if (iso === addDays(t, 1)) return 'mañana';
  if (iso === addDays(t, -1)) return 'ayer';
  return fmtDate(iso, { dow: true });
}
