# Rental slip, web check-in, pickup video and return: system design

Status: **built on the website, API and shared package (9 December 2026), not yet committed or deployed.** Designed
26 November 2026. The owner settled D1, D2, D11/term 4, term 7 and D19 on 9 December 2026 (see "Build notes");
the other client answers are still pending and use this document's proposals.
Source of requirements: the client's paper "Rental / Helmet & Bike Security Receipt" and the owner's decisions below.
This document replaces the *Pickup* and *Return* rows of [OPERATIONS-AND-BOOKING-LLD.md](OPERATIONS-AND-BOOKING-LLD.md)
once it is approved; that document is updated in the same change set as the code.

### Build notes (9 December 2026)

Built in phase order 0–3. Decided by the owner on 9 December 2026:

- **D1 deposit**: paid online only, together with the rent; shown as its own "Refundable" line everywhere.
- **D2 late return**: as proposed. Free until 9:00 PM on the return day, ₹150 after 9:00 PM, the day rate for each
  later IST day (all incl. GST). `packages/shared/src/policy.ts` `lateReturn` / `returnCharges`; the old "1/8 of
  the day price per hour" is gone.
- **Term 4, missing helmet**: ₹1,000 per helmet (no GST, like damage).
- **Term 7, missing papers**: no fixed price. The desk enters the amount decided with the owner at return
  (`papersChargePaise`, charged only when papers are not returned); the term says Valley Ride decides it at return,
  based on the cost of replacing them. The §4 wording and §5 constants below are superseded on these two points.
- **D19 signing**: account password, no one-time code (keep it seamless for the rider). 5 wrong tries per booking
  per 15 minutes. The desk device can sign with the rider's password (`POST /admin/bookings/:id/sign`). App
  1.1.0's drawn signature still works and is recorded as `APP_DRAWN`.

- **Documents before booking** (owner, 9 December 2026): a rider can't hold a bike until a driving licence and an
  ID proof (Aadhaar or passport) are uploaded and not rejected (`409 DOCUMENTS_REQUIRED`). The website sends them to
  Documents and back to the same trip. Check-in after paying no longer asks for documents.
- **Team page** (`/admin/team`, admin only): give an existing account Staff or Admin access by mobile number, switch
  or remove it. Roles are read on every request, so changes apply at once; audit-logged.

- **Condition videos are uploaded and kept 10 days** (client, 20 December 2026; replaces "no video storage" in R2, R3
  and §7). The rider (booking page) or staff (admin panel) record or choose a video; it is streamed to private storage
  (`videos/<booking>/…`, at most 200 MB), and staff watch or **download** it before confirming. `videoCleanup` runs
  hourly and deletes each file 10 days after its upload (`VIDEO_KEEP_DAYS`), whatever the length of the rental: for a
  longer one, staff download a copy. The confirmation record stays. WhatsApp remains the way round when an upload
  fails. Uploads are refused when the server would drop below 5 GB free, and the daily file backup skips videos.
  The photo of the rider with the bike is now the end of the video.

Still on this document's proposals until the client answers (the other D-items), for example:

- **D4 retention**: WhatsApp chats at least 90 days after settlement, slips 3 years (privacy page updated).

Differences from §9–§10 as written:

- The condition-video confirmations live in their own table, `condition_videos` (booking + PICKUP/RETURN), not
  in `handovers` columns, because the pickup video is confirmed after the handover row exists, and the return video
  before the return row does.
- `booking_checkins` keeps no copy of the documents; the frozen slip PDFs (`slips/<booking>/signed.pdf`,
  `returned.pdf`) are the record of what was signed.
- Terms are accepted with `POST /bookings/:id/terms` just before payment (the booking is created before checkout).
- The slip module is `apps/api/src/modules/slip` (seal, data, PDF, routes); storage moved to `modules/storage`.
- The slip's QR leads to `/slip/<code>?st=<stage>&s=<seal>` (Ed25519; key from `SLIP_SIGNING_KEY`, or derived
  from `JWT_ACCESS_SECRET` if unset). The public page shows only what is printed on the slip, rider name shortened.

Verified locally: 73 integration + 38 unit tests; the whole flow in a real browser (pay → check-in → desk pickup
→ WhatsApp video confirmed → rider signs with password → slip PDF → return with a missing helmet → refund →
slip check page with genuine, forged and outdated seals). Production needs `server deploy` to run migration
`20261209-01-rental-slip`.

---

## 1. Decisions

### Made by the owner (26 November 2026)

1. **Everything works on the website.** The apps are not released yet and most riders will use the web. Nothing a
   rider or staff member must do can be app-only (today the rider's signature is app-only).
2. **Ask every question on the slip**, in the slip's order. Father's name is **optional**. "Hotel/stay name" and
   "Room no." become: *Are you staying at Dorm Hub?* → **Yes**: room number; **No**: where you are staying.
3. **The slip's ten terms are the rental terms**, followed completely. They are shown at checkout (accepted
   before paying), on the Terms page, at signing and on the printed slip, with identical wording.
4. **Photo of the rider with the bike, and a video of the bike, at pickup**, and a video again at return, so damage
   can be checked against the pickup video.
5. **Rent first, deposit separately.** Prices lead with the rent (e.g. ₹1,599), and the security deposit is shown as
   its own line, never folded into one big number.
6. **Clean code**: change the structure where needed and remove what the new flow replaces, rather than adding
   beside it.

### Recommended (architect), adopted in this design unless the owner objects

