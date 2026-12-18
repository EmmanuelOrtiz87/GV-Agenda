import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNaturalEvent } from '../public/js/core/natural-event.mjs';

const baseDate = new Date(2026, 9, 7, 12);

test('interpreta reunión con fecha relativa y rango horario', () => {
  const out = parseNaturalEvent('Reunión con Ana mañana de 14:00 a 15:30', { baseDate });
  assert.equal(out.ok, true);
  assert.deepEqual(out.fields, {
    type: 'reunion', recurrence: 'none', title: 'Reunión con Ana', date: '2026-10-08', start_time: '14:00', end_time: '15:30',
  });
  assert.deepEqual(out.warnings, []);
});

test('interpreta fecha argentina y tipo de entrega', () => {
  const out = parseNaturalEvent('Entrega pedido Boutique Pérez el 15/10/2026 a las 9', { baseDate });
  assert.equal(out.ok, true);
  assert.equal(out.fields.type, 'entrega');
  assert.equal(out.fields.recurrence, 'none');
  assert.equal(out.fields.date, '2026-10-15');
  assert.equal(out.fields.start_time, '09:00');
  assert.equal(out.fields.title, 'Entrega pedido Boutique Pérez');
});

test('interpreta fechas escritas en español', () => {
  const out = parseNaturalEvent('Cita médica el 15 de octubre a las 08:30', { baseDate });
  assert.equal(out.ok, true);
  assert.equal(out.fields.type, 'cita');
  assert.equal(out.fields.date, '2026-10-15');
  assert.equal(out.fields.start_time, '08:30');
  assert.equal(out.fields.title, 'Cita médica');
});

test('interpreta recurrencia semanal y hora regional hs', () => {
  const out = parseNaturalEvent('Cada lunes reunión de seguimiento a las 9 hs', { baseDate });
  assert.equal(out.ok, true);
  assert.equal(out.fields.type, 'reunion');
  assert.equal(out.fields.recurrence, 'weekly');
  assert.equal(out.fields.date, '2026-10-12');
  assert.equal(out.fields.start_time, '09:00');
});

test('no inventa fecha u hora faltantes y devuelve advertencias accionables', () => {
  const out = parseNaturalEvent('Llamar a Laura', { baseDate });
  assert.equal(out.ok, true);
  assert.equal(out.fields.title, 'Llamar a Laura');
  assert.deepEqual(out.warnings, [
    'No se detectó fecha; completala antes de guardar.',
    'No se detectó hora de inicio; completala antes de guardar.',
  ]);
});

test('rechaza una fecha explícitamente inválida', () => {
  const out = parseNaturalEvent('Reunión el 31/02/2026 a las 10', { baseDate });
  assert.equal(out.ok, false);
  assert.deepEqual(out.errors, ['La fecha indicada no es válida.']);
});
