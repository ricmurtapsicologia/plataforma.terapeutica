import {data,runtime,nowISO} from './state.js';
import {bulkPutEncryptedAtomic,isValidatedRecord,getDecryptedById} from './database.js';
import {loadWorkspaceAuthorization,DRIVE_READONLY_SCOPE} from './google-workspace-token-v260.js';
import {normalizeIdentity} from './clinical-intake-core-v310.mjs';
import {selectPrivateRecoveryAppointment,selectPrivateRecoveryRecord} from './clinical-source-precedence-v401.mjs';

const VERSION='4.0.1';
const PATCH_PREFIX='RM Clinical Reconciliation Patch';
const APPLIED_KEY='rm.private.records.patch.applied.v356';
const arr=value=>Array.isArray(value)?value.filter(Boolean):[];
let running=false;

function norm(value=''){return normalizeIdentity(String(value||''))}
function namesOf(patient){return new Set([norm(patient?.name),norm(patient?.preferredName)].filter(Boolean))}
function sessionKey(appointment){return appointment?.clinicalSessionId||appointment?.id||''}
async function gfetch(url,token){const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});if(!response.ok)throw new Error(`Google Drive respondeu ${response.status}.`);return response}
async function latestPatch(token){const url=new URL('https://www.googleapis.com/drive/v3/files');url.searchParams.set('q',`mimeType='application/vnd.google-apps.document' and trashed=false and 'me' in owners and name contains '${PATCH_PREFIX}'`);url.searchParams.set('orderBy','modifiedTime desc');url.searchParams.set('pageSize','10');url.searchParams.set('fields','files(id,name,modifiedTime)');const json=await(await gfetch(url,token)).json();return arr(json.files)[0]||null}
async function readPatch(file,token){const url=`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/plain')}`;const text=await(await gfetch(url,token)).text(),start=text.indexOf('{'),end=text.lastIndexOf('}');if(start<0||end<=start)throw new Error('Patch clínico privado sem JSON válido.');const patch=JSON.parse(text.slice(start,end+1));if(!['rm-clinical-reconciliation-patch-v1','rm-clinical-recovery-only-v2'].includes(patch?.schema))throw new Error('Patch clínico privado incompatível.');return patch}


