import {evidenceRank} from './clinical-source-precedence-v401.mjs';
import {isSubstantiveRecord} from './clinical-documentation-policy-v374.mjs';

const str=x=>String(x??'');
const stamp=x=>str(x?.updatedAt||x?.createdAt);
const knownDifferent=(a,b,k)=>Boolean(a[k]&&b[k]&&str(a[k])!==str(b[k]));
const fields=['patientId','date','value','method','appointmentId','clinicalSessionId','competence'];
const paymentFacts=p=>JSON.stringify([...fields.map(k=>k==='value'?Number(p[k]||0):str(p[k])),[...(Array.isArray(p.appointmentIds)?p.appointmentIds:[])].map(str).sort()]);
export function durableMergeDecision(store,a,b){
 if(!a||!b)return 'normal';
 if(a.id!==b.id||knownDifferent(a,b,'patientId'))return 'conflict';
 if(store==='records'){
  if(knownDifferent(a,b,'clinicalSessionId')||knownDifferent(a,b,'appointmentId')||knownDifferent(a,b,'date'))return 'conflict';
  const av=isSubstantiveRecord(a),bv=isSubstantiveRecord(b);
  if(av!==bv)return av?'local':'remote';
  // Two substantive drafts must not silently overwrite one another merely because
  // a device has a newer clock. Keep both sides for professional review.
  if(av&&bv&&['text','followup','title'].some(k=>str(a[k]).trim()!==str(b[k]).trim()))return 'conflict';
  return 'normal';
 }
 if(store==='payments'){
  if(paymentFacts(a)!==paymentFacts(b))return 'conflict';
  if((a.status==='Pago')!==(b.status==='Pago')){
   const paid=a.status==='Pago'?a:b,other=paid===a?b:a;
   // A later explicit reversal is not silently overwritten: require review.
   if(stamp(other)>stamp(paid))return 'conflict';
   return paid===a?'local':'remote';
  }
  return 'normal';
 }
 if(store==='appointments'){
  const ae=evidenceRank(a),be=evidenceRank(b),ap=a.paymentReconciled===true,bp=b.paymentReconciled===true;
  if(Boolean(a.canonicalScheduleExcluded)!==Boolean(b.canonicalScheduleExcluded)){const excluded=a.canonicalScheduleExcluded?a:b,other=excluded===a?b:a;if(evidenceRank(other)>=2||other.paymentReconciled||other.attendanceUpdatedAt)return 'conflict';return excluded===a?'local':'remote';}
  if((ae>=2||be>=2)&&(knownDifferent(a,b,'clinicalSessionId')))return 'conflict';
  if(ae!==be&&Math.max(ae,be)>=2){
   const strong=ae>be?a:b,weak=strong===a?b:a;
   if(weak.attendanceUpdatedAt&&weak.attendanceEvidence==='platform'&&str(weak.attendanceUpdatedAt)>str(strong.attendanceUpdatedAt||strong.gemini?.attendanceVerifiedAt||strong.updatedAt))return 'conflict';
   if(weak.paymentReconciled===true&&strong.paymentReconciled!==true)return 'conflict';
   return strong===a?'local':'remote';
  }
  if(ae>=2&&be>=2&&(knownDifferent(a,b,'date')||knownDifferent(a,b,'time')||knownDifferent(a,b,'attendanceStatus')))return 'conflict';
  if(ap!==bp){const paid=ap?a:b,other=ap?b:a;if(stamp(other)>stamp(paid))return 'conflict';return ap?'local':'remote'}
 }
 return 'normal';
}
