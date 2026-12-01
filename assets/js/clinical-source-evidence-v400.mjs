// Pure local evidence functions. No clinical writes.
export function parseClinicalSource(raw=''){
 const text=String(raw).replace(/\r\n?/g,'\n').replace(/\u000b/g,'\n').replace(/^\uFEFF/,'');
 const norm=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/^[^a-z]+/,'').trim();
 const lines=text.split('\n'),transcriptStart=lines.findIndex(l=>/^(transcricao|transcript)(\s*[:–-].*)?$/.test(norm(l)));
 const notes=transcriptStart<0?text:lines.slice(0,transcriptStart).join('\n');
 const transcript=transcriptStart<0?'':lines.slice(transcriptStart+1).join('\n').trim();
 const headings=notes.split('\n');
 const start=headings.findIndex(l=>/^(resumo|summary)$/.test(norm(l)));
 const end=start<0?-1:headings.findIndex((l,i)=>i>start&&/^(proximas etapas(?: sugeridas)?|next steps|detalhes|details)$/.test(norm(l)));
 const summary=start<0?'':headings.slice(start+1,end<0?undefined:end).join('\n').trim();
 const insufficient=/resumo desta reuniao nao foi gerado|nao havia conversas suficientes|not enough conversation|summary was not generated/.test(norm(summary));
 const institutional=/\b(capacitacao institucional|reuniao institucional|orientacao academica|banca de defesa|entrevista investigativa|corpo de bombeiros.*violencia de genero|violencia de genero.*corpo de bombeiros)\b/.test(norm(summary));
 const links=[...new Set([...text.matchAll(/https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?=[/?#\s)\]]|$)/gi)].map(m=>m[1].toLowerCase()))];
 return {notes,transcript,summary,hasSummary:!!summary&&!insufficient,hasTranscript:transcript.length>0,institutional,meetCodes:links};
}
export function recoverDocIds(text=''){
 return [...new Set([...String(text).matchAll(/https:\/\/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]{10,})(?=[/?#\s"'<>)[\]]|$)/g)].map(m=>m[1]))];
}
export function sourceMeetingInfo(title='',raw=''){
 const val=String(title);
 let m=val.match(/(\d{4})[/-](\d{2})[/-](\d{2})\s+(\d{2}):(\d{2})/);
 if(m)return {date:`${m[1]}-${m[2]}-${m[3]}`,time:`${m[4]}:${m[5]}`};
 m=val.match(/GMRAW_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/i);
 if(m)return {date:`${m[1]}-${m[2]}-${m[3]}`,time:`${m[4]}:${m[5]}`};
 const months=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
 m=String(raw).slice(0,1000).match(/Reuni[aã]o em (\d{1,2}) de ([a-z]{3})\.? de (\d{4}) [àa]s (\d{1,2}):(\d{2})/i);
 if(m&&months.includes(m[2].toLowerCase()))return {date:`${m[3]}-${String(months.indexOf(m[2].toLowerCase())+1).padStart(2,'0')}-${m[1].padStart(2,'0')}`,time:`${m[4].padStart(2,'0')}:${m[5]}`};
 return null;
}
export function matchConference({appointment={},event={},conferences=[]}={}){
 const fail=reason=>({ok:false,reason});
 const code=v=>String(v||'').match(/^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/i)?.[1]?.toLowerCase()||'';
 if(!appointment.calendarEventId||event.id!==appointment.calendarEventId||event.status==='cancelled')return fail('calendar-event-not-confirmed');
 const localCode=code(appointment.meetUrl),eventCode=code(event.hangoutLink)||code(event.conferenceData?.entryPoints?.find(x=>x.entryPointType==='video')?.uri);
 if(!localCode||localCode!==eventCode)return fail('meet-code-conflict');
 const start=Date.parse(appointment.sessionStartedAt||''),end=Date.parse(appointment.sessionEndedAt||'');
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return fail('actual-session-interval-required');
 const overlaps=conferences.filter(c=>{const s=Date.parse(c.startTime||''),e=Date.parse(c.endTime||'');return /^conferenceRecords\/[A-Za-z0-9_-]+$/.test(c.name||'')&&Number.isFinite(s)&&Number.isFinite(e)&&e>s&&Math.max(s,start)<Math.min(e,end)});
 if(overlaps.length!==1)return fail('conference-not-unique');
 return {ok:true,conferenceName:overlaps[0].name,meetingCode:localCode,startTime:overlaps[0].startTime,endTime:overlaps[0].endTime};
}
