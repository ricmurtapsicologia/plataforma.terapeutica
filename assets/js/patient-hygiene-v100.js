import {data,runtime,nowISO} from './state.js';
import {bulkPutEncryptedAtomic,deleteRecord,getDecryptedById,isRetiredSyntheticPatient} from './database.js';
import {loadWorkspaceAuthorization,DRIVE_READONLY_SCOPE} from './google-workspace-token-v260.js';
import {normalizeIdentity,parseCsv} from './clinical-intake-core-v310.mjs';

const VERSION='1.1.5';
const MANIFEST_NAME='RM_PATIENT_DATA_REPAIR_V2';
const APPLIED_KEY='rm.patient.data.repair.v2.applied';
const LINK_STORES=['appointments','records','notes','formulations','goals','tasks','materials','documents','payments','consents','communications'];
const FIELD_DENY=new Set(['id','createdAt','updatedAt','status']);
const arr=v=>Array.isArray(v)?v.filter(Boolean):[];
let running=false,timer=null,rerun=false;

function norm(v=''){return normalizeIdentity(String(v||''))}
function digits(v=''){return String(v||'').replace(/\D/g,'')}
function linkedCount(patientId){return LINK_STORES.reduce((sum,store)=>sum+arr(data[store]).filter(row=>row?.patientId===patientId).length,0)}
function upsertLocal(store,row){const list=data[store]||(data[store]=[]),i=list.findIndex(x=>x?.id===row.id);if(i>=0)list[i]=row;else list.push(row)}
function minuteOf(value=''){const m=String(value||'').match(/^(\d{1,2}):(\d{2})/);return m?Number(m[1])*60+Number(m[2]):null}
function meetingIso(date,time='00:00'){return`${date}T${time}:00-03:00`}

function patientCandidates(spec){
  const patients=arr(data.patients).filter(p=>p?.id&&p.status!=='Profissional'),type=String(spec?.type||''),value=String(spec?.value||'').trim();
  if(!value)return[];
  if(type==='id')return patients.filter(p=>p.id===value);
  if(type==='code')return patients.filter(p=>String(p.code||'').trim()===value);
  if(type==='exactName'){const wanted=norm(value);return patients.filter(p=>norm(p.name)===wanted||norm(p.preferredName)===wanted)}
  if(type==='uniqueFirstName'){const wanted=norm(value).split(' ')[0];return patients.filter(p=>norm(p.name||p.preferredName).split(' ')[0]===wanted)}
  return[];
}
function resolvePatient(spec){const matches=patientCandidates(spec);return matches.length===1?matches[0]:null}
function appointmentFor(patientId,date,time=''){
  const candidates=arr(data.appointments).filter(a=>a?.patientId===patientId&&a?.date===date&&a?.status!=='Cancelada'&&a?.attendanceStatus!=='Desmarcou');
  if(!candidates.length)return null;
  const exact=candidates.find(a=>String(a.time||'').slice(0,5)===String(time||'').slice(0,5));if(exact)return exact;
  if(candidates.length===1)return candidates[0];
  const target=minuteOf(time);if(target===null)return[...candidates].sort((a,b)=>String(a.time||'').localeCompare(String(b.time||'')))[0]||null;
  return[...candidates].map(a=>({a,d:Math.abs((minuteOf(a.time)??target)-target)})).sort((x,y)=>x.d-y.d)[0]?.a||null;
}

