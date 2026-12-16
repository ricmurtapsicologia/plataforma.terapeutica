import {data,runtime,preferences,selectedPatient,nowISO} from './state.js';
import {encryptJson,decryptJson} from './crypto.js';
import {bulkPutEncryptedAtomic,deleteRecord,getDecryptedById,isDurableClinicalValue,isRetiredSyntheticPatient} from './database.js';
import {toast,esc,modal,closeModal} from './ui.js';
import {normalizeIdentity,participantLabels,learnAliasesFromDocuments,identifyPatientFromDocument,resolveClinicalIdentity} from './gemini-identity-v270.mjs';
import {transcriptEvidence,resolveTranscriptAppointment,applyTranscriptAttendance,strictRecordMatch,transcriptSeconds,groupTranscriptFragments} from './clinical-source-precedence-v401.mjs';
import {isPlaceholderRecord,isSubstantiveRecord} from './clinical-documentation-policy-v374.mjs';
import {GMAIL_READ_SCOPE} from './google-workspace-token-v260.js';
import {collectReceipts} from './gemini-mail-receipt-v402.mjs';

const VERSION='2.7.0';
const IDENTITY_RULE_VERSION='4.3-full-transcript-vocatives';
const TOKEN_STORAGE='rm.google.calendar.token.v1';
const CATALOG_STORAGE='rm.google.clinical.reconcile.v230';
const CATALOG_AAD='google-clinical-reconcile-v230';
const DRIVE_SCOPE='https://www.googleapis.com/auth/drive.readonly';
const BACKFILL_ISO='2026-05-01T03:00:00Z';
const POLL_MS=2*60*1000;
const MIN_RETRY_MS=30000;
const PROMPT_VERSION='TCC-CFP-v2.7';
const CONCURRENCY=2;
const PROFESSIONAL_PROMPT=`Atue como apoio à documentação clínica de um psicólogo com referencial principal em Terapia Cognitivo-Comportamental. A partir exclusivamente do resumo e das anotações produzidas pelo Google Meet/Gemini, redija uma evolução de prontuário sintética, objetiva, cronológica e tecnicamente defensável. Registre somente elementos necessários ao acompanhamento: foco/demanda da sessão, evolução clínica observável, procedimentos técnico-científicos efetivamente descritos, resposta do paciente, decisões clínicas, tarefas e encaminhamentos. Não invente diagnóstico, hipótese, técnica, risco, sintoma, fala, resultado ou conduta ausente na fonte. Não copie a transcrição integral. Evite juízos morais, detalhes íntimos sem pertinência clínica e linguagem estigmatizante. Preserve a distinção entre relato do paciente e intervenção profissional. O texto final deve ser revisado pelo psicólogo antes da finalização.`;

let token='',expiresAt=0,tokenScope='',syncState='unknown',scanning=false,timer=null,lastRunAt=0;
let catalog=emptyCatalog();

const arr=value=>Array.isArray(value)?value.filter(Boolean):[];
const pad=n=>String(n).padStart(2,'0');
const clone=value=>globalThis.structuredClone?structuredClone(value):JSON.parse(JSON.stringify(value));
const activePatients=()=>arr(data.patients).filter(patient=>patient?.id&&patient?.status!=='Profissional'&&!patient?.syntheticCandidate&&!patient?.synthetic&&!patient?.testArtifact&&!isRetiredSyntheticPatient(patient)&&normalizeIdentity(patient?.name)!==normalizeIdentity(preferences.professionalName));
const patientById=id=>arr(data.patients).find(patient=>patient?.id===id)||null;
const recordByFileId=id=>{
  const item=itemById(id);if(!item?.patientId)return null;
  const appointment=arr(data.appointments).find(a=>a.id===item.appointmentId&&a.patientId===item.patientId);
  return arr(data.records).find(r=>r.patientId===item.patientId&&isSubstantiveRecord(r)&&
    (r.source?.fileId===id||arr(r.source?.fileIds).includes(id)||r.id==='gmrec_'+id||
      (appointment&&strictRecordMatch(r,appointment))))||null;
};
const tokenValid=()=>Boolean(token&&expiresAt>Date.now()+60000&&tokenScope.split(/\s+/).includes(DRIVE_SCOPE));
const gmailReady=()=>tokenValid()&&tokenScope.split(/\s+/).includes(GMAIL_READ_SCOPE);
let scanMessage='',pendingManual=null,manualReport='',manualSequence=0;
function finishScan(){scanning=false;decorateAll();const next=pendingManual;pendingManual=null;if(next)setTimeout(()=>void reconcileGemini(next),0);}

function emptyCatalog(){return{version:7,identityRuleVersion:'',lastScanAt:'',lastError:'',filesSeen:0,aliases:{},manualLinks:{},items:[]}}
function emit(status,detail=''){scanMessage=detail;document.dispatchEvent(new CustomEvent('rm:gemini-status',{detail:{status,detail,lastScanAt:catalog.lastScanAt,lastError:catalog.lastError,version:VERSION}}))}
function meetingIso(date,time){return`${date}T${time}:00-03:00`}
function addDays(date,days){const value=new Date(`${date}T12:00:00-03:00`);value.setDate(value.getDate()+days);return`${value.getFullYear()}-${pad(value.getMonth()+1)}-${pad(value.getDate())}`}
function normalizeAgendaSlot(date,time){return{date,time,rawTime:time}}
function meetingInfo(file){const title=String(file?.name||'');let match=title.match(/(\d{4})[\/-](\d{2})[\/-](\d{2})\s+(\d{2}):(\d{2})/);if(match)return normalizeAgendaSlot(`${match[1]}-${match[2]}-${match[3]}`,`${match[4]}:${match[5]}`);match=title.match(/(\d{2})[\/-](\d{2})[\/-](\d{4})\s+(\d{2}):(\d{2})/);if(match)return normalizeAgendaSlot(`${match[3]}-${match[2]}-${match[1]}`,`${match[4]}:${match[5]}`);return null}
function nextStamp(...values){const ms=Math.max(...values.map(value=>new Date(value||0).getTime()).filter(Number.isFinite),0)+1;return new Date(ms).toISOString()}

async function loadToken(){token='';expiresAt=0;tokenScope='';if(!runtime.key)return false;let raw=null;try{raw=JSON.parse(localStorage.getItem(TOKEN_STORAGE)||'null')}catch{}if(!raw)return false;try{const value=await decryptJson(runtime.key,raw,'google-calendar-token');if(value?.token&&Number(value.expiresAt)>Date.now()+60000){token=value.token;expiresAt=Number(value.expiresAt);tokenScope=String(value.scope||'');return true}}catch{}return false}
async function loadCatalog(){catalog=emptyCatalog();if(!runtime.key)return;let raw=null;try{raw=JSON.parse(localStorage.getItem(CATALOG_STORAGE)||'null')}catch{}if(!raw)return;try{const value=await decryptJson(runtime.key,raw,CATALOG_AAD);if(value&&Array.isArray(value.items))catalog={...emptyCatalog(),...value,aliases:value.aliases&&typeof value.aliases==='object'?value.aliases:{},manualLinks:value.manualLinks&&typeof value.manualLinks==='object'?value.manualLinks:{},items:value.items.slice(-700)}}catch{}}
async function saveCatalog(){if(!runtime.key)return;const encrypted=await encryptJson(runtime.key,{...catalog,version:7,items:arr(catalog.items).slice(-700)},CATALOG_AAD);localStorage.setItem(CATALOG_STORAGE,JSON.stringify(encrypted))}
function itemById(id){return arr(catalog.items).find(item=>item?.fileId===id)||null}
function upsertItem(item){const index=arr(catalog.items).findIndex(current=>current?.fileId===item.fileId);if(index>=0)catalog.items[index]={...catalog.items[index],...item};else catalog.items.push(item)}

