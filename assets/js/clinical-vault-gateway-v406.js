import {data,runtime,selectedPatient,APP_VERSION} from './state.js';
import {exportRawDatabase,isRetiredSyntheticPatient,sameLocalSnapshot,beginClinicalArchive,cancelClinicalArchive,authorizeClinicalArchive} from './database.js';
import {decryptJson} from './crypto.js';
import {loadWorkspaceAuthorization,GMAIL_READ_SCOPE,GMAIL_SEND_SCOPE} from './google-workspace-token-v260.js';
import {modal,esc,toast} from './ui.js';
import {buildVaultAudit,selfAuditMessage} from './clinical-vault-gateway-core-v406.mjs';

let busy=false;
const panelId='rm-clinical-vault-gateway';
function assertUnlocked(key=runtime.key){if(!key||runtime.key!==key||runtime.locked||!runtime.dataReady)throw Error('Cofre bloqueado. Entre novamente para auditar.');}
async function readAudit(patientId=''){
 const key=runtime.key;assertUnlocked(key);
 const raw=await exportRawDatabase(),stores={};
 for(const store of ['patients','appointments','records','payments']){
  stores[store]=[];
  for(const row of raw.stores[store]||[]){
   assertUnlocked(key);
   const v=await decryptJson(key,row.encrypted,store+':'+row.id);
   if(v?.id!==row.id||((v.patientId||'')!==(row.patientId||'')))throw Error('Integridade do identificador cifrado não confirmada.');
   stores[store].push(v);
  }
 }
 assertUnlocked(key);
 const latest=await exportRawDatabase();const scope=snapshot=>({stores:Object.fromEntries(['patients','appointments','records','payments'].map(name=>[name,snapshot.stores[name]||[]])),meta:{vault:snapshot.meta?.vault,syncTombstones:(snapshot.meta?.syncTombstones||[]).filter(t=>['patients','appointments','records','payments'].includes(t.storeName))}});if(!sameLocalSnapshot(scope(raw),scope(latest)))throw Error('O histórico clínico mudou durante a leitura. Repita a auditoria.');
 assertUnlocked(key);
 return buildVaultAudit(stores,{patientId,isRetired:isRetiredSyntheticPatient});
}
function decorate(){
 const main=document.getElementById('main-content');if(!main)return;
 const active=!runtime.locked&&runtime.dataReady&&(runtime.route==='settings'||(runtime.route==='patients'&&runtime.patientTab==='records'));
 if(!active){document.getElementById(panelId)?.remove();return;}
 if(runtime.route==='settings'&&document.getElementById('rm-clinical-central-v408')){document.getElementById(panelId)?.remove();return;}
 const perPatient=runtime.route==='patients';const existing=document.getElementById(panelId);
 if(existing?.dataset.scope===(perPatient?'patient':'all'))return;existing?.remove();
 const section=document.createElement('section');section.id=panelId;section.dataset.scope=perPatient?'patient':'all';section.className='card mt-16';
 section.innerHTML='<div class="card-title"><div><div class="eyebrow">Clinical Vault Gateway · v1</div><h3 class="mb-0">Auditoria do cofre real</h3></div><span class="badge">Privado</span></div><p class="muted">Leitura direta do IndexedDB cifrado. Nenhuma alteração clínica. Relatório mínimo sem nomes, textos de prontuário, senhas ou chaves. Compartilhamento somente por comando explícito do proprietário.</p><div class="flex gap-8 wrap"><button class="btn" data-action="'+(perPatient?'vault-gateway-patient-v406':'vault-gateway-all-v406')+'">Auditar '+(perPatient?'este paciente':'cofre')+'</button></div>';
 main.appendChild(section);
}
let current=null;
const labels={patients:'Pacientes',sessions:'Sessões',confirmedSessions:'Sessões realizadas',records:'Prontuários',substantiveRecords:'Prontuários preenchidos',finalRecords:'Prontuários finalizados',confirmedWithoutRecord:'Sessões realizadas sem prontuário vinculado',duplicateSessionKeys:'Chaves de sessão duplicadas',orphanRecords:'Prontuários com vínculo ausente',orphanSessions:'Sessões sem cadastro',confirmedPayments:'Pagamentos confirmados',identifiedTestPatients:'Cadastros de teste identificados'};
async function showAudit(patient=false){
 const key=runtime.key;assertUnlocked(key);
 const p=patient?selectedPatient():null;if(patient&&!p)throw Error('Selecione o paciente.');
 let report;for(let attempt=0;attempt<3;attempt++){try{report=await readAudit(p?.id||'');break}catch(error){if(attempt===2||!String(error?.message).includes('mudou durante a leitura'))throw error;}}assertUnlocked(key);current={report,key,patientId:p?.id||''};
 const counts=Object.entries(report.counts).map(([k,v])=>'<div class="sync-panel-row"><span>'+esc(labels[k]||k)+'</span><strong>'+esc(String(v))+'</strong></div>').join('');
 const chronology=(report.sessions||[]).map(a=>'<div class="gemini-queue-row"><strong>'+esc(a.date||'Data não identificada')+' · '+esc(a.time||'—')+'</strong><span>'+esc(a.record)+' · evidência '+esc(String(a.evidenceRank))+'</span></div>').join('');
 modal('Auditoria local do cofre', '<p class="muted">Escopo: '+esc(p?.preferredName||p?.name||'Base agregada')+'. '+esc(report.generatedAt)+'. Versão '+esc(APP_VERSION)+'. Resultado de leitura local, não comprova sincronização remota.</p><div class="sync-panel-list">'+counts+'</div>'+chronology+'<p class="notice mt-12">O relatório exportável não contém nomes nem conteúdo de prontuário. Datas de um paciente são informações potencialmente sensíveis. Envie apenas se necessário.</p>', '<button class="btn secondary" data-action="close-modal">Fechar</button><button class="btn secondary" data-action="vault-gateway-copy-v406">Copiar relatório mínimo</button><button class="btn" data-action="vault-gateway-mail-v406">Enviar ao meu Gmail</button>',true);
}
function requireReport(){if(!current)throw Error('Execute a auditoria primeiro.');assertUnlocked(current.key);return current;}
async function gmail(url,token,options={}){const r=await fetch('https://gmail.googleapis.com/gmail/v1/users/me/'+url,{...options,cache:'no-store',headers:{Authorization:'Bearer '+token,...(options.headers||{})}});if(!r.ok)throw Error('Gmail respondeu '+r.status+'.');return r.json();}
function base64url(s){const bytes=new TextEncoder().encode(s);let out='';for(let i=0;i<bytes.length;i+=8192)out+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(out).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
async function sendAudit(){
 const entry=requireReport();if(!window.confirm('Enviar uma cópia mínima deste relatório para a própria conta Gmail autenticada? O e-mail poderá ser consultado pelo ChatGPT conectado. Nenhum texto clínico será incluído.'))return;
 const auth=await loadWorkspaceAuthorization([GMAIL_READ_SCOPE,GMAIL_SEND_SCOPE]);if(!auth.ok)throw Error('Renove a autorização de leitura e envio do Gmail.');
 assertUnlocked(entry.key);
 const profile=await gmail('profile',auth.token);assertUnlocked(entry.key);
 const raw=base64url(selfAuditMessage(entry.report,profile.emailAddress));
 const sent=await gmail('messages/send',auth.token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({raw})});
 if(!sent?.id)throw Error('Envio não confirmado.');
 toast('Relatório mínimo enviado à sua própria conta.','success');
}
document.addEventListener('rm:rendered',()=>setTimeout(decorate,0));
document.addEventListener('rm:data-ready',decorate);
window.addEventListener('click',async event=>{
 const el=event.target.closest?.('[data-action]'),action=el?.dataset.action;
 if(!['vault-gateway-patient-v406','vault-gateway-all-v406','vault-gateway-copy-v406','vault-gateway-mail-v406'].includes(action))return;
 event.preventDefault();event.stopImmediatePropagation();if(!event.isTrusted||busy)return;busy=true;const status=()=>document.getElementById('rm-vault-audit-status');if(status())status().textContent='Auditando cofre local…';
 try{
  if(action==='vault-gateway-copy-v406'){const entry=requireReport();await navigator.clipboard.writeText(JSON.stringify(entry.report,null,2));toast('Relatório mínimo copiado.','success');}
  else if(action==='vault-gateway-mail-v406')await sendAudit();
  else{await showAudit(action==='vault-gateway-patient-v406');if(status())status().textContent='Auditoria concluída. Consulte o relatório.';}
 }catch(error){const message=String(error?.message||'Falha de auditoria.');if(status())status().textContent=message;toast(message,'error');}finally{busy=false;}
},true);

