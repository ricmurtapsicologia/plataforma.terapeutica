import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {collectReceipts} from '../assets/js/gemini-mail-receipt-v402.mjs';
const index=fs.readFileSync('index.html','utf8'),body=index.match(/<script type="importmap">([^<]+)<\/script>/)?.[1];
assert.ok(body,'Canonical import map missing');
assert.ok(index.includes("'sha256-"+createHash('sha256').update(body).digest('base64')+"'"),'Import map CSP hash mismatched');
const {imports}=JSON.parse(body);
for(const p of ['database.js','secure-sync-v260.js','sync-merge-v260.mjs','clinical-reconcile-v270.js','gemini-mail-receipt-v402.mjs']){
 const key='./assets/js/'+p,target=key+'?rev='+(['secure-sync-v260.js','sync-merge-v260.mjs'].includes(p)?'private-sync-v409':['database.js','clinical-reconcile-v270.js','clinical-source-precedence-v401.mjs'].includes(p)?'clinical-integrity-v410':'clinical-runtime-v408');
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