| # | Recommendation | Why |
|---|---|---|
| R1 | Checkout stays short (name, price, terms, pay). The rest of the slip is a **web check-in** right after payment, required before the bike is handed over. | The bike is held for 15 minutes during checkout. A long form plus document uploads before paying risks losing the hold. Airlines use the same split for the same reason. |
| R2 | **Condition video on WhatsApp, confirmed by the desk** (owner's decision, §7). At pickup the rider sends a walk-around video and a photo with the bike to the Valley Ride WhatsApp; staff click "Video received and checked"; the rider's page updates and they continue. Same at return. | Fast for everyone, nothing to install, no video storage. The rider keeps their own copy, which discourages disputes. |
| R3 | The signed slip records **who checked the video and when**. Staff confirmation is required before the rider can sign, and before a return can be completed. | Makes the video part of the signed record without storing it. |
| R4 | **Aadhaar number masked** (only the last 4 digits kept, as today). **Driving licence number stored in full.** | Under the Aadhaar Act, private businesses should not store full Aadhaar numbers. The DL number is needed for police/RTO challans and is not restricted. The slip prints `XXXX XXXX 1234`. |
| R5 | Staff photos become **optional** close-ups of existing marks, stored on our server as today. | The video replaces the six required angle photos, saving time at the desk. |
| R6 | One **rental slip PDF** in the client's exact layout, filled by the system and downloadable from the moment of payment, replaces the current "rental agreement" PDF. The staff box carries a verifiable "Digitally signed by Admin – Valley Ride" seal (§8). | One document instead of two, and it looks like what the client's staff already use. |
| R7 | No new booking statuses. "Ready for pickup" is computed from check-in, documents, the confirmed video and the signature. | Keeps the existing, tested state machine unchanged. |

### Open: needs the client's answer before building

| # | Question | Proposal |
|---|---|---|
| D1 | **Where is the deposit taken?** Online with the rent, or at the desk at pickup? | **At the desk** (cash/UPI), returned at the desk after inspection. The slip already has "Advance paid", "Security deposit" and "Balance". Online, Razorpay keeps about 2% of every payment (≈ ₹160 on an ₹8,000 deposit) and doesn't return it on refunds. |
| D2 | **Late return.** The slip says "return by 8:00 PM; ₹150 extra after 9:00 PM". What applies when a bike comes back after its booked return time? | Same day, by 9:00 PM: no charge. After 9:00 PM: ₹150 once. Returned on a later day: each extra started day at the day rate, plus ₹150 if after 9:00 PM. |
| D3 | **Walk-in customers.** Should staff create bookings at the desk? | Yes (phase 4): staff search or create the customer by phone, book, take payment at the desk, then the same check-in, condition video and signing. |
| D4 | **How long are WhatsApp videos and our photos kept?** | WhatsApp chats with videos: at least 90 days after the deposit is settled (chat backup on, §7.4). Photos and slips: 3 years. |
| D5 | **The slip's wording has drafting leftovers** that can't be published as terms: "the sample policy states ₹150…", "Confirm the applicable late fee with the rental operator", "the sample slip mentions ₹2,500". | Use the cleaned wording in §4 (same meaning, firm amounts). The client approves it once. |
| D6 | **Km allowance and extra-km charge** aren't on the slip, but every price includes them today. | Keep them. They're part of the price shown at booking, not a term. Add one line on the slip: "Included km / extra km rate". |
| D7 | The slip has both **S.No.** and **Booking ref.** Is S.No. a running number for their records? | Running slip number (0001, 0002…) issued at pickup; Booking ref. = the booking code. |
| D8 | **"Place of arrival"**: the city the rider came from, or where they arrived in Dehradun (ISBT, railway station, airport)? | Ask; the form label follows the answer. |
| D9 | **"No. of days/hours"**: do they rent by the hour (city rides)? Today a 4-hour ride is charged as a full day. | If yes: an hourly or half-day rate per model, set in Admin → Pricing. |
| D10 | **"Advance paid" / "Balance"**: is the full rent paid when booking, or a token advance with the rest at pickup? | Full rent online (simplest, no no-shows). With D1 = desk, the deposit is the only money at the desk. |
| D11 | **Helmets**: how many come with each rental (1 or 2), any charge for the second? The slip's title says "Helmet & bike security": is there a separate helmet deposit? | 2 included, no separate deposit; ₹700 per missing helmet from the bike deposit. |
| D12 | **Papers** (term 7, ₹2,500 if missing): which documents go with the bike: RC copy, insurance, PUC? | Staff tick them at pickup and at return. |
| D13 | **ID proof**: Aadhaar for Indian riders, passport for foreigners; any others (voter ID, PAN)? OK that we keep only the last 4 Aadhaar digits (R4)? | Aadhaar or passport only; last 4 digits. |
| D14 | **Signatures**: is a digital signature on the phone enough (no paper)? A staff seal instead of a drawn staff signature? Should the rider also accept the return charges on their phone? | Yes, yes, and yes (rider taps "I agree" to the settlement; fewer disputes). |
| D15 | **Fuel**: charge if the bike comes back with less fuel? How much? | A fixed rate per quarter tank, per model type. |
| D16 | **Cancellation policy** (not on the slip, but needed for online payments): today full refund more than 24 h before pickup, 50% within 24 h, marked "confirm with the owner". | Confirm or change. |
| D17 | **Prices and deposits** of the four new models (XPulse ₹1,499/₹5,000, V-Strom ₹1,599/₹5,000, Scrambler ₹1,999/₹7,000, KTM ₹2,199/₹8,000) and the long-rental discounts (3+ days 10%, 7+ 20%, 28+ 35%) are our starting values. | Client confirms or edits in Admin → Pricing. |
| D18 | **Fleet data**: the real registration number and colour of all 30 bikes (the system has placeholders "XX00 …"). | Client sends a list; staff enter it in Admin → Fleet. |
| D19 | **One-time codes for signing** (and ideally for sign-up, where the mobile number isn't verified today): send them by WhatsApp (needs the WhatsApp Cloud API set up on the business account, about ₹0.15 per code) or by SMS (needs an SMS provider and DLT registration, a few days)? Is Aadhaar eSign wanted as an extra (about ₹20–40 per signature)? | WhatsApp codes; password until they're set up; no Aadhaar eSign for now. |

---

## 2. What exists today, and what changes

| Area | Today | Change |
|---|---|---|
| Rider details | Name, mobile, optional email. No address, WhatsApp, stay or destination. | New rider profile (reused next time) plus per-booking check-in (§5). |
| Emergency contact | Asked only at signing, **only in the mobile app**. | Moves to check-in (web). The signing step no longer asks for it. |
| ID numbers | DL and Aadhaar: last 4 digits only. | DL stored in full; Aadhaar stays masked (R4). |
| Signing | Mobile app only: the rider draws a signature (`apps/mobile/src/app/pickup/[id].tsx`). The app isn't released, and the website only says "sign in the app", so **no web rider can sign today**. | Web pickup page: tap Sign, confirm with a one-time code (or password); a "Digitally signed by" seal replaces the drawn signature (§8.3). The app adopts the same flow later. |
| Pickup evidence | 6 required photos (front, left, right, rear, odometer, fuel). The helmet count is appended to the damage notes text. | Rider sends a walk-around video + photo with the bike on WhatsApp; desk confirms in the dashboard. Staff photos optional. `helmets_issued` gets its own column. |
| Return evidence | Optional photos; one tick box for "helmets **and** documents returned". | Return video on WhatsApp, confirmed by the desk; helmets returned (count) and papers returned recorded separately. |
| Charges | Late: 1/8 of the day rate per started hour, no grace. Extra km. Damage typed by hand. | Slip rules: late per D2, helmet missing ₹700 each, papers missing ₹2,500, damage, extra km. |
| Terms | Written separately in 4 places (Terms page, agreement PDF, app pickup screen, refund page) and disagreeing (late fee). | One versioned source in `packages/shared`, rendered everywhere. |
| Price display | Bike page and checkout lead with "Pay now ₹10,199" (rent + deposit). Price rows are copied in 3 components. | One `PriceSummary` component: rent first, deposit on its own line, amount due per D1. |
| File storage | Lives inside the KYC module (but also serves handover photos, agreements and invoices). | Moved to its own storage module (same behaviour). No videos are stored. |
| Agreement PDF | Generic layout, "terms are illustrative". | Rental slip in the client's layout (R6). |

---

## 3. End-to-end flow

```mermaid
flowchart TD
  A[Search or bike page<br/>rent shown first, deposit separate] --> B[Log in / sign up]
  B --> C[Checkout: name, price, slip terms + accept, pay]
  C -->|paid| D[Booking confirmed<br/>Check-in now]
  D --> E[Web check-in<br/>about you, your trip, documents]
  E --> F{Pickup day at the desk}
  F --> G[Staff: check originals, odometer, fuel,<br/>helmets issued, existing marks]
  G --> V[Rider: send walk-around video + photo with bike<br/>on WhatsApp from the pickup page]
  V --> VC{Desk checks it in WhatsApp}
  VC -->|Ask to send again| V
  VC -->|Video received and checked| H[Rider's page updates:<br/>read terms, sign]
  H --> I[Ride ongoing<br/>slip PDF]
  I --> J[Return at the desk]
  J --> K[Rider sends return video, desk confirms;<br/>odometer + fuel, helmets returned, papers returned, damage]
  K --> L[Charges computed from slip rules<br/>deposit settled]
  L --> M[Rider sees settlement,<br/>final slip with return section]
  F -.->|check-in not done| E2[Staff completes check-in<br/>with the rider at the desk]
  E2 --> G
```

Who does what, when:

| Step | Who | Device | Blocking? |
|---|---|---|---|
| Accept terms | Rider | Rider's phone/computer | Yes: can't pay without accepting the current version |
| Check-in | Rider (or staff at the desk) | Any | Staff can't save the pickup handover until check-in is complete |
| Documents | Rider uploads; staff verify originals | Any | Originals checked at the desk (existing checklist) |
| Condition video | Rider sends on WhatsApp; staff confirm in the dashboard | Rider's phone; desk phone or laptop | The rider can't sign, and the ride can't start, until staff confirm it |

---

## 4. Rental terms (single source)

`packages/shared/src/terms.ts` exports `TERMS_VERSION` (a date, e.g. `2026-12-01`), the ordered `RENTAL_TERMS` and
the charge constants used by both the text and the maths, so the amounts can never disagree.

```ts
export const SLIP_RULES = {
  maxPersons: 2,
  returnBy: '20:00',             // IST
  lateFeeAfter: '21:00',         // IST
  lateFeePaise: 15_000,          // ₹150, D2
  helmetMissingPaise: 70_000,    // ₹700 per helmet
  papersMissingPaise: 250_000,   // ₹2,500
} as const;
```

Proposed wording (same meaning as the slip, drafting leftovers removed; D5):

1. You must carry a valid driving licence and provide valid identity proof.
2. Any damage to the bike or scooty during the rental period may be charged to you after inspection and assessment.
3. The security deposit is refundable after the vehicle is inspected and any outstanding charges are settled. Any
   amount deducted from the deposit is recorded on your rental slip.
4. Missing helmet: ₹700 per helmet. The helmets issued to you are recorded on your rental slip.
5. A maximum of two persons, including the rider, are allowed on the vehicle.
6. Return the vehicle by 8:00 PM. A late-return charge of ₹150 applies after 9:00 PM.
7. Missing vehicle papers or documents: ₹2,500.
8. Police/RTO fines or penalties for rash driving, over-speeding, wrong parking or other violations during the rental
   period are your responsibility, subject to applicable law.
9. Report any accident, seizure, breakdown or other incident to Valley Ride immediately. Responsibility for loss or
   damage is determined under this rental agreement and applicable law.
10. Disputes are subject to the courts having jurisdiction in Dehradun, Uttarakhand.

Where it is rendered (all from the same array, through one `RentalTerms` web component):

- **Checkout**: the ten terms (collapsed to a short list with "Read all 10"), a required checkbox, and the
  version stored on the booking (`terms_version`, `terms_accepted_at`). The API rejects a booking whose version is
  not the current one.
- **Terms page** (`/terms`): the ten terms first, titled "Rental terms (as on your rental slip)". The existing
  sections that don't conflict follow (who can rent, cancellations, on the ride, account, our responsibility). The
  late-return section and the "1/8 of the day price" text are removed.
- **Signing page** and the **slip PDF**: the version the rider accepted at checkout.
- A new version only applies to bookings made after it is published. Old slips always show the version that was
  signed.

Privacy notice (not a slip term; goes on the Privacy page and on the pickup page): "At pickup and return you send us a
video of the vehicle, and a photo of you with it, on WhatsApp to document its condition. We keep them in our WhatsApp
chat for at least 90 days after your deposit is settled, longer only if a claim is open."

---

## 5. Rider details: profile vs check-in

The slip mixes facts about the **person** (reused on the next rental) and about **this trip**. They are stored
separately. The check-in keeps a **snapshot** of everything, so a signed slip never changes when the profile is
edited later.

| Slip field | Asked in | Stored in | Required |
|---|---|---|---|
| S.No. | System, when the payment is confirmed | `bookings.slip_no` (new, running number) if the client wants one (D7); otherwise the booking code | n/a |
| Date | System | Slip issue date | n/a |
| Booking ref. | System | `bookings.code` (e.g. VR-1234) | n/a |
| Mob. (header) | System | Support number +91 97626 97523 | n/a |
| Name | Checkout (prefilled) | `users.full_name` → snapshot | Yes |
| Father's name | Check-in, "About you" | `rider_profiles.father_name` → snapshot | **Optional** |
| Mobile no. | Login | `users.phone` | Yes |
| WhatsApp no. | Check-in, "Same as mobile" switch on by default | `rider_profiles.whatsapp_phone` | Yes |
| Permanent address | Check-in | `rider_profiles.permanent_address` | Yes |
| Emergency contact | Check-in: name, mobile, relationship | `rider_profiles.emergency_*` → snapshot | Yes |
| Place of arrival | Check-in, "Your trip": wording depends on D8 ("Arriving from" city, or arrival point in Dehradun) | `booking_checkins.arriving_from` | Yes |
| Hotel/stay name, Room no. | "Staying at Dorm Hub?" Yes → room no. No → "Where are you staying?" | `stay_type`, `dorm_room_no`, `stay_name` | Yes (one branch) |
| Place to go / destination | Check-in, text plus quick chips (Mussoorie, Rishikesh, Chakrata, Dhanaulti, Kanatal…) | `booking_checkins.destination` | Yes |
| Aadhaar no. | Documents: full number typed (checksum validated), **only last 4 stored** | `customer_documents.number_masked` | ID proof required |
| Driving licence no. | Documents | `customer_documents.number` (full) | Yes |
| Vehicle type, model, reg. no. | System | `vehicle_models`, `vehicles` | n/a |
| Colour | Admin → Fleet, per unit | `vehicles.colour` (new) | Yes for new units |
| Starting km, helmets issued | Staff at pickup | `handovers` (PICKUP) | Yes |
| *(not on the slip, needed for term 7)* Papers handed over | Staff at pickup: checklist of the documents given with the bike (D12) | `handovers.papers` (new, list) | Yes |
| Pickup / return date & time | Booking | `bookings.start_at/end_at` | n/a |
| Giving time / actual return time | Staff action time (editable back up to 2 hours, with a reason, audited) | `handovers.occurred_at` | n/a |
| Rent per day, days/**hours**, rental amount, deposit | Booking quote. Today billing is per started 24 hours with a 4-hour minimum; hourly pricing depends on D9 | `bookings` | n/a |
| Advance paid, balance / other charges | Payments ledger | `payments` (with `method`), `handovers.charges` | n/a |
| Customer signature | Rider at pickup: Sign + one-time code (or password) | `handovers.signed_at`, `signed_method`, `signed_phone`, `signed_ip`, `signed_user_agent` | Yes |
| Rental staff signature / return inspection | Staff identity + time of the action | `handovers.staff_id`, `occurred_at` | n/a |

**Check-in form** (one page, three sections, saved as you go):

1. *About you*: full name (as on licence), father's name (optional), WhatsApp (switch: same as mobile),
   permanent address, emergency contact (name, mobile, relationship).
2. *Your trip*: arriving from; staying at Dorm Hub? (Yes → room no. | No → where you are staying); where you plan to
   ride.
3. *Documents*: driving licence (number + photo), ID proof (Aadhaar or passport: number + photo). Existing
   documents are reused and shown as "on file".

Staff see the same form in the admin booking page and can fill or correct it with the rider at the desk (walk-ins,
no smartphone). The check-in records who completed it (`RIDER` or `STAFF`).

Reminders: the confirmation page and email/WhatsApp say "Check in now (2 minutes)". A reminder goes out 24 hours
before pickup if check-in is still incomplete (existing `returnReminder`-style job).

---

## 6. Price display

One `PriceSummary` component replaces the three hand-written price blocks (book panel, checkout, booking detail).

```
Rent · 1 day × ₹2,199            ₹2,199      ← largest figure
  includes ₹335 GST
Security deposit (refundable)     ₹8,000      ← own line, with "returned after the ride"
──────────────────────────────────────────
D1 = desk:    Pay now ₹2,199 · Deposit ₹8,000 at pickup (cash/UPI)
D1 = online:  Pay now ₹10,199 (₹2,199 rent + ₹8,000 refundable deposit)   ← smaller than the rent figure
```

Search results already lead with the rent and keep doing so.

---

## 7. Condition video on WhatsApp

> Since 20 December 2026 the video is uploaded on the website and kept for 10 days (see Build notes). The WhatsApp
> route below is the fallback.

Decided by the owner (26 November 2026): keep it fast and simple. The **rider** records the video and sends it to
Valley Ride's WhatsApp; the **desk confirms** it with one click; the rider's screen updates and they continue. We store
no video and no fingerprint, only who confirmed it and when.

### 7.1 Pickup flow

```mermaid
sequenceDiagram
  participant R as Rider's phone (website)
  participant W as WhatsApp (+91 97626 97523)
  participant D as Desk (admin dashboard)
  participant A as API
  R->>W: "Send video on WhatsApp" opens the chat with the booking code typed in
  R->>W: Rider sends a walk-around video + a photo with the bike
  R->>A: Pickup page polls: "Waiting for our team to check your video"
  D->>W: Staff watch the video in the chat
  D->>A: "Video received and checked" (or "Ask to send again" + reason)
  A-->>R: Step turns green: "Condition video received by our team"
  R->>A: Terms + signature: ride starts
```

Pickup happens only at the Dorm Hub desk, so the video is always taken there, at the moment of allotment.

1. **Rider, at the desk with the allotted bike.** The step "Condition video" on the rider's pickup page **opens only
   when the desk has allotted the bike** (pickup readings saved). The video can't be sent from home, and the message
   carries the number plate of the bike actually handed over. The page says: *"Record a 30–60 second
   video walking around the bike, starting at the number plate, and take a photo of yourself with the bike. Send both
   to us on WhatsApp."* The **Send video on WhatsApp** button opens
   `https://wa.me/919762697523?text=…` (the **support number +91 97626 97523**, built from `SUPPORT_PHONE` in
   `apps/web/lib/legal.ts`; never the Capital number starting with 7, which belongs only on `/invest`) with the
   message already typed:
   `VR-1234 · Pickup video · Himalayan 450 · UK07 AB 1234`. The rider attaches the video and photo in WhatsApp and
   sends.
2. **Rider's page waits**: "Waiting for our team to check your video". It checks every few seconds, with no reload
   needed. The page also has "Open WhatsApp again" in case they closed it.
3. **Desk staff or the owner, from anywhere.** Any staff or admin login can confirm, on the desk phone, a laptop, or
   the owner's own phone (`valleyride.in/admin`). The owner can see the business chat anywhere through WhatsApp's
   linked devices (WhatsApp Web or a second phone) and confirm after talking to the desk team or the rider. The admin
   pickup page for that booking shows the rider's WhatsApp number and a **Video** panel:
   - **Video received and checked**: one click.
   - **Ask to send again**, with a quick reason: "number plate not visible", "one side missing", "too dark",
     "photo with the bike missing".
   - **Recorded by staff**: for a rider without WhatsApp or a working phone, staff record it on the desk phone into
     the business chat themselves.
4. **Rider's page updates** within a few seconds: *"Condition video received by our team ✓"* (or the re-send reason
   and the WhatsApp button again). Then: terms, signature, ride starts.

The rider can't sign until the video is confirmed, and staff can't start the ride without it.

**At return** it's the same mechanism: the rider's booking page shows **Send return video** to the same chat, so the
two videos sit one after the other, and staff confirm it before completing the return. If the rider has left, staff
record it with "Recorded by staff".

### 7.2 The 10-second check (on the Video panel, so staff don't have to remember it)

- All four sides of the bike are visible, and the number plate is readable.
- Existing scratches or dents are shown (staff note them in "Existing marks").
- There is a photo of the rider with the bike.

### 7.3 What is stored

- Our database: the confirmation only (`video_confirmed_at`, `video_confirmed_by`, `video_note` for a re-send reason
  or "recorded by staff"), for pickup and for return.
- The video and photo: in the WhatsApp chat on the business number, and in the rider's own chat.
- The signed slip prints: *"Condition video: received on WhatsApp (+91 97626 97523) on 27 Nov 2026, 10:14, checked by
  Rohit."* With a damage charge at return, staff point to the two videos in the same chat.

### 7.4 What the client must do

- Use one desk phone with WhatsApp Business on +91 97626 97523, and the admin dashboard open on it or on a laptop.
- Link the owner's devices to the same WhatsApp Business account (Linked devices), so the owner can check and
  confirm videos remotely.
- Switch on **daily WhatsApp chat backup**, including videos (Settings → Chats → Chat backup), so a lost phone doesn't lose
  the evidence.
- Don't delete chats for at least 90 days after a rental is settled (D4).

### 7.5 Edge cases

| Case | What happens |
|---|---|
| Rider sends the video without the booking code | Staff find the booking by the sender's number; the Video panel shows the rider's WhatsApp number from check-in. |
| Rider sends from a different number | Staff still confirm; the slip records the number given at check-in. |
| Video unclear or incomplete | **Ask to send again** with the reason; the rider sees it at once. |
| No WhatsApp or phone dead | **Recorded by staff** on the desk phone; the slip says so. |
| Rider spots an unnoted mark | They say it in the WhatsApp chat or at the desk; staff add it to "Existing marks" before confirming. |

### 7.6 Photos

Staff photos become optional close-ups of existing marks, kept on our server as today (the current photo upload).
The six required angle photos go: the rider's video replaces them.

---

## 8. The rental slip (PDF)

The client's paper slip, filled in by the system: a one-page A4 PDF the rider downloads from their booking page,
staff download from the admin booking page, and that is sent by WhatsApp or email. A sample with made-up rider details
is on the owner's Desktop: `valley-ride-rental-slip-SAMPLE.pdf` (its generator is a prototype outside the repo).

### 8.1 When it is issued and what is filled

| Moment | Fields filled | Status on the slip |
|---|---|---|
| **After payment** | S.No., date, booking ref., name, mobile, vehicle type, model, registration no., colour, km included, pickup and return date & time, rent per day, days/hours, rental amount, security deposit, advance paid, the terms and their version, the staff seal | PAID · CONFIRMED |
| After check-in | + father's name, WhatsApp, permanent address, place of arrival, stay and room, destination, emergency contact, Aadhaar (masked), driving licence | PAID · CHECKED IN |
| At pickup | + giving time, starting km, helmets issued, papers given, the rider's digital signature seal (§8.3), "ID checked, handed over by" on the staff seal | RIDE STARTED |
| At return | + actual return time, balance/other charges itemised (e.g. "Helmet ₹700 + late ₹150 = ₹850 from deposit; refund ₹7,150"), return inspection stamp (staff and time) | COMPLETED |

Fields not known yet print "—". The PDF is drawn on demand from the database, so a download is always up to date.
The two legal moments, the rider's signature at pickup and the return inspection, are also saved as frozen copies
(`handovers.slip_file_key`) that never change.

### 8.2 "Digitally signed by Admin – Valley Ride"

The staff box carries a seal: a green tick, **Digitally signed by Admin – Valley Ride**, the time, the staff member who
handed over the bike, a seal ID and a QR code.

- The seal is a real cryptographic signature (Ed25519) made by the API over the slip's key facts: booking ref., S.No.,
  registration no., pickup and return times, rent, deposit, advance paid, balance and status. The private key exists
  only on the server (`SLIP_SIGNING_KEY`).
- The QR code opens `valleyride.in/slip/VR-7K2Q9?s=<seal>`, a public page that checks the seal and shows "Genuine
  Valley Ride slip" with those figures. The rider's name is shortened ("Aarav M."); no phone, ID or address. A
  printout with a changed deposit, date or number plate no longer matches the page. The rider, the client or the
  police can check any slip in seconds.
- Wording note: under the IT Act, a "digital signature" with legal standing comes from a licensed certifying
  authority (a DSC). The seal is a genuine cryptographic signature checked online, which is right for a receipt. If
  the client wants PDF readers (Adobe) to show it as a certified signature, they buy a Class 3 organisation DSC (a few
  thousand rupees a year) and the API signs the PDF file with it as well. That is optional and can come later.

### 8.3 The rider's digital signature

No drawn signature. The rider's box carries a seal in the same style as the staff seal: **Digitally signed by Aarav
Mehta**, the masked Aadhaar number, how they proved it was them, and the time (see the sample).

Holding the rider's details is not a signature: the rider has to act, and prove it is them, at the moment of signing.
So the signing step (on the pickup page, after the condition video is confirmed) is:

1. A summary of the slip (bike, dates, rent, deposit, helmets, papers) and the ten terms.
2. Tick **I agree to the rental slip and its terms**, then tap **Sign**.
3. **Confirm with a one-time code** sent to the rider's mobile (WhatsApp or SMS), 6 digits, valid 10 minutes, 5
   attempts. Until a code provider is set up (D19), the rider confirms with **their account password** instead.
4. The server records the method, the phone the code went to, the time, the IP address and the browser, then applies
   the Ed25519 seal over the slip's facts plus these signing details. The ride starts.

On the slip: *Digitally signed by Aarav Mehta · Aadhaar XXXX XXXX 4821 · OTP verified · +91 98765 43210 · 27/11/2026,
10:18 AM IST*. The staff seal adds *ID checked, handed over by Rohit*, because staff check the originals in person.

Legal standing: an agreement accepted this way is a valid electronic contract under the IT Act (section 10A), and the
record (identity checked at the desk, code to the rider's phone, condition video from their WhatsApp, time, IP)
proves who accepted it. For the strongest form, a statutory electronic signature, the client can add **Aadhaar eSign**
through a licensed provider (about ₹20–40 per signature). The rider enters their Aadhaar on the provider's page and
confirms with UIDAI's OTP, and the PDF is signed with it. It doesn't work for foreign riders, so it would be an
optional extra, not the default.

Rider's phone dead or no smartphone: they confirm with their password on the desk phone (`signed_on = STAFF_DEVICE`;
the seal says "Signed on the Valley Ride desk device").

### 8.4 Slip vs GST invoice

The slip is the rental receipt and agreement, not a tax invoice. The existing GST invoice stays a separate download;
both sit on the booking page.

### 8.5 Implementation notes

- `apps/api/src/modules/handover/rental-slip-pdf.ts`: one `renderSlip(slip)` function drawn with pdfkit (already
  used). `slip.service.ts` builds `slip` from the booking, check-in, handovers and payments.
- Fonts bundled in `apps/api/assets/fonts/` (open licence): Alfa Slab One for the wordmark, Bebas Neue for labels,
  Noto Sans for values. Noto Sans prints the ₹ sign; today's PDFs print "Rs" because the built-in fonts lack it, so
  the invoice switches too.
- `bookings.slip_no`: a running number from a database sequence, assigned when the payment is confirmed (S.No.).
- Endpoints: `GET /bookings/:id/slip.pdf` (owner, staff) and `GET /slips/:code/verify?s=` (public, rate-limited,
  minimal data); web page `app/(public)/slip/[code]/page.tsx`.
- Delivery: download button on the confirmation and booking pages; WhatsApp document message when the WhatsApp Cloud
  API is configured; email attachment when email is configured.

---

## 9. Low-level design

### 9.1 Database (one migration per table, all reversible)

```sql
-- Person-level details, reused on the next rental.
CREATE TABLE rider_profiles (
  user_id                uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  father_name            varchar(120),
  whatsapp_phone         varchar(16),
  permanent_address      text,
  emergency_name         varchar(80),
  emergency_phone        varchar(16),
  emergency_relationship varchar(20),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

-- Per-booking check-in: the slip's customer section, frozen when completed.
CREATE TABLE booking_checkins (
  booking_id        uuid PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  full_name         varchar(120) NOT NULL,
  father_name       varchar(120),
  whatsapp_phone    varchar(16)  NOT NULL,
  permanent_address text         NOT NULL,
  arriving_from     varchar(120) NOT NULL,
  stay_type         varchar(10)  NOT NULL CHECK (stay_type IN ('DORM_HUB','OTHER')),
  dorm_room_no      varchar(20),
  stay_name         varchar(160),
  destination       varchar(200) NOT NULL,
  emergency_contact jsonb        NOT NULL,            -- {name, phone, relationship}
  dl_number         varchar(32)  NOT NULL,
  id_doc_type       varchar(10)  NOT NULL,            -- AADHAAR | PASSPORT
  id_number_masked  varchar(16)  NOT NULL,
  completed_via     varchar(8)   NOT NULL CHECK (completed_via IN ('RIDER','STAFF')),
  completed_by      uuid         NOT NULL REFERENCES users(id),
  completed_at      timestamptz  NOT NULL DEFAULT now(),
  CHECK ((stay_type = 'DORM_HUB' AND dorm_room_no IS NOT NULL) OR (stay_type = 'OTHER' AND stay_name IS NOT NULL))
);

```

Changes to existing tables:

| Table | Add | Remove (after data is moved) |
|---|---|---|
| `bookings` | `terms_version varchar(20)`, `terms_accepted_at timestamptz`, `slip_no bigint` (from a sequence, set at payment) | |
| `handovers` | `occurred_at timestamptz` (actual giving/return time), `helmets smallint` (issued at pickup, returned at return), `papers_returned boolean` (return), `video_confirmed_at timestamptz`, `video_confirmed_by uuid`, `video_note varchar(200)` (re-send reason or "recorded by staff"), `signed_method varchar(14)` (`OTP`/`PASSWORD`/`AADHAAR_ESIGN`/`APP_DRAWN` for app 1.1.0), `signed_phone varchar(16)`, `signed_ip inet`, `signed_user_agent varchar(300)`, `signed_on varchar(14)` (`RIDER_DEVICE`/`STAFF_DEVICE`), `slip_file_key varchar(300)` | `checklist` (replaced by `helmets`/`papers_returned`), `emergency_contact` (moved to `booking_checkins`), `agreement_file_key` (renamed to `slip_file_key`). `photos` stays, for optional close-ups. |
| `customer_documents` | `number varchar(32)`, with `CHECK (type <> 'AADHAAR' OR number IS NULL)` | |
| `vehicles` | `colour varchar(30)` | |
| `payments` | `method varchar(12) NOT NULL DEFAULT 'RAZORPAY'` (`RAZORPAY`/`CASH`/`UPI_DESK`), `reference varchar(80)`, `recorded_by uuid` | |

Production has no real rentals yet, so moving `checklist`/`emergency_contact` is a small, safe data migration. It still
runs inside the migration, for any test rows.

### 9.2 Shared package (`packages/shared/src`)

| File | Change |
|---|---|
| `terms.ts` (new) | `TERMS_VERSION`, `RENTAL_TERMS`, `SLIP_RULES` (§4) |
| `constants/index.ts` | `STAY_TYPES`, `PAYMENT_METHODS`, `VIDEO_RESEND_REASONS` |
| `schemas/checkin.ts` (new) | `riderProfileSchema`, `checkinSchema` (stay branch as a discriminated union on `stayType`), `CheckinDTO`, `checkinStatus()` (what is missing) |
| `schemas/handover.ts` | `pickupHandoverSchema`: `odometerKm`, `fuelLevel`, `helmetsIssued` (0–2), `existingMarks`, `licenceChecked`, `photos` now optional (0–12 close-ups). `returnHandoverSchema`: `odometerKm`, `fuelLevel`, `occurredAt`, `helmetsReturned`, `papersReturned`, `damagePaise`, `damageNotes`. `conditionVideoSchema`: `{handoverType, action: CONFIRM \| RESEND \| STAFF_RECORDED, note?}`. `startRideSchema`: `termsVersion`, `agreed: true`, and `otp` or `password`; `signaturePng` and `emergencyContact` **optional and deprecated** (app 1.1.0 compatibility, §11). `signCodeRequestSchema` for sending the code. |
| `schemas/kyc.ts` | `submitDocumentSchema` keeps the full number for DL/passport; Aadhaar is reduced to the last 4 digits before it reaches the service, and validated with the Verhoeff checksum. |
| `schemas/booking.ts` | `createBookingSchema` gains `termsVersion` (must equal `TERMS_VERSION`) |
| `policy.ts` | `returnCharges()` rewritten on `SLIP_RULES`: extra km, late (D2), helmets missing × ₹700, papers ₹2,500, damage. **Removed:** `lateFeePerHourPaise`, `LATE_GRACE_MINUTES`. |

### 9.3 API

Module layout after the change:

```
apps/api/src/modules/
  storage/            NEW: moved out of kyc/ (s3-presign.ts, files.local.ts); same drivers, photos and PDFs only
  checkin/            NEW: rider profile + booking check-in
  handover/
    handover.service.ts   pickup / start / return, gated on check-in and the confirmed condition video
    rental-slip-pdf.ts    NEW: replaces agreement-pdf.ts
  kyc/                only documents now
jobs/processors/
  checkinReminder.ts  NEW (24 h before pickup)
```

Endpoints (new or changed):

| Method and path | Who | Notes |
|---|---|---|
| `GET` / `PUT /me/rider-profile` | Rider | Prefill for check-in, editable in Account → Profile |
| `GET /bookings/:id/checkin` | Owner, staff | Returns data plus `missing[]` |
| `PUT /bookings/:id/checkin` | Owner | Upserts; also updates the rider profile; allowed while `CONFIRMED` and before signing |
| `PUT /admin/bookings/:id/checkin` | Staff | Same body; `completed_via = STAFF`; audited |
| `POST /admin/bookings/:id/condition-video` | Staff or admin, from anywhere | `{handoverType, action, note?}`: confirm, ask to send again (reason), or recorded by staff; 409 until the pickup readings are saved; audited with the confirming user |
| `GET /bookings/:id/handover` | Owner, staff | **Changed**: adds `video: {pickup, return}` with status (`WAITING`/`RESEND`/`CONFIRMED`), note and time, which the rider's page polls |
| `POST /admin/bookings/:id/handover` | Staff | **Changed**: 409 `CHECKIN_INCOMPLETE` when check-in is missing; photos optional |
| `POST /bookings/:id/sign-code` | Owner | Sends a 6-digit code to the rider's mobile (when a code provider is configured); rate-limited |
| `POST /bookings/:id/start` | Owner (or staff device mode) | **Changed**: needs `termsVersion`, `agreed`, a valid code or the account password, and a confirmed pickup video (409 `VIDEO_NOT_CONFIRMED`); records the signing details; makes the slip PDF |
| `POST /admin/bookings/:id/return` | Staff | **Changed**: helmets/papers fields, `occurredAt`; requires a confirmed return video |
| `GET /bookings/:id/slip.pdf` | Owner, staff | Available from payment on, drawn on demand (§8). **Replaces** `/agreement` (kept as an alias until app 1.2) |
| `GET /slips/:code/verify?s=` | Public, rate-limited | Checks the seal; returns the slip's key figures with the name shortened, no contact or ID data |
| `POST /admin/bookings/:id/payments` | Staff | Records desk money (deposit taken, balance collected, deposit returned) with method and reference; only if D1 = desk |

Pickup readiness (computed, shown to staff and rider; no new status):

```ts
pickupReadiness(booking) = {
  checkin:   'DONE' | 'MISSING',
  documents: 'VERIFIED' | 'ON_FILE' | 'MISSING',
  handover:  'RECORDED' | 'WAITING',                // staff readings saved
  video:     'CONFIRMED' | 'WAITING' | 'RESEND',
  signature: 'SIGNED' | 'WAITING',
}
```

### 9.4 Website

```
apps/web/
  components/
    booking/price-summary.tsx        NEW: used by book-panel, checkout, booking-detail (removes 3 copies)
    legal/rental-terms.tsx           NEW: renders RENTAL_TERMS (checkout, /terms, signing)
    checkin/checkin-form.tsx         NEW: rider and admin use the same form
    pickup/condition-video-step.tsx  NEW: rider step: instructions, WhatsApp button, live status
    admin/condition-video-panel.tsx  NEW: desk: rider's WhatsApp number, 10-second checklist, confirm / ask again / recorded by staff
    pickup/sign-step.tsx             NEW: slip summary, terms, Sign, one-time code or password
  app/
    account/bookings/[id]/check-in/page.tsx   NEW
    account/bookings/[id]/pickup/page.tsx     NEW: condition video (WhatsApp) → sign (code or password)
    account/profile/page.tsx                  + rider profile fields
    admin/handover/[bookingId]/page.tsx       rewritten: readings, optional close-ups, video panel, readiness
    admin/returns/[bookingId]/page.tsx        rewritten: return video panel, slip charges
    admin/bookings/[id]/page.tsx              + check-in panel, "Print slip"
    (public)/terms/page.tsx                   ten slip terms first, conflicting text removed
    (public)/slip/[code]/page.tsx             NEW: "Genuine Valley Ride slip" check from the QR code
```

Booking page states after payment: **Check in now** → *Checked in, see you at Dorm Hub* → (staff record) → **Your bike
is ready: check and sign** (polls the readiness) → *Ride started, slip* → after return, *Settlement*.

### 9.5 Infrastructure and configuration

- **No new infrastructure.** Videos never reach the server; nothing to store, process or delete.
- New API setting `SLIP_SIGNING_KEY` (Ed25519 private key for the slip seal, generated once on the server) and the
  bundled fonts in the API image.
- Desk phone setup is part of go-live (§7.4): WhatsApp Business on the support number, daily chat backup.
- Privacy page updated (WhatsApp condition video, retention).

---

## 10. Clean-up list (removed or replaced)

| Remove | Replaced by |
|---|---|
| `lateFeePerHourPaise`, `LATE_GRACE_MINUTES` and every "1/8 of the day price" text (terms page, agreement PDF, return page, app pickup screen) | `SLIP_RULES` and `returnCharges()` |
| `apps/api/src/modules/handover/agreement-pdf.ts` and the "illustrative terms" | `rental-slip-pdf.ts` |
| Helmet count appended to `damageNotes`; the combined "helmets and documents returned" tick box | `handovers.helmets`, `papers_returned` |
| `handovers.checklist`, `emergency_contact` columns | Typed columns, `booking_checkins` |
| The six required photos and the `PHOTOS` arrays duplicated in the handover and return pages | The WhatsApp condition video; `photo-slots.tsx` stays for optional close-ups |
| Storage code inside `modules/kyc/` (`s3-presign.ts`, `files.local.ts`), although it also serves handover photos, agreements and invoices | `modules/storage/` |
| Price rows copied in `book-panel.tsx`, `checkout.tsx` and `booking-detail.tsx` | `price-summary.tsx` |
| Terms text copied in 4 places | `terms.ts` + `rental-terms.tsx` |
| "Sign the agreement in the app at the desk" copy | Web pickup page |
| Documents step on the checkout page | Check-in (checkout keeps one line: "You'll check in after paying") |

Kept on purpose: the multi-hub code (return location, one-way fee). It is data-driven and invisible with one pickup
point, and removing it would only have to be redone. The 4 integration tests that assume several hubs get their own
test hubs instead (they fail on `main` today).

---

## 11. Compatibility with the app (1.1.0 in store review)

The released app sends `emergencyContact` to `/bookings/:id/start`, reads `photos[]` from the handover, and opens
`/agreement`. Until app 1.2 ships:

- `startRideSchema.emergencyContact` stays accepted (optional). If check-in is missing, the app's value fills it.
- The app's drawn signature (`signaturePng`) stays accepted and is recorded as `signed_method = APP_DRAWN`; the slip
  shows the seal with "Signed in the Valley Ride app". App 1.2 switches to the code/password flow.
- The handover response keeps `photos[]` (now often empty) and adds `video` for new clients. App 1.1.0 can't show the
  video step, so for app users staff confirm the video from the WhatsApp chat as usual, then the app's signing works.
- `/agreement` stays as an alias of `/slip.pdf`.
- The app shows a "Check in on the website" link when the readiness says check-in is missing.

---

## 12. Delivery phases

Each phase ships on its own and leaves the site working.

| Phase | Contents | Done when |
|---|---|---|
| 0. Groundwork (no visible change) | Storage module moved out of KYC; `PriceSummary`; `terms.ts` and `RentalTerms`; fix the 4 failing integration tests | All tests green; screens unchanged |
| 1. Terms, price and slip | Slip terms at checkout (accepted, versioned), on `/terms`; rent-first display; `returnCharges()` on slip rules (D2); D1 if decided; **rental slip PDF issued after payment** with the booking and money fields, seal and verify page | Booking stores the terms version; the price shows rent first everywhere; a paid booking downloads a filled slip |
| 2. Check-in | Rider profile, web check-in, staff check-in, readiness, colour per unit, DL number; the slip fills the customer section | A web-only rider can complete every slip field; the slip shows them |
| 3. Condition video and web signing | Rider video step with the WhatsApp link, desk video panel, live status, admin pickup/return rewrite, web pickup page with digital signing (code or password); desk phone setup | A rider sends the video, the desk confirms, the rider's page updates within seconds and they sign on the web; the same at return |
| 4. Desk operations | Walk-in bookings (D3), desk payments ledger (D1), app 1.2 on the same API | A walk-in rider leaves with a signed slip without installing anything |

### Acceptance checks (in addition to the existing matrix)

- Can't pay without accepting the current terms version; an old version is rejected.
- Check-in: Dorm Hub branch requires a room number; the other branch requires a stay name; father's name can be blank.
- Aadhaar: full number never stored or logged (checked in the DB and logs); DL stored in full.
- The WhatsApp button opens the chat with **+91 97626 97523** (never +91 70553 33321) with the booking code typed in,
  on iPhone and Android. A unit test pins the link to `SUPPORT_PHONE`.
- The video step stays locked until the desk saves the pickup readings; the owner can confirm from their own login.
- After staff click "Video received and checked", the rider's page shows it within 5 seconds without reloading;
  "Ask to send again" shows the reason.
- The rider can't sign before the video is confirmed; a return can't be completed before the return video is confirmed.
- Signing needs the code (or password): a wrong code 5 times locks signing for 15 minutes; the slip's seal shows the
  method, phone and time, and the verify page confirms it.
- The slip shows who checked the video and when.
- Return charges: helmets 2 issued, 1 returned → ₹700; papers missing → ₹2,500; returned 21:30 on the due date →
  ₹150 (D2); totals match the slip PDF.
- The slip PDF matches the client's paper layout field by field, fits one A4 page with the longest realistic values,
  prints ₹, and is downloadable right after payment.
- The QR verify page says "Genuine" for an issued slip and fails for a changed seal or figures; it shows no phone,
  ID or address.
