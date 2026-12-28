import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createApp, startScheduler } from "./app.js";
import { resolveEncryptionKey } from "./crypto.js";
import { openDatabase } from "./db.js";

// DATA_DIR: explicit env wins. Otherwise use /data when it exists and is writable
// (Railway volume mount), otherwise ./data.
export function resolveDataDir(env = process.env) {
  if (env.DATA_DIR && env.DATA_DIR.trim()) return env.DATA_DIR.trim();
  try {
    if (fs.statSync("/data").isDirectory()) {
      fs.accessSync("/data", fs.constants.W_OK);
      return "/data";
    }
  } catch {
    // /data missing or not writable
  }
  return path.join(process.cwd(), "data");
}

// APP_ENCRYPTION_KEY: explicit env wins. Otherwise generate a random 32-byte hex
// key on first boot and persist it at <dataDir>/.encryption_key (mode 0600),
// reusing it on every later restart so encrypted Plaid secrets stay readable.
export function loadOrCreateKey(dataDir, env = process.env) {
  if (env.APP_ENCRYPTION_KEY && env.APP_ENCRYPTION_KEY.trim()) return resolveEncryptionKey(env.APP_ENCRYPTION_KEY);
  const keyPath = path.join(dataDir, ".encryption_key");
  if (fs.existsSync(keyPath)) {
    const stored = fs.readFileSync(keyPath, "utf8").trim();
    if (stored) {
      try { fs.chmodSync(keyPath, 0o600); } catch { /* best effort */ }
      return resolveEncryptionKey(stored);
    }
  }
  // Carry over a key created by older versions (data/encryption.key) if present.
  const legacyPath = path.join(dataDir, "encryption.key");
  let keyHex = "";
  if (fs.existsSync(legacyPath)) keyHex = fs.readFileSync(legacyPath, "utf8").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) keyHex = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyPath, keyHex, { mode: 0o600 });
  try { fs.chmodSync(keyPath, 0o600); } catch { /* best effort */ }
  console.log("Using the auto-generated encryption key stored in the data folder (.encryption_key).");
  return resolveEncryptionKey(keyHex);
}

export function startServer() {
  const dataDir = resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openDatabase(path.join(dataDir, "finance.sqlite"));
  const app = createApp({ db, encryptionKey: loadOrCreateKey(dataDir) });
  startScheduler(db, app);
  const port = Number(process.env.PORT) || 3000;
  return app.listen(port, "0.0.0.0", () => {
    console.log(`Ledger listening on ${port} (data: ${dataDir})`);
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) startServer();
