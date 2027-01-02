# Progress report portal

The portal uses an Express API running inside a Cloudflare Worker, **Cloudflare D1 (SQLite)** for students, settings, and activity logs, **Cloudflare R2** for uploaded files, and Firebase Authentication. No Cloudflare Container or Workers Paid upgrade is required by this configuration.

> **Do not deploy this portal publicly with real student records yet.** The student lookup still returns a report using only the student ID; the name check happens in the browser, not on the server. Upload and file-download endpoints also lack authentication. These and other authorization and dependency issues need a security review and fixes before production use. `npm audit` may report vulnerabilities. This migration is a starting point, not a security certification.

## Architecture

- `cloudflare/worker.js` is the Worker entry point. It handles the protected local D1 proxy endpoints and R2 upload/download routes, routes API requests to Express through the Node HTTP integration, and serves static files through the `ASSETS` binding.
- `app.js` contains the Express routes and accepts injected environment, database, authentication, and mail adapters. The Worker disables Node static file serving; local Node serves the dedicated `worker-public/` directory instead.
- `database.js` uses the direct `DB` D1 binding in the Worker. Local Express uses the authenticated `/__internal/d1/*` HTTP proxy when `D1_PROXY_URL` and `D1_PROXY_SECRET` are configured.
- `firebase-auth.js` lazily initializes Firebase Admin on the first authentication operation. Missing or invalid credentials fail closed instead of preventing the Worker from starting.
- `mailer.js` uses Nodemailer/Gmail for local Node. Workers require an HTTP email provider through `EMAIL_API_URL`; SMTP is not constructed in the Worker.
- `notifications.js` builds and delivers best-effort parent/guardian emails through the injected mailer. Contact lookup or provider failures are counted without undoing the underlying school update.
- `backup.js` implements the weekly backup email. The Worker scheduled handler runs it on `0 0 * * SUN` (Sunday at 00:00 UTC). Local Node uses `0 0 * * 0`, where weekday `0` also means Sunday.
- `worker-public/` is the only static-assets directory uploaded by Wrangler. It contains the frontend files used by both local Express and the Worker. The older `public/` directory is not used by this Worker configuration and its copies can differ from the root frontend files. When you edit a root frontend file, also update its `worker-public/` copy.

## Classroom attendance and announcements

Migration `migrations/0002_attendance_announcements.sql` adds:

- `attendance`: one record per student and calendar date, with `present`, `absent`, `late`, or `excused` status, an optional note, and the staff member who marked it. Saving the same student/date updates that record.
- `announcements`: class-group updates with an optional class name. A blank class name targets the whole instructor group; a named class targets only students whose `className` matches case-insensitively.

Instructors can read and mark attendance only for their own students and manage announcements only for their own group. Superadmins can manage attendance and announcements across groups. Student deletion retains the existing student-management behavior and cascades attendance records. Permanent instructor deletion still leaves student records in D1 for a separate superadmin transfer.

The instructor and superadmin dashboards include a **Classroom & Notifications** manager. The student report includes a read-only attendance summary/history and matching class announcements. The existing student portal still uses a name and student ID rather than student accounts; the new portal endpoint verifies both values on the server before returning classroom data. This does not resolve the older public student-lookup security warning above.

The main API routes are `GET /api/attendance`, `PUT /api/attendance/:studentId`, `GET|POST /api/announcements`, and `PUT|DELETE /api/announcements/:id`. The student portal uses `POST /api/student/portal` with `{ "id": "...", "name": "..." }`.

## Parent/guardian email notifications

Migration `migrations/0003_parent_guardian_notifications.sql` adds staff-managed `parent_guardians` contacts. Each contact belongs to one student and has a name, normalized email address, and optional relationship. The table enforces one contact per student/email pair and cascades when its student is deleted.

Instructors can add, edit, list, and delete contacts only for their own students; superadmins can manage contacts across students. The staff classroom manager exposes these controls beside the attendance and announcement tools. There are no parent accounts or parent login routes, and contact details are not included in the student portal response.

