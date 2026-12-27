import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as crypt from '../assets/js/crypto.js';
import {normalizeIdentity} from '../assets/js/clinical-intake-core-v310.mjs';
import {resolvePlanReference} from '../assets/js/clinical-value-core-v390.mjs';

const source=name=>readFileSync(new URL('../assets/js/'+name,import.meta.url),'utf8');
const imports=name=>source(name).replace(/^import .*?;\s*$/gm,'');
let serial=0;
async function testModule(code,fixture){
 // Import only the real module logic under test. All I/O is explicitly replaced
 // by a synthetic fixture. No clinical storage, network or global app runtime.
 const name='__fixture_v416_'+(++serial);
 globalThis[name]=fixture;
 try{return await import('data:text/javascript;base64,'+Buffer.from('const fixture=global['+JSON.stringify(name)+'];\n'+code).toString('base64'))}
 finally{delete globalThis[name]}
}
const makePatients=()=>[{id:'p1',name:'Pessoa Sintética Um',preferredName:'Pessoa',code:'FIX-A'},{id:'p2',name:'Pessoa Sintética Dois',preferredName:'Pessoa',code:'FIX-B'}];
const fakeSession={date:'2099-01-10',time:'10:00',createIfMissing:true};
async function intakeFixture(specs,patients=makePatients()){
 const fixture={data:{patients:structuredClone(patients),appointments:[]},runtime:{key:{},locked:false,dataReady:true},writes:0,patch:{schema:'rm-clinical-reconciliation-patch-v1',patients:specs}};
 const mod=await testModule(`
 const {data,runtime}=fixture;
 const normalizeIdentity=fixture.normalizeIdentity,nowISO=()=> '2099-01-01T00:00:00Z',uid=prefix=>prefix+'-fixture-'+(++fixture.serial);
 const loadWorkspaceAuthorization=async()=>({ok:true,token:'fixture-only'}),DRIVE_READONLY_SCOPE='fixture';
 const bulkPutEncryptedAtomic=async batches=>{fixture.writes++;fixture.batches=structuredClone(batches)};
 const fetch=async url=>String(url).includes('/export?')?new Response(JSON.stringify(fixture.patch)):Response.json({files:[{id:'fixture-patch'}]});
 const document={dispatchEvent(){}},window={}; const globalThis=fixture;
 `+imports('clinical-private-create-missing-v351.js')+'\nexport {run};',{...fixture,normalizeIdentity,serial:0});
 // Access the same state from the fixture's public references; use status per run.
 return {mod,data:fixture.data};
}
test('homônimos exigem conferência, sem gravação',async()=>{
 const patients=[{id:'a',name:'Pessoa Sintética'},{id:'b',name:'Pessoa Sintética'}];
 const x=await intakeFixture([{names:['Pessoa Sintética'],createIfMissing:true,sessions:[fakeSession]}],patients);
 const r=await x.mod.run();assert.equal(r.needsReview,1);assert.equal(r.appointments,0);assert.equal(r.patients,0);
 assert.equal(x.data.patients.length,2);assert.equal(x.data.appointments.length,0);
});
test('apelido comum não escolhe a primeira ficha',async()=>{
 const x=await intakeFixture([{names:['Pessoa'],createIfMissing:true,sessions:[fakeSession]}]);
 assert.equal((await x.mod.run()).needsReview,1);assert.equal(x.data.appointments.length,0);
});
test('identificador inequívoco resolve homônimo com o mesmo nome',async()=>{
 const x=await intakeFixture([{names:['Pessoa Sintética'],profile:{name:'Pessoa Sintética',code:'fix-b'},sessions:[fakeSession]}],[{id:'a',name:'Pessoa Sintética',code:'FIX-A'},{id:'b',name:'Pessoa Sintética',code:'FIX-B'}]);
 assert.equal((await x.mod.run()).appointments,1);assert.equal(x.data.appointments[0].patientId,'b');
});
test('identificadores em conflito e nome divergente são bloqueados',async()=>{
 const x=await intakeFixture([]);
 for(const spec of [{code:'FIX-A',profile:{code:'FIX-B'}},{profile:{code:'FIX-A',name:'Pessoa Sintética Dois'}},{names:['Pessoa Sintética Dois'],code:'FIX-A'},{profile:{name:'Pessoa Sintética Um',code:'DIFFERENT'}}])assert.equal(x.mod.resolvePrivatePatient(spec,x.data.patients).state,'review');
});
test('cadastro privado novo e único permanece possível e idempotente',async()=>{
 const spec={names:['Pessoa Nova Fictícia'],createIfMissing:true,profile:{name:'Pessoa Nova Fictícia',code:'NEW'},sessions:[fakeSession]};
 const x=await intakeFixture([spec,structuredClone(spec)],[]);
 let r=await x.mod.run();assert.equal(r.patients,1);assert.equal(r.appointments,1);
 assert.equal(x.data.appointments[0].patientId,x.data.patients[0].id);
 r=await x.mod.run();assert.equal(r.patients,0);assert.equal(r.appointments,0);
});
test('ficha existente por nome único mantém ID e aceita sessão faltante',async()=>{
 const x=await intakeFixture([{names:['Pessoa Sintética Um'],sessions:[fakeSession]}]);
 assert.equal((await x.mod.run()).appointments,1);
 assert.equal(x.data.appointments[0].patientId,'p1');
 assert.equal(x.data.patients.length,2);
});

