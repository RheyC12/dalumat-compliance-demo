import { PGlite } from '@electric-sql/pglite';
import { hashSync } from 'bcryptjs';
import { mkdir } from 'node:fs/promises';

export async function openStore(dataDir: string) {
  await mkdir(dataDir, { recursive: true });
  const db = new PGlite(`${dataDir}/postgres`);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users(id text primary key, org_id text not null, role text not null check(role in ('reviewer','client')), password_hash text not null);
    CREATE TABLE IF NOT EXISTS sessions(token text primary key, user_id text not null references users(id), expires_at timestamptz not null);
    CREATE TABLE IF NOT EXISTS organizations(id text primary key, name text not null);
    CREATE TABLE IF NOT EXISTS controls(id text primary key, title text not null, guidance text not null);
    CREATE TABLE IF NOT EXISTS assessments(id text primary key, org_id text not null references organizations(id), title text not null, created_at timestamptz not null default now());
    CREATE TABLE IF NOT EXISTS evidence_requests(id text primary key, assessment_id text not null references assessments(id), control_id text not null references controls(id), due_date date not null, status text not null default 'Open');
    CREATE TABLE IF NOT EXISTS evidence(id text primary key, request_id text not null references evidence_requests(id), revision int not null, object_key text not null, original_name text not null, sha256 text not null, submitted_by text not null, submitted_at timestamptz not null default now(), unique(request_id,revision));
    CREATE TABLE IF NOT EXISTS reviews(id text primary key, evidence_id text not null unique references evidence(id), reviewer_id text not null, outcome text not null, feedback text not null, created_at timestamptz not null default now());
    CREATE UNIQUE INDEX IF NOT EXISTS one_review_per_revision ON reviews(evidence_id);
    CREATE TABLE IF NOT EXISTS findings(id text primary key, assessment_id text not null references assessments(id), control_id text not null references controls(id), title text not null, status text not null, owner text not null, due_date date not null, closure_criteria text not null, created_at timestamptz not null default now());
    CREATE TABLE IF NOT EXISTS closures(id text primary key, finding_id text not null references findings(id), reviewer_id text not null, evidence_id text not null references evidence(id), rationale text not null, created_at timestamptz not null default now());
    CREATE TABLE IF NOT EXISTS reports(id text primary key, assessment_id text not null references assessments(id), issued_at timestamptz not null default now(), snapshot jsonb not null);
    CREATE TABLE IF NOT EXISTS personnel(id text primary key, org_id text not null, person_key text not null, employment_status text not null);
    CREATE TABLE IF NOT EXISTS access_accounts(id text primary key, org_id text not null, account_key text not null, person_key text not null, account_status text not null);
    CREATE TABLE IF NOT EXISTS check_runs(id text primary key, assessment_id text not null references assessments(id), actor_id text not null, check_version text not null, result jsonb not null, created_at timestamptz not null default now());
  `);
  const count = await db.query<{ n: number }>('select count(*)::int n from users');
  if (count.rows[0].n === 0) {
    const orgs = [['org-aurora','Aurora Paper Co. (fictional)'],['org-cobalt','Cobalt Orchard (fictional)']];
    for (const [id,name] of orgs) await db.query('insert into organizations values($1,$2)',[id,name]);
    for (const [id,title,guidance] of [
      ['CTL-01','Account lifecycle review','Confirm a dated list of active and disabled accounts with accountable owners.'],
      ['CTL-02','Recovery readiness','Provide a synthetic record of a recent recovery exercise and its follow-up.'],
      ['CTL-03','Security event handling','Show how a sample event is recorded, assigned, and closed.']
    ]) await db.query('insert into controls values($1,$2,$3)',[id,title,guidance]);
    for (const [id,org,role,pw] of [
      ['reviewer','org-aurora','reviewer','Demo-review-2026!'],['client','org-aurora','client','Demo-client-2026!'],['other-reviewer','org-cobalt','reviewer','Demo-other-2026!']
    ]) await db.query('insert into users values($1,$2,$3,$4)',[id,org,role,hashSync(pw,10)]);
    for (const [id,org,title] of [['assessment-aurora','org-aurora','Annual controls review — 2026'],['assessment-cobalt','org-cobalt','Quarterly readiness check — Q4']]) {
      await db.query('insert into assessments(id,org_id,title) values($1,$2,$3)',[id,org,title]);
      for (const [control,due] of [['CTL-01','2026-12-20'],['CTL-02','2026-12-22'],['CTL-03','2026-12-29']]) {
        await db.query('insert into evidence_requests values($1,$2,$3,$4,$5)',[`req-${id}-${control}`,id,control,due,'Open']);
      }
    }
    await db.query("insert into personnel values ('p1','org-aurora','P-100','active'),('p2','org-aurora','P-200','departed')");
    await db.query("insert into access_accounts values ('a1','org-aurora','AC-01','P-100','active'),('a2','org-aurora','AC-02','P-200','active')");
  }
  return db;
}
