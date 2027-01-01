# Comedy Connector — Codex Context

Social platform for local comedy communities (performers, coaches, teams). Deploys free on Netlify; configurable per
city via env vars.

## Codex Instructions

- DO NOT COMMIT unless told specifically to do so

## UX Convention — Action Feedback

Whenever a user takes an action (form submit, approve, reject, delete, etc.), the frontend must show a clear result:
either a success confirmation (toast, redirect to result page, or both) or a descriptive error message. Never silently
succeed or fail.

When possible, redirect to the logical "result" page after an action:

- Editing a team → redirect to the team view page
- Approving/rejecting a request → refresh the approvals page (remove the resolved item)
- Creating something → redirect to the new item's view page

Use `toastStore.success(msg)` / `toastStore.error(msg)` for inline feedback, combined with `await update()` in
`use:enhance` callbacks to refresh page data.

## Commands

```bash
pnpm dev               # local dev server — uses PGLite (no external DB needed)
pnpm dev:netlify       # dev server via Netlify CLI — uses production Neon DB + Identity
pnpm build             # production build
pnpm check             # TypeScript + Svelte type checking (run after changes)
pnpm test              # Vitest (run after changes); pnpm test:watch while developing
pnpm db:setup          # push schema + run all migrations (production Neon DB)
pnpm db:push           # push schema changes only (no migration files)
pnpm db:migrate        # apply SQL migration files only
pnpm db:generate       # generate migration files from schema changes (no DB connection needed)
pnpm db:studio         # Drizzle Studio GUI (production Neon DB)
pnpm db:studio:local   # Drizzle Studio GUI (local PGLite DB at .local-db/)
```

## Agent Environment Notes

- New Codex worktrees may start with a minimal shell where `node`, `npx`, `pnpm`, and `corepack` are not on `PATH`.
  First try the user's NVM installs under `$HOME/.nvm/versions/node`, e.g. choose a current LTS/current install and run
  `PATH="$HOME/.nvm/versions/node/<version>/bin:$PATH" corepack enable`, then run `pnpm`.
- Prefer the repo's declared package manager (`packageManager` in `package.json`) through Corepack. For this repo,
  `pnpm --version` should resolve to `10.30.1`.
- If `node` is needed only for tooling and NVM is unavailable, Codex may have a bundled runtime from
  `load_workspace_dependencies`, but it may not include `pnpm` or `corepack`.
- Networked package operations and audit calls often require explicit permission. If `pnpm audit`, `pnpm update`,
  `pnpm add`, or `pnpm install` fails with DNS/registry errors, rerun the same command with escalated permissions
  instead of working around the package manager.
- Starting `pnpm dev` may require permission to bind to localhost. If `listen EPERM` occurs, rerun with escalation.
  Stop any dev server you started before finishing the turn.
- macOS process inspection commands such as `ps` may be blocked by permissions. Track server sessions started by Codex
  and stop those sessions directly when possible.

**Note on `db:*` commands**: These require `NETLIFY_DATABASE_URL` to be set. Add it to your `.env` file (it's
gitignored). When using `pnpm dev:netlify`, Netlify CLI injects it automatically — but drizzle-kit commands run outside
that context and read from `.env` directly.

**Local Development (no Netlify account needed):**

1. `cp .env.example .env` (leave `NETLIFY_DATABASE_URL` commented out — PGLite is used instead)
2. `pnpm install && pnpm dev`
3. Navigate to `http://localhost:5173/dev-login` to pick a test user
4. PGLite auto-creates `.local-db/` on first request and seeds 3 test users

To run `db:*` commands against the production Neon DB, uncomment and set `NETLIFY_DATABASE_URL` in `.env`.

**⚠️ Production Auth Limitation:**
Netlify Identity authentication does NOT work in local development (the `nf_jwt` cookie is domain-specific). Use
`pnpm dev:netlify` to connect to the production Neon DB with real auth, or deploy previews for full auth testing.

## Tech Stack

- **SvelteKit 2 + Svelte 5 runes** — `$state`, `$derived`, `$effect`, `$bindable`, `untrack()`
- **Tailwind v4 + Skeleton UI v4** — `@skeletonlabs/skeleton` + `@skeletonlabs/skeleton-svelte`
- **Drizzle ORM** on Neon Postgres (prod) or PGLite (local dev)
- **Netlify Identity** — JWT auth; decoded in `hooks.server.ts` → `event.locals.user`
- **Resend** — transactional email (contact form + monthly freshness reminders)
- **netlify-cli** — devDependency, accessed via `pnpm netlify <cmd>` or `pnpm dev:netlify`

## Path Aliases (svelte.config.js)

| Alias         | Resolves to          |
|---------------|----------------------|
| `$lib`        | `src/lib`            |
| `$components` | `src/lib/components` |
| `$server`     | `src/lib/server`     |
| `$stores`     | `src/lib/stores`     |
| `$types`      | `src/lib/types`      |
| `$utils`      | `src/lib/utils`      |
| `$config`     | `src/lib/config`     |

## Key Files

