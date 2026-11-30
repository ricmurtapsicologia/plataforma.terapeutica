import {data,runtime,nowISO} from './state.js';
import {loadWorkspaceAuthorization,DRIVE_READONLY_SCOPE} from './google-workspace-token-v260.js';
import {planPrivateRecordImport} from './clinical-private-import-policy-v400.mjs';

// P0 staging: import is preview-only until governed writes and recovery gates are accepted.
// Do not set the legacy applied marker: a preview is never proof of a clinical write.
const VERSION='4.0.0-p0-preview';
const PATCH_PREFIX='RM Clinical Reconciliation Patch';
const arr=value=>Array.isArray(value)?value.filter(Boolean):[];
let running=false;
async function gfetch(url,token){
  const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});
  if(!response.ok)throw new Error(`Google Drive respondeu ${response.status}.`);
  return response;
}
async function latestPatch(token){
  const url=new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q',`mimeType='application/vnd.google-apps.document' and trashed=false and 'me' in owners and name contains '${PATCH_PREFIX}'`);
  url.searchParams.set('orderBy','modifiedTime desc');
  url.searchParams.set('pageSize','10');
  url.searchParams.set('fields','files(id,name,modifiedTime),nextPageToken');
  const json=await(await gfetch(url,token)).json();
  return arr(json.files)[0]||null;
}
async function readPatch(file,token){
  const url=`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent('text/plain')}`;
  const text=await(await gfetch(url,token)).text();
  const patch=JSON.parse(text.trim());
  if(patch?.schema!=='rm-clinical-reconciliation-patch-v1')throw new Error('Patch clínico privado incompatível.');
  return patch;
}
function previewPatch(patch){
  const result={mode:'preview-only',imported:0,repairs:0,skippedFinal:0,missingPatient:0,missingSession:0,candidates:0,preserved:0,review:0,reasons:{}};
  const usedSources=new Set(),usedSessions=new Set();
  for(const patientSpec of arr(patch?.patients)){
    for(const spec of arr(patientSpec.records)){
      let planned=planPrivateRecordImport({patients:arr(data.patients),appointments:arr(data.appointments),records:arr(data.records),patientSpec,spec});
      if(planned.status==='candidate'){
        if(usedSources.has(planned.sourceFileId)||usedSessions.has(planned.clinicalSessionId))planned={status:'review',reason:'duplicate-candidate-in-patch'};
        else{usedSources.add(planned.sourceFileId);usedSessions.add(planned.clinicalSessionId);}
      }
      if(planned.status==='candidate')result.candidates++;
      else if(planned.status==='preserve')result.preserved++;
      else result.review++;
      result.reasons[planned.reason]=(result.reasons[planned.reason]||0)+1;
    }
  }
  return {...result,unresolved:result.review+result.candidates};
}
async function run(){
  if(running||runtime.locked||!runtime.key||!runtime.dataReady||runtime.integrityBlocked)return null;
  running=true;
  try{
    const auth=await loadWorkspaceAuthorization([DRIVE_READONLY_SCOPE]);if(!auth?.ok)return null;
    const file=await latestPatch(auth.token);if(!file)return null;
    const patch=await readPatch(file,auth.token);
    const result=previewPatch(patch);
    globalThis.__rmPrivateRecordImportStatus={version:VERSION,...result,at:nowISO()};
    return globalThis.__rmPrivateRecordImportStatus;
  }catch(error){
    globalThis.__rmPrivateRecordImportStatus={version:VERSION,mode:'preview-only',error:'Não foi possível conferir o patch privado.',at:nowISO()};
    return null;
  }finally{running=false}
}
// Explicit diagnostic command only; no boot or sync-triggered import writes.
globalThis.__rmPrivateRecordImport={version:VERSION,run,status:()=>globalThis.__rmPrivateRecordImportStatus||null};
