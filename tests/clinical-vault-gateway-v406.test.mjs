import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVaultAudit,selfAuditMessage} from '../assets/js/clinical-vault-gateway-core-v406.mjs';
const fixture={
 patients:[{id:'p1',name:'PRIVATE_PATIENT'},{id:'p2',name:'TEST_PATIENT',synthetic:true}],
 appointments:[{id:'a1',patientId:'p1',date:'2026-11-18',time:'19:00',status:'Realizada'},{id:'a2',patientId:'p1',date:'2026-12-02',time:'19:00',status:'Realizada'}],
 records:[{id:'r1',patientId:'p1',appointmentId:'a1',date:'2026-11-18',status:'Finalizado',text:'PRIVATE_RECORD'},{id:'r2',patientId:'p1',appointmentId:'unknown',date:'2026-12-02',text:'PRIVATE_ORPHAN_RECORD'}],
 payments:[{id:'pay1',patientId:'p1',status:'Pago',value:1234}]
};
test('aggregate audit identifies missing and orphaned records but discloses no patient details',()=>{
 const report=buildVaultAudit(fixture);
 assert.equal(report.counts.confirmedWithoutRecord,1);assert.equal(report.counts.orphanRecords,1);
 assert.equal(report.counts.identifiedTestPatients,1);assert.equal(report.counts.confirmedPayments,1);
 const json=JSON.stringify(report);for(const secret of ['PRIVATE_PATIENT','PRIVATE_RECORD','PRIVATE_ORPHAN_RECORD','2026-11-18','1234','p1','a1'])assert.ok(!json.includes(secret));
 assert.equal(report.sessions,undefined);
});
test('single patient report includes dates and status only and rejects unknown patient',()=>{
 const r=buildVaultAudit(fixture,{patientId:'p1'});assert.equal(r.counts.patients,1);assert.equal(r.sessions[0].record,'missing');assert.equal(r.sessions[1].record,'final');
 const j=JSON.stringify(r);for(const secret of ['PRIVATE_PATIENT','PRIVATE_RECORD','PRIVATE_ORPHAN_RECORD','p1','a1','1234'])assert.ok(!j.includes(secret));
 assert.throws(()=>buildVaultAudit(fixture,{patientId:'unknown'}));
});
test('report email cannot inject another recipient',()=>{
 const r=buildVaultAudit(fixture);assert.throws(()=>selfAuditMessage(r,'owner@example.com\r\nBcc: other@example.com'));assert.ok(selfAuditMessage(r,'owner@example.com').startsWith('To: owner@example.com\r\n'));
});
