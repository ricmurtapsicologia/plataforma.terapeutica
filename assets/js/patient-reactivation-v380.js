import {data,runtime,patientById,selectedPatient,nowISO} from './state.js';
import {bulkPutEncryptedAtomic,deleteRecord,getDecryptedById,getAllDecrypted} from './database.js';
import {addActivity} from './audit.js';
import {modal,closeModal,toast,esc} from './ui.js';

// Interface apenas; nomes e dados clínicos permanecem no cofre cifrado.
const VERSION='3.9.2-reactivation-v381';
const PURGE='rm-purge-test-patients-v381';
const PURGE_CONFIRM='rm-confirm-test-purge-v381';
const PURGE_STORES=['appointments','records','notes','formulations','goals','tasks','materials','documents','payments','consents','communications'];
let purgeBusy=false;
const ACTION='rm-reactivate-patient-v380';
const CONFIRM='rm-confirm-reactivation-v380';
let busy=false;
const isInactive=p=>p?.status==='Inativo';

function actionButton(id,kind='secondary'){
  const b=document.createElement('button');
  b.type='button';b.className=`btn ${kind}`;b.dataset.action=ACTION;
  b.dataset.id=id;b.textContent='Reativar paciente';
  b.setAttribute('aria-label','Reativar cadastro deste paciente');
  return b;
}

function decorateCards(){
  if(runtime.locked||runtime.route!=='patients')return;
  document.querySelectorAll('#inactive-patients [data-patient-card][data-status="Inativo"]').forEach(card=>{
    const id=card.querySelector('[data-action="select-patient"]')?.dataset.id||'';
    if(!id||!isInactive(patientById(id)))return;
    const actions=card.querySelector('.flex.gap-8.wrap');
    if(!actions)return;
    actions.querySelector('[data-action="quick-schedule-patient"]')?.remove();
    if(!actions.querySelector(`[data-action="${ACTION}"]`))actions.appendChild(actionButton(id));
  });
}

function decorateSelected(){
  const p=selectedPatient(),context=document.querySelector('#patient-workspace .patient-context');
  const old=document.getElementById('rm-reactivation-selected-v380');
  if(runtime.locked||runtime.route!=='patients'||!context||!isInactive(p)){old?.remove();return;}
  if(old?.dataset.id===p.id)return;
  old?.remove();
  const wrap=document.createElement('div');
  wrap.id='rm-reactivation-selected-v380';wrap.dataset.id=p.id;
  wrap.className='notice mt-12 rm-reactivation-notice';
  const hint=document.createElement('span');
  hint.textContent='Cadastro inativo. Reative para retomar o acompanhamento e agendar novas sessões.';
  wrap.append(hint,actionButton(p.id));
  context.insertAdjacentElement('afterend',wrap);
}

function decorateActionMenu(){
  const root=document.getElementById('modal-root'),p=selectedPatient();
  if(!root||!isInactive(p)||runtime.locked)return;
  const title=root.querySelector('#modal-title');
  if(title?.textContent?.trim()!=='Ação rápida')return;
  const grid=root.querySelector('.modal-body .grid');
  if(!grid||grid.querySelector(`[data-action="${ACTION}"]`))return;
  grid.appendChild(actionButton(p.id));
  const schedule=grid.querySelector('[data-action="schedule-selected-patient"]');
  if(schedule){schedule.disabled=true;schedule.title='Reative o cadastro para agendar uma sessão.';}
}

