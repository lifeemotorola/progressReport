# Progress report portal

The portal uses an Express/Node.js backend, **Cloudflare D1 (SQLite)** for students, settings, and activity logs, **Cloudflare R2** for uploaded files, and Firebase Authentication. The Cloudflare Worker runs the Express app in a **Cloudflare Container** and also handles D1 queries and R2 file routes on one origin.

> **Do not deploy this portal publicly with real student records yet.** The student lookup still returns a report using only the student ID; the name check happens in the browser, not on the server. Upload and file-download endpoints also lack authentication. These and other authorization and dependency issues need a security review and fixes before production use. `npm audit` may report vulnerabilities. This migration is a starting point, not a security certification.

## What changed

- MongoDB, Mongoose, and GridFS are no longer used by the application.
- `migrations/0001_init.sql` creates the D1 tables and indexes.
- `database.js` contains parameterized D1 repositories. The Express container sends queries to the Worker's authenticated `/__internal/d1/*` endpoints; the Worker executes them with the `DB` D1 binding.
- `cloudflare/worker.js` handles `/api/upload` and `/api/files/:filename` with the `UPLOADS` R2 binding. Files are limited to 16 MB.
- Firebase Authentication and the existing frontend API routes remain in place.

D1 does not automatically import an existing MongoDB database, and the JSON backup endpoint does not include GridFS file contents. Back up the old application before switching, then use the restore instructions below and migrate existing files separately.

## Create the Cloudflare resources

Install dependencies and authenticate Wrangler:

```sh
npm install --legacy-peer-deps
npx wrangler login
```

Create the D1 database. Wrangler will print a `database_id` and may offer to update `wrangler.jsonc`:

```sh
npx wrangler d1 create progressreport --binding DB --update-config
```

If it does not update the configuration, replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc` with the printed ID. Keep the binding name `DB` and the migrations directory `migrations`.

Create the R2 bucket used for attachments:

```sh
npx wrangler r2 bucket create progressreport-uploads
```

Apply the schema to a local database and then to the remote database:

```sh
npm run db:migrate:local
npm run db:migrate:remote
```

You can inspect or populate the remote database with Wrangler, for example:

```sh
npx wrangler d1 execute progressreport --remote --command="SELECT count(*) FROM students"
```

## Firebase and email

1. Create or recover a Firebase project and register its web app. Enable **Authentication → Sign-in method → Email/Password**.
2. Copy the web app configuration into the `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, and `FIREBASE_APP_ID` Worker settings. These values are served publicly by `/api/config/firebase`; they are not secrets.
3. Add the Worker/custom domain to Firebase Authentication's authorized domains.
4. In Firebase project settings → Service accounts, generate a private key. Its complete JSON is `FIREBASE_SERVICE_ACCOUNT`; keep it secret. Use a dedicated least-privilege service account and rotate any exposed key.
5. Create verified instructor accounts and set `SUPER_ADMIN_EMAILS` to a comma-separated list of verified administrator emails. There are no default super-admins.
6. Optional: set `EMAIL_USER` and `EMAIL_PASS` to a Gmail account and app password for password-reset and backup emails. Do not use a regular Gmail password.

## Configure the Worker and container

Set the following values in Cloudflare Worker settings, or with `npx wrangler secret put NAME` / the dashboard. Never put real secrets in source files, `wrangler.jsonc`, or shell history.

| Name | Purpose |
| --- | --- |
| `D1_PROXY_URL` | Public URL of this Worker, including its custom domain if used. The container uses it to reach the protected D1 endpoints. |
| `D1_PROXY_SECRET` | Long random shared secret required by the container's D1 proxy requests. Keep it secret. |
| `FIREBASE_SERVICE_ACCOUNT` | Complete Firebase service-account JSON (secret). |
| `SUPER_ADMIN_EMAILS` | Comma-separated verified administrator emails. |
| `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID` | Firebase web app configuration. |
| `EMAIL_USER`, `EMAIL_PASS` | Optional Gmail account and app password. |

`D1_PROXY_URL` and `D1_PROXY_SECRET` are forwarded to the container by `ReportContainer`. The internal D1 endpoints require the shared secret; do not expose that secret to frontend code. If you use a custom domain, set `D1_PROXY_URL` to that same public Worker origin.

