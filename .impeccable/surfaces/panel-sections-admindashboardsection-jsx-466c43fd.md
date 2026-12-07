---
version: 1
slug: "panel-sections-admindashboardsection-jsx-466c43fd"
primary_target: "src/components/admin-panel/sections/AdminDashboardSection.jsx"
related_targets: ["src/components/agent-portal/AgentHome.jsx","src/components/panel/SharedPanelShell.jsx"]
---

# Operator dashboards: Admin panel + Agent portal

Mode: Operate. Build path: code-led (Operate surface; no comp round).
Audience: admins on desktop working the queues; field agents on phones outdoors, Bangla first.
Job: see what needs action now and act on it in one tap; agents see their open leads first, then money.
Constraints: bilingual en/bn, admin-controlled dark mode, permissions gating, no chart library.

## Direction contract

THESIS: The dashboard is the promo cover turned into a control room: the number that needs action is printed the way the cover prints "৫০% ছাড়ে", large and in gold on a teal field. Refuses the category default of four equal white KPI cards in a row.

OWN-WORLD: Cover palette. Logo teal #1c7972 fields, deep navy ink #13283f chrome (sidebar and agent header, like the cover's bottom strip), gold #c99a2e for the urgent number, offer red #bf3622 only for overdue/missed deadlines/strikes/low trust/negative/failed; gold also marks an approaching (not yet missed) deadline, cool white #f3f8fa ground with one fine wave line in the hero band. Poppins/Hind Siliguri, tabular figures, 12/16px radii, no side-stripes, no eyebrows.

STORY: The admin opens the panel, reads "Needs action now" with its three counts, and clicks one to land in that queue. The agent opens the portal, sees how many leads are theirs, taps "Open my leads", then checks payable money and withdraws.

FIRST VIEWPORT: Admin (1440): navy sidebar left; top of content a full-width teal band, left two-thirds hold four gold counts (listings to review, customer orders, top-ups to verify, feedback) at 48px each linking to queues, right third shows today's listings and orders on teal-dark; below, a compact totals strip, then counters and report. Agent (390): navy header; teal band with "my open leads" at 48px, pool/done beside, gold 48px button inside the band; money card next.

FORM: Pinned whole by the owner. seed: none (pinned): "chnage brand colours to this back cover photos.. all the theme of the change to this cover phtoos colour"; confirmed answers: "admin hero = work waiting (pending review, customer orders, payments, feedback)", "agent hero = leads first, money second", "boldness = full cover look (navy sidebar/header, teal hero bands, gold numbers, red for urgent, wave lines)".

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
