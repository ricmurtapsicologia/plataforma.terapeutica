import {data,runtime,selectedPatient,todayISO,nowISO} from './state.js';
import {putEncrypted,bulkPutEncryptedAtomic} from './database.js';
import {appointmentIsPerformed,appointmentIsCancelled} from './payment-status-v322.mjs';
import {linkedRecords} from './clinical-documentation-policy-v374.mjs';
import {modal,closeModal,toast,fmtDate,esc} from './ui.js';
import {assert} from './validation.js';
import {addActivity} from './audit.js';

const arr=v=>Array.isArray(v)?v.filter(Boolean):[];
const q=s=>document.querySelector(s);
const ISO_DATE=/^\d{4}-\d{2}-\d{2}$/;
let enforcingClosedSchedules=false;
let invariantTimer=null;

function patientIdFromCard(card){return card?.querySelector('[data-id]')?.dataset.id||''}
function patientForCard(card){const id=patientIdFromCard(card);return arr(data.patients).find(p=>p?.id===id)||null}
function patientByIdLocal(id){return arr(data.patients).find(p=>p?.id===id)||null}
function isClosed(p){return p?.status==='Encerrado'}
function datePart(value=''){const m=String(value||'').match(/^(\d{4}-\d{2}-\d{2})/);return m?.[1]||''}
function closureDate(p){
  if(!isClosed(p))return'';
  if(ISO_DATE.test(p?.careEndedAt||''))return p.careEndedAt;
  return datePart(p?.careEndedRecordedAt)||datePart(p?.updatedAt)||todayISO();
}
function futureScheduled(a,patientId,endDate,now=new Date()){
  if(!a?.id||a.patientId!==patientId||!a.date||a.date<endDate||appointmentIsPerformed(a)||appointmentIsCancelled(a)||a.attendanceStatus||a.sessionStartedAt||a.sessionEndedAt||a.clinicalSessionState==='Em atendimento'||a.clinicalSessionState==='Encerrada'||a.source?.type==='google-meet-gemini'||a.gemini?.fileId)return false;
  const start=new Date(a.date+'T'+(a.time||'00:00')+':00');
  return start>now&&!linkedRecords(data.records,a).length;
}
function appointmentsFromClosure(patientId,endDate){return arr(data.appointments).filter(a=>futureScheduled(a,patientId,endDate))}
function cancellationRows(patientId,endDate){return appointmentsFromClosure(patientId,endDate).map(a=>({...a,status:'Cancelada',attendanceStatus:'Desmarcou',attendanceUpdatedAt:nowISO(),updatedAt:nowISO(),cancellationReason:'Interrupção do acompanhamento',whatsappConfirmationStatus:'Desmarcada'}))}
function upsertMemory(store,rows){for(const row of rows){const i=data[store].findIndex(x=>x.id===row.id);if(i>=0)data[store][i]=row}}
async function saveStatusAndAgenda(p,status,date,cancel){
  if(runtime.locked||!runtime.key||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying)throw Error('Aguarde a base clínica estar disponível.');
  if(arr(data.appointments).some(a=>a.patientId===p.id&&a.clinicalSessionState==='Em atendimento'&&!a.sessionEndedAt))throw Error('Encerre a sessão em andamento antes de alterar o status.');
  const at=nowISO(),updated={...p,status,updatedAt:at,...(status==='Inativo'?{inactiveAt:date,careEndedAt:'',careEndedRecordedAt:'',inactivationRecordedAt:at,cancelOnInactivation:cancel}:{careEndedAt:date,careEndedRecordedAt:at})};
  const rows=cancel?cancellationRows(p.id,date):[];
  const batches=[{storeName:'patients',values:[updated]},...(rows.length?[{storeName:'appointments',values:rows}]:[])];
  await bulkPutEncryptedAtomic(batches,runtime.key,{verify:true});
  upsertMemory('patients',[updated]);upsertMemory('appointments',rows);
  try{await addActivity(status==='Inativo'?'Paciente inativado':'Atendimento encerrado',{entity:'patients',patientId:p.id,entityId:p.id,details:'Histórico preservado; '+rows.length+' agendamento(s) futuro(s) cancelado(s).'})}catch(error){console.warn('Auditoria de status:',error?.message||error)}
  return rows.length;
}
function showInactivationModal(){
  const p=selectedPatient();assert(p&&!['Inativo','Encerrado','Arquivado','Profissional'].includes(p.status),'Paciente não está em acompanhamento.');
  const count=appointmentsFromClosure(p.id,todayISO()).length;
  modal('Inativar paciente',`<p>Retira o paciente do acompanhamento ativo. Prontuários, anamnese, plano, pagamentos e histórico serão preservados.</p><label class="flex gap-8 mt-12"><input type="checkbox" id="rm-inactivate-cancel" checked>Cancelar ${count} agendamento(s) futuro(s) ainda não realizado(s)</label><p class="small muted mt-12">A sincronização com a agenda depende da conexão Google. A reativação não recria sessões.</p>`,`<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn" data-action="confirm-inactivate-patient" data-id="${esc(p.id)}">Confirmar inativação</button>`);
}
async function inactivatePatient(id){
  const p=selectedPatient();assert(p&&p.id===id&&!['Inativo','Encerrado','Arquivado','Profissional'].includes(p.status),'Paciente não está em acompanhamento.');
  const count=await saveStatusAndAgenda(p,'Inativo',todayISO(),Boolean(q('#rm-inactivate-cancel')?.checked));
  closeModal();runtime.patientTab='summary';window.__rmRender?.();toast('Paciente inativado. Histórico preservado. '+count+' agendamento(s) cancelado(s).','success');
}

