# BSI Sales KPI

Live sales dashboard for the BSI Sales FY27 pipeline (Pipeline 3.0, Nonstop Sales Boom).

- **My figures**: each rep's own numbers. **Team** and **One rep**: Sales Manager only.
- **Targets**: the Sales Manager types one rand budget per rep per month. Meetings, quotes and deals needed are worked out from the ratios.
- Ratios (average deal, win rate, meetings per quote) come from the last 12 months: the rep's own once they have 5 decided quotes, otherwise the team's, otherwise starting estimates. The Sales Manager can override any ratio.
- Click any number to see the deals behind it, each with **Open in CRM**.
- New CRM users appear automatically after the next refresh (every 10 minutes).
- Invoiced figures come from the `invoices` table (loaded from the finance invoice file).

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
- Attempts: a contact note starting with `Call` (Linkus calls), plus emails, WhatsApps, SMS and calls sent from the CRM.
- Meetings: CRM calendars named `New meeting` and `Client meeting`. A booking counts as held once its time has passed, unless cancelled or no-show.
- Needs worked back from the target with Nonstop Sales Boom p54 ratios (70% new, 38%, 39%, 29%), editable under Settings > Ratio overrides or in the plan.
