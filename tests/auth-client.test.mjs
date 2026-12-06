// Tests for the sign-in module (auth-client.js). Run with: npm test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_KEY = "test-app-auth-v1";

function loadAuth(globals = {}) {
  const context = { console, Headers, URL, atob, ...globals };
  context.globalThis = context;
  vm.runInNewContext(readFileSync(resolve(root, "auth-client.js"), "utf8"), context, { filename: "auth-client.js" });
  return context.AppAuth;
}
const auth = loadAuth({ fetch: async () => { throw new Error("unexpected fetch"); } });

const jwtKey = claims => {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${header}.${payload}.signature`;
};

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

const tokenResponse = (access, refresh) => ({
  ok: true, status: 200,
  json: async () => ({ access_token: access, refresh_token: refresh, expires_in: 3600, user: { id: "owner-user-id" } })
});

test("auth client refuses privileged keys and non-Supabase URLs, and has no sign-up", () => {
  const client = new auth.AuthClient({ storage: new MemoryStorage(), sessionKey: SESSION_KEY });
  assert.throws(() => client.configure("https://example.supabase.co", "sb_secret_never-public"), /public Supabase key/);
  assert.throws(() => client.configure("https://example.supabase.co", jwtKey({ role: "service_role" })), /public Supabase key/);
  assert.throws(() => client.configure("https://example.com", "sb_publishable_x"), /HTTPS Supabase project URL/);
  assert.throws(() => client.configure("http://example.supabase.co", "sb_publishable_x"), /HTTPS Supabase project URL/);
  client.configure("https://example.supabase.co", jwtKey({ role: "anon" }));
  client.configure("https://example.supabase.co/", "sb_publishable_x");
  assert.equal(client.baseUrl, "https://example.supabase.co");
  assert.equal(typeof client.signUp, "undefined");
});

test("auth client requires a session before any database request", async () => {
  const calls = [];
  const client = new auth.AuthClient({ storage: new MemoryStorage(), sessionKey: SESSION_KEY, fetchImpl: async (...args) => { calls.push(args); return { ok: true, status: 200 }; } });
  client.configure("https://example.supabase.co", "sb_publishable_x");
  await assert.rejects(client.fetchWithAuth("https://example.supabase.co/rest/v1/table"), error => error.code === "AUTH_REQUIRED");
  assert.equal(calls.length, 0);
});

test("auth client signs in, sends the user's JWT, refreshes once on 401, and clears on sign-out", async () => {
  const storage = new MemoryStorage();
  const requests = [];
  let protectedCalls = 0;
  const client = new auth.AuthClient({
    storage,
    sessionKey: SESSION_KEY,
    fetchImpl: async (url, options) => {
      const requestUrl = String(url);
      requests.push({ url: requestUrl, options });
      if (requestUrl.includes("grant_type=password")) return tokenResponse("owner-access-1", "owner-refresh-1");
      if (requestUrl.includes("grant_type=refresh_token")) return tokenResponse("owner-access-2", "owner-refresh-2");
      if (requestUrl.endsWith("/auth/v1/logout")) return { ok: true, status: 204 };
      protectedCalls += 1;
      return { ok: protectedCalls > 1, status: protectedCalls > 1 ? 200 : 401 };
    }
  });
  client.configure("https://example.supabase.co", "sb_publishable_x");

  await client.signInWithPassword(" owner@example.com ", "do-not-persist-this-password");
  const signInBody = JSON.parse(requests[0].options.body);
  assert.deepEqual(signInBody, { email: "owner@example.com", password: "do-not-persist-this-password" });
  const stored = storage.getItem(SESSION_KEY);
  assert.doesNotMatch(stored, /do-not-persist-this-password/);
  assert.equal(client.storedSession().user.id, "owner-user-id");

  const response = await client.fetchWithAuth("https://example.supabase.co/rest/v1/table", { method: "POST", headers: { "Content-Type": "application/json" } });
  assert.equal(response.status, 200);
  const dataRequests = requests.filter(request => request.url.endsWith("/rest/v1/table"));
  assert.equal(dataRequests.length, 2);
  assert.equal(dataRequests[0].options.headers.get("apikey"), "sb_publishable_x");
  assert.equal(dataRequests[0].options.headers.get("Authorization"), "Bearer owner-access-1");
  assert.equal(dataRequests[0].options.headers.get("Content-Type"), "application/json");
  assert.equal(dataRequests[0].options.method, "POST");
  assert.equal(dataRequests[1].options.headers.get("Authorization"), "Bearer owner-access-2");

  await client.signOut();
  assert.equal(storage.getItem(SESSION_KEY), null);
  assert.ok(requests.some(request => request.url.endsWith("/auth/v1/logout")));
});

test("auth client reports a rejected password without storing anything", async () => {
  const storage = new MemoryStorage();
  const client = new auth.AuthClient({ storage, sessionKey: SESSION_KEY, fetchImpl: async () => ({ ok: false, status: 400 }) });
  client.configure("https://example.supabase.co", "sb_publishable_x");
  await assert.rejects(client.signInWithPassword("owner@example.com", "wrong"), error => error.code === "AUTH_REJECTED");
  assert.equal(storage.getItem(SESSION_KEY), null);
});

test("an expired sign-in that cannot be refreshed asks for sign-in again", async () => {
  const storage = new MemoryStorage();
  storage.setItem(SESSION_KEY, JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: 0, user: { id: "owner-user-id" } }));
  const client = new auth.AuthClient({ storage, sessionKey: SESSION_KEY, now: () => 1_000_000, fetchImpl: async () => ({ ok: false, status: 400 }) });
  client.configure("https://example.supabase.co", "sb_publishable_x");
  assert.equal(await client.restoreSession(), null);
  assert.equal(storage.getItem(SESSION_KEY), null);
});

test("remembered sign-in uses persistent storage and a per-app refresh lock", async () => {
  const sessionStorage = new MemoryStorage();
  const persistentStorage = new MemoryStorage();
  const lockNames = [];
  const lockManager = { request: async (name, callback) => { lockNames.push(name); return callback(); } };
  let now = 1_000_000;
  const fetchImpl = async url => {
    const requestUrl = String(url);
    if (requestUrl.includes("grant_type=password")) return { ok: true, status: 200, json: async () => ({ access_token: "r-access-1", refresh_token: "r-refresh-1", expires_in: 30, user: { id: "owner-user-id" } }) };
    if (requestUrl.includes("grant_type=refresh_token")) return tokenResponse("r-access-2", "r-refresh-2");
    if (requestUrl.endsWith("/auth/v1/logout")) return { ok: true, status: 204 };
    throw new Error(`Unexpected request: ${requestUrl}`);
  };
  const first = new auth.AuthClient({ storage: sessionStorage, persistentStorage, lockManager, fetchImpl, now: () => now, sessionKey: SESSION_KEY });
  first.configure("https://example.supabase.co", "sb_publishable_x");
  await first.signInWithPassword("owner@example.com", "pw", { remember: true });
  assert.equal(sessionStorage.getItem(SESSION_KEY), null);
  assert.match(persistentStorage.getItem(SESSION_KEY), /r-refresh-1/);

  const resumed = new auth.AuthClient({ storage: sessionStorage, persistentStorage, lockManager, fetchImpl, now: () => now, sessionKey: SESSION_KEY });
  resumed.configure("https://example.supabase.co", "sb_publishable_x");
  const restored = await resumed.restoreSession();
  assert.equal(restored.access_token, "r-access-2");
  assert.deepEqual(lockNames, [`${SESSION_KEY}-refresh`]);

  await resumed.signOut();
  assert.equal(persistentStorage.getItem(SESSION_KEY), null);
});

test("remembered sign-in is refused when cross-tab locking is unavailable", async () => {
  let requests = 0;
  const client = new auth.AuthClient({ storage: new MemoryStorage(), persistentStorage: new MemoryStorage(), lockManager: null, sessionKey: SESSION_KEY, fetchImpl: async () => { requests += 1; } });
  client.configure("https://example.supabase.co", "sb_publishable_x");
  await assert.rejects(client.signInWithPassword("owner@example.com", "pw", { remember: true }), error => error.code === "PERSISTENCE_UNAVAILABLE");
  assert.equal(requests, 0);
});