// Recovery v2 is intentionally rejected by legacy clients. It can only restore a missing
// record as a reviewable draft, without modifying any other clinical record.
function recoveryTarget(patientSpec,spec,patients,appointments,records){
 const wanted=new Set(arr(patientSpec?.names).map(norm).filter(Boolean));
 const code=String(patientSpec?.code||'').trim().toUpperCase();
 const eligible=arr(patients).filter(p=>!p.synthetic&&!p.syntheticCandidate&&p.status!=='Profissional');
 const people=eligible.filter(p=>code?String(p.code||'').trim().toUpperCase()===code:[...namesOf(p)].some(n=>wanted.has(n)));
 if(code&&wanted.size&&people.length===1&&![...namesOf(people[0])].some(n=>wanted.has(n)))return {missingPatient:1};
 if(people.length!==1)return {missingPatient:1};
 const patient=people[0];
 const appointment=selectPrivateRecoveryAppointment(patient.id,spec,appointments);
 if(!appointment)return {missingSession:1};
 const selected=selectPrivateRecoveryRecord(patient.id,spec,appointment,records);
 if(selected.review)return {missingSession:1};
 const existing=selected.record;
 if(existing&&(isValidatedRecord(existing)||(String(existing.text||'').trim()&&String(existing.text).trim()!=='Não há prontuário.')))return {preserved:1};
 return {patient,appointment,existing};
}
async function applyRecoveryPatch(patch,file){
 let imported=0,missingPatient=0,missingSession=0,preserved=0;
 for(const patientSpec of arr(patch.patients)){
  for(const spec of arr(patientSpec.records)){
   if(!spec.date||!spec.time||!spec.sourceFileId||!String(spec.text||'').trim()){missingSession++;continue}
   // Only the canonical Gmail receipt pipeline can establish source authenticity.
   // A private Drive patch can request recovery, but is not itself an attestation.
   const receipt=await getDecryptedById('settings','gemini-mail-receipt-v1:'+spec.sourceFileId,runtime.key);
   if(!receipt||receipt.kind!=='gemini-mail-receipt-v1'||receipt.fileId!==spec.sourceFileId||!receipt.messageId){missingSession++;continue}
   const target=recoveryTarget(patientSpec,spec,data.patients,data.appointments,data.records);
   if(!target.patient){missingPatient+=target.missingPatient||0;missingSession+=target.missingSession||0;preserved+=target.preserved||0;continue}
   const {patient,appointment,existing}=target,at=nowISO(),id=existing?.id||'gmrec_'+spec.sourceFileId;
   if(arr(data.records).some(r=>r.id===id&&r.id!==existing?.id)){missingSession++;continue}
   const row={...(existing||{}),id,patientId:patient.id,appointmentId:appointment.id,clinicalSessionId:sessionKey(appointment),date:spec.date,time:String(spec.time).slice(0,5),title:String(spec.title||'Evolução reconstruída — revisar'),text:String(spec.text).trim(),followup:String(spec.followup||'').trim(),status:'Rascunho',requiresReview:true,createdAt:existing?.createdAt||at,updatedAt:at,source:{kind:'private-recovery-v2',fileId:spec.sourceFileId,messageId:receipt.messageId,patchFileId:file.id,importedAt:at,reconstructed:true}};
   // Check the underlying encrypted store too; never overwrite a record that appeared after the in-memory lookup.
   const prior=await getDecryptedById('records',id,runtime.key);
   if(prior&&(isValidatedRecord(prior)||(String(prior.text||'').trim()&&String(prior.text).trim()!=='Não há prontuário.'))){preserved++;continue}
   if(prior&&(!existing||prior.updatedAt!==existing.updatedAt)){missingSession++;continue}
   await bulkPutEncryptedAtomic([{storeName:'records',values:[row]}],runtime.key,{verify:true,preserveExistingRecords:true});
   const check=await getDecryptedById('records',id,runtime.key);
   if(!check||check.text!==row.text||check.patientId!==row.patientId||check.date!==row.date||check.status!=='Rascunho')throw Error('Falha na conferência do registro recuperado.');
   const i=data.records.findIndex(r=>r.id===id);if(i>=0)data.records[i]=check;else data.records.push(check);imported++;
  }
 }
 if(imported){document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{kind:'private-record-import-v356',records:imported,at:nowISO()}}));window.__rmRender?.()}
 return {imported,repairs:0,skippedFinal:preserved,missingPatient,missingSession};
}

// Legacy packages are accepted, but only through the same fail-closed
// recovery policy. No package may finalize or overwrite a clinical record.
async function applyPatch(patch,file){return applyRecoveryPatch(patch,file)}

async function run({manual=false}={}){
  if(!manual)return {error:'Recuperação privada exige ação explícita do profissional.'};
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

// Historical private patch requires an explicit professional recovery action.


globalThis.__rmPrivateRecordImport={version:VERSION,run,status:()=>globalThis.__rmPrivateRecordImportStatus||null};

document.addEventListener('click',async e=>{const b=e.target.closest?.('[data-rm-private-recover]');if(!b)return;e.preventDefault();e.stopImmediatePropagation();if(!e.isTrusted)return;b.disabled=true;const output=document.getElementById('rm-private-recovery-status');if(output)output.textContent='Verificando o pacote privado e a base clínica…';try{const result=await run({manual:true});const message=result?.error|| (result?.imported?`${result.imported} prontuário(s) gravado(s) e conferido(s); ${result.skippedFinal||0} preservado(s); ${result.unresolved||0} pendente(s) de revisão. Confira o histórico.`:result?.unresolved?'Recuperação bloqueada: identificação ou vínculo da sessão não é inequívoco.':result?.skippedFinal?'Registro existente preservado; consulte o histórico.':'Nenhuma alteração necessária.');const el=document.getElementById('rm-private-recovery-status');if(el)el.textContent=message;else globalThis.alert(message)}catch(err){if(output)output.textContent=String(err?.message||err)}finally{b.disabled=false}},true);