let archiveBusy=false,archiveObserver=null;
window.addEventListener('click',async event=>{
 const el=event.target.closest?.('[data-action]'),action=el?.dataset.action;
 if(!['clinical-archive-request-v407','clinical-archive-confirm-v407'].includes(action))return;
 event.preventDefault();event.stopImmediatePropagation();if(!event.isTrusted||archiveBusy)return;
 const store=el.dataset.store,id=el.dataset.id;
 if(!['records','appointments'].includes(store)||!id)return;
 const target=(data[store]||[]).find(x=>x.id===id);
 if(!target){toast('Registro não localizado.','error');return;}
 if(action==='clinical-archive-request-v407'){
  archiveBusy=true;el.disabled=true;
  try{
   archiveObserver?.disconnect();cancelClinicalArchive();
   const request=await beginClinicalArchive(store,id);
   modal('Arquivamento clínico protegido','<p>O registro original permanecerá no cofre e no histórico. Confirme a senha e a justificativa em até dois minutos. Se houver erro ou mudança no registro, reabra a operação.</p><p><strong>'+esc(request.date)+' · '+esc(request.time)+'</strong></p><div class="field"><label for="rm-clinical-archive-reason">Justificativa</label><textarea id="rm-clinical-archive-reason" class="textarea" maxlength="1000"></textarea></div><div class="field mt-12"><label for="rm-clinical-archive-password">Senha do cofre</label><input id="rm-clinical-archive-password" class="input" type="password" autocomplete="current-password"></div>','<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn danger" data-action="clinical-archive-confirm-v407" data-store="'+esc(store)+'" data-id="'+esc(id)+'" data-token="'+esc(request.token)+'">Autorizar arquivamento</button>',true);
   const root=document.getElementById('modal-root'),confirm=root?.querySelector('[data-action="clinical-archive-confirm-v407"]');
   if(!confirm){cancelClinicalArchive(request.token);throw Error('Pedido de arquivamento indisponível.');}
   archiveObserver=new MutationObserver(()=>{if(!root.contains(confirm)){cancelClinicalArchive(request.token);archiveObserver?.disconnect();archiveObserver=null}});
   archiveObserver.observe(root,{childList:true,subtree:true});
  }catch(error){cancelClinicalArchive();toast(String(error?.message||'Não foi possível abrir o pedido.'),'error');}
  finally{archiveBusy=false;el.disabled=false;}
  return;
 }
 const field=document.getElementById('rm-clinical-archive-password'),reason=document.getElementById('rm-clinical-archive-reason')?.value||'';
 let password=field?.value||'';if(field)field.value='';archiveBusy=true;el.disabled=true;
 try{const saved=await authorizeClinicalArchive(store,id,password,reason,el.dataset.token);password='';if(!data.settings.some(x=>x.id===saved.id))data.settings.push(saved);document.querySelector('#modal-root [data-action="close-modal"]')?.click();window.__rmRender?.();toast('Autorização de arquivamento gravada e conferida; original preservado.','success');}
 catch(error){document.querySelector('#modal-root [data-action="close-modal"]')?.click();toast(String(error?.message||'Arquivamento não autorizado.')+' Reabra a operação.','error');}finally{password='';archiveBusy=false;el.disabled=false;}
},true);