async function mergePatients(op){
  const primary=resolvePatient(op?.primaryMatch),secondary=resolvePatient(op?.secondaryMatch);
  if(!primary||!secondary||primary.id===secondary.id)return 0;
  const batches=[];
  for(const store of LINK_STORES){
    const changed=arr(data[store]).filter(row=>row?.patientId===secondary.id).map(row=>({...row,patientId:primary.id,updatedAt:nowISO()}));
    if(changed.length)batches.push({storeName:store,values:changed});
  }
  const merged={...primary};
  for(const[key,value]of Object.entries(secondary||{})){
    if(['id','createdAt','updatedAt','status'].includes(key))continue;
    const empty=merged[key]===undefined||merged[key]===null||merged[key]===''||(Array.isArray(merged[key])&&!merged[key].length);
    if(empty&&value!==undefined&&value!==null&&value!=='')merged[key]=value;
  }
  merged.updatedAt=nowISO();merged.mergedDuplicateAt=nowISO();
  batches.push({storeName:'patients',values:[merged]});
  await bulkPutEncryptedAtomic(batches,runtime.key,{verify:true});
  for(const batch of batches)for(const row of batch.values)upsertLocal(batch.storeName,row);
  await deleteRecord('patients',secondary.id);
  data.patients=arr(data.patients).filter(p=>p?.id!==secondary.id);
  if(runtime.selectedPatientId===secondary.id)runtime.selectedPatientId=primary.id;
  return 1;
}

async function updatePatientFields(op){
  const patient=resolvePatient(op?.patientMatch);if(!patient||!op?.fields||typeof op.fields!=='object')return 0;
  const next={...patient};let changed=false;
  for(const[key,value]of Object.entries(op.fields)){
    if(FIELD_DENY.has(key))continue;
    if(JSON.stringify(next[key])!==JSON.stringify(value)){next[key]=value;changed=true}
  }
  if(!changed)return 0;
  next.updatedAt=nowISO();
  await bulkPutEncryptedAtomic([{storeName:'patients',values:[next]}],runtime.key,{verify:true});Object.assign(patient,next);return 1;
}

async function setPatientStatus(op){
  const patient=resolvePatient(op?.patientMatch),status=String(op?.status||'').trim();if(!patient||!status)return 0;
  const next={...patient};let changed=next.status!==status;
  next.status=status;
  if(['Inativo','Encerrado','Arquivado'].includes(status)){
    const date=String(op?.effectiveDate||next.inactiveAt||next.careEndedAt||nowISO().slice(0,10)).slice(0,10);
    if(next.inactiveAt!==date){next.inactiveAt=date;changed=true}
    if(next.careEndedAt!==date){next.careEndedAt=date;changed=true}
  }
  if(!changed)return 0;
  next.updatedAt=nowISO();
  await bulkPutEncryptedAtomic([{storeName:'patients',values:[next]}],runtime.key,{verify:true});Object.assign(patient,next);return 1;
}

