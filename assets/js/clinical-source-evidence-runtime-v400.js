import {data,runtime,selectedPatient} from './state.js';
import {loadWorkspaceAuthorization,CALENDAR_SCOPE,DRIVE_READONLY_SCOPE} from './google-workspace-token-v260.js';
import {esc,modal,closeModal,toast} from './ui.js';
import {matchConference,recoverDocIds,parseClinicalSource,sourceMeetingInfo} from './clinical-source-evidence-v400.mjs';

const MEET='https://www.googleapis.com/auth/meetings.space.readonly',GMAIL='https://www.googleapis.com/auth/gmail.readonly';
const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
let busy=false,epoch=0;
const safeId=x=>/^[A-Za-z0-9_-]+$/.test(String(x||''));
function context(patientId,id,key,revision){
 if(runtime.locked||runtime.key!==key||runtime.integrityBlocked||epoch!==revision||selectedPatient()?.id!==patientId)throw Error('Contexto clínico mudou. Abra a conferência novamente.');
 const hits=arr(data.appointments).filter(a=>a.id===id&&a.patientId===patientId);
 if(hits.length!==1||hits[0].status==='Cancelada'||['Desmarcou','Faltou'].includes(hits[0].attendanceStatus))throw Error('Sessão inválida ou ambígua.');
 return hits[0];
}
async function get(url,token,check,format='json'){
 check();
 const result=await fetch(url,{headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error'});
 check();
 if(!result.ok)throw Error('Google respondeu '+result.status+'. Verifique autorização, API habilitada e disponibilidade da fonte.');
 const body=await (format==='text'?result.text():result.json());check();return body;
}
async function pages(url,token,check,field,maxPages=50){
 const rows=[],seen=new Set();let cursor='';
 for(let i=0;i<maxPages;i++){
  const request=new URL(url);if(cursor)request.searchParams.set('pageToken',cursor);
  const result=await get(request,token,check);rows.push(...arr(result[field]));cursor=result.nextPageToken||'';
  if(!cursor)return {rows,complete:true};
  if(seen.has(cursor))throw Error('Paginação inconsistente na fonte Google.');seen.add(cursor);
 }
 return {rows,complete:false};
}
function decode(s){try{const raw=String(s||'').replace(/-/g,'+').replace(/_/g,'/');return new TextDecoder().decode(Uint8Array.from(atob(raw),c=>c.charCodeAt(0)))}catch{return ''}}
function messageLinks(payload){
 const out=[];function visit(p){if(!p)return;if(['text/plain','text/html'].includes(p.mimeType))out.push(...recoverDocIds(decode(p.body?.data)));for(const child of arr(p.parts))visit(child)}visit(payload);return [...new Set(out)];
}
function dateWindow(date){
 const d=new Date(date+'T00:00:00-03:00');if(!Number.isFinite(d.getTime()))throw Error('Data inválida.');
 return {after:Math.floor(d.getTime()/1000),before:Math.floor((d.getTime()+3*86400000)/1000)};
}
async function mailSources(a,check){
 const auth=await loadWorkspaceAuthorization([GMAIL,DRIVE_READONLY_SCOPE]);check();if(!auth.ok)return {message:'Leitura Gmail não autorizada.',docs:[]};
 const window=dateWindow(a.date),url=new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
 url.searchParams.set('q','from:gemini-notes@google.com after:'+window.after+' before:'+window.before+' -in:trash -in:spam');
 url.searchParams.set('maxResults','100');
 const found=await pages(url,auth.token,check,'messages',10),ids=new Set(),docs=[];
 for(const m of found.rows){
  if(!safeId(m.id))continue;
  const item=await get('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+m.id+'?format=full',auth.token,check);
  const from=arr(item.payload?.headers).find(h=>String(h.name).toLowerCase()==='from')?.value||'';
  if(!/^(?:[^<>]*<)?gemini-notes@google\.com>?$/i.test(from.trim()))continue;
  for(const id of messageLinks(item.payload))ids.add(id);
 }
 let failed=0;
 for(const id of ids){
  try{
   const meta=await get('https://www.googleapis.com/drive/v3/files/'+id+'?fields=id,name,mimeType,trashed',auth.token,check);
   if(meta.id!==id||meta.trashed||meta.mimeType!=='application/vnd.google-apps.document')continue;
   const raw=await get('https://www.googleapis.com/drive/v3/files/'+id+'/export?mimeType=text%2Fplain',auth.token,check,'text');
   const info=sourceMeetingInfo(meta.name,raw),ev=parseClinicalSource(raw);
   if(info?.date!==a.date)continue;
   docs.push({id,date:info.date,time:info.time,hasSummary:ev.hasSummary,hasTranscript:ev.hasTranscript,institutional:ev.institutional});
  }catch(error){check();failed++}
 }
 return {message:(found.complete?'Busca concluída.':'Busca parcial: limite de paginação.')+' '+docs.length+' documento(s) da data; '+failed+' indisponível(is). Candidatos não vinculados automaticamente.',docs};
}
async function meetSources(a,check){
 const auth=await loadWorkspaceAuthorization([CALENDAR_SCOPE,MEET]);check();if(!auth.ok)return {message:'Leitura Meet não autorizada.',entries:[],participants:0};
 if(!safeId(a.calendarEventId))return {message:'Sessão sem ID do evento Calendar.',entries:[],participants:0};
 const event=await get('https://www.googleapis.com/calendar/v3/calendars/primary/events/'+a.calendarEventId,auth.token,check);
 const code=String(a.meetUrl||'').match(/^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/i)?.[1];
 if(!code||!a.sessionStartedAt||!a.sessionEndedAt)return {message:'Código Meet ou intervalo real indisponível. Conferência manual necessária.',entries:[],participants:0};
 const url=new URL('https://meet.googleapis.com/v2/conferenceRecords');url.searchParams.set('filter','space.meeting_code = "'+code.toLowerCase()+'"');url.searchParams.set('pageSize','100');
 const conferences=await pages(url,auth.token,check,'conferenceRecords',20);
 if(!conferences.complete)return {message:'Lista de conferências incompleta; nenhum vínculo confirmado.',entries:[],participants:0};
 const match=matchConference({appointment:a,event,conferences:conferences.rows});
 if(!match.ok)return {message:'Conferência não confirmada: '+match.reason,entries:[],participants:0};
 const base='https://meet.googleapis.com/v2/'+match.conferenceName;
 const participants=await pages(base+'/participants?pageSize=100',auth.token,check,'participants',20);
 const transcripts=await pages(base+'/transcripts?pageSize=100',auth.token,check,'transcripts',20);
 let complete=transcripts.complete,entries=[];
 for(const t of transcripts.rows){
  if(!String(t.name).startsWith(match.conferenceName+'/transcripts/')||!safeId(String(t.name).split('/').at(-1)))continue;
  const segment=await pages('https://meet.googleapis.com/v2/'+t.name+'/entries?pageSize=100',auth.token,check,'transcriptEntries',50);
  complete=complete&&segment.complete;
  entries.push(...segment.rows.map(e=>({name:e.name,time:e.startTime||'',speaker:e.participant||'',text:String(e.text||'')})));
 }
 const unique=[...new Map(entries.filter(e=>e.name).map(e=>[e.name,e])).values()].sort((x,y)=>String(x.time).localeCompare(String(y.time)));
 const speakerNames=new Map(participants.rows.map(p=>[p.name,p.signedinUser?.displayName||p.anonymousUser?.displayName||p.phoneUser?.displayName||'Participante']));
 return {message:'Evento Calendar e conferência única compatíveis com o intervalo real. '+(complete?'Leitura das páginas concluída.':'Leitura parcial; limite de paginação.')+' A identidade clínica e a presença efetiva do paciente exigem conferência.',entries:unique.map(e=>({...e,speaker:speakerNames.get(e.speaker)||'Participante'})),participants:participants.rows.length,participantsComplete:participants.complete,transcripts:transcripts.rows.length};
}
function sessionPicker(){
 const p=selectedPatient();if(!p||runtime.locked)return;
 const sessions=arr(data.appointments).filter(a=>a.patientId===p.id&&a.status!=='Cancelada'&&!['Desmarcou','Faltou'].includes(a.attendanceStatus)).sort((x,y)=>(String(y.date)+String(y.time)).localeCompare(String(x.date)+String(x.time)));
 modal('Conferência Calendar · Meet · Gmail',`<p class="small muted">A leitura é somente no navegador. Não grava nem envia transcrições, não cria sessões e não altera prontuários. Use apenas fontes cuja consulta foi autorizada.</p><label>Sessão</label><select id="rm-evidence-session-v400" class="select"><option value="">Selecione</option>${sessions.map(a=>`<option value="${esc(a.id)}">${esc(a.date||'')} · ${esc(a.time||'')} · ${esc(a.status||'')}</option>`).join('')}</select><label class="mt-12"><input id="rm-evidence-consent-v400" type="checkbox"> Tenho autorização clínica para consultar as fontes desta sessão.</label>`,`<button class="btn secondary" data-action="close-modal">Cancelar</button><button class="btn" data-action="evidence-fetch-v400">Conferir fontes</button>`,true);
}
async function fetchEvidence(){
 if(busy||runtime.locked||!runtime.key||!document.getElementById('rm-evidence-consent-v400')?.checked)throw Error('Confirme a autorização e selecione uma sessão.');
 const p=selectedPatient(),id=document.getElementById('rm-evidence-session-v400')?.value||'',key=runtime.key,rev=++epoch;
 if(!p||!id)throw Error('Selecione uma sessão.');
 const check=()=>context(p.id,id,key,rev),a=check();busy=true;
 try{
  const safe=async fn=>{try{return await fn(a,check)}catch(e){check();return {message:String(e.message||'Fonte indisponível.'),entries:[],docs:[]}}};
  const meet=await safe(meetSources),mail=await safe(mailSources);check();
  modal('Evidências da sessão · somente leitura',`<p class="small">${esc(a.date)} · ${esc(a.time||'')}</p><h3>Meet e Calendar</h3><p>${esc(meet.message)}</p><p class="small">Participantes listados: ${Number(meet.participants||0)} · Transcrições localizadas: ${Number(meet.transcripts||0)} · Entradas: ${arr(meet.entries).length}</p>${arr(meet.entries).length?`<details><summary>Consultar entradas da transcrição</summary><div class="mt-12" style="max-height:50vh;overflow:auto">${meet.entries.map(e=>`<p class="small" data-sensitive><strong>${esc(e.speaker)}</strong> · ${esc(e.time)}<br>${esc(e.text)}</p>`).join('')}</div></details>`:''}<h3 class="mt-16">Gmail e Drive</h3><p>${esc(mail.message)}</p>${arr(mail.docs).map(d=>`<p class="small">${esc(d.date)} · ${esc(d.time)} · ${d.institutional?'Possível fonte institucional':d.hasSummary?'Resumo disponível':'Sem resumo válido'} · ${d.hasTranscript?'Com transcrição':'Sem transcrição identificada'} <a href="https://docs.google.com/document/d/${esc(d.id)}/edit" target="_blank" rel="noopener noreferrer">Abrir fonte</a>${d.hasSummary&&!d.institutional?` <button class="btn ghost" data-action="evidence-queue-v400" data-id="${esc(d.id)}">Encaminhar à revisão</button>`:""}</p>`).join('')}<p class="notice mt-12">A transcrição não foi copiada para o prontuário. Confira participante, pertinência clínica e conteúdo antes de gerar ou revisar uma evolução.</p>`,`<button class="btn secondary" data-action="evidence-close-v400">Fechar e descartar visualização</button>`,true);
 }finally{busy=false}
}
function decorate(){
 if(runtime.locked||!runtime.dataReady)return;
 const host=runtime.route==='settings'?(document.getElementById('main-content')||document.querySelector('.content')):runtime.route==='patients'&&runtime.patientTab==='records'?document.getElementById('patient-tab-content'):null;
 if(!host||host.querySelector('#rm-evidence-v400'))return;
 const card=document.createElement('section');card.id='rm-evidence-v400';card.className='card mt-16';
 card.innerHTML=runtime.route==='settings'?'<h3>Fontes clínicas ampliadas</h3><p class="small">Permissões opcionais de leitura Meet e Gmail. O Gmail concede leitura ampla da caixa; esta função consulta apenas notificações Gemini na janela da sessão selecionada. Sem autorização, a integração anterior continua disponível.</p><button class="btn secondary" data-action="workspace-connect-evidence-v400">Autorizar leitura complementar no Google</button>':'<h3>Conferência de evidências</h3><p class="small muted">Confronte Calendar, conferência real, transcrição e relatórios recuperados por e-mail. Nenhum dado é gravado por esta consulta.</p><button class="btn secondary" data-action="evidence-open-v400">Conferir fontes da sessão</button>';
 host.prepend(card);
}
document.addEventListener('click',e=>{const element=e.target.closest?.('[data-action]'),action=element?.dataset.action;if(action==='close-modal'){epoch++;return}if(!['evidence-open-v400','evidence-fetch-v400','evidence-close-v400','evidence-queue-v400'].includes(action))return;e.preventDefault();e.stopImmediatePropagation();if(action==='evidence-open-v400')sessionPicker();if(action==='evidence-fetch-v400')void fetchEvidence().catch(e=>toast(e.message,'error'));if(action==='evidence-close-v400'){epoch++;closeModal()}if(action==='evidence-queue-v400'){const id=String(element.dataset.id||'');if(runtime.locked||!safeId(id)||!confirm('Encaminhar esta fonte à fila de revisão? Isso não vincula paciente nem cria prontuário.'))return;document.dispatchEvent(new CustomEvent('rm:clinical-recovered-source-v400',{detail:{fileId:id}}))}},true);
document.addEventListener('rm:rendered',()=>{epoch++;decorate()});
document.addEventListener('rm:data-ready',decorate);
document.addEventListener('rm:vault-locked',()=>{epoch++;closeModal()});
