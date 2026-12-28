import {sessionPresentation} from '../clinical-attendance-evidence-v422.mjs';
import {data,runtime,todayISO,patientById} from '../state.js';
import {pageHead,fmtDate,badge,empty,esc} from '../ui.js';
import {appointmentValidForPatient,appointmentIsPerformed,paymentStateForAppointment} from '../payment-status-v322.mjs';
import {sessionPhase,elapsedSeconds,formatElapsed} from '../clinical-session-domain-v370.mjs';
import {strictRecordMatch} from '../clinical-source-precedence-v401.mjs';
import {isSubstantiveRecord,isPlaceholderRecord} from '../clinical-documentation-policy-v374.mjs';
const list=v=>Array.isArray(v)?v.filter(Boolean):[];
const order=(a,b)=>String(a.date||'').localeCompare(String(b.date||''))||String(a.time||'').localeCompare(String(b.time||''));
const valid=a=>Boolean(patientById(a.patientId))&&appointmentValidForPatient(a,patientById(a.patientId));
const name=id=>patientById(id)?.preferredName||patientById(id)?.name||'Paciente não localizado';
const final=r=>['Finalizado','Validado','Aprovado'].includes(r.status)||r.validatedByProfessional===true||Boolean(r.professionalValidatedAt);
const navigate=(id,tab,label)=>'<button class="btn secondary" data-action="select-patient" data-id="'+esc(id)+'" data-target="'+esc(tab)+'">'+esc(label)+'</button>';
export function pendingClinicalItems(appointments,records){
 const rows=[];
 for(const a of list(appointments).filter(valid).filter(appointmentIsPerformed)){
  const matches=list(records).filter(r=>strictRecordMatch(r,a)&&!isPlaceholderRecord(r));
  if(matches.some(r=>final(r)&&isSubstantiveRecord(r)))continue;
  rows.push({patientId:a.patientId,date:a.date,time:a.time,label:matches.length?'Revisar prontuário': 'Conferir ata e prontuário',appointmentId:a.id});
 }
 for(const r of list(records).filter(r=>!final(r)&&!isPlaceholderRecord(r)&&patientById(r.patientId))){
  if(!rows.some(x=>x.patientId===r.patientId&&list(appointments).some(a=>a.id===x.appointmentId&&strictRecordMatch(r,a))))rows.push({patientId:r.patientId,date:r.date,time:r.time,label:'Revisar rascunho',recordId:r.id});
 }
 return rows.sort((a,b)=>order(b,a));
}
function row(x){return '<div class="bp-row"><div><strong data-sensitive>'+esc(name(x.patientId))+'</strong><div class="small muted" data-sensitive>'+esc(x.date?fmtDate(x.date):'Sem data')+' · '+esc(x.time||'—')+'</div></div><span class="badge">'+esc(x.label)+'</span>'+navigate(x.patientId,'records','Abrir ficha')+'</div>'}
export function renderRecordQueue(){
 const pending=pendingClinicalItems(data.appointments,data.records);
 const history=list(data.records).filter(r=>final(r)&&patientById(r.patientId)&&!isPlaceholderRecord(r)).sort((a,b)=>order(b,a));
 return pageHead('Prontuários','Revisão e histórico no cofre clínico')+'<section class="grid grid-2"><div class="card"><h3>Pendências ('+pending.length+')</h3>'+(pending.length?pending.map(row).join(''):empty('Tudo em dia','Nenhuma pendência encontrada.'))+'</div><div class="card"><h3>Histórico validado ('+history.length+')</h3>'+(history.length?history.map(r=>row({...r,label:'Validado'})).join(''):empty('Sem registros validados','O histórico aparecerá aqui.'))+'</div></section>';
}
export function renderBlueprintDashboard(){
 const today=todayISO(),appointments=list(data.appointments).filter(valid).sort(order),pending=pendingClinicalItems(appointments,data.records),day=appointments.filter(a=>a.date===today&&sessionPhase(a)!=='cancelled');
 const running=appointments.find(a=>sessionPhase(a)==='in_progress'),next=running||appointments.find(a=>a.date>=today&&sessionPhase(a)==='scheduled'&& (a.date!==today||String(a.time||'')>=new Date().toTimeString().slice(0,5)))||day.find(a=>sessionPhase(a)==='scheduled');
 const headline=next?'<div class="bp-eyebrow">'+(running?'SESSÃO EM ANDAMENTO':'PRÓXIMA SESSÃO')+'</div><h2 data-sensitive>'+esc(name(next.patientId))+'</h2><p data-sensitive>'+esc(fmtDate(next.date))+' · '+esc(next.time||'—')+' · '+esc(next.modality||'')+'</p>'+(running?'<p class="bp-timer" data-rm-session-timer="'+esc(next.id)+'">'+esc(formatElapsed(elapsedSeconds(next)))+'</p>':'')+'<div class="flex gap-8 wrap">'+(running||next.date===today?'<button class="btn" data-action="'+(running?'clinical-session-open-meet-v370':'clinical-session-start-v370')+'" data-id="'+esc(next.id)+'">'+(running?'Voltar à sessão':'Iniciar sessão')+'</button>':'')+navigate(next.patientId,'atendimento','Preparar atendimento')+navigate(next.patientId,'summary','Ver ficha')+(running?'<button class="btn secondary" data-action="clinical-session-end-v370" data-id="'+esc(next.id)+'">Encerrar sessão</button>':'')+'</div>':'<div class="bp-eyebrow">AGENDA LIVRE</div><h2>Sem próximas sessões</h2><button class="btn" data-action="new-appointment">Agendar sessão</button>';
 const apRow=a=>'<div class="bp-row"><time>'+esc(a.time||'—')+'</time><div><strong data-sensitive>'+esc(name(a.patientId))+'</strong><div class="small muted">'+esc(a.modality||'')+' · '+esc(a.duration||50)+' min</div></div>'+('<span class="badge '+(sessionPresentation(a).confirmed?'success':'')+'">'+esc(sessionPresentation(a).label)+'</span>')+navigate(a.patientId,'atendimento','Abrir')+'</div>';
 const unpaid=appointments.filter(a=>appointmentIsPerformed(a)&&paymentStateForAppointment(a,{payments:list(data.payments),appointments}).code==='unpaid').length;
 const tasks=list(data.tasks).filter(x=>!['Concluída','Respondida'].includes(x.status)).length;
 return pageHead('Hoje',new Date(today+'T12:00:00').toLocaleDateString('pt-BR',{dateStyle:'full'}),'<button class="btn" data-action="new-appointment">Agendar sessão</button><button class="btn secondary" data-action="new-patient">Novo paciente</button>')+'<section class="bp-hero">'+headline+'</section><section class="bp-home-grid"><div class="card bp-day"><div class="card-title"><h3>Agenda de hoje ('+day.length+')</h3><button class="btn ghost" data-route="agenda">Ver semana</button></div>'+(day.length?day.map(apRow).join(''):empty('Agenda livre','Nenhuma sessão hoje.'))+'</div><div class="card bp-pending"><div class="card-title"><h3>Pendências ('+pending.length+')</h3><button class="btn ghost" data-route="records">Ver todas</button></div>'+(pending.length?pending.slice(0,4).map(row).join(''):empty('Sem pendências de prontuário','Os registros continuam disponíveis na ficha.'))+'<div class="bp-row"><span>Pagamentos em aberto</span>'+badge(String(unpaid))+'<button class="btn ghost" data-route="financeiro">Conferir</button></div><div class="bp-row"><span>Tarefas abertas</span>'+badge(String(tasks))+'<button class="btn ghost" data-route="patients">Pacientes</button></div><div class="bp-row"><span>Auditoria e sincronização</span><button class="btn ghost" data-route="settings">Conferir</button></div></div></section>';
}
