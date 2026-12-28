import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadOrCreateKey, resolveDataDir } from "../server/index.js";

const serverEntry = fileURLToPath(new URL("../server/index.js", import.meta.url));

function boot(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverEntry], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("server did not start: " + out)); }, 15000);
    const onData = (chunk) => {
      out += chunk;
      if (/listening on/.test(out)) {
        clearTimeout(timer);
        child.kill("SIGTERM");
        child.on("exit", () => resolve(out));
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", reject);
  });
}

test("auto-generated .encryption_key is created once (0600) and reused across restarts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-key-"));
  try {
    const env = { DATA_DIR: dir, APP_ENCRYPTION_KEY: "", PORT: "0", NODE_ENV: "production" };
    await boot(env);
    const keyPath = path.join(dir, ".encryption_key");
    assert.ok(fs.existsSync(keyPath), "key file created on first boot");
    const first = fs.readFileSync(keyPath, "utf8").trim();
    assert.match(first, /^[0-9a-f]{64}$/, "32-byte hex key");
    assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600, "key file is chmod 0600");
    assert.ok(fs.existsSync(path.join(dir, "finance.sqlite")), "database lives in DATA_DIR");

    await boot(env);
    const second = fs.readFileSync(keyPath, "utf8").trim();
    assert.equal(second, first, "same key reused after restart");

    // Direct API check agrees with what the server persisted.
    assert.equal(loadOrCreateKey(dir, {}).toString("hex"), first);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("APP_ENCRYPTION_KEY env var takes precedence and no key file is written", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-key-env-"));
  try {
    const key = loadOrCreateKey(dir, { APP_ENCRYPTION_KEY: "ab".repeat(32) });
    assert.equal(key.toString("hex"), "ab".repeat(32));
    assert.equal(fs.existsSync(path.join(dir, ".encryption_key")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DATA_DIR env var wins; otherwise falls back to ./data when /data is unusable", () => {
  assert.equal(resolveDataDir({ DATA_DIR: "/custom/dir" }), "/custom/dir");
  const fallback = resolveDataDir({});
  let dataUsable = false;
  try { dataUsable = fs.statSync("/data").isDirectory(); fs.accessSync("/data", fs.constants.W_OK); } catch { dataUsable = false; }
  assert.equal(fallback, dataUsable ? "/data" : path.join(process.cwd(), "data"));
});
