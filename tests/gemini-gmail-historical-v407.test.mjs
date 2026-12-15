import test from 'node:test';
import assert from 'node:assert/strict';
import {collectReceipts,GMAIL_HISTORY_QUERY,GMAIL_NOTES_QUERY} from '../assets/js/gemini-mail-receipt-v402.mjs';
for(const historical of [false,true])test('Gmail scan includes trash and follows pagination; historical='+historical,async()=>{
 const requests=[];
 await collectReceipts(async url=>{requests.push(new URL(url).searchParams);return requests.length===1?{messages:[],nextPageToken:'next'}:{messages:[]}}, {},{historical});
 assert.equal(requests.length,2);
 for(const p of requests){assert.equal(p.get('includeSpamTrash'),'true');assert.equal(p.get('q'),historical?GMAIL_HISTORY_QUERY:GMAIL_NOTES_QUERY)}
 assert.equal(requests[1].get('pageToken'),'next');
});
