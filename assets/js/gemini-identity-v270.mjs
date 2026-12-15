export const normalizeIdentity=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();

export function participantLabels(raw=''){
  const found=new Set();
  for(const m of String(raw).matchAll(/^\s*([^\n:]{2,90}):\s+/gm)){
    const value=normalizeIdentity(m[1]);
    if(value)found.add(value);
  }
  for(const m of String(raw).matchAll(/\[([^\]\n]{2,90})\]/g)){
    const value=normalizeIdentity(m[1]);
    if(value)found.add(value);
  }
  return[...found];
}

export function patientAliases(patient){
  return[...new Set([patient?.name,patient?.preferredName].map(normalizeIdentity).filter(Boolean))];
}

function firstName(patient){return normalizeIdentity(String(patient?.preferredName||patient?.name||'').trim().split(/\s+/)[0])}
function uniqueFirstPatient(value,patients){
  const key=normalizeIdentity(value).split(' ')[0];
  if(key.length<4)return null;
  const hits=patients.filter(patient=>firstName(patient)===key);
  return hits.length===1?hits[0]:null;
}
function uniquePatientByNameValue(value,patients){
  const key=normalizeIdentity(value);
  if(!key)return null;
  const direct=patients.filter(patient=>patientAliases(patient).some(alias=>alias===key||alias.startsWith(`${key} `)||key.startsWith(`${alias} `)));
  if(direct.length===1)return direct[0];
  if(key.includes(' '))return null;
  return uniqueFirstPatient(key,patients);
}

export function learnAliasesFromDocuments({raws=[],patients=[],professionalName='',existingAliases={}}={}){
  const professional=normalizeIdentity(professionalName);
  const learned={...(existingAliases||{})};
  for(const raw of raws){
    const text=String(raw||'');
    const labels=participantLabels(text).filter(label=>label&&label!==professional);
    for(const match of text.matchAll(/\(([^)\n]{2,90})\)/g)){
      const patient=uniquePatientByNameValue(match[1],patients);
      if(!patient)continue;
      const before=normalizeIdentity(text.slice(Math.max(0,match.index-240),match.index));
      const candidates=labels
        .filter(label=>before.lastIndexOf(label)>=0)
        .sort((a,b)=>before.lastIndexOf(b)-before.lastIndexOf(a)||b.length-a.length);
      const alias=candidates[0];
      if(alias&&alias.length>=3)learned[alias]=patient.id;
    }
  }
  return learned;
}

export function identifyPatientFromDocument({raw='',patients=[],professionalName='',learnedAliases={}}={}){
  const professional=normalizeIdentity(professionalName);
  const labels=participantLabels(raw).filter(label=>label&&label!==professional);
  const rank=[];
  for(const patient of patients){
    let score=0,evidence='';
    for(const alias of patientAliases(patient)){
      if(alias.split(' ').length>=2&&labels.some(label=>label===alias||label.startsWith(`${alias} `)||alias.startsWith(`${label} `))){
        score=200;evidence='nome completo do paciente no Gemini';break;
      }
    }
    if(!score){
      for(const label of labels){
        if(learnedAliases[label]===patient.id){score=195;evidence='identificador do Meet confirmado por relação histórica explícita';break}
      }
    }
    if(!score){
      const first=firstName(patient);
      if(first.length>=4&&patients.filter(item=>firstName(item)===first).length===1&&labels.some(label=>label===first||label.startsWith(`${first} `))){
        score=150;evidence='primeiro nome único no cofre';
      }
    }
    if(score)rank.push({patient,score,evidence});
  }
  rank.sort((a,b)=>b.score-a.score);
  if(!rank.length)return{patient:null,reason:'Paciente não identificado com segurança.',labels};
  if(rank.length>1&&rank[0].score-rank[1].score<20)return{patient:null,reason:'Associação ambígua entre pacientes.',labels};
  return{...rank[0],labels};
}

// Only direct opening vocatives by the verified clinician; no mentions of third parties.
export function resolveClinicalIdentity({body='',labels=[],patients=[],professionalName='',learnedAliases={}}={}){
 const professional=normalizeIdentity(professionalName);
 const people=patients.filter(p=>p?.id&&!p.synthetic&&!p.syntheticCandidate&&!p.testArtifact&&p.status!=='Profissional');
 const other=labels.filter(l=>normalizeIdentity(l)!==professional);
 const byLabel=identifyPatientFromDocument({raw:other.map(l=>l+': fala').join('\n'),patients:people,professionalName,learnedAliases});
 if(other.length!==1||!professional)return byLabel.patient&&other.length===1?byLabel:{patient:null,reason:'Mais de um interlocutor ou profissional não confirmado; revisar identidade.'};
 const openings=String(body).split(/\r?\n/).filter(l=>{const i=l.indexOf(':');return i>0&&normalizeIdentity(l.slice(0,i))===professional;}).slice(0,5);
 const spoken=new Map();
 for(const line of openings){
  const utterance=line.slice(line.indexOf(':')+1).trimStart();
  for(const m of utterance.matchAll(/(?:^|[.!?]\s*)(?:oi|ol[aá]|e a[ií]|bom dia|boa tarde|boa noite|tudo bem)\s*,?\s+([\p{L}][\p{L}\p{M}'’-]*(?:\s+[\p{L}][\p{L}\p{M}'’-]*){0,3})(?=[,!.?]|$)/giu)){
   const patient=uniquePatientByNameValue(m[1],people);
   if(patient)spoken.set(patient.id,patient);
  }
 }
 if(spoken.size>1)return {patient:null,reason:'Mais de um nome clínico falado na abertura; revisar identidade.'};
 const called=[...spoken.values()][0];
 if(called&&byLabel.patient&&called.id!==byLabel.patient.id)return {patient:null,reason:'Nome falado diverge de conta conhecida; revisar identidade.'};
 if(byLabel.patient)return byLabel;
 if(called&&!/amb[ií]gua/i.test(byLabel.reason||''))return {patient:called,evidence:'Nome único chamado diretamente pelo profissional na abertura; conta não reconhecida.'};
 return byLabel;
}
