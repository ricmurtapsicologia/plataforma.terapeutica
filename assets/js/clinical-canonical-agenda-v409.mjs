import {evidenceRank} from './clinical-source-precedence-v401.mjs';
import {normalizeIdentity} from './gemini-identity-v270.mjs';
import {appointmentsConflict} from './agenda-domain-v330.mjs';
const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
const day=x=>Date.parse(x+'T12:00:00Z')/86400000;
const iso=n=>new Date(n*86400000).toISOString().slice(0,10);
export function hasClinicalEvidence(a,related=[]){
 const key=a.clinicalSessionId||a.id;
 return evidenceRank(a)>=2||['Presente','Compareceu','Faltou'].includes(a.attendanceStatus)||Boolean(a.attendanceUpdatedAt||a.paymentReconciled||a.sessionStartedAt||a.sessionEndedAt||['Encerrada','Em atendimento'].includes(a.clinicalSessionState)||a.gemini?.fileId||a.source?.fileId)||related.some(r=>r.appointmentId===a.id||arr(r.appointmentIds).includes(a.id)||r.clinicalSessionId===key||(r.patientId===a.patientId&&r.date===a.date&&(!r.time||r.time===a.time)));
}
export function validRule(r){return Array.isArray(r.patientNames)&&r.patientNames.length>0&&/^\d{4}-\d{2}-\d{2}$/.test(r.anchorDate)&&Number.isFinite(day(r.anchorDate))&&new Date(r.anchorDate+'T12:00:00Z').getUTCDay()===r.weekday&&/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)&&[1,2].includes(r.intervalWeeks);}
export function canonicalSlot(r,date,time){return validRule(r)&&time===r.time&&Number.isFinite(day(date))&&(day(date)-day(r.anchorDate))% (7*r.intervalWeeks)===0;}
export function planCanonicalAgenda({policy,patients=[],appointments=[],related=[],today,at,makeId,horizon=56}){
 if(policy?.schema!=='rm-clinical-canonical-schedule-v1'||policy.timeZone!=='America/Sao_Paulo'||!Number.isFinite(day(policy.effectiveDate))||!Number.isFinite(day(today))||!arr(policy.rules).length)throw Error('Política de horários inválida.');
 const start=iso(Math.max(day(today),day(policy.effectiveDate))),end=day(start)+horizon;
 const rows=[],blocked=[],patientWrites=[],working=appointments.map(a=>({...a}));const replace=a=>{const i=working.findIndex(x=>x.id===a.id);if(i>=0)working[i]=a;else working.push(a);rows.push(a);};
 for(const rule of policy.rules){
  if(!validRule(rule)){blocked.push({kind:'invalid-rule'});continue;}
  const names=new Set(rule.patientNames.map(normalizeIdentity)),matches=patients.filter(p=>p.id&&!p.synthetic&&!p.syntheticCandidate&&!p.testArtifact&&[p.name,p.preferredName].map(normalizeIdentity).some(n=>names.has(n)));
  if(matches.length!==1){blocked.push({kind:'identity'});continue;}
  const p=matches[0];if(['Inativo','Encerrado','Arquivado','Profissional'].includes(p.status)){blocked.push({kind:'inactive',patientId:p.id});continue;}
  const frequency=rule.intervalWeeks===1?'Semanal':'Quinzenal';if(p.sessionRecurrence!==frequency)patientWrites.push({...p,sessionRecurrence:frequency,updatedAt:at});
  const future=working.filter(a=>a.patientId===p.id&&a.date>=start&&a.status!=='Cancelada');
  for(const a of future){
   if(canonicalSlot(rule,a.date,a.time))continue;
   if(hasClinicalEvidence(a,related)){blocked.push({kind:'protected',id:a.id});continue;}
   replace({...a,status:'Cancelada',canonicalScheduleExcluded:true,canonicalScheduleExcludedAt:at,updatedAt:at});
  }
  for(let n=day(start);n<=end;n++){
   const date=iso(n);if(!canonicalSlot(rule,date,rule.time)||Date.parse(date+'T'+rule.time+':00-03:00')<Date.parse(at))continue;
   const same=working.filter(a=>a.patientId===p.id&&a.date===date&&a.time===rule.time);
   const live=same.filter(a=>a.status!=='Cancelada'&&a.attendanceStatus!=='Desmarcou');
   if(live.length>1){const protectedRows=live.filter(a=>hasClinicalEvidence(a,related));if(protectedRows.length>1){blocked.push({kind:'duplicate-protected',date});continue;}const keep=protectedRows[0]||live.slice().sort((a,b)=>String(a.createdAt||a.id).localeCompare(String(b.createdAt||b.id)))[0];for(const a of live)if(a.id!==keep.id){replace({...a,status:'Cancelada',canonicalScheduleExcluded:true,canonicalScheduleExcludedAt:at,updatedAt:at});}continue;}
   if(same.length)continue; // never resurrect an explicitly cancelled slot
   const row={id:makeId(p.id,date,rule.time),patientId:p.id,date,time:rule.time,duration:50,status:'Agendada',attendanceStatus:'',modality:p.modality||'On-line',recurrence:frequency,source:{type:'owner-canonical-schedule'},createdAt:at,updatedAt:at};
   if(working.some(a=>a.id===row.id)||appointmentsConflict(working,row)){blocked.push({kind:'overlap',date});continue;}replace(row);
  }
 }
 return {rows,patientWrites,blocked};
}

export const POLICY_CACHE_ID='clinical-canonical-agenda-policy-v409';
export function localDateSP(now=new Date()){return new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);}
export function canonicalRuleFor(policy,patient,patients){
 if(!patient?.id||policy?.schema!=='rm-clinical-canonical-schedule-v1')return null;
 const rules=arr(policy.rules).filter(r=>validRule(r)&&arr(r.patientNames).map(normalizeIdentity).some(n=>[patient.name,patient.preferredName].map(normalizeIdentity).includes(n)));
 if(rules.length!==1)return null;
 const names=rules[0].patientNames.map(normalizeIdentity);
 return arr(patients).filter(p=>[p.name,p.preferredName].map(normalizeIdentity).some(n=>names.includes(n))).length===1?rules[0]:null;
}
export function assertCanonicalPlannedSlot({row,policy,patients,today=localDateSP()}){
 if(!row||row.status==='Cancelada'||hasClinicalEvidence(row)||!policy?.effectiveDate||row.date<policy.effectiveDate||row.date<today)return;
 const rule=canonicalRuleFor(policy,arr(patients).find(p=>p.id===row.patientId),patients);
 if(rule&&!canonicalSlot(rule,row.date,row.time))throw Error('Horário fora da recorrência clínica canônica. Ajuste a agenda na plataforma.');
}
