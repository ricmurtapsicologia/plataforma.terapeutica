import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveClinicalIdentity} from '../assets/js/gemini-identity-v270.mjs';
import {durableMergeDecision} from '../assets/js/clinical-durability-policy-v404.mjs';
import {mergeSnapshots} from '../assets/js/sync-merge-v260.mjs';
const patients=[{id:'p1',name:'Marina Silva'},{id:'p2',name:'Paulo Nunes'}];
const base={patients,professionalName:'Doutor Teste',labels:['Doutor Teste','Conta familiar'],body:'Doutor Teste: Olá, Marina! Como vai?\nConta familiar: Tudo bem.'};
test('verified clinician vocative identifies unique patient despite unknown account',()=>assert.equal(resolveClinicalIdentity(base).patient?.id,'p1'));
test('conflicting spoken name and account require review',()=>assert.equal(resolveClinicalIdentity({...base,labels:['Doutor Teste','Paulo Nunes']}).patient,null));
test('third party mention does not identify patient',()=>assert.equal(resolveClinicalIdentity({...base,body:'Doutor Teste: Você conversou com Marina ontem?'}).patient,null));
test('multiple interlocutors require review',()=>assert.equal(resolveClinicalIdentity({...base,labels:['Doutor Teste','Conta familiar','Outro']}).patient,null));
test('substantive divergent drafts do not use latest timestamp as winner',()=>{
 const a={id:'r',patientId:'p',date:'2026-12-01',text:'Synthetic clinical draft with enough content.',status:'Rascunho'};
 assert.equal(durableMergeDecision('records',a,{...a,text:'A distinct synthetic draft with meaningful content.'}),'conflict');
 assert.equal(durableMergeDecision('records',a,{...a,text:''}),'local');
});
test('encrypted archive marker survives a stale tombstone',()=>{
 const l={stores:{settings:[{id:'arch',protectedDurable:true,updatedAt:'2026-12-01',encrypted:'synthetic'}]},meta:{syncTombstones:[]}};
 const r={stores:{settings:[]},meta:{syncTombstones:[{storeName:'settings',id:'arch',deletedAt:'2026-12-02'}]}};
 for(const [a,b] of [[l,r],[r,l]])assert.equal(mergeSnapshots(a,b,['settings']).stores.settings[0]?.id,'arch');
});
