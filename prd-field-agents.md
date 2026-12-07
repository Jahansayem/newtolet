# NewTolet Field Agent System — PRD (v1)

Date: 6 December 2026
Sources: *NewTolet Agent System Plan* (15-point blueprint), *NewTolet Master Plan Analysis* (88 items), and ten scoping decisions made by the product owner.
Related: `PRD.md` is the PRD for the whole platform. This document covers only the field agent system.
Status (6 December 2026): all five build steps of section 11 are implemented in code. Nothing is deployed and the SQL has not yet been run against a database. Where the build differs from this document, the difference is noted in section 12.

## 1. Goal

A human field agent can sign up, get approved, submit rental listings, take paid customer leads, earn commission and be paid. Every step is visible and controllable from the existing admin panel.

There are two interfaces:

- **Agent portal** at `agents.newtolet.com`: Bangla first, mobile first.
- **Admin panel** (existing): a new "Agents" group of sections.

### Not in v1

AI NID reading and face match, AI photo checks, live-camera-only capture, GPS-radius geofencing, owner OTP on listings, automatic bKash/Nagad disbursement, WhatsApp automation, masked calls, training video and quiz, native mobile app.

## 2. Decisions this PRD is built on

| # | Topic | Decision |
|---|---|---|
| 1 | Income streams | Listing unlock 50%, house-finding ৳200, ad commission 50%, referral bonus ৳50, two-level referral percentage |
| 2 | Referral percentage | Level 1 = 5%, Level 2 = 2% of the referred agent's earnings |
| 3 | KYC | Phone OTP, NID photo and selfie; an admin approves |
| 4 | Payout | Weekly batch and agent-requested withdrawal; both paid manually and recorded with a TrxID |
| 5 | Hold period | 12 hours |
| 6 | Unlock price | Unlocks are paid in credits; the agent's share is one fixed taka amount per unlock, set in admin (৳10) |
| 7 | Listing check | Admin review only |
| 8 | Lead routing | Agents claim from a pool, admin can assign, and the system routes by the district and sub-district the agent selected |
| 9 | Earn Money program | Replaced by the agent system; existing balances are carried over |
| 10 | Fraud control | Suspend, ban, freeze balance, manual strikes and an automatic trust score |

## 3. Agent portal (`agents.newtolet.com`)

| Screen | What the agent does |
|---|---|
| Sign up and KYC | Phone OTP, name, NID photo, selfie, payout number (bKash or Nagad), working districts and sub-districts, optional referral code. Status: Pending → Approved or Rejected (with reason). |
| Home | Sees account status, trust score, balances (Pending, Payable, Paid) and open leads. |
| Listings | Submits a listing: details, at least 4 photos, map pin, owner phone. Status: Draft → In review → Live or Rejected (with reason). |
| Leads | Sees paid house-finding orders in their areas, claims one, sends options, and enters the customer's 4-digit confirmation code to complete it. |
| Wallet | Sees every earning and its state, requests a withdrawal (minimum ৳200), sees payout history with TrxID. |
| Refer | Gets a personal referral code and link; sees referred agents and earnings from them. |
| Ad link | Gets a personal payment link and QR code for owner paid ads. |

An agent who is not yet approved can only see the KYC screen and their status.

## 4. Admin panel (new "Agents" group)

| Section | What the admin does |
|---|---|
| Agents | Lists agents; opens a detail view; approves or rejects KYC; suspends, bans, freezes balance; adds a strike with a reason; sees trust score history. |
| Agent listings | Works a review queue; approves or rejects with a reason; marks a listing as fake, which adds a strike. |
| Leads | Sees paid orders, the claiming agent and timers; assigns or reassigns an agent. |
| Payouts | Sees the ledger, the weekly batch and withdrawal requests; marks an item Paid only by entering a TrxID. |
| Agent settings (inside existing Settings) | Sets unlock price, house-finding fee, unlock and ad commission percentages, referral bonus, Level 1 and Level 2 percentages, referral duration, hold hours, minimum withdrawal, trust score rules and lead claim timeout. |

Every admin action is written to the existing audit log. Access uses the existing admin roles: moderators review listings and agents, finance handles payouts, super admin can do everything.

## 5. Commission rules

| Earning | Amount | Trigger |
|---|---|---|
| Listing unlock | Fixed taka per unlock, set in admin (৳10 at launch, about half of what an unlock costs the customer) | A customer spends credits to unlock the contact of a live listing the agent submitted |
| House-finding | ৳200 | The customer's confirmation code is entered for an order the agent claimed or was assigned |
| Ad commission | 50% of the ad price | An owner pays through the agent's payment link |
| Referral bonus | ৳50, once | The referred agent completes their first verified paid work |
| Referral Level 1 | 5% | Each earning of an agent you referred |
| Referral Level 2 | 2% | Each earning of an agent referred by your referee |

Rules:

- **Ledger states:** Pending (12 hours) → Payable → Paid. An entry is Paid only when it has a TrxID.
- **Clawback:** a refund or proven fraud creates a reversing entry. This can make a balance negative; the amount is recovered from later earnings.
- **Referral percentages** are paid by the platform on top of the referred agent's earning, not deducted from it. They apply for 6 months from the referred agent's approval (an admin setting; see open item 3).
- **One person, one account:** one NID and one payout number per agent, enforced in the database. Self-referral is rejected.
- **Duplicate listings** (same owner phone and location as a live listing) earn nothing; the reviewer rejects them.

## 6. Payouts

