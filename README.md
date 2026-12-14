# Studio Production Manager

A web app for Matchmove and Rotoanim studios: shots, assignments, ETAs, vendor bids and costs in one place. Everyone signs in with their own account, and all data stays on the computer or server that runs it.

## Start

You need [Node.js](https://nodejs.org) 22.13 or newer (Windows, macOS or Linux).

```bash
npm install
npm start        # your own data, starts empty: http://localhost:4310
npm run demo     # sample data, kept separately: http://localhost:4311
npm test
```

## First steps

0. Open the app and create the first admin account. Then add your team under **Team**. Each person gets a temporary password, shown once, and chooses their own at first sign-in.
1. **Settings**: add an exchange rate, so INR and USD quotes can be compared.
2. **Projects, Artists, Vendors**: add them by hand, or import from Excel or CSV.
3. **Task assignments**: add a task with an original ETA. Its shot is created for you.
4. **Bid management**: add or import quotes, then use **Compare vendors** to negotiate and approve.
5. Open an approved bid and choose **Record actual cost**.
6. Follow everything in the **Shot tracker** and **Dashboard**.

## Roles

| Role | Projects, artists, vendors, tasks | Bids, costs, budgets | Team, settings, backups |
|---|---|---|---|
| Admin | Edit | Edit | Yes |
| Producer | Edit | Edit, and add exchange rates | No |
| Coordinator | Edit | Hidden | No |
| Viewer | View | Hidden | No |

- The server enforces roles. Hidden amounts are never sent to the browser, reports or exports. Free-text notes and files attached to tasks, projects or vendors are visible to everyone, so don't put prices there.
- History shows who made each change. If someone changes a record while you have it open, your save is refused so their work is not lost.
- Accounts are separate from the Artists list, which keeps its three fields.
- Disabling an account signs the person out at once. Their name stays in history.

## How the numbers work

| Figure | Meaning |
|---|---|
| Quoted (all vendors) | Every quote received, including competing quotes for the same shot |
| Lowest quote per shot | The cheapest original quote for each shot and department |
| Approved | Approved bids only |
| Savings | Received minus final negotiated amount, approved bids only |
| Variance | Actual minus approved, for approved bids with recorded costs |
| Actual cost | Only the cost entries you record |
| Overdue | Current ETA has passed and the task is not Approved, Completed, On Hold or Cancelled |
| Active / Pending | In progress to Revision / Unassigned, Assigned and On Hold |

- Original ETAs, original bid amounts and recorded costs are locked in the database. Add a revision, or void a cost and enter it again.
- INR and USD are totalled separately. Combined figures use each record's own saved rate, and records without a rate are left out and counted.
- A new exchange rate never changes existing records.

## Data and backups

Data is in `data/`: `database/`, `attachments/`, `exports/` and `logs/`. Automatic backups run once a day while the app is running, and the latest 14 are kept. Each backup holds the database and all attachments. Restoring always saves a safety backup first. For real protection, set the backup folder to another drive.

## Settings

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Web address port | 4310 |
| `SPM_DATA_DIR` | Data folder | `data/` |
| `HOST` | Set to `0.0.0.0` to let the team connect | this computer only |
| `APP_URL` | Public `https://` address when behind a proxy. Set for you by `compose.yaml` | none |
| `TLS_CERT`, `TLS_KEY` | Certificate and key files, to serve HTTPS directly | none |

### Put it online free with Cloudflare

The app runs on Cloudflare's free plan with a permanent `https://` link. No server or domain is needed. You need a free Cloudflare account.

1. Install and sign in. A browser page opens for you to approve:

   ```bash
   npm install && npx wrangler login
   ```

2. Publish. The link is printed at the end:

   ```bash
   npm run publish:cloud
   ```

3. Choose a setup code and paste it when asked. Only someone with this code can create the first admin account:

   ```bash
   npx wrangler secret put SETUP_CODE
   ```

4. Set `DEMO` to `off` in `wrangler.jsonc` and publish again. Open the link and create the admin account straight away. Then add your team under **Team**.

**Update:** run `npm run publish:cloud` again. Data is kept and people stay signed in.

**Back up.** The app backs itself up daily, but inside the same Cloudflare account. Open **Backup & restore** regularly, download a backup and keep it somewhere else. The file holds all records and attachments, but not team accounts. To move to a new copy of the app, use **Upload backup**, then **Restore**.

**Free plan limits:** 1 GB for records, attachments and backups together; 25 MB per attachment; 5 MB per imported file. Daily allowances for requests and database use reset at 00:00 UTC. If one runs out, the app stops working until then, and you are not charged.

Set your time zone in `wrangler.jsonc`. It decides when a day starts for ETAs and daily backups.

**Demo or real studio:** `DEMO` in `wrangler.jsonc` decides what the link shows. `on` opens sample data with a button for each role, without setup. Anyone with the link can use and change it, and it resets every 24 hours, so never enter real data. File uploads and account changes are switched off. `off` opens the real studio with team logins. Publish again after changing it. Each has its own database, so switching loses nothing in the real studio.

### Put it on your own server

You need a small Linux server with Docker (1 GB of memory is a sensible starting point) and a domain name. Hosting and the domain are paid services that you sign up for yourself.

1. Point your domain, for example `studio.example.com`, to the server's IP address (a DNS `A` record).
2. Allow ports 80 and 443 in the server's firewall. Nothing else needs to be open except your own SSH access.
3. Copy this folder to the server, without `node_modules`, `data` or `data-demo`.
4. In the folder on the server, create the settings file and put your domain in it:

   ```bash
   cp .env.example .env
   ```

5. Start it. The HTTPS certificate is fetched and renewed automatically.

   ```bash
   docker compose up -d --build
   ```

6. Get the setup code, then open `https://your-domain` and create the admin account straight away:

   ```bash
   docker compose logs app
   ```

7. Add your team under **Team**. There is no public sign-up.

**Update:** copy the new files over and run `docker compose up -d --build` again. Data is kept. People need to sign in again.

**Back up off the server.** Backups are stored on the same server as the app, so a lost server means lost backups. Copy them elsewhere regularly, and turn on your provider's snapshots:

```bash
docker compose cp app:/data/database/backups ./backups-copy
```

Never run `docker compose down -v`: the `-v` deletes all data.

**What protects it**

- HTTPS only, on one fixed address. The app itself is not directly reachable, and search engines are told not to list it.
- Sign-in attempts are limited per person and per visitor address, easy passwords are refused, and sign-ins are recorded in `logs/app.log`.
- There is no two-step sign-in yet, so strong, unique passwords matter.

### Office network only

Create the admin account first, then start with `HOST=0.0.0.0` (Windows PowerShell: `$env:HOST="0.0.0.0"; npm start`) and open `http://<host computer's address>:4310`. Set `TLS_CERT` and `TLS_KEY` to use HTTPS. Without it, passwords can be read by others on the network.

### Good to know

People are signed out after 12 hours, or when the app restarts. Restoring a backup keeps the current accounts and passwords. Backups contain hashed passwords and all financial data, so store them safely.

## Code

- `src/server/`: `app.js` (requests, shared by both versions), `schema.js` (tables and migrations), `db.js` (SQLite on disk), `services.js` (business rules), `users.js` (accounts and sign-in), `access.js` (what each role can do), `money.js` (exact arithmetic), `reports.js`, `io.js` (Excel and CSV), `pdf.js`, `files.js` (attachments and backups), `server.js`
- `src/cloud/`: the Cloudflare version's database, files, backups and entry point
- `test/`: `npm test` checks the Node version, `npm run test:cloud` runs on Cloudflare's runtime, on your computer and without an account
- `src/web/`: the browser interface (Preact, no build step)
- `docs/business-and-ux-analysis.md`: the problem, research and decisions
