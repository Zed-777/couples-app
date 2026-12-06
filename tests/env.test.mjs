// Tests for the /api/env Pages Function. Run with: npm test
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { onRequest as envEndpoint } from "../functions/api/env.js";
import { readPublicConfig } from "../functions/lib/public-config.js";

const jwtKey = claims => {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${header}.${payload}.signature`;
};

test("/api/env serializes values safely and is never cached", async () => {
  const key = jwtKey({ role: "anon", marker: `";globalThis.injected=true;//` });
  const response = await envEndpoint({ env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_KEY: key } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  const context = { window: {} };
  vm.runInNewContext(await response.text(), context);
  assert.equal(context.window.__ENV.SUPABASE_KEY, key);
  assert.equal(context.window.__ENV.SUPABASE_URL, "https://example.supabase.co");
  assert.equal(context.injected, undefined);
});

test("/api/env accepts publishable keys and refuses secret and service-role keys", async () => {
  assert.equal(readPublicConfig({ SUPABASE_URL: "https://example.supabase.co", SUPABASE_KEY: "sb_publishable_abc" }).SUPABASE_KEY, "sb_publishable_abc");
  for (const key of ["sb_secret_do_not_publish", jwtKey({ role: "service_role" }), "not-a-jwt"]) {
    const response = await envEndpoint({ env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_KEY: key } });
    assert.equal(response.status, 500);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.doesNotMatch(body, /sb_secret_do_not_publish|service_role|window\.__ENV/);
  }
});

