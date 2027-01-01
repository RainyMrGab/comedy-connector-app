# Plan: Enable Deletes (Issue #51)

Status: **approved by Brian, 2027-01-01.** Source prompt: `.claude/prompts/0051-enable-deletes.md`

## What users get

| Delete | Who can do it | Starts from | Review page | Ends at |
|---|---|---|---|---|
| Team | Team owner (`teams.created_by_user_id`) | Team edit page | `/teams/[slug]/delete` | `/teams` |
| Performer profile | The profile's own user | Performer edit page | `/profile/performer/delete` | `/profile` |
| Coach profile | The profile's own user | Coach edit page | `/profile/coach/delete` | `/profile` |
| Account | The signed-in user | `/profile/edit`, with a link from `/profile` | `/account/delete` | `/`, signed out |

Every delete follows the same three steps:

1. **Select.** A red-bordered "Danger zone" at the bottom of the page links to the review page. Team members who are not the owner do not see it.
2. **Review.** The page says "This can't be undone" and lists the actual data that will go, with names and counts. For accounts, each owned team needs a choice: a new owner, or delete the team.
3. **Delete.** A red button on the review page performs the delete. Nothing has to be typed. (Decided by Brian, 2027-01-01.) Success shows a toast and redirects. Failure shows an error and deletes nothing.

The existing one-click "Remove performer/coach profile" buttons have no confirmation or feedback. This flow replaces them.

## Decisions

Brian settled all of these except 6, which is an assumption to check in review.

1. **Deleted person on team rosters: keep their name as plain text. (Decided by Brian, 2027-01-01.)** Approved entries, current and alumni, stay with the name unlinked. Before the profile is deleted, its current name is copied onto each entry, because entries added by search store no name and would show "Unknown". The invitation email and token on those entries are cleared. Pending and rejected entries are removed, since the person never accepted them. The account review page says which teams will still show the name.
2. **Permission gap in team editing: fix it as the very first commit, with test coverage. (Decided by Brian, 2027-01-01.)** The edit page checks that you are the owner or an approved member, but its actions only check that you are signed in. All nine actions get the same check as the page.
3. **Who can become owner: current members only. (Decided by Brian, 2027-01-01.)** Current, approved members who have an account. Name-only, pending, rejected and alumni entries are excluded, as are coaches who are not members. With nobody eligible, the only choice is to delete the team.
4. **Does the new owner have to accept? No. (Decided by Brian, 2027-01-01.)** The transfer is immediate, and they get an email. A standalone "transfer ownership" option is out of scope. If the departing user was the team's primary contact, the new owner becomes that too.
5. **Performer or coach profile deleted: keep the team role, show the name only. (Decided by Brian, 2027-01-01.)** On team pages, members link to their performer profile and coaches link to their coach profile. Without the matching profile, the entry shows just the name.
   - This is worked out when the page loads. The roster entry still belongs to the account, so the person keeps edit access to their teams, and the link returns if they recreate the profile. No migration is needed.
   - It also applies to people who never had the matching profile, such as a team creator with only a basic profile.
   - `/performers/[slug]` returns a 404 without a performer profile, as `/coaches/[slug]` already does. Today it stays public with the person's name, photo, bio and teams.
   - Side effect: the "make admin" button lives on those two pages, so a person with neither profile can no longer be promoted in the app.
6. **Can admins delete other people's teams or accounts?** No. This issue covers owners only.
7. **Who gets emailed? New owners, and the remaining members of a deleted team. (Decided by Brian, 2027-01-01.)**
   - A new owner gets an email saying the team is now theirs, with a link.
   - When a team is deleted, directly or as part of an account delete, its current approved members and coaches with accounts get the full content of the team's profile: name, description, form, photo, video link, status flags, "looking for", tags, primary contact's name, and the member, alumni and coach lists with dates. The person deleting, alumni, and pending or rejected invitees are not emailed.
   - The email only holds what the public team page showed, so no email addresses or pending invitations. Each person gets their own message, sent one at a time to stay under Resend's rate limit, so recipients don't see each other's addresses.
   - An uploaded team photo is attached, because its file is removed with the team. A photo hosted elsewhere is linked.
   - These always send. There is no opt-out setting, because this is the members' only copy.
   - Content is captured before the delete and sent after it commits, so nobody is told about a delete that failed. If a send fails, the team stays deleted and the success message says how many people could not be emailed.
   - The review page tells the owner how many people will be emailed.
8. **Adding tags has the same permission gap: fix it in the first commit. (Decided by Brian, 2027-01-01.)** `POST /api/tags/entity` lets any signed-in user tag any team or profile. Adding will follow the rule that removing already does: the profile's own user, the team's owner or approved members, or an admin.