function deletionCandidate(p){return Boolean(p?.id&&isInactive(p)&&!String(p.code||'').trim())}
function purgeCandidates(){return data.patients.filter(deletionCandidate)}
function decoratePurge(){
  const root=document.getElementById('inactive-patients');
  const old=document.getElementById('rm-purge-tests-v381');
  if(!root||runtime.locked||runtime.route!=='patients'||!purgeCandidates().length){old?.remove();return}
  if(old)return;
  const button=document.createElement('button');
  button.type='button';button.id='rm-purge-tests-v381';button.className='btn secondary';
  button.dataset.action=PURGE;button.textContent='Excluir cadastros de teste';
  button.style.margin='12px 0';
  root.prepend(button);
}
function ensurePurgeReady(){
  if(runtime.locked||!runtime.key||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying)
    throw new Error('Cofre indisponível. Desbloqueie e aguarde a conclusão da sincronização.');
}
function promptPurge(){
  ensurePurgeReady();
  const candidates=purgeCandidates();
  if(!candidates.length){toast('Não há cadastros inativos sem código.','info');return}
  const options=candidates.map(p=>`<label class="flex gap-8" style="align-items:center;margin:10px 0"><input type="checkbox" data-rm-purge-id="${esc(p.id)}"><span data-sensitive>${esc(p.name||p.preferredName||'Sem nome')}</span></label>`).join('');
  modal('Excluir cadastros de teste',
    '<p>Marque exclusivamente os cadastros fictícios. A exclusão é definitiva. Pacientes com código ou ativos não podem ser selecionados.</p>'+options+
    '<p class="small muted">Cadastros com registros clínicos, financeiros ou agenda vinculada ficam bloqueados para revisão individual. A exclusão será verificada no cofre local.</p>',
    `<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn" data-action="${PURGE_CONFIRM}">Excluir selecionados definitivamente</button>`);
}
async function purgeSelected(){
  if(purgeBusy)return;
  ensurePurgeReady();
  const ids=[...new Set([...document.querySelectorAll('#modal-root [data-rm-purge-id]:checked')].map(el=>el.dataset.rmPurgeId))];
  if(!ids.length){toast('Selecione os cadastros fictícios.','info');return}
  purgeBusy=true;
  const button=document.querySelector(`[data-action="${PURGE_CONFIRM}"]`);
  if(button)button.disabled=true;
  let removed=0,blocked=0;
  try{
    const linked=new Set();
    for(const store of PURGE_STORES){
      for(const row of await getAllDecrypted(store,runtime.key))if(row?.patientId)linked.add(row.patientId);
    }
    for(const id of ids){
      ensurePurgeReady();
      const p=await getDecryptedById('patients',id,runtime.key),memory=patientById(id);
      if(!p||!memory||!deletionCandidate(p)||p.name!==memory.name||linked.has(id)){blocked++;continue}
      await deleteRecord('patients',id,{permanent:true});
      if(await getDecryptedById('patients',id,runtime.key))throw new Error('Exclusão não confirmada pelo cofre.');
      data.patients=data.patients.filter(row=>row?.id!==id);
      if(runtime.selectedPatientId===id)runtime.selectedPatientId=null;
      removed++;
    }
    if(removed){try{await addActivity('Cadastros de teste excluídos',{entity:'patients',details:`${removed} cadastro(s) selecionado(s) manualmente, sem vínculo clínico, removido(s) com verificação.`})}catch(error){console.warn('Auditoria da limpeza:',error?.message||error)}}
    closeModal();
    toast(`${removed} cadastro(s) excluído(s) e verificado(s). ${blocked} bloqueado(s) para revisão.`,blocked?'info':'success');
  }finally{
    purgeBusy=false;
    window.__rmRender?.();
    if(button?.isConnected)button.disabled=false;
  }
}
function decorate(){decorateCards();}

function promptReactivation(id){
  const p=patientById(id);
  if(!p)throw new Error('Paciente não localizado no cofre.');
  if(!isInactive(p))throw new Error('Somente pacientes com status Inativo podem ser reativados por esta ação.');
  if(!runtime.key||runtime.locked||!runtime.dataReady||runtime.integrityBlocked)throw new Error('Cofre clínico indisponível. Desbloqueie e verifique a integridade dos dados.');
  modal('Reativar paciente',
    `<p>Reativar o cadastro de <strong data-sensitive>${esc(p.name||'Paciente')}</strong>?</p>`+
    '<p class="small muted">O status será alterado de Inativo para Ativo. Prontuários, sessões anteriores, plano terapêutico e registros financeiros permanecerão preservados. Nenhuma sessão será criada automaticamente.</p>',
    `<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn" data-action="${CONFIRM}" data-id="${esc(p.id)}">Confirmar reativação</button>`
  );
}

