# Studio Production Manager: business and UX analysis

14 December 2026. Written before the prototype, to decide what it must get right.

**Platform, decided 14 December 2026:** a web app used in a browser, not a Windows desktop app. This replaces sections 1 and 2 of the original specification (Electron, installer, %APPDATA%).

**Users, decided 14 December 2026:** a team with separate logins and four roles (Admin, Producer, Coordinator, Viewer). This replaces the single-user rule, and the three jobs in section 2 map to the Coordinator and Producer roles.

**Access, decided 14 December 2026:** the team signs in over the internet. Accounts are created by an admin only; there is no public sign-up.

**Hosting, decided 14 December 2026:** Cloudflare's free plan, so the team has a permanent link at no cost. This replaces the local-only data rule. The app can still run on your own server.

## 1. The problem

A matchmove and rotoanim studio splits shots between its own artists and outside vendors. The facts about one shot end up in different places: the ETA in a tracking sheet, the vendor's quote in an email, the agreed price in a chat, the final cost in an invoice.

So simple questions take too long to answer:

| Question | Why it is hard today | What the app must do |
|---|---|---|
| Where is shot 010_020 and who has it? | Assignment and status live apart from vendor data | One record per shot that everything links to |
| What is late, and how often has it slipped? | Revising an ETA overwrites the old one | Keep the original ETA and every revision with a reason |
| Which vendor should get this shot? | Quotes use different currencies, units and formats | Compare quotes for the same work side by side |
| What have we committed to spend? | Received, negotiated and approved figures get mixed | Keep each price stage separate; only approved counts as commitment |
| Did it cost what we agreed? | Actuals are never tied back to the quote | Record actuals against the approved bid |

**Core insight: the shot is the centre of the product.** Projects, artists, vendors, bids and costs are different views of the same shots.

## 2. The user

The app has one user, but that person does three jobs:

| Job | Frequency | Needs |
|---|---|---|
| **Coordinator**: assigns work, chases ETAs | All day | Speed: inline edits, bulk actions, a clear late list |
| **Vendor producer**: collects, compares and awards quotes | Several times a week | Trust: no lost revisions, fair comparison |
| **Cost controller**: reports spend and variance | Weekly or monthly | Accuracy: INR and USD apart, every total traceable |

## 3. What existing tools do

Based on product documentation and articles. I did not have hands-on access to any of these products.

| Tool | What it does well | What it lacks for this studio | What to take from it |
|---|---|---|---|
| **Flow Production Tracking** (ShotGrid) | Customisable shot and task tables; compares logged time with bid | The bid field is in days. A user tracking bids from several vendors was advised to build custom cost and currency fields | Over/under shown beside the bid; a detail panel that explains a total |
| **Kitsu** | Shots grouped by sequence; click a status cell to open a side panel; multi-select to assign; saved filters; CSV or paste import with preview | The pages read cover labour budgets, not vendor quotes | The main tracker interaction model |
| **NIM** | Versioned bids; several awards per job; actuals against the awarded bid; multiple currencies with user-set rates | Its feature pages describe bids to clients. No vendor quote comparison is mentioned | Price stages, versions, and rates converted only for summary views |
| **Vero** (announced 2016) | Receives and compares vendor bids; contract area records scope changes | Release not confirmed; comparison details not published | Quote, award and scope change as one connected flow |
| **ftrack Studio** | Resource planning and team availability | Nothing found on vendor bids (marketing pages only) | Workload by artist |
| **Quote comparison tools** (SourceDay, Tradogram) | Suppliers side by side; split awards | Not shot-based | One column per vendor |

**The gap:** production trackers are strong on shots and weak on vendor money. Bidding tools are the reverse. Among the tools reviewed, I found none documented as joining shot tracking with INR/USD vendor quote comparison. That join is the reason to build this, so it should get the most design effort.

**How bidding works in practice** (from a VFX producer interview):

- Vendors estimate time per shot by task, mostly in spreadsheets.
- Bids are reconciled once the real shots arrive, sometimes several times. The producer had never seen a project finish exactly as bid.
- Quotes are comparable only when vendors price the same scope.

## 4. The user's journey

```
Set up        Plan           Quote            Award           Produce         Close
project  ->   shots +   ->   quotes from  ->  compare,   ->   track ETA  ->   actual cost,
vendors       tasks          vendors          negotiate,      and status      variance,
artists                                       approve                         report
                  \_________ in-house work skips quote and award ________/
```

### Five flows to design for

**A. Morning check (daily, under a minute)**
Dashboard > "Overdue" card > tracker already filtered to overdue shots > click a shot > panel opens > revise ETA with a reason.
*Every dashboard number must be clickable. A number you cannot open is a dead end.*

**B. Log a vendor quote**
Vendor emails a spreadsheet for 40 shots. Import it > map columns > preview with errors marked > confirm.
*Typing 40 forms will send the user back to Excel. For a single quote, "Add bid" starts from the shot, with project, sequence and department already filled in.*

**C. Compare and award**

```
Project Alpha / 010_020 / Matchmove                         Rate used: 85.00
                    Vendor A           Vendor B           Vendor C
Received            ₹25,000            ₹28,000            $300
Negotiated          ₹22,000            -                  -
Comparable (INR)    ₹22,000  lowest    ₹28,000            ₹25,500
Quantity x rate     5 days x ₹5,000    7 days x ₹4,000    3 days x $100
Attachments         quote.pdf          quote.xlsx         none
                    [Approved]         [Approve]          [Approve]
```

