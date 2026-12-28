import assert from 'node:assert/strict';
import {sessionPresentation,attendanceConfirmed,ownerSessionAttendanceEvidence} from '../assets/js/clinical-attendance-evidence-v422.mjs';
globalThis.localStorage={getItem:()=>null};
const {data,runtime}=await import('../assets/js/state.js');
const {renderTimeline,renderPatientSummary}=await import('../assets/js/modules/patients.js');
const patient={id:'fixture',status:'Inativo',name:'Cadastro sintético'};
const base={patientId:patient.id,date:'2099-01-01',time:'10:00',status:'Realizada',attendanceStatus:''};
const cases=[
 {...base,id:'status-only'},
 {...base,id:'explicit',attendanceStatus:'Presente'},
 {...base,id:'ambiguous',attendanceEvidence:'platform',attendanceUpdatedAt:'2099-01-01T10:00:00Z'},
 {...base,id:'gemini',gemini:{attendanceVerified:true,fileId:'synthetic'}},
 {...base,id:'booking',status:'Confirmada'},
];
assert.equal(sessionPresentation(cases[0]).label,'Realizada sem presença confirmada');
assert.equal(sessionPresentation(cases[0]).symbol,'•');
assert.equal(sessionPresentation(cases[0]).agenda,'pending');
assert.equal(ownerSessionAttendanceEvidence(cases[2]),'ambiguous');
assert.equal(sessionPresentation(cases[2]).label,'Evidência clínica a conferir');
assert.equal(sessionPresentation(cases[4]).symbol,'•');
assert.equal(cases.filter(attendanceConfirmed).length,2);
for(const key of Object.keys(data))if(Array.isArray(data[key]))data[key]=[];
data.patients=[patient];data.appointments=cases;runtime.selectedPatientId=patient.id;
const markup=renderTimeline(patient),summary=renderPatientSummary(patient);
assert.match(markup,/Realizada sem presença confirmada/);
assert.match(markup,/Evidência clínica a conferir/);
assert.match(markup,/<strong>2<\/strong> presentes/);
assert.match(markup,/Não pago/);
assert.match(markup,/Sem prontuário/);
assert.match(markup,/Gerenciar/);
assert.match(summary,/2 presenças confirmadas/);
assert.match(summary,/2 sessão\(ões\) sem prontuário/);
assert.equal(cases[0].status,'Realizada');
assert.equal(cases[0].attendanceStatus,'');
console.log('V422_PRESENTATION_PASS');
