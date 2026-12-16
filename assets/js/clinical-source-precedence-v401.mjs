// Pure clinical evidence policy. No patient data or external writes.
const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
const norm=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const sourceId=a=>String(a?.gemini?.fileId||(a?.source?.type==='google-meet-gemini'?a.source.fileId:'')||'');
const validDate=(d,t)=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')&&/^\d{2}:\d{2}$/.test(t||'')&&Number.isFinite(Date.parse(d+'T'+t+':00-03:00'));
export function transcriptEvidence(raw,title='',manual=false,professionalName=''){
  const text=String(raw||'');
  // The current Gemini export includes a TOC header and a later dated transcript heading.
  const headings=[...text.matchAll(/^(?:[ \t]*📖[ \t]*)?[ \t]*(?:transcri[cç][aã]o(?:[ \t]+da[ \t]+reuni[aã]o)?|transcript|reuni[aã]o[ \t]+em[^\n]{1,120}?[ \t]+[-–—][ \t]+transcri[cç][aã]o)[ \t]*:?[ \t]*$/gim)];
  const heading=headings.at(-1);
  if(!heading)return {valid:false,reason:'Transcrição não localizada na fonte.'};
  const body=text.slice(heading.index+heading[0].length);
  const labels=[...new Set([...body.matchAll(/^[ \t]*([\p{L}][\p{L}\p{M} .'’_-]{1,89}):[ \t]*\S[^\n]*/gmu)].map(m=>norm(m[1])))];
  if(labels.length<2)return {valid:false,reason:'Transcrição sem dois interlocutores identificáveis.'};
  const professional=norm(professionalName);
  const hasProfessional=Boolean(professional&&labels.some(l=>l===professional||l.startsWith(professional+' ')||professional.startsWith(l+' ')&&l.includes(' ')));
  const context=norm(title+' '+text.slice(0,heading.index));
  if(!manual&&professional&&!hasProfessional)return {valid:false,reason:'Profissional não identificado na transcrição; requer revisão.'};
  if(!manual&&!hasProfessional&&!/(?:^|\s)t\s*[–—-]\s*\S|sessao clinica|sessao terapeutica|psicoterapia|paciente|terapeuta|atendimento psicologico/.test(context))return {valid:false,reason:'Contexto clínico não confirmado; requer revisão.'};
  return {valid:true,body,labels,summary:text.slice(0,heading.index),professionalLabel:labels.find(l=>professional&&(l===professional||l.startsWith(professional+' ')||professional.startsWith(l+' ')&&l.includes(' ')))||''};
}
// Positive clinical context is required independently of a clinician's identity.
export function clinicalEncounterContext(raw,title='',confirmed=false){
 if(confirmed)return {ok:true};
 const text=norm(title+' '+String(raw||'').split(/^\s*(?:📖\s*)?(?:transcri[cç][aã]o|transcript)\s*:?\s*$/im)[0]);
 const label=norm(title);
 if(/\b(reuniao administrativa|reuniao institucional|reuniao de trabalho|reuniao de equipe|reuniao de coordenacao|aula|palestra|comissao|briefing|treinamento operacional)\b/.test(label))return {ok:false,reason:'Fonte com título não clínico; excluir ou confirmar individualmente.'};
 const clinical=/(?:^|\s)t\s*[–—-]\s*\S|\b(sessao clinica|sessao terapeutica|sessao de terapia|sessao de psicoterapia|psicoterapia|atendimento psicologico|atendimento clinico|terapeuta|psicologo|paciente|formulacao clinica|reestruturacao cognitiva|psicoeducacao|regulacao emocional)\b/.test(text);
 return clinical?{ok:true}:{ok:false,reason:'Contexto de atendimento psicológico não confirmado; não gerar prontuário automaticamente.'};
}
export function evidenceRank(a){
  if(!a)return 0;
  if(a?.gemini?.attendanceVerified===true&&sourceId(a))return 3;
  if(a.status==='Cancelada'||['Faltou','Desmarcou'].includes(a.attendanceStatus))return 0;
  if(a.attendanceUpdatedAt&&['Presente','Compareceu'].includes(a.attendanceStatus))return 2;
  if(a.sessionEndedAt||a.clinicalSessionState==='Encerrada')return 2;
  if(a.attendanceEvidence==='platform'&&['Presente','Compareceu'].includes(a.attendanceStatus))return 2;
  if(a.attendanceEvidence==='calendar'||a.source?.type==='google-calendar'||(a.calendarImportedAt&&!a.attendanceUpdatedAt&&!a.source?.type))return 1;
  if(a.status==='Realizada'||['Presente','Compareceu'].includes(a.attendanceStatus))return 2;
  return a.calendarEventId?1:0;
}
export function strictRecordMatch(r,a){
  if(!r?.patientId||r.patientId!==a?.patientId)return false;
  const sid=a?.clinicalSessionId||a?.id;
  if(r.appointmentId&&r.appointmentId!==a.id)return false;
  if(r.clinicalSessionId&&r.clinicalSessionId!==sid)return false;
  return Boolean((r.appointmentId&&r.appointmentId===a.id)||(r.clinicalSessionId&&r.clinicalSessionId===sid));
}
export function resolveTranscriptAppointment(entry,appointments,records){
  const {patientId,fileId,meetingDate:date}=entry||{};
  const time=entry?.rawTime||entry?.meetingTime;
  if(!patientId||!fileId||!validDate(date,time))return {review:'Identidade, fonte ou horário inválido.'};
  const all=arr(appointments),rs=arr(records);
  const bySource=rs.filter(r=>r.source?.fileId===fileId||arr(r.source?.fileIds).includes(fileId)||r.id==='gmrec_'+fileId);
  if(bySource.length>1||bySource.some(r=>r.patientId!==patientId||r.date!==date))return {review:'Fonte já vinculada a registro divergente.'};
  const direct=all.filter(a=>sourceId(a)===fileId||arr(a.gemini?.fileIds).includes(fileId)||a.id==='gmappt_'+fileId||bySource.some(r=>r.appointmentId===a.id||r.clinicalSessionId===(a.clinicalSessionId||a.id)));
  if(direct.length>1||direct.some(a=>a.patientId!==patientId||a.date!==date||(sourceId(a)&&sourceId(a)!==fileId&&!arr(a.gemini?.fileIds).includes(fileId))))return {review:'Vínculo canônico da fonte divergente.'};
  if(direct.length===1)return {appointment:direct[0]};
  if(bySource.some(r=>r.appointmentId||r.clinicalSessionId)){
    const record=bySource[0],id=String(record.appointmentId||record.clinicalSessionId),sid=String(record.clinicalSessionId||id);
    // Restore the original foreign keys, never mutate the existing record or create a duplicate.
    const sourceMatches=record.source?.type==='google-meet-gemini'&&(record.source?.fileId===fileId||arr(record.source?.fileIds).includes(fileId));
    const target=Date.parse(date+'T'+time+':00-03:00');
    const near=all.some(a=>a.patientId===patientId&&a.date===date&&validDate(a.date,a.time)&&Math.abs(Date.parse(a.date+'T'+a.time+':00-03:00')-target)<=45*60000);
    const occupied=all.some(a=>[id,sid].includes(a.id)||[id,sid].includes(a.clinicalSessionId));
    const otherRecords=rs.some(r=>r.id!==record.id&&([id,sid].includes(r.appointmentId)||[id,sid].includes(r.clinicalSessionId)));
    const timeCompatible=!record.time||(validDate(date,record.time)&&Math.abs(Date.parse(date+'T'+record.time+':00-03:00')-target)<=45*60000);
    if(!sourceMatches||near||occupied||otherRecords||!timeCompatible)return {review:'Registro existente sem sessão canônica localizada; vínculo exige revisão.'};
    return {appointment:{id,clinicalSessionId:sid,patientId,date,time,modality:'On-line',createdAt:record.createdAt||date+'T'+time+':00-03:00'},restored:true};
  }
  const stamp=Date.parse(date+'T'+time+':00-03:00');
  const near=all.filter(a=>a.patientId===patientId&&a.date===date&&validDate(a.date,a.time)&&Math.abs(Date.parse(a.date+'T'+a.time+':00-03:00')-stamp)<=45*60000);
  const exact=near.filter(a=>a.time===time);
  const candidates=exact.length?exact:near;
  if(candidates.length>1)return {review:'Mais de uma sessão compatível; associação manual necessária.'};
  if(candidates.length===1){
    if(sourceId(candidates[0])&&sourceId(candidates[0])!==fileId)return {review:'Sessão próxima já possui outra fonte Gemini.'};
    return {appointment:candidates[0]};
  }
  if(bySource.length)return {review:'Prontuário de origem sem sessão vinculada; revisão necessária.'};
  return {create:true};
}
export function applyTranscriptAttendance(a,entry,at){
  const fileId=entry.fileId,time=entry.rawTime||entry.meetingTime;
  if(a?.gemini?.attendanceVerified===true&&sourceId(a)===fileId&&a.status==='Realizada'&&a.attendanceStatus==='Presente')return a;
  const previous=a?{status:a.status||'',attendanceStatus:a.attendanceStatus||'',evidenceRank:evidenceRank(a)}:null;
  const id=a?.id||'gmappt_'+fileId;
  return {...(a||{id,patientId:entry.patientId,date:entry.meetingDate,time,modality:'On-line',createdAt:at,clinicalSessionId:id}),status:'Realizada',attendanceStatus:'Presente',attendanceEvidence:'gemini',geminiExpected:true,gemini:{...(a?.gemini||{}),fileId,attendanceVerified:true,attendanceVerifiedAt:at,sourceDate:entry.meetingDate,sourceTime:time,previousAttendance:previous},updatedAt:at};
}
export function calendarCanMove(a){return evidenceRank(a)<2&&!a?.sessionStartedAt&&!a?.sessionEndedAt;}

/** Only verified, identified fragments; no merge based on date alone. */
export function transcriptSeconds(raw){
  const matches=[...String(raw||'').matchAll(/(?:transcri[cç][aã]o foi encerrada ap[oó]s|transcript ended after)\s*(\d{1,2}):(\d{2}):(\d{2})/gi)];
  const m=matches.at(-1); if(!m||+m[2]>=60||+m[3]>=60)return 0;
  return +m[1]*3600 + +m[2]*60 + +m[3];
}
export function groupTranscriptFragments(entries){
  const stamp=e=>Date.parse(e.meetingDate+'T'+(e.rawTime||e.meetingTime)+':00-03:00')/1000;
  const sorted=[...entries].sort((a,b)=>stamp(a)-stamp(b)||String(a.fileId).localeCompare(String(b.fileId)));
  const groups=[];
  for(const e of sorted){
    const candidates=groups.filter(g=>{
      const first=g[0],last=g.at(-1),gap=stamp(e)-stamp(last)-last.durationSeconds;
      const sum=g.reduce((n,x)=>n+x.durationSeconds,0)+e.durationSeconds;
      return e.patientId===first.patientId&&e.meetingDate===first.meetingDate&&
        e.fileId!==last.fileId&&e.durationSeconds>0&&g.every(x=>x.durationSeconds>0)&&
        gap>=-60&&gap<=600&&stamp(e)>stamp(last)&&sum<=4800&&
        stamp(e)+e.durationSeconds-stamp(first)<=5100&&
        (g.some(x=>x.durationSeconds<2400)||e.durationSeconds<2400);
    });
    if(candidates.length===1)candidates[0].push(e);else groups.push([e]);
  }
  return groups;
}

// Recover only a uniquely identified existing appointment; the source pipeline handles creation.
export function selectPrivateRecoveryAppointment(patientId,spec,appointments){
 const all=arr(appointments),date=spec?.date,time=String(spec?.time||'').slice(0,5),source=String(spec?.sourceFileId||'');
 if(!patientId||!source||!validDate(date,time))return null;
 const hasSource=a=>sourceId(a)===source||arr(a.gemini?.fileIds).includes(source);
 const direct=all.filter(hasSource);
 const eligible=a=>a.patientId===patientId&&a.date===date&&a.status!=='Cancelada'&&a.attendanceStatus!=='Desmarcou';
 if(direct.length)return direct.length===1&&eligible(direct[0])?direct[0]:null;
 const target=Date.parse(date+'T'+time+':00-03:00');
 const near=all.filter(a=>eligible(a)&&validDate(a.date,a.time)&&Math.abs(Date.parse(a.date+'T'+a.time+':00-03:00')-target)<=45*60000);
 return near.length===1&&!sourceId(near[0])?near[0]:null;
}

export function selectPrivateRecoveryRecord(patientId,spec,appointment,records){
 const all=arr(records),source=String(spec?.sourceFileId||'');
 const bySource=all.filter(r=>r.source?.fileId===source||arr(r.source?.fileIds).includes(source)||r.id==='gmrec_'+source);
 if(bySource.some(r=>r.patientId!==patientId||r.date!==spec.date||!strictRecordMatch(r,appointment)))return {review:true};
 const linked=all.filter(r=>r.patientId===patientId&&strictRecordMatch(r,appointment));
 if(linked.length>1||linked.some(r=>r.date!==spec.date||(r.source?.fileId&&r.source.fileId!==source&&!arr(r.source?.fileIds).includes(source))))return {review:true};
 const unlinked=all.filter(r=>r.patientId===patientId&&r.date===spec.date&&!r.appointmentId&&!r.clinicalSessionId);
 if(unlinked.length)return {review:true};
 return {record:linked[0]||null};
}
