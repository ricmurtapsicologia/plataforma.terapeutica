import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'rm-v408-test-'));
const chrome=spawn(process.argv[2],['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--remote-debugging-port=0','--remote-allow-origins=*','--window-size=1280,960','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(fn,label,ms=25000){let last;const end=Date.now()+ms;while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(120)}throw Error('Timeout: '+label+(last?' · '+last.message:''));}
let socket;let next=0;const pending=new Map();
try{
 const port=await wait(async()=>Number((await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'DevTools port');
 const target=await wait(async()=>{const list=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();return list.find(x=>x.type==='page');},'browser page');
 socket=new WebSocket(target.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
 socket.addEventListener('message',e=>{const x=JSON.parse(e.data);const p=pending.get(x.id);if(!p)return;pending.delete(x.id);clearTimeout(p.timer);x.error?p.reject(Error(x.error.message)):p.resolve(x.result);});
 function call(method,params={}){return new Promise((resolve,reject)=>{const id=++next;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});}
 async function ev(expression){const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
 async function click(selector){const b=await wait(()=>ev('(()=>{const b=document.querySelector('+JSON.stringify(selector)+');if(!b||b.disabled)return null;b.scrollIntoView({block:"center",behavior:"instant"});const r=b.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)?.closest('+JSON.stringify(selector)+')===b?{x,y}:null})()'),'button '+selector);await call('Input.dispatchMouseEvent',{type:'mouseMoved',...b});const hit=await ev('document.elementFromPoint('+b.x+','+b.y+')?.closest('+JSON.stringify(selector)+')!==null&&Boolean(document.elementFromPoint('+b.x+','+b.y+'))');assert.equal(hit,true,'Control covered: '+selector);await call('Input.dispatchMouseEvent',{type:'mousePressed',...b,button:'left',clickCount:1});await call('Input.dispatchMouseEvent',{type:'mouseReleased',...b,button:'left',clickCount:1});}
 await call('Page.enable');
 await call('Page.navigate',{url:'http://127.0.0.1:8765/index.html#settings'});
 await wait(()=>ev('Boolean(document.querySelector("#access-password:not(:disabled)"))'),'login');
 await ev('document.querySelector("#access-password").value="synthetic-v408-test-only";document.querySelector("[data-access-action=login]").click();true');
 await wait(()=>ev('window.__rmDataReady===true'),'data ready',45000);
 await wait(()=>ev('Boolean(document.querySelector("#rm-clinical-central-v408 [data-action=gemini-reconcile-v270]"))'),'central recovery');
 assert.equal(await ev('document.querySelectorAll("#rm-clinical-central-v408 [data-action=gemini-reconcile-v270]").length'),1);
 assert.equal(await ev('document.querySelector("#rm-settings-advanced-v408").open'),false);
 for(const file of ['database.js','secure-sync-v260.js','drive-appdata-storage-v260.js','sync-merge-v260.mjs','clinical-reconcile-v270.js','gemini-mail-receipt-v402.mjs']){
  const urls=await ev('Array.from(new Set(performance.getEntriesByType("resource").map(x=>x.name).filter(x=>new URL(x).pathname.endsWith("/'+file+'"))))');
  assert.equal(urls.length,1,'duplicate or missing runtime '+file+' '+JSON.stringify(urls));
  assert.ok(urls[0].includes('rev='+(file==='secure-sync-v260.js'?'replica-v415':file==='database.js'?'clinical-guard-v417':file==='drive-appdata-storage-v260.js'?'vault-inventory-v411':file==='sync-merge-v260.mjs'?'private-sync-v409':['clinical-reconcile-v270.js','clinical-source-precedence-v401.mjs'].includes(file)?'clinical-integrity-v410':'clinical-runtime-v408')),'uncached revision not loaded: '+file);
 }
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:800,deviceScaleFactor:1,mobile:false});
 await ev('window.__rmNavigate("today");true');
 await wait(()=>ev('Boolean(document.querySelector(".bp-hero"))'),'blueprint home');
 assert.equal(await ev('getComputedStyle(document.querySelector(".bp-mobile-nav")).display'),'grid');
 await click('.bp-mobile-nav [data-route="records"]');
 await wait(()=>ev('document.querySelector("#main-content h1")?.textContent==="Prontuários"'),'record queue');
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 assert.equal(await ev('getComputedStyle(document.querySelector(".bp-mobile-nav")).display'),'none');
 await click('.sidebar [data-route="today"]');
 await wait(()=>ev('Boolean(document.querySelector(".bp-home-grid"))'),'desktop blueprint home');
 console.log('BLUEPRINT_V21_BROWSER_PASS');
 await ev('window.__rmNavigate("settings");true');
 await wait(()=>ev('Boolean(document.querySelector("#rm-clinical-central-v408 [data-action=gemini-reconcile-v270]"))'),'settings restored');
 await click('#rm-clinical-central-v408 [data-action=vault-gateway-all-v406]');
 try{await wait(()=>ev('document.querySelector("#modal-title")?.textContent.includes("Auditoria local do cofre")'),'trusted audit click');}catch(error){console.error('AUDIT DIAGNOSTIC',await ev('({status:document.querySelector("#rm-vault-audit-status")?.textContent,modal:document.querySelector("#modal-title")?.textContent,boot:window.__rmBootErrors})'));throw error;}
 await click('#modal-root [data-action=close-modal]');
 await click('#rm-clinical-central-v408 [data-action=gemini-reconcile-v270]');
 try{await wait(()=>ev('document.querySelector("#rm-gemini-manual-result")?.textContent.includes("Renove o Google Workspace")&&!document.querySelector("#rm-gemini-clinical [data-action=gemini-reconcile-v270]")?.disabled'),'explicit missing authorization');}catch(error){console.error('AUTHORIZATION DIAGNOSTIC',await ev('({manual:document.querySelector("#rm-gemini-manual-result")?.textContent,status:document.querySelector("#rm-gemini-clinical [role=status]")?.textContent,syncApplying:window.__rmSyncApplying,modal:document.querySelector("#modal-title")?.textContent,boot:window.__rmBootErrors})'));throw error;}
 // Synthetic, local-only test. No real account, token, Google call, or clinical data.
 await ev('(async()=>{const {runtime,data,savePreference}=await import("./assets/js/state.js");const {putEncrypted}=await import("./assets/js/database.js");const {encryptJson}=await import("./assets/js/crypto.js");savePreference("professionalName","Profissional Teste");const patient={id:"p-v408-fixture",name:"Marina Exemplo",preferredName:"Marina",status:"Ativo",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};await putEncrypted("patients",patient,runtime.key);data.patients.push(patient);const scopes=["https://www.googleapis.com/auth/drive.readonly","https://www.googleapis.com/auth/gmail.readonly"];const token=await encryptJson(runtime.key,{token:"synthetic-local-token",expiresAt:Date.now()+3600000,scope:scopes.join(" ")},"google-calendar-token");localStorage.setItem("rm.google.calendar.token.v1",JSON.stringify(token));const fileId="synthetic_v408_document_12345",msgId="synthetic_v408_message";const link="https://docs.google.com/document/d/"+fileId+"/edit?usp=meet_tnfm_email";const msg={id:msgId,payload:{mimeType:"text/plain",headers:[{name:"From",value:"Gemini <gemini-notes@google.com>"},{name:"Subject",value:"Anotações: reunião de teste"},{name:"Authentication-Results",value:"mx.google.com; dkim=pass header.i=@google.com; dmarc=pass header.from=google.com;"}],body:{data:btoa(link).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"")}}};const transcript="Resumo\\nSessão clínica inteiramente sintética para teste de persistência. O participante descreveu uma rotina fictícia de atividades; o profissional revisou a tarefa e combinou um exercício de organização para a próxima sessão.\\nPróximas etapas\\nRevisar a tarefa sintética de organização.\\nDetalhes\\nO profissional discutiu planejamento de atividades.\\nTranscrição\\nProfissional Teste: Olá, Marina! Como vai?\\nConta Familiar: Tudo bem, vamos começar.\\nA transcrição foi encerrada após 00:50:00";const nativeFetch=window.fetch.bind(window);window.__rmV408Requests=[];window.fetch=async(input,opts)=>{const u=new URL(typeof input==="string"?input:input.url||String(input),location.href);if(u.hostname==="gmail.googleapis.com"){window.__rmV408Requests.push(u.href);if(u.pathname.endsWith("/messages"))return Response.json({messages:[{id:msgId}]});if(u.pathname.endsWith("/"+msgId))return Response.json(msg);}if(u.hostname==="www.googleapis.com"&&u.pathname.includes("/drive/v3/files/"+fileId)){if(u.pathname.endsWith("/export"))return new Response(transcript);return Response.json({id:fileId,name:"Reunião em 2026/12/15 19:02 GMT-03:00 - Anotações do Gemini",mimeType:"application/vnd.google-apps.document",trashed:false,modifiedTime:"2026-12-15T23:00:00Z"});}if(u.hostname.endsWith("googleapis.com"))return new Response("synthetic test: endpoint not used",{status:403});return nativeFetch(input,opts);};return true;})()');
 const beforeManual=Number(await ev('document.querySelector("#rm-gemini-manual-result")?.dataset.request||0'));
 await click('#rm-clinical-central-v408 [data-action=gemini-reconcile-v270]');
 await wait(()=>ev('Number(document.querySelector("#rm-gemini-manual-result")?.dataset.request||0)>'+beforeManual),'manual request acknowledged');
 try{await wait(()=>ev('document.querySelector("#modal-title")?.textContent.includes("Recuperação de prontuários pelo Gmail")'),'trusted recovery completion',35000);}catch(error){console.error('SYNTHETIC RECOVERY DIAGNOSTIC',await ev('({status:document.querySelector("#rm-gemini-clinical [role=status]")?.textContent,section:document.querySelector("#rm-gemini-clinical")?.textContent,modal:document.querySelector("#modal-title")?.textContent,requests:window.__rmV408Requests?.length,toast:document.querySelector("#toast-region")?.textContent,bootErrors:window.__rmBootErrors})'));throw error;}
 const snapshot=await ev('(async()=>{const {runtime}=await import("./assets/js/state.js");const {getAllDecrypted}=await import("./assets/js/database.js");const records=(await getAllDecrypted("records",runtime.key)).filter(x=>x.patientId==="p-v408-fixture");const sessions=(await getAllDecrypted("appointments",runtime.key)).filter(x=>x.patientId==="p-v408-fixture");return {records:records.map(x=>({id:x.id,status:x.status,appointmentId:x.appointmentId})),sessions:sessions.map(x=>({id:x.id,attendanceStatus:x.attendanceStatus})),historical:window.__rmV408Requests.some(x=>new URL(x).searchParams.get("includeSpamTrash")==="true"&&new URL(x).searchParams.get("q")?.includes("after:"))};})()');
 assert.equal(snapshot.records.length,1,JSON.stringify(snapshot));assert.equal(snapshot.records[0].status,'Rascunho IA');assert.equal(snapshot.sessions.length,1);assert.equal(snapshot.sessions[0].attendanceStatus,'Presente');assert.equal(snapshot.records[0].appointmentId,snapshot.sessions[0].id);assert.equal(snapshot.historical,true);
 await click('#modal-root [data-action=close-modal]');
 await click('#rm-clinical-central-v408 [data-action=gemini-reconcile-v270]');
 await wait(()=>ev('document.querySelector("#modal-title")?.textContent.includes("Recuperação de prontuários pelo Gmail")'),'idempotent recovery',35000);
 assert.equal(await ev('(async()=>{const {runtime}=await import("./assets/js/state.js");const {getAllDecrypted}=await import("./assets/js/database.js");return (await getAllDecrypted("records",runtime.key)).filter(x=>x.patientId==="p-v408-fixture").length})()'),1);
 await click('#modal-root [data-action=close-modal]');
 await click('#rm-clinical-central-v408 [data-action=export-backup]');
 await wait(()=>ev('(async()=>{const {getMeta}=await import("./assets/js/database.js");return Boolean(await getMeta("lastBackupAt"));})()'),'trusted backup button');
 const replacement=await ev(`(async()=>{
  const db=await import('./assets/js/database.js'),{runtime,STORE_NAMES}=await import('./assets/js/state.js'),cryptoApi=await import('./assets/js/crypto.js');
  // Match the real recovery handler: pause concurrent reconciliation and clinical writes before capturing the destination.
  globalThis.__rmSyncApplying=true;runtime.integrityBlocked=true;
  const password='synthetic-notebook-password',salt=cryptoApi.randomBytes(16),key=await cryptoApi.deriveKey(password,salt,310000);
  const payload={format:'rm-local-backup',version:4,exportedAt:new Date().toISOString(),meta:{vault:{salt:cryptoApi.bytesToB64(salt),iterations:310000,verifier:await cryptoApi.makeVerifier(key)},syncTombstones:[]},stores:Object.fromEntries(STORE_NAMES.map(n=>[n,[]]))};
  const p={id:'synthetic-principal-only',name:'Synthetic principal',patientId:'',updatedAt:new Date().toISOString()};
  payload.stores.patients=[{id:p.id,patientId:'',updatedAt:p.updatedAt,encrypted:await cryptoApi.encryptJson(key,p,'patients:'+p.id)}];
  const old=await db.exportRawDatabase();
  let denied=false;try{await db.replaceLocalFromPrincipalBackup(payload,'wrong',{confirmed:true,expectedLocal:old})}catch{denied=true}
  const unchanged=db.sameLocalSnapshot(old,await db.exportRawDatabase());
  let lossBlocked=false;try{await db.replaceLocalFromPrincipalBackup(payload,password,{confirmed:true,expectedLocal:old})}catch(error){lossBlocked=String(error.message).includes('histórico local ausente')}
  const lossUnchanged=db.sameLocalSnapshot(old,await db.exportRawDatabase());
  for(const name of STORE_NAMES)for(const row of old.stores[name]||[]){
   const value=await cryptoApi.decryptJson(runtime.key,row.encrypted,name+':'+row.id);
   payload.stores[name].push({...row,encrypted:await cryptoApi.encryptJson(key,value,name+':'+row.id)});
  }
  const result=await db.replaceLocalFromPrincipalBackup(payload,password,{confirmed:true,expectedLocal:old});
  const archive=await db.latestPrincipalReplacementArchive(),active=await db.exportRawDatabase();
  return {denied,unchanged,lossBlocked,lossUnchanged,archived:db.sameLocalSnapshot(old,archive),equivalent:db.sameLocalSnapshot(payload,active),patients:result.counts.patients};
 })()`);
 assert.deepEqual(replacement,{denied:true,unchanged:true,lossBlocked:true,lossUnchanged:true,archived:true,equivalent:true,patients:2});
 console.log('PRINCIPAL_REPLICA_RESTORE_PASS');
 console.log('CLINICAL_SETTINGS_V408_BROWSER_PASS: canonical modules, audit, missing permission, Gmail fixture recovery, idempotence, backup');
}finally{socket?.close();chrome.kill();await sleep(500);await fs.rm(profile,{recursive:true,force:true}).catch(()=>{});}
