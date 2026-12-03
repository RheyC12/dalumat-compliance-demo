# Dalumat Compliance Demo

A local-first portfolio demonstration of evidence handling and controls review workflows. It is independently implemented and uses synthetic organizations, accounts, controls, and evidence. **It is not a certified compliance service and does not determine compliance with any external standard.**

**Author:** Rhey Christian S. Verunque · [Portfolio](https://rheyverunque-portfolio.vercel.app/) · [GitHub](https://github.com/RheyC12)

## Run locally

Requirements: Node.js 22 and npm. No Docker, cloud account, database server, or network service is needed after install.

```powershell
npm ci
npm run dev
```

Open <http://127.0.0.1:3000>. The app binds to loopback by default. Synthetic records and private uploaded evidence are stored in `.data/`; keep it on this machine and do not publish it. To reset the demo, stop the server, remove only the local `.data` directory, and restart. Do not run multiple app processes against the same data directory.

Demo accounts:

| Role | Username | Password | Organization |
|---|---|---|---|
| Reviewer | `reviewer` | `Demo-review-2026!` | Aurora Paper Co. (fictional) |
| Client | `client` | `Demo-client-2026!` | Aurora Paper Co. (fictional) |
| Separate tenant reviewer | `other-reviewer` | `Demo-other-2026!` | Cobalt Orchard (fictional) |

These credentials exist only for the local synthetic demo. This project has no hosted mode or deployment configuration.

## Architecture

```mermaid
flowchart LR
  Browser[Responsive browser UI] -->|Same-origin JSON + multipart| App[Express application]
  App --> Auth[Cookie session and role checks]
  App --> Scope[Organization-scoped queries]
  Scope --> DB[(PGlite / PostgreSQL in .data/postgres)]
  App -->|Generated opaque object key| Files[Private .data/objects]
  App -->|Snapshot at issue time| Reports[(Immutable report JSON)]
```

The server uses Express 5 and TypeScript. PGlite stores relational records in a local PostgreSQL-compatible database. Evidence bytes are stored outside `public/` under opaque generated filenames; database rows contain the original filename, revision, submitter, and SHA-256 digest. Every protected route resolves the current user from the session, then scopes the requested assessment or record to that user's organization. Reviewer-only actions check the role on the server.

### Data model

`organizations` own users and assessments. `controls` contain this demo's three independently authored fictional requirements. Each assessment has evidence requests; each upload creates a numbered immutable evidence row and an object file. `reviews` retain reviewer outcomes and feedback. `findings` model corrective actions, and `closures` record a separate reviewer verification. `check_runs` save versioned reconciliation observations. `reports` store a JSON snapshot made at issuance; later changes do not rewrite it. `sessions` persist authentication across process restarts.

## Walkthrough

1. Sign in as `client`, open **Evidence requests**, and submit a small synthetic TXT, CSV, PDF, or PNG file. A later upload becomes a new revision.
2. Sign in as `reviewer`, inspect submitted evidence, then record **Accepted**, **Changes requested**, or **Finding confirmed**. Findings require an action owner, due date, and closure criteria.
3. A reviewer may issue a report snapshot and open JSON or a print-ready HTML report. Use the browser's print dialog to save a PDF.
4. Open **Access reconciliation** as reviewer. The synthetic sample intentionally includes an active privileged account mapped to departed personnel. The check reports the reason and unmatched rows.
5. Sign in as `other-reviewer` to see the separate tenant boundary. Aurora records are not available to this account.

## API outline

All application endpoints except `/healthz` require the `sid` HttpOnly, SameSite=Strict cookie after `POST /api/login`. Mutations are same-origin browser actions; the app does not enable CORS. Uploaded evidence is limited to 5 MB and must be a valid PDF, PNG, UTF-8 TXT, or UTF-8 CSV.

| Endpoint | Access | Purpose |
|---|---|---|
| `GET /api/me`, `POST /api/login`, `POST /api/logout` | Public / signed in | Local demo authentication |
| `GET /api/dashboard` | Signed in | Organization-scoped KPI data |
| `GET /api/assessments/:id/requests` | Signed in | Assessment requirements and evidence revisions |
| `POST /api/requests/:id/evidence` | Client | Validate and submit a private evidence revision |
| `GET /api/evidence/:id/download` | Signed in, same organization | Controlled evidence download |
| `GET /api/requests/:id/compare` | Signed in, same organization | Explain metadata and digest changes between revisions |
| `POST /api/evidence/:id/review` | Reviewer | Record feedback, outcome, and optional corrective action |
| `POST /api/findings/:id/close` | Reviewer | Record a separate closure verification using replacement evidence |
| `POST /api/reconcile/:assessmentId` | Reviewer | Save a versioned synthetic access check |
| `POST /api/reports/:assessmentId` | Reviewer | Issue immutable JSON report snapshot |
| `GET /api/reports/:id`, `/download`, `/export` | Signed in, same organization | Read/download JSON or open print-ready HTML snapshot |

## Engineering case study

This demo focuses on the trust boundaries that matter in a review workflow: role checks, organization isolation, private file storage, stable evidence revisions, traceable reviewer actions, explainable reconciliation, and point-in-time reports. The repository began as a planning document. The implementation here was authored independently rather than importing the original repository's code or Git history.

### Source review and publication boundary

The protected reference repository is a Node 22 / TypeScript / Express / PGlite app with a single-process local database, private object storage, cookie sessions, and a broad assessment workflow. Its tracked inventory includes framework catalogs, assessment workflows, operational hosting configuration, synthetic screenshots, and hosted-mode material. Those potentially sensitive and deployment-specific assets were excluded. This project does not copy the original source tree, catalog contents, fixtures, environment settings, screenshots, or history. The fictional control titles and guidance here were written for this portfolio demo. No source production service, credential, or database was accessed.

The target repository's existing history is retained; only this repository's `main` was used as the starting point. The source project remained read-only throughout.

## Security boundaries and limitations

- Local demo passwords are intentionally visible in this README and must never be used outside the synthetic local app.
- The server rejects non-loopback binding unless `DEMO_ALLOW_NON_LOOPBACK=true` is explicitly set. That flag is not a production deployment mode.
- There is no public hosting configuration, remote database, account signup, MFA, or production hardening claim.
- Evidence is treated as an opaque uploaded file. The sample does not perform malware scanning or content disarm and reconstruction.
- Session rows persist locally. The demo is designed for one local process and synthetic data only.
- The reconciliation is a small deterministic demonstration, not an audit conclusion. It does not validate completeness of a real roster or third-party control standard.
- Browser-based PDF output uses the browser print dialog; the server does not create signed or archival PDFs.
- Screenshot coverage is included in `npm run test:browser`; it checks the main reviewer/client journey and mobile layout.
- No license is granted by the upstream reference repository. The demo does not import upstream code. Review this project's licensing choice before redistribution.

## Verification

The GitHub Actions workflow runs `npm ci`, type checking, automated integration tests, production compilation, and `npm audit` on pushes to this feature branch and pull requests to `main`. See the Actions run linked from the pull request for hosted CI evidence.

Run the same checks locally (the browser check requires a Playwright Chromium install; on Windows it reuses installed Microsoft Edge when available):

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm run test:browser
npm audit
```

## Application screenshots

The screenshots below were captured from the running app using fictional records only. The browser smoke check also verifies reviewer/client sign-in, client upload, reviewer navigation, reconciliation, mobile width, and tenant separation.

![Synthetic assessment dashboard](docs/screenshots/dashboard.png)

![Evidence request workspace](docs/screenshots/evidence-requests.png)

![Reviewer workbench](docs/screenshots/reviewer-workbench.png)

![Access reconciliation result](docs/screenshots/access-reconciliation.png)

![Mobile dashboard](docs/screenshots/dashboard-mobile.png)