function looksSyntheticName(value=''){
  const raw=String(value||'').trim();if(!raw||/\s/.test(raw)||raw.length<5||raw.length>28||raw!==raw.toLowerCase())return false;
  const token=norm(raw).replace(/\s/g,'');if(!token)return false;
  const ratio=new Set(token).size/token.length;
  return ratio<=0.50||/(..).*\1/.test(token)||/(.)\1{2,}/.test(token);
}
function syntheticCandidate(patient){
  if(!patient?.id||patient.status==='Profissional')return false;
  if(String(patient.code||'').trim()||digits(patient.cpf)||String(patient.email||'').trim()||digits(patient.phone))return false;
  if(linkedCount(patient.id)>0)return false;
  return looksSyntheticName(patient.name||patient.preferredName||'');
}
async function purgeSyntheticCandidates(){
  const rows=arr(data.patients).filter(syntheticCandidate);if(!rows.length)return 0;
  for(const patient of rows)await deleteRecord('patients',patient.id);
  const ids=new Set(rows.map(p=>p.id));data.patients=arr(data.patients).filter(p=>!ids.has(p.id));
  if(ids.has(runtime.selectedPatientId))runtime.selectedPatientId=null;
  return rows.length;
}
function exactPatientMatches(op){
  const wanted=new Set(arr(op?.names).map(norm).filter(Boolean));
  return arr(data.patients).filter(p=>p?.id&&p.status!=='Profissional'&&wanted.has(norm(p.name||p.preferredName)));
}
function safeExactTarget(patient){
  return patient.status!=='Profissional'&&!String(patient.code||'').trim()&&!digits(patient.cpf)&&!String(patient.email||'').trim()&&!digits(patient.phone);
}
async function eraseVerified(store,row){
  if(runtime.locked||!runtime.key||runtime.integrityBlocked||globalThis.__rmSyncApplying)throw new Error('Cofre indisponível para exclusão verificada.');
  await deleteRecord(store,row.id,{permanent:true});
  if(await getDecryptedById(store,row.id,runtime.key))throw new Error('Exclusão não confirmada na leitura do cofre.');
  data[store]=arr(data[store]).filter(item=>item?.id!==row.id);
}
async function purgeExactPatients(op){
  return purgeConfirmedTargets(exactPatientMatches(op).filter(safeExactTarget));
}
async function purgeRetiredFixtures(){
  const candidates=arr(data.patients).filter(p=>p?.id);
  const checks=await Promise.all(candidates.map(isRetiredSyntheticPatient));
  return purgeConfirmedTargets(candidates.filter((_,i)=>checks[i]));
}
async function purgeConfirmedTargets(targets){
  let removed=0;
  for(const patient of targets){
    for(const store of LINK_STORES){
      for(const row of arr(data[store]).filter(row=>row?.patientId===patient.id&&row.id))await eraseVerified(store,row);
    }
    await eraseVerified('patients',patient);
    if(runtime.selectedPatientId===patient.id)runtime.selectedPatientId=null;
    removed++;
  }
  return removed;
}

async function googleText(auth,url,accept='text/plain'){
  const response=await fetch(url,{headers:{Authorization:`Bearer ${auth.token}`,Accept:accept},cache:'no-store',referrerPolicy:'no-referrer'});
  if(!response.ok)throw new Error(`Google respondeu ${response.status}.`);
  return response.text();
}
async function loadManifest(auth){
  const url=new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q',`name='${MANIFEST_NAME}' and mimeType='application/vnd.google-apps.document' and trashed=false`);
  url.searchParams.set('pageSize','5');url.searchParams.set('orderBy','modifiedTime desc');url.searchParams.set('fields','files(id,name,modifiedTime)');
  const files=JSON.parse(await googleText(auth,url.toString(),'application/json'))?.files||[];const file=files[0];if(!file)return null;
  const raw=await googleText(auth,`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/plain')}`);
  const start=raw.indexOf('{'),end=raw.lastIndexOf('}');if(start<0||end<=start)throw new Error('Manifesto privado inválido.');
  return{file,manifest:JSON.parse(raw.slice(start,end+1))};
}
function legacyIso(value=''){
  const raw=String(value||'').trim();
  const m=raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if(m)return`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}T${String(m[4]||'0').padStart(2,'0')}:${String(m[5]||'0').padStart(2,'0')}:${String(m[6]||'0').padStart(2,'0')}-03:00`;
  return raw;
}
async function importLegacyIntake(op,auth){
  const patient=resolvePatient(op?.patientMatch),spreadsheetId=String(op?.spreadsheetId||''),rowNumber=Number(op?.rowNumber||0);if(!patient||!spreadsheetId||rowNumber<2)return 0;
  const csv=await googleText(auth,`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/export?mimeType=${encodeURIComponent('text/csv')}`,'text/csv');
  const rows=parseCsv(csv);if(rows.length<rowNumber)return 0;const headers=rows[0].map(x=>String(x||'').trim()),values=rows[rowNumber-1]||[];
  if(op?.matchColumn&&op?.matchValue){const i=headers.indexOf(String(op.matchColumn));if(i<0||norm(values[i])!==norm(op.matchValue))return 0}
  const items=headers.map((field,i)=>({field,patientReportedFact:String(values[i]??'').trim()})).filter(x=>x.field&&x.patientReportedFact);
  if(!items.length)return 0;
  const submittedIndex=headers.indexOf(String(op?.submittedAtColumn||headers[0]||'')),rawSubmitted=submittedIndex>=0?String(values[submittedIndex]||'').trim():'',submittedAt=legacyIso(rawSubmitted)||nowISO();
  const id=`legacy_intake_${spreadsheetId.replace(/[^a-zA-Z0-9_-]/g,'').slice(0,28)}_${rowNumber}`;
  const existing=arr(data.notes).find(n=>n?.id===id);if(existing&&existing.patientId===patient.id)return 0;
  const text=['ANAMNESE CLÍNICA — REGISTRO LEGADO',op?.sourceLabel?`Origem: ${String(op.sourceLabel)}`:'','',...items.flatMap(item=>[item.field,item.patientReportedFact,''])].filter((v,i,a)=>v!==''||a[i-1]!=='').join('\n').trim();
  const note={id,patientId:patient.id,kind:'clinicalIntake',title:String(op?.title||'Anamnese — legado'),text,status:'REVIEWED',reviewRequired:false,autonomousDiagnosis:false,originalPreserved:true,source:{type:'google-form-response-legacy',spreadsheetId,rowNumber,submittedAt,sourceSubmittedAt:rawSubmitted},intake:{generatedBy:'legacy-form-backfill-v1',autonomousDiagnosis:false,inferenceGenerated:false,factProvenance:'PATIENT_REPORTED',reviewRequired:false,priorityHumanReview:false,flags:[],sections:[{title:'Anamnese legada',items}]},createdAt:submittedAt,updatedAt:nowISO()};
  await bulkPutEncryptedAtomic([{storeName:'notes',values:[note]}],runtime.key,{verify:true});upsertLocal('notes',note);return 1;
}

