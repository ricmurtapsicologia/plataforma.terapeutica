import assert from 'node:assert/strict';
import {parseClinicalSource,recoverDocIds,sourceMeetingInfo,matchConference} from '../assets/js/clinical-source-evidence-v400.mjs';
function integrationTests(parse,ids,info,match){
 const a={calendarEventId:'evt',meetUrl:'https://meet.google.com/abc-defg-hij',sessionStartedAt:'2026-11-01T23:00:00Z',sessionEndedAt:'2026-11-01T23:50:00Z'},e={id:'evt',hangoutLink:a.meetUrl},c={name:'conferenceRecords/demo',startTime:'2026-11-01T23:02:00Z',endTime:'2026-11-01T23:48:00Z'};
 const run=(x={})=>match({appointment:a,event:e,conferences:[c],...x});
 return [
 ['notes separate',parse('Resumo\nExemplo de sessão.\n📖 Transcrição\n00:00:00\nPessoa: Texto.').summary==='Exemplo de sessão.'],
 ['transcript detected',parse('Resumo\nExemplo\nTranscrição\nPessoa: Texto.').hasTranscript],
 ['vertical tabs normalized',parse('Resumo\u000bExemplo').hasSummary],
 ['missing summary not usable',!parse('Resumo\nO resumo desta reunião não foi gerado porque não havia conversas suficientes.').hasSummary],
 ['institutional review',parse('Resumo\nCapacitação institucional sobre tema profissional.').institutional],
 ['no transcript fabricated',!parse('Resumo\nExemplo').hasTranscript],
 ['duplicate link',ids('https://docs.google.com/document/d/abcdefghijk/edit https://docs.google.com/document/d/abcdefghijk/edit').length===1],
 ['reject external domain',ids('https://evil.example/document/d/abcdefghijk/edit').length===0],
 ['canonical title',info('Reunião 2026/11/01 20:00').time==='20:00'],
 ['renamed doc',info('GMRAW_20260810T1904__ANOTACOES_GEMINI').date==='2026-08-10'],
 ['source date',info('T – Exemplo','Reunião em 2 de set. de 2026 às 20:28 GMT-03:00').date==='2026-09-02'],
 ['unique conference',run().ok],
 ['wrong event',!run({event:{...e,id:'other'}}).ok],
 ['wrong Meet code',!run({event:{...e,hangoutLink:'https://meet.google.com/xxx-yyyy-zzz'}}).ok],
 ['no actual interval',!run({appointment:{...a,sessionEndedAt:''}}).ok],
 ['reused code outside time',!run({conferences:[{...c,startTime:'2026-11-02T23:00:00Z',endTime:'2026-11-02T23:50:00Z'}]}).ok],
 ['ambiguous conferences',!run({conferences:[c,{...c,name:'conferenceRecords/second'}]}).ok],
 ['cancelled event',!run({event:{...e,status:'cancelled'}}).ok]
 ];
}
for(const [name,ok] of integrationTests(parseClinicalSource,recoverDocIds,sourceMeetingInfo,matchConference))assert.ok(ok,name);
