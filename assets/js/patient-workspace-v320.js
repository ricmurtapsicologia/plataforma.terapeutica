import {runtime,selectedPatient,data} from './state.js';
import {esc,toast} from './ui.js';
const VERSION='3.9.6-patient-switcher';
const GROUPS=[
 ['summary','Visão geral',[['summary','Continuidade']]],
 ['timeline','Sessões',[['timeline','Histórico de sessões']]],
 ['atendimento','Atendimento',[['atendimento','Estação clínica']]],
 ['records','Prontuário',[['records','Evoluções'],['intake','Anamnese'],['notes','Notas técnicas']]],
 ['plans','Plano',[['plans','Plano e objetivos'],['formulation','Formulação TCC/TE'],['tasks','Tarefas'],['materials','Materiais']]],
 ['finance','Financeiro',[['finance','Financeiro']]],
 ['documents','Documentos',[['documents','Documentos e emissão'],['communications','Comunicações e histórico'],['consents','Consentimentos']]]
];
const groupFor=tab=>tab==='consents'?GROUPS[6]:GROUPS.find(g=>g[2].some(([id])=>id===tab))||GROUPS[0];
let timer=null;
function button(id,label,current,cls='tab'){return `<button type="button" class="${cls} ${id===current?'active':''}" data-action="patient-tab" data-tab="${id}" ${id===current?'aria-current="page"':''}>${esc(label)}</button>`}
function simplifyHeader(){
 const p=selectedPatient(),host=document.querySelector('#patient-workspace .patient-context .flex.gap-8.wrap');
 if(!p||!host)return;
 const inactive=['Inativo','Encerrado','Arquivado'].includes(p.status);
 for(const b of host.querySelectorAll(':scope > button')){
  const a=b.dataset.action||'';
  b.hidden=!['schedule-selected-patient','choose-patient','edit-patient','inactivate-patient','cleanup-inactive-schedule','end-patient-care','rm-reactivate-patient-v380','clinical-session-start-v370','clinical-session-open-meet-v370','clinical-session-end-v370','clinical-session-start-flex-v372'].includes(a)||(a==='schedule-selected-patient'&&inactive)||(a==='inactivate-patient'&&inactive)||(a==='cleanup-inactive-schedule'&&p.status!=='Inativo')||(a==='end-patient-care'&&['Encerrado','Arquivado'].includes(p.status));
 }
 const add=(action,label,kind='secondary')=>{if(host.querySelector('[data-action="'+action+'"]'))return;const b=document.createElement('button');b.type='button';b.className='btn '+kind;b.dataset.action=action;b.dataset.id=p.id;b.textContent=label;host.append(b)};
 add('edit-patient','Editar cadastro');
 if(!inactive)add('inactivate-patient','Inativar paciente');
 if(p.status==='Inativo'){add('rm-reactivate-patient-v380','Reativar paciente');add('cleanup-inactive-schedule','Revisar agenda após inativação');}
 if(!['Encerrado','Arquivado'].includes(p.status))add('end-patient-care','Encerrar atendimento');
 if(inactive)document.querySelectorAll('#patient-workspace [data-action="schedule-selected-patient"]').forEach(b=>{b.hidden=true;b.disabled=true});
}
function navigation(){
 const workspace=document.getElementById('patient-workspace');
 if(!workspace)return;
 let nav=workspace.querySelector(':scope > .rm-unified-patient-nav-v320');
 if(!nav){nav=document.createElement('nav');nav.className='rm-unified-patient-nav-v320';nav.setAttribute('aria-label','Áreas do paciente');const target=workspace.querySelector(':scope > .tabs')||workspace.querySelector('#patient-tab-content');target?.before(nav)}
 const current=runtime.patientTab||'summary',group=groupFor(current);
 const primary=GROUPS.map(([id,label])=>button(id,label,group[0])).join('');
 const sub=group[2].length>1?`<div class="rm-patient-secondary-nav" aria-label="Seções de ${esc(group[1])}">${group[2].map(([id,label])=>button(id,label,current,'tab rm-subtab')).join('')}</div>`:'';
 const markup=`<div class="rm-patient-primary-nav">${primary}</div>${sub}`;
 if(nav.innerHTML!==markup&&nav.__rmMarkup!==markup){nav.innerHTML=markup;nav.__rmMarkup=markup}
}
function addStyles(){
 if(document.getElementById('rm-patient-workspace-v320-style'))return;
 const s=document.createElement('style');s.id='rm-patient-workspace-v320-style';s.textContent=`
 .rm-patient-workbench{display:grid;grid-template-columns:minmax(190px,235px) minmax(0,1fr);gap:16px;align-items:start}
 .rm-patient-workbench:has(#rm-patient-switch-panel:not([open])){grid-template-columns:minmax(110px,145px) minmax(0,1fr)}
 .rm-patient-workbench #patient-workspace{min-width:0;margin:0;max-width:100%}
 .rm-patient-switcher{position:sticky;top:12px;min-width:0;border:1px solid var(--border,#d8dee6);border-radius:14px;padding:12px;background:var(--surface,#fff)}
 #rm-patient-switch-panel>summary,.rm-patient-switch-inactive>summary{cursor:pointer;font-weight:700;overflow-wrap:anywhere}
 #rm-patient-switch-panel>summary>span,.rm-patient-switch-group h4 span{font-size:.8rem;font-weight:400;color:var(--muted,#647780)}
 .rm-patient-switch-body{display:grid;gap:8px;margin-top:10px;min-width:0}
 .rm-patient-switch-body input{width:100%;min-width:0}
 .rm-patient-switch-list{display:grid;gap:12px;max-height:55vh;overflow:auto;overscroll-behavior:contain}
 .rm-patient-switch-group h4{font-size:.78rem;margin:8px 0}
 .rm-patient-switch-row{display:flex;width:100%;align-items:center;text-align:left;gap:8px;padding:8px;border:1px solid transparent;background:transparent;color:inherit;border-radius:9px;cursor:pointer;min-width:0;margin:2px 0}
 .rm-patient-switch-row:hover{border-color:var(--border,#d8dee6)}
 .rm-patient-switch-row.is-selected{background:#246478;color:white;border-color:#246478}
 .rm-patient-switch-row[hidden]{display:none!important}
 .rm-patient-switch-avatar{flex:0 0 28px;width:28px;height:28px;display:grid;place-items:center;background:#e8f2f5;color:#246478;border-radius:50%;font-size:.72rem;font-weight:700}
 .rm-patient-switch-name{display:grid;gap:2px;min-width:0;overflow-wrap:anywhere}
 .rm-patient-switch-name strong{font-size:.83rem;line-height:1.3}
 .rm-patient-switch-name small{font-size:.72rem;opacity:.85}
 @media(max-width:1050px){.rm-patient-workbench,.rm-patient-workbench:has(#rm-patient-switch-panel:not([open])){grid-template-columns:minmax(0,1fr)}.rm-patient-switcher{position:static}.rm-patient-switch-list{max-height:230px}.rm-patient-switch-group{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:4px}.rm-patient-switch-group h4{grid-column:1/-1}}
 #patient-workspace>.tabs,#patient-workspace #rm-v3-context-nav,#patient-workspace .patient-nav-groups-v240,#patient-workspace [data-v3-action-menu]{display:none!important}
 #patient-workspace .rm-unified-patient-nav-v320{display:flex!important;flex-direction:column;gap:8px;overflow:visible!important;position:static;max-height:none!important;padding:6px 0 12px}
 .rm-patient-primary-nav,.rm-patient-secondary-nav{display:flex;gap:8px;flex-wrap:wrap;overflow:visible!important;min-width:0}
 .rm-patient-primary-nav .tab,.rm-patient-secondary-nav .tab{white-space:normal;flex:0 0 auto;min-height:40px}
 .rm-patient-secondary-nav{border-top:1px solid var(--border,#d8dee6);padding-top:8px}
 .rm-patient-secondary-nav .tab{font-size:.88rem;min-height:36px}
 .patient-context button[hidden],#patient-workspace button[hidden]{display:none!important}
 #rm-reactivation-selected-v380{display:none!important}
 .rm-clinical-summary-text{white-space:pre-wrap;overflow-wrap:anywhere}
 .rm-optional-library>summary,.rm-patient-optional>summary{cursor:pointer;font-weight:700;padding:8px 0}
 @media(max-width:700px){.patient-context{padding:12px!important}.patient-context .flex{gap:6px!important;flex-wrap:wrap}.patient-context .flex .btn{flex:1 1 44%;min-width:0}.rm-patient-primary-nav .tab,.rm-patient-secondary-nav .tab{flex:1 1 auto;min-height:44px;text-align:center}}
 `;document.head.appendChild(s);
}
function apply(){addStyles();document.body.classList.remove('rm-patient-focused');if(runtime.route!=='patients'||!selectedPatient())return;simplifyHeader();navigation();restoreSwitcher()}
let switchQuery='',panelOpen=true,inactiveOpen=false;
const normalize=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
function filterSwitcher(){const root=document.getElementById('rm-patient-switch-panel');if(!root)return;const term=normalize(switchQuery);let found=0;for(const row of root.querySelectorAll('[data-rm-patient-search]')){row.hidden=Boolean(term&&!normalize(row.dataset.rmPatientSearch).includes(term));if(!row.hidden)found++}const empty=document.getElementById('rm-patient-switch-empty');if(empty)empty.hidden=found>0;const inactive=root.querySelector('.rm-patient-switch-inactive');if(inactive&&term&&inactive.querySelector('.rm-patient-switch-row:not([hidden])'))inactive.open=true}
function restoreSwitcher(){const root=document.getElementById('rm-patient-switch-panel');if(!root)return;const input=document.getElementById('rm-patient-switch-search');if(input&&input.value!==switchQuery)input.value=switchQuery;if(!root.dataset.rmInitialized){root.dataset.rmInitialized='1';root.open=panelOpen;const inactive=root.querySelector('.rm-patient-switch-inactive');if(inactive)inactive.open=inactiveOpen||Boolean(inactive.querySelector('.is-selected'));}filterSwitcher()}
document.addEventListener('input',e=>{if(e.target.id==='rm-patient-switch-search'){switchQuery=e.target.value;filterSwitcher()}},true);
document.addEventListener('toggle',e=>{if(!e.target.isConnected)return;if(e.target.id==='rm-patient-switch-panel')panelOpen=e.target.open;if(e.target.classList.contains('rm-patient-switch-inactive'))inactiveOpen=e.target.open},true);
function queue(){clearTimeout(timer);timer=setTimeout(apply,25)}
document.addEventListener('rm:rendered',queue);document.addEventListener('rm:data-ready',queue);
document.addEventListener('click',e=>{const b=e.target.closest?.('[data-rm-session-record]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();const p=selectedPatient(),a=data.appointments.find(a=>a.id===b.dataset.rmSessionRecord&&a.patientId===p?.id);if(!a)return;runtime.patientTab='records';window.__rmRender?.();const select=document.getElementById('record-session'),key=a.clinicalSessionId||a.id;if(select&&[...select.options].some(o=>o.value===key)){select.value=key;void globalThis.__rmRecordPersistence?.hydrate({forceKey:key}).catch(err=>toast(err.message||'Falha ao abrir registro.','error'))}else toast('Sessão indisponível para registro.','info')},true);
addStyles();
globalThis.__rmPatientWorkspace={version:VERSION,apply,primary:GROUPS.map(g=>g[0]),more:[]};
