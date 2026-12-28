# Ledger

**Ledger is a private, mobile-first personal finance and net worth app.** Track spending, income, cash flow, budgets, and net worth from your phone or computer.

When you deploy your own copy, Ledger runs in **your own Railway account** with **your own database**. Nobody else, including the person who shared this link, can see your data.

<p align="center">
  <a href="https://railway.com/new/github/GarrettFerg/ledger-personal-finance"><img src="https://railway.com/button.svg" alt="Deploy on Railway" height="40"></a>
</p>

## Set up your own copy (3 steps)

1. **Deploy.** Tap **Deploy on Railway** above and sign in to Railway (a free or trial account works). Railway builds Ledger from this repository.
2. **Open your private URL.** When the deploy finishes, open the service's **Settings → Networking** and click **Generate Domain** if a domain was not created automatically. That `https://…up.railway.app` address is your own private Ledger.
3. **Sign up.** Open the URL, create your login with your email and a password, and you're in. On a phone, use **Add to Home Screen** to install it like an app.

**Keep your data:** in the Railway project, right-click the Ledger service (or open its settings) and attach a **Volume mounted at `/data`**. Without a volume, data is wiped whenever the app redeploys.

Then, optionally, connect your data:

- **Bank auto-sync (optional):** create a free [Plaid](https://dashboard.plaid.com/signup) account, request the free **Trial** plan, and paste your Trial `client_id` and `secret` into Ledger under **Accounts**. Then tap **Connect a bank**.
- **Or import a spreadsheet:** use **Accounts → Import spreadsheet** to upload an Excel (`.xlsx`) or CSV file of your transactions.

## What it does

- Email and password sign-in. Passwords are hashed with scrypt, and sessions stay signed in on your phone for 90 days.
- Clean stock categories for every new account (26 expense categories and 6 income categories). Rename, add, merge, or reset categories anytime.
- Spending, Cash Flow, Income vs. Expenses, Net Worth, and retirement planning views.
- Excel/CSV spreadsheet import, CSV import, and optional Plaid bank sync with learned merchant categories.
- Budget targets, pace tracking, and a private export of your own data.

## Zero-config hosting

You do not need to set any secrets yourself:

| Variable | Default |
| --- | --- |
| `DATA_DIR` | `/data` if that folder exists and is writable (Railway volume), otherwise `./data`. |
| `APP_ENCRYPTION_KEY` | Optional. If unset, Ledger generates a random 32-byte key on first boot and saves it to `<DATA_DIR>/.encryption_key` (readable only by the app), reusing it on every restart. |
| `PORT` | `3000` (Railway sets this automatically). |
| `NODE_ENV` | Set to `production` when deployed. |

**Keep the `/data` volume attached.** It holds your database and encryption key. If the volume is removed, your data is lost.

## Run locally

You need Node.js 20 or newer.

```bash
npm install
npm run build
npm start
```

Open [http://localhost:3000](http://localhost:3000).

## Docker

```bash
docker build -t ledger .
docker run --rm -p 3000:3000 -v ledger-data:/data ledger
```

## Tests

```bash
npm test
npm run build
```

## Privacy notes

- Each deployment is separate. Your data lives only in your own database volume.
- Every query is filtered by the signed-in user.
- Passwords are stored as scrypt hashes; session cookies are HTTP-only and SameSite=Lax.
- Plaid secrets and access tokens are encrypted at rest with AES-256-GCM.
