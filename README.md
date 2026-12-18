# BSI Sales KPI

Live sales dashboard for the BSI Sales FY27 pipeline (Pipeline 3.0, Nonstop Sales Boom).

- **My figures**: each rep's own numbers. **Team** and **One rep**: Sales Manager only.
- **Targets**: the Sales Manager types one rand budget per rep per month. Meetings, quotes and deals needed are worked out from the ratios.
- Ratios (average deal, win rate, meetings per quote) come from the last 12 months: the rep's own once they have 5 decided quotes, otherwise the team's, otherwise starting estimates. The Sales Manager can override any ratio.
- Click any number to see the deals behind it, each with **Open in CRM**.
- New CRM users appear automatically after the next refresh (every 10 minutes).
- Invoiced figures come from the `invoices` table (loaded from the finance invoice file).

## Deleting a deal

The Sales Manager sees a **Delete** link next to "Open in CRM" in deal lists (drill-downs, the Dashboard). It permanently deletes the deal in the CRM and here, after a confirmation. Use it for test or duplicate deals; real deals that fell through should be marked Lost.

## Budget, stretch and activity

- **Budget** (the Goals floor, e.g. R 12.5m) x each person's share = their monthly **target**. This is what results are measured on (red/green). It is not negotiable; the Sales Manager can shape it across the months on the Plan tab, but it must add up to the share before the plan can be signed.
- **Stretch** (the Goals goal, e.g. R 16m) = budget x (goal / budget). All activity is planned on it: calls, prospects, leads and prequalified from the Goals sheet; meetings, proposals and quotes from the monthly stretch with the ratios. Shown as a dashed line on the Forecast and Dashboard charts and next to the target on My figures and Team.
- **I commit to** on the Plan is the person's own figure, shown next to the business need with the gap; it no longer replaces the target when the plan is signed.
- **Pipeline 3x**: the Forecast checks that quotes out are 3x what is still missing to the target.

## Goals (prospecting goals)

Colleen Francis, Nonstop Sales Boom pp50-54, one sheet per year (table `goals_plans`):

1. **Net new revenue goal** = (revenue goal - already secured) x share from new clients. "Already secured" is the figure typed in when the plan was set, plus every deal won after that which invoices in the year (added by itself).
2. **New clients needed** = net new revenue goal / average first sale per new client.
3. **Activity** = new clients / prequalified->sale / lead->prequalified / contact->lead (p54), per year, month and week, plus one call or message a day per new client needed.

Each person carries a share. The Sales Manager edits; everyone can see it. **Lock** the plan in January (the Sales Manager can **Unlock** it until the year starts); a **quarterly review** saves a new version next to the original (it starts from the secured figure on that day). **Set targets from the budget** writes budget (the floor) x share / 12 into each person's monthly targets; the stretch goal stays the basis for the prospecting activity.

The actual average first sale (new clients won this year: no Client tag, never invoiced before) and the actual activity are shown next to the plan and can't be switched off; if the first sale drifts more than 20-25% from the plan, a flag says how many new clients are really needed.

When a plan covers the year, the "needed" numbers for finding new clients (calls, prospects, leads, prequalified) on My figures, Team and the Dashboard come from it. Meetings, quotes and deals still come from the monthly target, using the BSI starting figures until the CRM has 10 closed quotes; each activity card says which figures it is based on.

## Dashboard

A CRM-style overview, plus the KPI and sales tracker. Everyone signed in sees the team and each person. Periods: this month, last 3 months, this year, last 12 months. Click any chart, bar or row to see the deals behind it.

- **Deal status, deal value, win rate, funnel, where deals come from, sales speed**: deals added in the period. Win rate = won ÷ (won + lost). The funnel shows how far each deal got (Of all / From step before). Sales speed = open deals × win rate × average won deal ÷ days to close, per month.
- **Open deals by step** and **Deals needing action** (no next action, next action overdue, close date passed, quote with no close date, same step over 30 days): right now.
- **Invoiced against target**: the invoice file against the monthly targets.
- **Activity against what's needed**: calls and messages, prospects, leads, prequalified, meetings, quotes and deals won, against what the target needs (Nonstop Sales Boom p54 ratios), counted from the month activity tracking started.
- **Source** comes from the deal's Source field in the CRM.

