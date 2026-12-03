import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { openStore } from '../src/db.js';
import { createApp } from '../src/app.js';
import { runtimeConfig } from '../src/server.js';

const marker = '.dalumat-isolated-test-storage';
const markerText = 'isolated synthetic test storage';

async function fixture(run: (context: { app: any; db: any; dir: string; close: () => Promise<void> }) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dalumat-test-suite-'));
  await writeFile(path.join(dir, marker), markerText);
  const store = await openStore(dir);
  const app = createApp(store.db, store.dataDir, 3000);
  const close = async () => store.db.close();
  try { await run({ app, db: store.db, dir, close }); }
  finally { await store.db.close().catch(() => undefined); await rm(dir, { recursive: true, force: true }); }
}

async function login(app: any, username: string, password: string) {
  const agent = requestAgent(app);
  const response = await agent.post('/api/login').send({ username, password });
  assert.equal(response.status, 200);
  assert.match(response.headers['set-cookie'][0], /HttpOnly/i);
  assert.match(response.headers['set-cookie'][0], /SameSite=Strict/i);
  return agent;
}

function requestAgent(app: any) {
  const agent = request.agent(app);
  const post = agent.post.bind(agent);
  agent.post = (url: string) => post(url).set('Origin', 'http://127.0.0.1:3000');
  return agent;
}

function upload(agent: any, requestId: string, body: string, key: string = crypto.randomUUID(), filename = 'synthetic.txt') {
  return agent.post(`/api/requests/${requestId}/evidence`)
    .set('Idempotency-Key', key)
    .attach('file', Buffer.from(body), filename);
}

test('local runtime rejects unsafe binding, production settings, and operational database settings', () => {
  assert.equal(runtimeConfig({}).host, '127.0.0.1');
  assert.throws(() => runtimeConfig({ HOST: '0.0.0.0' }), /only to 127\.0\.0\.1/);
  assert.throws(() => runtimeConfig({ NODE_ENV: 'production' }), /not supported/);
  assert.throws(() => runtimeConfig({ DATABASE_URL: 'postgres://example.invalid' }), /not supported/);
});

test('storage accepts only the dedicated portfolio folder or a marked temporary test directory', async () => {
  const unsafe = await mkdtemp(path.join(os.tmpdir(), 'unmarked-test-'));
  try {
    await assert.rejects(openStore(unsafe), /dalumat-test- prefix/);
    const markedWrongName = await mkdtemp(path.join(os.tmpdir(), 'dalumat-test-'));
    try { await assert.rejects(openStore(markedWrongName), /isolation marker/); }
    finally { await rm(markedWrongName, { recursive: true, force: true }); }
    const malformed = await mkdtemp(path.join(os.tmpdir(), 'dalumat-test-'));
    try {
      await writeFile(path.join(malformed, marker), markerText);
      await writeFile(path.join(malformed, 'objects'), 'not a directory');
      await assert.rejects(openStore(malformed), /EEXIST|not a directory/i);
    } finally { await rm(malformed, { recursive: true, force: true }); }
  } finally { await rm(unsafe, { recursive: true, force: true }); }
});

test('authentication rate limits failures and enforces role and tenant boundaries', async () => fixture(async ({ app }) => {
  assert.equal((await requestAgent(app).post('/api/login').send({ username: 'reviewer', password: 'x'.repeat(70 * 1024) })).status, 413);
  const client = await login(app, 'client', 'Demo-client-2026!');
  assert.equal((await client.post('/api/reconcile/assessment-aurora')).status, 403);
  assert.equal((await client.post('/api/assessments').send({ title: 'No', dueDate: '2026-12-10', controlIds: ['CTL-01'] })).status, 403);
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const cobalt = await login(app, 'other-reviewer', 'Demo-other-2026!');
  const dashboard = (await cobalt.get('/api/dashboard')).body;
  assert.equal(dashboard.organization.name, 'Cobalt Orchard (fictional)');
  assert.equal(dashboard.assessments.some((item: any) => item.id === 'assessment-aurora'), false);
  assert.equal((await cobalt.get('/api/assessments/assessment-aurora/requests')).status, 404);
  assert.equal((await client.post('/api/reports/assessment-aurora')).status, 403);
  assert.equal((await reviewer.post('/api/assessments').send({ title: 'New fictional review', dueDate: '2027-01-10', controlIds: ['CTL-01', 'CTL-02'] })).status, 201);
  const invalid = requestAgent(app);
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await invalid.post('/api/login').send({ username: 'reviewer', password: 'wrong' })).status, 401);
  assert.equal((await invalid.post('/api/login').send({ username: 'reviewer', password: 'wrong' })).status, 429);
}));

