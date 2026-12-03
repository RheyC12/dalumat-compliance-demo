# Dalumat Compliance Demo

[![Verification](https://github.com/RheyC12/dalumat-compliance-demo/actions/workflows/ci.yml/badge.svg?branch=feature/portfolio-demo)](https://github.com/RheyC12/dalumat-compliance-demo/actions/workflows/ci.yml?query=branch%3Afeature%2Fportfolio-demo)

A local-first portfolio demonstration of evidence handling and controls review. It is independently implemented and uses synthetic organizations, people, controls, and evidence. **It is not a certified compliance service and does not determine compliance with an external standard.**

**Author:** Rhey Christian S. Verunque · [Portfolio](https://rheyverunque-portfolio.vercel.app/) · [GitHub](https://github.com/RheyC12)

## Technology

Node.js 22, TypeScript, Express 5, PGlite (embedded PostgreSQL), vanilla HTML/CSS/JavaScript, Playwright, ESLint, and GitHub Actions. It runs locally without Docker, paid services, cloud accounts, or a separate database service. Internet is needed to install dependencies and Playwright's browser on a new machine.

## Run locally

```powershell
npm ci
npm run dev
```

Open <http://127.0.0.1:3000>. The server binds strictly to `127.0.0.1`. It stores the database in `.data/portfolio/postgres` and private evidence in `.data/portfolio/objects`. Keep `.data/portfolio` on this machine and out of Git. Stop the app before resetting its local demo data. Do not point the app at an existing database or operational directory.

Only `.data/portfolio` is accepted for normal local work. Automated tests use newly created temporary directories named `dalumat-test-*` with a dedicated isolation marker; arbitrary paths, symlinks, production mode, hosted-service variables, and remote database settings are rejected.

### Demo accounts

| Role | Username | Password | Organization |
|---|---|---|---|
| Reviewer | `reviewer` | `Demo-review-2026!` | Aurora Paper Co. (fictional) |
| Client | `client` | `Demo-client-2026!` | Aurora Paper Co. (fictional) |
| Reviewer | `other-reviewer` | `Demo-other-2026!` | Cobalt Orchard (fictional) |
| Client | `other-client` | `Demo-other-client-2026!` | Cobalt Orchard (fictional) |

These synthetic credentials are intentionally public for local demonstration and must not be reused elsewhere. Hosted mode is not supported.

## Walkthrough

1. Sign in as `client`. Select **Evidence requests**, then submit a small synthetic TXT, CSV, PDF, or PNG file. A retry key makes duplicate network submissions idempotent; later uploads create new revisions.
2. Sign in as `reviewer`, select the same assessment, and open **Findings & reports**. Record accepted evidence, request changes, or confirm a finding with an owner, due date, and closure criteria.
3. Sign in as `client` and upload replacement evidence. The request history shows revision numbers and reviewer feedback.
4. Return as `reviewer`. Compare revision hashes, select the replacement evidence on the open finding, and record closure verification.
5. Issue a report snapshot. Browse report history and download the JSON or print-ready HTML. Use the browser print dialog to save a PDF.
6. Run **Access reconciliation** to inspect the seeded synthetic roster. The sample intentionally has one active account mapped to departed fictional personnel.
7. Sign in to the separate Cobalt Orchard tenant. Its assessments and evidence are isolated from Aurora Paper Co.

Reviewer accounts can create synthetic assessments using selected fictional controls. The assessment picker keeps each workflow scoped to the chosen authorized assessment.

## Architecture

```mermaid
flowchart LR
  Browser[Responsive browser UI] -->|Same-origin requests| App[Express / TypeScript]
  App --> Auth[HttpOnly strict cookie session]
  Auth --> Scope[Server role and organization checks]
  Scope --> DB[(PGlite / .data/portfolio/postgres)]
  App -->|Validated upload, opaque key| Objects[Private .data/portfolio/objects]
  App -->|Repeatable-read snapshot| Reports[(Immutable report JSON)]
```

### Data model and decisions

`organizations` own users and assessments. The fictional control catalog has three independently authored requirements. Assessments contain evidence requests; each evidence row has a unique request revision and an idempotency key. An upload is validated in memory, hashed, written under a generated opaque filename, and committed with its revision in a database transaction. If the database write fails, the just-written object is removed.

Reviews are unique per evidence revision. A finding decision and its finding row are created atomically. Closure verification requires newer evidence for the same control and writes the closure and status change atomically. Database uniqueness constraints prevent duplicate decisions or closure records. Reports are assembled in a repeatable-read transaction and saved as an immutable JSON snapshot. Later submissions and decisions do not rewrite an issued report.

PGlite runs as a single local process. Concurrent transaction callbacks serialize revision allocation; the unique `(request_id, revision)` constraint remains the final integrity guard. Upload retry keys are scoped to a request and reject reuse with different file contents.

## API outline

All mutations require the same-origin `Origin` (`http://127.0.0.1:<PORT>`) and reject cross-site fetch metadata. The session cookie is `HttpOnly`, `SameSite=Strict`, and expires after eight hours. Sign-in is limited to five failures per client address in a rolling 15-minute window. JSON bodies are capped at 64 KB; multipart uploads allow one file up to 5 MB.

| Endpoint | Access | Purpose |
|---|---|---|
| `POST /api/login`, `POST /api/logout`, `GET /api/me` | Public / signed in | Local demo authentication and session |
| `GET /api/dashboard` | Signed in | Organization, authorized assessments, progress and KPIs |
| `POST /api/assessments` | Reviewer | Create a synthetic assessment with selected fictional controls |
| `GET /api/assessments/:id/requests` | Signed in, same organization | Requirements, evidence revisions, and reviewer feedback |
| `POST /api/requests/:id/evidence` | Client | Submit a validated revision; requires `Idempotency-Key` |
| `GET /api/requests/:id/compare` | Signed in, same organization | Compare revision filenames, dates, and SHA-256 digests |
| `GET /api/evidence/:id/download` | Signed in, same organization | Integrity-checked private evidence download |
| `POST /api/evidence/:id/review` | Reviewer | Review latest revision, give feedback, and optionally create a finding |
| `GET /api/assessments/:id/findings` | Signed in, same organization | Findings, newer replacement evidence, and closure history |
| `POST /api/findings/:id/close` | Reviewer | Verify closure using replacement evidence and rationale |
| `POST /api/reconcile/:assessmentId` | Reviewer | Save a versioned synthetic privileged-access observation |
| `POST /api/reports/:assessmentId` | Reviewer | Issue an immutable repeatable-read report snapshot |
| `GET /api/assessments/:id/reports` | Signed in, same organization | Browse issued reports |
| `GET /api/reports/:id`, `/download`, `/export` | Signed in, same organization | Read JSON, download JSON, or open print-ready HTML |

## Engineering case study and source boundary

This project began as a planning stub in the authorized destination repository. I reviewed the protected Dalumat reference project's tracked inventory and selected TypeScript, Express, PGlite, private object storage, and role-scoped route patterns as architectural references. The implementation was written independently. It does not import the source tree, Git history, framework catalogs, fixtures, screenshots, hosted configuration, environment values, or assessment records. The three fictional control requirements and synthetic data in this repository were authored for the demo.

The original Dalumat repository, its local operational data, and any production or hosting environment remained read-only and were not connected to by this application. Automated review cannot establish legal ownership or redistribution rights; review the portfolio assets and licensing position before making this repository public.

## Security boundaries and limitations

- Strict loopback binding; no non-loopback override, production mode, hosted mode, or remote database configuration.
- Normal storage is fixed to `.data/portfolio`; tests use marked, fresh temporary directories. Symlinked and unmarked paths are rejected.
- Organization and reviewer/client role checks are enforced on the server. Evidence routes verify tenant access and file hashes; private objects are never served by `express.static`.
- File signature and encoding checks reject common mismatches; they are **not malware scanning**. Do not upload real evidence or personal data.
- The app is designed for one local process and synthetic data only. It has no MFA, signup, virus scanning, external identity provider, or production hardening claim.
- Reconciliation uses seeded synthetic personnel and account rows. It is not a finding or an audit conclusion and does not validate a real population.
- Three fictional controls are included; no third-party standard text is reproduced.
- Print-ready reports use the browser print dialog; the server does not create signed or archival PDFs.
- No license from the reference repository is relied upon. Review this repository's licensing choice before redistribution.

## Verification

GitHub Actions runs clean install, ESLint, TypeScript checking, integration tests, a real browser workflow, production build, and `npm audit` on feature branch pushes and PRs to `main`.

Latest local verification on Node.js 22.19.0: `npm ci` passed; `npm run lint` passed; `npm run typecheck` passed; `npm test` passed all 9 integration tests with no skips; `npm run test:browser` passed the full reviewer/client lifecycle; `npm run build` passed; `npm audit` reported 0 vulnerabilities. CI results for the refined commit are linked from the badge above and the updated pull request.

```powershell
npm ci
npm run lint
npm run typecheck
npm test
npm run test:browser
npm run build
npm audit
```

The browser suite starts the app against a marked temporary database and exercises client submission, reviewer finding, replacement evidence, closure verification, report issuance and snapshot integrity, tenant separation, and mobile overflow. On Windows it reuses Microsoft Edge when installed; elsewhere install Playwright Chromium with `npx playwright install chromium`.

## Screenshots

All screenshots below were captured from the actual running app using synthetic data only.

![Synthetic assessment dashboard](docs/screenshots/dashboard.png)

![Evidence requests with reviewer feedback and revision history](docs/screenshots/evidence-requests.png)

![Reviewer workbench](docs/screenshots/reviewer-workbench.png)

![Open synthetic finding](docs/screenshots/finding-open.png)

![Verified closure](docs/screenshots/findings-closed.png)

![Print-ready historical report](docs/screenshots/issued-report.png)

![Access reconciliation](docs/screenshots/access-reconciliation.png)

![Mobile dashboard](docs/screenshots/dashboard-mobile.png)
