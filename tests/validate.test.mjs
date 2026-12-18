/**
 * Kairós — tests/validate.test.mjs · Validaciones y normalización (D-13/D-15).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateContact, validateEvent, validateNote, validateReminder,
  validateStatus, normalizePhone, isValidDate, isValidTime, isOutOfHours,
} from '../server/validate.mjs';

const SETTINGS = { work_hours: JSON.stringify({ start: '09:00', end: '22:00', days: [1, 2, 3, 4, 5, 6] }) };

test('normalización de teléfonos AR para WhatsApp (D-15)', () => {
  assert.equal(normalizePhone('11 5555 4444').waId, '5491155554444');
  assert.equal(normalizePhone('+54 9 11 5555 4444').waId, '5491155554444');
  assert.equal(normalizePhone('5491155554444').waId, '5491155554444');
  assert.equal(normalizePhone('(011) 4444-5555').valid, true);
  assert.equal(normalizePhone('abc').valid, false);
  assert.equal(normalizePhone('123').valid, false);
});

test('fechas y horas', () => {
  assert.equal(isValidDate('2026-10-05'), true);
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('nope'), false);
  assert.equal(isValidTime('09:30'), true);
  assert.equal(isValidTime('24:00'), false);
  assert.equal(isValidTime('9:00'), false);
});

test('contacto: obligatorios y formatos', () => {
  const ok = validateContact({ name: 'Boutique Pérez', phone: '11 5555 4444', business_id: 1 });
  assert.equal(ok.ok, true);
  const bad = validateContact({ name: 'X', phone: 'zzz', business_id: 1 });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.name);
  assert.ok(bad.errors.phone);
});

test('evento: fin > inicio y bloque exige cierre', () => {
  const bad = validateEvent({ business_id: 1, type: 'cita', title: 'Cita', date: '2026-10-07', start_time: '14:00', end_time: '13:00' });
  assert.ok(bad.errors.end_time);
  const bloque = validateEvent({ business_id: 1, type: 'bloque', title: 'Franja', date: '2026-10-07', start_time: '14:00' });
  assert.ok(bloque.errors.end_time);
  const bloqueOk = validateEvent({ business_id: 1, type: 'bloque', title: 'Franja', date: '2026-10-07', start_time: '14:00', duration_min: '90' });
  assert.equal(bloqueOk.ok, true);
  const dur = validateEvent({ business_id: 1, type: 'cita', title: 'Cita', date: '2026-10-07', start_time: '10:00', duration_min: '3' });
  assert.ok(dur.errors.duration_min);
  const tipo = validateEvent({ business_id: 1, type: 'boda', title: 'Cita', date: '2026-10-07', start_time: '10:00' });
  assert.ok(tipo.errors.type);
});

test('nota y recordatorio: requeridos', () => {
  assert.equal(validateNote({ body: '' }).ok, false);
  assert.equal(validateNote({ body: 'hola', date: '2026-10-05' }).ok, true);
  assert.equal(validateNote({ body: 'hola', date: 'mal' }).ok, false);
  assert.equal(validateReminder({ text: 'x' }).ok, false);
  assert.equal(validateReminder({ text: 'Cobrar seña' }).ok, true);
});

test('estados: motivo obligatorio para cancelar/pausar (RF-17/18)', () => {
  assert.equal(validateStatus('reminder', 'pausado', '').ok, false);
  assert.equal(validateStatus('reminder', 'pausado', 'esperando cobro').ok, true);
  assert.equal(validateStatus('reminder', 'resuelto', '').ok, true);
  assert.equal(validateStatus('reminder', 'volando', '').ok, false);
  assert.equal(validateStatus('note', 'cancelada', 'no aplica más').ok, true);
});

test('fuera de horario laboral (D-14, RF-12)', () => {
  // 2026-10-07 es miércoles
  assert.equal(isOutOfHours(SETTINGS, '2026-10-07', '10:00'), false);
  assert.equal(isOutOfHours(SETTINGS, '2026-10-07', '23:30'), true);
  assert.equal(isOutOfHours(SETTINGS, '2026-10-07', '08:00'), true);
  // domingo
  assert.equal(isOutOfHours(SETTINGS, '2026-10-11', '12:00'), true);
});
