import assert from 'node:assert/strict';
import fs from 'node:fs';
const src=fs.readFileSync(new URL('../assets/js/database.js',import.meta.url),'utf8');
function body(name,next){
  const start=src.indexOf(`export async function ${name}`);
  assert.ok(start>=0,`${name} deve existir`);
  const end=next?src.indexOf(`export async function ${next}`,start+1):src.length;
  return src.slice(start,end<0?src.length:end);
}
const put=body('putEncrypted','bulkPutEncrypted');
assert.ok(put.includes("db.transaction(['meta',storeName],'readwrite')")&&put.indexOf('await prepareEncryptedRow')<put.indexOf("db.transaction(['meta',storeName],'readwrite')"),'putEncrypted deve criptografar antes de abrir a transação multi-store');
const bulk=body('bulkPutEncrypted','getDecryptedById');
assert.ok(bulk.includes("db.transaction(['meta',storeName],'readwrite')")&&bulk.indexOf('await prepareBatch')<bulk.indexOf("db.transaction(['meta',storeName],'readwrite')"),'bulkPutEncrypted deve criptografar o lote antes de abrir a transação multi-store');
const atomic=body('bulkPutEncryptedAtomic','getAllDecrypted');
assert.ok(atomic.indexOf('prepareBatch')<atomic.indexOf("db.transaction(names,'readwrite')"),'bulkPutEncryptedAtomic deve preparar todos os lotes antes da transação multi-store');
assert.ok(put.includes('await assertRecordWriteVersions')&&bulk.includes('await assertRecordWriteVersions')&&atomic.includes('await assertRecordWriteVersions'),'proteção contra escrita concorrente obrigatória');
assert.ok(atomic.includes('recoveryOnly')&&atomic.includes('isValidatedRecord(before)'),'recuperação não deve sobrescrever prontuário existente');
const txSegment=atomic.slice(atomic.indexOf("db.transaction(names,'readwrite')"),atomic.indexOf('await done;'));
assert.equal(/await\s+(?:encryptJson|prepareBatch|prepareEncryptedRow)/.test(txSegment),false,'não pode haver WebCrypto await dentro da janela transacional');
assert.ok(atomic.includes('getDecryptedById')&&atomic.includes('Falha de verificação após gravação'),'gravação atômica deve suportar read-back verificável');
console.log('persistence-architecture-v270: 7 assertions passed');

const importer=fs.readFileSync(new URL('../assets/js/clinical-private-record-import-v353.js',import.meta.url),'utf8');
const policy=fs.readFileSync(new URL('../assets/js/clinical-documentation-policy-v374.mjs',import.meta.url),'utf8');
function extractFunction(code,name){const start=code.indexOf('function '+name+'(');assert.ok(start>=0,name);const end=code.indexOf('\n}',start);assert.ok(end>start,name);return code.slice(start,end+2)}
const validated=src.match(/export const isValidatedRecord=([^\n]+)/)[1].replace(/;$/,'');
const functions=new Function(`
const arr=v=>Array.isArray(v)?v.filter(Boolean):[];
const norm=v=>String(v||'').trim().toLowerCase();
const namesOf=p=>new Set([norm(p.name),norm(p.preferredName)].filter(Boolean));
const sessionKey=a=>a?.clinicalSessionId||a?.id||'';
const linkedTo=(r,a)=>Boolean(r&&(r.appointmentId===a?.id||r.clinicalSessionId===sessionKey(a)));
const isValidatedRecord=${validated};
${extractFunction(policy,'isPlaceholderRecord')}
${extractFunction(importer,'recoveryTarget')}
${extractFunction(importer,'originalFromCheckpoints')}
return {recoveryTarget,originalFromCheckpoints,isPlaceholderRecord,isValidatedRecord};
`)();
const {recoveryTarget,originalFromCheckpoints,isPlaceholderRecord,isValidatedRecord}=functions;
const patient={id:'synthetic-p',name:'Synthetic Patient',code:'TEST'};
const appointment={id:'synthetic-a',patientId:patient.id,date:'2026-01-01',time:'20:00',status:'Realizada'};
const spec={date:appointment.date,time:appointment.time,sourceFileId:'synthetic-source'},patientSpec={names:[patient.name],code:patient.code};
const record={id:'synthetic-r',patientId:patient.id,date:appointment.date,time:'20:01',appointmentId:appointment.id,status:'Finalizado',text:'Synthetic clinical record.'};
const checkpoint=records=>[{kind:'clinicalHealthRollback',snapshot:{records}}];
assert.equal(recoveryTarget(patientSpec,spec,[patient],[appointment],[]).patient?.id,patient.id);
assert.equal(recoveryTarget({...patientSpec,code:'OTHER'},spec,[patient],[appointment],[]).missingPatient,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient,{...patient,id:'other'}],[appointment],[]).missingPatient,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[{...appointment,status:'Agendada'}],[]).missingSession,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[{...appointment,status:'Cancelada'}],[]).missingSession,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[appointment,{...appointment,id:'other'}],[]).missingSession,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[appointment],[record]).preserved,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[appointment],[{...record,status:'Rascunho'}]).preserved,1);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[appointment],[{...record,status:'Rascunho',text:'Não há prontuário.'}]).existing?.id,record.id);
assert.equal(recoveryTarget(patientSpec,spec,[patient],[appointment],[{...record,date:'2026-01-02'}]).missingSession,1);
assert.deepEqual(originalFromCheckpoints(checkpoint([record]),patient,appointment,spec),record);
assert.equal(originalFromCheckpoints(checkpoint([{...record,patientId:'other'}]),patient,appointment,spec),null);
assert.equal(originalFromCheckpoints(checkpoint([{...record,appointmentId:'other'}]),patient,appointment,spec),null);
assert.throws(()=>originalFromCheckpoints(checkpoint([record,{...record,text:'Different'}]),patient,appointment,spec));
assert.equal(isPlaceholderRecord({...record,id:'missing_record_abc'}),false);
assert.equal(isPlaceholderRecord({id:'missing_record_abc',text:''}),true);
assert.equal(isPlaceholderRecord({id:'normal',text:'Não há prontuário.'}),true);
assert.equal(isValidatedRecord(record),true);
console.log('clinical-recovery-v402: 18 assertions passed');