test('origin validation, upload validation, protected file access, idempotent retries, and concurrency-safe revisions', async () => fixture(async ({ app, db, dir }) => {
  const client = await login(app, 'client', 'Demo-client-2026!');
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const requests = (await client.get('/api/assessments/assessment-aurora/requests')).body;
  const requestId = requests[0].id;
  assert.equal((await client.post('/api/logout').set('Origin', 'https://attacker.example')).status, 403);
  assert.equal((await upload(client, requestId, 'bad file', 'invalid-extension-1', 'not.exe')).status, 400);

  const retryKey = 'repeat-upload-key-001';
  const repeated = await Promise.all([
    upload(client, requestId, 'Same synthetic content', retryKey, 'same.txt'),
    upload(client, requestId, 'Same synthetic content', retryKey, 'same.txt'),
  ]);
  assert.deepEqual(repeated.map((result) => result.status).sort(), [200, 201]);
  assert.equal(repeated[0].body.id, repeated[1].body.id);
  assert.equal(repeated[0].body.revision, 1);
  assert.equal((await upload(client, requestId, 'Different synthetic content', retryKey, 'same.txt')).status, 409);

  const concurrent = await Promise.all([
    upload(client, requestId, 'Concurrent revision B', 'concurrent-key-0002', 'b.txt'),
    upload(client, requestId, 'Concurrent revision C', 'concurrent-key-0003', 'c.txt'),
  ]);
  assert.deepEqual(concurrent.map((result) => result.status).sort(), [201, 201]);
  assert.deepEqual(concurrent.map((result) => result.body.revision).sort(), [2, 3]);
  const history = await reviewer.get(`/api/requests/${requestId}/compare`);
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.revisions.map((row: any) => row.revision), [1, 2, 3]);
  assert.equal((await db.query('select count(*)::int n from evidence where request_id=$1', [requestId])).rows[0].n, 3);

  const foreign = await login(app, 'other-reviewer', 'Demo-other-2026!');
  assert.equal((await foreign.get(`/api/evidence/${repeated[0].body.id}/download`)).status, 404);
  assert.equal((await reviewer.get(`/api/evidence/${repeated[0].body.id}/download`)).status, 200);
  const objectKey = (await db.query('select object_key from evidence where id=$1', [repeated[0].body.id])).rows[0].object_key;
  assert.equal((await reviewer.get(`/${objectKey}`)).status, 404, 'private objects must not be served from static paths');
  const files = await readdir(path.join(dir, 'objects'));
  assert.equal(files.length, 3, 'idempotent retry must not create an extra private object');

  await db.exec("create unique index force_upload_failure on evidence(original_name)");
  const failed = await upload(client, requestId, 'A distinct payload', 'failed-db-key-0001', 'same.txt');
  assert.equal(failed.status, 409);
  assert.equal((await readdir(path.join(dir, 'objects'))).length, 3, 'failed DB insert must remove the new object file');
}));

test('review and finding writes roll back together and duplicate review is rejected', async () => fixture(async ({ app, db }) => {
  const client = await login(app, 'client', 'Demo-client-2026!');
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const requestId = (await client.get('/api/assessments/assessment-aurora/requests')).body[0].id;
  const evidence = await upload(client, requestId, 'Synthetic control evidence', 'review-evidence-key-0001');
  assert.equal(evidence.status, 201);

  await db.exec("alter table findings add constraint force_finding_failure check (title <> 'Force transaction rollback')");
  const failed = await reviewer.post(`/api/evidence/${evidence.body.id}/review`).send({
    outcome: 'Finding confirmed', feedback: 'A material gap was identified.', action: 'Force transaction rollback',
    owner: 'Synthetic owner', dueDate: '2027-01-20', closureCriteria: 'A replacement roster is reviewed.',
  });
  assert.equal(failed.status, 500);
  assert.equal((await db.query('select count(*)::int n from reviews')).rows[0].n, 0);
  assert.equal((await db.query('select count(*)::int n from findings')).rows[0].n, 0);
  await db.exec('alter table findings drop constraint force_finding_failure');

  const created = await reviewer.post(`/api/evidence/${evidence.body.id}/review`).send({
    outcome: 'Finding confirmed', feedback: 'Owner mapping is incomplete.', action: 'Record account ownership',
    owner: 'Synthetic security lead', dueDate: '2027-01-20', closureCriteria: 'Updated roster is reviewed.',
  });
  assert.equal(created.status, 201);
  assert.equal((await reviewer.post(`/api/evidence/${evidence.body.id}/review`).send({ outcome: 'Accepted', feedback: 'Duplicate decision.' })).status, 409);
  assert.equal((await db.query('select count(*)::int n from reviews')).rows[0].n, 1);
}));

