import {runtime,selectedPatient,data} from './state.js';
import {esc,toast} from './ui.js';
const VERSION='3.9.5-single-workspace';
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
  b.hidden=!['schedule-selected-patient','choose-patient','edit-patient','inactivate-patient','end-patient-care','rm-reactivate-patient-v380','clinical-session-start-v370','clinical-session-open-meet-v370','clinical-session-end-v370','clinical-session-start-flex-v372'].includes(a)||(a==='schedule-selected-patient'&&inactive)||(a==='inactivate-patient'&&inactive)||(a==='end-patient-care'&&['Encerrado','Arquivado'].includes(p.status));
 }
 const add=(action,label,kind='secondary')=>{if(host.querySelector('[data-action="'+action+'"]'))return;const b=document.createElement('button');b.type='button';b.className='btn '+kind;b.dataset.action=action;b.dataset.id=p.id;b.textContent=label;host.append(b)};
 add('edit-patient','Editar cadastro');
 if(!inactive)add('inactivate-patient','Inativar paciente');
 if(p.status==='Inativo')add('rm-reactivate-patient-v380','Reativar paciente');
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
 body.rm-patient-focused #patient-grid,body.rm-patient-focused #patient-lists,body.rm-patient-focused #inactive-patients,body.rm-patient-focused #main-content>.toolbar,body.rm-patient-focused #main-content>.page-head{display:none!important}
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
function apply(){addStyles();if(runtime.route!=='patients'||!selectedPatient())return;document.body.classList.add('rm-patient-focused');simplifyHeader();navigation()}
function queue(){clearTimeout(timer);timer=setTimeout(apply,25)}
document.addEventListener('rm:rendered',queue);document.addEventListener('rm:data-ready',queue);
document.addEventListener('click',e=>{const b=e.target.closest?.('[data-rm-session-record]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();const p=selectedPatient(),a=data.appointments.find(a=>a.id===b.dataset.rmSessionRecord&&a.patientId===p?.id);if(!a)return;runtime.patientTab='records';window.__rmRender?.();const select=document.getElementById('record-session'),key=a.clinicalSessionId||a.id;if(select&&[...select.options].some(o=>o.value===key)){select.value=key;void globalThis.__rmRecordPersistence?.hydrate({forceKey:key}).catch(err=>toast(err.message||'Falha ao abrir registro.','error'))}else toast('Sessão indisponível para registro.','info')},true);
addStyles();
globalThis.__rmPatientWorkspace={version:VERSION,apply,primary:GROUPS.map(g=>g[0]),more:[]};