*(Quantities are illustrative.) Original amounts stay the largest figures. Converted values are secondary and always show their rate. If a rate is missing, show "No rate", never a guess.*

**D. An ETA slips**
Edit the ETA in the tracker > the app asks for a reason > the original stays visible beside the new date.

**E. Month end**
Cost Management > pick month > see INR and USD separately > open a vendor's variance > export.

## 5. Screen structure

The 12 menu items stay, grouped by job so the sidebar is easier to scan:

- **Overview:** Dashboard
- **Production:** Shot Tracker, Task Assignments, Projects, Artists
- **Vendors and cost:** Bid Management, Vendors, Cost Management
- **Output and system:** Reports, Import / Export, Backup & Restore, Settings

Interaction rules used on every screen:

1. Click a row to open a side panel. The table and filters stay in place.
2. Edit status, artist, priority and ETA directly in the table.
3. Select several rows to assign or change status together.
4. Put history (ETA, status, price) next to the value it explains.
5. Show status as colour plus text, never colour alone.
6. Keep the dashboard to what needs action first: overdue, due soon, bids awaiting a decision. Charts come second.

## 6. Gaps in the specification

These would produce wrong numbers or rework if left alone. Each has a default. Items 1, 8, 9 and 11 were confirmed by the product owner on 14 December 2026.

| # | Gap | Proposed default |
|---|---|---|
| 1 | **Received total is misleading.** Three quotes for one shot add up to three times the likely spend | **Decided:** show both the sum, labelled "Quoted (all vendors)", and the lowest quote per shot and department |
| 2 | **Savings need a base.** Counting rejected bids would inflate them | Compute savings on approved bids only |
| 3 | **Tasks also have a bid cost**, which could be counted twice | Treat it as an internal estimate, excluded from vendor bid totals |
| 4 | **Tasks have no vendor field**, yet filters and vendor pages need one | Add an optional vendor to tasks |
| 5 | **No shot record is defined**, only shot numbers typed on tasks and bids | Add a shots table, unique by project, sequence and shot number |
| 6 | **"Approved" and "negotiated final" may differ** | Approving copies the negotiated amount; a later change needs a reason and is logged |
| 7 | **One bid per shot, but vendors quote in packages** | Keep one row per shot, linked by the bid reference number; import handles the package |
| 8 | **Two vendors could be approved for the same work** | Warn and ask for confirmation; allow it for split work |
| 9 | **"Overdue" is undefined** | Current ETA has passed and the task is not Approved, Completed, On Hold or Cancelled. Slip from the original ETA is reported separately |
| 10 | **Exchange rates change between quote and invoice** | Lock the rate on each bid; each actual cost has its own |
| 11 | **In-house cost cannot be calculated**, because artists have no rate (by design) | "Actual cost" means recorded cost entries only, and the screen says so |
| 12 | **Units differ** (days, frames, shots) | Compare totals; compare unit rates only when units match |

## 7. What the prototype should prove

| Priority | Scope | Reason |
|---|---|---|
| **Must work fully** | Shot tracker with side panel, tasks and ETA history, bids with revisions, comparison and approval, INR/USD rules, actual costs, live dashboard | This is the product's value and its highest risk |
| **Must work simply** | Projects, artists (three fields), vendors, Excel/CSV import and export, backup and restore, attachments | Needed for real use, but well understood |
| **Can follow** | All 12 report layouts, PDF styling, advanced filters | Built on the same data, low risk |

**Success test:** starting from an empty database, the user can add a shot, log three vendor quotes in two currencies, approve one, revise an ETA, record the actual cost, and see correct dashboard totals after a restart.

## Sources

- Autodesk: [Tracking bids and logging time](https://help.autodesk.com/cloudhelp/ENU/SG-Producer/files/pr-scheduling-tasks/SG_Producer_pr_scheduling_tasks_pr_tracking_bids_html.html), [forum thread on bids in cost](https://community.shotgridsoftware.com/t/tracking-bids-in-costs-and-not-time/16945)
- Kitsu: [shots](https://kitsu.cg-wire.com/guides/production-structure/manage-shots/), [assigning tasks](https://kitsu.cg-wire.com/guides/production/assign-tasks/), [filters](https://kitsu.cg-wire.com/guides/tracking-reporting/filter/), [budget](https://kitsu.cg-wire.com/guides/tracking-reporting/budget/)
- NIM: [feature set](https://nim-labs.com/docs/NIM/html/feature_set.html), [features](https://nim-labs.com/features/)
- Vero: [fxguide announcement, 2016](https://www.fxguide.com/?p=186962)
- ftrack: [features](https://www.ftrack.com/en/features)
- Bidding practice: [Cartoon Brew interview, 2018](https://cartoonbrew.com/vfx/de-mystifying-vfx-bidding-and-budgeting-an-insiders-view-into-the-process-165946.html)
- Quote comparison: [SourceDay](https://sourceday.com/solutions/request-for-quote-collaboration/), [Tradogram](https://www.tradogram.com/sourcing-management)
