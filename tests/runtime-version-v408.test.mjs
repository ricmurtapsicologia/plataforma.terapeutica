import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {collectReceipts} from '../assets/js/gemini-mail-receipt-v402.mjs';
const index=fs.readFileSync('index.html','utf8'),body=index.match(/<script type="importmap">([^<]+)<\/script>/)?.[1];
assert.ok(body,'Canonical import map missing');
assert.ok(index.includes("'sha256-"+createHash('sha256').update(body).digest('base64')+"'"),'Import map CSP hash mismatched');
const {imports}=JSON.parse(body);
for(const p of ['database.js','secure-sync-v260.js','drive-appdata-storage-v260.js','sync-merge-v260.mjs','clinical-reconcile-v270.js','gemini-mail-receipt-v402.mjs']){
 const key='./assets/js/'+p,target=key+'?rev='+(p==='secure-sync-v260.js'?'replica-v415':p==='database.js'?'clinical-guard-v417':p==='drive-appdata-storage-v260.js'?'vault-inventory-v411':p==='sync-merge-v260.mjs'?'private-sync-v409':['clinical-reconcile-v270.js','clinical-source-precedence-v401.mjs'].includes(p)?'clinical-integrity-v410':'clinical-runtime-v408');
 for(const suffix of ['', '?v=3.9.3&rev=clinical-durability-v404','?v=3.9.3&rev=clinical-runtime-v408'])assert.equal(imports[key+suffix],target);
}
const settings=fs.readFileSync('assets/js/modules/settings.js','utf8');
assert.ok(settings.indexOf('rm-clinical-central-v408')<settings.indexOf('rm-settings-advanced-v408'));
assert.ok(settings.includes('data-action="vault-gateway-all-v406"')&&settings.includes('data-action="export-backup"'));
const id='synthetic-v408-mail',fileId='synthetic_v408_attachment_12345',link='https://docs.google.com/document/d/'+fileId+'/edit?usp=meet_tnfm_email';
const msg={id,payload:{mimeType:'text/plain',headers:[{name:'From',value:'Gemini <gemini-notes@google.com>'},{name:'Subject',value:'Anotações: fixture'},{name:'Authentication-Results',value:'mx.google.com; dkim=pass header.i=@google.com; dmarc=pass header.from=google.com;'}],body:{attachmentId:'synthetic-part'}}};
const stats={};
const receipts=await collectReceipts(async url=>url.includes('/attachments/')?{data:Buffer.from(link).toString('base64url')}:url.includes('format=full')?structuredClone(msg):{messages:[{id}]},{},{historical:true,diagnostics:stats});
assert.equal(receipts[fileId],id);assert.equal(stats.matched,1);assert.equal(stats.verifiedMessages,1);
console.log('RUNTIME_VERSION_V408_PASS');

const inventoryCode=fs.readFileSync('assets/js/drive-appdata-storage-v260.js','utf8').replace(/^import .*?from '\.\/google-workspace-token-v260\.js';/m,"const APPDATA_SCOPE='test'; const loadWorkspaceAuthorization=async()=>({ok:true,token:'synthetic-token'});");
const inventory=await import('data:text/javascript;base64,'+Buffer.from(inventoryCode).toString('base64'));
const previousFetch=globalThis.fetch;
try{
 let requests=[];
 globalThis.fetch=async(url,options={})=>{
   const u=new URL(url);requests.push({method:options.method||'GET',url:u});
   assert.equal(options.headers.Authorization,'Bearer synthetic-token');
   if(u.pathname.endsWith('/about'))return Response.json({user:{emailAddress:'fixture@example.invalid'}});
   if(u.pathname.endsWith('/files'))return Response.json(u.searchParams.has('pageToken')?{files:[{id:'synthetic-b',name:'renamed'}]}:{files:[{id:'synthetic-a',name:'rm-clinic-sync-v2.json'}],nextPageToken:'page-two'});
   return Response.json({format:'rm-clinic-sync-v2',version:2,revision:u.pathname.endsWith('synthetic-a')?1253:5,payload:'never expose'});
 };
 const report=await inventory.inspectPrivateVaultInventory();
 assert.equal(report.count,2);assert.deepEqual(report.vaults.map(x=>x.revision),[1253,5]);
 assert.notEqual(report.vaults[0].fingerprint,report.vaults[1].fingerprint);
 assert.ok(!JSON.stringify(report).includes('never expose'));
 assert.ok(!JSON.stringify(report).includes('synthetic-a'));
 assert.ok(requests.every(x=>x.method==='GET'));
 await assert.rejects(()=>inventory.readPrivateVault(),e=>e.code==='DUPLICATE_REMOTE');
 assert.ok(requests.some(x=>x.url.searchParams.get('q')?.includes('appProperties')));
 console.log('VAULT_INVENTORY_V411_PASS');
}finally{globalThis.fetch=previousFetch;}
