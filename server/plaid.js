const HOSTS = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
};

export function plaidHost(environment) {
  return HOSTS[environment] || HOSTS.sandbox;
}

export async function plaidRequest(environment, pathname, body, fetchImpl = fetch) {
  const response = await fetchImpl(`${plaidHost(environment)}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error_message || data.display_message || `Plaid request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    error.plaid = data;
    throw error;
  }
  return data;
}

export function assetClassForAccount(account) {
  const type = account.type;
  const subtype = account.subtype || "";
  if (type === "credit" || type === "loan") return "liability";
  if (type === "investment" || subtype === "401k" || subtype === "ira" || subtype === "roth") return "investment";
  if (type === "depository") return "cash";
  return "cash";
}
