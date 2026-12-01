import assert from 'node:assert/strict';
import {planPrivateRecordImport} from '../assets/js/clinical-private-import-policy-v400.mjs';
function policyTests(plan){
  const p={id:'p1',code:'P01',name:'Paciente ficticio',status:'Ativo'};
  const a={id:'a1',clinicalSessionId:'s1',patientId:'p1',date:'2026-01-01',time:'10:00',status:'Realizada'};
  const spec={date:a.date,time:a.time,appointmentId:a.id,clinicalSessionId:a.clinicalSessionId,sourceFileId:'synthetic-source',text:'Texto sintetico',status:'Finalizado'};
  const base={patients:[p],appointments:[a],records:[],patientSpec:{code:'P01',names:[p.name]},spec};
  const cases=[
    ['valid only candidate',{},'candidate'],
    ['name alone forbidden',{patientSpec:{names:[p.name]}},'review'],
    ['duplicate code',{patients:[p,{...p,id:'p2'}]},'review'],
    ['identity contradiction',{patientSpec:{code:'P01',names:['Outro']}},'review'],
    ['no source',{spec:{...spec,sourceFileId:''}},'review'],
    ['no stable session',{spec:{...spec,appointmentId:'',clinicalSessionId:''}},'review'],
    ['wrong time',{spec:{...spec,time:'11:00'}},'review'],
    ['cancelled',{appointments:[{...a,status:'Cancelada'}]},'review'],
    ['absent',{appointments:[{...a,attendanceStatus:'Faltou'}]},'review'],
    ['gemini-only performed',{appointments:[{...a,gemini:{fileId:'x'}}]},'review'],
    ['other patient',{appointments:[{...a,patientId:'p2'}]},'review'],
    ['duplicate session',{appointments:[a,{...a}]},'review'],
    ['preserve draft',{records:[{id:'r1',patientId:'p1',appointmentId:'a1',date:a.date,status:'Rascunho'}]},'preserve'],
    ['preserve finalized',{records:[{id:'r1',patientId:'p1',clinicalSessionId:'s1',date:a.date,status:'Finalizado'}]},'preserve'],
    ['source reuse',{records:[{id:'r2',patientId:'p2',source:{fileId:'synthetic-source'}}]},'review'],
    ['cross patient linked',{records:[{id:'r2',patientId:'p2',appointmentId:'a1',date:a.date}]},'review'],
    ['unlinked record same day',{records:[{id:'r3',patientId:'p1',date:a.date}]},'review'],
    ['blank content',{spec:{...spec,text:' '}},'review']
  ];
  return cases.map(([name,overrides,expected])=>{const actual=plan({...base,...overrides}).status;return {name,expected,actual,pass:actual===expected}});
}
const results=policyTests(planPrivateRecordImport);
for(const item of results) assert.equal(item.actual,item.expected,item.name);
console.log(`${results.length} synthetic policy tests passed`);
