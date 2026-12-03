import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { openStore } from '../src/db.js';
import { createApp } from '../src/app.js';

async function fixture(fn:(ctx:{app:any;dir:string;close:()=>Promise<void>})=>Promise<void>){
 const dir=await mkdtemp(path.join(os.tmpdir(),'dalumat-demo-'));let db=await openStore(dir);let app=createApp(db,dir);
 try{await fn({app,dir,close:async()=>{await db.close();}})}finally{try{await db.close()}catch{}await rm(dir,{recursive:true,force:true});}
}
async function login(app:any,user:string,password:string){const agent=request.agent(app);const r=await agent.post('/api/login').send({username:user,password});assert.equal(r.status,200);return agent;}
test('authentication, reviewer permissions, tenant separation, and protected files',async()=>fixture(async({app})=>{
 const client=await login(app,'client','Demo-client-2026!');
 assert.equal((await client.get('/api/dashboard')).status,200);
 assert.equal((await client.post('/api/reconcile/assessment-aurora')).status,403);
 const rows=(await client.get('/api/assessments/assessment-aurora/requests')).body;
 const upload=await client.post(`/api/requests/${rows[0].id}/evidence`).attach('file',Buffer.from('fictional account review'),'roster.csv');assert.equal(upload.status,201);assert.equal(upload.body.revision,1);
 assert.equal((await client.post(`/api/evidence/${upload.body.id}/review`).send({outcome:'Accepted',feedback:'ok'})).status,403);
 const other=await login(app,'other-reviewer','Demo-other-2026!');
 assert.equal((await other.get(`/api/evidence/${upload.body.id}/download`)).status,404);
 assert.equal((await other.get('/api/dashboard')).body.assessments[0].id,'assessment-cobalt');
 const reviewer=await login(app,'reviewer','Demo-review-2026!');assert.equal((await reviewer.get(`/api/evidence/${upload.body.id}/download`)).status,200);
}));
test('evidence validation, immutable revisions, reviewer finding, closure and report snapshot',async()=>fixture(async({app})=>{
 const client=await login(app,'client','Demo-client-2026!'),reviewer=await login(app,'reviewer','Demo-review-2026!');
 const reqs=(await client.get('/api/assessments/assessment-aurora/requests')).body,requestId=reqs[0].id;
 assert.equal((await client.post(`/api/requests/${requestId}/evidence`).attach('file',Buffer.from([0,1,2]),'bad.exe')).status,400);
 const first=await client.post(`/api/requests/${requestId}/evidence`).attach('file',Buffer.from('Synthetic revision one'),'evidence.txt');assert.equal(first.status,201);assert.equal(first.body.revision,1);
 const decision=await reviewer.post(`/api/evidence/${first.body.id}/review`).send({outcome:'Finding confirmed',feedback:'Owner list is incomplete',action:'Document account owners',owner:'Synthetic security lead',due:'2027-01-15',closureCriteria:'Updated roster reviewed'});assert.equal(decision.status,201);
 const second=await client.post(`/api/requests/${requestId}/evidence`).attach('file',Buffer.from('Synthetic corrected revision'),'evidence.txt');assert.equal(second.body.revision,2);
 const issued=await reviewer.post('/api/reports/assessment-aurora');assert.equal(issued.status,201);const snap=issued.body.snapshot;
 assert.equal(snap.evidence.length,2);assert.equal(snap.findings.length,1);
 await client.post(`/api/requests/${reqs[1].id}/evidence`).attach('file',Buffer.from('Later submission'),'later.txt');
 const stored=(await reviewer.get(`/api/reports/${issued.body.id}`)).body;assert.deepEqual(stored.snapshot,snap);
 const close=await reviewer.post(`/api/findings/${snap.findings[0].id}/close`).send({evidenceId:second.body.id,rationale:'Corrected roster confirms the named owner'});assert.equal(close.status,200);
 const after=(await reviewer.get(`/api/reports/${issued.body.id}`)).body;assert.deepEqual(after.snapshot,snap);
}));
test('access reconciliation reports explainable unmatched and departed-person flags',async()=>fixture(async({app})=>{
 const reviewer=await login(app,'reviewer','Demo-review-2026!');const r=await reviewer.post('/api/reconcile/assessment-aurora');assert.equal(r.status,200);assert.equal(r.body.accountsEvaluated,2);assert.equal(r.body.flags.length,1);assert.equal(r.body.flags[0].account,'AC-02');assert.match(r.body.flags[0].reason,/departed/);
}));
test('database persistence preserves issued snapshots across a store restart',async()=>fixture(async({app,dir,close})=>{
 const reviewer=await login(app,'reviewer','Demo-review-2026!');const issued=await reviewer.post('/api/reports/assessment-aurora');assert.equal(issued.status,201);const id=issued.body.id;
 await close();
 const db2=await openStore(dir);const app2=createApp(db2,dir);const again=await login(app2,'reviewer','Demo-review-2026!');assert.deepEqual((await again.get(`/api/reports/${id}`)).body.snapshot,issued.body.snapshot);await db2.close();
}));
