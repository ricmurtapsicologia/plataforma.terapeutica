import {data,runtime,nowISO} from './state.js';
import {bulkPutEncryptedAtomic,isValidatedRecord,getDecryptedById,getAllDecrypted} from './database.js';
import {loadWorkspaceAuthorization,DRIVE_READONLY_SCOPE} from './google-workspace-token-v260.js';
import {normalizeIdentity} from './clinical-intake-core-v310.mjs';

const VERSION='4.0.2';
const PATCH_PREFIX='RM Clinical Reconciliation Patch';
const APPLIED_KEY='rm.private.records.patch.applied.v356';
const arr=value=>Array.isArray(value)?value.filter(Boolean):[];
let running=false;

function norm(value=''){return normalizeIdentity(String(value||''))}
function safeId(value=''){return String(value||'').replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,180)}
function namesOf(patient){return new Set([norm(patient?.name),norm(patient?.preferredName)].filter(Boolean))}
function candidates(names=[]){const wanted=new Set(arr(names).map(norm).filter(Boolean));return arr(data.patients).filter(patient=>{const own=namesOf(patient);return [...wanted].some(name=>own.has(name))})}
function choosePatient(names=[],code=''){
  const wantedCode=String(code||'').trim();
  if(wantedCode){
    const byCode=arr(data.patients).filter(patient=>String(patient?.code||'').trim()===wantedCode);
    if(byCode.length===1)return byCode[0];
  }
  return candidates(names).sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')))[0]||null
}
function sessionKey(appointment){return appointment?.clinicalSessionId||appointment?.id||''}
function selectAppointment(patientId,spec={}){
  const all=arr(data.appointments).filter(a=>a?.patientId===patientId&&a?.date===spec.date&&a.status!=='Cancelada'&&a.attendanceStatus!=='Desmarcou');
  if(spec.time){const exact=all.filter(a=>String(a.time||'').slice(0,5)===String(spec.time||'').slice(0,5));if(exact.length===1)return exact[0];if(exact.length>1)return exact.sort((a,b)=>String(a.id||'').localeCompare(String(b.id||'')))[0]}
  if(all.length===1)return all[0];
  const done=all.filter(a=>a.status==='Realizada'||['Presente','Compareceu'].includes(a.attendanceStatus));
  if(done.length===1)return done[0];
  return null;
}
function resolvePatientAndAppointment(patientSpec,spec={}){
  const wantedCode=String(patientSpec?.code||'').trim();
  let pool=wantedCode?arr(data.patients).filter(patient=>String(patient?.code||'').trim()===wantedCode):candidates(patientSpec?.names);
  if(!pool.length)pool=candidates(patientSpec?.names);
  const matches=pool.map(patient=>({patient,appointment:selectAppointment(patient.id,spec)})).filter(item=>item.appointment);
  if(matches.length===1)return matches[0];
  if(matches.length>1){
    const withSubstantiveRecord=matches.find(item=>arr(data.records).some(r=>r?.patientId===item.patient.id&&r?.date===spec.date&&String(r?.text||'').trim()&&String(r?.text||'').trim()!=='Não há prontuário.'));
    if(withSubstantiveRecord)return withSubstantiveRecord;
    return matches.sort((a,b)=>String(a.patient?.createdAt||'').localeCompare(String(b.patient?.createdAt||'')))[0];
  }
  const patient=choosePatient(patientSpec?.names,patientSpec?.code);
  return{patient,appointment:patient?selectAppointment(patient.id,spec):null};
}
function linkedTo(record,appointment){const key=sessionKey(appointment);return Boolean(record&&(record.appointmentId===appointment?.id||record.clinicalSessionId===key))}
function existingFor(patientId,spec,appointment){
  const exact=arr(data.records).filter(r=>r?.patientId===patientId&&r?.date===spec.date&&(!spec.time||!r.time||String(r.time).slice(0,5)===String(spec.time).slice(0,5))&&linkedTo(r,appointment)).sort((a,b)=>Number(isValidatedRecord(b))-Number(isValidatedRecord(a))||String(b.updatedAt||b.createdAt||'').localeCompare(String(a.updatedAt||a.createdAt||'')))[0];
  if(exact&&isValidatedRecord(exact))return exact;
  // Preserve validated records even when the calendar regenerated session identifiers.
  const protectedCandidates=arr(data.records).filter(r=>r.patientId===patientId&&isValidatedRecord(r)&&r.date===spec.date&&(!spec.time||!r.time||String(r.time).slice(0,5)===String(spec.time).slice(0,5)));
  if(protectedCandidates.length)return protectedCandidates[0];
  if(exact)return exact;
  return arr(data.records).filter(r=>r?.patientId===patientId&&!isValidatedRecord(r)&&r?.date===spec.date&&(!spec.time||!r.time||String(r.time).slice(0,5)===String(spec.time).slice(0,5))&&!r.appointmentId&&!r.clinicalSessionId).sort((a,b)=>String(b.updatedAt||b.createdAt||'').localeCompare(String(a.updatedAt||a.createdAt||'')))[0]||null;
}
function stableRecordId(patient,appointment,spec){return `record_private_${safeId(patient.id)}_${safeId(sessionKey(appointment)||`${spec.date}_${spec.time||''}`)}`}
async function gfetch(url,token){const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});if(!response.ok)throw new Error(`Google Drive respondeu ${response.status}.`);return response}
async function latestPatch(token){const url=new URL('https://www.googleapis.com/drive/v3/files');url.searchParams.set('q',`mimeType='application/vnd.google-apps.document' and trashed=false and name contains '${PATCH_PREFIX}'`);url.searchParams.set('orderBy','modifiedTime desc');url.searchParams.set('pageSize','10');url.searchParams.set('fields','files(id,name,modifiedTime)');const json=await(await gfetch(url,token)).json();return arr(json.files)[0]||null}
async function readPatch(file,token){const url=`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/plain')}`;const text=await(await gfetch(url,token)).text(),start=text.indexOf('{'),end=text.lastIndexOf('}');if(start<0||end<=start)throw new Error('Patch clínico privado sem JSON válido.');const patch=JSON.parse(text.slice(start,end+1));if(!['rm-clinical-reconciliation-patch-v1','rm-clinical-recovery-only-v2'].includes(patch?.schema))throw new Error('Patch clínico privado incompatível.');return patch}


