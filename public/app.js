const $ = (selector) => document.querySelector(selector);
const appState = { me: null, assessments: [], assessmentId: '', view: 'overview', busy: false };

const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function displayDate(value) {
  const day = value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').slice(0, 10);
  const parsed = new Date(`${day}T00:00:00`);
  return Number.isFinite(parsed.valueOf()) ? parsed.toLocaleDateString() : 'Date unavailable';
}

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${response.status}).`);
  }
  return response.json();
}

function notify(message, kind = 'success') {
  const region = $('#notice');
  region.className = `notice ${kind}`;
  region.textContent = message;
  region.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { region.hidden = true; }, 6000);
}

function assessment() {
  return appState.assessments.find((item) => item.id === appState.assessmentId) || appState.assessments[0];
}

async function startApp() {
  try {
    appState.me = await api('/api/me');
    $('#login').hidden = true;
    $('#app').classList.remove('hidden');
    $('#user-pill').innerHTML = `Signed in as <b>${escapeHTML(appState.me.id)}</b> · ${escapeHTML(appState.me.role)}`;
    await render();
  } catch { /* The login screen remains the useful signed-out state. */ }
}

async function render() {
  try {
    const dashboard = await api('/api/dashboard');
    appState.assessments = dashboard.assessments;
    if (!appState.assessments.some((item) => item.id === appState.assessmentId)) appState.assessmentId = appState.assessments[0]?.id || '';
    $('#tenant-name').textContent = dashboard.organization?.name || 'Synthetic organization';
    $('#assessment-select').innerHTML = appState.assessments.map((item) => `<option value="${escapeHTML(item.id)}">${escapeHTML(item.title)}</option>`).join('');
    $('#assessment-select').value = appState.assessmentId;
    $('#assessment-select').disabled = appState.assessments.length < 2;
    $('#assessment-picker').hidden = appState.assessments.length < 2;
    $('#page-title').textContent = { overview: 'Overview', requests: 'Evidence requests', findings: 'Findings & reports', access: 'Access reconciliation' }[appState.view];
    if (appState.view === 'overview') showOverview(dashboard);
    if (appState.view === 'requests') await showRequests();
    if (appState.view === 'findings') await showFindings();
    if (appState.view === 'access') showAccess();
  } catch (cause) { notify(cause.message, 'error'); }
}

function showOverview(dashboard) {
  const items = dashboard.assessments;
  const total = items.reduce((sum, item) => sum + item.total, 0);
  const submitted = items.reduce((sum, item) => sum + item.submitted, 0);
  const pending = items.reduce((sum, item) => sum + item.pending, 0);
  const findings = items.reduce((sum, item) => sum + item.findings, 0);
  $('#content').innerHTML = `
    <div class="notice info"><b>Synthetic portfolio demonstration.</b> All organizations, personnel, controls and evidence are fictional. This is not a certified compliance service.</div>
    <div class="grid kpis">
      ${[['ASSESSMENTS', items.length, 'Authorized engagements'], ['EVIDENCE SUBMITTED', `${submitted} / ${total}`, 'Requests with evidence'], ['PENDING REVIEWS', pending, 'Current revisions awaiting review'], ['OPEN FINDINGS', findings, 'Corrective actions in progress']].map(([label, value, hint]) => `<article class="card kpi"><span>${label}</span><strong>${value}</strong><small>${hint}</small></article>`).join('')}
    </div>
    <div class="section-title"><div><h2>Assessment portfolio</h2><p>Progress across your authorized organization.</p></div>${appState.me.role === 'reviewer' ? '<button class="primary" id="create-toggle" aria-expanded="false">＋ New assessment</button>' : ''}</div>
    ${appState.me.role === 'reviewer' ? `<form id="create-assessment" class="card panel form-grid" hidden>
      <div class="field"><label for="assessment-title">Assessment title</label><input id="assessment-title" name="title" maxlength="120" required placeholder="e.g. Annual controls review"></div>
      <div class="field"><label for="assessment-due">Evidence due date</label><input id="assessment-due" type="date" name="dueDate" required></div>
      <fieldset class="field full"><legend>Fictional controls to include</legend>${['CTL-01','CTL-02','CTL-03'].map((id) => `<label class="check-option"><input type="checkbox" name="controlIds" value="${id}" checked> ${id}</label>`).join('')}</fieldset>
      <div class="form-actions"><button class="primary">Create assessment</button><button class="secondary" type="button" id="create-cancel">Cancel</button></div>
    </form>` : ''}
    <label class="search-label" for="assessment-search">Search assessments</label><input id="assessment-search" type="search" placeholder="Filter by assessment name" autocomplete="off">
    <div id="assessment-list" class="assessment-list">${items.map((item) => `<button class="card assessment-card" data-assessment="${escapeHTML(item.id)}" data-search="${escapeHTML(item.title.toLowerCase())}">
      <span class="assessment-heading"><strong>${escapeHTML(item.title)}</strong><span class="badge ${item.progress === 100 ? 'good' : 'pending'}">${item.progress === 100 ? 'Complete' : 'In progress'}</span></span>
      <span class="muted">${escapeHTML(dashboard.organization?.name)} · ${item.submitted} of ${item.total} requests with evidence</span>
      <span class="progress-row"><span class="progress"><i style="width:${item.progress}%"></i></span><b>${item.progress}%</b></span>
    </button>`).join('')}</div>`;
  $('#assessment-search').addEventListener('input', (event) => filterRows(event.target.value, '#assessment-list [data-search]'));
  document.querySelectorAll('[data-assessment]').forEach((button) => button.addEventListener('click', () => {
    appState.assessmentId = button.dataset.assessment;
    $('#assessment-select').value = appState.assessmentId;
    appState.view = 'requests';
    activateNav('requests');
    render();
  }));
  $('#create-toggle')?.addEventListener('click', () => {
    const form = $('#create-assessment');
    form.hidden = !form.hidden;
    $('#create-toggle').setAttribute('aria-expanded', String(!form.hidden));
  });
  $('#create-cancel')?.addEventListener('click', () => { $('#create-assessment').hidden = true; });
  $('#create-assessment')?.addEventListener('submit', createAssessment);
}

async function createAssessment(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form));
  body.controlIds = [...form.querySelectorAll('[name=controlIds]:checked')].map((input) => input.value);
  try {
    const created = await api('/api/assessments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    appState.assessmentId = created.id;
    appState.view = 'requests';
    activateNav('requests');
    notify('Synthetic assessment created.');
    await render();
  } catch (cause) { notify(cause.message, 'error'); }
}

async function showRequests() {
  const current = assessment();
  if (!current) return renderEmpty('No assessment is available for this organization.');
  const requests = await api(`/api/assessments/${encodeURIComponent(current.id)}/requests`);
  $('#content').innerHTML = `
    <div class="notice info">Evidence is stored privately outside the public web directory. Uploads are limited to 5 MB. A retry key makes repeated submissions safe.</div>
    <div class="section-title"><div><h2>${escapeHTML(current.title)}</h2><p>${requests.length} fictional control requirements · choose a request to review its evidence history.</p></div></div>
    <label class="search-label" for="request-search">Search controls and evidence</label><input id="request-search" type="search" placeholder="Filter by control, title, status or filename" autocomplete="off">
    <div class="table-wrap card"><table class="table"><thead><tr><th scope="col">CONTROL / REQUIREMENT</th><th scope="col">STATUS / HISTORY</th><th scope="col">DUE</th><th scope="col">ACTION</th></tr></thead><tbody id="request-rows">
      ${requests.map((request) => requestRow(request)).join('')}
    </tbody></table></div>`;
  $('#request-search').addEventListener('input', (event) => filterRows(event.target.value, '#request-rows tr[data-search]'));
  document.querySelectorAll('.upload-form').forEach((form) => form.addEventListener('submit', uploadEvidence));
  document.querySelectorAll('[data-compare]').forEach((button) => button.addEventListener('click', () => compareHistory(button.dataset.compare)));
  document.querySelectorAll('[data-download]').forEach((button) => button.addEventListener('click', () => downloadEvidence(button.dataset.download)));
}

function requestRow(request) {
  const latest = request.evidence[0];
  const status = !latest ? 'Evidence needed' : latest.outcome || 'Pending review';
  const badges = request.evidence.length ? request.evidence.map((item) => `<div class="history-item">
    <span class="badge ${item.outcome === 'Accepted' ? 'good' : item.outcome ? 'pending' : 'neutral'}">Revision ${item.revision} · ${escapeHTML(item.outcome || 'Awaiting review')}</span>
    <button class="text-button" type="button" data-download="${escapeHTML(item.id)}">${escapeHTML(item.original_name)}</button>
    ${item.feedback ? `<small class="review-feedback">Reviewer feedback: ${escapeHTML(item.feedback)}</small>` : ''}
  </div>`).join('') : '<span class="badge pending">Evidence needed</span>';
  const searchText = `${request.control_id} ${request.control_title} ${request.guidance} ${status} ${request.evidence.map((item) => `${item.original_name} ${item.feedback || ''}`).join(' ')}`.toLowerCase();
  const action = appState.me.role === 'client'
    ? `<form class="upload-form" data-id="${escapeHTML(request.id)}"><label class="file-label">Evidence file<input type="file" name="file" accept=".txt,.csv,.pdf,.png" required></label><input type="hidden" name="retryKey" value="${crypto.randomUUID()}"><button class="primary small-button">Submit revision</button></form>`
    : latest ? `<span class="badge ${latest.outcome === 'Accepted' ? 'good' : latest.outcome ? 'pending' : 'neutral'}">${escapeHTML(status)}</span>` : '<span class="muted">Waiting for client</span>';
  return `<tr data-search="${escapeHTML(searchText)}"><td><span class="control-title">${escapeHTML(request.control_id)} · ${escapeHTML(request.control_title)}</span><small>${escapeHTML(request.guidance)}</small></td><td>${badges}${request.evidence.length > 1 ? `<button class="text-button" type="button" data-compare="${escapeHTML(request.id)}">Compare revisions</button>` : ''}</td><td>${displayDate(request.due_date)}</td><td>${action}</td></tr>`;
}

async function uploadEvidence(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit],button:not([type])');
  button.disabled = true;
  try {
    const data = new FormData(form);
    const response = await api(`/api/requests/${encodeURIComponent(form.dataset.id)}/evidence`, {
      method: 'POST', body: data, headers: { 'Idempotency-Key': data.get('retryKey') },
    });
    notify(response.duplicate ? `Retry received; revision ${response.revision} is already saved.` : `Evidence revision ${response.revision} submitted.`);
    await render();
  } catch (cause) { button.disabled = false; notify(cause.message, 'error'); }
}

async function compareHistory(requestId) {
  try {
    const comparison = await api(`/api/requests/${encodeURIComponent(requestId)}/compare`);
    const summary = comparison.revisions.map((revision) => revision.changeFromPrevious
      ? `Revision ${revision.revision}: ${revision.changeFromPrevious.fileChanged ? 'file content changed' : 'same file content'}${revision.changeFromPrevious.nameChanged ? ', filename changed' : ''}`
      : `Revision ${revision.revision}: initial submission`);
    notify(summary.join(' · '));
  } catch (cause) { notify(cause.message, 'error'); }
}

async function downloadEvidence(id) {
  try {
    const response = await fetch(`/api/evidence/${encodeURIComponent(id)}/download`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Evidence download failed.');
    const blob = await response.blob();
    const objectURL = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: objectURL, download: 'synthetic-evidence' });
    link.click(); URL.revokeObjectURL(objectURL);
  } catch (cause) { notify(cause.message, 'error'); }
}

async function showFindings() {
  const current = assessment();
  if (!current) return renderEmpty('No assessment is available for this organization.');
  const [requests, findings, reports] = await Promise.all([
    api(`/api/assessments/${encodeURIComponent(current.id)}/requests`),
    api(`/api/assessments/${encodeURIComponent(current.id)}/findings`),
    api(`/api/assessments/${encodeURIComponent(current.id)}/reports`),
  ]);
  const currentEvidence = requests.flatMap((request) => request.evidence[0] ? [{ ...request.evidence[0], control_id: request.control_id }] : []);
  $('#content').innerHTML = `
    <div class="notice info">Review decisions attach to a specific immutable revision. Findings retain due dates and closure criteria; verification requires replacement evidence submitted after the finding.</div>
    ${appState.me.role === 'reviewer' ? `<div class="section-title"><div><h2>Reviewer workbench</h2><p>Assess current evidence revisions and record the next action.</p></div><button id="issue-report" class="primary">Issue report snapshot</button></div>
      <label class="search-label" for="review-search">Search submitted evidence</label><input id="review-search" type="search" placeholder="Filter controls, files or outcome" autocomplete="off">
      <div id="review-list">${currentEvidence.filter((item) => !item.outcome).map((item) => reviewCard(item)).join('') || '<div class="card empty">No evidence revisions are awaiting a review.</div>'}</div>`
      : '<div class="section-title"><div><h2>Review activity</h2><p>Reviewer-only actions are hidden for client accounts.</p></div></div>'}
    <div class="section-title"><div><h2>Findings & corrective actions</h2><p>${findings.length} recorded for this assessment.</p></div></div>
    <div id="finding-list" class="finding-list">${findings.length ? findings.map((finding) => findingCard(finding, currentEvidence)).join('') : '<div class="card empty">No findings have been recorded. Reviewer decisions with a confirmed gap create a corrective action.</div>'}</div>
    <div class="section-title"><div><h2>Issued reports</h2><p>Each report is a fixed snapshot from its issue time.</p></div></div>
    <div class="card report-list">${reports.length ? reports.map((report) => `<article class="report-row"><div><b>Report ${escapeHTML(report.id.slice(0, 8))}</b><small>Issued ${new Date(report.issued_at).toLocaleString()}</small></div><div class="inline"><a class="secondary link-button" href="/api/reports/${encodeURIComponent(report.id)}/download">JSON export</a><a class="secondary link-button" href="/api/reports/${encodeURIComponent(report.id)}/export" target="_blank" rel="noopener">Print-ready report</a></div></article>`).join('') : '<p class="empty">No reports issued yet.</p>'}</div>`;

  $('#review-search')?.addEventListener('input', (event) => filterRows(event.target.value, '#review-list [data-search]'));
  document.querySelectorAll('.review-form').forEach((form) => {
    const outcome = form.elements.outcome;
    const toggle = () => { form.querySelector('.finding-fields').hidden = outcome.value !== 'Finding confirmed'; };
    outcome.addEventListener('change', toggle); toggle();
    form.addEventListener('submit', submitReview);
  });
  document.querySelectorAll('.closure-form').forEach((form) => form.addEventListener('submit', verifyClosure));
  $('#issue-report')?.addEventListener('click', issueReport);
}

function reviewCard(item) {
  const term = `${item.control_id} ${item.original_name} ${item.revision}`.toLowerCase();
  return `<article class="card panel review-card" data-search="${escapeHTML(term)}"><div class="review-card-head"><div><h3>${escapeHTML(item.control_id)} · ${escapeHTML(item.original_name)}</h3><p>Revision ${item.revision} · SHA-256 ${escapeHTML(item.sha256.slice(0, 16))}…</p></div><span class="badge neutral">Pending review</span></div>
    <form class="review-form" data-id="${escapeHTML(item.id)}"><div class="form-grid">
      <div class="field"><label>Decision<select name="outcome" required><option value="Accepted">Accepted</option><option value="Changes requested">Changes requested</option><option value="Finding confirmed">Finding confirmed</option></select></label></div>
      <div class="field"><label>Reviewer feedback<textarea name="feedback" rows="2" maxlength="2000" required placeholder="Explain what was reviewed and the next step."></textarea></label></div>
      <fieldset class="finding-fields field full" hidden><legend>Corrective action</legend><div class="form-grid"><label>Action<input name="action" maxlength="180"></label><label>Owner<input name="owner" maxlength="120" value="Synthetic security lead"></label><label>Due date<input type="date" name="dueDate"></label><label>Closure criteria<input name="closureCriteria" maxlength="1000"></label></div></fieldset>
    </div><button class="primary">Record review</button></form></article>`;
}

function findingCard(finding, evidence) {
  const statusClass = finding.status === 'Open' ? 'pending' : 'good';
  const replacements = finding.replacementEvidence;
  const choices = replacements.map((item) => `<option value="${escapeHTML(item.id)}">Revision ${item.revision} · ${escapeHTML(item.original_name)}</option>`).join('');
  const closure = finding.closure ? `<p class="review-feedback">Verified ${new Date(finding.closure.created_at).toLocaleString()}: ${escapeHTML(finding.closure.rationale)}</p>` : '';
  const action = appState.me.role === 'reviewer' && finding.status === 'Open'
    ? replacements.length ? `<form class="closure-form" data-id="${escapeHTML(finding.id)}"><div class="form-grid"><label>Replacement evidence<select name="evidenceId" required><option value="">Choose a newer revision</option>${choices}</select></label><label>Verification rationale<textarea name="rationale" maxlength="1500" rows="2" required placeholder="Explain how the evidence meets closure criteria."></textarea></label></div><button class="primary">Verify closure</button></form>`
      : '<p class="muted">Submit replacement evidence for this control before closure can be verified.</p>'
    : '';
  void evidence;
  return `<article class="card finding-card"><div class="review-card-head"><div><span class="eyebrow">${escapeHTML(finding.control_id)} · ${escapeHTML(finding.control_title)}</span><h3>${escapeHTML(finding.title)}</h3><p>Owner: ${escapeHTML(finding.owner)} · Due ${displayDate(finding.due_date)}</p></div><span class="badge ${statusClass}">${escapeHTML(finding.status)}</span></div><p><b>Closure criteria:</b> ${escapeHTML(finding.closure_criteria)}</p>${closure}${action}</article>`;
}

async function submitReview(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await api(`/api/evidence/${encodeURIComponent(form.dataset.id)}/review`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    notify('Review decision recorded.'); await render();
  } catch (cause) { notify(cause.message, 'error'); }
}

async function verifyClosure(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await api(`/api/findings/${encodeURIComponent(form.dataset.id)}/close`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    notify('Closure verified with the selected replacement evidence.'); await render();
  } catch (cause) { notify(cause.message, 'error'); }
}

async function issueReport() {
  const current = assessment();
  try { await api(`/api/reports/${encodeURIComponent(current.id)}`, { method: 'POST' }); notify('Immutable report snapshot issued.'); await render(); }
  catch (cause) { notify(cause.message, 'error'); }
}

function showAccess() {
  const current = assessment();
  if (appState.me.role !== 'reviewer') return renderEmpty('Access reconciliation is available to reviewers.');
  $('#content').innerHTML = `<div class="notice info">The local check compares seeded synthetic personnel and privileged account records. Results are explainable observations; they do not approve a control.</div>
    <div class="card panel"><div class="review-card-head"><div><span class="eyebrow">SYNTHETIC ACCESS CHECK · v1</span><h2>Privileged access reconciliation</h2><p>${escapeHTML(current?.title || '')}</p></div><button id="run-check" class="primary">Run reconciliation</button></div><div id="reconcile-result" aria-live="polite"></div></div>`;
  $('#run-check').addEventListener('click', async () => {
    const button = $('#run-check'); button.disabled = true; button.textContent = 'Checking…';
    try {
      const result = await api(`/api/reconcile/${encodeURIComponent(current.id)}`, { method: 'POST' });
      $('#reconcile-result').innerHTML = `<div class="grid kpis result-kpis"><div class="card kpi"><span>ACCOUNTS EVALUATED</span><strong>${result.accountsEvaluated}</strong></div><div class="card kpi"><span>EXPLAINED FLAGS</span><strong>${result.flags.length}</strong></div><div class="card kpi"><span>UNMATCHED ACCOUNTS</span><strong>${result.unmatchedAccounts.length}</strong></div><div class="card kpi"><span>CHECK VERSION</span><strong class="version">${escapeHTML(result.checkVersion)}</strong></div></div>
        <h3 class="subheading">Flagged records</h3>${result.flags.length ? result.flags.map((flag) => `<p class="notice warning">${escapeHTML(flag.account)} → ${escapeHTML(flag.person)}: ${escapeHTML(flag.reason)}</p>`).join('') : '<p class="notice good">No flags observed in the synthetic sample.</p>'}
        ${result.unmatchedAccounts.length ? `<p>Unmatched accounts: ${result.unmatchedAccounts.map(escapeHTML).join(', ')}</p>` : ''}${result.personnelWithoutAccounts.length ? `<p>Personnel without accounts: ${result.personnelWithoutAccounts.map(escapeHTML).join(', ')}</p>` : ''}`;
      notify('Reconciliation observation saved.');
    } catch (cause) { notify(cause.message, 'error'); }
    finally { button.disabled = false; button.textContent = 'Run reconciliation'; }
  });
}

function filterRows(search, selector) {
  const needle = search.trim().toLowerCase();
  document.querySelectorAll(selector).forEach((row) => { row.hidden = needle && !row.dataset.search.includes(needle); });
}

function renderEmpty(message) { $('#content').innerHTML = `<div class="card empty">${escapeHTML(message)}</div>`; }

function activateNav(view) {
  appState.view = view;
  document.querySelectorAll('.nav').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit]'); button.disabled = true;
  try {
    const values = Object.fromEntries(new FormData(form));
    await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) });
    $('#login-error').textContent = '';
    await startApp();
  } catch (cause) { $('#login-error').textContent = cause.message; }
  finally { button.disabled = false; }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); location.reload(); }
  catch (cause) { notify(cause.message, 'error'); }
});

document.querySelectorAll('.nav').forEach((button) => button.addEventListener('click', () => {
  activateNav(button.dataset.view); render();
}));

$('#assessment-select').addEventListener('change', (event) => {
  appState.assessmentId = event.target.value;
  render();
});

startApp();
