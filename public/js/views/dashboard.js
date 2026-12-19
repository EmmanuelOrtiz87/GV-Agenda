/**
 * Kairós — views/dashboard.js · Inicio (RF-03/05/49):
 * - Contexto General: vista unificada global, operable incluso sin emprendimientos (D-32).
 * - Contexto Malabis/Nova: workspace del emprendimiento — marca propia, KPIs,
 *   pendientes y calendario exclusivos de ese negocio (RF-49).
 */
import { el, clear, ico, entityBadge, businessAvatarEl } from '../ui.js';
import { t } from '../i18n.js';
import {
  api, state, businessByKey, contextBusiness, relativeDay, loadPendings, refreshCounts,
} from '../store.js';
import { calendarWidget } from './calendar.js';
import {
  completeEntity, pauseReminder, cancelWithReason, openDetail,
} from './entity-forms.js';

export async function dashboardPage(container) {
  const ctxBiz = contextBusiness();
  const isGeneral = !ctxBiz;

  const head = el('div', { class: 'page-head' });
  if (isGeneral) {
    head.append(el('h1', { class: 'page-title' },
      el('img', { src: '/assets/brand/gv/favicon.svg', alt: '', style: { borderRadius: '50%' } }),
      el('span', {},
        el('span', { class: 'ctx-badge', style: { display: 'block', fontFamily: 'var(--k-font-body)' } }, t('Vista unificada de los emprendimientos')),
        t('General'))));
  } else {
    head.append(el('h1', { class: 'page-title' },
      businessAvatarEl(ctxBiz, 38),
      el('span', {},
        el('span', { class: 'ctx-badge', style: { display: 'block', fontFamily: 'var(--k-font-body)', color: ctxBiz.accent } }, ctxBiz.tagline || 'Emprendimiento'),
        ctxBiz.name)));
  }

  const kpis = el('div', { class: 'kpi-grid' });
  const pendCard = el('div', { class: 'card card-pad', style: { marginBottom: '22px' } });
  const calHost = el('div', {});
  container.append(head, kpis, pendCard, calHost);

  const widget = calendarWidget({ onChanged: refresh });
  calHost.append(widget.root);

  await refresh();

  async function refresh() {
    await Promise.all([refreshCounts(), loadPendings()]);
    renderKpis();
    renderPendings();
    await widget.refresh();
  }

  function renderKpis() {
    clear(kpis);
    const c = state.counts || {};
    const bizId = ctxBiz?.id;
    const forBiz = (rows) => (bizId ? (rows || []).filter((r) => r.business_id === bizId) : rows || []);
    const sum = (rows) => forBiz(rows).reduce((a, r) => a + r.n, 0);
    const byBiz = (rows) => forBiz(rows).map((r) => {
      const b = state.businesses.find((x) => x.id === r.business_id);
      const label = r.business_id == null ? t('General') : b?.name || '#' + r.business_id;
      return `${label}: ${r.n}`;
    }).join(' · ');

    const defs = [
      { label: t('Contactos'), num: sum(c.contacts), color: 'var(--k-accent)', detail: byBiz(c.contacts) },
      { label: t('Eventos esta semana'), num: sum(c.eventsWeek), color: 'var(--k-t-reunion)', detail: byBiz(c.eventsWeek) },
      { label: t('Recordatorios pendientes'), num: sum(c.pendingReminders), color: 'var(--k-t-reminder)', detail: byBiz(c.pendingReminders) },
      { label: t('Notas activas'), num: sum(c.activeNotes), color: 'var(--k-t-note)', detail: byBiz(c.activeNotes) },
    ];
    for (const d of defs) {
      kpis.append(el('div', { class: 'card kpi', style: { '--kpi-c': d.color } },
        el('div', { class: 'kpi-num' }, String(d.num)),
        el('div', { class: 'kpi-label' }, d.label),
        d.detail ? el('div', { style: { fontSize: '11px', color: 'var(--k-ink-3)' } }, d.detail) : null));
    }
  }

  function renderPendings() {
    const p = state.pendings;
    clear(pendCard);
    pendCard.append(el('h2', { style: { fontSize: '13px', letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--k-ink-3)', fontWeight: 700, marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '7px' } },
      ico('bell', 'ico'),
      isGeneral ? ` ${t('PENDIENTES DE HOY — SE REPITEN TODOS LOS DÍAS HASTA QUE LOS RESUELVAS')}` : ` ${t('Pendientes de hoy')} · ${ctxBiz.name}`));

    if (!p || !p.total) {
      pendCard.append(el('p', { style: { color: 'var(--k-ink-3)', fontSize: '13.5px' } }, t('Nada pendiente. Cuando crees recordatorios (o guardes cálculos con vencimiento), aparecen acá cada día.')));
      return;
    }

    const list = el('div', { class: 'pend-list' });
    const groups = [
      [t('Vencidos'), p.overdue],
      [t('Para hoy'), p.now],
      [t('Próximos'), p.upcoming],
      [t('Sin fecha'), p.undated],
    ];
    for (const [label, items] of groups) {
      for (const r of items || []) list.append(pendRow(r, label));
    }
    pendCard.append(list);
  }

  function pendRow(r, groupLabel) {
    const biz = businessByKey(r.business_key);
    const overdue = groupLabel === 'Vencidos';
    return el('div', { class: `pend-item${overdue ? ' overdue' : ''}` },
      el('div', { class: 'pend-text' },
        el('div', { style: { fontWeight: 600, fontSize: '13.5px' } }, r.text),
        el('div', { class: 'pend-meta' },
          biz && isGeneral ? `${biz.name}` : '',
          r.due_date ? ` · vence ${relativeDay(r.due_date)}` : ' · sin fecha límite',
          r.contact_name ? ` · ${r.contact_name}` : '')),
      el('div', { class: 'pend-actions' },
        el('button', { class: 'icon-action ok', title: 'Marcar resuelto', onclick: () => completeEntity('reminder', r, refresh) }, ico('check')),
        el('button', { class: 'icon-action', title: 'Pausar (con motivo)', onclick: () => pauseReminder(r, refresh) }, ico('pause')),
        el('button', { class: 'icon-action danger', title: 'Cancelar (con motivo)', onclick: () => cancelWithReason('reminder', r, refresh) }, ico('x'))),
    );
  }
}