function updateClosureCount(){
  const p=selectedPatient(),date=q('#patient-end-date')?.value||todayISO(),box=q('#patient-end-count');
  if(!p||!box)return;
  const count=appointmentsFromClosure(p.id,date).length;
  box.textContent=count?`${count} sessão(ões) agendada(s) em ${fmtDate(date)} ou depois será(ão) cancelada(s), preservando o histórico.`:`Não há sessões agendadas em ${fmtDate(date)} ou depois para remover.`;
}

function showClosureModal(){
  const p=selectedPatient();
  assert(p,'Selecione um paciente.');
  if(isClosed(p)){toast('Este atendimento já está encerrado.','info');return}
  modal('Encerrar atendimento',`<div class="notice warning">O paciente será movido para a listagem de encerrados. Cadastro, prontuário, histórico clínico, documentos e demais dados serão preservados. Somente sessões futuras ainda não realizadas e sem evidência clínica serão canceladas, preservando o histórico.</div><div class="field mt-16"><label>Data de encerramento</label><input id="patient-end-date" class="input" type="date" value="${todayISO()}"></div><div id="patient-end-count" class="small muted mt-12"></div>`,`<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn" data-action="confirm-end-patient-care">Encerrar atendimento</button>`);
  updateClosureCount();
}

async function removeAppointmentsFromClosure(patientId,endDate){
  if(!patientId||!ISO_DATE.test(endDate||''))return 0;
  const rows=cancellationRows(patientId,endDate);
  if(!rows.length)return 0;
  await bulkPutEncryptedAtomic([{storeName:'appointments',values:rows}],runtime.key,{verify:true});
  upsertMemory('appointments',rows);
  return rows.length;
}

async function normalizeClosedPatient(p){
  if(!isClosed(p)||!runtime.key)return'';
  const endDate=closureDate(p);
  if(!ISO_DATE.test(endDate))return'';
  if(p.careEndedAt===endDate)return endDate;
  const updated={...p,careEndedAt:endDate,careEndedRecordedAt:p.careEndedRecordedAt||p.updatedAt||nowISO(),updatedAt:nowISO()};
  const i=Array.isArray(data.patients)?data.patients.findIndex(x=>x?.id===p.id):-1;
  await putEncrypted('patients',updated,runtime.key);
  if(i>=0)data.patients[i]=updated;
  return endDate;
}

async function enforceClosedPatientScheduleInvariant(){
  if(enforcingClosedSchedules||!runtime.key||runtime.locked||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying)return 0;
  enforcingClosedSchedules=true;
  let removed=0;
  try{
    for(const original of [...arr(data.patients)]){
      if(original?.status==='Inativo'&&original.cancelOnInactivation===true&&ISO_DATE.test(original.inactiveAt||'')){removed+=await removeAppointmentsFromClosure(original.id,original.inactiveAt);continue;}
      if(!isClosed(original))continue;
      const endDate=await normalizeClosedPatient(original);
      if(!endDate)continue;
      removed+=await removeAppointmentsFromClosure(original.id,endDate);
    }
    if(removed)window.__rmRender?.();
    return removed;
  }finally{enforcingClosedSchedules=false}
}

