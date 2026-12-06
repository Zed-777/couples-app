# Security fixes (branch `security/fixes-2026-12-06`) — what you need to do

The code changes on this branch are done and tested. Three things can only be done by you,
in the Supabase dashboard and on GitHub. **Do them in this order.**

What changed in the code:
- Stored XSS through event colours (audit #2): only `#RRGGBB` colours reach `style` attributes and CSS variables.
- `/api/env` (audit #5): `Cache-Control: no-store`; refuses service-role / `sb_secret_` keys.
- Owner sign-in + owner-only database access (audit #1).

This app shares a Supabase project with diet-tracker. Use one owner account for both apps (the same User UID goes into both migrations), or better, move each app to its own project first (see the end of this file).

## Step 1 — Create your owner account and turn sign-ups off (Supabase dashboard)

1. Supabase → your project → **Authentication → Sign In / Providers**:
   turn **Allow new users to sign up** OFF and save. Leave **Allow anonymous sign-ins** OFF.
   (Email provider stays enabled — that is what password sign-in uses.)
2. **Authentication → Users → Add user → Create new user**: your email and a strong, unique password.
   Tick **Auto Confirm User**. (Skip this if the account already exists, e.g. from another app on the same project.)
3. Click the new user and copy its **User UID** (looks like `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
   You need it in step 2.
4. Check sign-ups are really off. In a terminal (use the project URL and the anon/publishable key from
   Cloudflare Pages → Settings → Variables; the address uses a reserved domain, so no email is sent):

   ```bash
   curl -s -X POST "https://<project-ref>.supabase.co/auth/v1/signup" \
     -H "apikey: <anon or publishable key>" -H "Content-Type: application/json" \
     -d '{"email":"signup-check@example.invalid","password":"Signup-check-only-123"}'
   ```

   Expected: `"error_code":"signup_disabled"` ("Signups not allowed for this instance").
   Anything else means sign-ups are still ON: fix 1., then delete `signup-check@example.invalid`
   under Authentication → Users if it was created.

*If you skip step 1:* the migration in step 2 stops with "Owner UUID … does not exist". If sign-ups are
left ON, anyone can create an account with the public key. They would not see your data (row-level
security), but they could fill the table with their own rows.

## Step 2 — Run the database migration (Supabase SQL Editor)

1. Back up first: **Table Editor → `couple_data` → Export → CSV** (keep the file private, outside the repo).
2. **SQL Editor → New query**, paste the whole file `supabase/migrations/20261206000000_owner_only_couple_data.sql` from this branch.
3. Near the top, replace `00000000-0000-0000-0000-000000000000` with your User UID from step 1.
4. Run it. Expected: `Success. No rows returned`. It runs as one transaction: if any check fails,
   nothing is changed and the error says why. Do not run it twice (it refuses).

   What it does: adds `owner_id` (default `auth.uid()`), gives all existing rows to you, changes the
   primary key from `id` to `(owner_id, id)` so the app's fixed ids like `profile` keep working,
   drops every old policy (including "allow all"), revokes all access from `anon`, and adds
   owner-only policies.
5. Check that the public key alone can no longer read the table:

   ```bash
   curl -s "https://<project-ref>.supabase.co/rest/v1/couple_data?select=id" -H "apikey: <anon or publishable key>"
   ```

   Expected: an error such as `permission denied for table couple_data` — not a list of rows.

*Between step 2 and step 3* the live site (old version, no sign-in) cannot load your data and shows a
connection error. That is expected and safe; do step 3 straight away.
*If you skip step 2:* the new version asks for a password, but the table is still open to anyone
who has the public key — the sign-in alone does not protect the data.

## Step 3 — Merge and deploy

1. On GitHub, open a pull request from `security/fixes-2026-12-06` into `main`, check the diff, and merge it.
   Cloudflare Pages deploys `main` automatically.
2. In Cloudflare Pages → Settings → Variables, `SUPABASE_KEY` must be the **anon / publishable** key.
   `/api/env` now refuses a service-role or `sb_secret_` key (HTTP 500), so a wrong key shows up
   immediately instead of being sent to every visitor.
3. Open the site: you should see the 🔒 sign-in screen. Sign in → your data appears.
   Tick "Keep me signed in on this device" only on your own phone/computer.
   Sign out: More → Settings → 🔒 Sign out.
   Both partners sign in with the same owner account. A second account would see an empty app, because each account only sees its own rows.

The new version also works if it is deployed *before* the migration (it then uses the old open table
with your sign-in), so a mistake in the order does not break the app — but the data is only protected
once step 2 is done.

## Recommended: give each app its own Supabase project

Today several apps can share one Supabase project, so one app's public key reaches the other apps'
tables too. With the owner-only migration that no longer exposes data, but separate projects limit
the damage of any future mistake. For each app:

1. Create a new Supabase project; create the table with the setup SQL shown in the app (or in this repo),
   create the owner user with sign-ups OFF (step 1), and run the migration (step 2).
2. Copy your data across (export CSV from the old table, import into the new one — import before running the
   migration, or set `owner_id` to your User UID in the CSV).
3. Change `SUPABASE_URL` and `SUPABASE_KEY` in Cloudflare Pages to the new project and redeploy.
4. When the app works, drop the old table in the shared project.

Also run **Advisors → Security Advisor** on every project, and check which tables the `anon` role can still reach:

```sql
select table_schema, table_name, string_agg(privilege_type, ', ') as anon_privileges
from information_schema.role_table_grants
where grantee = 'anon' and table_schema = 'public'
group by 1, 2;
```

Every table listed there should have RLS enabled with policies that do not use `true`.
