import assert from 'node:assert/strict';
import {reviewFinancialEvidence} from '../assets/js/clinical-finance-review-v400.mjs';
function financeTests(review){
 const a={id:'a',patientId:'p',clinicalSessionId:'s',date:'2026-11-01'},pay={id:'q',patientId:'p',appointmentIds:['a'],status:'Pago'},patient={id:'p',sessionValue:250};
 const run=(payments=[],session=a)=>review({sessions:[session],payments,patients:[patient]})[0];
 return [['no charge inferred',run().state==='review'],['explicit paid',run([pay]).state==='linked-paid'],['duplicate paid review',run([pay,{...pay,id:'q2'}]).state==='review'],['cross patient review',run([pay,{...pay,id:'q2',patientId:'other'}]).state==='review'],['document reconciled',run([],{...a,paymentReconciled:true}).state==='document-reconciled'],['pending explicit',run([{...pay,status:'Pendente'}]).state==='linked-pending'],['unallocated payment',run([{...pay,appointmentIds:[]}]).reason.includes('não alocado')],['scope',review({sessions:[a],scope:'other'}).length===0],['session value',run().value===250],['no invalid numeric value',run([],{...a,value:'x'}).value===null]];
}
for(const [name,ok] of financeTests(reviewFinancialEvidence))assert.ok(ok,name);
