# Student Project Allocation System — QA Implementation Report

**Audit date:** 2026-11-30  
**Scope:** Production-oriented QA of the existing application; no UI redesign.

## Executive summary

The audited build passed the recorded production builds, Prisma validation/migration checks, and four focused security tests. Route smoke tests covered all 33 role pages. Targeted workflows for groups, preferences, manual preference-only allocation, meetings, reports, profile changes, and role access were exercised. A follow-up rebuild also found and fixed the frontend build config-loader issue described below.

This is **not a full production sign-off**. Google OAuth credentials and MinIO were unavailable, so real Google login and the storage-backed upload/download/review/resubmission workflow could not be completed. SMTP is not configured; faculty invitations are generated as shareable links rather than emailed.

## Inventory and verification counts

| Area | Inventory | Verified coverage |
|---|---:|---|
| Pages/routes | 33 total: 15 Admin, 9 Student, 9 Faculty | All 33 opened directly and refreshed; role navigation, 404/unauthorized behavior, back/forward, logo navigation, and mobile navigation were also checked |
| Buttons and form controls | Source inventory: 94 button sites, 18 form sites, 73 input/select/textarea sites | Representative workflows were exercised, but a reliable count of every runtime control individually tested was not captured. Source counts are not test counts |
| REST API | 80 route handlers inventoried | 13 direct request cases in this resumed QA pass: 10 report type/format combinations, student roster export, and settings GET/PUT. Earlier workflow checks covered additional routes, but there is no complete per-handler test tally |
| Database | 28 Prisma models, 10 enums, 4 migrations | Schema validation and migration status passed. QA data was isolated in `projectflow_qa_20261130184809`, then that database was dropped. The shared `projectflow` database was not targeted by this QA cleanup |
| Automated tests/builds | 4 focused security tests | All 4 passed; backend and frontend production builds passed after the config-loader fix |

## Individually checked function in the attached `backend/src/main.ts`

The attached file contains one function: `bootstrap()`. Its startup and configured HTTP behavior were checked against a running API on a temporary port.

| `bootstrap()` responsibility | Check | Result |
|---|---|---|
| Create and start the Nest application | Started successfully; TypeScript watch compilation reported 0 errors | PASS |
| JSON body parser and 3 MB limit | JSON admin login parsed successfully; a request above the limit returned HTTP 413 | PASS |
| URL-encoded body parser | URL-encoded admin login parsed successfully | PASS |
| Global `/api` prefix | `/api/health` returned HTTP 200; `/health` returned HTTP 404 | PASS |
| Cookie parser middleware | Middleware is registered, but no backend handler reads `req.cookies`; application cookie behavior is therefore unused/not applicable | NOT USED |
| CORS | Allowed frontend preflight returned HTTP 204 with the configured origin and credentials. A different origin did not receive a matching allow-origin value, so browsers reject it | PASS |
| Global `ValidationPipe` | Pipe is registered. Invalid academic settings returned HTTP 400 through controller validation. No decorated validation DTOs were found, so automatic whitelist/transform validation is not established for inline body types | PARTIAL |
| Swagger UI and OpenAPI JSON | `/docs` and `/docs-json` returned HTTP 200; OpenAPI contained 80 operations across 67 paths | PASS |
| Port binding and startup logs | `PORT=3101` was honored and the API/startup URLs were logged | PASS |

## Page, control, and workflow results

