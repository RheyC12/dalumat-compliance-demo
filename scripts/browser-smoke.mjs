import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

const root = process.cwd();
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'dalumat-test-browser-'));
await writeFile(path.join(dataDir, '.dalumat-isolated-test-storage'), 'isolated synthetic test storage');
const portProbe = createServer();
await new Promise((resolve, reject) => portProbe.once('error', reject).listen(0, '127.0.0.1', resolve));
const port = portProbe.address().port;
await new Promise((resolve, reject) => portProbe.close((cause) => cause ? reject(cause) : resolve()));
let startupOutput = '';
let serverExit = null;
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), DALUMAT_DATA_DIR: dataDir, HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.setEncoding('utf8');
server.stderr.setEncoding('utf8');
server.stdout.on('data', (chunk) => { startupOutput += chunk; });
server.stderr.on('data', (chunk) => { startupOutput += chunk; });
server.on('exit', (code, signal) => { serverExit = { code, signal }; });
let browser;

try {
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 160; attempt++) {
    if (serverExit) break;
    try { if ((await fetch(`${base}/healthz`)).ok) { ready = true; break; } }
    catch { /* The local server is still starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(ready, `demo server did not start: ${JSON.stringify(serverExit)} ${startupOutput}`);

  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || (process.platform === 'win32' && existsSync(edge) ? edge : undefined);
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const outputDir = path.join(root, 'docs', 'screenshots');
  await mkdir(outputDir, { recursive: true });
  const reviewer = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  reviewer.on('pageerror', (cause) => pageErrors.push(cause.message));

  await reviewer.goto(base);
  await reviewer.locator('[name=username]').fill('reviewer');
  await reviewer.locator('[name=password]').fill('Demo-review-2026!');
  await reviewer.getByRole('button', { name: 'Sign in' }).click();
  await reviewer.getByText('Assessment portfolio').waitFor();
  await reviewer.screenshot({ path: path.join(outputDir, 'dashboard.png'), fullPage: true });
  await reviewer.getByRole('button', { name: 'New assessment' }).click();
  await reviewer.locator('#assessment-title').fill('Recruiter workflow assessment');
  await reviewer.locator('#assessment-due').fill('2027-01-20');
  await reviewer.getByRole('button', { name: 'Create assessment' }).click();
  await reviewer.getByRole('heading', { name: 'Recruiter workflow assessment' }).waitFor();
  await reviewer.locator('#assessment-select').selectOption({ label: 'Annual controls review — 2026' });
  await reviewer.getByRole('heading', { name: 'Annual controls review — 2026' }).waitFor();

  const client = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await client.goto(base);
  await client.locator('[name=username]').fill('client');
  await client.locator('[name=password]').fill('Demo-client-2026!');
  await client.getByRole('button', { name: 'Sign in' }).click();
  assert.equal(await client.getByRole('button', { name: 'New assessment' }).count(), 0, 'clients must not see reviewer assessment controls');
  await client.locator('.nav[data-view="requests"]').click();
  await client.getByRole('heading', { name: 'Annual controls review — 2026' }).waitFor();
  await client.locator('.nav[data-view="findings"]').click();
  assert.equal(await client.getByRole('button', { name: 'Issue report snapshot' }).count(), 0);
  assert.equal(await client.getByRole('button', { name: 'Record review' }).count(), 0);
  await client.locator('.nav[data-view="requests"]').click();
  await client.locator('.upload-form').first().locator('[type=file]').setInputFiles({
    name: 'synthetic-account-review-v1.txt', mimeType: 'text/plain',
    buffer: Buffer.from('Fictional account ownership sample, revision one.'),
  });
  await client.locator('.upload-form').first().getByRole('button', { name: 'Submit revision' }).click();
  await client.getByText('Evidence revision 1 submitted.').waitFor();

  await reviewer.locator('.nav[data-view="findings"]').click();
  await reviewer.getByRole('heading', { name: 'Reviewer workbench' }).waitFor();
  await reviewer.getByRole('heading', { name: /CTL-01 · synthetic-account-review-v1.txt/ }).waitFor();
  await reviewer.screenshot({ path: path.join(outputDir, 'reviewer-workbench.png'), fullPage: true });
  const reviewForm = reviewer.locator('.review-form').first();
  await reviewForm.locator('[name=outcome]').selectOption('Finding confirmed');
  await reviewForm.locator('[name=feedback]').fill('The fictional sample has no accountable owner for every privileged account.');
  await reviewForm.locator('[name=action]').fill('Complete privileged account ownership records');
  await reviewForm.locator('[name=owner]').fill('Synthetic security lead');
  await reviewForm.locator('[name=dueDate]').fill('2027-01-20');
  await reviewForm.locator('[name=closureCriteria]').fill('Reviewer confirms every active account maps to a current owner.');
  await reviewForm.getByRole('button', { name: 'Record review' }).click();
  await reviewer.getByRole('heading', { name: 'Findings & corrective actions' }).waitFor();
  const findingCard = reviewer.locator('.finding-card').first();
  await findingCard.getByText('Complete privileged account ownership records').waitFor();
  await reviewer.screenshot({ path: path.join(outputDir, 'finding-open.png'), fullPage: true });

  await client.reload();
  await client.getByText('Assessment portfolio').waitFor();
  await client.locator('.nav[data-view="requests"]').click();
  await client.getByText('The fictional sample has no accountable owner for every privileged account.').waitFor();
  await client.screenshot({ path: path.join(outputDir, 'evidence-requests.png'), fullPage: true });
  await client.locator('.upload-form').first().locator('[type=file]').setInputFiles({
    name: 'synthetic-account-review-v2.txt', mimeType: 'text/plain',
    buffer: Buffer.from('Fictional corrected roster: every active account has a current synthetic owner.'),
  });
  await client.locator('.upload-form').first().getByRole('button', { name: 'Submit revision' }).click();
  await client.getByText('Evidence revision 2 submitted.').waitFor();
  await client.getByRole('button', { name: 'Compare revisions' }).first().click();
  await client.getByRole('status').getByText(/Revision 2:/).waitFor();

  await reviewer.reload();
  await reviewer.getByText('Assessment portfolio').waitFor();
  await reviewer.locator('.nav[data-view="findings"]').click();
  await reviewer.getByRole('heading', { name: 'Findings & corrective actions' }).waitFor();
  const closureForm = reviewer.locator('.closure-form').first();
  await closureForm.locator('[name=evidenceId]').selectOption({ label: 'Revision 2 · synthetic-account-review-v2.txt' });
  await closureForm.locator('[name=rationale]').fill('Revision two maps each active account to a current owner.');
  await closureForm.getByRole('button', { name: 'Verify closure' }).click();
  await reviewer.getByText('Verified closed').waitFor();
  await reviewer.screenshot({ path: path.join(outputDir, 'findings-closed.png'), fullPage: true });

  const issuedResponse = reviewer.waitForResponse((response) => response.url().includes('/api/reports/assessment-aurora') && response.request().method() === 'POST');
  await reviewer.getByRole('button', { name: 'Issue report snapshot' }).click();
  const issued = await (await issuedResponse).json();
  assert.equal(issued.snapshot.findings[0].status, 'Verified closed');
  const originalSnapshot = issued.snapshot;
  const reportPagePromise = reviewer.context().waitForEvent('page');
  await reviewer.getByRole('link', { name: 'Print-ready report' }).click();
  const reportPage = await reportPagePromise;
  await reportPage.getByRole('button', { name: 'Print / Save PDF' }).waitFor();
  await reportPage.screenshot({ path: path.join(outputDir, 'issued-report.png'), fullPage: true });
  await reportPage.close();

  await client.locator('.upload-form').nth(1).locator('[type=file]').setInputFiles({
    name: 'synthetic-recovery-note.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic evidence submitted after report issuance.'),
  });
  await client.locator('.upload-form').nth(1).getByRole('button', { name: 'Submit revision' }).click();
  await client.getByText('Evidence revision 1 submitted.').waitFor();
  const storedReport = await reviewer.evaluate(async (id) => (await fetch(`/api/reports/${id}`)).json(), issued.id);
  assert.deepEqual(storedReport.snapshot, originalSnapshot, 'later evidence must not modify an issued report');

  await reviewer.locator('.nav[data-view="access"]').click();
  await reviewer.getByRole('button', { name: 'Run reconciliation' }).click();
  await reviewer.getByText('ACCOUNTS EVALUATED').waitFor();
  await reviewer.screenshot({ path: path.join(outputDir, 'access-reconciliation.png'), fullPage: true });
  await reviewer.setViewportSize({ width: 390, height: 844 });
  await reviewer.locator('.nav[data-view="overview"]').click();
  await reviewer.getByText('Assessment portfolio').waitFor();
  const width = await reviewer.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert(width.document <= width.viewport, `mobile overflow: ${JSON.stringify(width)}`);
  await reviewer.screenshot({ path: path.join(outputDir, 'dashboard-mobile.png'), fullPage: true });

  const other = await browser.newPage();
  await other.goto(base);
  await other.locator('[name=username]').fill('other-reviewer');
  await other.locator('[name=password]').fill('Demo-other-2026!');
  await other.getByRole('button', { name: 'Sign in' }).click();
  await other.locator('#tenant-name').getByText('Cobalt Orchard (fictional)', { exact: true }).waitFor();
  assert.equal(await other.getByText('Annual controls review — 2026').count(), 0);
  assert.deepEqual(pageErrors, [], 'reviewer browser should not produce runtime errors');
  console.log('Browser workflow passed: client submission → finding → replacement → closure → immutable report, plus tenant and mobile checks.');
} finally {
  if (browser) await browser.close();
  server.kill();
  await rm(dataDir, { recursive: true, force: true });
}