// Recovery v2 is intentionally rejected by legacy clients. It can only restore a missing
// record as a reviewable draft, without modifying any other clinical record.
function recoveryTarget(patientSpec,spec,patients,appointments,records){
 const wanted=new Set(arr(patientSpec?.names).map(norm).filter(Boolean));
 const people=arr(patients).filter(p=>[...namesOf(p)].some(n=>wanted.has(n)));
 if(people.length!==1)return {missingPatient:1};
 const patient=people[0];
 if(patientSpec?.code&&String(patient.code||'').trim()!==String(patientSpec.code).trim())return {missingPatient:1};
 const matches=arr(appointments).filter(a=>a.patientId===patient.id&&a.date===spec.date&&String(a.time||'').slice(0,5)===String(spec.time||'').slice(0,5)&&a.status!=='Cancelada'&&a.attendanceStatus!=='Desmarcou'&&(a.status==='Realizada'||['Presente','Compareceu'].includes(a.attendanceStatus)||Boolean(a.sessionEndedAt)));
 if(matches.length!==1)return {missingSession:1};
 const appointment=matches[0],sameDate=arr(records).filter(r=>r.patientId===patient.id&&r.date===spec.date);
 if(sameDate.some(r=>isValidatedRecord(r)||(String(r.text||'').trim()&&String(r.text).trim()!=='Não há prontuário.')))return {preserved:1};
 if(sameDate.some(r=>r.time&&String(r.time).slice(0,5)!==String(spec.time).slice(0,5)&&!linkedTo(r,appointment)))return {missingSession:1};
 const linked=arr(records).filter(r=>r.patientId===patient.id&&linkedTo(r,appointment));
 if(linked.some(r=>r.date!==spec.date)||linked.length>1||sameDate.length>1)return {missingSession:1};
 return {patient,appointment,existing:sameDate[0]||null};
}
function originalFromCheckpoints(settings,patient,appointment,spec){
 const originals=arr(settings).filter(s=>s.kind==='clinicalHealthRollback').flatMap(s=>arr(s.snapshot?.records)).filter(r=>r.id&&r.patientId===patient.id&&r.date===spec.date&&isValidatedRecord(r)&&String(r.text||'').trim()&&String(r.text).trim()!=='Não há prontuário.'&&((linkedTo(r,appointment))||Boolean(r.source?.fileId&&r.source.fileId===spec.sourceFileId)));
 const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
 const distinct=new Map(originals.map(r=>[JSON.stringify(canonical(r)),r]));
 if(distinct.size>1)throw Error('Mais de uma versão homologada no checkpoint. Recuperação bloqueada para revisão.');
 return distinct.size===1?[...distinct.values()][0]:null;
}

