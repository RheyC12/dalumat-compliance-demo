import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { compareSync } from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { findProjectRoot } from './paths.js';
import { ensurePrivateDirectory } from './db.js';

type Role = 'reviewer' | 'client';
type User = { id: string; org_id: string; role: Role };
type AuthRequest = Request & { actor?: User };
type Db = PGlite | Transaction;
type DomainError = Error & { status?: number };

const publicDir = path.join(findProjectRoot(import.meta.url), 'public');
const cookieToken = (req: Request) => req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('sid='))?.slice(4);
const error = (status: number, message: string): DomainError => Object.assign(new Error(message), { status });
const requiredText = (value: unknown, label: string, max = 500): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw error(400, `${label} is required (maximum ${max} characters).`);
  return value.trim();
};
const validDate = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw error(400, `${label} must use YYYY-MM-DD.`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) throw error(400, `${label} is not a calendar date.`);
  return value;
};
const json = (body: unknown) => JSON.stringify(body);

export function createApp(db: PGlite, dataDir: string, port = 3000) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb', strict: true }));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store' });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const expected = `http://127.0.0.1:${port}`;
      if (req.get('origin') !== expected) return res.status(403).json({ error: 'A same-origin request is required.' });
      if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'Cross-site mutation denied.' });
    }
    next();
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 10, parts: 12 } });
  const failures = new Map<string, number[]>();

  const authenticate = async (req: AuthRequest, _res: Response, next: NextFunction) => {
    try {
      const token = cookieToken(req);
      if (!token) throw error(401, 'Sign in required.');
      const result = await db.query<User>(
        'select u.id,u.org_id,u.role from sessions s join users u on u.id=s.user_id where s.token=$1 and s.expires_at>now()',
        [token],
      );
      if (!result.rows[0]) throw error(401, 'Session expired. Sign in again.');
      req.actor = result.rows[0];
      next();
    } catch (cause) { next(cause); }
  };

  const requireRole = (req: AuthRequest, role: Role) => {
    if (req.actor?.role !== role) throw error(403, `${role === 'reviewer' ? 'Reviewer' : 'Client'} role required.`);
  };

  const assessmentFor = async (query: Db, req: AuthRequest, assessmentId: string) => {
    const result = await query.query<any>('select * from assessments where id=$1 and org_id=$2', [assessmentId, req.actor!.org_id]);
    if (!result.rows[0]) throw error(404, 'Assessment not found.');
    return result.rows[0];
  };

  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  app.post('/api/login', async (req, res) => {
    const ip = req.ip || 'loopback';
    const now = Date.now();
    for (const [key, attempts] of failures) {
      const current = attempts.filter((time) => now - time < 15 * 60_000);
      if (current.length) failures.set(key, current); else failures.delete(key);
    }
    const recent = failures.get(ip) || [];
    if (recent.length >= 5) {
      res.set('Retry-After', '900');
      throw error(429, 'Too many sign-in attempts. Try again in 15 minutes.');
    }
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = await db.query<any>('select * from users where id=$1', [username]);
    const user = result.rows[0];
    if (!user || Buffer.byteLength(password) > 72 || !compareSync(password, user.password_hash)) {
      failures.set(ip, [...recent, now]);
      throw error(401, 'Invalid username or password.');
    }
    failures.delete(ip);
    const token = randomBytes(32).toString('hex');
    await db.query('insert into sessions(token,user_id,expires_at) values($1,$2,now()+interval \'8 hours\')', [token, user.id]);
    res.cookie('sid', token, { httpOnly: true, sameSite: 'strict', secure: false, path: '/', maxAge: 8 * 60 * 60_000 });
    res.json({ ok: true, role: user.role });
  });

  app.post('/api/logout', authenticate, async (req: AuthRequest, res) => {
    await db.query('delete from sessions where token=$1', [cookieToken(req)]);
    res.clearCookie('sid', { httpOnly: true, sameSite: 'strict', path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/me', authenticate, (req: AuthRequest, res) => res.json({ id: req.actor!.id, role: req.actor!.role }));

  app.get('/api/dashboard', authenticate, async (req: AuthRequest, res) => {
    const organization = await db.query<any>('select id,name from organizations where id=$1', [req.actor!.org_id]);
    const assessments = await db.query<any>('select * from assessments where org_id=$1 order by created_at,id', [req.actor!.org_id]);
    const rows = [];
    for (const assessment of assessments.rows) {
      const stats = await db.query<any>(`
        select
          (select count(*)::int from evidence_requests where assessment_id=$1) total,
          (select count(distinct e.request_id)::int from evidence e join evidence_requests r on r.id=e.request_id where r.assessment_id=$1) submitted,
          (select count(*)::int from findings where assessment_id=$1 and status='Open') findings,
          (select count(*)::int from evidence e join evidence_requests r on r.id=e.request_id
           where r.assessment_id=$1 and e.revision=(select max(e2.revision) from evidence e2 where e2.request_id=e.request_id)
             and not exists (select 1 from reviews v where v.evidence_id=e.id)) pending
      `, [assessment.id]);
      const counts = stats.rows[0];
      rows.push({ ...assessment, ...counts, progress: counts.total ? Math.round(counts.submitted * 100 / counts.total) : 0 });
    }
    res.json({ organization: organization.rows[0], assessments: rows, role: req.actor!.role });
  });

  app.post('/api/assessments', authenticate, async (req: AuthRequest, res) => {
    requireRole(req, 'reviewer');
    const title = requiredText(req.body?.title, 'Assessment title', 120);
    const dueDate = validDate(req.body?.dueDate, 'Due date');
    const controlIds: unknown = req.body?.controlIds;
    if (!Array.isArray(controlIds) || controlIds.length < 1 || controlIds.length > 20 || controlIds.some((id) => typeof id !== 'string') || new Set(controlIds).size !== controlIds.length) {
      throw error(400, 'Choose between 1 and 20 unique controls.');
    }
    const controls = await db.query<any>('select id from controls where id=any($1::text[])', [controlIds]);
    if (controls.rows.length !== controlIds.length) throw error(400, 'One or more selected controls are not in the fictional catalog.');
    const id = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query('insert into assessments(id,org_id,title) values($1,$2,$3)', [id, req.actor!.org_id, title]);
      for (const controlId of controlIds) {
        await tx.query('insert into evidence_requests(id,assessment_id,control_id,due_date) values($1,$2,$3,$4)', [randomUUID(), id, controlId, dueDate]);
      }
    });
    res.status(201).json({ id, title, dueDate });
  });

  app.get('/api/assessments/:id/requests', authenticate, async (req: AuthRequest, res) => {
    const assessmentId = String(req.params.id);
    await assessmentFor(db, req, assessmentId);
    const requests = await db.query<any>(`select r.*,c.title control_title,c.guidance from evidence_requests r
      join controls c on c.id=r.control_id where r.assessment_id=$1 order by c.id`, [assessmentId]);
    const result = [];
    for (const item of requests.rows) {
      const evidence = await db.query<any>(`select e.id,e.revision,e.original_name,e.sha256,e.submitted_at,e.submitted_by,
        v.outcome,v.feedback,v.created_at reviewed_at from evidence e left join reviews v on v.evidence_id=e.id
        where e.request_id=$1 order by e.revision desc`, [item.id]);
      result.push({ ...item, evidence: evidence.rows });
    }
    res.json(result);
  });

  app.post('/api/requests/:id/evidence', authenticate, upload.single('file'), async (req: AuthRequest, res) => {
    requireRole(req, 'client');
    const requestId = String(req.params.id);
    const requestResult = await db.query<any>(`select r.id,r.assessment_id,a.org_id from evidence_requests r
      join assessments a on a.id=r.assessment_id where r.id=$1`, [requestId]);
    if (!requestResult.rows[0] || requestResult.rows[0].org_id !== req.actor!.org_id) throw error(404, 'Evidence request not found.');
    const file = req.file;
    if (!file?.size) throw error(400, 'Choose a nonempty file.');
    const extension = path.extname(file.originalname).toLowerCase();
    const text = ['.txt', '.csv'].includes(extension) && !file.buffer.includes(0) && isUtf8(file.buffer);
    const pdf = extension === '.pdf' && file.buffer.subarray(0, 5).toString() === '%PDF-';
    const png = extension === '.png' && file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (!text && !pdf && !png) throw error(400, 'Upload a valid UTF-8 TXT/CSV, PDF, or PNG file (maximum 5 MB).');
    const idempotencyKey = req.get('Idempotency-Key') || '';
    if (!/^[a-zA-Z0-9._:-]{8,100}$/.test(idempotencyKey)) throw error(400, 'A valid Idempotency-Key header is required.');
    const digest = createHash('sha256').update(file.buffer).digest('hex');
    const objectKey = randomUUID();
    const objectDir = await ensurePrivateDirectory(dataDir, 'objects');
    let objectWritten = false;
    try {
      const outcome = await db.transaction(async (tx) => {
        const prior = await tx.query<any>('select id,revision,sha256 from evidence where request_id=$1 and idempotency_key=$2', [requestId, idempotencyKey]);
        if (prior.rows[0]) {
          if (prior.rows[0].sha256 !== digest) throw error(409, 'This retry key was already used for different evidence.');
          return { id: prior.rows[0].id, revision: prior.rows[0].revision, sha256: prior.rows[0].sha256, duplicate: true };
        }
        await writeFile(path.join(objectDir, objectKey), file.buffer, { flag: 'wx', mode: 0o600 });
        objectWritten = true;
        const latest = await tx.query<{ revision: number }>('select coalesce(max(revision),0)::int revision from evidence where request_id=$1', [requestId]);
        const revision = latest.rows[0].revision + 1;
        const safeName = path.basename(file.originalname).replace(/[^\w. -]/g, '_').slice(0, 120);
        await tx.query('insert into evidence(id,request_id,revision,idempotency_key,object_key,original_name,sha256,submitted_by) values($1,$2,$3,$4,$5,$6,$7,$8)',
          [randomUUID(), requestId, revision, idempotencyKey, objectKey, safeName, digest, req.actor!.id]);
        return { id: (await tx.query<{ id: string }>('select id from evidence where object_key=$1', [objectKey])).rows[0].id, revision, sha256: digest, duplicate: false };
      });
      if (outcome.duplicate) return res.status(200).json(outcome);
      return res.status(201).json(outcome);
    } catch (cause) {
      if (objectWritten) await unlink(path.join(objectDir, objectKey)).catch(() => undefined);
      throw cause;
    }
  });

  app.get('/api/requests/:id/compare', authenticate, async (req: AuthRequest, res) => {
    const requestId = String(req.params.id);
    const request = await db.query<any>('select r.id,a.org_id from evidence_requests r join assessments a on a.id=r.assessment_id where r.id=$1', [requestId]);
    if (!request.rows[0] || request.rows[0].org_id !== req.actor!.org_id) throw error(404, 'Evidence request not found.');
    const revisions = await db.query<any>('select revision,original_name,sha256,submitted_at,submitted_by from evidence where request_id=$1 order by revision', [requestId]);
    res.json({ requestId, revisions: revisions.rows.map((revision: any, index: number) => ({ ...revision, changeFromPrevious: index === 0 ? null : {
      fileChanged: revision.sha256 !== revisions.rows[index - 1].sha256,
      nameChanged: revision.original_name !== revisions.rows[index - 1].original_name,
    } })) });
  });

  app.get('/api/evidence/:id/download', authenticate, async (req: AuthRequest, res) => {
    const record = await db.query<any>(`select e.*,a.org_id from evidence e join evidence_requests r on r.id=e.request_id
      join assessments a on a.id=r.assessment_id where e.id=$1`, [String(req.params.id)]);
    const evidence = record.rows[0];
    if (!evidence || evidence.org_id !== req.actor!.org_id) throw error(404, 'Evidence not found.');
    if (!/^[0-9a-f-]{36}$/i.test(evidence.object_key)) throw error(500, 'Stored evidence key is invalid.');
    const objectDir = await ensurePrivateDirectory(dataDir, 'objects');
    const objectPath = path.join(objectDir, evidence.object_key);
    const fileInfo = await lstat(objectPath);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || path.dirname(await realpath(objectPath)) !== objectDir) throw error(500, 'Stored evidence is not a private regular file.');
    const bytes = await readFile(objectPath);
    if (createHash('sha256').update(bytes).digest('hex') !== evidence.sha256) throw error(500, 'Stored evidence failed integrity verification.');
    res.type('application/octet-stream').attachment(evidence.original_name).send(bytes);
  });

  app.post('/api/evidence/:id/review', authenticate, async (req: AuthRequest, res) => {
    requireRole(req, 'reviewer');
    const evidenceId = String(req.params.id);
    const target = await db.query<any>(`select e.id,e.request_id,e.revision,a.org_id from evidence e
      join evidence_requests r on r.id=e.request_id join assessments a on a.id=r.assessment_id where e.id=$1`, [evidenceId]);
    if (!target.rows[0] || target.rows[0].org_id !== req.actor!.org_id) throw error(404, 'Evidence not found.');
    const latest = await db.query<any>('select max(revision)::int revision from evidence where request_id=$1', [target.rows[0].request_id]);
    if (target.rows[0].revision !== latest.rows[0].revision) throw error(409, 'Review the current evidence revision.');
    const outcome = req.body?.outcome;
    const feedback = requiredText(req.body?.feedback, 'Reviewer feedback', 2000);
    if (!['Accepted', 'Changes requested', 'Finding confirmed'].includes(outcome)) throw error(400, 'Choose a supported review outcome.');
    const request = await db.query<any>('select assessment_id,control_id from evidence_requests where id=$1', [target.rows[0].request_id]);
    const finding = outcome === 'Finding confirmed' ? {
      title: requiredText(req.body?.action, 'Corrective action', 180),
      owner: requiredText(req.body?.owner, 'Action owner', 120),
      dueDate: validDate(req.body?.dueDate, 'Action due date'),
      criteria: requiredText(req.body?.closureCriteria, 'Closure criteria', 1000),
    } : undefined;
    const reviewId = randomUUID();
    try {
      await db.transaction(async (tx) => {
        await tx.query('insert into reviews(id,evidence_id,reviewer_id,outcome,feedback) values($1,$2,$3,$4,$5)', [reviewId, evidenceId, req.actor!.id, outcome, feedback]);
        if (finding) await tx.query('insert into findings(id,assessment_id,control_id,title,status,owner,due_date,closure_criteria) values($1,$2,$3,$4,\'Open\',$5,$6,$7)',
          [randomUUID(), request.rows[0].assessment_id, request.rows[0].control_id, finding.title, finding.owner, finding.dueDate, finding.criteria]);
      });
    } catch (cause: any) {
      if (cause?.code === '23505') throw error(409, 'This evidence revision already has a reviewer decision.');
      throw cause;
    }
    res.status(201).json({ id: reviewId });
  });

  app.get('/api/assessments/:id/findings', authenticate, async (req: AuthRequest, res) => {
    const assessmentId = String(req.params.id);
    await assessmentFor(db, req, assessmentId);
    const result = await db.query<any>(`select f.*,c.title control_title from findings f join controls c on c.id=f.control_id
      where f.assessment_id=$1 order by f.created_at desc`, [assessmentId]);
    const findings = [];
    for (const finding of result.rows) {
      const evidence = await db.query<any>(`select e.id,e.revision,e.original_name,e.submitted_at from evidence e
        join evidence_requests r on r.id=e.request_id where r.assessment_id=$1 and r.control_id=$2 and e.submitted_at>$3 order by e.submitted_at desc`,
      [assessmentId, finding.control_id, finding.created_at]);
      const closure = await db.query<any>('select rationale,created_at from closures where finding_id=$1', [finding.id]);
      findings.push({ ...finding, replacementEvidence: evidence.rows, closure: closure.rows[0] || null });
    }
    res.json(findings);
  });

  app.post('/api/findings/:id/close', authenticate, async (req: AuthRequest, res) => {
    requireRole(req, 'reviewer');
    const findingId = String(req.params.id);
    const evidenceId = requiredText(req.body?.evidenceId, 'Replacement evidence', 80);
    const rationale = requiredText(req.body?.rationale, 'Closure verification rationale', 1500);
    try {
      await db.transaction(async (tx) => {
        const finding = await tx.query<any>(`select f.*,a.org_id from findings f join assessments a on a.id=f.assessment_id
          where f.id=$1 for update`, [findingId]);
        const row = finding.rows[0];
        if (!row || row.org_id !== req.actor!.org_id) throw error(404, 'Finding not found.');
        if (row.status !== 'Open') throw error(409, 'Finding is already closed.');
        const evidence = await tx.query<any>(`select e.id from evidence e join evidence_requests r on r.id=e.request_id
          where e.id=$1 and r.assessment_id=$2 and r.control_id=$3 and e.submitted_at>$4`,
        [evidenceId, row.assessment_id, row.control_id, row.created_at]);
        if (!evidence.rows[0]) throw error(400, 'Choose replacement evidence submitted after this finding for the same control.');
        await tx.query('insert into closures(id,finding_id,reviewer_id,evidence_id,rationale) values($1,$2,$3,$4,$5)', [randomUUID(), findingId, req.actor!.id, evidenceId, rationale]);
        const updated = await tx.query<any>("update findings set status='Verified closed' where id=$1 and status='Open' returning id", [findingId]);
        if (!updated.rows[0]) throw error(409, 'Finding was closed by another reviewer.');
      });
    } catch (cause: any) {
      if (cause?.code === '23505') throw error(409, 'A closure verification already exists for this finding.');
      throw cause;
    }
    res.json({ ok: true });
  });

  app.post('/api/reconcile/:assessmentId', authenticate, async (req: AuthRequest, res) => {
    const assessment = await assessmentFor(db, req, String(req.params.assessmentId));
    requireRole(req, 'reviewer');
    const personnel = await db.query<any>('select person_key,employment_status from personnel where org_id=$1 order by person_key', [assessment.org_id]);
    const accounts = await db.query<any>('select account_key,person_key,account_status from access_accounts where org_id=$1 order by account_key', [assessment.org_id]);
    const employment = new Map(personnel.rows.map((person: any) => [person.person_key, person.employment_status]));
    const unmatched = accounts.rows.filter((account: any) => !employment.has(account.person_key));
    const linkedPeople = new Set(accounts.rows.map((account: any) => account.person_key));
    const flags = accounts.rows.filter((account: any) => account.account_status === 'active' && employment.get(account.person_key) === 'departed');
    const result = {
      checkVersion: 'synthetic-access-v1', accountsEvaluated: accounts.rows.length - unmatched.length,
      flags: flags.map((account: any) => ({ account: account.account_key, person: account.person_key, reason: 'Active account belongs to departed synthetic personnel.' })),
      unmatchedAccounts: unmatched.map((account: any) => account.account_key),
      personnelWithoutAccounts: personnel.rows.filter((person: any) => !linkedPeople.has(person.person_key)).map((person: any) => person.person_key),
    };
    await db.query('insert into check_runs values($1,$2,$3,$4,$5,now())', [randomUUID(), assessment.id, req.actor!.id, result.checkVersion, json(result)]);
    res.json(result);
  });

  app.post('/api/reports/:assessmentId', authenticate, async (req: AuthRequest, res) => {
    requireRole(req, 'reviewer');
    const assessmentId = String(req.params.assessmentId);
    const id = randomUUID();
    const snapshot = await db.transaction(async (tx) => {
      await tx.query('set transaction isolation level repeatable read');
      const assessment = await assessmentFor(tx, req, assessmentId);
      const tables: Record<string, string> = {
        requests: 'select r.id,r.control_id,r.due_date,r.status,c.title from evidence_requests r join controls c on c.id=r.control_id where r.assessment_id=$1 order by r.control_id',
        evidence: 'select e.id,e.request_id,e.revision,e.original_name,e.sha256,e.submitted_at from evidence e join evidence_requests r on r.id=e.request_id where r.assessment_id=$1 order by r.id,e.revision',
        reviews: 'select v.* from reviews v join evidence e on e.id=v.evidence_id join evidence_requests r on r.id=e.request_id where r.assessment_id=$1 order by v.created_at',
        findings: 'select id,control_id,title,status,owner,due_date,closure_criteria,created_at from findings where assessment_id=$1 order by created_at',
        closures: 'select c.* from closures c join findings f on f.id=c.finding_id where f.assessment_id=$1 order by c.created_at',
        reconciliationChecks: 'select check_version,result,created_at from check_runs where assessment_id=$1 order by created_at',
      };
      const data: Record<string, unknown> = {};
      for (const [key, query] of Object.entries(tables)) data[key] = (await tx.query<any>(query, [assessment.id])).rows;
      const issuedAt = new Date().toISOString();
      const report = { assessment, issuedAt, scope: 'Synthetic portfolio demonstration; not a certification or compliance opinion.', ...data };
      await tx.query('insert into reports(id,assessment_id,issued_at,snapshot) values($1,$2,$3,$4)', [id, assessment.id, issuedAt, json(report)]);
      return report;
    });
    res.status(201).json({ id, snapshot });
  });

  app.get('/api/assessments/:id/reports', authenticate, async (req: AuthRequest, res) => {
    const assessmentId = String(req.params.id);
    await assessmentFor(db, req, assessmentId);
    const result = await db.query<any>('select id,issued_at from reports where assessment_id=$1 order by issued_at desc,id desc', [assessmentId]);
    res.json(result.rows);
  });

  app.get('/api/reports/:id', authenticate, async (req: AuthRequest, res) => {
    const report = await db.query<any>('select p.* from reports p join assessments a on a.id=p.assessment_id where p.id=$1 and a.org_id=$2', [String(req.params.id), req.actor!.org_id]);
    if (!report.rows[0]) throw error(404, 'Report not found.');
    res.json(report.rows[0]);
  });

  app.get('/api/reports/:id/download', authenticate, async (req: AuthRequest, res) => {
    const report = await authorizedReport(db, req, String(req.params.id));
    res.attachment(`dalumat-demo-report-${report.id}.json`).json(report.snapshot);
  });

  app.get('/api/reports/:id/export', authenticate, async (req: AuthRequest, res) => {
    const report = await authorizedReport(db, req, String(req.params.id));
    const content = escapeHtml(JSON.stringify(report.snapshot, null, 2));
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dalumat synthetic review report</title><style>body{font:16px system-ui;max-width:920px;margin:3rem auto;padding:0 1.5rem;color:#183149}h1{color:#147b7b}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f7f8;padding:1rem;border-radius:.5rem}@media print{body{margin:1cm}button{display:none}}</style><h1>Dalumat · Portfolio Demo</h1><p>Synthetic data only. Not a certified compliance service.</p><button onclick="window.print()">Print / Save PDF</button><pre>${content}</pre></html>`);
  });

  app.use(express.static(publicDir, { dotfiles: 'deny', index: 'index.html', fallthrough: true }));
  app.use((cause: any, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (cause?.status) return res.status(cause.status).json({ error: cause.message });
    if (cause instanceof multer.MulterError) return res.status(400).json({ error: cause.code === 'LIMIT_FILE_SIZE' ? 'Evidence files are limited to 5 MB.' : 'Invalid upload request.' });
    if (cause?.code === '23505') return res.status(409).json({ error: 'The requested record already exists.' });
    if (cause?.statusCode === 413) return res.status(413).json({ error: 'Request body is too large.' });
    return res.status(500).json({ error: 'Internal server error.' });
  });
  return app;
}

async function authorizedReport(db: PGlite, req: AuthRequest, id: string) {
  const result = await db.query<any>('select p.* from reports p join assessments a on a.id=p.assessment_id where p.id=$1 and a.org_id=$2', [id, req.actor!.org_id]);
  if (!result.rows[0]) throw error(404, 'Report not found.');
  return result.rows[0];
}

function isUtf8(bytes: Buffer) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true; } catch { return false; }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}
