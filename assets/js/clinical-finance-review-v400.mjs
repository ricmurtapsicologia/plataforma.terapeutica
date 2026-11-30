// Read-only reconciliation evidence. Never creates charges or allocations.
export function reviewFinancialEvidence({sessions=[],payments=[],patients=[],scope=''}={}){
 const arr=x=>Array.isArray(x)?x.filter(Boolean):[];
 const p=arr(payments),all=arr(sessions),people=arr(patients);
 return all.filter(a=>!scope||a.patientId===scope).map(a=>{
   const explicit=p.filter(x=>x.patientId===a.patientId&&(x.appointmentId===a.id||arr(x.appointmentIds).includes(a.id)||x.clinicalSessionId===(a.clinicalSessionId||a.id)));
   const other=p.filter(x=>x.patientId!==a.patientId&&(x.appointmentId===a.id||arr(x.appointmentIds).includes(a.id)||x.clinicalSessionId===(a.clinicalSessionId||a.id)));
   const same=p.filter(x=>x.patientId===a.patientId),paid=explicit.filter(x=>x.status==='Pago'),pending=explicit.filter(x=>x.status==='Pendente');
   const person=people.find(x=>x.id===a.patientId);
   let state='review',reason='Sem pagamento explícito; conferir créditos, competência e extrato antes de cobrar.';
   if(other.length||paid.length>1||pending.length>1||(paid.length&&pending.length)){reason='Vínculos financeiros conflitantes; revisar.';}
   else if(paid.length===1){state='linked-paid';reason='Um lançamento pago com vínculo explícito; conferir valor e alocação.';}
   else if(a.paymentReconciled===true){state='document-reconciled';reason='Conciliação documental registrada; não sugerir cobrança.';}
   else if(pending.length===1){state='linked-pending';reason='Lançamento pendente vinculado; conferir antes de cobrar.';}
   else if(same.some(x=>x.status==='Pago'&&!x.appointmentId&&!arr(x.appointmentIds).length&&!x.clinicalSessionId)){reason='Há pagamento não alocado; verificar saldo antes de cobrar.';}
   const value=Number(a.value??person?.sessionValue??person?.value??0);
   return {id:a.id,patientId:a.patientId,date:a.date,time:a.time,state,reason,value:Number.isFinite(value)&&value>0?value:null,paymentIds:explicit.map(x=>x.id).filter(Boolean)};
 });
}
