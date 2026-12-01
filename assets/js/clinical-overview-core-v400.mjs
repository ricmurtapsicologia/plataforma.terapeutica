// Read-only clinical overview. No writes, no network, no inference from agenda alone.
export function buildClinicalOverview({data={},today='',time='',patientId=''}={}){
 const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
 const str=x=>String(x??'').trim();
 const patients=arr(data.patients), appointments=arr(data.appointments), records=arr(data.records), goals=arr(data.goals),tasks=arr(data.tasks),consents=arr(data.consents);
 const active=p=>p?.status==='Ativo';
 const uniquePatient=id=>{const found=patients.filter(p=>p.id===id);return found.length===1?found[0]:null};
 const key=a=>str(a.clinicalSessionId||a.id);
 const valid=a=>!!str(a.id)&&!!key(a)&&appointments.filter(x=>key(x)===key(a)||x.id===a.id).length===1&&!!uniquePatient(a.patientId)&&uniquePatient(a.patientId).status!=='Profissional'&&/^\d{4}-\d{2}-\d{2}$/.test(str(a.date))&&/^([01]\d|2[0-3]):[0-5]\d$/.test(str(a.time));
 const cancelled=a=>a.status==='Cancelada'||['Desmarcou','Faltou'].includes(a.attendanceStatus);
 const performed=a=>valid(a)&&!cancelled(a)&&!!(a.sessionEndedAt||a.clinicalSessionState==='Encerrada'||(a.status==='Realizada'&&!a.gemini?.fileId&&a.source?.type!=='google-meet-gemini'));
 const placeholder=r=>r?.source?.type==='missing-record-placeholder'||str(r.id).startsWith('missing_record_')||str(r.text)==='Não há prontuário.';
 const body=r=>!!str(r.text)&&!placeholder(r);
 const scoped=x=>!patientId||x.patientId===patientId;
 const linked=(r,a)=>r.patientId===a.patientId&&r.date===a.date&&!!(r.appointmentId===a.id||r.clinicalSessionId===key(a))&&(!r.appointmentId||r.appointmentId===a.id)&&(!r.clinicalSessionId||r.clinicalSessionId===key(a));
 const done=appointments.filter(a=>scoped(a)&&performed(a)&&a.date<=today);
 const pending=appointments.filter(a=>scoped(a)&&valid(a)&&active(uniquePatient(a.patientId))&&!cancelled(a)&&!performed(a)&&a.clinicalSessionState!=='Em atendimento'&&(a.date>today||(a.date===today&&a.time>=time))).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));
 const ongoing=appointments.filter(a=>scoped(a)&&valid(a)&&!cancelled(a)&&a.clinicalSessionState==='Em atendimento');
 const rs=records.filter(r=>scoped(r)&&uniquePatient(r.patientId)&&body(r));
 const drafts=rs.filter(r=>['Rascunho','Rascunho IA'].includes(r.status));
 const missing=done.filter(a=>!rs.some(r=>linked(r,a)));
 const ambiguous=done.filter(a=>rs.filter(r=>linked(r,a)).length>1);
 const reviewed=rs.filter(r=>r.status==='Finalizado'&&r.requiresReview!==true&&done.filter(a=>linked(r,a)).length===1&&rs.filter(other=>done.some(a=>linked(r,a)&&linked(other,a))).length===1).sort((a,b)=>(str(b.date)+str(b.time)).localeCompare(str(a.date)+str(a.time)));
 const openGoals=goals.filter(g=>scoped(g)&&uniquePatient(g.patientId)&&!['Alcançado','Pausado','Encerrado','Cancelado'].includes(g.status)).sort((a,b)=>(Number(a.priority)||99)-(Number(b.priority)||99));
 const openTasks=tasks.filter(t=>scoped(t)&&uniquePatient(t.patientId)&&!['Concluída','Respondida','Cancelada'].includes(t.status));
 const overdue=openTasks.filter(t=>str(t.due)&&t.due<today);
 return {next:pending[0]||null,ongoing:ongoing[0]||null,upcoming:pending,sessionsToday:pending.filter(a=>a.date===today).length,performedToday:done.filter(a=>a.date===today).length,performed:done.length,performedSessions:done,drafts,missing,ambiguous,reviewed,latestReviewed:reviewed[0]||null,openGoals,openTasks,overdue,consentsPending:consents.filter(c=>scoped(c)&&c.status==='Pendente'&&uniquePatient(c.patientId)).length,activeWithoutNext:patients.filter(p=>active(p)&&(!patientId||p.id===patientId)&&!pending.some(a=>a.patientId===p.id)&&!ongoing.some(a=>a.patientId===p.id)),invalidAppointments:appointments.filter(a=>scoped(a)&&!valid(a)).length};
}