async function applyRecoveryPatch(patch,file){
 let imported=0,missingPatient=0,missingSession=0,preserved=0,restoredOriginal=0;
 for(const patientSpec of arr(patch.patients)){
  for(const spec of arr(patientSpec.records)){
   if(!spec.date||!spec.time||!spec.sourceFileId||!String(spec.text||'').trim()||spec.status!=='Rascunho'){missingSession++;continue}
   const [patients,appointments,records,settings]=await Promise.all(['patients','appointments','records','settings'].map(store=>getAllDecrypted(store,runtime.key)));
   const target=recoveryTarget(patientSpec,spec,patients,appointments,records);
   if(!target.patient){missingPatient+=target.missingPatient||0;missingSession+=target.missingSession||0;preserved+=target.preserved||0;continue}
   const {patient,appointment,existing}=target,at=nowISO(),original=originalFromCheckpoints(settings,patient,appointment,spec),id=original?.id||existing?.id||stableRecordId(patient,appointment,spec);
   if(records.some(r=>r.id===id&&r.id!==existing?.id)){missingSession++;continue}
   const row=original||{...(existing||{}),id,patientId:patient.id,appointmentId:appointment.id,clinicalSessionId:sessionKey(appointment),date:spec.date,time:String(spec.time).slice(0,5),title:String(spec.title||'Evolução reconstruída — revisar'),text:String(spec.text).trim(),followup:String(spec.followup||'').trim(),status:'Rascunho',requiresReview:true,createdAt:existing?.createdAt||at,updatedAt:at,source:{kind:'private-recovery-v2',fileId:spec.sourceFileId,patchFileId:file.id,importedAt:at,reconstructed:true}};
   // Check the underlying encrypted store too; never overwrite a record that appeared after the in-memory lookup.
   const prior=await getDecryptedById('records',id,runtime.key);
   if(prior&&(isValidatedRecord(prior)||(String(prior.text||'').trim()&&String(prior.text).trim()!=='Não há prontuário.'))){preserved++;continue}
   if(prior&&(!existing||prior.updatedAt!==existing.updatedAt)){missingSession++;continue}
   // Preserve a verified encrypted pre-write checkpoint, scoped to this patient/session.
   const checkpoint={id:'clinical-recovery-checkpoint-'+safeId(patient.id)+'-'+safeId(sessionKey(appointment))+'-'+safeId(at),kind:'clinicalRecoveryCheckpoint',createdAt:at,updatedAt:at,snapshot:{patient,appointment,records:records.filter(r=>r.patientId===patient.id&&r.date===spec.date)}};
   await bulkPutEncryptedAtomic([{storeName:'settings',values:[checkpoint]}],runtime.key,{verify:true});
   await bulkPutEncryptedAtomic([{storeName:'records',values:[row]}],runtime.key,{verify:true,recoveryOnly:true});
   if(original)restoredOriginal++;
   const check=await getDecryptedById('records',id,runtime.key);
   if(!check||check.text!==row.text||check.patientId!==row.patientId||check.date!==row.date||check.status!==row.status)throw Error('Falha na conferência do registro recuperado.');
   const i=data.records.findIndex(r=>r.id===id);if(i>=0)data.records[i]=check;else data.records.push(check);imported++;
  }
 }
 if(imported){document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'private-record-import-v356',records:imported,at:nowISO()}}));window.__rmRender?.()}
 return {imported,restoredOriginal,repairs:0,skippedFinal:preserved,missingPatient,missingSession};
}

