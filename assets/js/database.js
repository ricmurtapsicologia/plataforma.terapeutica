import {STORE_NAMES,SCHEMA_VERSION,runtime,todayISO} from './state.js';
import {durableMergeDecision} from './clinical-durability-policy-v404.mjs';
import {isSubstantiveRecord,isPlaceholderRecord,isExplicitTestArtifact} from './clinical-documentation-policy-v374.mjs';
import {evidenceRank} from './clinical-source-precedence-v401.mjs';
import {protectedSession} from './weekly-schedule-v414.mjs';
import {encryptJson,decryptJson,bytesToB64,b64ToBytes,randomBytes,deriveKey,makeVerifier,verifyKey,sha256} from './crypto.js';

const DB_NAME='richelmy-plataforma-db-v2';
const DB_VERSION=4;
const NEW_VAULT_ITERATIONS=600000;
const CRITICAL_CLINICAL_STORES=new Set(['patients','appointments','records','notes','formulations','payments']);
let dbPromise=null;

function integrityFailure(storeName,row,error){
  const item={storeName,id:String(row?.id||''),code:'DECRYPT_FAILED',at:new Date().toISOString()};
  if(CRITICAL_CLINICAL_STORES.has(storeName)){
    runtime.integrityBlocked=true;
    runtime.integrityErrors=[...(Array.isArray(runtime.integrityErrors)?runtime.integrityErrors:[]).filter(x=>!(x?.storeName===item.storeName&&x?.id===item.id)),item];
    document.dispatchEvent(new CustomEvent('rm:data-integrity-blocked',{detail:{storeName,code:item.code,count:runtime.integrityErrors.length}}));
    const out=new Error('Integridade clínica bloqueada em '+storeName+'. Um registro cifrado não pôde ser lido; nenhuma mutação clínica deve continuar até recuperação segura.');
    out.code='CLINICAL_DATA_INTEGRITY';
    out.storeName=storeName;
    out.cause=error;
    return out;
  }
  return null;
}
function assertMutationAllowed(){
  if(runtime.integrityBlocked){
    const error=new Error('Gravação bloqueada: a plataforma detectou falha de integridade em dados clínicos. Execute recuperação segura antes de alterar dados.');
    error.code='CLINICAL_DATA_INTEGRITY';
    throw error;
  }
}

function notifyChange(storeName,id='',kind='put'){
  if(globalThis.__rmSyncApplying)return;
  document.dispatchEvent(new CustomEvent('rm:local-data-changed',{detail:{storeName,id,kind,at:new Date().toISOString()}}));
}

export function resetDatabaseConnection(){dbPromise=null;}
export function openDatabase(){
  if(dbPromise)return dbPromise;
  dbPromise=new Promise((resolve,reject)=>{
    let settled=false;
    const fail=err=>{if(settled)return;settled=true;dbPromise=null;reject(err)};
    const req=indexedDB.open(DB_NAME,DB_VERSION);
    req.onupgradeneeded=()=>{
      const db=req.result;
      if(!db.objectStoreNames.contains('meta'))db.createObjectStore('meta',{keyPath:'key'});
      for(const name of STORE_NAMES){
        if(!db.objectStoreNames.contains(name)){
          const store=db.createObjectStore(name,{keyPath:'id'});
          store.createIndex('patientId','patientId',{unique:false});
          store.createIndex('updatedAt','updatedAt',{unique:false});
        }
      }
    };
    req.onsuccess=()=>{
      if(settled){try{req.result.close()}catch{};return}
      settled=true;
      const db=req.result;
      db.onversionchange=()=>{try{db.close()}catch{};dbPromise=null};
      db.onclose=()=>{dbPromise=null};
      resolve(db);
    };
    req.onerror=()=>fail(req.error||new Error('Falha ao abrir os dados locais.'));
    req.onblocked=()=>fail(new Error('A atualização dos dados locais foi bloqueada por outra aba. Feche outras abas desta plataforma e tente novamente.'));
  });
  return dbPromise;
}
const requestAsPromise=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error||new Error('Falha na operação local.'))});
const txDone=tx=>new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error||new Error('Falha na transação local.'));tx.onabort=()=>reject(tx.error||new Error('Transação interrompida.'))});

export async function getMeta(key){const db=await openDatabase(),tx=db.transaction('meta','readonly'),done=txDone(tx),value=await requestAsPromise(tx.objectStore('meta').get(key));await done;return value?.value}
export async function setMeta(key,value){const db=await openDatabase(),tx=db.transaction('meta','readwrite'),done=txDone(tx);tx.objectStore('meta').put({key,value});await done}
export async function getAllMeta(){const db=await openDatabase(),tx=db.transaction('meta','readonly'),done=txDone(tx),all=await requestAsPromise(tx.objectStore('meta').getAll());await done;return Object.fromEntries(all.map(x=>[x.key,x.value]))}

const tombKey=(store,id)=>store+':'+id;
const permanentTomb=t=>t?.permanent===true;
const isOwnerSessionTomb=t=>t?.storeName==='appointments'&&t?.permanent===true&&t?.ownerSessionDelete===true;
function retainTombstones(list){return [...list.filter(permanentTomb),...list.filter(t=>!permanentTomb(t)).slice(-10000)]}
async function readTombstonesIn(tx){const saved=await requestAsPromise(tx.objectStore('meta').get('syncTombstones'));return Array.isArray(saved?.value)?saved.value:[]}
function writeTombstonesIn(tx,list){tx.objectStore('meta').put({key:'syncTombstones',value:retainTombstones(list)})}
async function clearTombstone(storeName,id){return clearTombstones([{storeName,id}])}
async function clearTombstones(entries){
  const keys=new Set(entries.filter(x=>x?.storeName&&x?.id).map(x=>tombKey(x.storeName,x.id)));
  if(!keys.size)return;
  const db=await openDatabase(),tx=db.transaction('meta','readwrite'),done=txDone(tx),current=await readTombstonesIn(tx);
  const next=current.filter(t=>permanentTomb(t)||!keys.has(tombKey(t.storeName,t.id)));
  if(next.length!==current.length)writeTombstonesIn(tx,next);
  await done;
}
function withDeletedTombstone(current,storeName,id,permanent=false){
  const existing=current.find(t=>t.storeName===storeName&&t.id===id&&permanentTomb(t));
  return [...current.filter(t=>t.storeName!==storeName||t.id!==id),existing||{storeName,id,deletedAt:new Date().toISOString(),...(permanent?{permanent:true}:{})}];
}
async function recordTombstone(storeName,id){
  if(!id)return;
  const db=await openDatabase(),tx=db.transaction('meta','readwrite'),done=txDone(tx);
  writeTombstonesIn(tx,withDeletedTombstone(await readTombstonesIn(tx),storeName,id));
  await done;
}
async function assertNoPermanentWrites(tx,entries,done){
  const existing=await readTombstonesIn(tx),blocked=new Set(existing.filter(permanentTomb).map(t=>tombKey(t.storeName,t.id))),retiredPatients=new Set(existing.filter(t=>t.storeName==='patients'&&t.permanent&&t.retiredFixture).map(t=>t.id));
  const deletedSessions=new Set(existing.filter(isOwnerSessionTomb).flatMap(t=>[t.id,t.ownerSessionKey].filter(Boolean)));
  const deletedCalendar=new Set(existing.filter(isOwnerSessionTomb).map(t=>t.ownerCalendarEventId).filter(Boolean));
  if(entries.some(e=>(e.storeName==='appointments'&&deletedCalendar.has(e.value?.calendarEventId))||blocked.has(tombKey(e.storeName,e.id))||(RETIRED_LINK_STORES.has(e.storeName)&&e.value?.patientId&&retiredPatients.has(e.value.patientId))||([e.value?.appointmentId,e.value?.clinicalSessionId,e.value?.sessionId,...(Array.isArray(e.value?.appointmentIds)?e.value.appointmentIds:[])].some(id=>deletedSessions.has(id))))){tx.abort();await done.catch(()=>{});throw Error('Gravação recusada: identificador excluído definitivamente.')}
}

