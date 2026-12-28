import { createApp } from "../server/app.js";
import { resolveEncryptionKey } from "../server/crypto.js";
import { openDatabase } from "../server/db.js";

export async function startTestApp(fetchImpl) {
  const db = openDatabase(":memory:");
  const app = createApp({
    db,
    encryptionKey: resolveEncryptionKey("11".repeat(32)),
    fetchImpl,
    serveStatic: false,
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  const { port } = server.address();
  return {
    db,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}

export function cookieClient(base) {
  let cookie = "";
  async function request(path, { method = "GET", body } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: body != null ? JSON.stringify(body) : undefined,
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0];
    const data = await response.json().catch(() => ({}));
    return { status: response.status, data, cookie };
  }
  return { request, getCookie: () => cookie };
}