async function applyPatch(patch,file){
  if(patch.schema==='rm-clinical-recovery-only-v2')return applyRecoveryPatch(patch,file);
  const writes=new Map();let imported=0,repairs=0,skippedFinal=0,missingPatient=0,missingSession=0;
  for(const patientSpec of arr(patch?.patients)){
    if(!arr(patientSpec?.records).length)continue;
    for(const spec of arr(patientSpec.records)){
      if(!spec?.date||!String(spec?.text||'').trim())continue;
      const resolved=resolvePatientAndAppointment(patientSpec,spec),patient=resolved.patient,appointment=resolved.appointment;
      if(!patient){missingPatient++;continue}
      if(!appointment){missingSession++;continue}
      const key=sessionKey(appointment),at=nowISO();
      for(const stale of arr(data.records).filter(r=>r?.patientId===patient.id&&linkedTo(r,appointment)&&r?.date&&r.date!==spec.date&&!isValidatedRecord(r))){
        const repaired={...stale,appointmentId:'',clinicalSessionId:'',updatedAt:at,source:{...(stale.source||{}),linkRepair:{kind:'private-record-import-v356',detachedFrom:appointment.id,at}}};
        writes.set(repaired.id,repaired);repairs++;
      }
      const existing=existingFor(patient.id,spec,appointment);
      if(existing&&isValidatedRecord(existing)){skippedFinal++;continue}
      const status=String(spec.status||'Finalizado')==='Rascunho'?'Rascunho':'Finalizado';
      const row={
        ...(existing||{}),
        id:existing?.id||stableRecordId(patient,appointment,spec),
        patientId:patient.id,
        appointmentId:appointment.id,
        clinicalSessionId:key,
        date:spec.date,
        time:String(spec.time||appointment.time||'').slice(0,5),
        title:String(spec.title||'Evolução de sessão'),
        text:String(spec.text||'').trim(),
        followup:String(spec.followup||'').trim(),
        status,
        requiresReview:status!=='Finalizado',
        createdAt:existing?.createdAt||spec.createdAt||at,
        updatedAt:at,
        source:{...(existing?.source||{}),kind:'private-drive-record-import-v356',patchFileId:file.id,importedAt:at}
      };
      writes.set(row.id,row);imported++;
    }
  }
  if(writes.size){
    await bulkPutEncryptedAtomic([{storeName:'records',values:[...writes.values()]}],runtime.key,{verify:true});
    for(const row of writes.values()){const i=arr(data.records).findIndex(r=>r?.id===row.id);if(i>=0)data.records[i]=row;else data.records.push(row)}
    document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'private-record-import-v356',records:imported,linkRepairs:repairs,at:nowISO()}}));
    window.__rmRender?.();
  }
  return{imported,repairs,skippedFinal,missingPatient,missingSession};
}

async function run({manual=false}={}){
  if(running||runtime.locked||!runtime.key||!runtime.dataReady)return {error:'Base clínica indisponível ou recuperação em andamento.'};
  running=true;
  try{
    const auth=await loadWorkspaceAuthorization([DRIVE_READONLY_SCOPE]);if(!auth?.ok)return {error:'Reconecte o Google Workspace em Configurações para autorizar leitura privada.'};
    const file=await latestPatch(auth.token);if(!file)return {error:'Nenhum pacote privado de recuperação localizado no Drive.'};
    const marker=`${file.id}:${file.modifiedTime||''}`;
    const patch=await readPatch(file,auth.token);
    if(!manual&&patch.schema!=='rm-clinical-recovery-only-v2'&&localStorage.getItem(APPLIED_KEY)===marker)return{alreadyApplied:true};
    const result=await applyPatch(patch,file);
    const unresolved=Number(result.missingPatient||0)+Number(result.missingSession||0);
    if(unresolved===0)localStorage.setItem(APPLIED_KEY,marker);else localStorage.removeItem(APPLIED_KEY);
    globalThis.__rmPrivateRecordImportStatus={version:VERSION,fileId:file.id,fileName:file.name,...result,unresolved,at:nowISO()};
    return globalThis.__rmPrivateRecordImportStatus;
  }catch(error){
    console.warn('Importação privada de prontuário:',error);
    globalThis.__rmPrivateRecordImportStatus={version:VERSION,error:String(error?.message||error),at:nowISO()};
    return globalThis.__rmPrivateRecordImportStatus;
  }finally{running=false}
}

document.addEventListener('rm:data-ready',()=>setTimeout(()=>void run(),900));
document.addEventListener('rm:google-workspace-authorized',()=>setTimeout(()=>void run(),600));
document.addEventListener('rm:local-data-changed',event=>{if(String(event?.detail?.kind||'')==='private-record-import-v356')return;setTimeout(()=>void run(),500)});
globalThis.__rmPrivateRecordImport={version:VERSION,run,status:()=>globalThis.__rmPrivateRecordImportStatus||null};

document.addEventListener('click',async e=>{const b=e.target.closest?.('[data-rm-private-recover]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();b.disabled=true;const output=document.getElementById('rm-private-recovery-status');if(output)output.textContent='Verificando o pacote privado e a base clínica…';try{const result=await run({manual:true});const message=result?.error|| (result?.imported?(result.restoredOriginal?'Original homologado recuperado e conferido.':'Recuperação gravada e conferida. Revise o rascunho no histórico.'):result?.unresolved?'Recuperação bloqueada: identificação ou vínculo da sessão não é inequívoco.':result?.skippedFinal?'Registro existente preservado; consulte o histórico.':'Nenhuma alteração necessária.');const el=document.getElementById('rm-private-recovery-status');if(el)el.textContent=message;else globalThis.alert(message)}catch(err){if(output)output.textContent=String(err?.message||err)}finally{b.disabled=false}},true);