async function upsertGeminiSessionRecord(op){
  const patient=resolvePatient(op?.patientMatch),date=String(op?.date||'').slice(0,10),time=String(op?.time||'08:00').slice(0,5),fileId=String(op?.sourceFileId||'').trim(),text=String(op?.text||'').trim();
  if(!patient||!date||!fileId||!text)return 0;
  const sourceModifiedAt=String(op?.sourceModifiedAt||nowISO()),sourceStartedAt=String(op?.sourceStartedAt||meetingIso(date,time)),sourceUrl=String(op?.sourceUrl||'');
  let appointment=appointmentFor(patient.id,date,time),appointmentChanged=false;
  if(!appointment){
    appointment={id:`gmappt_${fileId}`,patientId:patient.id,date,time,duration:Number(op?.duration||50)||50,status:'Realizada',attendanceStatus:'Presente',modality:'On-line',recurrence:'Avulso',note:'Sessão confirmada por agenda e Anotações do Google Meet/Gemini.',createdAt:sourceStartedAt,updatedAt:nowISO(),source:{type:'google-meet-gemini',fileId,url:sourceUrl,sourceModifiedAt},gemini:{fileId,url:sourceUrl,meetingDate:date,meetingTime:time,rawTime:time,sourceModifiedAt}};
    appointmentChanged=true;
  }else{
    const next={...appointment,status:'Realizada',attendanceStatus:'Presente',updatedAt:nowISO(),gemini:{...(appointment.gemini||{}),fileId,url:sourceUrl,meetingDate:date,meetingTime:time,rawTime:time,sourceModifiedAt}};
    if(JSON.stringify(next)!==JSON.stringify(appointment)){appointment=next;appointmentChanged=true}
  }
  const sourceRecord=arr(data.records).find(r=>r?.patientId===patient.id&&(r?.source?.fileId===fileId||r?.id===`gmrec_${fileId}`));
  const sameDay=arr(data.records).filter(r=>r?.patientId===patient.id&&r?.date===date);
  const substantiveSameDay=sameDay.find(r=>String(r?.text||'').trim()&&String(r.text).trim()!=='Não há prontuário.');
  let record=sourceRecord||substantiveSameDay||sameDay[0]||null,recordChanged=false;
  const writes=[];
  if(appointmentChanged)writes.push({storeName:'appointments',values:[appointment]});
  if(!record){
    record={id:`gmrec_${fileId}`,patientId:patient.id,appointmentId:appointment.id,title:String(op?.title||'Evolução de sessão'),date,status:String(op?.status||'Rascunho IA'),text,followup:String(op?.followup||''),requiresReview:true,createdAt:sourceStartedAt,updatedAt:nowISO(),addenda:[],source:{type:'google-meet-gemini',kind:'gemini-meet-notes',fileId,url:sourceUrl,sourceStartedAt,sourceModifiedAt}};
    recordChanged=true;
  }else if(record.status!=='Finalizado'&&(record===sourceRecord||!String(record.text||'').trim()||String(record.text).trim()==='Não há prontuário.')){
    record={...record,patientId:patient.id,appointmentId:appointment.id,title:String(op?.title||record.title||'Evolução de sessão'),date,status:String(op?.status||'Rascunho IA'),text,followup:String(op?.followup||record.followup||''),requiresReview:true,updatedAt:nowISO(),source:{...(record.source||{}),type:'google-meet-gemini',kind:'gemini-meet-notes',fileId,url:sourceUrl,sourceStartedAt,sourceModifiedAt}};
    recordChanged=true;
  }
  if(recordChanged)writes.push({storeName:'records',values:[record]});
  if(!writes.length)return 0;
  await bulkPutEncryptedAtomic(writes,runtime.key,{verify:true});
  if(appointmentChanged)upsertLocal('appointments',appointment);if(recordChanged)upsertLocal('records',record);
  return Number(appointmentChanged)+Number(recordChanged);
}