The existing mailer sends best-effort emails for:

- actual attendance changes (including note changes);
- announcement creation and editing, targeting the matching instructor group and class, with duplicate recipient addresses suppressed;
- grade and report-card field changes, without changing archive, promotion, transfer, or instructor grade-permission rules.

API responses include a `notifications` result with `sent`, `failed`, and `triggered` counts. A provider failure does not roll back the attendance, announcement, or student update. Contact routes are `GET|POST /api/students/:studentId/guardians` and `PUT|DELETE /api/guardians/:id`.

Apply the new migration locally before testing these features, and apply it to the remote D1 database only when you are ready to deploy:

```cmd
npm run db:migrate:local
# Only with explicit approval and a planned deployment:
npm run db:migrate:remote
```

## Create or confirm the Cloudflare resources

The existing D1 database is `progressreport`, and the existing R2 bucket is `progressreport-uploads`. The bindings in `wrangler.jsonc` are `DB`, `UPLOADS`, and `ASSETS`.

Cloudflare Workers Builds preview deployments (`npx wrangler preview`, e.g. for pull requests) require a `previews` block in `wrangler.jsonc`. It is currently empty: previews do not inherit production bindings, so a preview serves the static pages and its data routes return 503 ("binding is not configured") rather than reading or writing real student records. For a preview with working data, create staging resources (a `progressreport-preview` D1 database — apply `migrations/` to it — and a `progressreport-uploads-preview` R2 bucket) and declare them under `previews.d1_databases` / `previews.r2_buckets` with the same `DB`/`UPLOADS` binding names. Never point `previews` at the production database or bucket.

Apply the schema to a local database first:

```cmd
npm run db:migrate:local
```

Apply it to the remote database only when you are ready:

```cmd
npm run db:migrate:remote
```

You can inspect the remote student count with one command:

```cmd
npx wrangler d1 execute progressreport --remote --command="SELECT count(*) FROM students"
```

## Firebase and email configuration

Set these values in Cloudflare Worker settings, or with `npx wrangler secret put NAME` for secrets. Never put real secrets in source files, `wrangler.jsonc`, `.env.example`, or shell history.