async function reactivate(id){
  if(busy)return;
  if(!runtime.key||runtime.locked||!runtime.dataReady||runtime.integrityBlocked)throw new Error('Cofre clínico bloqueado ou ainda não carregado.');
  const p=patientById(id);
  if(!p||!isInactive(p))throw new Error('Este paciente não está mais inativo. Atualize a página para conferir o status.');
  busy=true;
  const button=document.querySelector(`[data-action="${CONFIRM}"]`);
  if(button){button.disabled=true;button.textContent='Verificando gravação…';}
  try{
    const at=nowISO(),retired=(data.settings||[]).some(x=>x.kind==='clinical-owner-schedule-retirement-v1'&&x.patientId===id);
    const rules=retired?(data.settings||[]).filter(x=>x.kind==='weekly-slot'&&x.patientId===id&&x.active===true).map(x=>({...x,active:false,updatedAt:at})):[];
    const next={...p,...(retired?{sessionRecurrence:'Avulso'}:{}),status:'Ativo',inactiveAt:'',careEndedAt:'',careEndedRecordedAt:'',cancelOnInactivation:false,reactivatedAt:at,updatedAt:at};
    await bulkPutEncryptedAtomic([{storeName:'patients',values:[next]},...(rules.length?[{storeName:'settings',values:rules}]:[])],runtime.key,{verify:true});
    const index=data.patients.findIndex(item=>item?.id===id);
    if(index<0)throw new Error('Cadastro não encontrado na memória após gravação.');
    data.patients[index]=next;
    for(const rule of rules){const i=data.settings.findIndex(x=>x.id===rule.id);if(i>=0)data.settings[i]=rule;}
    let audited=true;
    try{await addActivity('Paciente reativado',{entity:'patients',patientId:id,entityId:id,details:'Alteração manual de status Inativo para Ativo.'});}
    catch(error){audited=false;console.error('Falha ao registrar auditoria da reativação',error);}
    runtime.selectedPatientId=id;
    runtime.patientTab='summary';
    closeModal();
    window.__rmRender?.();
    toast(audited?'Paciente reativado. Histórico preservado.':'Paciente reativado. Verifique o registro de auditoria.','success');
  }finally{
    busy=false;
    if(button?.isConnected){button.disabled=false;button.textContent='Confirmar reativação';}
  }
}

document.addEventListener('click',event=>{
  const button=event.target.closest?.('[data-action]');
  if(!button)return;
  const action=button.dataset.action;
  if(action===PURGE||action===PURGE_CONFIRM){
    event.preventDefault();event.stopImmediatePropagation();
    if(action===PURGE_CONFIRM)void purgeSelected().catch(error=>toast(error.message||'Falha na exclusão.','error'));
    else try{promptPurge()}catch(error){toast(error.message||'Falha ao abrir exclusão.','error')}
    return;
  }
  if(action!==ACTION&&action!==CONFIRM)return;
  event.preventDefault();event.stopImmediatePropagation();
  if(action===CONFIRM)void reactivate(button.dataset.id||'').catch(error=>{console.error(error);toast(error.message||'Falha na reativação.','error');});
  else{try{promptReactivation(button.dataset.id||'');}catch(error){toast(error.message||'Não foi possível reativar.','error');}}
},true);

document.addEventListener('rm:rendered',decorate);
document.addEventListener('rm:data-ready',decorate);
const root=document.getElementById('modal-root');
if(root)new MutationObserver(decorateActionMenu).observe(root,{childList:true,subtree:true});
if(!runtime.locked)queueMicrotask(decorate);
globalThis.__rmPatientReactivation={version:VERSION,decorate};