async function archiveFixture(store){
 const salt=crypt.randomBytes(16),iterations=1000,password='senha-ficticia-para-teste';
 const key=await crypt.deriveKey(password,salt,iterations);
 const vault={salt:crypt.bytesToB64(salt),iterations,verifier:await crypt.makeVerifier(key)};
 const original={id:'fixture',patientId:'fixture-p',date:'2099-01-01',time:'10:00',status:store==='records'?'Finalizado':'Realizada',text:'Conteúdo fictício',attendanceStatus:'Presente'};
 const row={id:original.id,encrypted:await crypt.encryptJson(key,original,store+':'+original.id),protectedDurable:true};
 const f={runtime:{key,locked:false,dataReady:true},vault,row,settings:[],crypt,now:Date.now(),commit:false,original};
 const db=source('database.js'),core=db.slice(db.indexOf('// Deliberate logical archive only.'));
 const stable=db.slice(db.indexOf('function stable(value)'),db.indexOf('export async function vaultExists'));
 const mod=await testModule(`
 const {runtime}=fixture;
 const {deriveKey,b64ToBytes,verifyKey,decryptJson,encryptJson}=fixture.crypt;
 const Date=class extends globalThis.Date{static now(){return fixture.now}};
 const getMeta=async()=>structuredClone(fixture.vault);
 const rawRecord=async(store,id)=>id==='fixture'?structuredClone(fixture.row):null;
 const assertMutationAllowed=()=>{if(runtime.integrityBlocked)throw Error('integrity')};
 const openDatabase=async()=>({transaction(){
  const staged=[];
  return {aborted:false,staged,abort(){this.aborted=true;fixture.commit=false},objectStore(name){return {get(id){return structuredClone(name==='meta'?{value:fixture.vault}:fixture.row)},add(row){staged.push(row)}}}}
 }});
 const requestAsPromise=async value=>value,txDone=tx=>({then(resolve,reject){if(tx.aborted)return reject(Error('aborted'));fixture.settings.push(...tx.staged);fixture.commit=true;return resolve()},catch(){return Promise.resolve()}});
 const getDecryptedById=async(store,id,key)=>decryptJson(key,fixture.settings.find(s=>s.id===id).encrypted,store+':'+id);
 const notifyChange=()=>{};
 `+stable+core,f);
 return {mod,f,password};
}
for(const store of ['records','appointments']){
 const why='Motivo clínico fictício';
 for(const failure of ['sem senha','senha errada','sem motivo','cancelado','expirado','outro registro','cofre bloqueado','revisão alterada','token ausente']){
  test(store+' protege original: '+failure,async()=>{
   const {mod,f,password}=await archiveFixture(store);const q=await mod.beginClinicalArchive(store,'fixture');
   if(failure==='cancelado')mod.cancelClinicalArchive(q.token);
   if(failure==='expirado')f.now=q.expiresAt;
   if(failure==='cofre bloqueado')f.runtime.locked=true;
   if(failure==='revisão alterada')f.row={...f.row,revision:2};
   const before=structuredClone(f.row);
   await assert.rejects(()=>mod.authorizeClinicalArchive(store,failure==='outro registro'?'other':'fixture',failure==='sem senha'?'':failure==='senha errada'?'wrong':password,failure==='sem motivo'?'':why,failure==='token ausente'?undefined:q.token));
   assert.deepEqual(f.row,before);assert.equal(f.settings.length,0);assert.equal(f.commit,false);
  });
 }
 test(store+' senha correta grava autorização cifrada, mantém original e bloqueia repetição',async()=>{
  const {mod,f,password}=await archiveFixture(store);const before=structuredClone(f.row),q=await mod.beginClinicalArchive(store,'fixture');
  const result=await mod.authorizeClinicalArchive(store,'fixture',password,why,q.token);
  assert.equal(result.retention,'original-retained');assert.equal(result.targetId,'fixture');assert.equal(f.settings.length,1);assert.deepEqual(f.row,before);
  assert.equal(f.settings[0].protectedDurable,true);
  assert.ok(!JSON.stringify(f.settings[0]).includes(why));
  await assert.rejects(()=>mod.authorizeClinicalArchive(store,'fixture',password,why,q.token));assert.equal(f.settings.length,1);
 });
}
test('editor exibe plano vigente e proposta, preserva versões e rejeita edição antiga',async()=>{
 const notes=[{id:'approved',patientId:'p',kind:'clinicalPlanReviewedVersion',status:'Validado pelo profissional',reviewRequired:false,versionNumber:1,text:'PLANO_APROVADO',createdAt:'2099-01-01T00:00:00Z'},{id:'draft',patientId:'p',kind:'clinicalPlanReviewedVersion',status:'Rascunho para revisão',reviewRequired:true,versionNumber:2,text:'PROPOSTA_FICTICIA',createdAt:'2099-01-02T00:00:00Z'}];
 const f={data:{notes},runtime:{locked:false,key:{},dataReady:true,route:'patients',patientTab:'plans'},resolvePlanReference,html:'',fields:{'rm-plan-text-v377':{value:'Nova versão sintética bem identificada'},'rm-plan-source-v377':{value:''},'rm-plan-reviewed-v377':{checked:false}},writes:0};
 const mod=await testModule(`
 const {data,runtime,resolvePlanReference}=fixture;
 const selectedPatient=()=>({id:'p',name:'Paciente fictício'}),nowISO=()=> '2099-01-03T00:00:00Z',uid=()=> 'p-v3';
 const bulkPutEncryptedAtomic=async b=>{fixture.writes++;fixture.saved=b[0].values[0]},getDecryptedById=async()=>fixture.saved;
 const modal=()=>{},closeModal=()=>{},toast=()=>{},esc=v=>String(v),window={},globalThis=fixture;
 const host={querySelector:()=>null,prepend:section=>{fixture.html=section.innerHTML}};
 const document={getElementById:id=>id==='patient-tab-content'?host:fixture.fields[id],createElement:()=>({}),addEventListener(){}};
 `+imports('clinical-plan-manual-v377.js')+'\nexport {render,openEditor,save};',f);
 mod.render();assert.match(f.html,/Plano vigente[\s\S]*PLANO_APROVADO[\s\S]*Proposta em revisão[\s\S]*PROPOSTA_FICTICIA/);
 mod.openEditor();await mod.save();assert.equal(f.data.notes.length,3);assert.equal(resolvePlanReference(f.data.notes,'p').approved.id,'approved');
 mod.openEditor();f.data.notes.push({...notes[1],id:'version-other-device',createdAt:'2099-01-04T00:00:00Z'});
 await assert.rejects(()=>mod.save(),/mudou/);assert.equal(f.writes,1);
});

