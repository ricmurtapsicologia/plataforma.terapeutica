import test from 'node:test';
import assert from 'node:assert/strict';
import {isolateDurableConflicts,entityState,buildBaseline,conflictKeys} from '../assets/js/sync-merge-v260.mjs';

const stores=['formulations','records','appointments','payments','notes'];
const snapshot=(side)=>({format:'rm-local-backup',version:4,meta:{syncTombstones:[],vault:{salt:'synthetic'}},stores:Object.fromEntries(stores.map(s=>[s,[]]))});
const row=(id,side)=>({id,updatedAt:side==='local'?'2026-01-02':'2026-01-03',encrypted:{data:side+id}});
test('mixed 17 clinical conflicts preserve both versions and merge unrelated rows',()=>{
 const local=snapshot('local'),remote=snapshot('remote'),keys=[];
 for(const [s,count] of [['formulations',5],['records',10],['appointments',2]])for(let i=0;i<count;i++){const id=s+i;keys.push(s+':'+id);local.stores[s].push(row(id,'local'));remote.stores[s].push(row(id,'remote'))}
 local.stores.notes.push(row('note-local','local'));remote.stores.notes.push(row('note-remote','remote'));
 const before=JSON.stringify([local,remote]);const result=isolateDurableConflicts(local,remote,keys,stores);assert.ok(result);
 for(const k of keys){const [s,id]=k.split(':');assert.deepEqual(entityState(result.localResult,s,id).row,entityState(local,s,id).row);assert.deepEqual(entityState(result.remoteResult,s,id).row,entityState(remote,s,id).row)}
 assert.equal(result.localResult.stores.notes.length,2);assert.equal(result.remoteResult.stores.notes.length,2);assert.equal(JSON.stringify([local,remote]),before);
});
test('formulation deletion conflict remains fail-closed',()=>{
 const local=snapshot('local'),remote=snapshot('remote');local.stores.formulations.push(row('f','local'));remote.meta.syncTombstones.push({storeName:'formulations',id:'f',deletedAt:'2026-01-04'});
 assert.equal(isolateDurableConflicts(local,remote,['formulations:f'],stores),null);
});
test('unsupported conflict remains fail-closed',()=>{
 const local=snapshot('local'),remote=snapshot('remote');local.stores.notes.push(row('n','local'));remote.stores.notes.push(row('n','remote'));
 assert.equal(isolateDurableConflicts(local,remote,['notes:n'],stores),null);
});
