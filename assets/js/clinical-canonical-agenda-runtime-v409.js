import {data,runtime,nowISO,preferences} from './state.js';
import {bulkPutEncryptedAtomic,getAllDecrypted,isRetiredSyntheticPatient} from './database.js';
import {loadWorkspaceAuthorization,DRIVE_READONLY_SCOPE} from './google-workspace-token-v260.js';
import {planCanonicalAgenda,POLICY_CACHE_ID,localDateSP,validRule} from './clinical-canonical-agenda-v409.mjs';
const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
let running=false,timer=null,lastRun=0,syncBlocked=false;
const status={state:'pending',created:0,cancelled:0,blocked:0};
function report(state,detail){status.state=state;status.detail=detail;document.dispatchEvent(new CustomEvent('rm:canonical-agenda-status',{detail:{...status}}));}
async function loadPrivatePolicy(){
 const auth=await loadWorkspaceAuthorization([DRIVE_READONLY_SCOPE]);if(!auth.ok)return null;
 const url=new URL('https://www.googleapis.com/drive/v3/files');
 url.searchParams.set('q',"trashed=false and 'me' in owners and name = 'RM Clinical Source Exclusion v1' and mimeType = 'application/vnd.google-apps.document'");
 url.searchParams.set('fields','files(id),nextPageToken');url.searchParams.set('pageSize','10');
 const options={headers:{Authorization:'Bearer '+auth.token},cache:'no-store',referrerPolicy:'no-referrer'};
 const response=await fetch(url,options);if(!response.ok)throw Error('Não foi possível conferir a política privada da agenda.');
 const found=await response.json();if(found.nextPageToken||arr(found.files).length!==1)throw Error('Política privada ausente ou ambígua.');
 const doc=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(found.files[0].id)+'/export?mimeType=text%2Fplain',options);
 if(!doc.ok)throw Error('Documento privado indisponível.');
 const patch=JSON.parse((await doc.text()).trim()),p=patch.canonicalSchedules;
 if(!p)return null;
 if(patch.schema!=='rm-clinical-source-exclusion-v1'||p.schema!=='rm-clinical-canonical-schedule-v1'||p.timeZone!=='America/Sao_Paulo'||!arr(p.rules).length||!p.rules.every(validRule))throw Error('Política privada da agenda inválida.');
 return p;
}
const merge=(store,values)=>{const current=[...arr(data[store])];for(const row of values){const i=current.findIndex(x=>x.id===row.id);if(i>=0)current[i]=row;else current.push(row);}data[store]=current;};
async function runCanonicalAgenda({force=false}={}){
 if(running)return false;if(runtime.locked||!runtime.key||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying||syncBlocked){report('attention','Cofre ou sincronização pendente; horários preservados.');return false;}
 if(!force&&Date.now()-lastRun<300000)return false;
 running=true;lastRun=Date.now();const key=runtime.key;
 try{
  let p=await loadPrivatePolicy();if(!p){report('pending','Autorize o Drive para conferir os horários privados.');return false;}
  if(runtime.locked||runtime.key!==key||runtime.integrityBlocked||globalThis.__rmSyncApplying||syncBlocked)return false;
  const stores=['patients','appointments','records','payments','notes','formulations','goals','tasks','materials','documents','consents','communications','settings'];
  const snapshots=Object.fromEntries(await Promise.all(stores.map(async n=>[n,await getAllDecrypted(n,key)])));
  const patients=arr(snapshots.patients).filter(x=>!isRetiredSyntheticPatient(x));
  const old=arr(snapshots.settings).find(x=>x.id===POLICY_CACHE_ID),at=nowISO();
  const cacheChanged=!old||JSON.stringify(old.policy)!==JSON.stringify(p);
  const cache=cacheChanged?{id:POLICY_CACHE_ID,kind:POLICY_CACHE_ID,policy:p,createdAt:old?.createdAt||at,updatedAt:at}:old;
  const plan=planCanonicalAgenda({policy:p,patients,appointments:arr(snapshots.appointments),related:stores.filter(n=>!['patients','appointments','settings'].includes(n)).flatMap(n=>arr(snapshots[n])),today:localDateSP(),at,makeId:(patientId,date,time)=>'canonical_'+patientId+'_'+date+'_'+time.replace(':',''),horizon:56});
  if(runtime.locked||runtime.key!==key||runtime.integrityBlocked||globalThis.__rmSyncApplying||syncBlocked)return false;
  const previous=globalThis.__rmSyncApplying;globalThis.__rmSyncApplying=true;
  try{
   if(cacheChanged){await bulkPutEncryptedAtomic([{storeName:'settings',values:[cache]}],key,{verify:true});merge('settings',[cache]);}
   // Commit each appointment separately. A protected or concurrently changed row cannot stop other slots.
   const failed=[];let created=0,cancelled=0;
   for(const row of plan.rows){
    if(runtime.locked||runtime.key!==key||runtime.integrityBlocked||syncBlocked)throw Error('Cofre indisponível durante ajuste.');
    try{await bulkPutEncryptedAtomic([{storeName:'appointments',values:[row]}],key,{verify:true});merge('appointments',[row]);if(row.canonicalScheduleExcluded)cancelled++;else created++;}
    catch(error){failed.push(row.id);}
   }
   // Preserve every other patient field by starting from the current encrypted row.
   for(const p of plan.patientWrites){const current=(await getAllDecrypted('patients',key)).find(x=>x.id===p.id);if(!current||current.sessionRecurrence===p.sessionRecurrence)continue;const row={...current,sessionRecurrence:p.sessionRecurrence,updatedAt:at};try{await bulkPutEncryptedAtomic([{storeName:'patients',values:[row]}],key,{verify:true});merge('patients',[row]);}catch(error){failed.push(p.id);}}
   status.created=created;status.cancelled=cancelled;status.blocked=plan.blocked.length+failed.length;
   report(status.blocked?'attention':'ok',created+' agendamentos criados, '+cancelled+' horários indevidos cancelados; '+status.blocked+' pendências preservadas para conferência.');
  }finally{globalThis.__rmSyncApplying=previous;}
  if(cacheChanged||status.created||status.cancelled||plan.patientWrites.length){document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{storeName:'appointments',kind:'canonical-agenda-v409',at:nowISO(),verified:true}}));window.__rmRender?.();}
  return true;
 }catch(error){report('error',String(error?.message||'Falha na conferência da agenda canônica.'));return false;}finally{running=false;}
}
function queue(force=false,delay=1600){clearTimeout(timer);timer=setTimeout(()=>void runCanonicalAgenda({force}),delay);}
document.addEventListener('rm:data-ready',()=>queue(true));
document.addEventListener('rm:google-workspace-authorized',()=>queue(true));
document.addEventListener('rm:sync-status',e=>{if(e.detail?.status==='conflict')syncBlocked=!e.detail?.financialOnly;else if(e.detail?.status==='synced'){syncBlocked=false;queue();}});
window.addEventListener('focus',()=>queue());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)queue();});
window.addEventListener('click',e=>{const button=e.target.closest?.('[data-action="canonical-agenda-v409"]');if(!button||!e.isTrusted)return;e.preventDefault();e.stopImmediatePropagation();queue(true,0);},true);
function paint(){const host=document.getElementById('rm-clinical-central-sync');if(!host||runtime.locked)return;let el=document.getElementById('rm-canonical-agenda-v409');if(!el){el=document.createElement('section');el.id='rm-canonical-agenda-v409';el.className='mt-16';const title=document.createElement('h3');title.textContent='Horários canônicos de atendimento';const p=document.createElement('p');p.id='rm-canonical-agenda-status-v409';p.setAttribute('role','status');const button=document.createElement('button');button.className='btn secondary';button.dataset.action='canonical-agenda-v409';button.textContent='Conferir agenda canônica';el.append(title,p,button);host.insertAdjacentElement('afterend',el);}const p=el.querySelector('p');p.textContent=status.detail||'Conferência privada pendente. O Google Agenda deve acompanhar a plataforma.';}
document.addEventListener('rm:rendered',()=>setTimeout(paint,0));document.addEventListener('rm:canonical-agenda-status',paint);
if(runtime.dataReady&&!runtime.locked)queue(true);