async function gfetch(url){if(!tokenValid())throw new Error('Renove o Google Workspace para permitir leitura do Drive.');const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`}});if(response.status===401)throw new Error('A autorização do Google Workspace expirou.');if(response.status===403)throw new Error('Permissão ou acesso negado pelo Google '+(String(url).includes('gmail.googleapis.com')?'Gmail':String(url).includes('docs.googleapis.com')?'Docs':'Drive')+' (403). Renove o Workspace e confira a conta.');return response}
async function listDocs(){const output=[];let pageToken='';do{const url=new URL('https://www.googleapis.com/drive/v3/files');url.searchParams.set('q',`mimeType='application/vnd.google-apps.document' and trashed=false and createdTime >= '${BACKFILL_ISO}' and name contains 'Gemini'`);url.searchParams.set('pageSize','1000');url.searchParams.set('orderBy','createdTime asc');url.searchParams.set('fields','nextPageToken,files(id,name,createdTime,modifiedTime,webViewLink,mimeType)');if(pageToken)url.searchParams.set('pageToken',pageToken);const response=await gfetch(url);if(!response.ok)throw new Error(`Google Drive respondeu ${response.status}.`);const json=await response.json();output.push(...arr(json.files));pageToken=json.nextPageToken||''}while(pageToken);return output.filter(file=>/anota[cç][oõ]es.*gemini|gemini.*anota[cç][oõ]es|notes.*gemini|gemini.*notes/i.test(file?.name||''))}
async function gmailJson(url){const response=await gfetch(url);if(!response.ok)throw Error('Gmail/Drive respondeu '+response.status+'; recebimento não confirmado.');return response.json()}
async function receiptDocuments({historical=false,auditOnly=false}={}){
  const shared=Object.fromEntries(arr(data.settings).filter(x=>x.kind==='gemini-mail-receipt-v1'&&x.fileId&&x.messageId).map(x=>[x.fileId,x.messageId]));
  const receiptDiagnostics={};const receipts=await collectReceipts(gmailJson,{...catalog.mailReceipts,...shared},{historical,diagnostics:receiptDiagnostics});catalog.receiptDiagnostics=receiptDiagnostics;catalog.filesSeen=Object.keys(receipts).length;scanMessage=`Gmail: ${receiptDiagnostics.matched} mensagens localizadas, ${catalog.filesSeen} fontes verificadas. Consultando documentos…`;decorateAll();
  const existing=new Set(arr(data.settings).map(x=>x.id)),at=nowISO();
  const pending=Object.entries(receipts).filter(([id])=>!existing.has('gemini-mail-receipt-v1:'+id)).map(([fileId,messageId])=>({id:'gemini-mail-receipt-v1:'+fileId,kind:'gemini-mail-receipt-v1',fileId,messageId,createdAt:at,updatedAt:at}));
  if(pending.length&&!auditOnly){try{await bulkPutEncryptedAtomic([{storeName:'settings',values:pending}],runtime.key,{verify:true});const present=new Set(arr(data.settings).map(x=>x.id));data.settings=[...arr(data.settings),...pending.filter(x=>!present.has(x.id))];}catch(error){if(runtime.integrityBlocked||runtime.locked)throw error;catalog.receiptDiagnostics.receiptCachePending=true;}}
  catalog.mailReceipts=receipts;
  const files=new Map(),dates=new Set();
  async function read(id){
    try{const f=await gmailJson('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id)+'?fields=id,name,createdTime,modifiedTime,webViewLink,mimeType,trashed');
      if(!f.trashed&&f.mimeType==='application/vnd.google-apps.document'){files.set(id,f);const info=meetingInfo(f);if(info)dates.add(info.date);}
    }catch(error){if(historical)upsertItem({fileId:id,status:'write_failed',reason:'Fonte Gmail localizada, documento Drive indisponível; recuperação não certificada.'});}
  }
  for(const id of Object.keys(receipts)){
    if(excluded(id))continue;const prior=itemById(id);
    if(!historical&&prior&&['ignored','excluded'].includes(prior.status))continue;
    if(!historical&&prior&&['materialized','covered','fragment'].includes(prior.status)&&recordByFileId(id))continue;
    await read(id);
  }
  for(const id of Object.keys(receipts)){
    if(files.has(id)||excluded(id))continue;const prior=itemById(id);
    if(prior&&dates.has(prior.meetingDate)&&!['ignored','excluded'].includes(prior.status))await read(id);
  }
  return [...files.values()];
}
async function exportDoc(id){const response=await gfetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent('text/plain')}`);if(!response.ok)throw new Error(`Não foi possível ler a anotação ${id}.`);const exported=await response.text();
  if(transcriptEvidence(exported,'',true).valid)return exported;
  try{
    const doc=await gfetch('https://docs.googleapis.com/v1/documents/'+encodeURIComponent(id)+'?includeTabsContent=true');
    if(!doc.ok)return exported;
    const json=await doc.json(),parts=[];
    function readBody(content){for(const el of arr(content)){if(el.paragraph)parts.push(arr(el.paragraph.elements).map(x=>x.textRun?.content||'').join(''));if(el.table)for(const row of arr(el.table.tableRows))for(const cell of arr(row.tableCells))readBody(cell.content);}}
    function visit(tabs){for(const tab of arr(tabs)){readBody(tab.documentTab?.body?.content);visit(tab.childTabs)}}
    if(arr(json.tabs).length)visit(json.tabs);else readBody(json.body?.content);
    const all=parts.join('\n');
    return transcriptEvidence(all,'',true).valid?all:exported;
  }catch{return exported}
}
async function mapLimit(list,limit,fn){const output=new Array(list.length);let cursor=0;async function worker(){while(cursor<list.length){const index=cursor++;output[index]=await fn(list[index],index)}}await Promise.all(Array.from({length:Math.min(limit,list.length)},worker));return output}

function section(raw,labels,endLabels=[]){const lines=String(raw||'').replace(/^\uFEFF/,'').split(/\r?\n/),starts=labels.map(normalizeIdentity),ends=endLabels.map(normalizeIdentity),start=lines.findIndex(line=>starts.includes(normalizeIdentity(line)));if(start<0)return'';let end=lines.length;for(let index=start+1;index<lines.length;index++)if(ends.includes(normalizeIdentity(lines[index]))){end=index;break}return lines.slice(start+1,end).join('\n').replace(/\n{3,}/g,'\n\n').trim()}
function cleanLine(value=''){return String(value).replace(/\s*\(\d{2}:\d{2}:\d{2}\)(?:\s*\(\d{2}:\d{2}:\d{2}\))*\s*/g,' ').replace(/^[-*•]\s*/,'').replace(/\s+/g,' ').trim()}
function escapeRx(value=''){return String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}
function neutralize(value,patient){let output=String(value||'');for(const name of [patient?.name,patient?.preferredName].filter(Boolean).sort((a,b)=>b.length-a.length))output=output.replace(new RegExp(`\\b${escapeRx(name)}\\b`,'gi'),'Paciente');output=output.replace(new RegExp(`\\b${escapeRx(preferences.professionalName)}\\b`,'gi'),'Profissional');return output}
function buildClinicalDraft(raw,patient){const source=String(transcriptEvidence(raw,'',true).summary||'').trim();const summary=neutralize(section(source,['Resumo','Summary'],['Próximas etapas','Proximas etapas','Next steps','Detalhes','Details']),patient);const details=section(source,['Detalhes','Details'],['Revise as anotações','Revise as anotacoes']);const lines=String(details).split(/\r?\n/).map(cleanLine).filter(Boolean);const procedureRx=/orient|psicoeduc|reestrutur|question|socr[aá]t|registro|exposi[cç]|ativa[cç][aã]o comport|planej|trein|habilidade|relax|respira|mindful|preven[cç][aã]o|discut|trabalh|interven|explor|identific|valida[cç]|modelo|matriz|t[eé]cnica/i;const responseRx=/relat|referiu|percebeu|reconheceu|identificou|avaliou|decidiu|concordou|demonstrou|apresentou|melhora|dificuldade|redu[cç][aã]o|aumento|mant[eé]m|descreveu/i;const procedures=lines.filter(line=>procedureRx.test(line)).slice(0,6).map(line=>`• ${neutralize(line,patient)}`).join('\n');const responses=lines.filter(line=>responseRx.test(line)&&!procedureRx.test(line)).slice(0,5).map(line=>`• ${neutralize(line,patient)}`).join('\n');const steps=section(source,['Próximas etapas','Proximas etapas','Next steps'],['Detalhes','Details']).split(/\r?\n/).map(cleanLine).filter(Boolean).map(line=>`• ${neutralize(line,patient)}`).join('\n');const fallback=neutralize(source.slice(0,3500),patient);return{title:'Evolução de sessão',text:[`Foco clínico e evolução da sessão\n${summary||fallback||'Síntese automática indisponível.'}`,procedures?`Procedimentos técnico-científicos adotados\n${procedures}`:'',responses?`Resposta do paciente e resultados observados\n${responses}`:'',steps?`Plano terapêutico, tarefas e encaminhamentos\n${steps}`:''].filter(Boolean).join('\n\n'),followup:steps.replace(/^•\s*/gm,'').trim()}}
function deriveDuration(raw=''){let max=0;for(const match of String(raw).matchAll(/\b(\d{2}):(\d{2}):(\d{2})\b/g)){const seconds=Number(match[1])*3600+Number(match[2])*60+Number(match[3]);if(Number.isFinite(seconds))max=Math.max(max,seconds)}const minutes=Math.ceil(max/60);return minutes>=20&&minutes<=180?minutes:Number(preferences.defaultSessionMinutes||50)}