// Private, source-identified historical encounters; no patient data in the public bundle.
async function reconcileVerifiedMeetSession(op){
  const patient=resolvePatient(op?.patientMatch),fileId=String(op?.sourceFileId||'').trim(),date=String(op?.date||''),time=String(op?.time||''),eventId=String(op?.calendarEventId||''),at=nowISO();
  const report=(reason,changed=0)=>({date,reason,changed});
  if(!patient)return report('patient-not-unique');
  if(!fileId||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{2}:\d{2}$/.test(time)||!String(op?.text||'').trim())return report('invalid-source');
  if(runtime.locked||!runtime.key||runtime.integrityBlocked||globalThis.__rmSyncApplying)return report('vault-unavailable');
  const appts=arr(data.appointments),records=arr(data.records);
  const ids=row=>[row?.source?.fileId,row?.gemini?.fileId].filter(Boolean);
  const bySource=(row,prefix)=>ids(row).includes(fileId)||row?.id===prefix+fileId;
  const sourceAppts=appts.filter(a=>bySource(a,'gmappt_')),sourceRecords=records.filter(r=>bySource(r,'gmrec_'));
  if([...sourceAppts,...sourceRecords].some(row=>row.patientId!==patient.id))return report('source-owner-conflict');
  if(sourceAppts.length>1||sourceRecords.length>1)return report('duplicate-source');
  const sourceRecord=sourceRecords[0];
  const eventMatches=eventId?appts.filter(a=>a.calendarEventId===eventId):[];
  if(eventMatches.length>1||eventMatches.some(a=>a.patientId!==patient.id))return report('calendar-identity-conflict');
  const linked=sourceRecord?.appointmentId?appts.find(a=>a.id===sourceRecord.appointmentId):null;
  if(linked&&(linked.patientId!==patient.id||ids(linked).some(id=>id!==fileId)))return report('record-link-conflict');
  const identified=[sourceAppts[0],eventMatches[0],linked].filter(Boolean);
  if(new Set(identified.map(a=>a.id)).size>1)return report('appointment-identity-conflict');
  const sameDay=appts.filter(a=>a.patientId===patient.id&&a.date===date&&a.status!=='Cancelada'&&a.attendanceStatus!=='Desmarcou');
  if(!identified.length&&sameDay.length>1)return report('ambiguous-date');
  const appointment=identified[0]||sameDay[0]||null;
  if(appointment&&(ids(appointment).some(id=>id!==fileId)||sameDay.some(a=>a.id!==appointment.id)))return report('appointment-source-or-duplicate-conflict');
  if(appointment?.clinicalSessionState==='Em atendimento')return report('active-session');
  const appointmentId=appointment?.id||'gmappt_'+fileId;
  const relevant=records.filter(r=>r.patientId===patient.id&&(r.appointmentId===appointmentId||r.clinicalSessionId===appointment?.clinicalSessionId&&Boolean(appointment?.clinicalSessionId)||r.date===date&&!r.appointmentId&&!r.clinicalSessionId));
  if(relevant.some(r=>ids(r).some(id=>id!==fileId)))return report('record-source-conflict');
  const recordCandidates=[...new Map([sourceRecord,...relevant].filter(Boolean).map(r=>[r.id,r])).values()];
  if(recordCandidates.length>1)return report('ambiguous-record');
  const record=recordCandidates[0]||null,final=record?.status==='Finalizado';
  if(final&&(record.date!==date||record.appointmentId&&record.appointmentId!==appointmentId||op.encounterType==='collateral_family'&&record.encounterType!=='collateral_family'))return report('final-record-review');
  const collateral=op.encounterType==='collateral_family';
  const sourceStartedAt=String(op.sourceStartedAt||meetingIso(date,time)),sourceUrl=String(op.sourceUrl||''),sourceModifiedAt=String(op.sourceModifiedAt||'');
  const source={type:'google-meet-gemini',kind:'gemini-meet-notes',fileId,url:sourceUrl,sourceStartedAt,sourceModifiedAt,transcriptDurationSeconds:Number(op.transcriptDurationSeconds)||null};
  const encounter={encounterType:collateral?'collateral_family':'individual',patientPresent:!collateral,...(collateral?{interlocutor:String(op.interlocutor||'')}:{})};
  const nextAppointment={...(appointment||{id:appointmentId,patientId:patient.id,modality:'On-line',recurrence:'Avulso',duration:Math.round(Number(op.transcriptDurationSeconds||3000)/60),createdAt:sourceStartedAt}),date,time:appointment?.date===date&&appointment?.time?appointment.time:String(op.scheduledTime||time),status:'Realizada',attendanceStatus:collateral?'':'Presente',...encounter,source:{...(appointment?.source||{}),...source},gemini:{...(appointment?.gemini||{}),fileId,url:sourceUrl,meetingDate:date,meetingTime:time,rawTime:time,sourceModifiedAt},...(eventId?{calendarEventId:eventId}:{})};
  const placeholder=!String(record?.text||'').trim()||String(record?.text||'').trim()==='Não há prontuário.'||record?.source?.type==='missing-record-placeholder';
  const manualDraft=record&&!final&&!placeholder&&!bySource(record,'gmrec_');
  const nextRecord=final||manualDraft?null:{...(record||{id:'gmrec_'+fileId,patientId:patient.id,createdAt:sourceStartedAt,addenda:[]}),appointmentId,clinicalSessionId:nextAppointment.clinicalSessionId||appointmentId,date,time,title:String(op.title||'Evolução de sessão'),text:String(op.text),followup:String(op.followup||''),status:'Rascunho IA',requiresReview:true,...encounter,source:{...(record?.source||{}),...source}};
  const changed=(old,next)=>next&&(!old||JSON.stringify(old)!==JSON.stringify(next));
  const aChanged=changed(appointment,nextAppointment),rChanged=changed(record,nextRecord),writes=[];
  if(aChanged)writes.push({storeName:'appointments',values:[{...nextAppointment,updatedAt:at}]});
  if(rChanged)writes.push({storeName:'records',values:[{...nextRecord,updatedAt:at}]});
  if(writes.length){await bulkPutEncryptedAtomic(writes,runtime.key,{verify:true});for(const batch of writes)for(const row of batch.values)upsertLocal(batch.storeName,row)}
  return report(final?'final-preserved':manualDraft?'manual-draft-review':'verified-local',Number(aChanged)+Number(rChanged));
}

