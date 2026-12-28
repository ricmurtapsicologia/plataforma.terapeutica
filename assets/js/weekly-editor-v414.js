import {sessionPresentation} from './clinical-attendance-evidence-v422.mjs';
import {data,runtime,patientById,nowISO,todayISO} from './state.js';
import {bulkPutEncryptedAtomic,getDecryptedById} from './database.js';
import {modal,closeModal,toast,esc,fmtDate} from './ui.js';
import {patientCanSchedule} from './agenda-domain-v330.mjs';
import {describeRule,holdRow,reviewWeeklies,ruleFor,weeklyRule} from './weekly-schedule-v414.mjs';

const button=(action,label,secondary=false)=>`<button type="button" class="btn${secondary?' secondary':''}" data-action="${action}">${label}</button>`;
const cancel=button('close-modal','Cancelar',true);
const el=id=>document.getElementById(id);
const current=()=>patientById(el('weekly-patient')?.value);
const dateLabel=r=>describeRule(r)+' · semana de '+fmtDate(r.from);
function formDefaults(){
  const p=current(),rule=ruleFor(data,p?.id);
  el('weekly-start').value=rule?.anchor||todayISO();
  el('weekly-time').value=rule?.time||'';
  el('weekly-current').textContent=rule?'Atual: '+dateLabel(rule):p?'Sem horário fixo.':'Selecione o cadastro para conferir a regra atual.';
  el('weekly-disable').hidden=!rule;
}
function editor(){
  const people=data.patients.filter(patientCanSchedule).sort((a,b)=>String(a.name).localeCompare(String(b.name),'pt-BR'));
  if(!people.length)throw Error('Nenhum cadastro ativo disponível. Confira a sincronização em Configurações.');
  modal('Horário fixo semanal',`<div class="field"><label for="weekly-patient">Paciente</label>
  <select class="select" id="weekly-patient" data-sensitive><option value="">Selecione o paciente</option>
  ${people.map(p=>`<option value="${esc(p.id)}">${esc(p.name||p.preferredName)}${p.code?' · '+esc(p.code):''}${ruleFor(data,p.id)?' · horário definido':''}</option>`).join('')}</select></div>
  <p id="weekly-current" role="status" class="notice"></p>
  <div class="input-row"><div class="field"><label for="weekly-start">Data de referência</label><input class="input" id="weekly-start" type="date" required></div>
  <div class="field"><label for="weekly-time">Hora</label><input class="input" id="weekly-time" type="time" min="06:00" required></div></div>
  <p class="small">A data define o dia da semana. A regra vale desde a segunda-feira dessa semana. Não cria sessões nem altera o histórico de atendimentos.</p>
  <div id="weekly-disable" hidden>${button('weekly-disable','Revisar desativação',true)}</div>`,cancel+button('weekly-preview','Conferir horários'));
  el('weekly-patient').addEventListener('change',formDefaults);
  formDefaults();
}
function list(title,rows){
  if(!rows.length)return '';
  return `<details open><summary>${title} (${rows.length})</summary><ul data-sensitive>${rows.map(a=>`<li>${esc(fmtDate(a.date))} às ${esc(a.time)} · ${esc(sessionPresentation(a).label)}</li>`).join('')}</ul></details>`;
}
function preview(disable){
  const p=current();
  if(!p)throw Error('Selecione o paciente.');
  const rule=disable?ruleFor(data,p.id):weeklyRule(p,el('weekly-start').value,el('weekly-time').value);
  if(!rule)throw Error('Não há regra ativa.');
  const plan=reviewWeeklies(data,rule);
  const previous=data.settings.find(x=>x.id===rule.id);
  const snapshot=JSON.stringify([previous,plan]);
  const body=disable?'Os horários já retirados continuam no histórico. Novos agendamentos não terão restrição semanal.':
    `<p>Somente uma sessão por semana. Horários retirados ficarão no histórico como cancelados. Eventos externos não serão excluídos por esta ação.</p>
    ${list('Retirar da agenda',plan.hold)}${list('Preservar para revisão por vínculo clínico ou financeiro',plan.preserved)}
    ${list('Manter na agenda',plan.keep)}<p class="small">Nenhuma sessão nova será criada.</p>`;
  modal(disable?'Desativar horário fixo?':'Conferir horário fixo',`<p data-sensitive><strong>${esc(p.name||p.preferredName)} ${esc(p.code||'')}</strong></p><p class="notice">${esc(dateLabel(rule))}</p>${body}`,
    cancel+`<button type="button" class="btn" id="weekly-commit">${disable?'Desativar regra':'Aplicar horário fixo'}</button>`);
  const save=el('weekly-commit');
  save.addEventListener('click',async()=>{
    if(save.disabled)return;
    save.disabled=true;
    try{
      const key=runtime.key;
      const check=()=>{
        if(runtime.locked||!key||key!==runtime.key||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying||!save.isConnected||!patientCanSchedule(patientById(p.id)))throw Error('Aguarde o cofre e confira o cadastro novamente.');
        if(JSON.stringify([data.settings.find(x=>x.id===rule.id),reviewWeeklies(data,rule)])!==snapshot)throw Error('Dados alterados. Confira a agenda novamente.');
      };
      check();
      const hold=disable?[]:plan.hold;
      const unchanged=async(store,id,old)=>{
        const row=await getDecryptedById(store,id,key);
        if(JSON.stringify(row??null)!==JSON.stringify(old??null))throw Error('Dados alterados em outra janela. Reabra a agenda.');
      };
      await Promise.all([unchanged('settings',rule.id,previous),...hold.map(a=>unchanged('appointments',a.id,a))]);
      check();
      const at=nowISO(),setting={...rule,active:!disable,updatedAt:at},rows=hold.map(a=>holdRow(a,at));
      const batches=[{storeName:'settings',values:[setting]},{storeName:'appointments',values:rows}];
      await bulkPutEncryptedAtomic(batches,key,{verify:true});
      if(runtime.locked||runtime.key!==key)return;
      for(const {storeName,values} of batches)for(const v of values){
        const i=data[storeName].findIndex(x=>x.id===v.id);
        if(i===-1)data[storeName].push(v);else data[storeName][i]=v;
      }
      if(save.isConnected)closeModal();
      window.__rmRender?.();
      toast(disable?'Regra desativada.':`Horário fixo salvo. Sessões retiradas da agenda: ${rows.length}.`,'success');
    }catch(error){if(save.isConnected){save.disabled=false;toast(error.message,'error')}}
  });
}
export function weeklyAction(action){
  if(action==='weekly-open')editor();
  else preview(action==='weekly-disable');
}