function findAppointment(patientId,meeting,fileId,appointments){const direct=appointments.find(appointment=>appointment?.source?.fileId===fileId||appointment?.gemini?.fileId===fileId||appointment?.id===`gmappt_${fileId}`);if(direct)return direct;const target=new Date(meetingIso(meeting.date,meeting.time)).getTime();const candidates=appointments.filter(appointment=>appointment?.patientId===patientId&&appointment?.date===meeting.date&&appointment?.status!=='Cancelada').map(appointment=>({appointment,distance:Math.abs(new Date(meetingIso(appointment.date,appointment.time||'00:00')).getTime()-target)})).filter(item=>item.distance<=90*60000).sort((a,b)=>a.distance-b.distance);return candidates[0]?.appointment||null}
function exclusionKey(fileId){return 'gemini-source-exclusion-v1:'+fileId}
function excluded(fileId){return arr(data.settings).some(x=>x.id===exclusionKey(fileId))}
function prepareMaterialization(entry,raw,appointments,records){
  if(excluded(entry.fileId))return null;
  const patient=patientById(entry.patientId);if(!patient)return null;
  const evidence=transcriptEvidence(raw,entry.name,Boolean(forcedPatient(entry.fileId)),preferences.professionalName);
  if(!evidence.valid){entry.status='review';entry.reason=evidence.reason;return null}
  const resolved=resolveTranscriptAppointment(entry,appointments,records);
  if(resolved.review){entry.status='review';entry.reason=resolved.review;return null}
  const appointment=applyTranscriptAttendance(resolved.appointment,entry,nowISO());
  const appointmentChanged=appointment!==resolved.appointment;
  const sameSource=records.find(r=>r.source?.fileId===entry.fileId||r.id==='gmrec_'+entry.fileId);
  const linked=records.filter(r=>strictRecordMatch(r,appointment)&&isSubstantiveRecord(r));
  const legacy=records.filter(r=>r.patientId===patient.id&&r.date===entry.meetingDate&&!r.appointmentId&&!r.clinicalSessionId&&!isPlaceholderRecord(r)&&(!r.time||r.time===appointment.time));
  if((sameSource&&!strictRecordMatch(sameSource,appointment))||linked.length>1||(!linked.length&&legacy.length)){entry.status='review';entry.reason='Prontuário anterior com vínculo ambíguo; preservar e revisar.';return{appointment,record:null,appointmentChanged,recordChanged:false}}
  if(linked.some(r=>r.source?.type==='google-meet-gemini'&&r.source.fileId&&r.source.fileId!==entry.fileId)){entry.status='review';entry.reason='Sessão já possui prontuário de outra fonte Gemini; revisar sem sobrescrever.';return{appointment:resolved.appointment,record:null,appointmentChanged:false,recordChanged:false}}
  const existing=(sameSource&&isSubstantiveRecord(sameSource)?sameSource:null)||linked.find(isSubstantiveRecord);
  if(sameSource&&!existing&&(sameSource.status==='Finalizado'||(!isPlaceholderRecord(sameSource)&&String(sameSource.text||'').trim()))){entry.status='review';entry.reason='Registro existente preservado; revisão necessária.';return null}
  if(existing){entry.status='covered';entry.recordId=existing.id;entry.appointmentId=appointment.id;return{appointment,record:existing,appointmentChanged,recordChanged:false}}
  const draft=buildClinicalDraft(raw,patient),at=nowISO();
  if(!isSubstantiveRecord({status:'Rascunho IA',text:draft.text})){entry.status='review';entry.reason='Síntese clínica insuficiente; revisão da fonte obrigatória.';return{appointment,record:null,appointmentChanged,recordChanged:false}}
  const record={id:sameSource?.id||'gmrec_'+entry.fileId,patientId:patient.id,appointmentId:appointment.id,clinicalSessionId:appointment.clinicalSessionId||appointment.id,title:draft.title,date:entry.meetingDate,time:entry.rawTime||entry.meetingTime,status:'Rascunho IA',text:draft.text,followup:draft.followup,requiresReview:true,createdAt:at,updatedAt:at,addenda:[],source:{type:'google-meet-gemini',fileId:entry.fileId,url:entry.url||'',title:entry.name||'',sourceModifiedAt:entry.modifiedTime,rawTime:entry.rawTime||entry.meetingTime,version:VERSION,clinicalPromptVersion:PROMPT_VERSION,aiSource:'Google Meet/Gemini'}};
  entry.status='materialized';entry.recordId=record.id;entry.appointmentId=appointment.id;
  return{appointment,record,appointmentChanged,recordChanged:true};
}
function forcedPatient(fileId){const id=catalog.verifiedLinks?.[fileId];return id?activePatients().find(p=>p.id===id)||null:null}
async function applyPrivateScheduleExclusions(rules){
  let removed=0,blocked=0,matched=0;
  for(const rule of arr(rules)){
    if(rule.action!=='remove-invalid-agenda-slot'||rule.weekday!==1||!/^\d{2}:\d{2}$/.test(rule.time||''))continue;
    const names=new Set(arr(rule.patientNames).map(normalizeIdentity).filter(Boolean));
    const patients=arr(data.patients).filter(p=>[p.name,p.preferredName].map(normalizeIdentity).some(n=>names.has(n)));
    if(patients.length!==1){blocked++;continue}
    const patient=patients[0];
    const targets=arr(data.appointments).filter(a=>a.patientId===patient.id&&a.time===rule.time&&/^\d{4}-\d{2}-\d{2}$/.test(a.date||'')&&new Date(a.date+'T12:00:00Z').getUTCDay()===rule.weekday);
    matched+=targets.length;
    for(const a of targets){
      const sessionKey=a.clinicalSessionId||a.id;
      const linked=r=>r.appointmentId===a.id||arr(r.appointmentIds).includes(a.id)||r.clinicalSessionId===sessionKey;
      const clinical=arr(data.records).some(r=>linked(r)||(r.patientId===patient.id&&r.date===a.date&&r.time===a.time));
      const related=['notes','formulations','goals','tasks','materials','documents','payments','consents','communications'].some(s=>arr(data[s]).some(linked));
      const protectedIds=new Set(arr(rule.protectedCalendarEventIds));
      const deterministic=await globalThis.__rmGoogleCalendar?.eventIdFor?.(a.id);
      if(isDurableClinicalValue('appointments',a)||clinical||related||a.sessionStartedAt||a.sessionEndedAt||a.clinicalSessionState==='Encerrada'||a.clinicalSessionState==='Em atendimento'||a.paymentReconciled||a.gemini?.fileId||a.source?.type==='google-meet-gemini'||protectedIds.has(a.calendarEventId)||protectedIds.has(deterministic)){blocked++;continue}
      const at=nowISO(),id='private-invalid-agenda-slot-v1:'+a.id;
      if(!arr(data.settings).some(s=>s.id===id)){
        const backup={id,kind:'private-invalid-agenda-slot-v1',previousAppointment:a,createdAt:at,updatedAt:at};
        await bulkPutEncryptedAtomic([{storeName:'settings',values:[backup]}],runtime.key,{verify:true});
        data.settings=[...arr(data.settings),backup];
      }
      await deleteRecord('appointments',a.id);
      if(await getDecryptedById('appointments',a.id,runtime.key))throw Error('Falha na verificação de exclusão da sessão inválida.');
      data.appointments=arr(data.appointments).filter(row=>row.id!==a.id);
      removed++;
    }
  }
  globalThis.__rmPrivateScheduleExclusionStatus={matched,removed,blocked,at:nowISO()};
  if(removed){document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'private-invalid-agenda-slot-v1',storeName:'appointments',count:removed,at:nowISO(),verified:true}}));window.__rmRender?.()}
  return globalThis.__rmPrivateScheduleExclusionStatus;
}
async function applyPrivateSourceExclusions(){
  if(runtime.integrityBlocked||shouldPauseForConflict())throw Error('Correção bloqueada por integridade/sincronização.');
  const url=new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q',"trashed=false and 'me' in owners and name = 'RM Clinical Source Exclusion v1' and mimeType = 'application/vnd.google-apps.document'");
  url.searchParams.set('fields','files(id),nextPageToken');url.searchParams.set('pageSize','10');
  const response=await gfetch(url);if(!response.ok)throw Error('Não foi possível conferir exclusões privadas.');
  const docs=await response.json();if(docs.nextPageToken||arr(docs.files).length>1)throw Error('Instrução de exclusão privada ambígua.');
  if(!arr(docs.files).length)return;
  const patch=JSON.parse((await exportDoc(docs.files[0].id)).trim());
  if(patch.schema!=='rm-clinical-source-exclusion-v1')throw Error('Instrução de exclusão inválida.');
  await applyPrivateScheduleExclusions(patch.scheduleExclusions);
  for(const spec of arr(patch.exclusions)){
    if(spec.action!=='revoke-nonclinical-draft'||!spec.fileId||!spec.date||!spec.time)continue;
    const key=exclusionKey(spec.fileId),prior=arr(data.settings).find(s=>s.id===key);
    const found=arr(data.records).filter(r=>r.source?.fileId===spec.fileId||r.id==='gmrec_'+spec.fileId);
    const linked=arr(data.appointments).filter(a=>a.gemini?.fileId===spec.fileId||a.source?.fileId===spec.fileId||a.id==='gmappt_'+spec.fileId);
    if(found.length>1||linked.length>1)throw Error('Exclusão requer revisão: vínculo não único.');
    const record=found[0],appt=linked[0];
    if(isDurableClinicalValue('records',record)||isDurableClinicalValue('appointments',appt)){upsertItem({fileId:spec.fileId,status:'review',reason:'Exclusão antiga bloqueada: registro clínico consolidado preservado.'});continue;}
    if(record&&(record.status!=='Rascunho IA'||record.source?.type!=='google-meet-gemini'||record.date!==spec.date))throw Error('Exclusão bloqueada: registro não é rascunho Gemini da data confirmada.');
    if(appt&&(appt.date!==spec.date||appt.time!==spec.time||appt.sessionStartedAt||appt.sessionEndedAt||appt.clinicalSessionState==='Encerrada'||appt.clinicalSessionState==='Em atendimento'))throw Error('Exclusão bloqueada: sessão real ou data/horário divergente.');
    if(record&&appt&&(record.appointmentId!==appt.id||record.patientId!==appt.patientId))throw Error('Exclusão bloqueada: vínculo clínico divergente.');
    if(appt&&arr(data.records).some(r=>r.id!==record?.id&&(r.appointmentId===appt.id||r.clinicalSessionId===(appt.clinicalSessionId||appt.id))))throw Error('Exclusão bloqueada: outro prontuário vinculado.');
    const at=nowISO(),backup=prior||{id:key,kind:'gemini-source-exclusion-v1',sourceFileId:spec.fileId,date:spec.date,time:spec.time,reason:String(spec.reason||''),previousRecord:record||null,previousAppointment:appt||null,createdAt:at,updatedAt:at};
    if(!prior){await bulkPutEncryptedAtomic([{storeName:'settings',values:[backup]}],runtime.key,{verify:true});data.settings=[...arr(data.settings),backup]}
    if(appt){
      if(appt.id==='gmappt_'+spec.fileId&&appt.source?.type==='google-meet-gemini'){
        if(arr(data.payments).some(p=>p.appointmentId===appt.id||arr(p.appointmentIds).includes(appt.id)))throw Error('Exclusão bloqueada: sessão possui pagamento vinculado.');
        await deleteRecord('appointments',appt.id);if(await getDecryptedById('appointments',appt.id,runtime.key))throw Error('Falha na remoção da sessão artificial.');data.appointments=arr(data.appointments).filter(a=>a.id!==appt.id);
      }else{
        const restored={...appt,status:'Confirmada',attendanceStatus:'',updatedAt:at};delete restored.gemini;
        await bulkPutEncryptedAtomic([{storeName:'appointments',values:[restored]}],runtime.key,{verify:true});data.appointments=arr(data.appointments).map(a=>a.id===restored.id?restored:a);
      }
    }
    if(record){await deleteRecord('records',record.id);if(await getDecryptedById('records',record.id,runtime.key))throw Error('Falha na remoção do rascunho.');data.records=arr(data.records).filter(r=>r.id!==record.id)}
    delete catalog.manualLinks[spec.fileId];if(catalog.verifiedLinks)delete catalog.verifiedLinks[spec.fileId];
    upsertItem({fileId:spec.fileId,status:'excluded',patientId:'',recordId:'',appointmentId:'',reason:'Fonte não clínica excluída por confirmação profissional.'});
    await saveCatalog();
    if(record||appt){document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'gemini-source-exclusion-v1',at,verified:true}}));window.__rmRender?.()}
  }
}