function validateWrite(storeName,value){
  assertMutationAllowed();
  if(!STORE_NAMES.includes(storeName))throw new Error('Área de dados inválida.');
  if(!value?.id)throw new Error('Registro sem identificador.');
}
// Exact, user-confirmed synthetic test names only; no fuzzy matching or real names.
const RETIRED_TEST_FIXTURES=new Set(['agageg','gegwegwe','hrehrh','hwwhwh','wafwafwgwg']);
const normalizedFixtureName=value=>String(value||'').normalize('NFKC').trim().toLowerCase();
export function isRetiredSyntheticPatient(patient){
 return Boolean(patient&&patient.status!=='Profissional'&&[patient.name,patient.preferredName].some(name=>RETIRED_TEST_FIXTURES.has(normalizedFixtureName(name))));
}
const RETIRED_LINK_STORES=new Set(['appointments','records','notes','formulations','goals','tasks','materials','documents','payments','consents','communications']);
// Scan decrypted patient identities before accepting a snapshot; persist tombstones for every exact match.
export async function sanitizeRetiredPatientSnapshot(snapshot,key){
 if(!key||!snapshot?.stores||!snapshot.meta)return{snapshot,removed:0,patientIds:[]};
 const ids=new Set((snapshot.meta.syncTombstones||[]).filter(t=>t.storeName==='patients'&&t.permanent===true&&t.retiredFixture===true).map(t=>t.id));
 let matched=0;const matchedIds=new Set();
 for(const row of snapshot.stores.patients||[]){
   if(ids.has(row.id))continue;
   const value=await decryptJson(key,row.encrypted,'patients:'+row.id);
   if(value?.id!==row.id)throw Error('Identidade cifrada de paciente inconsistente.');
   if(isRetiredSyntheticPatient(value)){ids.add(row.id);matchedIds.add(row.id);matched++}
 }
 // Never remove a patient or any linked data when a durable clinical row exists.
 for(const name of ['records','appointments','payments'])for(const row of snapshot.stores[name]||[]){if(ids.has(row.patientId)&&(row.protectedFinal||row.protectedDurable)){ids.delete(row.patientId);matchedIds.delete(row.patientId);}}
 if(!ids.size)return{snapshot,removed:0,patientIds:[]};
 const next={...snapshot,meta:{...snapshot.meta},stores:{...snapshot.stores}};
 let tombs=Array.isArray(snapshot.meta.syncTombstones)?[...snapshot.meta.syncTombstones]:[];
 let removed=0;
 for(const name of STORE_NAMES){
   if(name!=='patients'&&!RETIRED_LINK_STORES.has(name))continue;
   next.stores[name]=(snapshot.stores[name]||[]).filter(row=>{
      const hit=name==='patients'?ids.has(row.id):ids.has(row.patientId);
      if(hit){if(row.protectedFinal||row.protectedDurable)throw Error('Limpeza suspensa: registro consolidado vinculado a cadastro de teste.');removed++;tombs=withDeletedTombstone(tombs,name,row.id,true)}
      return !hit;
   });
 }
 for(const id of matchedIds){tombs=withDeletedTombstone(tombs,'patients',id,true).map(t=>t.storeName==='patients'&&t.id===id?{...t,retiredFixture:true}:t)}
 next.meta.syncTombstones=retainTombstones(tombs);
 return{snapshot:next,removed,patientIds:[...ids]};
}
// Remove test records atomically, before rendering. Never rewrite unrelated stores or rows.
export async function purgeRetiredPatientsBeforeRead(key){
 if(!key)return 0;assertMutationAllowed();
 const raw=await exportRawDatabase(),marked=await annotateValidatedRecords(raw,key),clean=await sanitizeRetiredPatientSnapshot(marked,key);
 if(!clean.removed)return 0;
 const db=await openDatabase(),names=['meta',...STORE_NAMES],tx=db.transaction(names,'readwrite'),done=txDone(tx);
 let tombs=await readTombstonesIn(tx);
 const expected=new Map();
 for(const name of STORE_NAMES){
   const kept=new Set((clean.snapshot.stores[name]||[]).map(row=>row.id));
   for(const row of raw.stores[name]||[])if(!kept.has(row.id))expected.set(tombKey(name,row.id),{name,row});
 }
 // Refuse a concurrent change; retry on the next load rather than delete a changed identity.
 for(const {name,row} of expected.values()){
   const current=await requestAsPromise(tx.objectStore(name).get(row.id));
   if(current&&JSON.stringify(current)!==JSON.stringify(row)){tx.abort();await done.catch(()=>{});throw Error('Cadastro mudou durante a limpeza de teste. Recarregue a plataforma.')}
 }
 for(const {name,row} of expected.values()){
   tx.objectStore(name).delete(row.id);tombs=withDeletedTombstone(tombs,name,row.id,true);
 }
 const fixtureIds=new Set(clean.patientIds);tombs=tombs.map(t=>t.storeName==='patients'&&fixtureIds.has(t.id)?{...t,retiredFixture:true}:t);
 writeTombstonesIn(tx,tombs);await done;
 for(const name of new Set([...expected.values()].map(x=>x.name)))notifyChange(name,'','permanent-test-purge');
 return expected.size;
}
export const isValidatedRecord=r=>Boolean(r&&(['Finalizado','Validado','Aprovado'].includes(r.status)||r.validatedByProfessional===true||r.professionalValidatedAt));
function validatedRecordUnchanged(before,after){
 if(!isValidatedRecord(before))return true;
 if(!isValidatedRecord(after))return false;
 const strip=r=>Object.fromEntries(Object.entries(r).filter(([k])=>!['updatedAt','addenda'].includes(k)));
 const old=Array.isArray(before.addenda)?before.addenda:[],next=Array.isArray(after.addenda)?after.addenda:[];
 return stable(strip(before))===stable(strip(after))&&old.every((a,i)=>stable(a)===stable(next[i]));
}
async function rawRecord(store,id){const db=await openDatabase(),tx=db.transaction(store,'readonly'),done=txDone(tx),row=await requestAsPromise(tx.objectStore(store).get(id));await done;return row||null}
const DURABLE_STORES=new Set(['records','appointments','payments','settings']);
const isClinicalArchive=v=>['clinical-owner-archive-v1','clinical-owner-session-delete-v1','clinical-owner-schedule-retirement-v1'].includes(v?.kind);
const present=v=>['Presente','Compareceu'].includes(v?.attendanceStatus);
export function isDurableClinicalValue(store,value){
 if(!value)return false;
 if(store==='settings')return isClinicalArchive(value);
 if(store==='records')return isValidatedRecord(value)||(!isPlaceholderRecord(value)&&Boolean(String(value.text||'').trim()));
 if(store==='appointments')return present(value)||evidenceRank(value)>=2||value.paymentReconciled===true||(!isExplicitTestArtifact(value)&&(value.status==='Confirmada'||Boolean(value.sessionEndedAt&&value.clinicalSessionState==='Encerrada')));
 if(store==='payments')return value.status==='Pago';
 return false;
}
async function protectValidatedWrite(store,value,key){
 if(store==='patients'){
  const raw=await rawRecord(store,value.id);
  if(raw){const before=await decryptJson(key,raw.encrypted,store+':'+value.id);
   if(before.status!=='Inativo'&&value.status==='Inativo')throw Error('Use Inativar paciente na ficha para conferir a agenda e confirmar com a senha local.');
   if(before.status==='Inativo'&&!['Inativo','Encerrado','Arquivado'].includes(value.status)&&(value.status!=='Ativo'||!value.reactivatedAt||value.reactivatedAt===before.reactivatedAt))throw Error('Use Reativar paciente na ficha.');
  }
  return raw;
 }
 if(!DURABLE_STORES.has(store))return undefined;
 const raw=await rawRecord(store,value.id);
 if(store==='settings'&&isClinicalArchive(value))throw Error('Arquivamento clínico exige reautenticação individual.');
 if(raw){const before=await decryptJson(key,raw.encrypted,store+':'+value.id);
  if(store==='settings'&&isClinicalArchive(before))throw Error('Registro de arquivamento clínico imutável.');
  if(store==='records'&&!validatedRecordUnchanged(before,value))throw Error('Prontuário validado é imutável. Acrescente um adendo.');
  if(store==='records'&&isDurableClinicalValue(store,before)&&!isDurableClinicalValue(store,value))throw Error('Prontuário existente não pode retornar a vazio ou marcador.');
  if(store==='appointments'&&((present(before)&&(!present(value)||value.status==='Cancelada'))||(evidenceRank(before)>=2&&evidenceRank(value)<2)||(before.paymentReconciled===true&&value.paymentReconciled!==true)))throw Error('Presença ou pagamento confirmado não pode ser revertido automaticamente.');
  if(store==='appointments'&&(present(before)||evidenceRank(before)>=2)&&['patientId','date','time'].some(k=>before[k]&&String(before[k])!==String(value[k]||'')))throw Error('Sessão realizada não pode ser remarcada ou reatribuída automaticamente.');
  if(store==='payments'&&before.status==='Pago'&&value.status!=='Pago')throw Error('Pagamento confirmado não pode ser revertido automaticamente.');
 }
 return raw;
}
async function assertRecordWriteVersions(tx,entries,done){
 for(const e of entries.filter(x=>DURABLE_STORES.has(x.storeName)||x.storeName==='patients')){
  const current=await requestAsPromise(tx.objectStore(e.storeName).get(e.id));
  if(stable(current||null)!==stable(e.previousRecord||null)){tx.abort();await done.catch(()=>{});throw Error('Registro clínico ou financeiro alterado em outra operação. Reabra o registro.')}
 }
}
export async function annotateValidatedRecords(snapshot,key){
 if(!key)return snapshot;
 const records=await Promise.all((snapshot.stores.records||[]).map(async row=>{
  const value=await decryptJson(key,row.encrypted,'records:'+row.id);
  if(row.protectedFinal&&!isValidatedRecord(value))throw Error('Inconsistência na proteção de prontuário validado.');return isValidatedRecord(value)?{...row,protectedFinal:true}:row;
 }));
 const stores={...snapshot.stores,records};const protectedKeys=new Set();
 for(const store of DURABLE_STORES){stores[store]=await Promise.all((stores[store]||[]).map(async row=>{const value=await decryptJson(key,row.encrypted,store+':'+row.id);const durable=row.protectedDurable===true||isDurableClinicalValue(store,value);if(durable)protectedKeys.add(tombKey(store,row.id));return durable?{...row,protectedDurable:true}:row;}));}
 return {...snapshot,stores,meta:{...snapshot.meta,syncTombstones:(snapshot.meta.syncTombstones||[]).filter(t=>!protectedKeys.has(tombKey(t.storeName,t.id)))}};
}