test('substituição de réplica protege registros, presenças, pagamentos e planos, mesmo com outra chave',async()=>{
 const storeNames=['patients','records','appointments','payments','notes','settings'];
 const a=await crypt.deriveKey('synthetic-source',crypt.randomBytes(16),1000);
 const b=await crypt.deriveKey('synthetic-target',crypt.randomBytes(16),1000);
 const values={patients:{id:'p',name:'Pessoa Fictícia'},records:{id:'r',patientId:'p',text:'Texto fictício',status:'Finalizado'},appointments:{id:'s',patientId:'p',attendanceStatus:'Presente'},payments:{id:'f',patientId:'p',status:'Pago'},notes:{id:'n',patientId:'p',text:'Plano fictício'},settings:{id:'archive',kind:'clinical-owner-archive-v1'}};
 const snapshot=async key=>({stores:Object.fromEntries(await Promise.all(storeNames.map(async n=>[n,[{id:values[n].id,encrypted:await crypt.encryptJson(key,values[n],n+':'+values[n].id)}]])))});
 const prev=await snapshot(a), next=await snapshot(b);
 const db=source('database.js');
 const fn=db.slice(db.indexOf('export async function assertPrincipalPreservesHistory'),db.indexOf('export async function replaceLocalFromPrincipalBackup'));
 const stable=db.slice(db.indexOf('function stable(value)'),db.indexOf('export async function vaultExists'));
 const mod=await testModule('const STORE_NAMES=fixture.storeNames;const {decryptJson}=fixture.crypt;const isClinicalArchive=v=>v?.kind==="clinical-owner-archive-v1";'+stable+fn,{storeNames,crypt});
 await mod.assertPrincipalPreservesHistory(prev,next,a,b);
 for(const store of storeNames){
  const missing=structuredClone(next);missing.stores[store]=[];
  await assert.rejects(()=>mod.assertPrincipalPreservesHistory(prev,missing,a,b),/ausente/);
  const divergent=structuredClone(next);divergent.stores[store][0].encrypted=await crypt.encryptJson(b,{...values[store],changed:true},store+':'+values[store].id);
  await assert.rejects(()=>mod.assertPrincipalPreservesHistory(prev,divergent,a,b),/divergente/);
 }
});

