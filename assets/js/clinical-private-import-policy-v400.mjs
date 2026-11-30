// HF-005/006/015: pure, read-only import eligibility. No clinical writes.
export function planPrivateRecordImport({patients=[],appointments=[],records=[],patientSpec={},spec={}}={}){
  const clean=v=>String(v??'').trim();
  const norm=v=>clean(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ');
  const fail=reason=>({status:'review',reason});
  const code=clean(patientSpec.code),patientId=clean(patientSpec.patientId);
  const names=new Set((Array.isArray(patientSpec.names)?patientSpec.names:[]).map(norm).filter(Boolean));
  if(!code&&!patientId)return fail('patient-stable-identity-required');
  const pool=patients.filter(p=>p&&(!patientId||clean(p.id)===patientId)&&(!code||clean(p.code)===code));
  if(pool.length!==1)return fail('patient-identity-not-unique');
  const p=pool[0];
  if(names.size&&![p.name,p.preferredName].map(norm).some(n=>names.has(n)))return fail('patient-name-conflict');
  if(!clean(p.id)||p.status==='Profissional')return fail('invalid-patient');
  const sid=clean(spec.clinicalSessionId),aid=clean(spec.appointmentId),sourceId=clean(spec.sourceFileId||spec.source?.fileId);
  if(!sid&&!aid)return fail('session-stable-identity-required');
  if(!sourceId)return fail('source-identity-required');
  if(!clean(spec.text))return fail('empty-record');
  const matches=appointments.filter(a=>a&&(!aid||clean(a.id)===aid)&&(!sid||clean(a.clinicalSessionId||a.id)===sid));
  if(matches.length!==1)return fail('session-identity-not-unique');
  const a=matches[0],key=clean(a.clinicalSessionId||a.id);
  if(a.patientId!==p.id||!key||!clean(a.id))return fail('session-patient-conflict');
  if(clean(spec.date)!==clean(a.date)||!clean(spec.time)||clean(spec.time).slice(0,5)!==clean(a.time).slice(0,5))return fail('session-date-time-conflict');
  if(a.status==='Cancelada'||['Desmarcou','Faltou'].includes(a.attendanceStatus))return fail('session-not-performed');
  if(!(a.sessionEndedAt||a.clinicalSessionState==='Encerrada'||(a.status==='Realizada'&&!a.gemini?.fileId&&a.source?.type!=='google-meet-gemini')))return fail('session-not-independently-performed');
  const sourceMatches=records.filter(r=>r&&(clean(r.source?.fileId)===sourceId||clean(r.id)==='gmrec_'+sourceId));
  const linked=records.filter(r=>r&&(clean(r.appointmentId)===clean(a.id)||clean(r.clinicalSessionId)===key));
  if(sourceMatches.some(r=>r.patientId!==p.id||!linked.includes(r)))return fail('source-already-bound-elsewhere');
  if(linked.some(r=>r.patientId!==p.id||clean(r.date)!==clean(a.date)))return fail('record-link-conflict');
  if(linked.length>1||sourceMatches.length>1)return fail('record-not-unique');
  if(linked.length===1)return {status:'preserve',reason:'existing-record'};
  if(records.some(r=>r?.patientId===p.id&&clean(r.date)===clean(a.date)&&!r.appointmentId&&!r.clinicalSessionId))return fail('unlinked-record-same-day');
  return {status:'candidate',reason:'create-draft-only',patientId:p.id,appointmentId:a.id,clinicalSessionId:key,sourceFileId:sourceId};
}
