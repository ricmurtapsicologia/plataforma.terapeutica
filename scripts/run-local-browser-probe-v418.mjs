// Real-time CDP polling on fresh, local-only synthetic profiles. No cloud data.
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
const browser=process.argv[2];
if(!browser||process.argv.length!==3)throw Error('Informe o Chromium instalado no runner.');
const probes=[
 ['browser-persistence-v271.html',/^P0_BROWSER_PERSISTENCE_PASS$/,1280,800,false],
 ['agenda-browser-v330.html',/^AGENDA_V330_BROWSER_PASS$/,1280,800,false],
 ['agenda-browser-v330.html',/^AGENDA_V330_BROWSER_PASS$/,390,844,false],
 ['session-delete-v418-browser.html',/^SESSION_DELETE_V418_PASS [0-9]+$/,1280,800,true],
 ['session-delete-v418-browser.html',/^SESSION_DELETE_V418_PASS [0-9]+$/,390,844,true],
 ['schedule-retirement-v421-browser.html',/^SCHEDULE_RETIREMENT_V421_PASS [0-9]+$/,1280,800,false,true],
 ['schedule-retirement-v421-browser.html',/^SCHEDULE_RETIREMENT_V421_PASS [0-9]+$/,390,844,false,true]
];
const until=async(fn,ms,label)=>{
 const end=Date.now()+ms;
 while(Date.now()<end){const result=await fn();if(result)return result;await sleep(80)}
 throw Error('Tempo real excedido: '+label);
};
async function run([file,expected,width,height,verifyDelete,verifyRetirement]){
 const profile=await mkdtemp(join(tmpdir(),'rm-synthetic-probe-'));let stderr='',socket,child;
 try{
  child=spawn(browser,['--headless','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']});
  let launchError=null;child.on('error',e=>{launchError=e});child.stderr.on('data',v=>{stderr=(stderr+String(v)).slice(-1500)});
  const port=await until(async()=>{
   if(launchError)throw launchError;if(child.exitCode!==null)throw Error('Chromium encerrou antes do CDP.');
   try{const x=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];return /^\d+$/.test(x)?x:null}catch{return null}
  },30000,'porta local Chromium');
  const page=await until(async()=>{
   const r=await fetch('http://127.0.0.1:'+port+'/json/list').catch(()=>null);
   return r?.ok?(await r.json()).find(x=>x.type==='page'&&x.webSocketDebuggerUrl):null;
  },10000,'target local Chromium');
  const url=new URL(page.webSocketDebuggerUrl);if(!['127.0.0.1','localhost'].includes(url.hostname))throw Error('CDP não local.');
  socket=new WebSocket(url);await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('CDP handshake timeout')),10000);socket.addEventListener('open',()=>{clearTimeout(t);resolve()},{once:true});socket.addEventListener('error',()=>{clearTimeout(t);reject(Error('Falha CDP'))},{once:true})});
  let seq=0;const pending=new Map();
  socket.addEventListener('message',event=>{const msg=JSON.parse(String(event.data));const wait=pending.get(msg.id);if(!wait)return;pending.delete(msg.id);clearTimeout(wait.timer);msg.error?wait.reject(Error(msg.error.message)):wait.resolve(msg.result)});
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Tempo CDP excedido: '+method))},12000);pending.set(id,{timer,resolve,reject});socket.send(JSON.stringify({id,method,params}))});
  const evaluate=async(expression)=>{const out=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(out.exceptionDetails)throw Error('Avaliação sintética falhou: '+(out.exceptionDetails.exception?.description||out.exceptionDetails.text));return out.result?.value};
  await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const nav=await cdp('Page.navigate',{url:'http://127.0.0.1:8765/tests/'+file});if(nav.errorText)throw Error(nav.errorText);
  let lastStatus='';
  const outcome=await until(async()=>{
   try{lastStatus=String(await evaluate("document.getElementById('result')?.textContent||''"))}catch(error){if(/context|navigat/i.test(error.message))return null;throw error}
   if(/FAIL/.test(lastStatus))throw Error(file+': '+lastStatus);
   return expected.test(lastStatus)?lastStatus:null;
  },65000,file+' #result (último estado '+lastStatus+')');
  console.log(file,width+'x'+height,outcome);
  if(verifyDelete||verifyRetirement){
   const click=async selector=>{
    const at=await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Botão ausente');el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    if(!Number.isFinite(at.x)||!Number.isFinite(at.y))throw Error('Controle fora do viewport.');
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:at.x,y:at.y,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:at.x,y:at.y,button:'left',clickCount:1});
   };
   if(verifyDelete){
   await click('[data-action="agenda-delete-request-v330"]');
   await until(()=>evaluate("Boolean(document.querySelector('#agenda-delete-password'))"),10000,'modal senha local');
   if(await evaluate("Boolean(document.querySelector('#modal-root textarea'))"))throw Error('Campo de justificativa inesperado.');
   await evaluate("document.querySelector('#agenda-delete-password').value='SYNTHETIC-TEST-ONLY'");
   await click('[data-action="agenda-delete-confirm-v330"]');
   await until(()=>evaluate("document.querySelector('#toast-region').textContent.includes('Sessão excluída e conferida')"),12000,'confirmação da exclusão sintética');
   if(!await evaluate("window.__fixtureDelete.db.getDecryptedById('appointments','a-ui',window.__fixtureDelete.key).then(x=>!x)"))throw Error('Releitura da sessão sintética não confirmou exclusão.');
   console.log(file,width+'x'+height,'TRUSTED_UI_PASS');
   }else{
    await evaluate("document.querySelector('#rm-schedule-retire-password').value='SYNTHETIC-V421-TEST'");
    await click('[data-action="confirm-inactivate-patient"]');
    await until(()=>evaluate("document.querySelector('#toast-region').textContent.includes('Paciente inativado')"),12000,'confirmação da inativação sintética');
    if(!await evaluate("Promise.all([window.__fixtureRetirement.db.getDecryptedById('patients','p-ui',window.__fixtureRetirement.key),window.__fixtureRetirement.db.getDecryptedById('appointments','ui-future',window.__fixtureRetirement.key)]).then(([p,a])=>p?.status==='Inativo'&&!a)"))throw Error('Releitura sintética da inativação falhou.');
    console.log(file,width+'x'+height,'TRUSTED_RETIREMENT_UI_PASS');
    await evaluate("window.__fixtureRetirement.selectCleanup()");
    await click('#cleanup');
    await until(()=>evaluate("Boolean(document.querySelector('#rm-last-attendance'))"),10000,'modal de revisão do inativo');
    if(await evaluate("document.querySelector('#rm-last-attendance').value!==''||Boolean(document.querySelector('#rm-schedule-retire-password'))"))throw Error('Data de corte não foi deixada para confirmação pelo titular.');
    await evaluate("document.querySelector('#rm-last-attendance').value='2000-01-10'");
    await click('[data-action="review-inactive-schedule"]');
    await until(()=>evaluate("Boolean(document.querySelector('#rm-schedule-retire-password'))"),10000,'prévia com senha da revisão');
    if(!await evaluate("document.querySelector('#modal-root').textContent.includes('1 sessão(ões)')&&document.querySelector('#modal-root').textContent.includes('1 protegida(s)')"))throw Error('Contagem da prévia da revisão incorreta.');
    await evaluate("document.querySelector('#rm-schedule-retire-password').value='SYNTHETIC-V421-TEST'");
    await click('[data-action="confirm-inactivate-patient"]');
    await until(()=>evaluate("document.querySelector('#toast-region').textContent.includes('Agenda revisada')"),12000,'confirmação de revisão sintética');
    if(!await evaluate("Promise.all([window.__fixtureRetirement.db.getDecryptedById('patients','p-ui-inactive',window.__fixtureRetirement.key),...['ui-cutoff','ui-after','ui-protected'].map(id=>window.__fixtureRetirement.db.getDecryptedById('appointments',id,window.__fixtureRetirement.key))]).then(([p,cut,after,prot])=>p?.status==='Inativo'&&Boolean(cut)&&!after&&Boolean(prot))"))throw Error('Releitura sintética da revisão falhou.');
    console.log(file,width+'x'+height,'TRUSTED_CLEANUP_UI_PASS');
   }
  }
 }catch(error){console.error(file,width+'x'+height,error.message);if(stderr)console.error(stderr);throw error}
 finally{
  try{socket?.close()}catch{}
  if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),sleep(2000)])}
  if(child&&child.exitCode===null)child.kill('SIGKILL');
  await rm(profile,{recursive:true,force:true}).catch(()=>{});
 }
}
for(const probe of probes)await run(probe);