test('finding closure is atomic, requires newer related evidence, and cannot be duplicated', async () => fixture(async ({ app, db }) => {
  const client = await login(app, 'client', 'Demo-client-2026!');
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const requests = (await client.get('/api/assessments/assessment-aurora/requests')).body;
  const target = requests[0];
  const initial = await upload(client, target.id, 'Original evidence', 'closure-evidence-key-001');
  const review = await reviewer.post(`/api/evidence/${initial.body.id}/review`).send({
    outcome: 'Finding confirmed', feedback: 'Corrective action is required.', action: 'Update account register',
    owner: 'Synthetic owner', dueDate: '2027-02-01', closureCriteria: 'A reconciled register is checked.',
  });
  assert.equal(review.status, 201);
  const finding = (await reviewer.get('/api/assessments/assessment-aurora/findings')).body[0];
  assert.equal((await reviewer.post(`/api/findings/${finding.id}/close`).send({ evidenceId: initial.body.id, rationale: 'Too early.' })).status, 400);
  const replacement = await upload(client, target.id, 'Replacement evidence', 'closure-evidence-key-002');

  await db.exec("alter table findings add constraint force_closure_failure check (status <> 'Verified closed')");
  const failed = await reviewer.post(`/api/findings/${finding.id}/close`).send({ evidenceId: replacement.body.id, rationale: 'The replacement register contains the owner mapping.' });
  assert.equal(failed.status, 500);
  assert.equal((await db.query('select status from findings where id=$1', [finding.id])).rows[0].status, 'Open');
  assert.equal((await db.query('select count(*)::int n from closures where finding_id=$1', [finding.id])).rows[0].n, 0);
  await db.exec('alter table findings drop constraint force_closure_failure');

  assert.equal((await reviewer.post(`/api/findings/${finding.id}/close`).send({ evidenceId: replacement.body.id, rationale: 'The replacement register includes the owner mapping.' })).status, 200);
  assert.equal((await reviewer.post(`/api/findings/${finding.id}/close`).send({ evidenceId: replacement.body.id, rationale: 'Duplicate.' })).status, 409);
  assert.equal((await db.query('select count(*)::int n from closures where finding_id=$1', [finding.id])).rows[0].n, 1);
  assert.equal((await reviewer.get('/api/assessments/assessment-aurora/findings')).body[0].status, 'Verified closed');
}));

test('invalid fields and dates fail before creating reviewer records', async () => fixture(async ({ app, db }) => {
  const client = await login(app, 'client', 'Demo-client-2026!');
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const requestId = (await client.get('/api/assessments/assessment-aurora/requests')).body[0].id;
  const evidence = await upload(client, requestId, 'Synthetic evidence', 'validate-fields-key-0001');
  const badDate = await reviewer.post(`/api/evidence/${evidence.body.id}/review`).send({
    outcome: 'Finding confirmed', feedback: 'Needs action', action: 'Example action', owner: 'Owner',
    dueDate: '2027-02-30', closureCriteria: 'Review an updated register.',
  });
  assert.equal(badDate.status, 400);
  assert.equal((await db.query('select count(*)::int n from reviews')).rows[0].n, 0);
  assert.equal((await reviewer.post('/api/assessments').send({ title: 'Invalid', dueDate: '2027-13-01', controlIds: ['CTL-01'] })).status, 400);
  assert.equal((await reviewer.post('/api/assessments').send({ title: 'Invalid controls', dueDate: '2027-01-12', controlIds: ['FAKE'] })).status, 400);
}));

test('report snapshots are repeatable-read, exportable, tenant-protected, and immutable', async () => fixture(async ({ app, db }) => {
  const client = await login(app, 'client', 'Demo-client-2026!');
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const result = await reviewer.post('/api/reconcile/assessment-aurora');
  assert.equal(result.body.flags.length, 1);
  const issued = await reviewer.post('/api/reports/assessment-aurora');
  assert.equal(issued.status, 201);
  assert.equal(issued.body.snapshot.reconciliationChecks.length, 1);
  const reportId = issued.body.id;
  assert.match((await reviewer.get(`/api/reports/${reportId}/download`)).headers['content-disposition'], /attachment/);
  assert.match((await reviewer.get(`/api/reports/${reportId}/export`)).text, /Print \/ Save PDF/);
  assert.equal((await login(app, 'other-client', 'Demo-other-client-2026!').then((other) => other.get(`/api/reports/${reportId}`))).status, 404);

  const requestId = (await client.get('/api/assessments/assessment-aurora/requests')).body[0].id;
  await upload(client, requestId, 'Evidence added after report issue.', 'report-later-evidence-001');
  await reviewer.post('/api/reconcile/assessment-aurora');
  const persisted = await reviewer.get(`/api/reports/${reportId}`);
  assert.deepEqual(persisted.body.snapshot, issued.body.snapshot);
  assert.equal((await db.query('select count(*)::int n from reports')).rows[0].n, 1);
}));

test('database data and issued report survive a closed-store restart', async () => fixture(async ({ app, dir, close }) => {
  const reviewer = await login(app, 'reviewer', 'Demo-review-2026!');
  const issued = await reviewer.post('/api/reports/assessment-aurora');
  await close();
  const reopened = await openStore(dir);
  try {
    const agent = await login(createApp(reopened.db, reopened.dataDir), 'reviewer', 'Demo-review-2026!');
    const record = await agent.get(`/api/reports/${issued.body.id}`);
    assert.equal(record.status, 200);
    assert.deepEqual(record.body.snapshot, issued.body.snapshot);
  } finally { await reopened.db.close(); }
}));