| Page | Control | Expected action | Actual result | Status |
|---|---|---|---|---|
| Student, Faculty, Admin pages | Direct route and refresh | Load the requested page and retain the route after refresh | All 33 role pages loaded directly and refreshed successfully | PASS |
| Shared navigation | Sidebar, logo, browser history, mobile navigation | Navigate to the correct page, support back/forward, and fit mobile viewport | Navigation, role-specific route handling, 404/unauthorized screens, browser history, and mobile layout were checked successfully | PASS |
| Admin — Student Management | Search and sort | Filter matching/no-match records and change ordering | Matching and empty searches behaved correctly; changing sort direction changed the first row | PASS |
| Admin — Student Management | CSV and XLSX import preview | Parse a roster and validate it against existing records without saving it | CSV and XLSX each produced a one-row preview with 1 valid, 0 invalid; no import was committed | PASS |
| Admin — Student Management | Student roster export | Return a CSV roster | Export API returned HTTP 200 and a valid CSV response containing six rows including the header. Browser download-event capture was unavailable, so the file-save UX itself is not independently confirmed | PARTIAL |
| Admin — Settings | Read and save permitted settings | Load defaults and persist permitted academic/notification settings | GET returned current settings; the UI saved the unchanged defaults and a subsequent GET returned the same values | PASS |
| Admin — Reports & Analytics | Programme/date filters; CSV/PDF exports | Generate each report in both formats with filters applied | All 10 combinations (students, faculty, allocations, milestones, overdue × CSV/PDF) returned HTTP 200. CSV responses had CSV content type; PDFs began with `%PDF-1.4` | PASS |
| Student — groups/preferences | Group registration, membership locking, preference submission/reopen | Persist group and preference state while preserving preference versions | Targeted API workflow checks passed, including a suitable-cycle reopen/version case | PASS |
| Admin — allocation | Manual faculty allocation | Allow a preferred eligible faculty member; reject an unpreferred one; never auto-assign | Preferred candidate succeeded and unpreferred candidate was rejected | PASS |
| Faculty — meetings and review | Schedule/edit meetings, outcomes/attendance, review feedback | Persist meeting and review actions and expose them to permitted users | Meeting operations, notifications, and rejection/feedback were exercised using QA records | PASS |
| Profiles and security | Edit/cancel, avatar operations, passwords, role/session access | Persist permitted profile changes; reject forbidden edits and inactive sessions | Profile operations were exercised; password changes were tested for all three roles. Inactive-account API access returned 401; forbidden profile fields returned 400 | PASS |
| Project Monitoring — file workflow | Upload, authorized download, faculty review, resubmission | Store files in MinIO and persist/review submission versions | Upload and download returned HTTP 503 because MinIO was unavailable. A synthetic QA record verified feedback and file authorization only; it does not prove a storage-backed workflow | BLOCKED |
| Student login | Google Sign-In | Validate Google identity and roster eligibility | Not completed: valid matching Google OAuth client credentials are not configured | BLOCKED |

## Requested feature summary

1. **Student features:** Group registration, membership locking, faculty preference versioning, dashboards, profile operations, and role access were exercised. Storage-backed report upload and resubmission remain blocked by MinIO.
2. **Faculty features:** Allocated-group visibility, meeting operations, notifications, profile/password operations, and review feedback were exercised. Real document download/review remains dependent on MinIO.
3. **Admin features:** Student search/sort, CSV/XLSX preview, roster export response, settings read/save, reporting exports, allocation constraints, and audit/report workflows were checked. Not every administrative CRUD action or every control was individually retested in this QA pass.
4. **Profiles:** View/edit/cancel and avatar operations were exercised; password changes were tested for Student, Faculty, and Admin. Verified academic identifiers remain protected from ordinary profile updates.
5. **Authentication/security:** Role-specific access, inactive-account token revocation, unauthorized responses, and focused JWT/production-secret checks passed. Production OAuth configuration is still missing.
6. **Database:** Prisma schema validation and migration status passed. The isolated QA database was removed after testing; existing shared project data was preserved.

## Remaining issues and external configuration

- **Google OAuth:** Configure matching backend and frontend OAuth client IDs and secrets, then rerun the real login/roster-matching flow.
- **MinIO:** Start and configure production-compatible storage at the configured endpoint, then rerun upload, authorized download, faculty review, rejection, and resubmission with real stored objects.
- **JWT:** Set a production JWT secret of at least 32 characters. Production startup validation enforces this requirement.
- **Email delivery:** Configure SMTP or another mail provider if invitations and notifications must be sent by email. Faculty invitation links currently require manual sharing.
- **Dependency advisories:** The ExcelJS install reported four npm audit findings (two moderate, two high). They were not investigated or fixed during this audit; review before deployment.
- **Bundle size:** Vite reports a large frontend chunk (ExcelJS-related chunk approximately 940 KB). Consider lazy-loading or splitting it if production performance requires it.
- **Test coverage:** The project still lacks a comprehensive application test suite that enumerates all 80 route handlers and every visible control. Do not interpret inventory counts as proof of exhaustive testing.

## Verification commands/results

- Backend and frontend production builds: **passed** (Vite emitted the large-chunk warning noted above). The standard frontend build now uses `--configLoader runner`; without it, esbuild failed to read a parent directory in the restricted Windows environment.
- Prisma schema validation and migration status: **passed**.
- Focused security tests: **4 passed**.
- Report exports: **10/10 request variants returned HTTP 200** with the expected CSV/PDF response signatures.
- Student import preview: **CSV and XLSX each previewed 1 valid row**; no import was committed.
- Storage-backed upload/download: **blocked (HTTP 503; MinIO unavailable)**.