let isolatedClinicalPatients=new Set();
function shouldPauseForConflict(){return syncState==='conflict'}
function patientIsIsolated(id){return isolatedClinicalPatients.has(id)}
function scheduleReconcile(reason,delay=700){setTimeout(()=>void reconcileGemini({quiet:true,reason}),delay)}

export async function reconcileGemini({quiet=true,force=false,reason='automatic',auditOnly=false}={}){
  // The settings screen is the explicit recovery console. Background jobs must not compete with the owner's command here.
  if(quiet&&!force&&runtime.route==='settings')return false;
  if(scanning){if(!quiet&&force){pendingManual={quiet:false,force:true,reason,auditOnly};manualReport='Busca solicitada: aguardando a conferência atual.';decorateAll();toast(manualReport,'info');}return false}if(runtime.locked||!runtime.key||!runtime.dataReady||globalThis.__rmSyncApplying){if(!quiet){manualReport='Cofre ou sincronização em preparação. Tente após a conclusão.';decorateAll();toast(manualReport,'info');}return false}
  if(shouldPauseForConflict()){emit('paused','Recuperação bloqueada por conflito de sincronização. Os registros existentes foram preservados.');if(!quiet){manualReport=scanMessage;toast(scanMessage,'error');}decorateAll();return false}
  if(!navigator.onLine){emit('paused','Sem conexão; rascunhos já locais permanecem preservados.');if(!quiet){manualReport=scanMessage;toast(scanMessage,'error');}decorateAll();return false}
  if(!force&&Date.now()-lastRunAt<MIN_RETRY_MS)return false;
  const manual=auditOnly||(force&&['comando manual','identidade confirmada'].includes(reason));
  if(!quiet&&manual){manualSequence++;manualReport='Busca histórica solicitada. Verificando fontes…';}
  scanning=true;scanMessage='Verificando permissões do Gmail e Drive…';decorateAll();
  await loadToken();
  if(!tokenValid()){
    finishScan();
    emit('disconnected','Renove o Google Workspace para autorizar o Drive.');if(!quiet){manualReport=scanMessage;toast(scanMessage,'error');}decorateAll();
    document.dispatchEvent(new CustomEvent('rm:workspace-auto-renew-request',{detail:{reason:'gemini-reconcile-v270'}}));
    return false;
  }
  if(!tokenScope.split(/\s+/).includes(GMAIL_READ_SCOPE)){finishScan();emit('paused','Autorize a leitura do Gmail em Renovar Google Workspace. Nenhum prontuário foi alterado.');if(!quiet){manualReport=scanMessage;toast('Autorize a leitura do Gmail em Renovar Google Workspace.','error');}decorateAll();return false}
  lastRunAt=Date.now();emit('scanning','Consultando e-mails autenticados e documentos do Gemini…');decorateAll();
  const catalogBefore=clone(catalog);
  try{
    // Recovery must not execute source-exclusion cleanup before scanning authenticated mail.
    const files=await receiptDocuments({historical:manual,auditOnly});catalog.filesSeen=Object.keys(catalog.mailReceipts||{}).length;
    if(manual&&!catalog.filesSeen){const d=catalog.receiptDiagnostics||{};throw Error(`Nenhuma fonte autenticada: Gmail encontrou ${d.matched||0} mensagens; ${d.rejected||0} não passaram na validação e ${d.readFailures||0} não puderam ser lidas. Confira a conta e as permissões. Isto não comprova ausência de sessões.`);}
    const identityRebuild=catalog.identityRuleVersion!==IDENTITY_RULE_VERSION;
    if(identityRebuild)catalog.aliases={};
    const candidates=files.filter(file=>{const previous=itemById(file.id);return !excluded(file.id)&&(manual?(identityRebuild||force||!previous||previous.modifiedTime!==file.modifiedTime||['review','write_failed','ready'].includes(previous.status)):true)});
    const fetched=await mapLimit(candidates,CONCURRENCY,async file=>{const meeting=meetingInfo(file);if(!meeting)return{file,meeting:null,raw:''};try{return{file,meeting,raw:await exportDoc(file.id)}}catch{return{file,meeting,raw:'',readFailed:true}}});
    catalog.aliases=learnAliasesFromDocuments({raws:fetched.map(item=>item.raw).filter(Boolean),patients:activePatients(),professionalName:preferences.professionalName,existingAliases:catalog.aliases});
    catalog.identityRuleVersion=IDENTITY_RULE_VERSION;

    const appointments=[...arr(data.appointments)],records=[...arr(data.records)],appointmentWrites=new Map(),recordWrites=new Map(),identified=[],auditRows=[];
    for(const item of fetched){
      if(!item.meeting){upsertItem({fileId:item.file.id,name:item.file.name,url:item.file.webViewLink||'',modifiedTime:item.file.modifiedTime||'',status:'review',reason:'Data/hora não identificada no título.',version:VERSION});continue}
      if(item.readFailed){upsertItem({fileId:item.file.id,name:item.file.name,meetingDate:item.meeting.date,meetingTime:item.meeting.time,status:'write_failed',reason:'Fonte indisponível; tentativa futura necessária.'});continue}
      const forced=forcedPatient(item.file.id);
      const evidence=transcriptEvidence(item.raw,item.file.name,Boolean(forced),preferences.professionalName);
      const match=!evidence.valid?{patient:null,reason:evidence.reason}:forced?{patient:forced,evidence:'associação clínica confirmada manualmente'}:resolveClinicalIdentity({body:evidence.body,labels:evidence.labels,patients:activePatients(),professionalName:evidence.professionalLabel||preferences.professionalName,learnedAliases:catalog.verifiedAliases||{}});
      if(!match.patient){const linked=Boolean(recordByFileId(item.file.id))||appointments.some(a=>a.gemini?.fileId===item.file.id||a.source?.fileId===item.file.id||a.id==='gmappt_'+item.file.id);const unnamed=evidence.valid&&match.noKnownName===true&&!linked;upsertItem({fileId:item.file.id,name:item.file.name,url:item.file.webViewLink||'',modifiedTime:item.file.modifiedTime||'',meetingDate:item.meeting.date,meetingTime:item.meeting.time,rawTime:item.meeting.rawTime||item.meeting.time,patientId:'',status:unnamed?'ignored':!evidence.valid&&/Transcrição não localizada/.test(evidence.reason)?'ready':'review',reason:unnamed?'Fonte sem paciente identificável; retirada da fila de geração, original preservado.':match.reason||'Paciente não identificado com segurança.',version:VERSION});continue}
      const entry={fileId:item.file.id,name:item.file.name,url:item.file.webViewLink||`https://docs.google.com/document/d/${item.file.id}`,modifiedTime:item.file.modifiedTime||'',patientId:match.patient.id,meetingDate:item.meeting.date,meetingTime:item.meeting.time,rawTime:item.meeting.rawTime||item.meeting.time,status:'ready',reason:match.evidence||'',version:VERSION};
      entry.durationSeconds=transcriptSeconds(item.raw);if(patientIsIsolated(entry.patientId)){upsertItem({...entry,status:'review',reason:'Paciente com divergência clínica isolada; prontuário anterior preservado.'});continue;}identified.push({entry,raw:item.raw});
    }
    const byId=new Map(identified.map(x=>[x.entry.fileId,x.raw]));
    for(const group of groupTranscriptFragments(identified.map(x=>x.entry))){
      const entry=group[0],raw=byId.get(entry.fileId),ids=group.map(x=>x.fileId);
      const related=records.filter(r=>ids.some(id=>r.source?.fileId===id||arr(r.source?.fileIds).includes(id)||r.id==='gmrec_'+id));
      const distinctAppointments=appointments.filter(a=>ids.some(id=>a.gemini?.fileId===id||arr(a.gemini?.fileIds).includes(id)||a.id==='gmappt_'+id));
      if(related.some(r=>r.patientId!==entry.patientId)||distinctAppointments.some(a=>a.patientId!==entry.patientId)||related.length>1||distinctAppointments.length>1){
        for(const part of group)upsertItem({...part,status:'review',reason:'Fragmentos com vínculos divergentes; revisão obrigatória.'});continue;
      }
      // When a later fragment already owns the session, never manufacture a second appointment.
      if(group.length>1&&((related.length&&related[0].source?.fileId!==entry.fileId)||(distinctAppointments.length&&distinctAppointments[0].gemini?.fileId!==entry.fileId))){
        for(const part of group)upsertItem({...part,status:'review',reason:'Fragmento vinculado anteriormente; consolidar em revisão profissional.'});continue;
      }
      const prepared=prepareMaterialization(entry,raw,appointments,records);
      if(!prepared){upsertItem(entry);continue}
      if(auditOnly&&prepared.recordChanged)auditRows.push({patient:patientById(entry.patientId)?.name||'Paciente',date:entry.meetingDate,time:entry.rawTime||entry.meetingTime,count:group.length});
      if(group.length>1&&prepared.recordChanged){
        const drafts=group.map(part=>buildClinicalDraft(byId.get(part.fileId),patientById(entry.patientId)));
        prepared.record={...prepared.record,text:drafts.map((draft,i)=>'Segmento '+(i+1)+' — '+(group[i].rawTime||group[i].meetingTime)+'\n'+draft.text).join('\n\n'),followup:[...new Set(drafts.map(d=>d.followup).filter(Boolean))].join('\n'),source:{...prepared.record.source,fileIds:ids,fragmentCount:group.length}};
      }
      if(group.length>1&&prepared.appointment){
        const ap=prepared.appointment;
        if(!ids.every(id=>arr(ap.gemini?.fileIds).includes(id))){
          prepared.appointment={...ap,gemini:{...ap.gemini,fileIds:ids},updatedAt:nowISO()};prepared.appointmentChanged=true;
        }
      }
      if(group.length>1&&prepared.record&&!prepared.recordChanged&&!ids.every(id=>id===prepared.record.source?.fileId||arr(prepared.record.source?.fileIds).includes(id))){
        entry.status='review';entry.reason='Prontuário preservado; conferir fragmentos adicionais e registrar adendo se necessário.';
      }
      for(const part of group.slice(1))upsertItem({...part,canonicalFileId:entry.fileId,appointmentId:prepared.appointment?.id,recordId:prepared.record?.id,status:entry.status==='review'?'review':'fragment',reason:entry.reason});

      if(prepared.appointmentChanged){appointmentWrites.set(prepared.appointment.id,prepared.appointment);const index=appointments.findIndex(current=>current.id===prepared.appointment.id);if(index>=0)appointments[index]=prepared.appointment;else appointments.push(prepared.appointment)}
      if(prepared.recordChanged){recordWrites.set(prepared.record.id,prepared.record);const index=records.findIndex(current=>current.id===prepared.record.id);if(index>=0)records[index]=prepared.record;else records.push(prepared.record)}
      upsertItem(entry);
    }
    for(const file of files){if(candidates.some(candidate=>candidate.id===file.id))continue;const previous=itemById(file.id);if(previous)upsertItem({...previous,name:file.name,url:file.webViewLink||previous.url||'',modifiedTime:file.modifiedTime||previous.modifiedTime||''})}

    if(auditOnly){
      const pendingReview=arr(catalog.items).filter(i=>i.status==='review'||i.status==='ready'||i.status==='write_failed').length;
      catalog=catalogBefore;
      modal('Prontuários ausentes — auditoria privada',`<p class="muted">Somente sessões identificadas sem prontuário substancial e com vínculo seguro. Nenhum registro foi alterado. ${pendingReview} fonte(s) precisam de revisão separada.</p>${auditRows.length?auditRows.map(r=>`<div class="gemini-queue-row"><strong>${esc(r.patient)}</strong><span>${esc(r.date.split('-').reverse().join('/'))} · ${esc(r.time)} · ${r.count} fonte(s)</span></div>`).join(''):'<div class="notice">Nenhuma ausência confirmada nesta varredura.</div>'}`,`<button class="btn secondary" data-action="close-modal">Fechar</button>`,true);return true;
    }
    let savedAppointments=0,savedRecords=0,failedGroups=0;
    const groupsByAppointment=new Map();
    function groupFor(id){if(!groupsByAppointment.has(id))groupsByAppointment.set(id,{appointments:[],records:[]});return groupsByAppointment.get(id);}
    for(const a of appointmentWrites.values())groupFor(a.id).appointments.push(a);
    for(const r of recordWrites.values())groupFor(r.appointmentId||r.id).records.push(r);
    const scanKey=runtime.key;
    function mergeVerified(store,values){const current=[...arr(data[store])];for(const value of values){const i=current.findIndex(x=>x.id===value.id);if(i>=0)current[i]=value;else current.push(value);}data[store]=current;}
    for(const [sessionId,group] of groupsByAppointment){
      const values=[...group.appointments,...group.records];
      const batches=Object.entries(group).filter(([,v])=>v.length).map(([storeName,values])=>({storeName,values}));
      try{
        if(runtime.locked||runtime.integrityBlocked||runtime.key!==scanKey||!runtime.dataReady||globalThis.__rmSyncApplying||shouldPauseForConflict()||values.some(v=>patientIsIsolated(v.patientId)))throw Error('Cofre ou sessão em conflito; recuperação individual suspensa.');
        // A unique source/session is atomic; one conflicting group must not cancel unrelated patients.
        const prior=globalThis.__rmSyncApplying;globalThis.__rmSyncApplying=true;
        try{await bulkPutEncryptedAtomic(batches,scanKey,{verify:true,preserveExistingRecords:true});}finally{globalThis.__rmSyncApplying=prior;}
        mergeVerified('appointments',group.appointments);mergeVerified('records',group.records);
        savedAppointments+=group.appointments.length;savedRecords+=group.records.length;
      }catch(error){
        failedGroups++;
        const ids=new Set(values.flatMap(v=>[v.id,v.gemini?.fileId,v.source?.fileId,...arr(v.gemini?.fileIds),...arr(v.source?.fileIds)]).filter(Boolean));
        for(const item of arr(catalog.items))if(item.appointmentId===sessionId||ids.has(item.fileId)||ids.has(item.recordId))upsertItem({...item,status:'write_failed',reason:'Gravação individual não confirmada: '+String(error?.message||'conflito de persistência')});
      }
    }
    if(savedAppointments||savedRecords){
      document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{storeName:'records',kind:'gemini-materialize-v270',at:nowISO(),appointments:savedAppointments,records:savedRecords,verified:true}}));
      window.__rmRender?.();
    }

    catalog.lastScanAt=nowISO();catalog.lastError=failedGroups?`${failedGroups} grupo(s) não gravado(s) ou não verificado(s); outras sessões foram processadas separadamente.`:'';await saveCatalog();emit(failedGroups?'error':'connected',`${files.length} arquivo(s) catalogado(s); ${candidates.length} processado(s); ${savedRecords} prontuário(s) com gravação verificada. ${catalog.lastError}`);decorateAll();if(!quiet){const unresolved=arr(catalog.items).filter(i=>['review','ready','write_failed'].includes(i.status)).length;manualReport=`Busca histórica concluída: ${catalog.receiptDiagnostics?.matched||0} mensagens encontradas; ${catalog.filesSeen} fontes autenticadas; ${savedAppointments} sessões atualizadas; ${savedRecords} prontuários novos gravados e relidos; ${failedGroups} falhas de gravação; ${unresolved} pendências. Sincronização remota ainda não confirmada.`;decorateAll();modal('Recuperação de prontuários pelo Gmail',`<p>Mensagens encontradas: ${catalog.receiptDiagnostics?.matched||0}. Fontes Gmail autenticadas: ${catalog.filesSeen}. Documentos consultados: ${candidates.length}. Mensagens rejeitadas ou não lidas: ${(catalog.receiptDiagnostics?.rejected||0)+(catalog.receiptDiagnostics?.readFailures||0)}.</p><p>Sessões atualizadas ou recuperadas: ${savedAppointments}. Prontuários novos gravados e relidos: ${savedRecords}. Grupos com gravação não confirmada: ${failedGroups}.</p><p>Fontes pendentes de revisão ou leitura: ${unresolved}. Prontuários existentes preservados. Sincronização remota ainda deve ser confirmada.</p>`,`<button class="btn secondary" data-action="close-modal">Fechar</button>${unresolved?'<button class="btn" data-action="gemini-review-hub-v270">Revisar pendências</button>':''}`,true);}return true;
  }catch(error){
    const message=String(error?.message||error);
    const diagnostics=catalog.receiptDiagnostics;const seen=catalog.filesSeen;catalog=catalogBefore;if(diagnostics){catalog.receiptDiagnostics=diagnostics;catalog.filesSeen=Math.max(Number(catalog.filesSeen)||0,Number(seen)||0);}catalog.lastError=message;catalog.lastScanAt=nowISO();await saveCatalog().catch(()=>{});emit('error',message);if(!quiet){manualReport='Busca interrompida: '+message;toast(message,'error');}return false;
  }finally{finishScan()}
}

