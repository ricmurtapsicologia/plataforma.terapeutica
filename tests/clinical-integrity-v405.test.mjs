import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeSnapshots,isolateDurableConflicts} from '../assets/js/sync-merge-v260.mjs';

const stores=['records','appointments','payments','patients'];
const snap=(rows={},tombs=[])=>({format:'rm-local-backup',version:4,stores:Object.fromEntries(stores.map(k=>[k,rows[k]||[]])),meta:{syncTombstones:tombs,vault:{salt:'synthetic'}}});
const row=(id,updatedAt,encrypted,extra={})=>({id,updatedAt,encrypted,...extra});
for(const store of ['records','appointments','payments']){
 test(store+' survives a newer tombstone, in both directions',()=>{
  const a=snap({[store]:[row('a','2026-01-01','original',{protectedDurable:true})]});
  const b=snap({},[{storeName:store,id:'a',deletedAt:'2026-12-01'}]);
  for(const [l,r] of [[a,b],[b,a]]){
   const merged=mergeSnapshots(l,r,stores);
   assert.equal(merged.stores[store][0].encrypted,'original');
   assert.equal(merged.meta.syncTombstones.length,0);
  }
 });
}
test('isolated clinical conflict preserves each final version while distributing independent changes',()=>{
 const l=snap({records:[row('r','2026-01-01','local',{protectedFinal:true})],appointments:[row('a','2026-02-01','new',{protectedDurable:true})]});
 const r=snap({records:[row('r','2026-02-01','remote',{protectedFinal:true})],payments:[row('p','2026-02-01','paid',{protectedDurable:true})]});
 const p=isolateDurableConflicts(l,r,['records:r'],stores);
 assert.equal(p.localResult.stores.records[0].encrypted,'local');
 assert.equal(p.remoteResult.stores.records[0].encrypted,'remote');
 for(const x of [p.localResult,p.remoteResult]){assert.equal(x.stores.appointments.length,1);assert.equal(x.stores.payments.length,1);}
 assert.equal(isolateDurableConflicts(l,r,['patients:x'],stores),null);
 assert.equal(isolateDurableConflicts(l,r,['records:x'],stores),null);
});
test('permanently retired synthetic patient is not resurrected',()=>{
 const l=snap({patients:[row('fake','2026-11-01','fixture')]});
 const r=snap({},[{storeName:'patients',id:'fake',deletedAt:'2026-01-01',permanent:true,retiredFixture:true}]);
 assert.equal(mergeSnapshots(l,r,stores).stores.patients.length,0);
});
