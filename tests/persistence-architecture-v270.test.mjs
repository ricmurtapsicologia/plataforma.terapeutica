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
assert.ok(put.indexOf('prepareEncryptedRow')>=0&&put.indexOf("db.transaction(['meta',storeName],'readwrite')")>put.indexOf('prepareEncryptedRow'),'putEncrypted deve criptografar antes de abrir a transação');
const bulk=body('bulkPutEncrypted','getDecryptedById');
assert.ok(bulk.indexOf('prepareBatch')>=0&&bulk.indexOf("db.transaction(['meta',storeName],'readwrite')")>bulk.indexOf('prepareBatch'),'bulkPutEncrypted deve criptografar o lote antes de abrir a transação');
const atomic=body('bulkPutEncryptedAtomic','getAllDecrypted');
assert.ok(atomic.indexOf('prepareBatch')>=0&&atomic.indexOf("db.transaction(names,'readwrite')")>atomic.indexOf('prepareBatch'),'bulkPutEncryptedAtomic deve preparar todos os lotes antes da transação multi-store');
const txSegment=atomic.slice(atomic.indexOf("db.transaction(names,'readwrite')"),atomic.indexOf('await done;'));
assert.equal(/await\s+(?:encryptJson|prepareBatch|prepareEncryptedRow)/.test(txSegment),false,'não pode haver WebCrypto await dentro da janela transacional');
assert.ok(atomic.includes('getDecryptedById')&&atomic.includes('Falha de verificação após gravação'),'gravação atômica deve suportar read-back verificável');
for(const block of [put,bulk,atomic]){assert.ok(block.includes('assertNoPermanentWrites')&&block.includes('assertRecordWriteVersions'),'guardas de integridade e concorrência devem estar presentes');}
console.log('persistence-architecture-v270: 8 assertions passed');
