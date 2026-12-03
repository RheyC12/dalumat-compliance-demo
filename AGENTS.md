# Repository development guardrails

Authorized write target: RheyC12/dalumat-compliance-demo only. Original reference: Dalumat-Compliance-MVP. All original repositories and local operational directories are read-only. Never connect to production or staging services or modify deployments, databases, credentials, DNS or account settings.

Before writes, verify working directory, origin and current branch. Work on feature/portfolio-demo and open a PR into main; do not merge, deploy or change visibility. If any target is uncertain, stop.

## Project-specific boundary

No real compliance evidence, customer records, private catalogs, internal reports, hosted configuration, or third-party control-framework text without redistribution permission. Use fictional controls and synthetic organizations.

Use independently authored or explicitly publication-cleared source only; never import original Git history. Do not copy entire folders. Inventory filenames first; use an explicit safe allowlist for any reuse. Generate fresh fixtures, use local-only services, reject unsafe configuration, and avoid paid dependencies/services. Do not expose public demo credentials on a hosted instance.

## Acceptance criteria

- Reviewer and client roles with server-side authorization
- Evidence requests, versioned submissions and reviewer decisions
- Corrective actions, closure verification and access reconciliation
- Immutable issued report snapshots and reproducible synthetic fixtures

## Verification

- Cross-role and cross-engagement access denial
- Evidence revisions and report snapshot integrity
- Finding closure and reconciliation edge cases
- Persistence across restart and safe local setup

Preserve existing files and test history. Run applicable build, typecheck, lint, tests and dependency audit. Record actual pass/fail/skip results. Review tracked files, reachable history, screenshots, source ownership and limitations before recommending publication. Do not claim tests passed if they did not run.

Report exact commit, PR, CI links, modified files, working tree state, service access, isolation verification and remaining blockers.
