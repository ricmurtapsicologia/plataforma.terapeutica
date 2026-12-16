import test from 'node:test';
import assert from 'node:assert/strict';
import {planCanonicalAgenda,canonicalSlot,assertCanonicalPlannedSlot} from '../assets/js/clinical-canonical-agenda-v409.mjs';
import {durableMergeDecision} from '../assets/js/clinical-durability-policy-v404.mjs';
import {resolveClinicalIdentity} from '../assets/js/gemini-identity-v270.mjs';
const p={id:'fixture-p',name:'Marina Exemplo',status:'Ativo'};
const rule={patientNames:[p.name],anchorDate:'2026-12-16',weekday:3,time:'17:00',intervalWeeks:2};
const policy={schema:'rm-clinical-canonical-schedule-v1',timeZone:'America/Sao_Paulo',effectiveDate:'2026-12-16',rules:[rule]};
const base={policy,patients:[p],today:'2026-12-16',at:'2026-12-16T10:00:00Z',makeId:(id,date,time)=>id+'_'+date+'_'+time,horizon:28};
test('recurrence is anchored every two weeks',()=>{assert.ok(canonicalSlot(rule,'2026-12-30','17:00'));assert.equal(canonicalSlot(rule,'2026-12-23','17:00'),false);assert.equal(canonicalSlot(rule,'2026-12-30','10:00'),false);});
test('cancel only invalid future slots and preserve historic and attended rows',()=>{
 const a=(id,date,time,extra={})=>({id,patientId:p.id,date,time,status:'Confirmada',duration:50,...extra});
 const appointments=[a('past','2026-12-10','10:00'),a('wrong','2026-12-24','10:00'),a('real','2026-12-17','10:00',{attendanceStatus:'Presente'}),a('correct','2026-12-16','17:00')];
 const plan=planCanonicalAgenda({...base,appointments});
 assert.equal(plan.rows.find(x=>x.id==='wrong').status,'Cancelada');assert.equal(plan.rows.find(x=>x.id==='wrong').canonicalScheduleExcluded,true);
 assert.ok(!plan.rows.some(x=>['real','past','correct'].includes(x.id)));
 assert.ok(plan.rows.some(x=>x.date==='2026-12-30'&&x.time==='17:00'));
 assert.equal(plan.blocked.some(x=>x.id==='real'),true);
 const merged=appointments.map(a=>plan.rows.find(x=>x.id===a.id)||a).concat(plan.rows.filter(x=>!appointments.some(a=>a.id===x.id)));
 assert.equal(planCanonicalAgenda({...base,appointments:merged}).rows.length,0);
});
test('linked financial or clinical data blocks cancellation',()=>{
 const a={id:'linked',patientId:p.id,date:'2026-12-24',time:'10:00',status:'Confirmada'};
 const plan=planCanonicalAgenda({...base,appointments:[a],related:[{appointmentId:a.id}]});
 assert.equal(plan.rows.some(x=>x.id===a.id),false);
});
test('stale copy cannot reactivate a cancelled noncanonical appointment',()=>{
 const a={id:'a',patientId:p.id,status:'Confirmada'},b={...a,status:'Cancelada',canonicalScheduleExcluded:true};
 assert.equal(durableMergeDecision('appointments',a,b),'remote');assert.equal(durableMergeDecision('appointments',b,a),'local');assert.equal(durableMergeDecision('appointments',b,{...a,attendanceStatus:'Presente'}),'conflict');
});
test('new noncanonical schedule is denied, actual attendance preserved',()=>{
 const row={id:'a',patientId:p.id,date:'2026-12-24',time:'10:00',status:'Agendada'};
 assert.throws(()=>assertCanonicalPlannedSlot({row,policy,patients:[p],today:base.today}));
 assert.doesNotThrow(()=>assertCanonicalPlannedSlot({row:{...row,status:'Realizada',attendanceStatus:'Presente'},policy,patients:[p],today:base.today}));
});
test('spoken patient name anywhere in dialogue, not arbitrary third party',()=>{
 const v={patients:[p],professionalName:'Profissional Teste',labels:['Profissional Teste','Conta Familiar']};
 const opening=Array(8).fill('Profissional Teste: Como foi a semana?').join('\n');
 assert.equal(resolveClinicalIdentity({...v,body:opening+'\nProfissional Teste: Como está, Marina?'}).patient?.id,p.id);
 const third=resolveClinicalIdentity({...v,body:'Profissional Teste: Você viu Marina ontem?'});
 assert.equal(third.patient,null);assert.equal(third.noKnownName,false);
 const no=resolveClinicalIdentity({...v,body:'Profissional Teste: Vamos falar da reunião administrativa.'});
 assert.equal(no.noKnownName,true);
});
