const TOKEN_KEY = "ledger.sessionToken";

// localStorage can throw (private mode / blocked storage); never let that break the app.
export function getSessionToken() {
  try {
    return window.localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function saveSessionToken(token) {
  if (!token) return;
  try {
    window.localStorage.setItem(TOKEN_KEY, String(token));
  } catch {
    // Storage unavailable: the cookie still keeps the session when the browser keeps it.
  }
}

export function clearSessionToken() {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

const CREDENTIAL_FAILURE_PATHS = ["/api/auth/signin", "/api/auth/signup"];

export async function api(path, options = {}) {
  const token = getSessionToken();
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (token && !headers.Authorization) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...options,
      headers,
      body: options.body != null ? JSON.stringify(options.body) : undefined,
    });
  } catch (cause) {
    // Offline / waking up on iOS: a network failure is NOT a sign-out. Keep the saved token.
    const error = new Error("Can't reach Ledger right now. Check your connection and try again.");
    error.network = true;
    error.cause = cause;
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok && data && typeof data.sessionToken === "string" && data.sessionToken) {
    saveSessionToken(data.sessionToken);
  }
  if (path === "/api/auth/signout") clearSessionToken();
  if (!response.ok) {
    // Only forget the saved token when the server says this session is not signed in,
    // and never because of a wrong email/password on the sign-in form.
    if (response.status === 401 && !CREDENTIAL_FAILURE_PATHS.includes(path.split("?")[0])) {
      clearSessionToken();
    }
    const error = new Error(data.error || "Request failed");
    error.status = response.status;
    throw error;
  }
  return data;
}

export function money(value, digits = 0) {
  const number = Number(value) || 0;
  return number.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });
}

export function moneyExact(value) {
  return money(value, 2);
}
