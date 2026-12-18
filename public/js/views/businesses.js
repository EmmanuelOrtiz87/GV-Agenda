/**
 * Kairós — views/businesses.js · Gestor de emprendimientos (RF-47):
 * alta/edición/baja — se renderiza embebido en Configuración y en el modal
 * del botón + del switcher. Logo (recorte 256px) o emoji; baja bloqueada si
 * el emprendimiento tiene datos.
 */
import { el, openModal, toast, confirmDialog, ico, businessAvatarEl } from '../ui.js';
import { formModal } from '../forms.js';
import { api, state, loadBootstrap, withActor } from '../store.js';

/** Lista gestionable embebible (panel Configuración → Emprendimientos). */
export function renderBusinessManagerInto(container, { onChanged } = {}) {
  const wrap = el('div', {});
  container.append(wrap);

  const refresh = async () => {
    await loadBootstrap();
    render();
    onChanged?.();
  };

  function render() {
    const list = el('div', { class: 'biz-manager-list' });
    for (const b of state.businesses) {
      list.append(el('div', { class: 'biz-row' },
        businessAvatarEl(b, 42),
        el('div', { style: { flex: '1', minWidth: 0 } },
          el('div', { style: { fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' } },
            el('span', { style: { width: '10px', height: '10px', borderRadius: '50%', background: b.accent, display: 'inline-block' } }),
            b.name),
          el('div', { style: { fontSize: '12px', color: 'var(--k-ink-3)' } }, b.tagline || b.key)),
        el('div', { class: 'row-actions' },
          el('button', { class: 'btn btn-ghost btn-sm', onclick: () => editBusiness(b, refresh) }, ico('edit'), 'Editar'),
          el('button', { class: 'btn btn-ghost btn-sm', style: { color: 'var(--k-danger)' }, onclick: () => removeBusiness(b, refresh) }, ico('trash'), 'Eliminar')),
      ));
    }
    wrap.replaceChildren(
      list,
      el('div', { style: { marginTop: '12px' } },
        el('button', { class: 'btn', onclick: () => createBusiness(refresh) }, ico('plus'), 'Nuevo emprendimiento')),
    );
  }

  render();
  return { refresh };
}

/** Modal independiente (botón + del switcher). */
export function openBusinessManager({ onDone } = {}) {
  const body = el('div', {});
  const footer = el('div', { class: 'form-actions' });
  const { close } = openModal({ title: 'Emprendimientos', body, footer, wide: true });
  renderBusinessManagerInto(body, { onChanged: () => {} });
  footer.append(el('button', { class: 'btn btn-ghost', onclick: () => { close(); onDone?.(); } }, 'Listo'));
}

/** Parsea el work_hours de un emprendimiento (o null → defaults globales). */
function bizWh(b) {
  try {
    const wh = JSON.parse(b?.work_hours || '{}');
    if (wh && typeof wh === 'object') return wh;
  } catch { /* default */ }
  return {};
}

function toWorkHoursJson(values) {
  const days = String(values.work_days || '').split(',').map((s) => Number(s.trim()))
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return JSON.stringify({ start: values.work_start || '09:00', end: values.work_end || '22:00', days });
}

async function createBusiness(refresh) {
  const result = await formModal({
    title: 'Nuevo emprendimiento',
    fields: [
      { name: 'name', label: 'Nombre', type: 'text', required: true, placeholder: 'Ej: Gentle Vanguard' },
      { name: 'tagline', label: 'Rubro / bajada (opcional)', type: 'text', placeholder: 'Ej: Producto digital' },
      { name: 'accent', label: 'Color de acento', type: 'color', value: '#7C5CBF', half: true },
      { name: 'emoji', label: 'Emoji identificador (opcional)', type: 'emoji', hint: 'Se usa como ícono si no cargás logo.', value: '' },
      { name: 'logo', label: 'Logo / imagen (opcional)', type: 'logo', value: '' },
      { name: 'work_start', label: 'Días de atención — apertura', type: 'time', value: '09:00', half: true },
      { name: 'work_end', label: 'Días de atención — cierre', type: 'time', value: '22:00', half: true },
      { name: 'work_days', label: 'Días que abre', type: 'days', value: '1,2,3,4,5,6', hint: 'El calendario sombrea los días cerrados y avisa al agendar fuera de este horario.' },
    ],
    submitLabel: 'Crear emprendimiento',
    onSubmit: async (values) => {
      const payload = { ...values, work_hours: toWorkHoursJson(values) };
      delete payload.work_start;
      delete payload.work_end;
      delete payload.work_days;
      const created = await api.post('businesses', withActor(payload));
      toast(`"${created.name}" creado ✓ — ya podés trabajar en él`, 'ok', 3800);
      await refresh();
      const { setContextAndGo } = await import('../main.js');
      setContextAndGo(created.key, 'dashboard');
      return true;
    },
  });
  return result;
}

async function editBusiness(b, refresh) {
  const wh = bizWh(b);
  await formModal({
    title: `Editar ${b.name}`,
    fields: [
      { name: 'name', label: 'Nombre', type: 'text', required: true, value: b.name },
      { name: 'tagline', label: 'Rubro / bajada', type: 'text', value: b.tagline || '' },
      { name: 'accent', label: 'Color de acento', type: 'color', value: b.accent, half: true },
      { name: 'emoji', label: 'Emoji identificador (opcional)', type: 'emoji', value: b.emoji || '' },
      { name: 'logo', label: 'Logo / imagen (opcional)', type: 'logo', value: b.logo || '' },
      { name: 'work_start', label: 'Días de atención — apertura', type: 'time', value: wh.start || '09:00', half: true },
      { name: 'work_end', label: 'Días de atención — cierre', type: 'time', value: wh.end || '22:00', half: true },
      { name: 'work_days', label: 'Días que abre', type: 'days', value: Array.isArray(wh.days) ? wh.days.join(',') : '1,2,3,4,5,6', hint: 'El calendario sombrea los días cerrados y avisa al agendar fuera de este horario. Vacío = usa los días hábiles globales.' },
    ],
    submitLabel: 'Guardar cambios',
    onSubmit: async (values) => {
      const payload = { ...values, work_hours: toWorkHoursJson(values) };
      delete payload.work_start;
      delete payload.work_end;
      delete payload.work_days;
      await api.put(`businesses/${b.id}`, withActor(payload));
      toast('Emprendimiento actualizado ✓');
      await refresh();
      return true;
    },
  });
}

async function removeBusiness(b, refresh) {
  const go = await confirmDialog({
    title: `Eliminar ${b.name}`,
    message: 'Se elimina el emprendimiento de la agenda. Solo es posible si no tiene contactos, eventos, notas, recordatorios ni cálculos asociados.',
    okLabel: 'Eliminar',
    danger: true,
  });
  if (!go) return;
  try {
    await api.del(`businesses/${b.id}`);
    toast(`"${b.name}" eliminado`, 'warn');
    if (state.context === b.key) {
      const { setContextAndGo } = await import('../main.js');
      setContextAndGo('general', 'dashboard');
    }
    await refresh();
  } catch (err) {
    toast(err.payload?.message || 'No se pudo eliminar', 'err', 5000);
  }
}