- **Weekly batch:** every Thursday the system creates a batch of all agents whose Payable balance is at or above the minimum withdrawal (৳200).
- **On request:** an agent at or above the minimum can request a withdrawal at any time.
- In both cases a finance admin sends the money by bKash or Nagad and records the TrxID. A frozen balance, a suspended agent or a trust-score hold blocks the payout.

## 7. Lead routing

1. A paid house-finding order is offered first to approved agents whose selected sub-district matches, ordered by trust score.
2. If nobody claims it within the claim timeout, it opens to every approved agent in the district.
3. The first agent to claim gets it, and only then sees the customer's contact details.
4. If the claiming agent sends no options within the response timeout, the lead returns to the pool and the agent's trust score drops.
5. An admin can assign or reassign at any point.

Agents are notified of new leads by SMS.

## 8. Trust and fraud

- **Trust score:** 0–100, starting at 100. It moves automatically on listing approvals and rejections, completed and expired leads, and upheld customer complaints. The amounts are admin settings.

| Score | Effect |
|---|---|
| 80–100 | Normal; first in line for leads |
| 50–79 | Warning shown to the agent; payouts held 72 hours |
| Below 50 | Automatic 7-day suspension |

- **Strikes:** an admin adds a strike with a reason. Three strikes suspend the agent and freeze the balance until an admin reviews.
- **Direct controls:** an admin can suspend, ban or freeze a balance at any time. A ban cancels unpaid earnings.
- Automatic and manual actions both appear in the agent's history and the audit log.

## 9. Replacing Earn Money

- The existing referral program stops accepting new earnings on launch day.
- Each existing wallet balance is carried into the agent ledger as an opening entry.
- The public Earn page points to the agent portal.
- The admin Referrals section is replaced by the Agents group.

## 10. Technical notes for the builder

- **Naming:** call the role *field agent* in code (`field_agents` table, `/agent` route). `users.role = 'agent'` is already the default for every signup, and "agent" in `supabase/functions/order-home` means the Muse AI chatbots.
- **Portal:** a new `app/agent/` route in the same static Next export, served on `agents.newtolet.com` by a new nginx site modelled on `scripts/deploy/nginx-newtolet-admin.conf` and `scripts/deploy/admin-subdomain.sh`. The build is static, so there is no host-based server routing.
- **Admin sections** follow the existing pattern:
  - an entry in `src/components/admin-panel/adminPanelConfig.js`
  - a `case` in `src/components/admin-panel/AdminPanelApp.jsx`
  - a component in `src/components/admin-panel/sections/` (model: `AdminPaymentLinksSection.jsx`)
  - a service in `src/services/admin/` (model: `paymentLinks.js`)
  - a permission key in `src/lib/adminPermissions.js`, with matching seeded rows
- **Reuse:**
  - permission and audit helpers: `admin_has_permission`, `assert_admin_permission`, `log_admin_action`
  - order assignment: `customer_orders.assigned_to` and `co_assign`
  - agent ad links: `payment_links`
  - notifications: `sms_outbox` and `supabase/functions/_shared/sms.js`
  - settings: `site_settings`
  - payouts: the existing `withdrawal_requests` flow as the model
- The admin panel has no translations today; the agent portal needs Bangla from the start.

## 11. Build order

1. Field agent accounts, KYC, admin Agents section, portal shell and subdomain.
2. Listing submission, admin review queue, ledger, unlock commission.
3. Leads: pool, claim, assign, routing, ৳200 on confirmation code.
4. Payouts (weekly batch and requests), referral bonus and percentages, Earn Money migration.
5. Trust score automation, strikes, ad payment link commission.

## 12. Open items

1. **12-hour hold against the 7-day refund promise.** Most refunds will arrive after the agent has been paid, so clawbacks will regularly produce negative balances, and an agent who stops working never repays. Kept at 12 hours as decided; the hold is an admin setting and can be lengthened.
2. **No owner OTP.** The master plan (item 8) says no listing is verified without an OTP to the owner's number. v1 relies on admin review, so reviewers carry the full burden of catching fake owner numbers.
3. **Referral percentage duration.** Assumed 6 months per referred agent, following the blueprint. Not yet confirmed by the product owner.
4. **Unlock commission size.** Resolved 6 December 2026: customers unlock a contact with credits (19 credits, worth ৳9.50 to ৳15.75 depending on the credit pack), so the agent's share is a fixed ৳10 per unlock, editable in admin. ৳10 is slightly more than the unlock costs a customer on the largest pack (৳9.50), so an agent could gain ৳0.50 per unlock by unlocking their own listings from a second account.
5. **Earn Money migration.** Built 6 December 2026 without seeing the live data (row counts could not be read). No database code creates `referral_earnings` rows any more, so the old program earns nothing new. An agent's old balance moves into the agent ledger once, at approval. Users who never become agents keep the old withdrawal form and the admin "Old Earn Money" tab, so nobody's balance is stranded; the old tables are not dropped.
6. **Ad commission size.** At the current ৳50 ad price an agent earns ৳25 per sale. The master plan (item 53) doubts this motivates agents; the ad price is still an open decision there.
7. **Ad link is per listing, with no QR code.** Section 3 describes one personal payment link and QR per agent. The build creates one payment link per live listing instead, because the payment has to say which home the ad is for; the agent shares it by WhatsApp or copy. No QR image is generated.
8. **Admin "Old Earn Money" tab is kept**, not removed (see item 5).
9. **Trust-score points are settings; three numbers are fixed in code:** an expired lead costs 10 points, lower-trust agents see a new lead 5 minutes later, and an agent can hold 3 leads at once.
10. **No scheduler.** The weekly payout batch, expired lead claims and ended suspensions are all handled when an admin or agent next opens the relevant page.