function patientItems(){const patient=selectedPatient();return patient?arr(catalog.items).filter(item=>item.patientId===patient.id&&['materialized','covered','ready','review'].includes(item.status)&&!item.canonicalFileId).sort((a,b)=>`${b.meetingDate||''}${b.meetingTime||''}`.localeCompare(`${a.meetingDate||''}${a.meetingTime||''}`)):[]}
function stats(){const items=arr(catalog.items),safe=items.filter(item=>item.patientId&&activePatients().some(p=>p.id===item.patientId)&&!item.canonicalFileId),review=items.filter(item=>['review','ready','write_failed'].includes(item.status)),records=safe.filter(item=>recordByFileId(item.fileId));return{safe,review,records}}
function syncLabel(){if(syncState==='synced')return'Dados ✓';if(syncState==='conflict')return'Dados !';if(syncState==='syncing')return'Dados ↻';return'Dados •'}
function settingsMarkup(){const current=stats(),last=catalog.lastScanAt?new Date(catalog.lastScanAt).toLocaleString('pt-BR'):'Ainda não executado';return`<section id="rm-gemini-clinical" class="card mt-16"><div class="card-title"><div><div class="eyebrow">Integridade clínica · revisão 408</div><h3 class="mb-0">Recuperação de prontuários · Google Meet/Gemini</h3></div><span class="badge">${scanning?'Conferindo':!gmailReady()?'Autorizar Gmail/Drive':catalog.lastError?'Falha — veja abaixo':'Pronto para conferir'}</span></div><p class="muted">Busca histórica desde 01/05/2026, inclusive lixeira. Cria somente rascunhos ausentes; preserva registros existentes.</p><div class="gemini-metrics"><span><strong>${current.safe.length}</strong> sessões identificadas</span><span><strong>${current.records.length}</strong> prontuários vinculados</span><span><strong>${current.review.length}</strong> revisar</span><span><strong>${catalog.filesSeen}</strong> fontes autenticadas</span></div><div class="small muted mt-12">Última conciliação: ${esc(last)} · ${syncLabel()}</div><p role="status" aria-live="polite" class="notice mt-12">${esc(scanning?scanMessage:!gmailReady()?scanMessage||'Autorize a leitura do Gmail e do Drive.':catalog.lastError||scanMessage||'Nenhuma busca concluída nesta abertura.')}</p><p id="rm-gemini-manual-result" role="status" aria-live="polite" data-request="${manualSequence}" class="small muted">${esc(manualReport||"Nenhuma busca manual nesta abertura.")}</p><div class="flex gap-8 wrap mt-16"><button class="btn" data-action="gemini-reconcile-v270" aria-busy="${scanning}">Buscar e recuperar prontuários</button><button class="btn secondary" data-action="gemini-audit-missing-v403" aria-busy="${scanning}">Auditar ausências</button>${current.review.length?'<button class="btn secondary" data-action="gemini-review-hub-v270">Revisar pendências</button>':''}<button class="btn secondary" data-action="workspace-connect">Renovar Google Workspace</button></div></section>`}
function decorateSettings(){if(runtime.locked||runtime.route!=='settings')return;const main=document.getElementById('main-content');if(!main)return;const old=document.getElementById('rm-gemini-clinical'),html=settingsMarkup();if(old?.__rmGeminiMarkup===html)return;const wrap=document.createElement('div');wrap.innerHTML=html;const next=wrap.firstElementChild;next.__rmGeminiMarkup=html;if(old){
const controls=old.lastElementChild,incoming=next.lastElementChild;
// Keep the original controls mounted. Updating aria/status must never interrupt a click.
if(controls?.querySelector('[data-action="gemini-reconcile-v270"]')&&incoming?.querySelector('[data-action="gemini-reconcile-v270"]')){
 for(const button of incoming.querySelectorAll('button[data-action]')){const prior=Array.from(controls.querySelectorAll('button[data-action]')).find(b=>b.dataset.action===button.dataset.action);if(prior){prior.setAttribute('aria-busy',button.getAttribute('aria-busy')||'false');}else controls.appendChild(button.cloneNode(true));}
 for(const button of controls.querySelectorAll('button[data-action]'))if(!Array.from(incoming.querySelectorAll('button[data-action]')).some(b=>b.dataset.action===button.dataset.action))button.remove();
 for(const child of Array.from(old.children))if(child!==controls)child.remove();
 for(const child of Array.from(next.children))if(child!==incoming)old.insertBefore(child,controls);
 old.__rmGeminiMarkup=html;
}else old.replaceWith(next);
}else{const slot=document.getElementById('rm-clinical-central-recovery');if(slot)slot.replaceChildren(next);else main.prepend(next)}}
function decorateRecords(){if(runtime.locked||runtime.route!=='patients'||runtime.patientTab!=='records')return;const patient=selectedPatient();if(!patient)return;const main=document.getElementById('main-content');if(!main)return;let bar=document.getElementById('rm-ai-record-toolbar');if(!bar){bar=document.createElement('div');bar.id='rm-ai-record-toolbar';bar.className='card mb-16';const grid=main.querySelector('.grid');if(grid)grid.insertAdjacentElement('beforebegin',bar);else main.prepend(bar)}const items=patientItems(),missing=items.filter(item=>!recordByFileId(item.fileId)),review=items.some(item=>item.status==='review');bar.innerHTML=`<div class="card-title"><div><div class="eyebrow">Prontuário assistido por IA</div><h3 class="mb-0">${items.length} sessão(ões) do Gemini</h3></div><span class="badge">${scanning?'Conferindo':catalog.lastError?'Falha na conciliação':!tokenValid()?'Reconectar':!catalog.lastScanAt||!items.length?'Sem evidência conciliada':review?'Revisão necessária':missing.length?`${missing.length} pendente(s)`:'Conciliado'}</span></div><p class="small muted">O draft utiliza o resumo Gemini e o prompt clínico ${PROMPT_VERSION}; a gravação é confirmada por read-back antes de aparecer como concluída.</p><div class="flex gap-8 wrap"><button class="btn" data-action="gemini-ai-hub-v270">Gerar/revisar prontuário IA</button><button class="btn secondary" data-action="gemini-reconcile-v270">Buscar e recuperar prontuários</button><button class="btn secondary" data-action="gemini-audit-missing-v403">Auditar prontuários ausentes</button></div>`}
function aiHub(){const items=patientItems();modal('Gerar prontuário por IA',items.length?`<div class="notice"><strong>Prompt ${PROMPT_VERSION}</strong><br>${esc(PROFESSIONAL_PROMPT)}</div><div class="gemini-queue mt-16">${items.map(item=>{const record=recordByFileId(item.fileId);return`<div class="gemini-queue-row"><div><strong>${esc(item.meetingDate?.split('-').reverse().join('/')||'—')} · ${esc(item.meetingTime||'')}</strong><div class="tiny muted">${record?esc(record.status||'Prontuário existente'):'Prontuário pendente'}</div></div><button class="btn ${record?'secondary':''}" data-action="gemini-ai-generate-v270" data-id="${esc(item.fileId)}">${record?'Regenerar rascunho IA':'Gerar prontuário por IA'}</button></div>`}).join('')}</div>`:'<div class="notice">Nenhuma sessão Gemini associada a este paciente. Use Buscar e recuperar prontuários.</div>',`<button class="btn secondary" data-action="close-modal">Fechar</button>`,true)}
function reviewHub(){const review=arr(catalog.items).filter(item=>['review','ready','write_failed'].includes(item.status));modal('Pendências da recuperação Gemini',review.length?`<div class="notice">Cada fonte pendente permanece no catálogo cifrado. Não houve exclusão de prontuários. Confirme identidades somente quando reconhecer a sessão.</div><div class="gemini-queue mt-16">${review.map(item=>`<div class="gemini-queue-row"><div><strong>${esc(item.patientId?patientById(item.patientId)?.preferredName||patientById(item.patientId)?.name||'Paciente identificado':'Identidade pendente')} · ${esc(item.meetingDate?.split('-').reverse().join('/')||'Data não identificada')} · ${esc(item.meetingTime||'')}</strong><div class="tiny muted">${esc(item.reason||'Fonte pendente')}</div>${item.fileId?'<a target="_blank" rel="noopener noreferrer" href="https://docs.google.com/document/d/'+encodeURIComponent(item.fileId)+'/edit">Conferir fonte original</a>':''}</div>${item.status==='review'?'<button class="btn secondary" data-action="gemini-review-link-v270" data-id="'+esc(item.fileId)+'">Associar paciente</button>':'<span class="badge">Repetir recuperação</span>'}</div>`).join('')}</div>`:'<div class="notice">Nenhuma fonte pendente no catálogo local.</div>',`<button class="btn secondary" data-action="close-modal">Fechar</button><button class="btn" data-action="gemini-reconcile-v270">Buscar novamente</button>`,true)}
function reviewLink(fileId){const item=itemById(fileId),patients=activePatients();if(!item)throw new Error('Sessão não localizada.');modal('Associar sessão ao paciente',`<div class="notice warning">Confirme somente se você reconhecer a sessão. A associação fica cifrada no cofre local e poderá ensinar o alias do Meet para sessões futuras.</div><div class="field mt-16"><label>Paciente</label><select id="rm-gemini-review-patient" class="select"><option value="">Selecione</option>${patients.map(patient=>`<option value="${esc(patient.id)}">${esc(patient.preferredName||patient.name||'Paciente')}</option>`).join('')}</select></div><input id="rm-gemini-review-file" type="hidden" value="${esc(fileId)}">`,`<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn" data-action="gemini-review-save-v270">Salvar associação</button>`,true)}
async function saveReviewLink(){const fileId=String(document.getElementById('rm-gemini-review-file')?.value||''),patientId=String(document.getElementById('rm-gemini-review-patient')?.value||'');if(!fileId||!patientId||!patientById(patientId))throw new Error('Selecione um paciente válido.');await loadToken();if(!tokenValid())throw new Error('Renove o Google Workspace.');const raw=await exportDoc(fileId),evidence=transcriptEvidence(raw,'',true,preferences.professionalName),labels=(evidence.labels||[]).filter(label=>label!==evidence.professionalLabel);catalog.manualLinks={...(catalog.manualLinks||{}),[fileId]:patientId};catalog.verifiedLinks={...(catalog.verifiedLinks||{}),[fileId]:patientId};if(labels.length===1)catalog.verifiedAliases={...(catalog.verifiedAliases||{}),[labels[0]]:patientId};await saveCatalog();closeModal();await reconcileGemini({quiet:false,force:true,reason:'identidade confirmada'})}
async function regenerate(fileId){if(shouldPauseForConflict())throw new Error('Resolva o conflito real de Dados antes de gerar novo rascunho.');const item=itemById(fileId);if(item?.canonicalFileId||item?.status==='review')throw Error('Use a conciliação de sessões para preservar o vínculo canônico.');if(item?.durationSeconds&&item.durationSeconds<2400){await reconcileGemini({quiet:false,force:true,reason:'comando manual'});return}if(!item?.patientId)throw new Error('Sessão Gemini não localizada.');if(patientIsIsolated(item.patientId))throw Error('Paciente com divergência clínica isolada; versão existente preservada.');const existing=recordByFileId(fileId);if(existing)throw new Error('Já existe prontuário para esta fonte. Use a revisão do registro existente.');if(excluded(fileId))throw new Error('Fonte não clínica excluída.');await loadToken();if(!tokenValid())throw new Error('Renove o Google Workspace.');const raw=await exportDoc(fileId),prepared=prepareMaterialization({...item},raw,[...arr(data.appointments)],[...arr(data.records)],{force:true}),batches=[];if(!prepared||(!prepared.recordChanged&&!prepared.appointmentChanged))throw new Error('Fonte clínica não confirmada, vínculo ambíguo ou prontuário já existente.');if(prepared.appointmentChanged)batches.push({storeName:'appointments',values:[prepared.appointment]});if(prepared.recordChanged)batches.push({storeName:'records',values:[prepared.record]});const previous=globalThis.__rmSyncApplying;globalThis.__rmSyncApplying=true;try{await bulkPutEncryptedAtomic(batches,runtime.key,{verify:true,preserveExistingRecords:true})}finally{globalThis.__rmSyncApplying=previous}if(prepared.appointmentChanged){const index=data.appointments.findIndex(current=>current.id===prepared.appointment.id);if(index>=0)data.appointments[index]=prepared.appointment;else data.appointments.push(prepared.appointment)}if(prepared.recordChanged){const index=data.records.findIndex(current=>current.id===prepared.record.id);if(index>=0)data.records[index]=prepared.record;else data.records.push(prepared.record)}document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{storeName:'records',id:prepared.record?.id||'',kind:'gemini-regenerate-v270',at:nowISO(),verified:true}}));closeModal();runtime.patientTab='records';window.__rmRender?.();toast('Rascunho IA gravado e verificado. Revise antes de finalizar.','success')}
function decorateRecoveryHome(){const main=document.getElementById('main-content');if(!main)return;const old=document.getElementById('rm-recovery-home-v407');if(runtime.locked||!runtime.dataReady||runtime.route!=='today'){old?.remove();return}if(old){const b=old.querySelector('button');if(b)b.setAttribute('aria-busy',String(scanning));return}const panel=document.createElement('section');panel.id='rm-recovery-home-v407';panel.className='card mb-16';panel.innerHTML='<div class="eyebrow">Integridade clínica</div><h3>Recuperação inteligente de prontuários</h3><p class="muted">Pesquisa o Gmail desde maio de 2026, inclusive lixeira. Recupera sessões comprovadas e cria somente rascunhos ausentes.</p><button class="btn" data-action="gemini-reconcile-v270">Buscar e recuperar prontuários</button>';main.prepend(panel)}
function decorateAll(){decorateSettings();decorateRecords();decorateRecoveryHome()}
async function activate(){await Promise.all([loadCatalog(),loadToken()]);emit(tokenValid()?'connected':'disconnected',tokenValid()?'Google Meet/Gemini pronto.':'Google Workspace precisa ser renovado.');decorateAll();clearInterval(timer);timer=setInterval(()=>{if(!document.hidden&&navigator.onLine&&!shouldPauseForConflict()&&Date.now()-lastRunAt>=POLL_MS)void reconcileGemini({quiet:true,reason:'poll'})},POLL_MS);if(navigator.onLine&&!shouldPauseForConflict())scheduleReconcile('abertura da plataforma',10000)}

