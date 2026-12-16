# Schoolway: Electron + Backend + Database plan

## 0. Where we are (Phase 1, done in this folder)
- Page wrapped in Electron 45 (sandboxed renderer, contextIsolation on, no Node in the page, CSP set).
- Ads removed (inside and outside). One small "Contact developers" line in the footer with the two developer emails.
- Data now survives restarts: main process saves the whole `db` object to `userData/schoolway-data.json` (atomic write + .bak).
- GitHub Actions builds the Windows installer + portable exe on a version tag and publishes to GitHub Releases. electron-updater updates installed copies.

Limit of Phase 1: it is still one big JSON blob on one computer. Fine for a pilot, not for a real school.

## 1. Who uses this, and what that means
Code already hints at: several desks ("Desk 2 (another computer)"), parents (role p), pupils (role s), SchoolPay, SMS, subscription/billing.
Uganda context: internet is intermittent and costly. So **offline-first** is the rule: the desktop app must work with no internet and sync when it returns.

## 2. Target architecture
```
 Electron app (each desk)                         Cloud (Phase 3)
 ┌───────────────────────────┐   HTTPS (sync)   ┌──────────────────────────┐
 │ Renderer: current UI      │                  │ API: Node.js + Fastify   │
 │  └ talks only to window.schoolway (preload)   │ Auth, sync, SMS, billing │
 │ Main: repository layer    │ <──────────────> │ PostgreSQL (multi-school)│
 │  └ SQLite (local, offline)│                  │ Parent/pupil web portal  │
 └───────────────────────────┘                  └──────────────────────────┘
```
Key rule: the UI never touches the database directly. It calls `window.schoolway.students.list()` etc. Today those functions read the JSON blob; later they read SQLite; later still they sync with the cloud. The UI does not change when the storage underneath does.

## 3. Phases
| Phase | What | Result |
|---|---|---|
| 1 (done) | Electron shell, JSON file persistence, ads removed, CI release | Installable, shareable, data kept |
| 2 | Local SQLite behind IPC repositories; hashed PINs; migrations; daily auto-backup; import old JSON | Real database, safe for one school on one PC |
| 3 | Cloud API + PostgreSQL; sync; accounts per school; parent/pupil web portal; SMS | Multi-desk, multi-school, parents online |
| 4 | Code signing, crash reports, in-app updates channel, licensing/subscription enforcement | Production polish |

## 4. Database (derived from the keys already used in the code)
Every table has `school_id`, `id`, `created_at`, `updated_at`, `deleted_at` (soft delete), `version` (for sync).
- schools, positions (roles + abilities), staff, parents, students, classes, subjects, class_subjects
- terms, registrations (pending approvals), pickups, care_log, progress_notes, notices, documents
- marks (student, subject, term, class, score), grading_scales, report_templates (images as files, not base64)
- attendance
- fee_structures, payments (receipts, voided flag + reason, never deleted), balances_bf, expenditures, payroll, schoolpay_txns
- audit_log (who, when, what) - already exists as `db.log`
- settings, backups

Rules: money as integer UGX (no decimals); receipts are append-only (void, never delete); PINs stored as hashes with a salt (they are plain text today) and lockout after repeated failures, because a 6-digit PIN is easy to guess.

Engine choice for Phase 2: **better-sqlite3** (mature, fast, synchronous, needs a native rebuild which electron-builder handles) or Node's built-in `node:sqlite` (no native build; Electron 45 ships Node 24). Spike both for half a day, keep whichever builds cleanly on the GitHub runner.
Migrations: numbered SQL files applied on start, plus a backup copy of the DB file before each migration.

## 5. Backend (Phase 3)
- Node.js + Fastify (or NestJS if the team prefers structure), PostgreSQL, Drizzle or Prisma for schema.
- Auth: staff log in with ID + PIN/password; short-lived access token + refresh token; per-school isolation enforced in every query.
- Sync: each row has `version` + `updated_at`; the desktop pushes local changes and pulls remote ones. Conflicts: last-write-wins for simple fields; payments and marks are append-only so they cannot conflict.
- SMS gateway and SchoolPay integration live on the server (secrets never ship inside the desktop app).
- Hosting: a small VPS or managed platform; nightly encrypted DB backups.

## 6. Responsiveness
Already good: viewport meta with safe-area, breakpoints at 1100/860/560, sidebar becomes a drawer under 860px, tables scroll inside `.tw`, dark/light theme.
To do:
1. Window: minimum 360x600 is set so staff can snap it half-screen on small laptops. Test at 1366x768 (most common school laptop), 1024, 768 and 360.
2. Replace fixed 252px sidebar with a CSS variable so it can collapse to icons at 860-1100px.
3. Touch targets >= 44px on every button/row (tablets at the front desk).
4. Tables: sticky first column + sticky header for marks and fee ledgers.
5. Print/PDF: keep report cards A4 and test with real class sizes (60+ rows).
6. Large school lists: virtualise lists above ~500 rows once data is in SQLite.
7. Text size: respect Windows display scaling at 125% and 150%.

## 7. Distribution
- GitHub Release (public repo) hosts the files; the permanent link is `.../releases/latest/download/Schoolway-Setup.exe`.
- Auto-update works from public releases without extra servers.
- Unsigned = SmartScreen warning. A code-signing certificate (or a managed signing service) fixes it; check current prices before buying.
- Keep old releases: if a bad update ships, republish the previous good one.
- Later: Linux AppImage is already configured (`npm run dist:linux`); macOS needs an Apple developer account.

## 8. Risks / decisions needed from you
1. Public repo is the easiest way to share a link with no login; the source code becomes visible. A private repo works for builds but not for anonymous downloads. Alternative: keep the code private and put only the installers in a separate public "downloads" repo.
2. Sample/demo accounts and PINs currently in the data must be removed before real schools use it.
3. Who owns the data and for how long (Uganda Data Protection and Privacy Act): the "Privacy & consent" page needs real wording.
4. Do you want schools to pay (subscription page exists)? That decides whether Phase 3 licensing comes before sync.