function queueInvariant(delay=0){
  clearTimeout(invariantTimer);
  invariantTimer=setTimeout(()=>enforceClosedPatientScheduleInvariant().catch(console.error),delay);
}

async function endPatientCare(){
  const p=selectedPatient();
  assert(p,'Selecione um paciente.');
  assert(runtime.key,'Sessão encerrada. Entre novamente.');
  if(isClosed(p)){closeModal();queueInvariant(0);return}
  const endDate=q('#patient-end-date')?.value||todayISO();
  assert(ISO_DATE.test(endDate),'Informe uma data de encerramento válida.');
  const removed=await saveStatusAndAgenda(p,'Encerrado',endDate,true);
  closeModal();
  runtime.patientTab='summary';
  window.__rmRender?.();
  toast(removed?`Atendimento encerrado. ${removed} sessão(ões) a partir de ${fmtDate(endDate)} cancelada(s), com histórico preservado.`:'Atendimento encerrado. Não havia agendamentos futuros elegíveis para cancelar.','success');
}

function closedMeta(p){const d=closureDate(p);return d?`Encerrado em ${fmtDate(d)}`:'Atendimento encerrado'}

function decorateClosedCard(card,p){
  card.querySelector('[data-action="quick-schedule-patient"]')?.remove();
  if(card.querySelector('[data-closure-meta]'))return;
  const actions=card.querySelector('.flex.gap-8.wrap:last-child');
  const meta=document.createElement('div');
  meta.dataset.closureMeta='true';
  meta.className='tiny muted mt-8';
  meta.textContent=closedMeta(p);
  actions?.before(meta);
}

function buildPatientSection(title,subtitle,cards,kind){
  const section=document.createElement('section');
  section.className=kind==='closed'?'patient-list-section mt-24':'patient-list-section';
  section.dataset.patientList=kind;
  const head=document.createElement('div');
  head.className='flex justify-between items-center wrap';
  head.innerHTML=`<div><h2 style="margin:0">${title}</h2><div class="small muted mt-4">${subtitle}</div></div><span class="badge">${cards.length}</span>`;
  const list=document.createElement('div');
  list.className='grid grid-3 mt-12';
  if(cards.length)cards.forEach(card=>list.appendChild(card));
  else list.innerHTML=`<div class="card"><strong>${kind==='closed'?'Nenhum atendimento encerrado':'Nenhum paciente em acompanhamento'}</strong></div>`;
  section.append(head,list);
  return section;
}

function organizePatientLists(){
  const grid=q('#patient-grid');
  if(!grid||q('#patient-lists'))return;
  const cards=[...grid.querySelectorAll('[data-patient-card]')];
  const active=[],closed=[];
  for(const card of cards){
    const p=patientForCard(card);
    if(isClosed(p)){decorateClosedCard(card,p);closed.push(card)}else active.push(card);
  }
  const wrap=document.createElement('div');
  wrap.id='patient-lists';
  wrap.append(
    buildPatientSection('Em acompanhamento','Pacientes ativos ou aguardando retorno.',active,'active'),
    buildPatientSection('Encerrados','Cadastros e históricos preservados após o término do atendimento.',closed,'closed')
  );
  grid.replaceWith(wrap);
  refreshListVisibility();
}

function decorateSelectedPatient(){
  const p=selectedPatient(),context=q('.patient-context');
  if(!p||!context)return;
  const actions=context.querySelector('.flex.gap-8.wrap');
  if(!actions)return;
  if(isClosed(p)){
    q('#patient-workspace')?.querySelectorAll('[data-action="schedule-selected-patient"]').forEach(b=>b.remove());
    if(!actions.querySelector('[data-care-ended-label]')){
      const label=document.createElement('span');
      label.className='badge';
      label.dataset.careEndedLabel='true';
      label.textContent=closedMeta(p);
      actions.prepend(label);
    }
    return;
  }
  if(!actions.querySelector('[data-action="end-patient-care"]')){
    const button=document.createElement('button');
    button.type='button';
    button.className='btn secondary';
    button.dataset.action='end-patient-care';
    button.textContent='Encerrar atendimento';
    actions.appendChild(button);
  }
}

