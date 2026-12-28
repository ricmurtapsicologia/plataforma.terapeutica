// The rule belongs to the encrypted settings store. Never embed an identity in the bundle.
import {appointmentSeriesDates,patientCanSchedule} from './agenda-domain-v330.mjs';
import {evidenceRank} from './clinical-source-precedence-v401.mjs';
import {appointmentIsCancelled,appointmentValidForPatient,paymentsForAppointment} from './payment-status-v322.mjs';

const days=['domingo','segunda-feira','terça-feira','quarta-feira','quinta-feira','sexta-feira','sábado'];
const weekday=date=>new Date(date+'T12:00:00Z').getUTCDay();
export function monday(date){
  appointmentSeriesDates(date);
  const d=new Date(date+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  return d.toISOString().slice(0,10);
}
export function weeklyRule(patient,anchor,time){
  if(!patientCanSchedule(patient))throw Error('Selecione um paciente ativo.');
  if(!/^(?:0[6-9]|1[0-9]|2[0-3]):[0-5][0-9]$/.test(time))throw Error('Escolha um horário da grade, a partir das 06:00.');
  return {id:'weekly_slot_'+patient.id,kind:'weekly-slot',patientId:patient.id,active:true,anchor,time,from:monday(anchor),day:weekday(anchor)};
}
const scheduleRetirements=(data,id)=>(data.settings||[]).filter(x=>x?.kind==='clinical-owner-schedule-retirement-v1'&&x.patientId===id&&x.authorizedAt&&x.cutoff).sort((a,b)=>String(b.authorizedAt).localeCompare(String(a.authorizedAt)));
export function scheduleRetirementFor(data,id){return scheduleRetirements(data,id)[0]||null;}
export function ruleFor(data,id){
  const patient=(data.patients||[]).find(p=>p.id===id),retirement=scheduleRetirementFor(data,id);
  if(patient&&!patientCanSchedule(patient))return undefined;
  return data.settings?.find(x=>x?.kind==='weekly-slot'&&x.patientId===id&&x.active===true&&(!retirement||String(x.updatedAt||'')>String(patient?.reactivatedAt&&patient.reactivatedAt>retirement.authorizedAt?patient.reactivatedAt:retirement.authorizedAt)));
}
// Calendar metadata is not attendance. Never resurrect old, unlinked series
// after patient reactivation. New deliberate platform appointments may link
// by their stable identity, not by date or title alone.
export function calendarRetirementAllows(data,patient,parts,event,stable){
 if(!patient?.id||!parts?.date)return false;
 const retirement=scheduleRetirementFor(data,patient.id);
 if(['Inativo','Encerrado','Arquivado'].includes(patient.status)){const limit=retirement?.cutoff||String(patient.inactiveAt||patient.careEndedAt||'').slice(0,10);return Boolean(stable&&stable.patientId===patient.id&&limit&&(retirement?.cutoffExclusive?parts.date<=limit:parts.date<limit));}
 if(!retirement)return true;
 const retiredDate=scheduleRetirements(data,patient.id).some(e=>e.cutoffExclusive?parts.date>e.cutoff:parts.date>e.cutoff||parts.date===e.cutoff&&parts.time>e.cutoffTime);
 if(!retiredDate)return true;
 if(stable&&stable.patientId===patient.id&&stable.id&&String(stable.createdAt||'')>retirement.authorizedAt&&(!patient.reactivatedAt||String(stable.createdAt)>=patient.reactivatedAt))return true;
 // An old recurring event may expose a newly generated instance id.
 // Without authentic series provenance, require an explicit platform booking.
 if(event?.recurringEventId||!event?.created)return false;
 const era=String(patient.reactivatedAt||retirement.authorizedAt);
 return Number.isFinite(Date.parse(event.created))&&Date.parse(event.created)>Date.parse(era)&&(!patient.reactivatedAt||parts.date>=patient.reactivatedAt.slice(0,10));
}
export function describeRule(rule){
  return days[rule.day]+' às '+rule.time;
}
const applies=(rule,a)=>Boolean(rule&&a?.patientId===rule.patientId&&a.date>=rule.from);
const slotMatches=(rule,a)=>weekday(a.date)===rule.day&&a.time===rule.time;
export function calendarSlotAllowed(data,patientId,parts,linked){
  const rule=ruleFor(data,patientId);
  if(linked?.weeklyHold)return false;
  if(!rule||(!applies(rule,linked)&&parts.date<rule.from))return true;
  // The calendar may corroborate a slot but never move it or create a new one in the fixed period.
  return Boolean(linked&&linked.date===parts.date&&linked.time===parts.time&&slotMatches(rule,parts));
}
export function validateSlot(data,a){
  if(appointmentIsCancelled(a))return;
  const rule=ruleFor(data,a.patientId);
  if(!applies(rule,a))return;
  if(!slotMatches(rule,a))throw Error('Horário fixo semanal: '+describeRule(rule)+'.');
  const start=monday(a.date);
  if(data.appointments.some(x=>x?.patientId===a.patientId&&x.id!==a.id&&x.date&&!appointmentIsCancelled(x)&&monday(x.date)===start))
    throw Error('Já existe uma sessão deste paciente nesta semana. Confira o histórico antes de agendar.');
}
export function protectedSession(data,a){
  const key=a.clinicalSessionId||a.id;
  return Boolean(a.attendanceStatus||a.status==='Realizada'||a.sessionStartedAt||a.sessionEndedAt||
    ['Em andamento','Encerrada'].includes(a.clinicalSessionState)||a.gemini?.fileId||a.source?.type==='google-meet-gemini'||evidenceRank(a)>=2||
    a.paymentReconciled||a.paymentId||a.paymentStatus==='Pago'||paymentsForAppointment(a,data).length||
    [...(data.records||[]),...(data.notes||[])].some(r=>r&&(r.appointmentId===a.id||r.clinicalSessionId===key||
      (r.patientId===a.patientId&&r.date===a.date&&(!r.time||r.time===a.time)))));
}
export function reviewWeeklies(data,rule){
  const hold=[],preserved=[],keep=[],occupied=new Set();
  const rows=data.appointments.filter(a=>applies(rule,a)&&!appointmentIsCancelled(a))
    .sort((a,b)=>a.date.localeCompare(b.date)||String(a.time).localeCompare(String(b.time))||String(a.id).localeCompare(String(b.id)));
  const fixed=rows.filter(a=>protectedSession(data,a));
  for(const a of fixed){
    const week=monday(a.date);
    if(!slotMatches(rule,a)||occupied.has(week))preserved.push(a);
    occupied.add(week);
  }
  const protectedIds=new Set(fixed.map(a=>a.id));
  for(const a of rows){
    if(protectedIds.has(a.id))continue;
    const week=monday(a.date);
    if(!slotMatches(rule,a)||occupied.has(week))hold.push(a);
    else {keep.push(a);occupied.add(week)}
  }
  return {hold,preserved,keep};
}
export function holdRow(a,at){
  return {...a,status:'Cancelada',weeklyHold:{status:a.status||'Agendada',at},updatedAt:at};
}
export function visibleSlot(a,p){
  return !appointmentIsCancelled(a)&&appointmentValidForPatient(a,p);
}
export function weekNotice(data,list){
  if(!data.patients.length&&!data.appointments.length)return 'Base local vazia. Confira a sincronização em Configurações antes de considerar estes horários livres.';
  const seen=new Set();
  for(const a of list){
    if(!a.patientId||appointmentIsCancelled(a)||a.attendanceStatus==='Faltou')continue;
    const rule=ruleFor(data,a.patientId);
    if(applies(rule,a)&&!slotMatches(rule,a))return 'Há uma sessão fora do horário fixo. Confira o histórico e revise a regra antes de agendar.';
    if(seen.has(a.patientId))return 'Há mais de uma sessão na semana para o mesmo paciente. Confira os horários e a recorrência.';
    seen.add(a.patientId);
  }
  return '';
}
