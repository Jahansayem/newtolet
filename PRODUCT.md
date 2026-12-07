# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Renters and owners in Bangladesh** use the public site (newtolet.com) to find and list family homes, shops, sublets, bachelor rooms, hostels and offices.
- **The owner and a few staff** run the admin panel (`/admin`, admin.newtolet.com). The owner has full access; each staff member owns one duty and signs in with a role limited to it. They use it on a desktop for longer working sessions and on a phone during the day to check queues and approve things.
- **Field agents** use the agent portal (`/agent`, agents.newtolet.com) on phones in the field, often outdoors. They claim customer leads, submit listings, earn commission and request payouts. The portal is Bangla first.

## Product Purpose
A rental marketplace that connects property owners with tenants. Paid house-finding orders are backed by a 7-day full-money-back guarantee. Success for the operator surfaces means the queue never goes stale, and agents always know which lead to work and how much they are owed.

## Operating Context
- Admin staff open the panel to clear what is waiting. Three jobs must never wait, and come first:
  1. **Field agents:** approve or reject KYC applications, place paid orders as leads, and pay agents (weekly batch and withdrawal requests, each marked paid only with a TrxID).
  2. **Listing review:** approve or reject new listings, including those submitted by field agents, so what customers see is real and current.
  3. **Paid orders and payments:** verify payments and get a paid house-search customer served inside the 7-day refund window.
- Other admin work follows these: refunds and disputes, feedback, inquiries, cover photos and promo content, credit pricing, settings and the audit log. Items waiting more than 24h are overdue.
- Agents work in this order: claim or receive leads by district and sub-district, submit listings, earn ৳ commission (held 12h), and withdraw to bKash or Nagad (paid manually with a TrxID).
- An admin-controlled site-wide dark mode applies to every surface.

## Capabilities and Constraints
- Stack: Next.js app router, React, Tailwind v4 tokens in `src/index.css`, daisyUI (light only), and Supabase. No chart library.
- The UI is bilingual (en / bn). Poppins carries Latin and Hind Siliguri carries Bengali.
- Money is shown in taka (৳).
- Admin access is by role: super admin, moderator, finance, support and content manager. Each role sees only the sections its permissions allow (`src/lib/adminPermissions.js`; the database enforces the same matrix). Only finance and super admin can pay agents; only super admin can change commission settings.
- Every admin action that changes data is written to the audit log with who did it and why; rejections, suspensions, strikes and payouts require a reason or a TrxID.
- The admin panel is English only. The public site and the agent portal are bilingual.

## Brand Commitments
- The name is New Tolet / NewTolet, with the tagline "Find homes smartly".
- **Palette pinned by the owner (Dec 2026):** the promo cover photo (`cover-photos/promo/promo_1796546566382_v8w3wac.webp`). It uses logo teal, deep navy ink, gold highlight, offer red, and a cool white ground with fine wave lines. It applies site-wide.
- The logo is teal and navy (recoloured from the older blue art).

## Evidence on Hand
- Real offer copy from the cover: 50% off booking, ৳1000 → ৳500, and the 7-day money-back guarantee.
- No testimonials, press or metrics may be fabricated.

## Product Principles
- On operator surfaces, the number that needs action comes first.
- Agents work on phones outdoors, so they need large targets, high contrast and Bangla first.
- Money is never ambiguous: payable, pending and paid are always distinct.
- The three never-wait admin jobs must be doable on a phone, not only on a desktop.

## Accessibility & Inclusion
- Text contrast must meet WCAG AA in both light and dark themes.
- Bengali rendering must be first-class.

<!-- Admin users, devices and the three never-wait jobs were confirmed by the owner on 7 Dec 2026. The rest is inferred from repo docs (PRD.md, prd-field-agents.md) and the owner's answers in the Dec 2026 redesign session; the full init interview was not run. Undecided: which staff member holds which role. -->