function protectPatientStatusModal(){
  const select=q('#p-status');
  if(!select)return;
  const id=q('#p-id')?.value||'',p=id?patientByIdLocal(id):null;
  const closedOption=[...select.options].find(option=>option.value==='Encerrado');
  if(isClosed(p)){
    select.value='Encerrado';
    select.disabled=true;
    if(!select.closest('.field')?.querySelector('[data-closure-status-note]')){
      const note=document.createElement('div');
      note.className='tiny muted mt-8';
      note.dataset.closureStatusNote='true';
      note.textContent='Status definido pelo fluxo de encerramento do atendimento.';
      select.insertAdjacentElement('afterend',note);
    }
  }else closedOption?.remove();
}

function restrictClosedPatientsInAppointmentModal(){
  const select=q('#a-patient');
  if(!select)return;
  const appointmentId=q('#a-id')?.value||'',current=select.value;
  [...select.options].forEach(option=>{
    if(!option.value)return;
    const p=patientByIdLocal(option.value);
    if(['Encerrado','Inativo','Arquivado'].includes(p?.status)&&!(appointmentId&&option.value===current))option.remove();
  });
  if(!appointmentId&&['Encerrado','Inativo','Arquivado'].includes(patientByIdLocal(select.value)?.status))select.value='';
}

function enhanceTransientModals(){protectPatientStatusModal();restrictClosedPatientsInAppointmentModal()}

function refreshListVisibility(){
  const term=(q('#patient-search')?.value||'').trim();
  const status=q('#patient-status-filter')?.value||'';
  document.querySelectorAll('[data-patient-list]').forEach(section=>{
    if(!term&&!status){section.hidden=false;return}
    const visible=[...section.querySelectorAll('[data-patient-card]')].some(card=>!card.hidden);
    section.hidden=!visible;
  });
}

function applyPatientClosureUi(){organizePatientLists();decorateSelectedPatient();enhanceTransientModals();setTimeout(refreshListVisibility,0)}

document.addEventListener('click',async e=>{
  const el=e.target.closest?.('[data-action]');
  if(!el)return;
  if(['new-patient','edit-patient','new-appointment','edit-appointment'].includes(el.dataset.action)){
    setTimeout(enhanceTransientModals,0);
    setTimeout(enhanceTransientModals,120);
  }
  if(el.dataset.action==='inactivate-patient'||el.dataset.action==='confirm-inactivate-patient'){
    e.preventDefault();e.stopImmediatePropagation();
    try{if(el.dataset.action==='inactivate-patient')showInactivationModal();else{el.disabled=true;try{await inactivatePatient(el.dataset.id)}finally{if(el.isConnected)el.disabled=false}}}catch(err){toast(err.message||'Não foi possível inativar.','error')}return;
  }
  if(el.dataset.action==='end-patient-care'){
    e.preventDefault();e.stopImmediatePropagation();
    try{showClosureModal()}catch(err){toast(err.message||'Não foi possível abrir o encerramento.','error')}
    return;
  }
  if(el.dataset.action==='confirm-end-patient-care'){
    e.preventDefault();e.stopImmediatePropagation();
    try{await endPatientCare()}catch(err){toast(err.message||'Não foi possível encerrar o atendimento.','error');console.error(err)}
  }
},true);

document.addEventListener('change',e=>{if(e.target.id==='patient-end-date')updateClosureCount();if(e.target.id==='patient-status-filter')setTimeout(refreshListVisibility,0)},true);
document.addEventListener('input',e=>{if(e.target.id==='patient-search')setTimeout(refreshListVisibility,0)},true);
document.addEventListener('rm:rendered',applyPatientClosureUi);
document.addEventListener('rm:data-ready',()=>queueInvariant(0));
document.addEventListener('rm:app-ready',()=>setTimeout(applyPatientClosureUi,0));
document.addEventListener('rm:sync-status',e=>{if(e.detail?.status==='synced')queueInvariant(80)});
document.addEventListener('rm:local-data-changed',e=>{
  if(globalThis.__rmSyncApplying)return;
  const store=e.detail?.storeName;
  if(store==='patients'||store==='appointments')queueInvariant(40);
});
const modalRoot=document.getElementById('modal-root');
if(modalRoot)new MutationObserver(()=>setTimeout(enhanceTransientModals,0)).observe(modalRoot,{childList:true,subtree:true});
setTimeout(applyPatientClosureUi,100);
