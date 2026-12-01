# Student Project Allocation, Management and Monitoring System

Production-oriented monorepo for Tezpur University's Computer Science and Engineering Department.

## Stack

- React 19, TypeScript, Vite, Tailwind CSS
- TanStack Query, React Hook Form, Zod, Recharts, Lucide
- NestJS, Prisma, PostgreSQL
- Swagger, JWT/cookie-ready authentication, RBAC guards
- Docker Compose with PostgreSQL and MinIO
- S3-compatible file storage abstraction

## Start

1. Copy environment variables:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Start PostgreSQL and MinIO:

   ```powershell
   docker compose up -d
   ```

3. Install dependencies:

   ```powershell
   npm install
   npm run db:generate
   npm run db:migrate
   npm run db:seed
   ```

4. Start frontend and API:

   ```powershell
   npm run dev
   ```

- Frontend: `http://localhost:5173`
- API: `http://localhost:3001/api`
- Swagger: `http://localhost:3001/docs`
- MinIO console: `http://localhost:9001`

## Seed development accounts

- Admin: `admin@tezu.ac.in` / `Admin@123`
- Faculty: `faculty1@tezu.ac.in` / `Faculty@123`
- Verified demo student: `student@tezu.ac.in` / `Student@123`

The demo student can create a group in the seeded B.Tech 2026 allocation cycle. These are development-only credentials; change or remove them before any non-development deployment. Student password login is for local testing; production student sign-in requires Google OAuth configuration.

## Workflow configuration

- Configure `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID` with the same Google OAuth Web client ID. Add the frontend origin (for local development, `http://localhost:5173`) to its authorized JavaScript origins. `GOOGLE_ALLOWED_DOMAIN` defaults to `tezu.ac.in`.
- Set `VITE_API_BASE_URL` to the deployed API base URL (including `/api`) when building the frontend. Production deployments must also set `JWT_SECRET` to a unique random value of at least 32 characters.
- Keep MinIO running with the endpoint, port, access key, secret key and bucket configured in `.env`. Reports are accepted as PDF or Word files up to 20 MB; a submission is not recorded if object storage is unavailable.
- Faculty allocation is manual and limited to the group's latest submitted preferences. There is no automatic or out-of-preference fallback; groups remain unallocated when no preferred faculty member is eligible or has capacity.
- Administrators can reopen preferences before allocation, creating a new version while retaining previous submitted versions. Group membership and submitted preferences are locked until an administrator reopens them.
- Admin faculty invitations generate single-use, seven-day links. No mail transport is configured, so administrators must copy and share the link themselves.

## Admin workspace

- Student records support CSV and `.xlsx` preview, duplicate and eligibility validation, per-row import results, exports, permitted profile edits, and separate account verification actions. Roll numbers, official emails, and verification state are not editable through profile forms.
- Faculty accounts support editing, activation controls, invitation tracking/resend, and per-cycle eligibility and capacity. Deactivation is blocked while active allocations remain.
- Academic sessions and allocation cycles can be edited and activated/deactivated. Registration and allocation still obey their configured date windows; late registration is optional and ends when allocation opens.
- Group registrations include membership-dispute review and group audit history. Preference versions remain visible when preferences are reopened. Manual allocation validates current preferences and faculty capacity.
- Milestones support sequencing, deadlines, individual group deadline overrides with reasons, and active-state management. Cycle monitoring settings control whether submissions and reviews are accepted.
- Reports can be exported as CSV or PDF with programme and date filters. Audit logs support action, entity, and date filtering. Academic defaults and notification categories are persisted in PostgreSQL.
- The admin-management migration is applied by the normal `npm run db:migrate` step. Existing records are preserved; the migration adds dispute decisions and the system-settings table.

## Database

The normalized Prisma schema in `backend/prisma/schema.prisma` includes users, students, faculty, programmes, batches, academic sessions, allocation cycles, cycle capacity, groups, membership disputes, preference versions, allocations, projects, milestones, submissions, feedback, meetings, notifications, audit records, file metadata and invitations.

The API contains health, authentication, dashboard and group endpoints. Sensitive production workflows must run through backend authorization and audited database transactions before deployment.