document.addEventListener('rm:data-ready',()=>void activate());
document.addEventListener('rm:rendered',()=>setTimeout(decorateAll,0));
document.addEventListener('rm:google-workspace-authorized',()=>setTimeout(()=>void(async()=>{await loadToken();scheduleReconcile('Workspace autorizado',250)})(),120));
document.addEventListener('rm:workspace-auto-renew',event=>{if(event.detail?.status==='renewed')setTimeout(()=>void(async()=>{await loadToken();scheduleReconcile('Workspace renovado',200)})(),80)});
document.addEventListener('rm:sync-status',event=>{const previous=syncState;const next=event.detail?.status;if(next==='conflict'){if(event.detail?.partialConflict===true&&event.detail?.clinicalScopeKnown===true){isolatedClinicalPatients=new Set(event.detail.blockedPatientIds||[]);syncState='isolated-conflict';}else if(event.detail?.financialOnly===true){isolatedClinicalPatients=new Set();syncState='financial-conflict';}else syncState='conflict';}else if(next==='synced'){isolatedClinicalPatients=new Set();syncState=next;}else if(next!=='syncing'||!['conflict','isolated-conflict'].includes(syncState)){syncState=next||syncState;}if(syncState==='conflict')emit('paused','Gemini pausado: resolva o conflito real de Dados.');else if((previous==='conflict'||previous==='isolated-conflict')&&syncState!=='conflict')scheduleReconcile('conflito resolvido',500);decorateAll()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&navigator.onLine&&!shouldPauseForConflict()&&Date.now()-lastRunAt>=POLL_MS)void reconcileGemini({quiet:true,reason:'retorno à aba'})});
window.addEventListener('online',()=>{if(!shouldPauseForConflict())scheduleReconcile('conexão restabelecida',450)});
window.addEventListener('click',event=>{const element=event.target.closest?.('[data-action]');if(!element)return;const action=element.dataset.action;if(!['gemini-reconcile-v270','gemini-ai-hub-v270','gemini-ai-generate-v270','gemini-review-hub-v270','gemini-review-link-v270','gemini-review-save-v270','gemini-audit-missing-v403'].includes(action))return;event.preventDefault();event.stopImmediatePropagation();if(action==='gemini-audit-missing-v403'){if(event.isTrusted)void reconcileGemini({quiet:false,force:true,auditOnly:true,reason:'auditoria privada'});return}if(action==='gemini-reconcile-v270'){if(!event.isTrusted)return;manualReport='Comando recebido. Verificando disponibilidade do cofre…';decorateAll();void reconcileGemini({quiet:false,force:true,reason:'comando manual'}).catch(error=>{manualReport='Busca interrompida: '+String(error?.message||error);decorateAll();toast(manualReport,'error')});return}if(action==='gemini-ai-hub-v270'){runtime.patientTab='records';window.__rmRender?.();setTimeout(aiHub,80);return}if(action==='gemini-ai-generate-v270'){void regenerate(element.dataset.id).catch(error=>toast(error.message||'Não foi possível gerar o prontuário.','error'));return}if(action==='gemini-review-hub-v270'){reviewHub();return}if(action==='gemini-review-link-v270'){try{reviewLink(element.dataset.id)}catch(error){toast(error.message||'Não foi possível abrir a revisão.','error')}return}if(action==='gemini-review-save-v270')void saveReviewLink().catch(error=>toast(error.message||'Não foi possível salvar a associação.','error'))},true);
