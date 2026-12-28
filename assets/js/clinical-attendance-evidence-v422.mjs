const clean=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
const blank=value=>value==null||value===false||value===''||(typeof value==='string'&&!value.trim())||(Array.isArray(value)&&!value.length);
const NO_PRESENCE=new Set(['','nao marcada','faltou','desmarcou']);
export function ownerSessionAttendanceEvidence(session){
  const attendance=clean(session?.attendanceStatus),evidence=clean(session?.attendanceEvidence);
  if(['presente','compareceu'].includes(attendance))return 'confirmed';
  if(session?.gemini?.attendanceVerified===true&&(session.gemini.fileId||(session.source?.type==='google-meet-gemini'&&session.source.fileId)))return 'confirmed';
  if(!NO_PRESENCE.has(attendance)||session?.gemini?.fileId||(Array.isArray(session?.gemini?.fileIds)&&session.gemini.fileIds.length)||session?.gemini?.attendanceVerified||session?.gemini?.attendanceVerifiedAt||/gemini|meet-notes/i.test(String(session?.source?.type||session?.source?.kind||''))||(!blank(session?.source?.fileId)&&session.source?.type!=='google-calendar')||!['','calendar','platform'].includes(evidence)||session?.sessionStartedAt||session?.sessionEndedAt||!blank(session?.clinicalSessionState)||!blank(session?.sessionEndSource)||Number(session?.actualDurationMinutes)>0||['presente','compareceu'].includes(clean(session?.sessionPreviousAttendanceStatus))||['presente','compareceu'].includes(clean(session?.gemini?.previousAttendance?.attendanceStatus))||((!attendance||attendance==='nao marcada')&&evidence!=='calendar'&&(!blank(session?.attendanceUpdatedAt)||evidence==='platform')))return 'ambiguous';
  return 'none';
 }
// Presentation never equates booking status with proof of attendance.
export function sessionPresentation(a){
 const evidence=ownerSessionAttendanceEvidence(a);
 if(evidence==='confirmed')return {label:'Presente',tone:'present',symbol:'✓',agenda:'done',confirmed:true};
 if(a?.attendanceStatus==='Faltou')return {label:'Ausente',tone:'absent',symbol:'!',agenda:'missed',confirmed:false};
 if(a?.attendanceStatus==='Desmarcou'||a?.status==='Cancelada')return {label:'Cancelada',tone:'cancelled',symbol:'×',agenda:'cancelled',confirmed:false};
 if(evidence==='ambiguous')return {label:'Evidência clínica a conferir',tone:'scheduled',symbol:'!',agenda:'pending',confirmed:false};
 if(a?.status==='Realizada')return {label:'Realizada sem presença confirmada',tone:'scheduled',symbol:'•',agenda:'pending',confirmed:false};
 if(a?.status==='Confirmada')return {label:'Confirmada (agendamento)',tone:'confirmed',symbol:'•',agenda:'confirmed',confirmed:false};
 return {label:a?.status||'Agendada',tone:'scheduled',symbol:'•',agenda:'pending',confirmed:false};
}
export const attendanceConfirmed=a=>sessionPresentation(a).confirmed;
