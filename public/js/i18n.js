/**
 * GV Agenda — i18n.js · Internacionalización es/en/pt (fase 1: shell + navegación
 * + dashboard + calendario). Clave = texto fuente en español: t('Calendario') devuelve
 * la traducción del idioma activo o el texto original si no hay traducción (passthrough),
 * lo que permite cobertura incremental sin claves abstractas.
 * Idioma: localStorage 'gv-cc-lang' (clave global del stack, default 'es';
 * fallback legacy 'gvag-lang'). Selector en topbar y Preferencias.
 */

const DICTS = {
  en: {
    'El cambio se guardó. Actualizá el calendario.': 'Saved. Refresh the calendar.',
    'Mover solo esta cita': 'Move this appointment only',
    'Editar serie': 'Edit series',
    'Nueva fecha': 'New date',
    'Mover cita': 'Move appointment',
    'Se mantiene la hora. El recordatorio vinculado de ese día también se mueve.': 'The time stays the same. A linked reminder for that date moves with the appointment.',
    'Avisos del navegador desactivados. Consultá Recordatorios.': 'Browser notifications are off. Check Reminders.',
    'Cita reprogramada': 'Appointment rescheduled',
    'Cita y recordatorio reprogramados': 'Appointment and reminder rescheduled',
    'Las demás acciones afectan a toda la serie.': 'Other actions affect the whole series.',
    'Fecha original': 'Original date',
    'Elegí una fecha válida y distinta de la actual.': 'Choose a different valid date.',
    'La cita cambió. Actualizá el calendario.': 'This appointment changed. Refresh the calendar.',
    'Ya hay una cita de esta serie en esa fecha.': 'This series already has an appointment on that date.',
    'Revisá los recordatorios vinculados antes de mover la cita.': 'Review the linked reminders before moving the appointment.',
    // Navegación
    'Inicio': 'Home', 'Calendario': 'Calendar', 'Contactos': 'Contacts', 'Notas': 'Notes',
    'Recordatorios': 'Reminders', 'Calculadora': 'Calculator', 'Historial': 'History',
    'Emprendimientos': 'Businesses', 'Vista general': 'Overview',
    'General': 'All', 'Vista unificada de los emprendimientos': 'Unified view of the businesses',
    // Dashboard
    'Contactos': 'Contacts',
    'Eventos esta semana': 'Events this week',
    'Recordatorios pendientes': 'Pending reminders',
    'Notas activas': 'Active notes',
    'PENDIENTES DE HOY — SE REPITEN TODOS LOS DÍAS HASTA QUE LOS RESUELVAS': 'TODAY\'S DUE — THEY REPEAT EVERY DAY UNTIL YOU RESOLVE THEM',
    'Nada pendiente. Cuando crees recordatorios (o guardes cálculos con vencimiento), aparecen acá cada día.': 'Nothing due. When you create reminders (or save calculations with a due date), they show up here every day.',
    'Nuevo': 'New',
    // Calendario
    'Hoy': 'Today', 'Mes': 'Month', 'Semana': 'Week', 'Día': 'Day',
    'Evento': 'Event', 'Cita': 'Appointment', 'Reunión': 'Meeting', 'Entrega': 'Delivery',
    'Live': 'Live', 'Franja reservada': 'Reserved slot', 'Nota': 'Note',
    'Pago/cálculo': 'Payment/calculation', 'Cálculo / Pago': 'Calculation / Payment',
    'pendiente': 'pending', 'completado': 'completed', 'cancelado': 'cancelled',
    'franja rayada = fuera de horario laboral': 'hatched strip = outside working hours',
    // Tipos de evento (combos/detalles)
    'reunion': 'meeting', 'entrega': 'delivery', 'cita': 'appointment', 'bloque': 'reserved slot',
    // Estados
    'confirmado': 'confirmed', 'resuelto': 'resolved', 'resuelta': 'resolved',
    'activo': 'active', 'activa': 'active',
    // Preferencias
    'Preferencias': 'Settings', 'Idioma': 'Language',
    // Dashboard extras
    'Agenda': 'Agenda', 'Pendientes de hoy': 'Due today',
    'Vencidos': 'Overdue', 'Para hoy': 'For today', 'Próximos': 'Upcoming', 'Sin fecha': 'No date',
  },
  pt: {
    'El cambio se guardó. Actualizá el calendario.': 'Alteração salva. Atualize o calendário.',
    'Mover solo esta cita': 'Mover apenas este compromisso',
    'Editar serie': 'Editar série',
    'Nueva fecha': 'Nova data',
    'Mover cita': 'Mover compromisso',
    'Se mantiene la hora. El recordatorio vinculado de ese día también se mueve.': 'O horário é mantido. O lembrete vinculado a esse dia também muda de data.',
    'Avisos del navegador desactivados. Consultá Recordatorios.': 'Notificações do navegador desativadas. Consulte Lembretes.',
    'Cita reprogramada': 'Compromisso remarcado',
    'Cita y recordatorio reprogramados': 'Compromisso e lembrete remarcados',
    'Las demás acciones afectan a toda la serie.': 'As demais ações afetam toda a série.',
    'Fecha original': 'Data original',
    'Elegí una fecha válida y distinta de la actual.': 'Escolha outra data válida.',
    'La cita cambió. Actualizá el calendario.': 'O compromisso mudou. Atualize o calendário.',
    'Ya hay una cita de esta serie en esa fecha.': 'Já existe um compromisso desta série nessa data.',
    'Revisá los recordatorios vinculados antes de mover la cita.': 'Confira os lembretes vinculados antes de mover o compromisso.',
    'Inicio': 'Início', 'Calendario': 'Calendário', 'Contactos': 'Contatos', 'Notas': 'Anotações',
    'Recordatorios': 'Lembretes', 'Calculadora': 'Calculadora', 'Historial': 'Histórico',
    'Emprendimientos': 'Negócios', 'Vista general': 'Visão geral',
    'General': 'Geral', 'Vista unificada de los emprendimientos': 'Visão unificada dos negócios',
    'Eventos esta semana': 'Eventos desta semana',
    'Recordatorios pendientes': 'Lembretes pendentes',
    'Notas activas': 'Anotações ativas',
    'PENDIENTES DE HOY — SE REPITEN TODOS LOS DÍAS HASTA QUE LOS RESUELVAS': 'PENDENTES DE HOJE — REPETEM TODOS OS DIAS ATÉ QUE VOCÊ OS RESOLVA',
    'Nada pendiente. Cuando crees recordatorios (o guardes cálculos con vencimiento), aparecen acá cada día.': 'Nada pendente. Quando você criar lembretes (ou salvar cálculos com vencimento), eles aparecem aqui todos os dias.',
    'Nuevo': 'Novo',
    'Hoy': 'Hoje', 'Mes': 'Mês', 'Semana': 'Semana', 'Día': 'Dia',
    'Evento': 'Evento', 'Cita': 'Compromisso', 'Reunión': 'Reunião', 'Entrega': 'Entrega',
    'Live': 'Live', 'Franja reservada': 'Horário reservado', 'Nota': 'Anotação',
    'Pago/cálculo': 'Pagamento/cálculo', 'Cálculo / Pago': 'Cálculo / Pagamento',
    'pendiente': 'pendente', 'completado': 'concluído', 'cancelado': 'cancelado',
    'franja rayada = fuera de horario laboral': 'faixa hachurada = fora do horário de trabalho',
    'reunion': 'reunião', 'entrega': 'entrega', 'cita': 'compromisso', 'bloque': 'horário reservado',
    'confirmado': 'confirmado', 'resuelto': 'resolvido', 'resuelta': 'resolvida',
    'activo': 'ativo', 'activa': 'ativa',
    'Preferencias': 'Preferências', 'Idioma': 'Idioma',
    // Dashboard extras
    'Agenda': 'Agenda', 'Pendientes de hoy': 'Pendentes de hoje',
    'Vencidos': 'Vencidos', 'Para hoy': 'Para hoje', 'Próximos': 'Próximos', 'Sin fecha': 'Sem data',
  },
};

export const LANGS = [
  { value: 'es', label: 'Español' },
  { value: 'en', label: 'English' },
  { value: 'pt', label: 'Português' },
];

export function getLang() {
  // Clave global del stack (gv-cc-lang) con fallback a la legacy gvag-lang.
  const l = localStorage.getItem('gv-cc-lang') || localStorage.getItem('gvag-lang');
  return l && DICTS[l] ? l : 'es';
}

export function setLang(lang) {
  document.documentElement.lang = lang;
  const remove = (k) => localStorage.removeItem(k);
  const put = (k) => localStorage.setItem(k, lang);
  if (lang === 'es') { remove('gv-cc-lang'); remove('gvag-lang'); }
  else { put('gv-cc-lang'); put('gvag-lang'); }
}

/** Traduce un texto fuente (es) al idioma activo. Passthrough si no hay entrada. */
export function t(esText) {
  const lang = getLang();
  if (lang === 'es') return esText;
  return DICTS[lang]?.[esText] ?? esText;
}
