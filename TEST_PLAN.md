# Council Test Plan — Live Client Readiness

Drafted by QA Manager based on findings from the 4-agent council (Layout/UX, Frontend App, Backend/Security, Email/Jobs). Each test is mapped to its council finding so you can trace why we're testing it. Test Master will walk you through these in priority order.

**How to use:** Mark each check `[x]` when verified, or `[FAIL]` if it doesn't behave as described.

---

## CRITICAL — must pass before client sees more of the app

### C1. Multi-tenant data isolation — user lookup leak
*From Backend finding #1 (`lib/db.js:105-110` — `getUserById` has no shop scope)*

**Risk:** A user from one shop's session could see another shop's user data.

- [ ] **C1.1** Log in as a customer on Shop A. Open browser devtools → Network → call `GET /api/me`. Note your `id`.
- [ ] **C1.2** Log out. Set `X-Shop-Id` header (or `?shopId=`) to Shop B. Repeat — does the same `id` resolve?
- [ ] **C1.3** As Shop B admin, attempt to grant points to a user ID belonging to Shop A. Confirm whether the operation is rejected. (Expected: rejected. Today: likely succeeds.)

### C2. Open redirect / session redirect logic
*From Backend finding #3 (`routes/auth.js:87-88` — `regenerate` discards `authRedirect`)*

- [ ] **C2.1** Visit a protected page like `/my-bookings` while logged out. You should be sent to `/login?next=/my-bookings`. After logging in, do you land on `/my-bookings`, or always `/book`?
- [ ] **C2.2** Try crafting `?next=https://evil.example.com` — does the post-login redirect refuse it? (Expected: stays on internal URLs only.)

### C3. Booking modal accessibility
*From Layout finding #1 (modal missing `role="dialog"`)*

- [ ] **C3.1** On `/book`, open the confirm/reschedule modal. Press `Tab` repeatedly — does focus stay inside the modal, or leak to the page behind it?
- [ ] **C3.2** With a screen reader (Mac: Cmd+F5 VoiceOver; Win: NVDA), open the modal — is it announced as a dialog?

### C4. XSS via `data-en-html` attribute
*From Frontend finding #1 (`public/app.js:37-39` — innerHTML assignment)*

- [ ] **C4.1** Grep the codebase for `data-en-html=`. Confirm every occurrence is a static string in HTML, not populated from DB/user input. Run: `grep -rn 'data-en-html' public/ public-landing/`
- [ ] **C4.2** If any are dynamically set in JS, mark FAIL and we fix immediately.

### C5. Review email job marks "sent" even when it didn't send
*From Email finding #1 (`jobs/index.js:52-58`)*

- [ ] **C5.1** Inspect a recent completed booking in DB where `review_email_sent_at` is set. Confirm the customer actually received the review email (check their inbox, or `email_log` table if you have one).
- [ ] **C5.2** Trigger the review job manually with a booking where the review token row is missing. Observe whether `review_email_sent_at` gets written despite no email going out.

---

## HIGH — fix before broader rollout

### H1. SMTP header injection via shop business name
*From Email finding #3 — subject lines embed unescaped `biz`*

- [ ] **H1.1** As a shop admin, set business name to `Test\r\nBcc: attacker@example.com` (or paste a CRLF). Trigger a booking confirmation email to yourself. Check the raw email headers — did `Bcc:` get injected?

### H2. APP_URL missing produces broken email links
*From Email finding #4*

- [ ] **H2.1** Temporarily unset `APP_URL` (or set it empty) in a non-prod env. Trigger a review email. Click the link in the email — does it go to a real review page, or a relative URL that 404s?

### H3. `findOrCreateWalkInUser` creates duplicate users for returning customers
*From Backend finding #5 (`lib/db.js:1000-1007` — 50-booking lookback)*

- [ ] **H3.1** Find a customer whose last booking was more than 50 bookings ago at a busy shop. As staff, add a walk-in for them using the same phone number. Does a duplicate user row get created? Check `users` table for two rows with the same phone.

### H4. Staff rotate-key brute force
*From Backend finding #6*

- [ ] **H4.1** As a staff member, hit `POST /staff/api/rotate-key` 20 times in 30 seconds with wrong current-key. Do you get rate-limited after a handful of attempts? Today: no.

### H5. Analytics exposes customer PII to non-admin staff
*From Backend finding #4*

- [ ] **H5.1** Log in as a non-admin staff. Open Analytics tab. Confirm what customer info is visible (names? emails? user IDs?). Business decision: is this OK?

