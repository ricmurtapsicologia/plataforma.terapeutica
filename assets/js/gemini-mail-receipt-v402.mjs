// Only Google Meet/Gemini delivery mail authorizes automatic source processing.
export const GMAIL_NOTES_SENDER='gemini-notes@google.com';
export const GMAIL_NOTES_QUERY='from:gemini-notes@google.com {subject:Anotações subject:Notes} newer_than:30d';
export const GMAIL_HISTORY_QUERY='from:gemini-notes@google.com {subject:Anotações subject:Notes} after:1777604400';
const arr=x=>Array.isArray(x)?x:[];
const header=(message,name)=>arr(message?.payload?.headers).filter(h=>String(h.name).toLowerCase()===name.toLowerCase()).map(h=>String(h.value||''));
function decode(value){
  try{const normalized=String(value||'').replace(/-/g,'+').replace(/_/g,'/');const bytes=Uint8Array.from(atob(normalized),c=>c.charCodeAt(0));return new TextDecoder().decode(bytes)}catch{return''}
}
function bodyParts(payload){
  if(!payload)return[];
  const own=['text/plain','text/html'].includes(payload.mimeType)&&payload.body?.data?[decode(payload.body.data)]:[];
  return [...own,...arr(payload.parts).flatMap(bodyParts)];
}
export function verifiedReceipt(message){
  const from=header(message,'From');
  const subject=header(message,'Subject');
  const auth=header(message,'Authentication-Results')[0]||'';
  if(from.length!==1||subject.length!==1||!message?.id)return[];
  const address=from[0].match(/<([^<>]+)>\s*$/)?.[1]||from[0].trim();
  if(address.toLowerCase()!==GMAIL_NOTES_SENDER||!/^(?:Anotações|Notes)\s*:/i.test(subject[0]))return[];
  if(!/^mx\.google\.com\s*;/i.test(auth)||!/\bdkim=pass\b[^;]*\bheader\.(?:i=@|d=)google\.com\b/i.test(auth)||!/\bdmarc=pass\b[^;]*\bheader\.from=google\.com\b/i.test(auth))return[];
  const urls=bodyParts(message.payload).flatMap(text=>[...text.matchAll(/https:\/\/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]{15,})(?:\/[^\s<>"']*)?/g)].filter(m=>/usp=meet_tnfm_email/i.test(m[0])).map(m=>m[1]));
  return [...new Set(urls)].map(fileId=>({fileId,messageId:message.id}));
}
async function hydrateTextParts(getJson,message,payload){if(!payload)return;const body=payload.body;if(['text/plain','text/html'].includes(payload.mimeType)&&body?.attachmentId&&!body.data){const value=await getJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+encodeURIComponent(message.id)+'/attachments/'+encodeURIComponent(body.attachmentId));if(value?.data)body.data=value.data;}for(const part of arr(payload.parts))await hydrateTextParts(getJson,message,part);}
export async function collectReceipts(getJson,previous={},{historical=false,diagnostics={}}={}){
  const receipts={...previous};let pageToken='';let pages=0;Object.assign(diagnostics,{pages:0,matched:0,cached:0,verifiedMessages:0,rejected:0,readFailures:0});
  do{
    if(++pages>100)throw Error('Limite seguro de paginação atingido; auditoria incompleta, nenhum resultado total certificado.');
    const params=new URLSearchParams({q:historical?GMAIL_HISTORY_QUERY:GMAIL_NOTES_QUERY,maxResults:'100',includeSpamTrash:'true'});if(pageToken)params.set('pageToken',pageToken);
    const result=await getJson('https://gmail.googleapis.com/gmail/v1/users/me/messages?'+params);
    diagnostics.pages=pages;diagnostics.matched+=arr(result.messages).length;
    const seen=new Set(Object.values(receipts));
    for(const m of arr(result.messages)){
      if(!m.id)continue;if(seen.has(m.id)){diagnostics.cached++;continue;}
      try{const message=await getJson('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+encodeURIComponent(m.id)+'?format=full');
        await hydrateTextParts(getJson,message,message.payload);
        const verified=verifiedReceipt(message);if(verified.length)diagnostics.verifiedMessages++;else diagnostics.rejected++;
        for(const receipt of verified)receipts[receipt.fileId]=receipt.messageId;
      }catch(error){diagnostics.readFailures++;if(error?.code==='GMAIL_AUTH')throw error;}
    }
    pageToken=result.nextPageToken||'';
  }while(pageToken);
  return receipts;
}