## Where activity comes from

- **Calls and messages (attempts)**: everything on the contact's conversation in the CRM: emails sent from Outlook (once the rep's mailbox is synced), Linkus calls (once they log to the CRM), and WhatsApp / SMS sent from the CRM. "Call:" and "Email:" notes still count for anything not synced; a note is ignored when the same rep already has a synced call or email to that contact that day, so nothing counts twice.
- **Meetings**: the "New meeting" and "Client meeting" calendars, plus appointments synced from each rep's Outlook calendar (set the rep's calendar to **Two-way Sync**). A synced meeting only counts when the contact carries a Prospect, Lead, Prequalified or Client tag; Client-tagged contacts count as client meetings. Internal and personal appointments are skipped and never stored.
- Only contacts with a funnel tag are read, so a new person met through Outlook needs a tag before their activity counts.

## Forecast

Everyone signed in sees the Forecast for the whole team and for each person.

- **This month**, **Next 3 months** (this month and the three after it), **Full year** (January to December, ‹ › changes year), **Past years**: invoiced against target per year from the invoice file (load older invoice files under Settings > Data to add years).
- Four numbers: **Target**, **Closed won**, **Pipeline**, **Coverage** (pipeline ÷ what's still missing; aim for 3x). A Gong-style **Team** board shows the same per person.
- **Closed won** = invoiced for past months; for this month the larger of invoiced and won deals due; for future months won deals due (agreements spread as deposit + instalments).
- **Pipeline** = quoted deals (steps 6-7) in the month they would invoice. It should be 3x the gap to budget. Quoted deals with no close date count in this month and are flagged.
- The top line also says how much of the pipeline is with new clients (no `Client` tag on the contact and never invoiced before the deal).
- Commit / Best case are left out on purpose until the pipeline is clean (review end March 2027).
- **What changed this week**: the app copies every deal on Friday from 06:00 (and once at the start as a baseline) into `forecast_snapshots`, then lists deals added, won, lost, moved to another month or changed in value since the last copy. Reps don't submit anything.

## Sales Radar

Colleen Francis, Nonstop Sales Boom ch. 2 (pp32-46). Tab **Radar** under This week; everyone sees the team and each person (performance is public). Nothing is typed in: it is drawn from the CRM tags and deals and the invoice file.

| State | Who is in it | Rings (outside in) |
|---|---|---|
| Attraction | New companies on the work list (Prospect, Lead, Prequalified tags) and deals at steps 1-2 | Prospect, Lead, Prequalified |
| Participation | New companies with a deal from step 3 (Qualification), and new clients won in the last 4 months | Qualifying (3), Solution and evaluation (4-5), Quote out or won (6-8) |
| Growth | Existing clients (Client tag, or invoiced before the deal): their deals, and clients invoiced over R25 000 in the last 12 months with no deal open (outer ring) | No deal open, Qualifying, Solution and evaluation, Quote out or won |
| Leverage | Every client (over R25 000 in 12 months, or a new client won recently): how far each has come as an advocate (pp38-39, 43). Tags on a client contact: `leverage asked`, then `referral given`, `testimonial`, `reference`, `case study`; a deal whose Source names the client ("Barko Referral") also counts | Not asked yet, Asked, Gave a referral, testimonial or reference, Case study or speaks for us |

- Dot size = rand value (the deal, or 12 months' invoicing for a client with no deal open). Dashed = no call or email in 14 days. Colour = the person (the deal or contact owner; for an account, whoever invoiced it most).
- Company names are matched between finance and the CRM on the trading-as name, a whole-word prefix, or the same distinctive first word (`lib/radar.js`, `accountBook`). Clients under R25 000 (mostly individual learners) are counted, not plotted.
- **Tunnel vision check** (pp25-31) per person: too much prospecting, closing or farming, and money on the table.
- Benchmarks per state (pp40-43), including **Return on client relationship** (12 months' invoicing plus deals the client referred), and the **Top 10 Growth prospects** (p42) with each client's Leverage status.
- Referrers who are not clients (e.g. One Insurance) are **referral partners**: listed under Leverage, not plotted.
- **ROCR matrix** (ch 11): each client's Return on Client Relationship (bought over the years + business referred; ★ tag `key brand`), placed by retention (two or more years or programmes, a repeat deal, or billed over 6+ months) against referral: Dynamic, Missed opportunity, Flash in the pan, Transient. Review the top 10 every January.
- **Leverage KPIs**: asks this month (date the `leverage asked` tag first appears, kept in `prospects.tag_dates`), 30-day check-ins (a `Survey:` note on the client contact after a win), clients contacted in the last 30 days and advocates looked after this quarter (`client_touches`: calls, emails and notes with Client-tagged contacts, kept apart from prospecting attempts), client events this quarter (CRM calendar named **Client event**), referral close rate against other sources, share of new deals from referrals or "Client event", clients in Dynamic.
- **How to ask** guide on the page, and a next step on every Leverage dot.

## Run

```
npm install
npm test
npm start
```

## Environment variables

| Name | Value |
|---|---|
| `CRM_TOKEN` | CRM Private Integration token (read: opportunities, users, locations/custom fields) |
| `CRM_LOCATION_ID` | `T3PISLYvejpgBrK9M0y5` |
| `CRM_PIPELINE_ID` | `xETNL1EiG2BEAjrzx0tT` |
| `SUPABASE_URL` | `https://etqvfrmelyqbdbqpikuz.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key (safe for the browser) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase secret key (server only) |
| `MANAGER_EMAILS` | `glen.davies@bsi-institute.co.za` (comma separated) |
| `ALLOWED_EMAIL_DOMAIN` | `bsi-institute.co.za` |

## Sign-in

Supabase magic link. In Supabase → Authentication → URL Configuration, set the Site URL to the dashboard address and add it to Redirect URLs.

## Agreements billed monthly (SLA / MSA)

One deal per agreement in BSI Sales FY27, valued at the full contract (excl VAT), with the SLA or MSA attached in **Quote (PDF)**. Three fields set the billing:

| Field | Example | Blank means |
|---|---|---|
| Billing Start | 1 Feb 2027 | close date, else month won |
| Deposit % | 30 | 100 (once-off) |
| Instalments | 12 | 1 (once-off) |

Schedule: start month = deposit + first instalment; then one instalment a month for the rest. Win rate, average deal and Signed count the full value once. Pipeline coverage and Expected invoicing use the monthly schedule.

## Finding new clients and meetings

CRM key scopes needed (read): contacts, locations/tags, calendars, calendars/events, conversations, conversations/message. Plus opportunities write (already set).

- Tags on the contact: `Prospect`, `Lead` (creates the deal at step 1), `Prequalified` (moves it to step 2), `Not a fit`, `Client`. Tags already on contacts when this starts are recorded but not dated or turned into deals.
- Attempts: a contact note starting with `Call` (Linkus calls) or `Email` (emails sent from Outlook, until Outlook email sync is on), plus emails, WhatsApps, SMS and calls sent from the CRM.
- Meetings: CRM calendars named `New meeting` and `Client meeting`. A booking counts as held once its time has passed, unless cancelled or no-show.
- Needs worked back from the target with Nonstop Sales Boom p54 ratios (70% new, 38%, 39%, 29%), editable under Settings > Ratio overrides or in the plan.

## How the app is laid out (Dec 2026)

The top bar is grouped by when you use it:

- **Today**: Work list, My figures (daily)
- **This week**: Dashboard (Monday), Forecast (Friday call), Team
- **The year**: Goals (Sales Manager), Plan, Review (reps see "My plan" and "My review")

The app opens on the right page for the day (South African time): Monday opens the Dashboard,
Friday opens the Forecast, Tuesday to Thursday open the Work list, weekends open My figures.
A "Start here" line under the top bar shows the steps for the day; in the last days of the
month it adds the monthly review.

**Performance is public, feedback is private.** Everyone signed in sees the team's and each
person's figures (My figures/Team, Dashboard, Forecast). Work lists, plans and reviews
(coaching) stay private: a rep sees only their own. The Team view compares people fairly:
% of their own target and % of their own activity plan (calls and emails, new-client meetings,
quotes), not rands.

**View as (Sales Manager only).** Your name menu > "See the app as" opens a separate tab showing
exactly what that person sees. Nothing can be changed in that view.