| Name | Purpose |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT` | Complete Firebase service-account JSON (secret), used for Admin token/user operations. |
| `SUPER_ADMIN_EMAILS` | Comma-separated verified administrator emails. At least one recipient is required for scheduled backups. |
| `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID` | Firebase web app configuration served publicly by `/api/config/firebase`; these are not secrets. |
| `EMAIL_API_URL` | HTTP email-provider endpoint required for password-reset, parent/guardian notification, and backup email in the Worker. |
| `EMAIL_API_KEY` | Optional bearer token for that HTTP email provider. |
| `EMAIL_FROM` | Optional sender address; otherwise `EMAIL_USER` is used as a fallback. |
| `EMAIL_USER`, `EMAIL_PASS` | Local Node Gmail account and app password. Do not use a regular Gmail password. |

The HTTP email provider must accept a `POST` with JSON containing `from`, `to`, `subject`, `text`, `html`, and `attachments`. Attachments have `filename` and `content` fields. If `EMAIL_API_URL` is absent, Worker email operations reject with a configuration error; they do not silently fall back to SMTP.

For local Node, copy `.env.example` to `.env` and fill in the values privately. For `FIREBASE_SERVICE_ACCOUNT`, use compact JSON in a quoted dotenv value, or put a service-account file named `serviceAccountKey.json` in the repository root for local development only. Both are ignored by Git.

Local Express also uses the protected Worker proxy for D1 and R2 requests:

```dotenv
D1_PROXY_URL=http://localhost:8787
D1_PROXY_SECRET=replace-with-a-long-random-local-secret
```

Put the same local secret in `.dev.vars` for Wrangler. `.dev.vars` and `.env` are gitignored; do not commit either file with real values. These proxy settings are not needed for direct D1/R2 access inside the deployed Worker.

## Firebase, email, and scheduled-job validation limits

The local Worker preview verifies startup, Express routing, direct D1 queries, R2 upload/download, and the missing-credential failure paths. A temporary dummy service-account probe also confirmed Firebase Admin initialization and invalid-JWT rejection inside Workers. The scheduled handler was exercised against a local mock HTTP email provider, including its attachment and `SYSTEM_BACKUP` log entry. These checks do **not** prove that a real Firebase ID token, Firebase user-management operation, or real email was accepted by Google or an email provider; real credentials are not present in this workspace.

Before using real data, test a verified instructor login, an invalid token, administrator user operations, password-reset email, and a manual scheduled backup with the configured provider. Firebase Admin is initialized lazily specifically to avoid Workers global-scope initialization failures. If your deployed runtime rejects an Admin SDK operation, configure the equivalent Firebase/Google REST adapter rather than disabling token verification.

The cron trigger is configured in `wrangler.jsonc`. Local `wrangler dev` does not automatically trigger scheduled Workers. With a local preview running, the manual trigger is:

```cmd
curl http://127.0.0.1:8787/cdn-cgi/local/scheduled
```

A missing recipient or email-provider configuration is reported as a failed scheduled event. A successful email delivery still requires a real provider and recipient test.

## Validate and deploy

Run these commands one at a time and inspect each result before continuing. From the project directory in Command Prompt:

Install dependencies:

```cmd
npm install --legacy-peer-deps
```

Run the unit tests:

```cmd
npm test
```

Check the Worker bundle without deploying:

```cmd
npx wrangler deploy --dry-run
```

Only after the tests and dry-run pass, and only with your explicit deployment approval:

```cmd
npx wrangler deploy
```

`keep_vars` preserves dashboard variables during deployment. Secrets still need to be stored with Wrangler or the dashboard. No Container image is built or rolled out.

## Local development

Start the Worker in one terminal:

```cmd
npx wrangler dev --local
```

Start local Express in another terminal:

```cmd
npm start
```

Visit `http://localhost:3000`. Local Express serves `worker-public/`; do not serve the repository root as a static directory because it may contain secrets. The Worker and Express server can run together for local D1/R2 proxy testing.

## Migrating old records and files

Existing MongoDB/Mongoose/GridFS data still requires an explicit migration decision. D1 does not automatically import MongoDB, and the JSON backup endpoint does not include GridFS file contents.

1. While the old application is still running, download a super-admin JSON backup and keep it private. Export GridFS attachments separately.
2. Back up the old database and decide whether to import records, retain the old system, or replace it. Do not switch production traffic until the import is verified.
3. Apply the D1 migration and use the restore route with the old backup shape. The restore route accepts the existing student/settings data shape and upserts records into D1; it intentionally leaves activity-log history untouched.
4. Migrate existing GridFS objects to R2 and verify old `/api/files/:filename` links. New uploads use newly generated R2 keys.
5. Test a backup/restore cycle with test data before importing real records. Keep the old database unchanged until the import has been verified.

## Printing a report card (full A4 PDF)

The student portal's **Print / Save as PDF** button and the instructor dashboard's print button both produce a single full-page A4 portrait sheet (210 mm × 297 mm) holding the school letterhead, student details, grades table, principal's remarks, and signature lines. To download it, open the print dialog and choose **Save as PDF** with paper size **A4**, margins **Default**, and **Background graphics** enabled so the colours print. The layout is defined by the `@page` print stylesheet in `student.html` and the self-contained sheet styles generated by `printStudentReport` in `admin.html` (with copies in `worker-public/`); keep the two copies in sync when editing.

## Tests and checks

Run each check separately:

```cmd
npm test
```

```cmd
node --check app.js
```

```cmd
node --check server.js
```

```cmd
node --check database.js
```

```cmd
node --check cloudflare/worker.js
```

```cmd
npx wrangler deploy --dry-run
```