| File                                      | Purpose                                                        |
|-------------------------------------------|----------------------------------------------------------------|
| `src/hooks.server.ts`                     | Auth: PGLite dev_session cookie (local) or `nf_jwt` JWT (prod) |
| `src/lib/server/db/index.ts`              | Drizzle client — PGLite locally, Neon in production            |
| `src/lib/server/db/local.ts`              | PGLite initialization + migration runner                       |
| `src/lib/server/db/seed.ts`               | 3 local dev test users (performer, coach, new user)            |
| `src/lib/server/db/schema/`               | One file per entity + `relations.ts`                           |
| `src/lib/server/search.ts`                | Full-text search with cursor pagination                        |
| `src/lib/server/email.ts`                 | Resend helpers                                                 |
| `src/lib/server/teams.ts`                 | Stub team creation + claim flow                                |
| `src/lib/server/permissions.ts`           | Who can edit a team, or the tags on a team or profile          |
| `src/lib/server/deletions.ts`             | Permanent deletes for teams, profiles and accounts             |
| `src/lib/config/city.ts`                  | City name, domain, resource links (uses `$env/dynamic/public`) |
| `netlify/functions/identity-signup.ts`    | Creates DB user on Netlify Identity signup                     |
| `netlify/functions/freshness-reminder.ts` | Monthly email cron (1st of month, 9am EST)                     |
| `src/routes/dev-login/`                   | Local-only auth page — redirects to `/` in production          |

## Svelte 5 Patterns & Gotchas

- **Props derived from other props**: use `$derived`, not `const`
- **State initialized from prop (one-time snapshot)**: `let x = $state(untrack(() => prop))`
- **Skip first `$effect` run** (avoid re-fetching SSR data on hydration): use a plain `let isInitialRender = true` flag
- **Dynamic Tailwind classes**: ternary literals only — `x ? 'class-a' : 'class-b'` (no string interpolation)
- **Modal backdrops**: `<button class="fixed inset-0 ..." onclick={close}>` — NOT a `<div>` (avoids a11y warning)
- **Toast store**: `toastStore.success(msg)` / `toastStore.error(msg)` — NOT `.add({message, type})`
- **Services**: Abstract 3rd party integrations in `src/lib/services/`. Use these services to centralize logic like initialization and fallback behavior (e.g., logging to console if an API key is missing).
- **`import type` from `$server/*`** is safe in `.svelte` components (TypeScript erases types)
- **Env vars (server)**: use `$env/dynamic/private` (not static) in server modules
- **Netlify function imports**: use relative `.js` paths, e.g. `../../src/lib/server/db/schema/foo.js`

## Tests

- Vitest, in `*.test.ts` files next to the code. Don't start a test file name with `+`; SvelteKit reserves it for routes.
- `src/tests/setup.ts` replaces `$server/db` with an in-process Postgres (PGlite) that has the real migrations applied,
  and mocks the email service. No test needs staging or `.env` values.
- `src/tests/fixtures.ts` has helpers for users, teams and members.

## Permissions

A page's `load` guard does not protect its form actions or API routes. Check again in every action, using
`canEditTeam` / `canEditTaggedEntity` from `$server/permissions`.

## Deletes

Deletes are permanent, and go through `src/lib/server/deletions.ts`. They follow one pattern: a `DangerZone` link, a
`DeleteReview` page listing what will go, then a red button.

- `entity_tags`, `reactions` and `contact_messages` refer to teams and profiles by a bare id with no foreign key, so
  deletions must remove those rows explicitly. Do the same for any new table that works that way.
- Inside `db.transaction`, only use `tx`. The pool has one connection, so a query on `db` would deadlock.
- An account's Supabase Auth login is deleted last, inside the transaction, so that a failure rolls everything back.
- Deleting an account keeps the person's name on team rosters as plain text.

## Database Notes

- Schema-first with Drizzle — edit schema files, then `pnpm db:push` (prod Neon, via `netlify env:run`) or server
  auto-applies locally
- **Migrations**: When adding drizzle migrations, ALWAYS update the schema first, then run `pnpm db:generate` to
  create the migration files. NEVER add migration SQL files directly to `src/lib/server/db/migrations/`.
- Migrations location: `src/lib/server/db/migrations/` — `0000_initial_schema.sql` (tables) + `0001_add_fulltext_search.sql` (
  FTS)
- PGLite local DB auto-applies migrations on first server request (idempotent via `__drizzle_migrations` table)
- FTS: `tsvector` generated columns + GIN indexes on `personal_profiles`, `teams`, `coach_profiles`
- Team stub/claim lifecycle: `status = 'stub'` → performer references unknown team → any user can claim →
  `status = 'active'`
- Approval flow: team adds member/coach → `approval_status = 'pending'` → target user approves/rejects

## Env Vars

| Variable                | Scope  | Notes                                                                                                                                                                            |
|-------------------------|--------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `NETLIFY_DATABASE_URL`  | Server | Add to `.env` to use Neon DB (for `db:*` commands). If unset, PGLite is used. Netlify CLI also injects it automatically during `dev:netlify`. Set in Netlify dashboard for prod. |
| `RESEND_API_KEY`        | Server | Resend dashboard — not needed for local dev                                                                                                                                      |
| `FEEDBACK_EMAIL`        | Server | Destination address for `/feedback` form submissions                                                                                                                             |
| `PUBLIC_CITY_NAME`      | Public | Defaults to `Pittsburgh`                                                                                                                                                         |
| `PUBLIC_CITY_DOMAIN`    | Public | Defaults to `pittsburgh.comedyconnector.app`                                                                                                                                     |
| `PUBLIC_SITE_URL`       | Public | Full URL for email links                                                                                                                                                         |
| `PUBLIC_DEPLOY_CONTEXT` | Public | Set per-context in `netlify.toml` — drives the EnvironmentBanner                                                                                                                 |

## Local Dev Auth

`IS_LOCAL` = `!NETLIFY_DATABASE_URL && NODE_ENV !== 'production'` (both guards required).

When `IS_LOCAL`:

- `hooks.server.ts` reads `dev_session` cookie instead of Netlify JWT
- `/dev-login` page (auto-redirects to `/` in production) lets you pick one of 3 seeded test users
- Test users: `performer@dev.local`, `coach@dev.local`, `newuser@dev.local`
- `.local-db/` is gitignored — each developer's local data is private
