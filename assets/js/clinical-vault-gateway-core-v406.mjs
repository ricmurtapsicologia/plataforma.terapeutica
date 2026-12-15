import {evidenceRank,strictRecordMatch} from './clinical-source-precedence-v401.mjs';
import {isSubstantiveRecord,isExplicitTestArtifact} from './clinical-documentation-policy-v374.mjs';
const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
const final=r=>Boolean(r&&(['Finalizado','Validado','Aprovado'].includes(r.status)||r.validatedByProfessional===true||r.professionalValidatedAt));
const date=x=>/^\d{4}-\d{2}-\d{2}$/.test(String(x||''))?x:null;
const time=x=>/^\d{2}:\d{2}$/.test(String(x||'').slice(0,5))?String(x).slice(0,5):null;
export function buildVaultAudit(stores,{patientId='',at=new Date().toISOString(),isRetired=()=>false}={}){
 const patients=arr(stores.patients),appointments=arr(stores.appointments),records=arr(stores.records),payments=arr(stores.payments);
 if(patientId&&patients.filter(p=>p.id===patientId).length!==1)throw Error('Paciente não identificado de forma única.');
 const ids=new Set(patients.map(p=>p.id)),fixtureIds=new Set(patients.filter(p=>isRetired(p)||isExplicitTestArtifact(p)).map(p=>p.id));
 const scoped=x=>!patientId||x.patientId===patientId;
 const sessions=appointments.filter(scoped),rs=records.filter(scoped),ps=payments.filter(scoped),confirmed=sessions.filter(a=>evidenceRank(a)>=2);
 const linked=a=>rs.filter(r=>strictRecordMatch(r,a));
 const missing=confirmed.filter(a=>!linked(a).some(isSubstantiveRecord));
 const sessionKeys=new Map();for(const a of sessions){const k=a.patientId+'|'+(a.clinicalSessionId||a.id);sessionKeys.set(k,(sessionKeys.get(k)||0)+1);}
 const knownSessions=new Set(sessions.map(a=>a.id)),knownSessionKeys=new Set(sessions.map(a=>a.clinicalSessionId||a.id));
 const orphanRecords=rs.filter(r=>!ids.has(r.patientId)||(r.appointmentId&&!knownSessions.has(r.appointmentId))||(r.clinicalSessionId&&!knownSessionKeys.has(r.clinicalSessionId)));
 const counts={patients:patientId?1:patients.length,sessions:sessions.length,confirmedSessions:confirmed.length,records:rs.length,substantiveRecords:rs.filter(isSubstantiveRecord).length,finalRecords:rs.filter(final).length,confirmedWithoutRecord:missing.length,duplicateSessionKeys:[...sessionKeys.values()].filter(n=>n>1).length,orphanRecords:orphanRecords.length,orphanSessions:sessions.filter(a=>!ids.has(a.patientId)).length,confirmedPayments:ps.filter(p=>p.status==='Pago').length,identifiedTestPatients:patientId?Number(fixtureIds.has(patientId)):fixtureIds.size};
 const report={schema:'rm-vault-audit-minimal-v1',generatedAt:at,scope:patientId?'single-patient':'aggregate',counts};
 // Aggregate export has no patient identifiers, record contents, source IDs, or dates.
 // Only explicitly selected patient exports include limited session chronology.
 if(patientId){report.sessions=sessions.map(a=>({date:date(a.date),time:time(a.time),evidenceRank:evidenceRank(a),record:linked(a).some(final)?'final':linked(a).some(isSubstantiveRecord)?'draft':'missing'})).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))||String(b.time||'').localeCompare(String(a.time||'')));report.records=rs.map(r=>({date:date(r.date),time:time(r.time),status:final(r)?'final':isSubstantiveRecord(r)?'draft':'empty'})).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));}
 return report;
}
export function selfAuditMessage(report,email){
 if(!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email))throw Error('Conta Gmail não confirmada.');
 if(report?.schema!=='rm-vault-audit-minimal-v1')throw Error('Formato de auditoria inválido.');
 return 'To: '+email+'\r\nSubject: RM Clinical Vault Audit v1\r\nMIME-Version: 1.0\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(report);
}
