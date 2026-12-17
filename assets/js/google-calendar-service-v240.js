import {data,runtime,patientById,todayISO} from './state.js';
import {getMeta} from './database.js';
import {waitingForVault} from './secure-sync-v260.js';
import {decryptJson} from './crypto.js';
import {toast,esc} from './ui.js';
import {meetUrlFromEvent} from './clinical-session-domain-v370.mjs';

const TOKEN_STORAGE='rm.google.calendar.token.v1';
const PENDING_STORAGE='rm.google.calendar.pending.v240';
const MIRROR_STORAGE='rm.google.calendar.mirror.v240';
const SIGNATURE_STORAGE='rm.google.calendar.signature.v414';
localStorage.removeItem('rm.google.calendar.signature.v241');
const CALENDAR_SCOPE='https://www.googleapis.com/auth/calendar.events';
const TIMEZONE=Intl.DateTimeFormat().resolvedOptions().timeZone||'America/Sao_Paulo';
const BASE='https://www.googleapis.com/calendar/v3/calendars/primary/events';
let token='',expiresAt=0,scope='',busy=false,reconcileTimer=null,lastStatus='unknown';
const arr=v=>Array.isArray(v)?v.filter(Boolean):[];
const getJson=(k,f)=>{try{return JSON.parse(localStorage.getItem(k)||'null')??f}catch{return f}};
const setJson=(k,v)=>localStorage.setItem(k,JSON.stringify(v));
const getPending=()=>arr(getJson(PENDING_STORAGE,[]));
const setPending=v=>setJson(PENDING_STORAGE,[...new Set(arr(v))].slice(-1000));
const getMirror=()=>new Set(arr(getJson(MIRROR_STORAGE,[])));
const saveMirror=s=>setJson(MIRROR_STORAGE,[...s].slice(-3000));
const tokenValid=()=>Boolean(token&&expiresAt>Date.now()+60000&&scope.split(/\s+/).includes(CALENDAR_SCOPE));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function emit(status,detail=''){lastStatus=status;document.dispatchEvent(new CustomEvent('rm:calendar-status',{detail:{status,detail}}));paintStatus();paintSettings()}
async function loadToken(){token='';expiresAt=0;scope='';if(!runtime.key)return false;let raw=null;try{raw=JSON.parse(localStorage.getItem(TOKEN_STORAGE)||'null')}catch{}if(!raw)return false;try{const v=await decryptJson(runtime.key,raw,'google-calendar-token');if(v?.token&&Number(v.expiresAt)>Date.now()+60000){token=v.token;expiresAt=Number(v.expiresAt);scope=String(v.scope||CALENDAR_SCOPE);return true}}catch{}return false}
function localDateTime(date,time){return`${date}T${time||'00:00'}:00`}
function addMinutes(date,time,minutes){const d=new Date(localDateTime(date,time));d.setMinutes(d.getMinutes()+Number(minutes||50));return`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:00`}
function calendarPatientName(p){const raw=String(p?.preferredName||p?.name||'Paciente').trim();return raw.split(/\s+/)[0]||'Paciente'}
function normalizedName(v){return String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()}
async function eventIdFor(value){const bytes=new TextEncoder().encode(String(value||'')),hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),alphabet='0123456789abcdefghijklmnopqrstuv';let bits=0,buffer=0,out='rm';for(const b of hash){buffer=(buffer<<8)|b;bits+=8;while(bits>=5){bits-=5;out+=alphabet[(buffer>>bits)&31]}}if(bits>0)out+=alphabet[(buffer<<(5-bits))&31];return out}
function eventPayload(a){const p=patientById(a.patientId),name=calendarPatientName(p);return{summary:`T – ${name}`,description:'Sessão registrada na Plataforma Clínica. Nenhum conteúdo clínico é enviado ao Google Agenda.',start:{dateTime:localDateTime(a.date,a.time),timeZone:TIMEZONE},end:{dateTime:addMinutes(a.date,a.time,a.duration),timeZone:TIMEZONE},visibility:'private',transparency:'opaque',reminders:{useDefault:false,overrides:[{method:'popup',minutes:30}]},extendedProperties:{private:{rmAppointmentId:a.id,rmSource:'plataforma-terapeutica'}}}}
async function gfetch(url,options={}){if(!tokenValid())throw new Error('Google Workspace precisa ser renovado.');const r=await fetch(url,{...options,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',...(options.headers||{})}});if(r.status===401){token='';expiresAt=0;emit('disconnected','Autorização Google expirada.');throw new Error('A autorização do Google Workspace expirou.')}return r}
function addPending(id){if(!id)return;const list=getPending();if(!list.includes(id)){list.push(id);setPending(list)}}
function removePending(id){setPending(getPending().filter(x=>x!==id))}
function mirrorAdd(id){const s=getMirror();s.add(id);saveMirror(s)}
function mirrorDelete(id){const s=getMirror();s.delete(id);saveMirror(s)}

async function deleteEvent(value){
  const appointment=value&&typeof value==='object'?value:null,id=appointment?.id||value;
  const eid=String(appointment?.calendarEventId||'').trim()||await eventIdFor(id);
  const r=await gfetch(`${BASE}/${encodeURIComponent(eid)}?sendUpdates=none`,{method:'DELETE'});
  if(!r.ok&&r.status!==404)throw new Error(`Google Agenda respondeu ${r.status}.`);
  mirrorDelete(id);removePending(id);
}

async function upsert(a){
  if(!a?.id||!a.date||!a.time)return;
  if(a.weeklyHold){removePending(a.id);return}
  if(a.status==='Cancelada'||a.attendanceStatus==='Desmarcou'){if(getMirror().has(a.id)||a.calendarEventId)await deleteEvent(a);return}
  const deterministic=await eventIdFor(a.id),existingId=String(a.calendarEventId||'').trim(),payload=eventPayload(a);
  let r;
  if(existingId){
    r=await gfetch(`${BASE}/${encodeURIComponent(existingId)}?sendUpdates=none&conferenceDataVersion=1`,{method:'PATCH',body:JSON.stringify(payload)});
    if(r.status===404)r=await gfetch(`${BASE}?sendUpdates=none&conferenceDataVersion=1`,{method:'POST',body:JSON.stringify({id:deterministic,...payload})});
  }else{
    r=await gfetch(`${BASE}?sendUpdates=none&conferenceDataVersion=1`,{method:'POST',body:JSON.stringify({id:deterministic,...payload})});
    if(r.status===409)r=await gfetch(`${BASE}/${encodeURIComponent(deterministic)}?sendUpdates=none&conferenceDataVersion=1`,{method:'PATCH',body:JSON.stringify(payload)});
  }
  if(!r.ok)throw new Error(`Google Agenda respondeu ${r.status}.`);
  mirrorAdd(a.id);removePending(a.id);
}

async function readManagedEvent(a){
  const deterministic=await eventIdFor(a.id),ids=[String(a.calendarEventId||'').trim(),deterministic].filter((value,index,self)=>value&&self.indexOf(value)===index);
  for(const id of ids){
    const r=await gfetch(`${BASE}/${encodeURIComponent(id)}?conferenceDataVersion=1`);
    if(r.status===404)continue;
    if(!r.ok)throw new Error(`Google Agenda respondeu ${r.status} ao localizar a sessão.`);
    return{event:await r.json(),eventId:id};
  }
  return{event:null,eventId:deterministic};
}

function meetRequest(eventId){return{createRequest:{requestId:`rm-meet-${eventId}`,conferenceSolutionKey:{type:'hangoutsMeet'}}}}

async function waitForMeet(eventId,initial=null){
  let event=initial,url=meetUrlFromEvent(event);
  if(url)return{event,url};
  for(let attempt=0;attempt<8;attempt+=1){
    await sleep(300+attempt*100);
    const r=await gfetch(`${BASE}/${encodeURIComponent(eventId)}?conferenceDataVersion=1`);
    if(!r.ok)continue;
    event=await r.json();url=meetUrlFromEvent(event);
    if(url)return{event,url};
    const status=event?.conferenceData?.createRequest?.status?.statusCode;
    if(status==='failure')throw new Error('O Google não conseguiu criar a sala do Meet para esta sessão.');
  }
  throw new Error('O Google Meet foi solicitado, mas o link ainda não ficou disponível. Tente novamente em alguns segundos.');
}

async function ensureMeetForAppointment(a){
  if(!a?.id||!a?.date||!a?.time)throw new Error('Sessão inválida para criação do Google Meet.');
  if(a.status==='Cancelada'||a.attendanceStatus==='Desmarcou')throw new Error('Sessão cancelada não pode receber Google Meet.');
  if(!tokenValid())await loadToken();
  if(!tokenValid())throw new Error('Google Workspace precisa ser renovado antes de iniciar a sessão.');
  let{event,eventId}=await readManagedEvent(a),url=meetUrlFromEvent(event);
  if(url){mirrorAdd(a.id);return{url,eventId:event?.id||eventId,event}}
  if(!event){
    const payload={id:eventId,...eventPayload(a),conferenceData:meetRequest(eventId)};
    let r=await gfetch(`${BASE}?sendUpdates=none&conferenceDataVersion=1`,{method:'POST',body:JSON.stringify(payload)});
    if(r.status===409){
      const reread=await readManagedEvent({...a,calendarEventId:eventId});event=reread.event;eventId=reread.eventId;
    }else{
      if(!r.ok)throw new Error(`Google Agenda respondeu ${r.status} ao criar a sessão.`);
      event=await r.json();
    }
  }
  url=meetUrlFromEvent(event);
  if(!url){
    const r=await gfetch(`${BASE}/${encodeURIComponent(eventId)}?sendUpdates=none&conferenceDataVersion=1`,{method:'PATCH',body:JSON.stringify({conferenceData:meetRequest(eventId)})});
    if(!r.ok)throw new Error(`Google Agenda respondeu ${r.status} ao criar o Meet.`);
    event=await r.json();
  }
  const ready=await waitForMeet(eventId,event);mirrorAdd(a.id);removePending(a.id);
  return{url:ready.url,eventId:ready.event?.id||eventId,event:ready.event};
}

function relevant(){const today=todayISO(),mirror=getMirror();return arr(data.appointments).filter(a=>a?.id&&a?.date&&a?.time&&!a.weeklyHold&&(a.date>=today||mirror.has(a.id))).slice(0,600)}
async function signature(list){return eventIdFor(list.map(a=>[a.id,a.updatedAt||'',a.date||'',a.time||'',a.duration||'',a.status||'',a.attendanceStatus||'',a.patientId||'',a.calendarEventId||'',calendarPatientName(patientById(a.patientId))].join('|')).sort().join('\n'))}
function appointmentLegacyKey(a){return`${a.date}|${a.time}|${normalizedName(calendarPatientName(patientById(a.patientId)))}`}
function eventLegacyKey(e){const summary=String(e?.summary||'').trim();if(!/^Terapia\s+/i.test(summary)||e?.extendedProperties?.private?.rmSource==='plataforma-terapeutica')return'';const dt=String(e?.start?.dateTime||'');if(dt.length<16)return'';const name=normalizedName(summary.replace(/^Terapia\s+/i,''));return`${dt.slice(0,10)}|${dt.slice(11,16)}|${name}`}
function dedupeWindow(list){const dates=list.map(a=>a?.date).filter(Boolean).sort();if(!dates.length)return null;const start=new Date(`${todayISO()}T00:00:00`),end=new Date(`${dates.at(-1)}T23:59:59`);end.setDate(end.getDate()+1);return{timeMin:start.toISOString(),timeMax:end.toISOString()}}
async function listLegacyEvents(timeMin,timeMax){let pageToken='',out=[];do{const params=new URLSearchParams({singleEvents:'true',showDeleted:'false',maxResults:'2500',timeMin,timeMax,timeZone:TIMEZONE,q:'Terapia'});if(pageToken)params.set('pageToken',pageToken);const r=await gfetch(`${BASE}?${params}`);if(!r.ok)throw new Error(`Google Agenda respondeu ${r.status} ao verificar duplicações.`);const body=await r.json();out.push(...arr(body?.items));pageToken=String(body?.nextPageToken||'')}while(pageToken);return out}
// A title and a time are insufficient evidence for deleting a third-party event.
async function countLegacyMatches(list){
  const window=dedupeWindow(list);
  if(!window)return 0;
  const wanted=new Set(list.filter(a=>a.status!=='Cancelada'&&a.attendanceStatus!=='Desmarcou').map(appointmentLegacyKey));
  if(!wanted.size)return 0;
  const events=await listLegacyEvents(window.timeMin,window.timeMax);
  return events.filter(e=>e?.id&&wanted.has(eventLegacyKey(e))&&!list.some(a=>a.calendarEventId===e.id)).length;
}
function canSyncCalendar(){
  return tokenValid()&&!runtime.locked&&runtime.dataReady&&!runtime.integrityBlocked&&!waitingForVault()&&data.patients.length>0;
}
async function removeIfDeleted(id){
  if(!canSyncCalendar())return;
  const removed=arr(await getMeta('syncTombstones')).some(t=>t.storeName==='appointments'&&t.id===id);
  if(removed&&canSyncCalendar()&&!data.appointments.some(a=>a.id===id))await deleteEvent(id);
}
async function flushPending(){if(!canSyncCalendar())return;for(const id of getPending()){const a=arr(data.appointments).find(x=>x?.id===id);try{if(a)await upsert(a);else await removeIfDeleted(id)}catch{break}}}
async function reconcile({force=false,quiet=true}={}){if(busy||!runtime.dataReady)return;if(!tokenValid()){emit('disconnected','Renove o Google Workspace.');return}if(!canSyncCalendar()){emit('waiting','Aguardando a base clínica vinculada.');return}const list=relevant();busy=true;try{const sig=await signature(list);if(!force&&sig===localStorage.getItem(SIGNATURE_STORAGE)){emit('connected','Agenda Google atualizada.');return}emit('syncing','Conferindo alterações da Agenda.');for(const a of list){
    if(!canSyncCalendar())return;
    if(data.appointments.includes(a))await upsert(a);
  }const matches=await countLegacyMatches(list);const allIds=new Set(arr(data.appointments).map(a=>a?.id).filter(Boolean));for(const id of getMirror())if(!allIds.has(id))await removeIfDeleted(id);localStorage.setItem(SIGNATURE_STORAGE,sig);emit('connected',`${list.length} compromisso(s) conferido(s)${matches?` · ${matches} possível(is) duplicata(s) para revisão`:''}.`);if(!quiet)toast(matches?`Google Agenda conferida. ${matches} possível(is) duplicata(s) para revisão.`:'Google Agenda conferida.','success')}catch(err){emit('error',err.message||'Falha na Google Agenda.');if(!quiet)toast(err.message||'Não foi possível conferir a Agenda.','error')}finally{busy=false}}
function queue({force=false,quiet=true,delay=500}={}){clearTimeout(reconcileTimer);reconcileTimer=setTimeout(()=>void reconcile({force,quiet}),delay)}

function paintStatus(){if(runtime.locked)return;const top=document.querySelector('.top-actions');if(!top)return;let chip=document.getElementById('rm-calendar-status-v240');if(!chip){chip=document.createElement('button');chip.id='rm-calendar-status-v240';chip.type='button';chip.dataset.route='settings';top.insertBefore(chip,document.getElementById('clock-chip')||top.firstChild)}const label=lastStatus==='connected'?'Agenda ✓':lastStatus==='syncing'?'Agenda ↻':lastStatus==='error'||lastStatus==='disconnected'?'Agenda !':'Agenda •';chip.className=`rm-status-chip ${lastStatus==='connected'?'ok':lastStatus==='error'||lastStatus==='disconnected'?'error':'warn'}`;chip.textContent=label;chip.title='Estado da integração com Google Agenda'}
function settingsMarkup(){return`<section id="rm-google-calendar" class="card mt-16"><div class="card-title"><div><div class="eyebrow">Google Workspace</div><h3 class="mb-0">Google Agenda + Meet</h3></div><span class="badge">${tokenValid()?'Conectado':'Reconectar'}</span></div><p class="muted">Agenda usa a autorização unificada do Google Workspace. Sessões futuras e eventos gerenciados pela plataforma são refletidos no Google. O comando “Iniciar sessão” reutiliza o Meet existente ou cria uma única sala no próprio evento, sem enviar conteúdo clínico ao Google.</p><div class="flex gap-8 wrap mt-16"><button class="btn" data-action="workspace-connect">${tokenValid()?'Renovar Google Workspace':'Conectar Google Workspace'}</button><button class="btn secondary" data-action="calendar-reconcile-v240" ${tokenValid()?'':'disabled'}>Conferir Agenda</button></div>${getPending().length?`<div class="notice warning mt-12"><strong>${getPending().length}</strong> alteração(ões) aguardando conexão.</div>`:''}</section>`}
function paintSettings(){if(runtime.locked||runtime.route!=='settings')return;const main=document.getElementById('main-content');if(!main)return;const old=document.getElementById('rm-google-calendar'),wrap=document.createElement('div');wrap.innerHTML=settingsMarkup();if(old)old.replaceWith(wrap.firstElementChild);else main.appendChild(wrap.firstElementChild)}
async function activate(){await loadToken();emit(tokenValid()?'connected':'disconnected',tokenValid()?'Google Agenda pronta.':'Renove o Google Workspace.');if(tokenValid()){await flushPending();queue({force:false,quiet:true,delay:700})}}

globalThis.__rmGoogleCalendar={version:'2.5.0',ensureMeetForAppointment,reconcile,tokenValid,eventIdFor,meetUrlFromEvent};
document.addEventListener('rm:data-ready',()=>void activate());
document.addEventListener('rm:rendered',()=>{paintStatus();paintSettings()});
document.addEventListener('rm:google-workspace-authorized',()=>setTimeout(()=>void activate(),120));
document.addEventListener('rm:data-patched',e=>{if(arr(e.detail?.stores).includes('appointments')&&tokenValid())queue({force:false,quiet:true,delay:650})});
document.addEventListener('rm:local-data-changed',e=>{if(globalThis.__rmSyncApplying||e.detail?.storeName!=='appointments')return;const id=e.detail?.id;if(id){addPending(id);queue({force:false,quiet:true,delay:550})}else queue({force:true,quiet:true,delay:650})});
window.addEventListener('online',()=>{if(tokenValid()&&runtime.dataReady){void flushPending();queue({force:false,quiet:true,delay:700})}});
document.addEventListener('click',e=>{const el=e.target.closest?.('[data-action="calendar-reconcile-v240"]');if(!el)return;e.preventDefault();e.stopImmediatePropagation();void reconcile({force:true,quiet:false})},true);