## What each delete removes

Tags, reactions and contact messages refer to teams and profiles by a bare id with no foreign key. The database will not clean them up, so the code must.

| Data | Team | Performer / coach profile | Account |
|---|---|---|---|
| The record itself | Yes | Yes | User, personal, performer and coach profiles, Supabase Auth login |
| Roster entries | All for the team | Kept | Approved entries kept as a plain-text name. Pending and rejected entries, and open invitations to their login or contact email, removed |
| Tag assignments | Yes | Yes | For every deleted profile and team |
| Reactions received | Yes | Yes | For every deleted profile and team |
| Reactions given | n/a | n/a | Yes (cascade) |
| Contact messages received | Yes | Kept, addressed to the person | Yes |
| Contact messages sent | n/a | n/a | Yes (cascade) |
| Shared tag definitions | Kept | Kept | Kept, with the "suggested by" link cleared |
| Uploaded images | See below | See below | See below |

**Images.** Uploads live in `user-media/<userId>/`. After a successful delete, remove the files that nothing else references. Only files in the acting user's own folder are eligible, because image URLs are editable text and could point at someone else's upload. A photo still used by a transferred team stays. A storage failure is logged and does not undo the delete.

## How it works

- New `src/lib/server/deletions.ts` holds all the logic: `getTeamDeletionSummary`, `deleteTeam`, `deletePerformerProfile`, `deleteCoachProfile`, `getAccountDeletionSummary`, `deleteAccount`. Routes only check sign-in, parse the form and respond.
- **Each delete is one database transaction.** It rechecks ownership inside the transaction with the team rows locked.
- **Account team choices are revalidated on submit.** If the owned teams changed since the review page loaded, or a chosen owner is no longer eligible, the delete stops and asks the user to review again.
- **Auth login is deleted last, inside the transaction,** using the service role client. If Supabase refuses, the database rolls back and the account stays intact. Deleting the login first could strand a person with data they cannot reach. Deleting it after the commit could leave a login with no app user.
- Session cookies are cleared afterwards with a local sign-out.
- **No schema change or migration,** so there is no manual SQL step for production.
- Shared UI: `DangerZone.svelte`, and `DeleteReview.svelte` for the warning, data list and red button. For accounts, the button stays disabled until every owned team has a choice, and the server checks that too.

## Tests

The repo has no test runner. Add **Vitest** with **PGlite**, an in-process Postgres, so deletes run against real foreign keys with no staging dependency. I checked that the migrations in the Drizzle journal apply cleanly to PGlite. The Supabase Auth, storage and email clients are faked.

Browser pass, using the seeded Muppets:

- Kermit (owns two teams) transfers one and deletes the other, then deletes his account.
- Remaining members of the deleted team get an email with its full profile, and the new owner gets theirs.
- A non-owner gets a 403 from the team delete URL.
- An account delete with a team choice missing is blocked.
- Performer and coach deletes, and a login with no profile.
- A deleted user is signed out and can sign up again with the same email.
- After a performer or coach profile is deleted, the team page shows the name only, the old page is a 404, and the person can still edit the team.
- A deleted member still appears by name, unlinked, on a team they belonged to.
- Mobile width check of both review pages.

Reseed staging afterwards.

## Commits

Each one is written test first, and committed once its tests and `pnpm check` pass.

1. `fix(auth): require edit rights for team and tag changes`, with the Vitest and PGlite setup its tests need
2. `fix(teams): link roster entries only to matching performer or coach profiles`, including the performer page 404 (decision 5)
3. `feat(teams): add team deletion service`
4. `feat(teams): add danger zone and team delete flow`
5. `feat(profile): add performer and coach profile delete flows`
6. `feat(account): add account deletion service with ownership transfer`
7. `feat(account): add account delete flow`
8. `feat(email): email new owners, and send deleted teams' members the team profile`
9. `feat: clean up uploaded images after deletes`
10. `docs: document deletes`, covering CLAUDE.md, the privacy page (which now says to ask for deletion through GitHub or feedback, and must say that names stay on team rosters) and robots.txt

Then a draft PR referencing #51, once the browser pass succeeds on staging.

## Risks

- **Staging may be unavailable.** A Supabase email from 2026-11-24 said the project was paused and close to being frozen. Its current state is unconfirmed. If it is gone, the fallback is a local Supabase stack, and the PR will say staging was not tested.
- **Hard deletes are permanent.** Recovery would need a database backup.
- **Small failure window.** If the Auth login is deleted but the database commit then fails, the data survives without a login. Signing up again with the same email reconnects it, through the existing auth trigger.
