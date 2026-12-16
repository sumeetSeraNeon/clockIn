# ClockIn Reports — Complete Study Guide

A deep walkthrough of how Reports works end to end: what you see on the UI, what each number means, which APIs run, how the backend calculates them, and how the frontend wires it together.

> **Code map**
>
> - Frontend page: `clockin-web/src/app/(app)/reports/page.tsx`
> - Frontend panels: `clockin-web/src/components/reports/`
> - Frontend hooks: `clockin-web/src/lib/use-reports.ts`
> - Backend routes: `clockin-api/src/reports/reports.controller.ts`
> - Backend logic: `clockin-api/src/reports/reports.service.ts`
> - Query DTOs: `clockin-api/src/reports/dto/report-query.dto.ts`
> - Types: `clockin-web/src/types/api.ts`
>
> There is also a shorter API note at `clockin-api/docs/reports.md` — this guide is the fuller study version and reflects the current pagination / expand / chart work.

---

## Table of contents

1. [Big picture](#1-big-picture)
2. [Who can see what](#2-who-can-see-what)
3. [Architecture & data flow](#3-architecture--data-flow)
4. [Shared filters](#4-shared-filters)
5. [API catalogue](#5-api-catalogue)
6. [Tab: Summary](#6-tab-summary)
7. [Tab: Detailed](#7-tab-detailed)
8. [Tab: Utilisation](#8-tab-utilisation)
9. [Tab: Budget](#9-tab-budget)
10. [Tab: Approvals (Reports)](#10-tab-approvals-reports)
11. [Tab: Change Requests (CR)](#11-tab-change-requests-cr)
12. [Charts, tooltips & pagination](#12-charts-tooltips--pagination)
13. [Expand panels & detail APIs](#13-expand-panels--detail-apis)
14. [Money, rates & formulas](#14-money-rates--formulas)
15. [CSV export](#15-csv-export)
16. [Related: Approvals page Log](#16-related-approvals-page-log)
17. [File map](#17-file-map)
18. [How to study / verify](#18-how-to-study--verify)

---

## 1. Big picture

Reports answers management questions from **approved time** (and some related ticket / capacity / approval data):

| Question | Tab |
|----------|-----|
| How many hours did we do? Billable vs not? Who / which project / client / dept? Are we making margin? | **Summary** |
| Show me every approved time line | **Detailed** |
| Are people at capacity this month? | **Utilisation** |
| Are projects burning their hour budget faster than the calendar? | **Budget** |
| How is the timesheet approval pipeline looking? | **Approvals** |
| How are Change Requests performing (value, aging, cost of hours)? | **Change Requests** |

**Core rule for hours/money rollups:** Summary, Detailed, Utilisation tracked time, Budget actuals (default), and CR profit all use **approved** time lines unless a tab explicitly says otherwise (Budget can switch to pending/all; Approvals deals with slices, not billable hours).

Draft and rejected time do **not** inflate Summary hours or revenue.

---

## 2. Who can see what

### Permission to open Reports

Every reports API requires **`report:view`**.

| Role (typical) | `report:view` | What they see |
|----------------|---------------|---------------|
| Member | No | Reports page unavailable |
| Project manager / team manager | Managed scope | Rows for people/projects they manage (visibility rules) |
| Admin / owner | All | Full org (within filters) |

Visibility is enforced in the API via `VisibilityService` (`timeLineReportWhere`, `projectWhere`, `ticketWhere`) — not only in the UI.

### Commercial (money) vs hours-only

**Commercial** = the response includes £ / rates / margin fields.

Backend flag: `resolveCommercial()` in `reports.service.ts`:

1. Caller has **`rate:view`** (admin/owner) → commercial.
2. Else caller has `report:view` **and** org setting **`managersCanSeeMargin === true`** → commercial.
3. Else → hours-only; money fields are `null` / omitted.

On the web, the page also checks `rate:view` or `organisation.managersCanSeeMargin` before showing commercial columns (`showCommercial`).

**What stays visible without commercial access:** hours, counts, statuses, utilisation %, budget burn %, approval pipeline, CR counts/aging.

**What is hidden:** revenue, cost, margin, bill rates, CR sold value totals, budget £ / forecast margin.

---

## 3. Architecture & data flow

```
┌─────────────────────┐     filters + tab      ┌──────────────────────┐
│  reports/page.tsx   │ ─────────────────────► │  use-reports hooks   │
│  tabs + filter bar  │                        │  GET /api/reports/*  │
└─────────┬───────────┘                        └──────────┬───────────┘
          │                                               │
          ▼                                               ▼
┌─────────────────────┐                        ┌──────────────────────┐
│  *ReportPanel.tsx   │ ◄──── JSON payload ────│  ReportsService      │
│  KPIs, charts,      │                        │  Prisma + rates +    │
│  tables, expand     │                        │  visibility          │
└─────────┬───────────┘                        └──────────────────────┘
          │ expand row
          ▼
┌─────────────────────┐
│  Detail panel       │ ─── lazy GET detail endpoint ───► same service
└─────────────────────┘
```

Important design choices:

1. **Main report payloads are mostly full aggregates** for the filter set (except Detailed, which is server-paginated). Charts and KPI cards always use the **full** payload.
2. **Tables** (except Detailed) are paginated **in the browser** with `useClientPagination` so paging a table does not change totals/charts.
3. **Expand panels** call a **second** API only when opened, so the main report stays lighter.

---

## 4. Shared filters

### Shared filter bar (Summary, Detailed, Budget, Approvals, CR)

Defined on the reports page; default date range is typically **this week**.

| Control | Meaning |
|---------|---------|
| Date preset / From–To | Inclusive calendar range for the tab’s rules (see each tab — CR and Approvals interpret dates specially) |
| Client (multi) | Limit to those clients |
| Project (multi) | Limit to those projects (options pruned when clients selected) |
| Department (multi) | Limit people (and CR tickets by dept); clearing depts clears invalid people |
| Person (multi) | Limit to those users |

**Tab-specific extras on the same bar:**

| Control | Tab |
|---------|-----|
| Group by (project / client / person / department) | Summary |
| Task + Billable (all / billable / non-billable) | Detailed |
| Time status (approved / pending / all) | Budget |
| Slice status (all / waiting / approved / rejected) | Approvals |

**Special:** if exactly **one** department is selected, a **Department roster** panel can appear above the tab (`GET /departments/:id/roster`).

### Utilisation has its own filters

Utilisation does **not** use the shared date range. It uses:

| Control | Meaning |
|---------|---------|
| Month (`YYYY-MM`) | Capacity month |
| Client / Project / Department / Manager / Person | Single-select (or “all”) |

---

## 5. API catalogue

Base path: `/api/reports`. Auth: Firebase Bearer + org membership. Permission: `report:view` on every route.

| Method | Path | Query highlights | Purpose |
|--------|------|------------------|---------|
| `GET` | `/reports/summary` | `dateFrom`, `dateTo`, `groupBy`, client/project/user/department/task ids | Grouped hours (+ money if commercial) |
| `GET` | `/reports/detailed` | dates + filters + `page`, `pageSize`, `billable` | Paginated approved lines |
| `GET` | `/reports/budget` | dates, `entryStatus`, project/department ids | Project budget vs actuals |
| `GET` | `/reports/utilisation` | `yearMonth`, optional singular filters | People utilisation |
| `GET` | `/reports/approvals` | dates, `status`, project/user/department ids | Approval slices + counts |
| `GET` | `/reports/approvals/:sliceId` | path UUID | Expand one slice |
| `GET` | `/reports/cr` | dates + client/project/user/department ids | CR dashboard |
| `GET` | `/reports/cr/:ticketId` | same date/filters as CR list | Expand one CR |

Singular + plural query ids are merged (`clientId` + `clientIds`, etc.) via `resolveIds`.

---

## 6. Tab: Summary

**Panel:** `ReportSummaryPanel.tsx`  
**Hook:** `useReportSummary` → `GET /reports/summary`  
**Extra fetches:** the page also loads summary with other `groupBy` values (project, task, user, department, client) and utilisation for the “To” month — used for top rankings and side tables.

### What “approved” means here

Only time lines whose parent entry (and line) status is **approved** count toward Summary hours and money.

Separately, the API may return **pending minutes** = time still in **submitted** status (awaiting approval). That shows as a banner, not in the main approved totals.

### KPI cards (from `report.totals`)

| UI label | Meaning | Source |
|----------|---------|--------|
| Approved hours | Total approved minutes in range | `durationMinutes` |
| Billable | Approved billable portion | `billableMinutes` (+ % of approved) |
| Non-billable | Rest of approved | `nonBillableMinutes` |
| Revenue | £ from billable approved hours × bill rates | commercial only |
| Cost | £ from approved hours × cost rates | commercial only |
| Margin / Margin % | Revenue − cost; % of revenue | commercial only |

### Banners you might see

- Time waiting for approval (pending minutes)
- Unrated billable minutes (no bill rate found)
- Uncosted minutes (no cost rate found)
- Reconcile warning if group sums disagree with org totals (department grouping can legitimately double-count people in multiple depts)

### Profitability / Breakdown table

- One row per **group** (whatever `groupBy` is: project, client, person, department, …).
- Columns: label, hours, share of org hours; if commercial → revenue, cost, margin, margin %.
- **Client-paginated** (25 per page). Charts still use all groups.
- Anchor id often used by chart footnotes: `#summary-profitability-table`.

### Top performance

Two rankings: **Departments** and **People**.

Metric switch (approved hours / billable / utilisation / profitability):

| Metric | How ranked |
|--------|------------|
| Approved / billable | From summary groups for user/department |
| Utilisation | From utilisation API for the “To” month; dept = average of members’ % |
| Profitability | Margin from groups (commercial only) |

UI: **Top / Bottom** toggle, fixed **7** rows (not the full ChartControls limit picker).

### Billable mix (donut)

Billable vs non-billable **minutes**. Tooltip shows hours.

### Hours by {groupBy} (bar chart)

- Stacked / grouped hours by the selected group.
- **ChartControls:** Top/Bottom, sort (total / billable / non-billable / revenue / margin), count 5/7/10 (default **7**).
- Footnote: “Showing top 7 of N · View all in table”.
- Labels may be truncated; tooltip shows the **full name**.

### Billable by project / by task

Expandable section. Tables use the fixed groupBy fetches (project and task). Client pagination **10** per page (side-by-side).

### Client profitability (commercial)

Independent of Group by. Sorted by margin. Client pagination **10**.

### Backend sketch

1. Load approved lines via visibility + filters (`fetchLines`).
2. Optionally sum submitted pending minutes.
3. Group by `groupBy` key (project id, client id, user id, …).
4. If commercial, for each line look up bill/cost rates → accumulate revenue/cost.
5. Build `totals`, `groups`, reconcile metadata.

---

## 7. Tab: Detailed

**Panel:** `ReportDetailedTable.tsx`  
**Hook:** `useReportDetailed` → `GET /reports/detailed`

### Meaning

A **line-level** list of approved time in the range. This is the audit / drill-down table.

### Columns

| Column | Meaning |
|--------|---------|
| Date | Entry date |
| Person | Who logged it |
| Client / Project / Task | Allocation |
| Duration | Line minutes |
| Billable | Yes/No |
| Revenue / Rate (commercial) | Money for that line, or “Unrated” if no bill rate |

### Pagination

**Server-side.** Page size **25**. Changing filters resets to page 1.

Unlike other tabs, exporting CSV exports **the current page only** (the UI warns about this).

### Backend sketch

Paginated `timeLine` query with the same visibility/filters as Summary, `entryStatus` approved, optional `billable` filter. Each row may include rate/revenue if commercial.

---

## 8. Tab: Utilisation

**Panel:** `UtilisationPanel.tsx`  
**Hook:** `useReportUtilisation` → `GET /reports/utilisation`

### Business meaning

For one calendar month: how much of each person’s **available capacity** was used by **approved** tracked time.

### Formula

```
leaveHours     = leaveDays × 8
availableHours = plannedHours − leaveHours
utilisationPct = trackedHours / availableHours × 100
```

- **plannedHours** comes from organisation utilisation capacity for that month (`utilisation_months`). If missing → UI shows “Set monthly capacity” (`missingCapacity`).
- **trackedHours** = approved time in that month (client/project filters affect tracked only, not who appears in the people list).
- If `availableHours ≤ 0`, utilisation % is treated as missing (“No capacity” band).

### UI pieces

#### Spread chart

Fixed bands (not Top/Bottom N):

| Band | Rule |
|------|------|
| Under 50% | util &lt; 50 |
| 50–80% | 50 ≤ util &lt; 80 |
| 80–100% | 80 ≤ util ≤ 100 |
| Over 100% | util &gt; 100 |
| No capacity | null / non-finite util |

**Click a bar** → filters the people table to that band (chip to clear).  
Helpers: `lib/utilisation-ranges.ts`.

#### Top 7 / Bottom 7

Side-by-side small charts. Toggle **People** vs **Departments** (dept = average util of members in that department, using the `members` prop from the page).

#### People table

| Column | Meaning |
|--------|---------|
| Name | Person |
| Planned / Leave / Available | Capacity math |
| Tracked | Approved hours |
| Util % | Result |

Supports search (name/email), department filter, sort by name / available / tracked / util, **client pagination 25**.

### Backend sketch

1. Load capacity for `yearMonth`; if none → empty + `missingCapacity`.
2. Resolve visible active memberships (scope).
3. Sum approved minutes per user in month; load leave days.
4. Compute util % with `utilisationFromHours` (`utilisation-math.ts`).

---

## 9. Tab: Budget

**Panel:** `BudgetReportPanel.tsx`  
**Hook:** `useReportBudget` → `GET /reports/budget`

### Business meaning

For each visible project: hour budget vs actual hours in the date range, compared to how far the project calendar has progressed (“timeline”).

### Key metrics

| Field | Meaning |
|-------|---------|
| `budgetHours` | Planned hour budget on the project |
| `estimatedHours` | Sum of task estimates |
| `actualHours` | Hours in range (status depends on Time status filter) |
| `budgetBurnPct` | `actual / budget × 100` |
| `timelineElapsedPct` | How far start→end has progressed as of `dateTo` |
| `burnSignal` | Health label (see below) |

### Burn signals

| Signal | Rule (approx.) |
|--------|----------------|
| `on_track` | Burn is not far ahead of timeline (≤ ~10 percentage points) |
| `watch` | Burn leads timeline by ~10–25pp |
| `overrunning` | Burn leads by &gt;25pp **or** actual &gt; budget |
| `unknown` | Missing budget and/or dates |

### Time status filter

| Value | Lines included |
|-------|----------------|
| `approved` (default) | Approved only |
| `pending` | Not approved |
| `all` | No status filter |

### KPIs

- Project counts, how many have hour budgets, over-budget counts, signal breakdown.
- Commercial: project value, recognised revenue, resource cost, forecast margin (Σ value − Σ cost style rollups).

### Budget burn chart

- Only projects **with** `budgetHours`.
- Bars: Budget burn % vs Timeline %.
- **ChartControls** default sort **risk** = `budgetBurnPct − timelineElapsedPct` (most at risk first). Also sort by burn % or name. Default limit **7**.

### Projects table

Client pagination **25**. Expanding a project shows nested **tasks** already included in the list response (no second API).

Flags you may see: over estimate, over budget, under-estimate tasks.

### Note on filters

Budget API focuses on **project / department** filters. Client and person multi-filters on the shared bar may not all be sent to `/reports/budget` the same way as Summary — check `useReportBudget` if debugging missing rows.

---

## 10. Tab: Approvals (Reports)

**Panel:** `ApprovalsReportPanel.tsx`  
**Hook:** `useReportApprovals` → `GET /reports/approvals`

This is **not** the Approvals page where you approve/reject. It is a **report** of timesheet period **slices** (per person × project approval units) overlapping the date range.

### Pipeline (donut)

Counts from `report.counts`:

| Slice | Meaning |
|-------|---------|
| Waiting | `submitted` — awaiting decision |
| Approved | Fully approved for that project slice |
| Rejected | Rejected |

### Waiting backlog age

For **submitted** slices only, days since `submittedAt`:

- 0–2 days  
- 3–7 days  
- 8+ days  

### Slices table

| Column | Meaning |
|--------|---------|
| Member | Who submitted |
| Client / Project | Slice project (+ client) |
| Manager | Project owner (expected approver context) |
| Period | Period start–end |
| Hours | Sum of non-draft lines for that user/project/period |
| Status | Waiting / Approved / Rejected |
| Submitted / Decided | Timestamps |
| Decided by | Latest decision’s approver when present |
| Days / Reason | Waiting days or turnaround; rejection reason truncated (full in expand) |

Client pagination **25**. KPIs/charts use all slices.

### Expand

Loads `GET /reports/approvals/:sliceId` → lines + decision history (`SliceDetailPanel`).

### Backend sketch

1. Find slices whose timesheet **period overlaps** the date range (not merely “submitted on that day”).
2. Filter by status / project / users (dept → user union).
3. Apply project visibility.
4. Batch-sum minutes (`sumSliceMinutes` in `slice-detail.ts`).
5. Attach latest approval decision per slice.

---

## 11. Tab: Change Requests (CR)

**Panel:** `CrReportPanel.tsx`  
**Hook:** `useReportCr` → `GET /reports/cr`

CRs are tickets with `ticketType = change_request`.

### Hybrid date rules (important)

| Part of the UI | Which CRs / time |
|----------------|------------------|
| Value KPI cards + Approval mix | CRs **opened** in the date range (`openedAt` else `createdAt`) |
| Open CR aging | Still-**open** CRs (not closed/resolved/legacy), **any** open date; age vs now |
| Hours / person & dept profit | **Approved** time on CR tickets **logged** in the date range |
| Ticket table | Opened in range **or** has approved CR time in range |

**Person filter** scopes **time** (and thus hours/cost charts), not the value KPI ticket set the same way department filters tickets.

### KPI cards

Opened-in-range totals split by CR approval status (`pending`, `approved`, `hold`, `in_delivery`, `rejected`). Commercial shows £ from `crValue`; otherwise counts.

### Approval mix (donut)

Opened-in-range by approval status. Tooltip: count, % of total, value (if commercial).

### Open CR aging (bars)

Buckets: 0–30 / 31–60 / 61–90 / 90+ days.  
Tooltip: open count, value, and up to **3 top CR references** (`topRefs`).

### Person / Department profitability charts

Approved CR time in range. ChartControls (hours / revenue / cost / margin). Default top **7**.

### Change Requests table

| Column | Meaning |
|--------|---------|
| CR | Reference + title link to ticket |
| Client / Project | Ownership |
| Approval | CR approval status |
| Status | Ticket workflow status |
| Age | Days since opened |
| Hours | Approved minutes in range on that CR |
| Value / Cost / Margin (commercial) | Sold `crValue` vs cost of approved hours |
| Signal | Healthy / Thin (cost ≥ ~85% of value) / Overrun (cost &gt; value) |

Client pagination **25**. Expand → `CrDetailPanel`.

### Expand panel contents

`GET /reports/cr/:ticketId?dateFrom&dateTo` (+ optional filters):

- Full title & description  
- Opened / due / resolved / closed  
- Value, cost, margin, margin % (if commercial)  
- Hours by person  
- Up to 10 recent approved lines in range  

Hours/cost in the panel are meant to **match** the table row because they reuse the same approved-line filters.

---

## 12. Charts, tooltips & pagination

### ChartControls (`ChartControls.tsx`)

| Control | Options | Default |
|---------|---------|---------|
| Order | Top / Bottom | Top |
| Sort | Per-chart metrics | First option / panel default |
| Count | 5 / 7 / 10 | **7** |

Settings are **local React state** — not stored in the URL and not persisted.

### selectChartRows (`chart-selection.ts`)

1. Drop rows with null / non-finite metric.  
2. Sort descending (top) or ascending (bottom).  
3. Ties keep original order.  
4. Take first `limit` rows.  
5. Return `{ rows, total }` so footnotes can say “7 of 42”.

### ChartTooltip

Shared white card: title, optional colour swatch, label/value rows with `whitespace-nowrap` so currency does not wrap oddly.

### Pagination summary

| Place | Client or server | Page size |
|-------|------------------|-----------|
| Detailed | Server | 25 |
| Summary profitability | Client | 25 |
| Summary billable side tables | Client | 10 |
| Summary client profit | Client | 10 |
| Utilisation people | Client | 25 |
| Budget projects | Client | 25 |
| Approvals report | Client | 25 |
| CR tickets | Client | 25 |
| Approvals page Log | Server | (page const on that page) |

`useClientPagination` resets to page 1 when `resetKey` (usually filters + length) changes, and clamps if the page would be empty.

---

## 13. Expand panels & detail APIs

| Where | Component | API |
|-------|-----------|-----|
| Reports → Approvals row | `SliceDetailPanel` | `GET /reports/approvals/:sliceId` |
| Approvals page → Log row | `SliceDetailPanel` | `GET /timesheets/approvals-log/:sliceId` |
| Reports → CR row | `CrDetailPanel` | `GET /reports/cr/:ticketId?dateFrom&dateTo` |
| Reports → Budget row | Inline task list | None (tasks already in payload) |

### Slice detail payload (`SliceDetailResponse`)

- Client, project, period  
- **Lines:** non-draft (submitted/approved/rejected) for that user + project + period  
- **History:** approval decisions newest first (decision, approver, reason, time)

Shared loader: `clockin-api/src/timesheets/slice-detail.ts` (`loadSliceDetail`, `sumSliceMinutes`).

Reports approvals detail re-checks **project visibility** and returns 404 if the caller cannot see that project.

---

## 14. Money, rates & formulas

### Rate lookup (simplified)

`RatesService.lookup` picks the best matching rate by specificity, e.g.:

`task > project+user > project > client > user > organisation`

Then newer `effectiveFrom` wins ties.

### Formulas

| Concept | Formula |
|---------|---------|
| Hours | `minutes / 60` |
| Line revenue | Billable only: `billRate × hours` |
| Line cost | `costRate × hours` (billable + non-billable when costing) |
| Margin | `revenue − cost` |
| Margin % | `margin / revenue × 100` (if revenue &gt; 0) |
| Budget burn % | `actualHours / budgetHours × 100` |
| Utilisation % | `tracked / (planned − leaveDays×8) × 100` |
| CR margin vs value | `crValue − costOfApprovedHours` |

### What “approved_only” revenue means

Summary exposes a policy that revenue is recognised from **approved** time only — not draft or waiting.

---

## 15. CSV export

From the reports page Export button:

| Tab | Exported rows |
|-----|----------------|
| Summary | All groups in the current summary response |
| Detailed | **Current page only** |
| Utilisation | People (blocked if capacity missing) |
| Budget | Projects (+ commercial cols if allowed) |
| Approvals | All slices in the response |
| CR | Not available (error toast) |

---

## 16. Related: Approvals page Log

Path: Approvals → **Log** tab (`approvals/page.tsx`).

| Concern | Reports → Approvals | Approvals → Log |
|---------|---------------------|-----------------|
| Purpose | Analytical pipeline for a date range | Org-wide audit log (admin/owner) |
| List API | `GET /reports/approvals` | `GET /timesheets/approvals-log` |
| Pagination | Client (full list then page) | Server |
| Expand API | `/reports/approvals/:sliceId` | `/timesheets/approvals-log/:sliceId` |
| Expand UI | Same `SliceDetailPanel` | Same |

Log list already includes hours, approver, reason, and (with recent work) **client**; expand shows full lines + history.

---

## 17. File map

### Frontend

| File | Role |
|------|------|
| `app/(app)/reports/page.tsx` | Tabs, filters, CSV, hook wiring |
| `components/reports/ReportSummaryPanel.tsx` | Summary UI |
| `components/reports/ReportDetailedTable.tsx` | Detailed table |
| `components/reports/UtilisationPanel.tsx` | Utilisation UI |
| `components/reports/BudgetReportPanel.tsx` | Budget UI |
| `components/reports/ApprovalsReportPanel.tsx` | Approvals report UI |
| `components/reports/CrReportPanel.tsx` | CR dashboard UI |
| `components/reports/CrDetailPanel.tsx` | CR expand |
| `components/reports/ChartControls.tsx` | Top/Bottom/Sort/Count + footnote |
| `components/reports/ChartTooltip.tsx` | Shared tooltip |
| `components/approvals/SliceDetailPanel.tsx` | Slice expand (reports + log) |
| `components/common/ExpandableRow.tsx` | Chevron + detail row |
| `components/common/Pagination.tsx` | Prev/Next footer |
| `lib/use-reports.ts` | Fetch hooks |
| `lib/use-client-pagination.ts` | Client table paging |
| `lib/chart-selection.ts` | Top/bottom N selection |
| `lib/utilisation-ranges.ts` | Util bands |
| `lib/nivo-theme.ts` | Chart colours/theme |
| `types/api.ts` | Response types |

### Backend

| File | Role |
|------|------|
| `reports/reports.controller.ts` | HTTP routes |
| `reports/reports.service.ts` | All report calculations |
| `reports/dto/report-query.dto.ts` | Query validation |
| `timesheets/slice-detail.ts` | Minutes + slice expand payload |
| `auth/visibility.service.ts` | Who can see which lines/projects/tickets |
| `rates/rates.service.ts` | Bill/cost rate lookup |
| `utilisation/utilisation-math.ts` | Util % math |

---

## 18. How to study / verify

### Suggested reading order

1. This guide §§1–5 (big picture, access, APIs, filters).  
2. One tab at a time in the UI while reading that tab’s section.  
3. Open Network tab: confirm which `GET /api/reports/...` fires when you switch tabs.  
4. Expand a row: confirm a **second** request to a detail URL.  
5. Change ChartControls: bars change, KPI totals do not.  
6. Change table page: same — totals/charts unchanged.

### Quick mental checks

| Action | Expect |
|--------|--------|
| Page a CR table | Aging chart & KPI cards unchanged |
| Cap chart to top 5 | Footnote shows “5 of N” |
| Non-commercial user | No £ on Summary/Budget/CR |
| Utilisation with no monthly capacity | Empty state, not a blank chart |
| Approvals expand | Lines sum ≈ Hours column |
| CR expand | byPerson minutes sum ≈ Hours column |

### Local commands (dev)

```bash
# API
cd clockin-api
npm run build
npx jest

# Web
cd clockin-web
npx tsc --noEmit
npm test
npm run build
```

---

## Glossary

| Term | Meaning in ClockIn |
|------|--------------------|
| Time line | One allocation row under a time entry (project/task/ticket + minutes) |
| Time entry | A day’s timer/manual entry that owns one or more lines |
| Approved | Through submit + manager approve; counts in most reports |
| Submitted | Waiting for approval |
| Slice | Per-project approval unit for a timesheet period |
| Commercial | Response includes money fields |
| Group by | How Summary aggregates rows |
| Burn | Actual hours vs budget hours |
| Timeline % | Calendar progress of the project |
| CR | Change Request ticket |

---

*Last aligned with the Reports pagination, expand-detail, and chart-controls work. If behaviour and this guide disagree, trust the code paths listed in §17 and update this file.*
