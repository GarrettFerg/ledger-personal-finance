import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.js";
import { resolveEncryptionKey } from "../server/crypto.js";
import { openDatabase } from "../server/db.js";

const KEY = resolveEncryptionKey("11".repeat(32));
const NINETY_DAYS = 7776000;

async function listen(db) {
  const app = createApp({ db, encryptionKey: KEY, serveStatic: false });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function call(base, pathname, { method = "GET", body, cookie, bearer, headers = {} } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...headers,
    },
    body: body != null ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, setCookie: response.headers.get("set-cookie") };
}

function cookieValue(setCookie) {
  return setCookie ? setCookie.split(";")[0] : "";
}

const ACCOUNT = { email: "household@example.com", password: "password123" };

test("session cookie is persistent for 90 days with Path=/, HttpOnly, SameSite=Lax, and Secure behind Railway HTTPS", async () => {
  const db = openDatabase(":memory:");
  const app = await listen(db);
  try {
    await call(app.base, "/api/auth/signup", { method: "POST", body: ACCOUNT });
    const before = Date.now();
    const signin = await call(app.base, "/api/auth/signin", {
      method: "POST",
      body: ACCOUNT,
      headers: { "x-forwarded-proto": "https" },
    });
    assert.equal(signin.status, 200);
    const cookie = signin.setCookie;
    assert.ok(cookie, "signin sets a cookie");
    assert.match(cookie, /^sid=[0-9a-f]{64}/);
    assert.match(cookie, /; HttpOnly/);
    assert.match(cookie, /; Path=\//);
    assert.match(cookie, /; SameSite=Lax/);
    assert.match(cookie, /; Max-Age=7776000/);
    assert.match(cookie, /; Secure/);
    const expires = /; Expires=([^;]+)/.exec(cookie);
    assert.ok(expires, "cookie has an explicit Expires date");
    const expiresMs = Date.parse(expires[1]);
    const days = (expiresMs - before) / 86400000;
    assert.ok(days > 89.9 && days < 90.1, `Expires about 90 days out, got ${days}`);

    // Plain HTTP (no forwarded proto) does not force Secure, so local use still works.
    const plain = await call(app.base, "/api/auth/signin", { method: "POST", body: ACCOUNT });
    assert.doesNotMatch(plain.setCookie, /Secure/);

    // Server-side session also lasts 90 days.
    const rows = db.prepare("SELECT expires_at, created_at FROM sessions").all();
    for (const row of rows) {
      const life = (Date.parse(row.expires_at) - Date.parse(row.created_at)) / 86400000;
      assert.ok(life > 89.9 && life < 90.1, `session lifetime ${life}`);
    }
    assert.equal(NINETY_DAYS, 90 * 86400);
  } finally {
    await app.close();
    db.close();
  }
});

test("two phones on the same account stay signed in independently; signing out one keeps the other", async () => {
  const db = openDatabase(":memory:");
  const app = await listen(db);
  try {
    await call(app.base, "/api/auth/signup", { method: "POST", body: ACCOUNT });
    const phoneA = await call(app.base, "/api/auth/signin", { method: "POST", body: ACCOUNT });
    const phoneB = await call(app.base, "/api/auth/signin", { method: "POST", body: ACCOUNT });
    assert.equal(phoneA.status, 200);
    assert.equal(phoneB.status, 200);
    assert.notEqual(phoneA.data.sessionToken, phoneB.data.sessionToken, "each device gets its own session");
    const cookieA = cookieValue(phoneA.setCookie);
    const cookieB = cookieValue(phoneB.setCookie);

    assert.equal((await call(app.base, "/api/auth/me", { cookie: cookieA })).status, 200);
    assert.equal((await call(app.base, "/api/auth/me", { cookie: cookieB })).status, 200);
    assert.equal((await call(app.base, "/api/auth/me", { bearer: phoneA.data.sessionToken })).status, 200);
    assert.equal((await call(app.base, "/api/auth/me", { bearer: phoneB.data.sessionToken })).status, 200);

    const out = await call(app.base, "/api/auth/signout", { method: "POST", cookie: cookieB, bearer: phoneB.data.sessionToken });
    assert.equal(out.status, 200);
    assert.match(out.setCookie, /Max-Age=0/);

    assert.equal((await call(app.base, "/api/auth/me", { cookie: cookieB })).status, 401);
    assert.equal((await call(app.base, "/api/auth/me", { bearer: phoneB.data.sessionToken })).status, 401);
    const stillA = await call(app.base, "/api/auth/me", { cookie: cookieA });
    assert.equal(stillA.status, 200);
    assert.equal(stillA.data.user.email, ACCOUNT.email);
    assert.equal((await call(app.base, "/api/auth/me", { bearer: phoneA.data.sessionToken })).status, 200);
  } finally {
    await app.close();
    db.close();
  }
});

test("Bearer token works without cookies (iOS Home Screen cookie loss), survives a server restart, and logout revokes it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-session-"));
  const file = path.join(dir, "finance.sqlite");
  let db = openDatabase(file);
  let app = await listen(db);
  let token;
  try {
    const signup = await call(app.base, "/api/auth/signup", { method: "POST", body: ACCOUNT });
    assert.equal(signup.status, 200);
    assert.match(signup.data.sessionToken, /^[0-9a-f]{64}$/, "signup returns sessionToken");
    const signin = await call(app.base, "/api/auth/signin", { method: "POST", body: ACCOUNT });
    token = signin.data.sessionToken;
    assert.match(token, /^[0-9a-f]{64}$/, "signin returns sessionToken");

    // No cookie at all, only the Authorization header.
    const me = await call(app.base, "/api/auth/me", { bearer: token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.email, ACCOUNT.email);
    assert.equal(me.data.sessionToken, token, "/me hands the token back so the device can keep it");
    assert.match(me.setCookie || "", /^sid=/, "server restores the cookie when the browser dropped it");
    assert.equal((await call(app.base, "/api/categories", { bearer: token })).status, 200);

    // Restart: close the server and database, reopen the same SQLite file.
    await app.close();
    db.close();
    db = openDatabase(file);
    app = await listen(db);

    const afterRestart = await call(app.base, "/api/auth/me", { bearer: token });
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.data.user.email, ACCOUNT.email);
    assert.equal((await call(app.base, "/api/auth/me", { cookie: `sid=${token}` })).status, 200);

    // Garbage / unknown tokens are rejected.
    assert.equal((await call(app.base, "/api/auth/me", { bearer: "not-a-real-token" })).status, 401);
    assert.equal((await call(app.base, "/api/categories", { bearer: "not-a-real-token" })).status, 401);

    // Explicit logout with only the Bearer token revokes that session.
    const out = await call(app.base, "/api/auth/signout", { method: "POST", bearer: token });
    assert.equal(out.status, 200);
    assert.equal((await call(app.base, "/api/auth/me", { bearer: token })).status, 401);
    assert.equal((await call(app.base, "/api/auth/me", { cookie: `sid=${token}` })).status, 401);
    assert.equal((await call(app.base, "/api/categories", { bearer: token })).status, 401);
  } finally {
    await app.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("active sessions slide their 90-day expiry forward", async () => {
  const db = openDatabase(":memory:");
  const app = await listen(db);
  try {
    const signin = await call(app.base, "/api/auth/signup", { method: "POST", body: ACCOUNT });
    const token = signin.data.sessionToken;
    // Pretend the session was created 10 days ago (80 days left).
    const old = new Date(Date.now() + 80 * 86400000).toISOString();
    db.prepare("UPDATE sessions SET expires_at = ?").run(old);
    const me = await call(app.base, "/api/auth/me", { bearer: token });
    assert.equal(me.status, 200);
    const row = db.prepare("SELECT expires_at FROM sessions").get();
    const daysLeft = (Date.parse(row.expires_at) - Date.now()) / 86400000;
    assert.ok(daysLeft > 89.9, `expiry slid forward, days left ${daysLeft}`);
    assert.match(me.setCookie || "", /Max-Age=7776000/, "cookie refreshed when the session slides");

    // Expired sessions are rejected.
    db.prepare("UPDATE sessions SET expires_at = ?").run(new Date(Date.now() - 1000).toISOString());
    assert.equal((await call(app.base, "/api/auth/me", { bearer: token })).status, 401);
  } finally {
    await app.close();
    db.close();
  }
});

test("client keeps the session token in localStorage and sends it as a Bearer header", () => {
  const root = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
  const api = fs.readFileSync(path.join(root, "client/src/api.js"), "utf8");
  const appSrc = fs.readFileSync(path.join(root, "client/src/App.jsx"), "utf8");
  assert.match(api, /localStorage\.setItem/);
  assert.match(api, /Authorization = `Bearer \$\{token\}`/);
  assert.match(api, /credentials: "same-origin"/);
  assert.match(api, /error\.network = true/);
  assert.match(appSrc, /err\.status === 401/);
  assert.doesNotMatch(appSrc, /\.catch\(\(\) => setUser\(null\)\)/);
  assert.match(fs.readFileSync(path.join(root, "client/public/sw.js"), "utf8"), /ledger-shell-v24/);
});