On the first deployment, the Worker URL may not be known yet. Use the planned custom domain, or deploy once, copy the generated `https://<worker>.<account-subdomain>.workers.dev` URL into `D1_PROXY_URL`, and redeploy/restart the container so it receives the value. After changing any container-forwarded setting, restart/redeploy the container.

## Deploy to Cloudflare

Cloudflare Containers require an eligible Workers plan and can incur charges; review Cloudflare's current pricing. This configuration has not been deployed to a live Cloudflare account by this repository change.

### Deploy using Cloudflare Workers Builds

Connect the repository to the `progressreport` Worker. In **Settings → Build**, set:

- Build command: leave blank
- Deploy command: `npx wrangler deploy`
- Root directory: the repository root.
- Git branch: the branch containing the D1 migration changes.

`wrangler.jsonc` now contains a Wrangler `build.command` that runs `npm run prepare:container`. Workers Builds does not use that setting as its CI build command, but the deploy command triggers it before building the container image. Leaving the dashboard build command blank avoids running the preparation twice.

Workers Builds only builds commits that have been pushed to the Git branch selected in its settings. Commit and push the migration changes to that branch (or merge them into its production branch) before retrying; uncommitted local changes are not included in the build.

The committed `.npmrc` enables the legacy peer-dependency resolution used to create the lockfile. The preparation step installs production dependencies into the ignored `.container-deps` staging directory on Cloudflare's Linux x64 build host. `.node-version` selects Node 22 to match the Docker image. If `NODE_VERSION` is set in build variables, remove it or set it to `22`.

### Deploy locally instead

On Linux x64 with Node.js 22, a running Docker daemon, and access to your Cloudflare account:

```sh
npm install --legacy-peer-deps
npx wrangler login
npx wrangler deploy
```

Wrangler runs the container-preparation step automatically. You can also run `npm run prepare:container` manually before a Docker build. A macOS, Windows, or ARM host should use Cloudflare Workers Builds or prepare the build in a matching Linux x64 environment.

After deployment, open the Worker URL, authorize it in Firebase, and test verified instructor login, saving/viewing a test student, file upload/download, backup, and email. The container sleeps after inactivity. **The in-process Sunday email backup is not reliable in a sleeping container**; arrange and test an independent D1/R2 backup solution before storing real data.

## Local development

Copy `.env.example` to `.env` and fill it in privately. For `FIREBASE_SERVICE_ACCOUNT`, use compact JSON in a quoted dotenv value, or put a service-account file named `serviceAccountKey.json` in the repository root for local development only. Both are ignored by Git and excluded from the Docker image.

The Express process needs a reachable D1 proxy. For a local Worker, apply the local migration and start Wrangler, then set the following in `.env` for Express:

```dotenv
D1_PROXY_URL=http://localhost:8787
D1_PROXY_SECRET=replace-with-a-long-random-local-secret
```

Also put `D1_PROXY_SECRET` (and `D1_PROXY_URL` if the local container needs it) in `.dev.vars` for Wrangler. `.dev.vars` is gitignored; do not commit either file with real values.

Start the Worker and Express server in separate terminals:

```sh
npm run db:migrate:local
npx wrangler dev --local
```

```sh
npm start
```

The included container configuration can require Docker for `wrangler dev`; if you only need to test Express locally, point `D1_PROXY_URL` at a reachable deployed Worker instead. Visit `http://localhost:3000`. Never serve the repository root as a static directory: it may contain secrets.

## Migrating old records and files

1. While the old MongoDB application is still running, download a super-admin JSON backup and keep it private. Also export GridFS attachments separately; the JSON backup does not contain file bytes.
2. Deploy the D1/R2 configuration and apply the remote migration.
3. As a super admin, use **Restore** with the old JSON backup. The restore route accepts the existing student/settings backup shape and upserts records into D1. It intentionally does not overwrite activity-log history.
4. Migrate existing GridFS objects to the R2 bucket and verify old `/api/files/:filename` links. New uploads use newly generated R2 keys.
5. Test a backup/restore cycle with test data before importing real records. Keep the old database unchanged until the import has been verified.

## Tests

```sh
npm test
node --check server.js
node --check database.js
node --check cloudflare/worker.js
```