async function rectifyFinalMeetRecord(op){
  const patient=resolvePatient(op?.patientMatch),date=String(op?.date||''),fileId=String(op?.sourceFileId||''),correctionId=String(op?.correctionId||''),expected=norm(op?.expectedText||'');
  const report=(reason,changed=0)=>({date,reason,changed});
  if(!patient||!fileId||!correctionId||!expected||!String(op?.text||'').trim())return report('invalid-correction');
  if(runtime.locked||!runtime.key||runtime.integrityBlocked||globalThis.__rmSyncApplying)return report('vault-unavailable');
  const matches=arr(data.records).filter(r=>r.patientId===patient.id&&r.date===date&&r.status==='Finalizado'&&norm(r.text).includes(expected));
  if(matches.length!==1)return report('correction-target-not-unique');
  const r=matches[0],sourceIds=[r.source?.fileId,r.gemini?.fileId].filter(Boolean);
  if(sourceIds.some(id=>id!==fileId))return report('correction-source-conflict');
  if(arr(r.addenda).some(a=>a.id===correctionId))return report('correction-already-present');
  const at=nowISO();
  const ad={id:correctionId,at,reason:String(op.reason||'Retificação de conteúdo'),text:String(op.text),source:{type:'google-meet-gemini',fileId,url:String(op.sourceUrl||'')},kind:'clinical-rectification',requiresReview:true};
  const next={...r,addenda:[...arr(r.addenda),ad],updatedAt:at};
  await bulkPutEncryptedAtomic([{storeName:'records',values:[next]}],runtime.key,{verify:true});
  const check=await getDecryptedById('records',r.id,runtime.key);
  if(!check||check.text!==r.text||!arr(check.addenda).some(a=>a.id===correctionId&&a.text===ad.text))throw Error('Retificação não confirmada no cofre.');
  upsertLocal('records',check);
  return report('correction-added-for-review',1);
}

