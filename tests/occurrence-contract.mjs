import assert from 'node:assert/strict';

export async function checkOccurrence(api) {
  const post = async (path, body) => await api(path, { method: 'POST', body });
  const business = async (name) => (await post('businesses', { name, accent: '#123456' })).json.id;
  const a = await business('Serie Azul'),
    b = await business('Serie Verde');
  const contact = (
    await post('contacts', { business_id: a, name: 'Contacto de serie', phone: '11 5555 4444' })
  ).json.id;
  const series = {
    business_id: a,
    contact_id: contact,
    type: 'cita',
    title: 'Ensayo único',
    date: '2030-01-01',
    start_time: '11:00',
    recurrence: 'weekly',
    recurrence_end: '2030-01-22',
  };
  const id = (await post('events', series)).json.id;
  const other = (await post('events', { ...series, business_id: b, contact_id: null })).json.id;
  const linked = {
    business_id: a,
    entity_type: 'event',
    entity_id: id,
    contact_id: contact,
    text: 'Ensayo único',
    due_date: '2030-01-08',
  };
  const rid = (await post('reminders', linked)).json.id;
  const url = 'events/' + id + '/occurrence';
  const move = { business_id: a, original: '2030-01-08', from: '2030-01-08', to: '2030-01-09' };
  async function dates(key = 'serie-azul', target = id, from = '2030-01-01', to = '2030-01-31') {
    const r = await api('calendar?business=' + key + '&from=' + from + '&to=' + to);
    const rows = r.json.items.filter((x) => x.kind === 'event' && x.id === target);
    for (const row of rows) if (target === id) assert.equal(row.contact_id, contact);
    return rows.map((x) => x.date).sort();
  }
  const before = await dates();
  assert.deepEqual(before, ['2030-01-01', '2030-01-08', '2030-01-15', '2030-01-22']);
  for (const patch of [
    { business_id: b },
    { to: '2030-01-15' },
    { to: '2030-02-30' },
    { from: '2030-01-09' },
    { original: '2030-01-03' },
  ]) {
    assert.ok([400, 409].includes((await post(url, { ...move, ...patch })).status));
  }
  assert.equal((await post(url, move)).status, 200);
  assert.equal((await post(url, move)).status, 409);
  assert.deepEqual(await dates(), [before[0], move.to, ...before.slice(2)]);
  assert.deepEqual(await dates('serie-verde', other), before);
  const reminders = async () =>
    (await api('reminders?business=serie-azul')).json.items
      .filter((r) => r.entity_id === id && r.entity_type === 'event')
      .map((r) => [r.id, r.due_date]);
  assert.deepEqual(await reminders(), [[rid, move.to]]);
  assert.equal(
    (await api('events/' + id, { method: 'PUT', body: { date: '2030-01-02' } })).status,
    409,
  );
  assert.equal((await post(url, { ...move, from: move.to, to: '2030-02-01' })).status, 200);
  assert.deepEqual(await dates('serie-azul', id, '2030-02-01', '2030-02-28'), ['2030-02-01']);
  assert.equal((await post('undo', {})).json.undone, true);
  assert.deepEqual(await reminders(), [[rid, move.to]]);
  const backup = (await api('export')).json;
  assert.ok(backup.events.find((e) => e.id === id).occurrence_moves);
  assert.equal((await post('undo', {})).json.undone, true);
  assert.deepEqual(await dates(), before);
  assert.deepEqual(await reminders(), [[rid, move.from]]);
  return { backup, dates, reminders, rid, move, before, id };
}
