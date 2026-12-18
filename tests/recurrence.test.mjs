/** Kairós — tests/recurrence.test.mjs · Expansión virtual de recurrencias (RF-55). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandRecurrence, isISODate, OCCURRENCE_CAP } from '../server/recurrence.mjs';

test('isISODate valida ISO y rechaza basura', () => {
  assert.equal(isISODate('2026-10-07'), true);
  assert.equal(isISODate('2026-13-40'), false);
  assert.equal(isISODate('07/10/2026'), false);
  assert.equal(isISODate(null), false);
});

test('none: solo la fecha original si cae en rango', () => {
  const ev = { date: '2026-10-07', recurrence: 'none' };
  assert.deepEqual(expandRecurrence(ev, '2026-10-01', '2026-10-31'), ['2026-10-07']);
  assert.deepEqual(expandRecurrence(ev, '2026-11-01', '2026-11-30'), []);
});

test('daily: cada día en rango, respetando inicio de serie', () => {
  const ev = { date: '2026-10-05', recurrence: 'daily' };
  assert.deepEqual(expandRecurrence(ev, '2026-10-01', '2026-10-08'), ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08']);
  // no genera antes de la fecha original
  assert.deepEqual(expandRecurrence(ev, '2026-10-01', '2026-10-04'), []);
});

test('daily con recurrence_end acorta la serie (inclusive)', () => {
  const ev = { date: '2026-10-05', recurrence: 'daily', recurrence_end: '2026-10-07' };
  assert.deepEqual(expandRecurrence(ev, '2026-10-01', '2026-10-31'), ['2026-10-05', '2026-10-06', '2026-10-07']);
});

test('weekly: mismo día de semana', () => {
  const ev = { date: '2026-10-07', recurrence: 'weekly' }; // miércoles
  const occ = expandRecurrence(ev, '2026-10-01', '2026-11-04');
  assert.deepEqual(occ, ['2026-10-07', '2026-10-14', '2026-10-21', '2026-10-28', '2026-11-04']);
  for (const o of occ) assert.equal(new Date(`${o}T00:00:00Z`).getUTCDay(), 3);
});

test('monthly: mismo día de mes, omite meses cortos', () => {
  const ev = { date: '2026-01-31', recurrence: 'monthly' };
  const occ = expandRecurrence(ev, '2026-01-01', '2026-05-31');
  assert.deepEqual(occ, ['2026-01-31', '2026-03-31', '2026-05-31']); // feb y abril (30) se omiten
});

test('monthly desde un cursor adelantado continúa en el mes siguiente', () => {
  const ev = { date: '2026-01-10', recurrence: 'monthly' };
  const occ = expandRecurrence(ev, '2026-02-20', '2026-04-30');
  assert.deepEqual(occ, ['2026-03-10', '2026-04-10']);
});

test('cap de seguridad', () => {
  const ev = { date: '2026-01-01', recurrence: 'daily' };
  const occ = expandRecurrence(ev, '2026-01-01', '2030-12-31');
  assert.equal(occ.length, OCCURRENCE_CAP);
});

test('rango inválido o serie terminada antes del rango', () => {
  assert.deepEqual(expandRecurrence({ date: '2026-01-01', recurrence: 'daily', recurrence_end: '2026-01-10' }, '2026-02-01', '2026-02-28'), []);
  assert.deepEqual(expandRecurrence({ date: '2026-01-01', recurrence: 'weekly' }, '2026-03-01', '2026-02-01'), []);
});
