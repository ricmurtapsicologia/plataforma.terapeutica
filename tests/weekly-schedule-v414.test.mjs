import test from 'node:test';
import assert from 'node:assert/strict';
import {weeklyRule,monday,describeRule,validateSlot,reviewWeeklies,holdRow,visibleSlot,weekNotice,calendarSlotAllowed} from '../assets/js/weekly-schedule-v414.mjs';
const p={id:'test-A',status:'Ativo'};
const rule=weeklyRule(p,'2027-01-04','19:00');
const row=(id,date='2027-01-05',time='09:00',extra={})=>({id,date,time,patientId:p.id,status:'Agendada',...extra});
const db=(...appointments)=>({patients:[p],appointments,settings:[rule],payments:[],records:[],notes:[]});
test('semana civil, limite de vigência, datas inválidas e conta inativa',()=>{
  assert.equal(monday('2027-01-03'),'2026-12-28');
  assert.equal(describeRule(rule),'segunda-feira às 19:00');
  assert.throws(()=>weeklyRule(p,'2027-02-29','10:00'));
  assert.throws(()=>weeklyRule({...p,status:'Inativo'},'2027-02-15','10:00'));
  assert.throws(()=>weeklyRule(p,'2027-02-15','25:00'));
  assert.doesNotThrow(()=>validateSlot(db(),row('old','2027-01-03')));
});
test('horário único, sem criar sessões, sem afetar terceiros',()=>{
  const a=row('valid','2027-01-04','19:00'),b=row('extra'),other=row('other',undefined,undefined,{patientId:'test-B'});
  const d=db(a,b,other,row('old','2027-01-03'),row('later','2027-01-18','19:00'));
  const initial=structuredClone(d);
  assert.deepEqual(reviewWeeklies(d,rule).hold,[b]);
  assert.deepEqual(d,initial);
  assert.throws(()=>validateSlot(d,b),/Horário fixo/);
  assert.throws(()=>validateSlot(d,{...a,id:'copy'}),/Já existe/);
  assert.doesNotThrow(()=>validateSlot(d,other));
  assert.doesNotThrow(()=>validateSlot(d,row('next','2027-01-11','19:00')));
  assert.doesNotThrow(()=>validateSlot(db(a),a));
  assert.doesNotThrow(()=>validateSlot(db({...a,status:'Cancelada'}),{...a,id:'new'}));
});
test('sessões comprovadas, registros, notas e pagamentos ficam preservados',()=>{
  const d=db(...[{attendanceStatus:'Presente'},{status:'Realizada'},{sessionStartedAt:'s'},{gemini:{fileId:'f'}},{paymentReconciled:true},{attendanceStatus:'Faltou'},{},{},{}].map((extra,i)=>row('id'+i,'2027-01-05',(10+i)+':00',extra)));
  d.payments.push({patientId:p.id,appointmentId:'id6',status:'Pago'});
  d.records.push({patientId:p.id,appointmentId:'id7'});
  d.notes.push({patientId:p.id,clinicalSessionId:'id8'});
  const plan=reviewWeeklies(d,rule);
  assert.equal(plan.hold.length,0);
  assert.equal(plan.preserved.length,9);
});
test('reserva já ocupada por sessão com evidência tem prioridade',()=>{
  const a=row('a','2027-01-04','19:00'),b={...a,id:'b',attendanceStatus:'Presente'};
  assert.deepEqual(reviewWeeklies(db(a,b),rule).hold,[a]);
  const held=holdRow(a,'time');
  assert.equal(held.weeklyHold.status,'Agendada');
  assert.equal(visibleSlot(held,p),false);
  assert.equal(reviewWeeklies(db(held,b),rule).hold.length,0);
  assert.equal(weekNotice(db(held,b),[held,b]),'');
});
test('Agenda externa não pode recriar nem deslocar agendamento fixo',()=>{
  const a=row('a','2027-01-04','19:00'),b=row('b'),d=db(a,b);
  assert.equal(calendarSlotAllowed(d,p.id,b,a),false);
  assert.equal(calendarSlotAllowed(d,p.id,b),false);
  assert.equal(calendarSlotAllowed(d,p.id,a),false);
  assert.equal(calendarSlotAllowed(d,p.id,a,a),true);
  assert.equal(calendarSlotAllowed(d,p.id,a,holdRow(a,'time')),false);
  assert.equal(calendarSlotAllowed(d,'test-B',b),true);
  assert.equal(calendarSlotAllowed(d,p.id,row('old','2027-01-01')),true);
  assert.equal(calendarSlotAllowed(d,p.id,row('old','2027-01-01'),a),false);
});
test('histórico realizado continua acessível para cadastro inativo e alerta de base vazia',()=>{
  assert.equal(visibleSlot(row('a'),{status:'Inativo',careEndedAt:'2027-01-01'}),false);
  assert.equal(visibleSlot({...row('a'),status:'Realizada'},{status:'Inativo',careEndedAt:'2027-01-01'}),true);
  assert.match(weekNotice({...db(),patients:[]},[]),/Base local vazia/);
  assert.match(weekNotice(db(row('a')),[row('a')]),/fora do horário/);
});