test('recuperação privada exige recibo Gemini e vínculo único, nunca finaliza nem sobrescreve',async()=>{
 const patient={id:'p',name:'Pessoa Exemplo',code:'FIX-A'};
 const appt={id:'appt',patientId:'p',date:'2099-01-01',time:'10:00',status:'Realizada',attendanceStatus:'Presente',gemini:{fileId:'fixture_file'}};
 const spec={date:appt.date,time:appt.time,sourceFileId:'fixture_file',text:'Texto clínico sintético de origem verificada',status:'Finalizado'};
 const patch={schema:'rm-clinical-reconciliation-patch-v1',patients:[{names:[patient.name],code:patient.code,records:[spec]}]};
 const f={data:{patients:[patient],appointments:[appt],records:[]},runtime:{key:{}},writes:0,receipt:null};
 const mod=await testModule(`
 const {data,runtime}=fixture,normalizeIdentity=v=>String(v).toLowerCase().trim();
 const isValidatedRecord=r=>r?.status==='Finalizado';
 const selectPrivateRecoveryAppointment=(pid,spec,appointments)=>appointments.find(a=>a.patientId===pid&&a.date===spec.date&&a.gemini.fileId===spec.sourceFileId);
 const selectPrivateRecoveryRecord=(pid,spec,appt,records)=>({record:records.find(r=>r.patientId===pid&&r.appointmentId===appt.id)});
 const nowISO=()=> '2099-01-02T00:00:00Z';
 const getDecryptedById=async(store,id)=>store==='settings'?fixture.receipt:fixture.data.records.find(r=>r.id===id)||fixture.saved||null;
 const bulkPutEncryptedAtomic=async b=>{fixture.writes++;fixture.saved=b[0].values[0]};
 const document={dispatchEvent(){},addEventListener(){}},window={},globalThis=fixture;
 `+imports('clinical-private-record-import-v353.js')+'\nexport {applyPatch};',f);
 const file={id:'private_fixture'};
 assert.equal((await mod.applyPatch(patch,file)).missingSession,1);assert.equal(f.writes,0);
 f.receipt={kind:'gemini-mail-receipt-v1',fileId:'fixture_file',messageId:'fixture_message'};
 f.data.patients.push({...patient,id:'other'});
 assert.equal((await mod.applyPatch(patch,file)).missingPatient,1);assert.equal(f.writes,0);
 f.data.patients.pop();
 assert.equal((await mod.applyPatch(patch,file)).imported,1);assert.equal(f.saved.status,'Rascunho');assert.equal(f.saved.requiresReview,true);assert.equal(f.saved.source.messageId,'fixture_message');
 assert.equal((await mod.applyPatch(patch,file)).skippedFinal,1);assert.equal(f.writes,1);
});