export async function reconcileValidatedSnapshots(local,remote,key){
 const verified=await assertOwnerDeletionSafe(local,remote,key);
 const l=await annotateValidatedRecords(verified.local,key),r=await annotateValidatedRecords(verified.remote,key);
 const lm=new Map((l.stores.records||[]).map(x=>[x.id,x])),rm=new Map((r.stores.records||[]).map(x=>[x.id,x])),domainConflicts=[];
 for(const id of new Set([...lm.keys(),...rm.keys()])){
  const a=lm.get(id),b=rm.get(id);
  if(!a?.protectedFinal||!b?.protectedFinal)continue;
  const av=await decryptJson(key,a.encrypted,'records:'+id),bv=await decryptJson(key,b.encrypted,'records:'+id);
  const forward=validatedRecordUnchanged(av,bv),backward=validatedRecordUnchanged(bv,av);
  if(!forward&&!backward){domainConflicts.push('records:'+id);continue;}
  const chosen=forward&&!backward?b:backward&&!forward?a:String(b.updatedAt||'')>String(a.updatedAt||'')?b:a;
  lm.set(id,chosen);rm.set(id,chosen);
 }
 const ls={...l.stores,records:[...lm.values()]},rs={...r.stores,records:[...rm.values()]};
 for(const store of ['records','appointments','payments','formulations']){
  const left=new Map((ls[store]||[]).map(x=>[x.id,x])),right=new Map((rs[store]||[]).map(x=>[x.id,x]));
  for(const [id,a] of left){const b=right.get(id);if(!b||a.protectedFinal||b.protectedFinal||stable(a.encrypted)===stable(b.encrypted))continue;
   const av=await decryptJson(key,a.encrypted,store+':'+id),bv=await decryptJson(key,b.encrypted,store+':'+id);
   // Re-encryption or timestamp-only updates must not create a clinical conflict.
   // Keep every other field, including provenance, identity, status and addenda.
   const stripClock=v=>Object.fromEntries(Object.entries(v).filter(([k])=>k!=='updatedAt'));
   const equivalent=stable(stripClock(av))===stable(stripClock(bv));
   const decision=equivalent?(String(b.updatedAt||'')>String(a.updatedAt||'')?'remote':'local'):store==='formulations'?'normal':durableMergeDecision(store,av,bv);
   if(decision==='conflict')domainConflicts.push(store+':'+id);
   if(decision==='local'||decision==='remote'){const chosen=decision==='local'?a:b;left.set(id,chosen);right.set(id,chosen)}
  }
  ls[store]=[...left.values()];rs[store]=[...right.values()];
 }
 return {local:{...l,stores:ls},remote:{...r,stores:rs},domainConflicts};
}
async function prepareEncryptedRow(storeName,value,key){
  validateWrite(storeName,value);
  if(storeName==='patients'&&isRetiredSyntheticPatient(value))throw Error('Cadastro de teste definitivamente excluído; não pode ser recriado ou reativado.');
  const previousRecord=await protectValidatedWrite(storeName,value,key);
  const aad=`${storeName}:${value.id}`;
  const encrypted=await encryptJson(key,value,aad);
  return{storeName,id:value.id,value,previousRecord,row:{id:value.id,patientId:value.patientId||'',updatedAt:value.updatedAt||new Date().toISOString(),encrypted,...(storeName==='records'&&isValidatedRecord(value)?{protectedFinal:true}:{}),...(previousRecord?.protectedDurable||isDurableClinicalValue(storeName,value)?{protectedDurable:true}:{})}};
}
async function prepareBatch(storeName,values,key){
  if(!Array.isArray(values))throw new Error('Lote de gravação inválido.');
  const ids=new Set();
  for(const value of values){validateWrite(storeName,value);if(ids.has(value.id))throw new Error(`Registro duplicado no lote: ${storeName}:${value.id}`);ids.add(value.id)}
  return Promise.all(values.map(value=>prepareEncryptedRow(storeName,value,key)));
}
function stable(value){
  if(Array.isArray(value))return`[${value.map(stable).join(',')}]`;
  if(value&&typeof value==='object')return`{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

export async function vaultExists(){return Boolean(await getMeta('vault'))}
export async function createVault(password){
  if(!password)throw new Error('Digite a senha.');
  const salt=randomBytes(16),key=await deriveKey(password,salt,NEW_VAULT_ITERATIONS),verifier=await makeVerifier(key);
  const db=await openDatabase(),tx=db.transaction(['meta',...STORE_NAMES],'readwrite'),done=txDone(tx);
  const meta=tx.objectStore('meta');
  const [existing,...counts]=await Promise.all([requestAsPromise(meta.get('vault')),...STORE_NAMES.map(name=>requestAsPromise(tx.objectStore(name).count()))]);
  if(existing||counts.some(n=>n>0)){
    tx.abort();await done.catch(()=>{});
    throw Error('Já existem dados neste dispositivo. Abra o cofre existente antes de continuar.');
  }
  meta.add({key:'vault',value:{format:'rm-local-data',version:3,salt:bytesToB64(salt),iterations:NEW_VAULT_ITERATIONS,verifier,createdAt:new Date().toISOString()}});
  meta.put({key:'schemaVersion',value:SCHEMA_VERSION});
  await done;return{key,salt};
}
export async function unlockVault(password){
  if(!password)throw new Error('Digite a senha.');
  const vault=await getMeta('vault');if(!vault)return createVault(password);
  const salt=b64ToBytes(vault.salt),key=await deriveKey(password,salt,vault.iterations||310000);
  try{if(!await verifyKey(key,vault.verifier))throw new Error()}catch{throw new Error('Senha incorreta ou cofre local incompatível.')}
  return{key,salt};
}

export async function putEncrypted(storeName,value,key){
  const prepared=await prepareEncryptedRow(storeName,value,key);
  const db=await openDatabase(),tx=db.transaction(['meta',storeName],'readwrite'),done=txDone(tx);
  await assertNoPermanentWrites(tx,[prepared],done);
  await assertRecordWriteVersions(tx,[prepared],done);
  tx.objectStore(storeName).put(prepared.row);
  await done;
  await clearTombstone(storeName,value.id);
  notifyChange(storeName,value.id,'put');
  return value;
}
export async function bulkPutEncrypted(storeName,values,key){
  const prepared=await prepareBatch(storeName,values,key);
  if(!prepared.length)return;
  const db=await openDatabase(),tx=db.transaction(['meta',storeName],'readwrite'),done=txDone(tx),store=tx.objectStore(storeName);
  await assertNoPermanentWrites(tx,prepared,done);
  await assertRecordWriteVersions(tx,prepared,done);
  for(const item of prepared)store.put(item.row);
  await done;
  await clearTombstones(prepared);
  notifyChange(storeName,'','bulk');
}
export async function getDecryptedById(storeName,id,key){
  if(!STORE_NAMES.includes(storeName))throw new Error('Área de dados inválida.');
  if(!id)return null;
  const db=await openDatabase(),tx=db.transaction(storeName,'readonly'),done=txDone(tx),row=await requestAsPromise(tx.objectStore(storeName).get(id));
  await done;
  if(!row)return null;
  return decryptJson(key,row.encrypted,`${storeName}:${id}`);
}
export async function bulkPutEncryptedAtomic(batches,key,{verify=false,preserveExistingRecords=false}={}){
  const source=Array.isArray(batches)?batches:[];
  const normalized=[];
  const stores=new Set();
  for(const batch of source){
    const storeName=batch?.storeName,values=Array.isArray(batch?.values)?batch.values:[];
    if(!values.length)continue;
    const items=await prepareBatch(storeName,values,key);
    normalized.push(...items);stores.add(storeName);
  }
  if(!normalized.length)return{counts:{},verified:true};
  if(preserveExistingRecords){for(const item of normalized.filter(x=>x.storeName==='records'&&x.previousRecord)){const existing=await decryptJson(key,item.previousRecord.encrypted,'records:'+item.id);if(isSubstantiveRecord(existing)&&stable(existing)!==stable(item.value))throw Error('Prontuário substancial já existente; recuperação automática bloqueada para preservar conteúdo.')}}
  const db=await openDatabase(),names=['meta',...stores],tx=db.transaction(names,'readwrite'),done=txDone(tx);
  await assertNoPermanentWrites(tx,normalized,done);
  await assertRecordWriteVersions(tx,normalized,done);
  for(const item of normalized)tx.objectStore(item.storeName).put(item.row);
  await done;
  await clearTombstones(normalized);
  const counts={};for(const item of normalized)counts[item.storeName]=(counts[item.storeName]||0)+1;
  if(verify){
    for(const item of normalized){
      const readback=await getDecryptedById(item.storeName,item.id,key);
      if(!readback||stable(readback)!==stable(item.value))throw new Error(`Falha de verificação após gravação: ${item.storeName}:${item.id}`);
    }
  }
  for(const storeName of stores)notifyChange(storeName,'','bulk');
  return{counts,verified:true};
}
export async function getAllDecrypted(storeName,key){
  const db=await openDatabase();if(!db.objectStoreNames.contains(storeName))return[];
  const tx=db.transaction(storeName,'readonly'),done=txDone(tx),rows=await requestAsPromise(tx.objectStore(storeName).getAll());await done;
  const decoded=[];
  for(const row of rows){
    try{decoded.push(await decryptJson(key,row.encrypted,`${storeName}:${row.id}`))}
    catch(err){
      console.error('Registro cifrado não pôde ser lido',storeName,row.id,err);
      const blocked=integrityFailure(storeName,row,err);
      if(blocked)throw blocked;
    }
  }
  if(storeName==='patients'&&decoded.some(isRetiredSyntheticPatient)){await purgeRetiredPatientsBeforeRead(key);return getAllDecrypted(storeName,key)}
  return decoded;
}
export async function deleteRecord(storeName,id,{permanent=false}={}){assertMutationAllowed();if(!STORE_NAMES.includes(storeName)||!id)throw Error('Identificador de exclusão inválido.');const db=await openDatabase(),tx=db.transaction(['meta',storeName],'readwrite'),done=txDone(tx),current=await readTombstonesIn(tx);const row=await requestAsPromise(tx.objectStore(storeName).get(id));if(DURABLE_STORES.has(storeName)&&row){tx.abort();await done.catch(()=>{});const value=await decryptJson(runtime.key,row.encrypted,storeName+':'+id);if(row.protectedDurable||row.protectedFinal||isDurableClinicalValue(storeName,value))throw Error('Exclusão proibida: registro clínico ou financeiro consolidado.');return deleteUnvalidatedRecord(storeName,id,row,permanent)}tx.objectStore(storeName).delete(id);writeTombstonesIn(tx,withDeletedTombstone(current,storeName,id,permanent));await done;notifyChange(storeName,id,'delete')}
async function deleteUnvalidatedRecord(storeName,id,expected,permanent){
 const db=await openDatabase(),tx=db.transaction(['meta',storeName],'readwrite'),done=txDone(tx),current=await readTombstonesIn(tx),row=await requestAsPromise(tx.objectStore(storeName).get(id));
 if(stable(row||null)!==stable(expected)||row?.protectedFinal||row?.protectedDurable){tx.abort();await done.catch(()=>{});throw Error('Registro mudou; exclusão bloqueada.')}
 tx.objectStore(storeName).delete(id);writeTombstonesIn(tx,withDeletedTombstone(current,storeName,id,permanent));await done;notifyChange(storeName,id,'delete');
}
export async function clearStore(storeName){
 if(['records','patients','appointments','payments','settings'].includes(storeName))throw Error('Limpeza em massa de histórico clínico ou financeiro bloqueada.');
  assertMutationAllowed();
  const db=await openDatabase(),readTx=db.transaction(storeName,'readonly'),readDone=txDone(readTx),rows=await requestAsPromise(readTx.objectStore(storeName).getAll());await readDone;
  const tx=db.transaction(storeName,'readwrite'),done=txDone(tx);tx.objectStore(storeName).clear();await done;for(const row of rows)await recordTombstone(storeName,row.id);notifyChange(storeName,'','clear');
}
export async function clearAll(){const db=await openDatabase(),tx=db.transaction(['meta',...STORE_NAMES],'readwrite'),done=txDone(tx);if((await Promise.all(['records','appointments','payments','patients'].map(n=>requestAsPromise(tx.objectStore(n).count())))).some(Boolean)){tx.abort();await done.catch(()=>{});throw Error('Limpeza integral bloqueada: existem dados clínicos ou financeiros.');}tx.objectStore('meta').clear();for(const s of STORE_NAMES)tx.objectStore(s).clear();await done;if(!globalThis.__rmSyncApplying)document.dispatchEvent(new CustomEvent('rm:local-data-cleared'))}

export async function exportRawDatabase(){const db=await openDatabase(),names=STORE_NAMES.filter(n=>db.objectStoreNames.contains(n)),tx=db.transaction(['meta',...names],'readonly'),done=txDone(tx);const results=await Promise.all([requestAsPromise(tx.objectStore('meta').getAll()),...names.map(n=>requestAsPromise(tx.objectStore(n).getAll()))]);await done;const stores=Object.fromEntries(STORE_NAMES.map(n=>[n,[]]));names.forEach((n,i)=>stores[n]=results[i+1]);return{format:'rm-local-backup',version:4,exportedAt:new Date().toISOString(),meta:Object.fromEntries(results[0].map(x=>[x.key,x.value])),stores}}
export function sameLocalSnapshot(a,b){const rows=(s,n)=>[...(s.stores?.[n]||[])].sort((x,y)=>String(x.id).localeCompare(String(y.id)));const tombs=s=>[...(s.meta?.syncTombstones||[])].sort((x,y)=>stable(x).localeCompare(stable(y)));return STORE_NAMES.every(n=>stable(rows(a,n))===stable(rows(b,n)))&&stable(a.meta?.vault||null)===stable(b.meta?.vault||null)&&stable(tombs(a))===stable(tombs(b))}
export async function importRawDatabase(payload,{expectedLocal=null}={}){
  if(!['rm-local-backup','rmvault-indexed'].includes(payload?.format)||!payload.meta?.vault||!payload.stores)throw new Error('Backup incompatível.');
  const current=await getMeta('vault');const localRaw=await exportRawDatabase();let protectedLocal=localRaw;
  if((localRaw.meta?.syncTombstones||[]).some(isOwnerSessionTomb)||(payload.meta?.syncTombstones||[]).some(isOwnerSessionTomb)||[localRaw,payload].some(s=>(s.stores?.settings||[]).some(r=>r.id?.startsWith('clinical_schedule_retirement_')))){if(!runtime.key||current?.salt!==payload.meta.vault.salt||stable(current?.verifier)!==stable(payload.meta.vault.verifier))throw Error('Importação bloqueada: há exclusão individual protegida em outro cofre.');const verified=await assertOwnerDeletionSafe(localRaw,payload,runtime.key);protectedLocal=verified.local;payload=verified.remote;}
  if(expectedLocal&&!sameLocalSnapshot(expectedLocal,localRaw))throw Error('Dados locais mudaram durante a sincronização; nova tentativa necessária.');if((localRaw.stores.records||[]).length){if(!runtime.key||!current?.salt||current.salt!==payload.meta.vault.salt||stable(current.verifier)!==stable(payload.meta.vault.verifier))throw Error('Restauração bloqueada para preservar prontuários existentes.');const local=await annotateValidatedRecords(protectedLocal,runtime.key);payload=await annotateValidatedRecords(payload,runtime.key);const incoming=new Map((payload.stores.records||[]).map(r=>[r.id,r]));for(const row of local.stores.records.filter(r=>r.protectedFinal)){const next=incoming.get(row.id);if(next){const before=await decryptJson(runtime.key,row.encrypted,'records:'+row.id),after=await decryptJson(runtime.key,next.encrypted,'records:'+row.id);if(!validatedRecordUnchanged(before,after)){if(validatedRecordUnchanged(after,before)||!isValidatedRecord(after))incoming.set(row.id,row);else throw Error('Conflito entre prontuários validados: restauração bloqueada.')}}else incoming.set(row.id,row)}payload={...payload,stores:{...payload.stores,records:[...incoming.values()]}};payload=await annotateValidatedRecords(payload,runtime.key);}
  // Last line of defense: even a supposedly reconciled snapshot cannot discard or regress a durable local value.
  if((localRaw.stores.records||[]).length||(localRaw.stores.appointments||[]).length||(localRaw.stores.payments||[]).length||(localRaw.stores.settings||[]).some(r=>(r.id?.startsWith('clinical_session_delete_')||r.id?.startsWith('clinical_schedule_retirement_')))){
   if(!runtime.key||!current?.salt||current.salt!==payload.meta.vault.salt||stable(current.verifier)!==stable(payload.meta.vault.verifier))throw Error('Importação bloqueada: base clínica ou financeira existente pertence a outro cofre.');
   const local=await annotateValidatedRecords(protectedLocal,runtime.key);payload=await annotateValidatedRecords(payload,runtime.key);
   for(const store of DURABLE_STORES){const nextRows=new Map((payload.stores[store]||[]).map(r=>[r.id,r]));for(const row of local.stores[store]||[]){if(!row.protectedDurable&&!row.protectedFinal)continue;const next=nextRows.get(row.id);if(!next)throw Error('Importação bloqueada: registro consolidado ausente na versão recebida.');if(stable(row.encrypted)===stable(next.encrypted))continue;
    const before=await decryptJson(runtime.key,row.encrypted,store+':'+row.id),after=await decryptJson(runtime.key,next.encrypted,store+':'+row.id);
    if(!isDurableClinicalValue(store,after))throw Error('Importação bloqueada: regressão de registro consolidado.');
    if(store==='settings'&&isClinicalArchive(before)){if(stable(before)!==stable(after))throw Error('Importação bloqueada: autorização de arquivamento divergente.');}
    else if(store==='records'&&isValidatedRecord(before)){if(!validatedRecordUnchanged(before,after))throw Error('Importação bloqueada: prontuário validado divergente.');}
    else{const decision=durableMergeDecision(store,before,after);if(decision==='conflict'||decision==='local')throw Error('Importação bloqueada: divergência ou regressão de registro consolidado.');}
   }}
  }
  if(!expectedLocal){for(const name of ['records','payments','appointments']){const incomingRows=new Map((payload.stores[name]||[]).map(r=>[r.id,r]));for(const row of localRaw.stores[name]||[]){const next=incomingRows.get(row.id);if(!next||stable(next.encrypted)!==stable(row.encrypted))throw Error('Restauração direta contém divergência clínica ou financeira. Use conciliação segura para preservar os dados existentes.')}}}
  if(runtime.key&&current?.salt&&current.salt===payload.meta.vault.salt&&stable(current.verifier)===stable(payload.meta.vault.verifier)){const prior=await getMeta('syncTombstones');const combined={...payload,meta:{...payload.meta,syncTombstones:[...(payload.meta.syncTombstones||[]),...(Array.isArray(prior)?prior.filter(t=>t.permanent===true):[])]}};payload=(await sanitizeRetiredPatientSnapshot(await annotateValidatedRecords(combined,runtime.key),runtime.key)).snapshot;}
  const db=await openDatabase(),names=['meta',...STORE_NAMES].filter(n=>n==='meta'||db.objectStoreNames.contains(n)),tx=db.transaction(names,'readwrite'),done=txDone(tx);const metaStore=tx.objectStore('meta'),currentVault=(await requestAsPromise(metaStore.get('vault')))?.value,currentTombs=await readTombstonesIn(tx),incoming=Array.isArray(payload.meta.syncTombstones)?payload.meta.syncTombstones:[],sameVault=currentVault?.salt&&currentVault.salt===payload.meta.vault?.salt&&stable(currentVault.verifier)===stable(payload.meta.vault?.verifier);const currentRows=await Promise.all(names.filter(n=>n!=='meta').map(n=>requestAsPromise(tx.objectStore(n).getAll())));const checkedStores=Object.fromEntries(names.filter(n=>n!=='meta').map((n,i)=>[n,currentRows[i]]));if(!sameLocalSnapshot(localRaw,{stores:checkedStores,meta:{vault:currentVault,syncTombstones:currentTombs}})){tx.abort();await done.catch(()=>{});throw Error('Dados locais foram alterados durante a restauração; operação cancelada para preservar dados.')}const permanent=new Map();for(const t of [...(sameVault?currentTombs:[]),...incoming])if(permanentTomb(t)){const k=tombKey(t.storeName,t.id),prior=permanent.get(k);if(!prior||(isOwnerSessionTomb(t)!==isOwnerSessionTomb(prior)?isOwnerSessionTomb(t):Boolean(t.ownerSessionArtifactDelete)!==Boolean(prior.ownerSessionArtifactDelete)?Boolean(t.ownerSessionArtifactDelete):Boolean(t.retiredFixture)!==Boolean(prior.retiredFixture)?Boolean(t.retiredFixture):String(t.deletedAt)>String(prior.deletedAt)))permanent.set(k,t)}const validatedIds=new Set([...DURABLE_STORES].flatMap(name=>(payload.stores[name]||[]).filter(row=>row.protectedFinal||row.protectedDurable).map(row=>tombKey(name,row.id))));const tombs=retainTombstones([...incoming.filter(t=>!permanent.has(tombKey(t.storeName,t.id))),...permanent.values()].filter(t=>!validatedIds.has(tombKey(t.storeName,t.id))));metaStore.clear();for(const [key,value] of Object.entries({...payload.meta,syncTombstones:tombs}))metaStore.put({key,value});for(const name of STORE_NAMES){if(!db.objectStoreNames.contains(name))continue;const store=tx.objectStore(name);store.clear();for(const row of payload.stores[name]||[])if(!permanent.has(tombKey(name,row.id))||row.protectedFinal||row.protectedDurable)store.put(row)}await done;
}
// Owner-authorized device replacement. Keep the original encrypted snapshot in
// a separate local database, never included in the remote synchronization.
async function archiveBeforePrincipalReplacement(snapshot){
 const name='rm-local-recovery-archive-v1',id='before-principal-'+crypto.randomUUID();
 const archive=await new Promise((resolve,reject)=>{const req=indexedDB.open(name,1);req.onupgradeneeded=()=>req.result.createObjectStore('snapshots',{keyPath:'id'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error('Arquivo local de segurança bloqueado.'));});
 try{
  const tx=archive.transaction('snapshots','readwrite'),done=txDone(tx);tx.objectStore('snapshots').add({id,snapshot});await done;
  const checkTx=archive.transaction('snapshots','readonly'),checked=txDone(checkTx),copy=await requestAsPromise(checkTx.objectStore('snapshots').get(id));await checked;
  if(!copy||stable(copy.snapshot)!==stable(snapshot))throw Error('Preservação local não confirmada. Nenhum dado ativo foi substituído.');
  return id;
 }finally{archive.close()}
}
export async function assertPrincipalPreservesHistory(prior,incoming,currentKey,sourceKey){
 for(const name of STORE_NAMES){
  const next=new Map((incoming.stores[name]||[]).map(row=>[row.id,row]));
  for(const row of prior.stores[name]||[]){
   const before=await decryptJson(currentKey,row.encrypted,name+':'+row.id);
   if(before?.id!==row.id)throw Error('Identidade cifrada local inconsistente.');
   if(name==='settings'&&!isClinicalArchive(before))continue;
   const candidate=next.get(row.id);
   if(!candidate)throw Error('Substituição bloqueada: histórico local ausente na origem. Use conciliação segura.');
   const after=await decryptJson(sourceKey,candidate.encrypted,name+':'+row.id);
   if(stable(before)!==stable(after))throw Error('Substituição bloqueada: histórico local divergente. Use conciliação segura.');
  }
 }
}
export async function replaceLocalFromPrincipalBackup(payload,password,{confirmed=false,expectedLocal=null}={}){
 if(!confirmed||!runtime.key||runtime.locked||!runtime.dataReady||!expectedLocal)throw Error('Confirmação e cofre desbloqueado obrigatórios.');
 const currentKey=runtime.key,meta=payload?.meta?.vault;
 if(!['rm-local-backup','rmvault-indexed'].includes(payload?.format)||!meta?.salt||!meta?.verifier||!payload?.stores||!String(password||''))throw Error('Arquivo ou senha do notebook inválidos.');
 const iterations=Number(meta.iterations||310000);
 if(!Number.isInteger(iterations)||iterations<100000||iterations>2000000)throw Error('Parâmetros de criptografia incompatíveis.');
 const sourceKey=await deriveKey(password,b64ToBytes(meta.salt),iterations);
 if(!await verifyKey(sourceKey,meta.verifier).catch(()=>false))throw Error('Senha do notebook incorreta. Nenhum dado foi substituído.');
 if(Object.keys(payload.stores).some(n=>!STORE_NAMES.includes(n))||STORE_NAMES.some(n=>!Array.isArray(payload.stores[n]))||!payload.stores.patients.length)throw Error('Arquivo incompleto ou incompatível.');
 const counts={};
 for(const name of STORE_NAMES){
  const ids=new Set();for(const row of payload.stores[name]){
   if(typeof row?.id!=='string'||!row.id||ids.has(row.id)||!row.encrypted)throw Error('Registro inválido ou duplicado no arquivo de origem.');
   ids.add(row.id);const value=await decryptJson(sourceKey,row.encrypted,name+':'+row.id);
   if(value?.id!==row.id||String(value.patientId||'')!==String(row.patientId||''))throw Error('Identidade cifrada inconsistente no arquivo de origem.');
  }counts[name]=ids.size;
 }
 const prior=await exportRawDatabase();
 if((prior.meta?.syncTombstones||[]).some(isOwnerSessionTomb)){const incoming=new Set((payload.meta?.syncTombstones||[]).filter(isOwnerSessionTomb).map(t=>t.id));if((prior.meta.syncTombstones||[]).filter(isOwnerSessionTomb).some(t=>!incoming.has(t.id)))throw Error('Substituição bloqueada: exclusão individual ausente na origem.');}
 if((payload.meta?.syncTombstones||[]).some(isOwnerSessionTomb)){
  const forbidden=new Set(payload.meta.syncTombstones.filter(isOwnerSessionTomb).map(t=>t.id));if((payload.stores.appointments||[]).some(r=>forbidden.has(r.id)))throw Error('Substituição bloqueada: a origem ainda contém sessão excluída.');
  const checked=await assertOwnerDeletionSafe(payload,payload,sourceKey);if(!sameLocalSnapshot(payload,checked.local))throw Error('Substituição bloqueada: a origem ainda contém marcador vazio excluído.');
 }
 if(!sameLocalSnapshot(expectedLocal,prior)||runtime.key!==currentKey||runtime.locked)throw Error('A base local mudou durante a validação. Repita a operação.');
 // A replica replacement must never hide existing clinical history. Compare
 // decrypted values, not ciphertext (the source vault may use another key).
 // Independent device preferences may differ; retained archive authorizations may not.
 await assertPrincipalPreservesHistory(prior,payload,currentKey,sourceKey);
 if(runtime.key!==currentKey||runtime.locked)throw Error('Sessão local mudou durante a conferência de histórico.');
 const archiveId=await archiveBeforePrincipalReplacement(prior);
 if(runtime.key!==currentKey||runtime.locked)throw Error('Sessão local mudou; substituição cancelada.');
 const db=await openDatabase(),names=['meta',...STORE_NAMES],tx=db.transaction(names,'readwrite'),done=txDone(tx);
 try{
  const [metaRows,...rows]=await Promise.all(names.map(n=>requestAsPromise(tx.objectStore(n).getAll())));
  const actual={meta:Object.fromEntries(metaRows.map(x=>[x.key,x.value])),stores:Object.fromEntries(STORE_NAMES.map((n,i)=>[n,rows[i]]))};
  if(!sameLocalSnapshot(prior,actual)||runtime.key!==currentKey||runtime.locked)throw Error('Dados locais mudaram antes da substituição; operação cancelada.');
  const ms=tx.objectStore('meta');ms.clear();for(const [key,value] of Object.entries(payload.meta))ms.put({key,value});
  for(const name of STORE_NAMES){const store=tx.objectStore(name);store.clear();for(const row of payload.stores[name])store.add(row);}
 }catch(error){try{tx.abort()}catch{}await done.catch(()=>{});throw error}
 await done;
 const after=await exportRawDatabase();
 if(!sameLocalSnapshot(payload,after))throw Error('A releitura não confirmou equivalência. A sincronização permanece bloqueada e a cópia anterior foi preservada.');
 return {counts,archiveId};
}
export async function latestPrincipalReplacementArchive(){
 const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('rm-local-recovery-archive-v1',1);req.onupgradeneeded=()=>req.result.createObjectStore('snapshots',{keyPath:'id'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
 try{const tx=db.transaction('snapshots','readonly'),done=txDone(tx),rows=await requestAsPromise(tx.objectStore('snapshots').getAll());await done;return rows.sort((a,b)=>String(b.snapshot.exportedAt).localeCompare(String(a.snapshot.exportedAt)))[0]?.snapshot||null;}finally{db.close()}
}
export async function rawStoreCounts(){const db=await openDatabase(),out={};for(const name of STORE_NAMES){if(!db.objectStoreNames.contains(name)){out[name]=0;continue}const tx=db.transaction(name,'readonly'),done=txDone(tx);out[name]=await requestAsPromise(tx.objectStore(name).count());await done}return out}
export async function dumpDecrypted(key){const out={};for(const name of STORE_NAMES)out[name]=await getAllDecrypted(name,key);return out}
export async function deleteDatabase(){const counts=await rawStoreCounts();if(['records','appointments','payments','patients'].some(n=>counts[n]))throw Error('Exclusão do banco bloqueada: existem dados clínicos ou financeiros.');const db=await openDatabase();try{db.close()}catch{}dbPromise=null;return new Promise((resolve,reject)=>{const req=indexedDB.deleteDatabase(DB_NAME);req.onsuccess=()=>resolve();req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error('Feche outras abas antes de excluir os dados locais.'))})}

// Deliberate logical archive only. Original clinical evidence is never removed.
// A one-use challenge binds the password prompt to the original encrypted row.
let archiveChallenge=null;
export function cancelClinicalArchive(token){
 if(!token||archiveChallenge?.token===token)archiveChallenge=null;
}
export async function beginClinicalArchive(store,id){
 cancelClinicalArchive();
 assertMutationAllowed();
 if(!['records','appointments'].includes(store)||!id||runtime.locked||!runtime.key||!runtime.dataReady)throw Error('Cofre ou registro indisponível.');
 const token=crypto.randomUUID();archiveChallenge={token};
 const key=runtime.key,vault=await getMeta('vault'),original=await rawRecord(store,id);
 if(archiveChallenge?.token!==token||!vault||!original||runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Cofre ou registro indisponível.');
 const target=await decryptJson(key,original.encrypted,store+':'+id);
 if(archiveChallenge?.token!==token||target.id!==id||runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Identidade clínica ou sessão de acesso mudou.');
 const expiresAt=Date.now()+120000;
 archiveChallenge={token,expiresAt,store,id,key,vault,original};
 return {token,expiresAt,date:target.date||'',time:target.time||''};
}
export async function authorizeClinicalArchive(store,id,password,reason,token){
 const request=archiveChallenge;
 cancelClinicalArchive();
 assertMutationAllowed();
 if(!request?.original||!token||token!==request.token||store!==request.store||id!==request.id||Date.now()>=request.expiresAt)throw Error('Autorização vencida ou inválida. Reabra o pedido de arquivamento.');
 if(runtime.locked||runtime.key!==request.key||!runtime.dataReady)throw Error('Cofre ou registro indisponível.');
 const explanation=String(reason||'').trim();if(explanation.length<10||explanation.length>1000)throw Error('Informe justificativa entre 10 e 1000 caracteres.');
 if(typeof password!=='string'||!password)throw Error('Confirme a senha do cofre.');
 const {key,vault,original}=request;
 if(stable(await getMeta('vault'))!==stable(vault)||stable(await rawRecord(store,id))!==stable(original))throw Error('Registro mudou desde a abertura do pedido. Reabra a autorização.');
 const candidate=await deriveKey(password,b64ToBytes(vault.salt),vault.iterations||310000);
 try{if(!await verifyKey(candidate,vault.verifier))throw Error()}catch{throw Error('Senha incorreta. Nenhum registro foi alterado.')}
 if(runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Sessão de autenticação mudou.');
 const target=await decryptJson(key,original.encrypted,store+':'+id);
 if(target.id!==id)throw Error('Identidade clínica inconsistente.');
 const at=new Date().toISOString(),eventId='clinical_archive_'+crypto.randomUUID();
 const value={id:eventId,kind:'clinical-owner-archive-v1',targetStore:store,targetId:id,patientId:target.patientId||'',targetDate:target.date||'',targetTime:target.time||'',reason:explanation,authorizedAt:at,createdAt:at,updatedAt:at,retention:'original-retained'};
 const encrypted=await encryptJson(key,value,'settings:'+eventId);
 assertMutationAllowed();if(Date.now()>=request.expiresAt||runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Autorização vencida ou cofre bloqueado antes da gravação.');
 const db=await openDatabase(),tx=db.transaction(['meta',store,'settings'],'readwrite'),done=txDone(tx);
 const savedVault=(await requestAsPromise(tx.objectStore('meta').get('vault')))?.value,prior=await requestAsPromise(tx.objectStore(store).get(id));
 if(Date.now()>=request.expiresAt||runtime.locked||runtime.key!==key||stable(savedVault)!==stable(vault)||stable(prior)!==stable(original)){tx.abort();await done.catch(()=>{});throw Error('Registro mudou durante a autorização. Nenhuma alteração realizada.')}
 tx.objectStore('settings').add({id:eventId,patientId:value.patientId,updatedAt:at,encrypted,protectedDurable:true});await done;
 const check=await getDecryptedById('settings',eventId,key);
 if(stable(check)!==stable(value))throw Error('Falha de conferência do arquivamento.');
 notifyChange('settings',eventId,'clinical-owner-archive');return check;
}


// V420: owner-only deletion of an appointment without confirmed attendance,
// actual payment or clinical content. Booking status alone is not attendance.
// Only positively identified, content-free ancillary shells may be retired.
// The original generic durable policy is unchanged.
let ownerSessionDeleteChallenge=null;
export function cancelOwnerSessionDelete(token){
 if(!token||ownerSessionDeleteChallenge?.token===token)ownerSessionDeleteChallenge=null;
}
const SESSION_ATTACHMENT_STORES=['records','notes','payments','formulations','goals','tasks','materials','documents','consents','communications'];
const linkIds=value=>[value?.appointmentId,value?.clinicalSessionId,value?.sessionId,...(Array.isArray(value?.appointmentIds)?value.appointmentIds:[])].filter(Boolean);
const exactSessionLink=(value,session)=>linkIds(value).some(id=>[session.id,session.clinicalSessionId].filter(Boolean).includes(id));
const clean=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
const blank=value=>value==null||value===false||value===''||(typeof value==='string'&&!value.trim())||(Array.isArray(value)&&!value.length);
const onlyFields=(value,allowed)=>Object.entries(value).every(([k,v])=>allowed.includes(k)||blank(v));
const BOOKING_STATUS=new Set(['','agendada','aguardando confirmacao','confirmada','cancelada','remarcada','realizada']);
const NO_PRESENCE=new Set(['','nao marcada','faltou','desmarcou']);
const NO_PAYMENT=new Set(['','pendente','nao pago','nao informado','sem cobranca']);
// The generic durability policy remains conservative for automatic writes.
 // For the authenticated individual deletion only, distinguish a stored
 // booking status from actual or ambiguous attendance/clinical evidence.
 export function ownerSessionAttendanceEvidence(session){
  const attendance=clean(session?.attendanceStatus),evidence=clean(session?.attendanceEvidence);
  if(['presente','compareceu'].includes(attendance))return 'confirmed';
  if(session?.gemini?.attendanceVerified===true&&(session.gemini.fileId||(session.source?.type==='google-meet-gemini'&&session.source.fileId)))return 'confirmed';
  if(!NO_PRESENCE.has(attendance)||session?.gemini?.fileId||(Array.isArray(session?.gemini?.fileIds)&&session.gemini.fileIds.length)||session?.gemini?.attendanceVerified||session?.gemini?.attendanceVerifiedAt||/gemini|meet-notes/i.test(String(session?.source?.type||session?.source?.kind||''))||(!blank(session?.source?.fileId)&&session.source?.type!=='google-calendar')||!['','calendar','platform'].includes(evidence)||session?.sessionStartedAt||session?.sessionEndedAt||!blank(session?.clinicalSessionState)||!blank(session?.sessionEndSource)||Number(session?.actualDurationMinutes)>0||['presente','compareceu'].includes(clean(session?.sessionPreviousAttendanceStatus))||['presente','compareceu'].includes(clean(session?.gemini?.previousAttendance?.attendanceStatus))||((!attendance||attendance==='nao marcada')&&evidence!=='calendar'&&(!blank(session?.attendanceUpdatedAt)||evidence==='platform')))return 'ambiguous';
  return 'none';
 }
 function assertOwnerEligibleSession(session,row,{allowBookingFlag=false,legacyPolicy=false}={}){
 const attendance=clean(session.attendanceStatus),status=clean(session.status);
 if(legacyPolicy?(!NO_PRESENCE.has(attendance)||status==='realizada'||evidenceRank(session)>=2||session.gemini?.fileId||(Array.isArray(session.gemini?.fileIds)&&session.gemini.fileIds.length)||session.gemini?.attendanceVerified||/gemini|meet-notes/i.test(String(session.source?.type||session.source?.kind||''))||(!blank(session.source?.fileId)&&session.source?.type!=='google-calendar')||clean(session.attendanceEvidence)==='gemini'||session.sessionStartedAt||session.sessionEndedAt||!blank(session.clinicalSessionState)||Number(session.actualDurationMinutes)>0):ownerSessionAttendanceEvidence(session)!=='none')throw Error('Exclusão bloqueada: presença confirmada, sessão realizada/em atendimento ou evidência clínica. O histórico consolidado não será removido.');
 if(!BOOKING_STATUS.has(status))throw Error('Exclusão bloqueada: situação da sessão desconhecida.');
 if(session.paymentReconciled===true||!blank(session.paymentReconciliationSource)||!blank(session.paidAt)||!NO_PAYMENT.has(clean(session.paymentStatus)))throw Error('Exclusão bloqueada: pagamento confirmado ou situação financeira desconhecida.');
 if(row?.protectedFinal||(row?.protectedDurable&&(!allowBookingFlag||(!legacyPolicy&&!['confirmada','realizada'].includes(status)))))throw Error('Exclusão bloqueada: sessão consolidada.');
}
function emptyRecordShell(value,session,row){
 if(row?.protectedFinal||row?.protectedDurable||isValidatedRecord(value)||clean(value.status)!=='rascunho'||value.patientId!==session.patientId||value.date!==session.date||(!blank(value.time)&&value.time!==session.time)||!exactSessionLink(value,session)||linkIds(value).some(id=>![session.id,session.clinicalSessionId].includes(id)))return false;
 const marker=value.source?.type==='missing-record-placeholder';
 const generated=marker&&value.id==='missing_record_'+session.id&&value.source.fileId==='missing:'+session.id&&(blank(value.source.appointmentId)||value.source.appointmentId===session.id)&&onlyFields(value.source,['type','fileId','appointmentId']);
 const emptyDraft=!value.source&&String(value.id||'').startsWith('draft_record_')&&blank(value.text);
 if(!generated&&!emptyDraft)return false;
 if(!blank(value.text)&&!(generated&&String(value.text).trim()==='Não há prontuário.'))return false;
 if(!['','evolucao de sessao','evolucao de sessao — registro pendente'].includes(clean(value.title))||!blank(value.followup)||!blank(value.sessionSummary)||!blank(value.addenda))return false;
 if(!['','ausente_editavel'].includes(clean(value.recordState)))return false;
 return onlyFields(value,['id','patientId','appointmentId','clinicalSessionId','sessionId','date','time','title','status','recordState','text','followup','sessionSummary','requiresReview','editable','source','createdAt','updatedAt','addenda']);
}
function emptyPaymentShell(value,session,row){
 if(row?.protectedFinal||row?.protectedDurable||value.patientId!==session.patientId||value.date!==session.date||!exactSessionLink(value,session)||linkIds(value).some(id=>![session.id,session.clinicalSessionId].includes(id)))return false;
 if(!NO_PAYMENT.has(clean(value.status))||!clean(value.status)||!blank(value.note)||!blank(value.paidAt)||!blank(value.receivedAt))return false;
 if(![undefined,null,'',0,'0','0.00'].includes(value.value))return false;
 return onlyFields(value,['id','patientId','appointmentId','appointmentIds','clinicalSessionId','sessionId','date','status','value','method','note','createdAt','updatedAt','paymentLinkSource','paidAt','receivedAt']);
}
async function readSessionDomain(snapshot,key){
 const out={};
 for(const store of ['appointments',...SESSION_ATTACHMENT_STORES]){
  out[store]=await Promise.all((snapshot.stores?.[store]||[]).map(async row=>{
   const value=await decryptJson(key,row.encrypted,store+':'+row.id);
   if(value?.id!==row.id)throw Error('Identidade cifrada inconsistente; exclusão bloqueada.');
   return value;
  }));
 }
 return out;
}
async function ownerArtifacts(snapshot,domain,session,{permitShells=false}={}){
 if((domain.appointments||[]).some(v=>v.id!==session.id&&v.clinicalSessionId&&[session.id,session.clinicalSessionId].includes(v.clinicalSessionId)))throw Error('Exclusão bloqueada: identidade de sessão compartilhada.');
 const artifacts=[];
 for(const store of SESSION_ATTACHMENT_STORES)for(const v of domain[store]||[]){
  if(exactSessionLink(v,session)){
   const row=(snapshot.stores[store]||[]).find(r=>r.id===v.id);
   if(permitShells&&((store==='records'&&emptyRecordShell(v,session,row))||(store==='payments'&&emptyPaymentShell(v,session,row)))){
    artifacts.push({store,id:v.id,digest:await sha256(stable(v))});continue;
   }
   if(store==='payments')throw Error(clean(v.status)==='pago'||row?.protectedDurable?'Exclusão bloqueada: pagamento confirmado vinculado.':'Exclusão bloqueada: lançamento financeiro vinculado não é um marcador vazio sem valor.');
   if(store==='records')throw Error('Exclusão bloqueada: prontuário vinculado contém conteúdo, validação ou origem não identificada.');
   throw Error('Exclusão bloqueada: registro clínico vinculado.');
  }
  // A genuinely different explicit session with the same date is independent;
  // legacy records without an explicit identity remain ambiguous and protected.
  if(['records','notes','payments'].includes(store)&&!linkIds(v).length&&v.patientId===session.patientId&&v.date===session.date&&(!v.time||v.time===session.time||store==='payments'))throw Error(store==='payments'&&clean(v.status)==='pago'?'Exclusão bloqueada: pagamento confirmado de vínculo incerto.':'Exclusão bloqueada: vínculo clínico ou financeiro de mesma data precisa de conferência.');
 }
 if(session.paymentId&&!artifacts.some(a=>a.store==='payments'&&a.id===session.paymentId))throw Error('Exclusão bloqueada: referência financeira não identificada como marcador vazio.');
 return artifacts.sort((a,b)=>a.store.localeCompare(b.store)||a.id.localeCompare(b.id));
}
async function assertOwnerDeletionSafe(local,remote,key){
 const allTombs=[...(local.meta?.syncTombstones||[]),...(remote.meta?.syncTombstones||[])];
 const deleted=new Set(allTombs.filter(isOwnerSessionTomb).map(t=>t.id));
 await assertScheduleRetirementSafe(local,remote,key);
 if(!deleted.size)return {local,remote};
 if(!key)throw Error('Conferência de exclusão individual exige cofre desbloqueado.');
 const events=new Map();
 for(const snapshot of [local,remote])for(const row of snapshot.stores?.settings||[]){
  if(!row.id?.startsWith('clinical_session_delete_'))continue;
  const value=await decryptJson(key,row.encrypted,'settings:'+row.id);
  if(value?.kind==='clinical-owner-session-delete-v1'&&value.id===row.id&&value.targetStore==='appointments'&&value.patientId&&value.targetDate&&value.targetTime&&deleted.has(value.targetId)){const previous=events.get(value.targetId);if(previous&&stable(previous)!==stable(value))throw Error('Auditoria divergente de exclusão individual.');events.set(value.targetId,value);}
 }
 const verified=[];
 for(const snapshot of [local,remote]){
  const domain=await readSessionDomain(snapshot,key),retired=new Set();
  for(const id of deleted){
   const event=events.get(id);
   if(!event)throw Error('Sincronização bloqueada: auditoria da exclusão individual ausente.');
   const policy2=event.eligibilityVersion===2,policy3=event.eligibilityVersion===3;
   const row=(snapshot.stores?.appointments||[]).find(r=>r.id===id),value=domain.appointments.find(a=>a.id===id);
   const original={id,clinicalSessionId:event.clinicalSessionId||id,patientId:event.patientId,date:event.targetDate,time:event.targetTime};
   if(!policy2&&!policy3){
    if(row?.protectedFinal||row?.protectedDurable)throw Error('Sincronização bloqueada: exclusão individual conflita com histórico consolidado.');
    await ownerArtifacts(snapshot,domain,original);
    if(value){if(value.patientId!==original.patientId||value.date!==original.date||value.time!==original.time)throw Error('Sincronização bloqueada: sessão excluída foi alterada em outro dispositivo.');await ownerArtifacts(snapshot,domain,value);if(protectedSession(domain,value)||isDurableClinicalValue('appointments',value))throw Error('Sincronização bloqueada: exclusão individual conflita com histórico consolidado.');}
    continue;
   }
   if(!Array.isArray(event.retiredArtifacts)||typeof event.targetDigest!=='string')throw Error('Auditoria de exclusão incompleta.');
   const approved=new Map(event.retiredArtifacts.map(a=>[tombKey(a.store,a.id),a]));
   if(approved.size!==event.retiredArtifacts.length||[...approved.values()].some(a=>!['records','payments'].includes(a.store)||!a.id||typeof a.digest!=='string'||!allTombs.some(t=>t.storeName===a.store&&t.id===a.id&&t.permanent===true&&t.ownerSessionArtifactDelete===id)))throw Error('Sincronização bloqueada: auditoria ou exclusão de marcador incompleta.');
   if(event.calendarEventId&&(domain.appointments||[]).some(a=>a.id!==id&&a.calendarEventId===event.calendarEventId))throw Error('Sincronização bloqueada: evento da sessão excluída reapareceu com outra identidade.');
   if(value){
    const bookingOnly=clean(value.status)==='confirmada'||(policy3&&clean(value.status)==='realizada');
     if(await sha256(stable(value))!==event.targetDigest||row?.protectedFinal||(row?.protectedDurable&&!event.targetWasProtected&&!bookingOnly))throw Error('Sincronização bloqueada: exclusão individual conflita com sessão alterada/consolidada.');
    assertOwnerEligibleSession(value,row,{allowBookingFlag:event.targetWasProtected===true||bookingOnly,legacyPolicy:policy2});
   }
   const found=await ownerArtifacts(snapshot,domain,value||original,{permitShells:true});
   for(const a of found){const auth=approved.get(tombKey(a.store,a.id));if(!auth||auth.digest!==a.digest)throw Error('Sincronização bloqueada: novo registro vinculado ou marcador modificado após a exclusão.');}
   for(const a of approved.values()){
    const exists=(snapshot.stores?.[a.store]||[]).some(r=>r.id===a.id);
    if(exists&&!found.some(f=>f.store===a.store&&f.id===a.id&&f.digest===a.digest))throw Error('Sincronização bloqueada: conteúdo ou pagamento do marcador foi alterado.');
    if(exists)retired.add(tombKey(a.store,a.id));
   }
   if(value)retired.add(tombKey('appointments',id));
  }
  // Strip only the exact, decrypted revisions covered by an immutable,
  // authenticated owner audit before generic durable merge. Never change the
  // raw snapshot used by transactional revocation or other protection paths.
  const stores=Object.fromEntries(Object.entries(snapshot.stores).map(([name,rows])=>[name,rows.filter(r=>!retired.has(tombKey(name,r.id)))]));
  verified.push({...snapshot,stores});
 }
 return{local:verified[0],remote:verified[1]};
}
export async function beginOwnerSessionDelete(id){
 cancelOwnerSessionDelete();assertMutationAllowed();
 if(!id||runtime.locked||!runtime.key||!runtime.dataReady)throw Error('Cofre ou sessão indisponível.');
 const token=crypto.randomUUID(),key=runtime.key;ownerSessionDeleteChallenge={token};
 const snapshot=await exportRawDatabase(),original=(snapshot.stores.appointments||[]).find(a=>a.id===id),vault=snapshot.meta.vault;
 if(!original||!vault||ownerSessionDeleteChallenge?.token!==token||runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Cofre ou sessão indisponível.');
 const target=await decryptJson(key,original.encrypted,'appointments:'+id);
 if(target.id!==id||!target.patientId||!target.date||!target.time)throw Error('Identidade da sessão incompleta; exclusão bloqueada.');
 assertOwnerEligibleSession(target,original,{allowBookingFlag:true});
 const artifacts=await ownerArtifacts(snapshot,await readSessionDomain(snapshot,key),target,{permitShells:true});
 if(ownerSessionDeleteChallenge?.token!==token||runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Sessão de acesso mudou.');
 const expiresAt=Date.now()+120000;
 ownerSessionDeleteChallenge={token,expiresAt,key,vault,original,id,artifacts};
 return{token,expiresAt,date:target.date,time:target.time,emptyRecords:artifacts.filter(a=>a.store==='records').length,emptyPayments:artifacts.filter(a=>a.store==='payments').length};
}
export async function authorizeOwnerSessionDelete(id,password,token){
 const request=ownerSessionDeleteChallenge;cancelOwnerSessionDelete();assertMutationAllowed();
 if(!request?.original||!token||token!==request.token||id!==request.id||Date.now()>=request.expiresAt||runtime.locked||runtime.key!==request.key||!runtime.dataReady)throw Error('Autorização vencida ou inválida. Reabra a exclusão.');
 if(typeof password!=='string'||!password)throw Error('Confirme a senha do cofre.');
 const {key,vault,original}=request;
 const candidate=await deriveKey(password,b64ToBytes(vault.salt),vault.iterations||310000);
 if(!await verifyKey(candidate,vault.verifier).catch(()=>false))throw Error('Senha incorreta. Nenhum registro foi alterado.');
 const snapshot=await exportRawDatabase(),current=(snapshot.stores.appointments||[]).find(a=>a.id===id);
 if(stable(snapshot.meta.vault)!==stable(vault)||stable(current)!==stable(original))throw Error('Sessão alterada; exclusão bloqueada.');
 const target=await decryptJson(key,current.encrypted,'appointments:'+id);
 if(target.id!==id||!target.patientId||!target.date||!target.time)throw Error('Identidade da sessão incompleta.');
 assertOwnerEligibleSession(target,current,{allowBookingFlag:true});
 const artifacts=await ownerArtifacts(snapshot,await readSessionDomain(snapshot,key),target,{permitShells:true});
 if(stable(artifacts)!==stable(request.artifacts))throw Error('Vínculos da sessão mudaram; reabra a exclusão.');
 const at=new Date().toISOString(),eventId='clinical_session_delete_'+crypto.randomUUID(),event={id:eventId,kind:'clinical-owner-session-delete-v1',eligibilityVersion:3,targetStore:'appointments',targetId:id,clinicalSessionId:target.clinicalSessionId||id,patientId:target.patientId,targetDate:target.date,targetTime:target.time,targetDigest:await sha256(stable(target)),targetWasProtected:current.protectedDurable===true,calendarEventId:target.calendarEventId||'',retiredArtifacts:artifacts,authorizedAt:at,createdAt:at,updatedAt:at};
 const encrypted=await encryptJson(key,event,'settings:'+eventId);
 assertMutationAllowed();
 const db=await openDatabase(),names=['meta',...STORE_NAMES],tx=db.transaction(names,'readwrite'),done=txDone(tx);
 try{
  const [metaRows,...rows]=await Promise.all(names.map(n=>requestAsPromise(tx.objectStore(n).getAll())));
  const actual={meta:Object.fromEntries(metaRows.map(x=>[x.key,x.value])),stores:Object.fromEntries(STORE_NAMES.map((n,i)=>[n,rows[i]]))};
  if(Date.now()>=request.expiresAt||runtime.locked||runtime.key!==key||!runtime.dataReady||runtime.integrityBlocked||!sameLocalSnapshot(snapshot,actual))throw Error('Base mudou durante a autorização; exclusão cancelada.');
  let tombs=withDeletedTombstone(actual.meta.syncTombstones||[],'appointments',id,true).map(t=>t.storeName==='appointments'&&t.id===id?{...t,ownerSessionDelete:true,ownerSessionKey:target.clinicalSessionId||id,...(target.calendarEventId?{ownerCalendarEventId:target.calendarEventId}:{})}:t);
  for(const a of artifacts){tombs=withDeletedTombstone(tombs,a.store,a.id,true).map(t=>t.storeName===a.store&&t.id===a.id?{...t,ownerSessionArtifactDelete:id}:t);tx.objectStore(a.store).delete(a.id);}
  tx.objectStore('settings').add({id:eventId,patientId:event.patientId,updatedAt:at,encrypted,protectedDurable:true});
  tx.objectStore('appointments').delete(id);writeTombstonesIn(tx,tombs);
 }catch(error){try{tx.abort()}catch{}await done.catch(()=>{});throw error}
 await done;
 const after=await exportRawDatabase(),log=(after.stores.settings||[]).find(r=>r.id===eventId);
 if((after.stores.appointments||[]).some(a=>a.id===id)||!(after.meta.syncTombstones||[]).some(t=>isOwnerSessionTomb(t)&&t.id===id)||artifacts.some(a=>(after.stores[a.store]||[]).some(r=>r.id===a.id)||!(after.meta.syncTombstones||[]).some(t=>t.storeName===a.store&&t.id===a.id&&t.permanent===true&&t.ownerSessionArtifactDelete===id))||!log||stable(await decryptJson(key,log.encrypted,'settings:'+eventId))!==stable(event))throw Error('Falha na releitura da exclusão. Não repita sem conferir os dados.');
 notifyChange('appointments',id,'owner-session-delete');for(const a of artifacts)notifyChange(a.store,a.id,'owner-session-empty-marker-delete');notifyChange('settings',eventId,'owner-session-delete-audit');return event;
}

// V421: explicit, owner-authorized inactivation / retirement of scheduling.
// Reuses V420 eligibility, immutable individual encrypted audit and tombstones.
// No automatic deletion; every batch is preview-bound, single-use, atomic.
let ownerScheduleChallenge=null;
export function cancelOwnerScheduleRetirement(token){
 if(!token||ownerScheduleChallenge?.token===token)ownerScheduleChallenge=null;
}
function validCivilDate(value){
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
}
async function planScheduleRetirement(snapshot,key,id,mode,cutoff,now=new Date()){
 const row=(snapshot.stores.patients||[]).find(x=>x.id===id);
 if(!row)throw Error('Cadastro não localizado.');
 const patient=await decryptJson(key,row.encrypted,'patients:'+id);
 if(patient.id!==id||!['inactivate','cleanup'].includes(mode))throw Error('Identidade ou operação inválida.');
 if(mode==='inactivate'&&['Inativo','Encerrado','Arquivado','Profissional'].includes(patient.status)||mode==='cleanup'&&patient.status!=='Inativo')throw Error('O estado do cadastro mudou. Reabra a revisão.');
 if(!validCivilDate(cutoff)||cutoff>todayISO()||(mode==='inactivate'&&cutoff!==todayISO()))throw Error('Informe uma data civil válida, não futura.');
 const domain=await readSessionDomain(snapshot,key),eligible=[],protectedRows=[];
 if(mode==='inactivate'&&domain.appointments.some(a=>a.patientId===id&&a.clinicalSessionState==='Em atendimento'&&!a.sessionEndedAt))throw Error('Encerre a sessão em andamento antes de inativar.');
 for(const target of domain.appointments){
  if(target.patientId!==id)continue;
  let inScope=false;
  if(!validCivilDate(target.date)){protectedRows.push(target.id);continue;}
  if(mode==='cleanup')inScope=target.date>cutoff;
  else if(target.date>=cutoff){
   if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(target.time||'')){protectedRows.push(target.id);continue;}
   inScope=new Date(target.date+'T'+target.time+':00').getTime()>now.getTime();
  }
  if(!inScope)continue;
  const raw=(snapshot.stores.appointments||[]).find(r=>r.id===target.id);
  if(!target.id||!target.patientId||!validCivilDate(target.date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(target.time||'')){protectedRows.push(target.id);continue;}
  let artifacts;
  try{assertOwnerEligibleSession(target,raw,{allowBookingFlag:true});artifacts=await ownerArtifacts(snapshot,domain,target,{permitShells:true});}
  catch(error){
   // Only explicit domain eligibility rejections are preservable; corruption or
   // crypto errors abort rather than being silently classified as protected.
   if(!String(error?.message||'').startsWith('Exclusão bloqueada:'))throw error;
   protectedRows.push(target.id);continue;
  }
  eligible.push({target,raw,artifacts});
 }
 const seen=new Set();
 for(const item of eligible)for(const a of item.artifacts){
  const k=tombKey(a.store,a.id);if(seen.has(k))throw Error('Marcador com vínculo compartilhado; revisão individual necessária.');seen.add(k);
 }
 const rules=[];
 for(const raw of snapshot.stores.settings||[]){
  // Decode settings to avoid bypassing an active rule with a noncanonical id.
  const v=await decryptJson(key,raw.encrypted,'settings:'+raw.id);
  if(v.id!==raw.id)throw Error('Identidade cifrada inconsistente.');
  if(v.kind==='weekly-slot'&&v.patientId===id&&v.active===true){
   if(raw.protectedFinal||raw.protectedDurable)throw Error('Regra semanal protegida; revisão necessária.');
   rules.push(v);
  }
 }
 const order=(a,b)=>String(a.target.id).localeCompare(String(b.target.id));eligible.sort(order);protectedRows.sort();rules.sort((a,b)=>a.id.localeCompare(b.id));
 return{patient,row,eligible,protectedRows,rules};
}
const summarySchedulePlan=p=>({eligible:p.eligible.length,protected:p.protectedRows.length,emptyRecords:p.eligible.flatMap(x=>x.artifacts).filter(a=>a.store==='records').length,emptyPayments:p.eligible.flatMap(x=>x.artifacts).filter(a=>a.store==='payments').length,rules:p.rules.length});
export async function beginOwnerScheduleRetirement(id,{mode,cutoff}={}){
 cancelOwnerScheduleRetirement();cancelOwnerSessionDelete();assertMutationAllowed();
 if(!id||runtime.locked||!runtime.key||!runtime.dataReady)throw Error('Cofre indisponível.');
 const token=crypto.randomUUID(),key=runtime.key;ownerScheduleChallenge={token};
 const snapshot=await exportRawDatabase();
 const plan=await planScheduleRetirement(snapshot,key,id,mode,cutoff);
 if(!snapshot.meta.vault||ownerScheduleChallenge?.token!==token||runtime.locked||runtime.key!==key||!runtime.dataReady)throw Error('Acesso mudou.');
 const expiresAt=Date.now()+120000;
 ownerScheduleChallenge={token,key,expiresAt,id,mode,cutoff,snapshot,plan};
 return {token,expiresAt,...summarySchedulePlan(plan)};
}
export async function authorizeOwnerScheduleRetirement(id,password,token){
 const request=ownerScheduleChallenge;cancelOwnerScheduleRetirement();assertMutationAllowed();
 if(!request?.plan||!token||token!==request.token||request.id!==id||Date.now()>=request.expiresAt||runtime.locked||runtime.key!==request.key||!runtime.dataReady)throw Error('Autorização vencida ou inválida. Reabra a revisão.');
 if(typeof password!=='string'||!password)throw Error('Confirme a senha do cofre.');
 const {key,mode,cutoff,snapshot}=request,vault=snapshot.meta.vault;
 const candidate=await deriveKey(password,b64ToBytes(vault.salt),vault.iterations||310000);
 if(!await verifyKey(candidate,vault.verifier).catch(()=>false))throw Error('Senha incorreta. Nenhum registro foi alterado.');
 const fresh=await exportRawDatabase();
 if(!sameLocalSnapshot(snapshot,fresh))throw Error('A base mudou desde a prévia. Reabra a revisão.');
 const plan=await planScheduleRetirement(fresh,key,id,mode,cutoff);
 if(stable(plan)!==stable(request.plan))throw Error('A elegibilidade mudou. Reabra a revisão.');
 const authorized=new Date(),at=authorized.toISOString(),cutoffTime=mode==='inactivate'?String(authorized.getHours()).padStart(2,'0')+':'+String(authorized.getMinutes()).padStart(2,'0'):'',batchId='clinical_schedule_retirement_'+crypto.randomUUID(),summary=summarySchedulePlan(plan);
 const patient={...plan.patient,sessionRecurrence:'Avulso',cancelOnInactivation:false,updatedAt:at,...(mode==='inactivate'?{status:'Inativo',inactiveAt:cutoff,careEndedAt:'',careEndedRecordedAt:'',inactivationRecordedAt:at}:{})};
 const ruleValues=plan.rules.map(rule=>({...rule,active:false,updatedAt:at}));
 const event={id:batchId,kind:'clinical-owner-schedule-retirement-v1',patientId:id,mode,cutoff,cutoffTime,cutoffExclusive:mode==='cleanup',authorizedAt:at,createdAt:at,updatedAt:at,summary,deletedSessionIds:plan.eligible.map(x=>x.target.id),preservedSessionIds:plan.protectedRows,disabledRuleIds:ruleValues.map(x=>x.id)};
 const values=[{store:'patients',value:patient},{store:'settings',value:event,durable:true},...ruleValues.map(value=>({store:'settings',value}))];
 for(const item of plan.eligible){
  const {target,raw,artifacts}=item;
  const value={id:'clinical_session_delete_'+crypto.randomUUID(),kind:'clinical-owner-session-delete-v1',eligibilityVersion:3,batchId,targetStore:'appointments',targetId:target.id,clinicalSessionId:target.clinicalSessionId||target.id,patientId:id,targetDate:target.date,targetTime:target.time,targetDigest:await sha256(stable(target)),targetWasProtected:raw.protectedDurable===true,calendarEventId:target.calendarEventId||'',retiredArtifacts:artifacts,authorizedAt:at,createdAt:at,updatedAt:at};
  values.push({store:'settings',value,durable:true});
 }
 const rows=await Promise.all(values.map(async({store,value,durable})=>({store,value,row:{id:value.id,patientId:value.patientId||'',updatedAt:value.updatedAt,encrypted:await encryptJson(key,value,store+':'+value.id),...(durable?{protectedDurable:true}:{})}})));
 const db=await openDatabase(),names=['meta',...STORE_NAMES],tx=db.transaction(names,'readwrite'),done=txDone(tx);
 try{
  const [metaRows,...records]=await Promise.all(names.map(n=>requestAsPromise(tx.objectStore(n).getAll())));
  const actual={meta:Object.fromEntries(metaRows.map(x=>[x.key,x.value])),stores:Object.fromEntries(STORE_NAMES.map((n,i)=>[n,records[i]]))};
  if(!sameLocalSnapshot(fresh,actual)||Date.now()>=request.expiresAt||runtime.locked||runtime.key!==key||!runtime.dataReady||runtime.integrityBlocked||globalThis.__rmSyncApplying)throw Error('Base mudou; nenhum registro foi alterado.');
  let tombs=actual.meta.syncTombstones||[];
  for(const {target,artifacts} of plan.eligible){
   tombs=withDeletedTombstone(tombs,'appointments',target.id,true).map(t=>t.storeName==='appointments'&&t.id===target.id?{...t,ownerSessionDelete:true,ownerSessionKey:target.clinicalSessionId||target.id,...(target.calendarEventId?{ownerCalendarEventId:target.calendarEventId}:{})}:t);
   for(const a of artifacts){tombs=withDeletedTombstone(tombs,a.store,a.id,true).map(t=>t.storeName===a.store&&t.id===a.id?{...t,ownerSessionArtifactDelete:target.id}:t);tx.objectStore(a.store).delete(a.id);}
   tx.objectStore('appointments').delete(target.id);
  }
  for(const {store,row} of rows)tx.objectStore(store).put(row);
  writeTombstonesIn(tx,tombs);
 }catch(error){try{tx.abort()}catch{}await done.catch(()=>{});throw error}
 await done;
 const after=await exportRawDatabase();
 for(const {store,value} of rows){const row=(after.stores[store]||[]).find(r=>r.id===value.id);if(!row||stable(await decryptJson(key,row.encrypted,store+':'+value.id))!==stable(value))throw Error('Falha na conferência do lote. Não repita sem verificar.');}
 for(const {target,artifacts} of plan.eligible){
  if((after.stores.appointments||[]).some(r=>r.id===target.id)||!(after.meta.syncTombstones||[]).some(t=>isOwnerSessionTomb(t)&&t.id===target.id)||artifacts.some(a=>(after.stores[a.store]||[]).some(r=>r.id===a.id)||!(after.meta.syncTombstones||[]).some(t=>t.storeName===a.store&&t.id===a.id&&t.permanent&&t.ownerSessionArtifactDelete===target.id)))throw Error('Falha na releitura do lote. Não repita sem verificar.');
 }
 for(const store of new Set(['patients','settings','appointments',...plan.eligible.flatMap(x=>x.artifacts.map(a=>a.store))]))notifyChange(store,'','owner-schedule-retirement');
 return {event,patient,ruleValues,deletedSessionIds:event.deletedSessionIds,retiredArtifacts:plan.eligible.flatMap(x=>x.artifacts),auditValues:values.filter(v=>v.durable).map(v=>v.value)};
}

// A stale offline replica can offer an appointment that was never present
// during the owner's preview. Do not silently delete it or resurrect it:
// block the conflicting import/sync for explicit review. Exact approved
// deletions continue through the V420 reconciliation below.
async function assertScheduleRetirementSafe(local,remote,key){
 const snapshots=[local,remote],auditRows=snapshots.flatMap(s=>(s.stores?.settings||[]).filter(r=>r.id?.startsWith('clinical_schedule_retirement_')));
 if(!auditRows.length)return;
 if(!key)throw Error('Conferência da inativação exige cofre desbloqueado.');
 const events=new Map();
 for(const row of auditRows){
  const event=await decryptJson(key,row.encrypted,'settings:'+row.id);
  if(event.id!==row.id||event.kind!=='clinical-owner-schedule-retirement-v1'||!event.patientId||!validCivilDate(event.cutoff)||!Number.isFinite(Date.parse(event.authorizedAt||''))||!Array.isArray(event.deletedSessionIds)||!Array.isArray(event.preservedSessionIds))throw Error('Auditoria da inativação inválida.');
  if(events.has(event.id)&&stable(events.get(event.id))!==stable(event))throw Error('Auditoria divergente da inativação.');
  events.set(event.id,event);
 }
 // Every claimed deleted session must have its exact individual audit and
 // permanent marker in the compared snapshots. Missing evidence is a conflict.
 const allTombs=snapshots.flatMap(s=>s.meta?.syncTombstones||[]);
 const sessionEvents=new Map();
 for(const snapshot of snapshots)for(const row of snapshot.stores?.settings||[]){
  if(!row.id?.startsWith('clinical_session_delete_'))continue;
  const event=await decryptJson(key,row.encrypted,'settings:'+row.id);
  if(event.batchId&&events.has(event.batchId)&&event.kind==='clinical-owner-session-delete-v1'&&event.id===row.id)sessionEvents.set(event.batchId+'|'+event.targetId,event);
 }
 for(const event of events.values())for(const id of event.deletedSessionIds){
  const entry=sessionEvents.get(event.id+'|'+id);
  if(!entry||entry.patientId!==event.patientId||!allTombs.some(t=>isOwnerSessionTomb(t)&&t.id===id))throw Error('Sincronização bloqueada: faltam auditoria ou marcador de sessão do lote.');
 }
 const latestByPatient=new Map();
 for(const event of events.values())if(!latestByPatient.has(event.patientId)||latestByPatient.get(event.patientId).authorizedAt<event.authorizedAt)latestByPatient.set(event.patientId,event);
 const processed=new Set();
 for(const event of events.values())for(const id of [...event.deletedSessionIds,...event.preservedSessionIds])processed.add(event.patientId+'|'+id);
 const reactivated=new Map();
 for(const snapshot of snapshots)for(const row of snapshot.stores?.patients||[]){
  if(!latestByPatient.has(row.id))continue;
  const p=await decryptJson(key,row.encrypted,'patients:'+row.id);
  if(p.id!==row.id)throw Error('Identidade de cadastro inconsistente.');
  const event=latestByPatient.get(p.id),effectiveAt=Date.parse(event.authorizedAt),clock=Date.parse(row.updatedAt||p.updatedAt||''),reactivation=Date.parse(p.reactivatedAt||'');
  const isOpen=!['Inativo','Encerrado','Arquivado'].includes(p.status);
  const legitimate=Number.isFinite(reactivation)&&reactivation>effectiveAt&&Number.isFinite(clock)&&reactivation<=clock&&(!p.updatedAt||Date.parse(p.updatedAt)>=reactivation);
  // A later edit on an offline replica must not win last-write-wins and
  // silently undo an authorized inactivation. A genuine later reactivation
  // remains valid; older snapshots can still merge with the protected state.
  if(isOpen&&(!Number.isFinite(clock)||clock>=effectiveAt)&&!legitimate)throw Error('Sincronização bloqueada: cadastro ativo divergente sem reativação posterior à inativação.');
  const prev=reactivated.get(p.id)||'';
  if(isOpen&&legitimate&&p.reactivatedAt>prev)reactivated.set(p.id,p.reactivatedAt);
 }
 for(const snapshot of snapshots){
  const domain=await readSessionDomain(snapshot,key);
  for(const target of domain.appointments){
   const event=latestByPatient.get(target.patientId);
   if(!event||processed.has(target.patientId+'|'+target.id))continue;
   const later=[...events.values()].some(e=>e.patientId===target.patientId&&(e.cutoffExclusive?target.date>e.cutoff:target.date>e.cutoff||target.date===e.cutoff&&target.time>e.cutoffTime));
   if(!later)continue;
   const era=reactivated.get(target.patientId);
   if(era&&era>event.authorizedAt&&target.createdAt&&target.createdAt>=era&&target.date>=era.slice(0,10))continue;
   const row=(snapshot.stores.appointments||[]).find(r=>r.id===target.id);
   try{assertOwnerEligibleSession(target,row,{allowBookingFlag:true});await ownerArtifacts(snapshot,domain,target,{permitShells:true});}
   catch(error){if(String(error?.message||'').startsWith('Exclusão bloqueada:'))continue;throw error;}
   throw Error('Sincronização bloqueada: sessão não revisada surgiu após o marco da inativação. Confira antes de repetir.');
  }
 }
}
