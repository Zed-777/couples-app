# Couples App

Couples App is a stable single-page HTML application for shared planning and relationship tracking.

It is designed for deployment on static hosts (for example Cloudflare Pages) with runtime environment injection for Supabase credentials.

## Status

- MVP, actively in development.
- Sign-in required: one owner account (Supabase Auth, email + password, sign-ups disabled). Both partners use that account.
- Data is owner-only through row-level security once [the owner-only migration](supabase/migrations/20261206000000_owner_only_couple_data.sql) has run. Until then the table is still open to anyone with the public key. Setup order: [SECURITY_FIXES.md](SECURITY_FIXES.md).

## Features

- Todo management (his/her)

- Shopping list

- Goals and progress steps

- Calendar events

- Notes and love notes

- Memories and bucket items

- Expenses, debts, and bills

- Date jar ideas

## Tech Stack

- Frontend: single-file HTML, CSS, and JavaScript in [index.html](index.html)

- Backend: Supabase REST API table (`couple_data`)

- Hosting: Cloudflare Pages + Pages Functions

## Repository Structure

- [index.html](index.html): main SPA UI and client logic

- [functions/api/env.js](functions/api/env.js): runtime environment injector for deployment

- [SUPPORT.md](SUPPORT.md): support and sponsorship guidance

- [MPDP.md](MPDP.md): project roadmap and progress tracking

- [config.example.js](config.example.js): local config template (safe placeholders)

- [.gitignore](.gitignore): ignore rules for secrets and local artifacts

## Local Development

1. Copy [config.example.js](config.example.js) to `config.js`.

2. Fill in real values for:

   - `SUPABASE_URL`

   - `SUPABASE_KEY` (the anon key, never the service_role key)

3. Serve the repo root with any static server (the sign-in scripts are loaded from `/auth-client.js` and `/auth-gate.js`), then sign in with the owner account.

4. Run the tests: `npm test`.

Example local config shape:

```javascript
window.__ENV = {
  SUPABASE_URL: 'YOUR_SUPABASE_URL',
  SUPABASE_KEY: 'YOUR_SUPABASE_ANON_KEY'
};
```

## Deployment

Cloudflare Pages setup:

1. Deploy repository root to Cloudflare Pages.

2. Add project secrets in Cloudflare Pages settings:

   - `SUPABASE_URL`

   - `SUPABASE_KEY`

3. Confirm the function endpoint [functions/api/env.js](functions/api/env.js) is active at `/api/env`.

4. Verify the app initializes correctly with runtime config.

## Security Notes

- The anon key and project URL reach every visitor's browser by design. They are not secrets; access control comes from Supabase Auth (owner sign-in) and the owner-only RLS migration in [supabase/migrations](supabase/migrations).
- `/api/env` refuses a service-role or secret key (HTTP 500) and is never cached.
- Never put the service_role key, passwords or PINs in `/api/env` or in client code.
- User content is HTML-escaped before rendering, and record ids are sanitised before use in inline handlers.
- [_headers](_headers) sets a Content-Security-Policy and other security headers on Cloudflare Pages and Netlify.
- Do not commit `config.js`.

- Keep all credentials in local ignored files or deployment secrets.

- Rotate keys immediately if exposure is suspected.

- See [SECURITY.md](SECURITY.md) for operational security policy.

## Status

Current phase and development history are tracked in [MPDP.md](MPDP.md).