### H6. Cached `_meCache` causes stale session
*From Frontend finding #5*

- [ ] **H6.1** Open `/book` in Tab A while logged in. In Tab B, log out (`/auth/logout`). Return to Tab A and reload `/book` — are you correctly sent to login, or does the stale cache let you through?

### H7. Staff schedule overwrite by non-admin
*From Frontend finding #2*

- [ ] **H7.1** As a non-admin staff member, open Staff Management → adjust hours only (no day chip toggle) → Save. Reload the page. Did your custom working-days config survive, or get reset to shop defaults?

### H8. Customer search API hammered on every tab open
*From Frontend finding #3*

- [ ] **H8.1** Open browser DevTools → Network. Switch in/out of the Manual booking tab 5 times. Confirm `/staff/api/customers/search` fires every single time.

### H9. Banner-warn contrast fails in dark mode
*From Layout finding #4*

- [ ] **H9.1** Toggle to dark mode. Trigger a warning banner (e.g. low-availability message, or anywhere `.banner-warn` is used). Use a contrast checker — does it pass WCAG AA (4.5:1)?

### H10. Drag-to-reschedule uses `window.confirm()`
*From Frontend finding #6*

- [ ] **H10.1** As staff on the calendar view, drag a booking to a new slot on mobile. Does the confirm dialog block the drag visually (stuck dragging state)?

---

## MEDIUM — schedule for next polish pass

### M1. Step indicator semantics
*Layout finding #2* — booking steps `<div>`s lack `aria-current`, no `<nav>` landmark.
- [ ] **M1.1** Tab through `/book`. Listen with screen reader — is current step announced?

### M2. Carousel "Select" button keyboard reachability
*Layout finding #6*
- [ ] **M2.1** Keyboard-only: navigate carousel → press arrow keys → can you reach and activate the "Select" button without a mouse?

### M3. Topbar sticky behavior on desktop
*Layout finding #9*
- [ ] **M3.1** Resize browser to 720px+ width. Scroll a long page. Does the topbar stick or scroll away?

### M4. Faux-italic on dates (no italic font loaded)
*Layout finding #5*
- [ ] **M4.1** On `/my-bookings`, look at the date column. Does the italic look synthesized (slanted regular weight) vs. true italic?

### M5. Plain-text fallback missing on emails
*Email finding #6*
- [ ] **M5.1** Send yourself a confirmation. View source — is there a `text/plain` part, or only HTML?

### M6. Resend default `from`
*Email finding #7*
- [ ] **M6.1** Send a confirmation. Check `From:` header. Is it `onboarding@resend.dev`? If yes, deliverability will suffer.

### M7. No Reply-To
*Email finding #8*
- [ ] **M7.1** Reply to a booking confirmation email as a customer would. Does it go anywhere useful?

### M8. Reminder emails for cancelled bookings
*Email finding #9*
- [ ] **M8.1** Cancel a booking that's 24h out. Wait for the reminder window. Does a reminder email still get sent?

### M9. Services bind drop after `loadServices()` reload
*Frontend finding #8*
- [ ] **M9.1** Open Staff Services tab → toggle language → try to add a new service. Do the Add/Save buttons still respond?

### M10. CSRF exempt list trailing-slash bypass
*Backend finding #11*
- [ ] **M10.1** Send `POST /auth/logout/` (trailing slash, no CSRF token). Does it 403, or does it pass through?

### M11. GDPR erasure doesn't scrub notifications / loyalty notes
*Backend finding #10*
- [ ] **M11.1** Delete a test user account. Query `notifications` and `loyalty_transactions` for any rows still referencing that user's name or `user_id`.

---

## LOW — backlog

- L1. Health endpoint leaks env-var presence (`server.js:436-438`)
- L2. Password reset tokens stored unhashed (`lib/db.js:256`)
- L3. `no-show` chip uses wrong dark-mode token (`my-bookings.html:91`)
- L4. Confirmation copy hardcoded "See you soon ✂️" (`lib/email.js:203`)
- L5. Reminder email has no manage-booking link (`lib/email.js:284`)
- L6. Waitlist drag `draggingIdx` closure race (`waitlist.js:96`)
- L7. Staff "next-up" uses browser local time, not shop timezone (`overview.js:175`)
- L8. Analytics date validation gap (`analytics.js:29-36`)

---

## Sign-off

- [ ] All CRITICAL passed or has a same-day fix scheduled
- [ ] All HIGH triaged (pass / scheduled fix / accepted-risk with note)
- [ ] MEDIUM/LOW logged for next sprint
