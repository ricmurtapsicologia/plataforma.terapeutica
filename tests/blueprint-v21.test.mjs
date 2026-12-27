import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage={getItem:()=>null};
const {data,runtime,todayISO}=await import('../assets/js/state.js');
const {pendingClinicalItems,renderBlueprintDashboard,renderRecordQueue}=await import('../assets/js/modules/dashboard-blueprint-v21.js');
const {renderFinance}=await import('../assets/js/modules/finance.js');
let d=todayISO();
data.patients=[{id:'synthetic-a',name:'Paciente fictício',status:'Ativo'}];
data.appointments=[{id:'synthetic-session',patientId:'synthetic-a',date:d,time:'09:00',status:'Realizada',attendanceStatus:'Compareceu'}];
test('fila usa vínculo estrito e não elimina prontuários com vínculo ambíguo',()=>{
 assert.equal(pendingClinicalItems(data.appointments,[]).length,1);
 assert.equal(pendingClinicalItems(data.appointments,[{id:'orphan',patientId:'other',appointmentId:'synthetic-session',status:'Finalizado',text:'Texto clínico fictício'}]).length,1);
 assert.match(renderRecordQueue(),/Conferir ata e prontuário/);
});
test('painel usa a sessão em andamento antes da próxima e mantém navegação original',()=>{
 data.appointments.push({id:'running-a',patientId:'synthetic-a',date:d,time:'11:00',status:'Confirmada',sessionStartedAt:new Date().toISOString()});
 const result=renderBlueprintDashboard();
 assert.match(result,/SESSÃO EM ANDAMENTO/);
 assert.match(result,/data-rm-session-timer="running-a"/);
 assert.match(result,/data-route="records"/);
 assert.match(result,/clinical-session-end-v370/);
});
test('finanças começam ocultas sem inserir valores em gráficos',()=>{
 runtime.financeHidden=true;
 data.payments=[{id:'synthetic-payment',patientId:'synthetic-a',date:d,status:'Pago',value:1234.56}];
 const hidden=renderFinance({global:true});
 assert.match(hidden,/Mostrar valores/);
 assert.doesNotMatch(hidden,/1\.234,56|finance-column-chart/);
 runtime.financeHidden=false;
 assert.match(renderFinance({global:true}),/1\.234,56/);
});