async function applyManifest(manifest,auth){
  let changed=0;
  for(const op of arr(manifest?.operations)){
    if(op?.type==='mergePatients')changed+=await mergePatients(op);
    else if(op?.type==='updatePatientFields')changed+=await updatePatientFields(op);
    else if(op?.type==='setStatus')changed+=await setPatientStatus(op);
    else if(op?.type==='purgeSyntheticCandidates')changed+=await purgeSyntheticCandidates();
    else if(op?.type==='purgeExactPatients')changed+=await purgeExactPatients(op);
    else if(op?.type==='importLegacyIntake')changed+=await importLegacyIntake(op,auth);
    else if(op?.type==='upsertGeminiSessionRecord')changed+=await upsertGeminiSessionRecord(op);
  }
  return changed;
}

async function forceCurrentIntake(){try{const mod=await import('./clinical-intake-runtime-v310.js');await mod.reconcileClinicalIntakes?.({reason:'patient-hygiene-v100',force:true})}catch(error){console.warn('Reconciliação de anamnese após higiene:',error?.message||error)}}
async function run(){
  if(running){rerun=true;return null}
  if(runtime.locked||!runtime.key||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying)return null;
  running=true;
  const publish=status=>globalThis.__rmPatientHygieneStatus={version:VERSION,at:nowISO(),...status};
  try{
    let changed=0,manifestApplied=false,manifestId='',remaining=0,blocked=0,exactRemoved=0,sessionChanged=0;
    const heuristicCandidates=arr(data.patients).filter(syntheticCandidate).length;
    // Confirmed synthetic fixtures are physically removed even offline or without Workspace OAuth.
    exactRemoved=await purgeRetiredFixtures();
    if(exactRemoved){document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'patient-hygiene-retired-fixtures',count:exactRemoved,at:nowISO()}}));window.__rmRender?.()}
    const auth=await loadWorkspaceAuthorization([DRIVE_READONLY_SCOPE]);
    if(!auth.ok)return publish({changed:exactRemoved,exactRemoved,heuristicCandidates,reason:'workspace-'+auth.reason});
    const loaded=await loadManifest(auth);
    if(!loaded)return publish({changed:exactRemoved,exactRemoved,heuristicCandidates,reason:'manifest-not-found'});
    manifestId=loaded.file.id;
    const marker=`${manifestId}:${loaded.file.modifiedTime||''}`;
    const operations=arr(loaded.manifest?.operations);
    const exact=operations.filter(op=>op?.type==='purgeExactPatients');
    const verified=operations.filter(op=>op?.type==='reconcileVerifiedMeetSession');
    const corrections=operations.filter(op=>op?.type==='rectifyFinalMeetRecord');
    const other=operations.filter(op=>!['purgeExactPatients','reconcileVerifiedMeetSession','rectifyFinalMeetRecord'].includes(op?.type));
    if(localStorage.getItem(APPLIED_KEY)!==marker){
      if(other.length)changed+=await applyManifest({...loaded.manifest,operations:other},auth);
      localStorage.setItem(APPLIED_KEY,marker);
      manifestApplied=true;
    }
    // Exact-name deletion is idempotent and must be checked again after every remote pull.
    // Never replay unrelated repair operations and never auto-delete heuristic candidates.
    for(const op of exact){
      exactRemoved+=await purgeExactPatients(op);
      const matches=exactPatientMatches(op);
      remaining+=matches.length;
      blocked+=matches.filter(p=>!safeExactTarget(p)).length;
    }
    const sessionResults=[];
    for(const op of verified){const result=await reconcileVerifiedMeetSession(op);sessionResults.push(result);sessionChanged+=result.changed}
    for(const op of corrections){const result=await rectifyFinalMeetRecord(op);sessionResults.push(result);sessionChanged+=result.changed}
    changed+=exactRemoved+sessionChanged;
    if(changed){
      document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'patient-hygiene-v100',count:changed,at:nowISO()}}));
      window.__rmRender?.();
      if(changed>exactRemoved+sessionChanged)setTimeout(()=>void forceCurrentIntake(),100);
    }
    return publish({changed,manifestApplied,manifestId,exactRemoved,remaining,blocked,heuristicCandidates,sessionResults,reason:blocked?'identity-guard':remaining?'remaining-targets':'verified-local'});
  }catch(error){
    console.warn('Higiene privada de pacientes:',error?.message||error);
    return publish({reason:'error',error:String(error?.message||error)});
  }finally{running=false;if(rerun){rerun=false;schedule(250)}}
}
function schedule(delay=250){clearTimeout(timer);timer=setTimeout(()=>void run(),delay)}
document.addEventListener('rm:data-ready',()=>schedule(250));
document.addEventListener('rm:google-workspace-authorized',()=>schedule(150));
document.addEventListener('rm:data-patched',event=>{
  const stores=event.detail?.stores;
  if(!Array.isArray(stores)||!stores.length||stores.some(store=>store==='patients'||store==='appointments'||store==='records'||LINK_STORES.includes(store)))schedule(350);
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)schedule(350)});
window.addEventListener('online',()=>schedule(350));
setInterval(()=>{if(!document.hidden&&!runtime.locked&&runtime.dataReady)schedule(350)},60000);
document.addEventListener('rm:local-data-changed',event=>{if(event.detail?.storeName==='patients')schedule(100)});
if(runtime.dataReady&&!runtime.locked)schedule(350);
globalThis.__rmPatientHygiene={version:VERSION,run,status:()=>globalThis.__rmPatientHygieneStatus||null};
