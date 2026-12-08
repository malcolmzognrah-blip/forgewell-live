# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

Forgewell is a static, multi-page HTML storefront (peptides/research chemicals e-commerce). There is
**no build system, no package manager, and no test suite** — every page is a plain `.html` file with
its CSS and JS inlined in `<style>`/`<script>` tags. There is no `package.json`, bundler, or linter
configured.

The backend (auth, product catalog, checkout/payment, order storage, admin) lives **outside this repo**
and is consumed purely as a JSON REST API under `/api/*`. Nothing in this repo implements those routes —
treat them as an external contract.

## Commands

- **Preview locally**: serve the directory with any static file server, e.g. `python3 -m http.server 8000`,
  then open `http://localhost:8000/home.html` (marketing landing page) or `http://localhost:8000/shop.html`
  (product catalog). API calls to `/api/*` will fail unless proxied to wherever the real backend is
  running — expect fetches on pages like `home.html`/`shop.html`/`product.html` to error out when
  previewed fully offline.
- **No build, lint, or test commands exist.** Do not invent `npm run` scripts — verify changes by opening
  the page in a browser and exercising the flow manually.

## Architecture

### Every page is (mostly) self-contained — cart/checkout/search logic has no shared JS

`header.html` and `footer.html` are the one exception to the "no shared markup" rule: on
`home.html`, `shop.html`, `product.html`, `login.html`, `orders.html`, `privacy.html`, `terms.html`,
`shipping.html`, `ruo-agreement.html`, `contact.html`, `why-us.html`, `coa.html`, `faqs.html`,
`about-us.html`, `cart.html`, and `checkout.html`, the header (logo, seven `.header-nav-link`s —
Home, Products, Why Us?, COA, FAQs, About Us, Contact Us — search, login-icon/cart-icon/hamburger,
all in a single row), the hamburger's `#nav-overlay` dropdown menu, and the footer are all fetched
at runtime from `/header.html` and `/footer.html` and injected into
`<div id="header-placeholder">` / `<div id="footer-placeholder">`. Each of those pages calls this loader
near the top of its trailing `<script>` block:
```js
Promise.all([
  fetch('/header.html').then(r => r.text()).then(html => { document.getElementById('header-placeholder').innerHTML = html; }),
  fetch('/footer.html').then(r => r.text()).then(html => { document.getElementById('footer-placeholder').innerHTML = html; })
]).then(wireHeaderFooter);
```
**All header/footer DOM wiring (hamburger toggle, login-icon session check, header/footer search
inputs, footer email-signup) lives inside `wireHeaderFooter()`**, duplicated verbatim in each of those
16 pages, and is only invoked from that `.then()` — never at top-level script-parse time. The
`.cart-icon` is a plain `<a href="/cart.html">` now (see Checkout flow below) so it needs no click
wiring of its own. If you add new header/footer interactivity, it must go inside
`wireHeaderFooter()` (in every one of the 16 pages) rather than as a top-level statement, or it will
silently no-op (or throw, for unguarded lookups) because the fragment hasn't loaded yet when the
script runs. `updateCartIcon()` is also called at the end of `wireHeaderFooter()` for the same reason
— the header's `.cart-icon` doesn't exist yet the first time the page tries to restore the cart count
from `localStorage`.

`admin.html`/`order-confirmation.html` were deliberately left out of this — they have a different,
simpler header (or none) and no footer at all, so pointing them at `header.html`/`footer.html` would
add UI they don't currently have, not just dedupe markup.

The header's `.header-nav-links` (all seven links) and `.hamburger` are mutually exclusive via a single
`@media (max-width: 1150px)` rule in each page's own `<style>` block — links inline in the row above
that width, hidden below it with the hamburger (and `#nav-overlay`, same seven links) taking over.
1150px isn't arbitrary: fitting seven links plus logo/search/icons on one line needs real room, and
this was tuned by measuring the actual rendered width rather than guessed — forcing the links to stay
visible below that point was verified to squeeze `.header-search-row` down to an unusable size well
before anything visibly overlaps. (It was 1050px before the nav links, search input text, and
Sign In/Cart labels were all bumped to a uniform `0.95rem` for visual consistency — the larger text
needed the wider breakpoint, re-measured the same empirical way.) `.header-search-row` itself is
intentionally small (`max-width:240px` by default, shrinking further at the 1150px and 420px tiers)
to leave room for all seven links.
Below 420px, `.login-icon-label`/`.cart-icon-label` ("Sign In"/"Cart" text) drop to `display:none`
(icon-only) — without that, those two labels alone are enough to squeeze the search box into visibly
overlapping the login icon on narrow phones. The visible label reads "Products" but the link (in both
the row and the dropdown) still points at `/shop.html` — don't grep for "Shop" expecting to find it.

Cart state logic (`addToCart`/`saveCart`/`updateCartIcon`) is still duplicated inline on all 16 pages
with no shared `.js` file. **A fix or feature to that logic must be manually re-applied to every page
that has a copy of it**, or the pages will silently drift out of sync. Grep for the function/variable
name across `*.html` before assuming a single-file edit is sufficient. Rendering the cart's contents
(`renderCartPage`, `updateCartQty`, `removeFromCart`, `calculateCartDiscount`) is `cart.html`'s job
exclusively — the other 14 non-checkout pages only add to the cart and update the header badge; they
no longer render cart contents themselves (there used to be a `renderCart()`/`buildCartPanel()` pair
duplicated on every page for a slide-out panel — removed when `cart.html` was introduced). Collecting
contact/shipping info and calling `/api/checkout` is `checkout.html`'s job exclusively — that used to
be a duplicated `getCheckoutInfo()` + `#checkout-email-overlay` modal on every page (opened by both
`cart.html`'s checkout button and a product card's "Buy Now"); both now just add to the cart (if
needed) and navigate to `/checkout.html` instead. `calculateCartDiscount` is duplicated in both
`cart.html` and `checkout.html` since each renders its own order-total preview independently — see
Checkout flow below. It has no rules of its own: both pages fetch them, see "Bulk discount
tiers" below. Placed orders are labelled by the backend instead: the `discountLines` array on
`GET /api/checkout/:orderId` and `/api/orders/mine` (from `orders.discount_source` and
`orders.discount_rule`) drives `order-confirmation.html`, the account Orders tab and the email.

### Bulk discount tiers (admin-configurable)

The automatic bulk discount is set in `admin.html` > **Discounts** (the tab button keeps
`id="tab-coupons"`) > **Bulk Discounts**:
- **Cart-total tiers:** up to 4, each a minimum subtotal, a percent and an enabled flag. The
  highest enabled tier the subtotal reaches takes its percent off the whole cart.
- **Per-item rule:** a minimum quantity of one item, a percent off that line, and an enabled flag.
- **Validation** (backend `lib/discountRules.js` `validateBulkRules()`, mirrored by `admin.html`'s
  `bulkRulesCheck()`): enabled tiers need strictly rising minimums *and* strictly rising percents;
  percents above 0 and at most 50 (`admin.html` also asks to confirm anything above 25%); minimum
  quantity a whole number, 2 or more. The server decides; the copy only shows mistakes early.
- **One discount per order**, unchanged: the biggest of per-item, cart tier, coupon and affiliate
  wins; a tie goes to per-item, then cart tier, coupon, affiliate (backend `applyBulkDiscount()`).
- **Storage:** `site_content` key `bulk_discount_rules` (JSON), read through backend
  `lib/bulkRulesStore.js`: cached in memory, replaced on save, re-read after 60 s. If it can't be
  read, the seeded defaults ($300 → 10%, 3+ → 10%) apply and an error is logged. Every save writes an
  `admin_audit_log` entry (`discounts.bulk_rules.update`, old → new).
- **Storefront:** `cart.html`/`checkout.html` `loadBulkRules()` fetch the enabled rules from
  `GET /api/content/bulk-discount-rules` for their preview math and labels ("Bulk discount (12% off
  $500+)", "Bulk discount (3+ of an item)"; `bulkDiscountLabel()` matches backend `bulkLabel()`).
  If that fetch fails they show no bulk line, just "Any bulk discount is applied when you place your
  order." `cart.html` also shows "Add $X more to get N% off your order." only when the next enabled
  tier is above the subtotal, within 20% of its minimum, and beats the discount winning now.
- **Placed orders keep their label:** each order snapshots the rule it was charged under in
  `orders.discount_rule` (jsonb, `{minSubtotal, percent}` or `{minQty, percent}`), so editing the
  tiers never rewrites an old order's label. Backend `bulk-discount-tiers-migration.sql` adds the
  column, backfills existing bulk orders with the old rules, and seeds the settings row.

### Live chat widget — shared files, not inlined

The customer live chat widget is the other exception to the no-shared-JS rule. Its code lives in
`/js/chat-widget.js` and `/css/chat-widget.css`, and the JS **injects its own markup** (launcher bubble
+ panel) into `<body>` — pages carry no chat HTML. These 19 pages include it at the very end of
`<body>`: `about-us`, `account`, `cart`, `checkout`, `coa`, `contact`, `faqs`, `home`, `index`,
`login`, `order-confirmation`, `privacy`, `product`, `reset-password`, `ruo-agreement`, `shipping`,
`shop`, `terms`, `why-us` (note: not `orders.html`, not `admin.html`):
```html
<link rel="stylesheet" href="/css/chat-widget.css?v=20260930-3">
<script src="https://cdn.socket.io/4.8.3/socket.io.min.js"></script>
<script src="/js/chat-widget.js?v=20260930-3"></script>
```
The socket.io client is version-pinned to the backend's installed `socket.io` (4.8.3) and must load
synchronously right before the widget script. If it fails to load, the widget bails out and injects
nothing. The stylesheet sits at the end of `<body>` (not `<head>`) on purpose, so it comes after each
page's own `<style>` in the cascade, the same position the old inline block had.

`data-wait-for-auth` on the widget `<script>` tag is for pages behind the mandatory login gate
(`home.html`, `shop.html`): it holds off `io()` until `gw-auth-ok` appears, so a visitor the gate is
about to redirect never opens a socket. Ungated pages omit it and connect eagerly on page load, and
that should stay: the launcher's unread badge needs the socket connected while the panel is closed.
Connecting no longer creates anything server-side. Since backend `6b6f19c`, a `chat_conversations`
row is created lazily, on a guest's name/email submit or the first persisted message.

Widget header: a chevron that only minimizes (the socket, conversation and thread are kept), a
centred "Chat" title, and an "End Chat" button with an inline confirm. Confirming sends
`chat:customerClose`, shows a widget-only "Chat ended" line, then does `socket.disconnect()` followed by
`socket.connect()` so the next open is a fresh session (guests get the name/email step again). End
Chat is hidden whenever there's no active conversation: no row yet, the name/email step, the offline
form, or already closed. A red unread count on the launcher tracks admin messages that arrive while
the panel is hidden, capped at "9+", and clears on open and on End Chat.

**Any change to `chat-widget.js` or `chat-widget.css` must bump `?v=` on both includes in all 19
pages in the same commit**. Otherwise returning visitors keep a stale cached copy.

### "Notify When In Stock" modal — shared files, not inlined

The third exception to the no-shared-JS rule. `/js/stock-notify.js` + `/css/stock-notify.css` inject
the back-in-stock signup modal into `<body>` on first use and expose `window.openStockNotify(productId)`.
It's the only signup implementation: `product.html`'s out-of-stock "Notify When In Stock" button and the
same button on out-of-stock `shop.html`/`home.html` cards all call it. Guests just give an email; it POSTs
`{ productId, email }` to `/api/stock-notify`. A kit signs up under the kit's own id even when it's only
out of stock via its backing vial; the backend's job holds the email until the kit is really buyable.
Included at the end of `<body>` on those three pages, right after the chat widget:
```html
<link rel="stylesheet" href="/css/stock-notify.css?v=20261029-1">
<script src="/js/stock-notify.js?v=20261029-1"></script>
```
**Any change to either file must bump `?v=` on both includes in all three pages in the same commit.**

### Affiliate link capture — shared file, not inlined

The fourth exception to the no-shared-JS rule. `/js/ref-capture.js` stores an affiliate code from an
affiliate link (`?ref=CODE`, any page) in `localStorage.forgewell_referral_code` and exposes
`window.getStoredReferralCode()` / `window.clearStoredReferralCode()`. It's loaded in `<head>`, right
after `<meta charset>`, on the same 19 storefront pages as the chat widget — on `home.html`/`shop.html`
that's before the login-gate script, so the code is stored before the gate's redirect to `index.html`:
```html
<script src="/js/ref-capture.js?v=20261117-1"></script>
```
**Any change to it must bump `?v=` on all 19 includes in the same commit.**

### Site activity tracker — shared file, not inlined

The fifth exception to the no-shared-JS rule. `/js/track.js` sends anonymous activity events to
`POST /api/track` for admin.html's **Activity** tab. It's loaded in `<head>` right after
`ref-capture.js`, on the same 19 storefront pages, so `window.fwTrack(type, metadata)` and
`window.fwSessionId()` exist before any page script runs. `home.html`/`shop.html` add
`data-wait-for-auth`, which holds the page_view until the login gate adds `gw-auth-ok`:
```html
<script src="/js/track.js?v=20261130-1"></script>
```
**Any change to it must bump `?v=` on all 19 includes in the same commit.**

What it sends, and from where:
- **page_view**: on load, and on a bfcache Back/Forward restore. Includes the referrer *host*, and only when it's another site.
- **product_view**: `product.html`, right after `renderProduct()`. That's after the out-of-stock switch, so only the strength actually shown counts.
- **add_to_cart**: one line at the end of `addToCart()` on the 13 pages that have it, one event per unit. A change there goes in all 13 copies, like the rest of the cart logic.
- **checkout_start**: `checkout.html`, once per load.
- **search**: a delegated listener inside track.js covers the header/footer catalog search and `shop.html`'s box, so `wireHeaderFooter()` has no tracking code.

`checkout.html` also sends `fwSessionId()` as an `X-FW-Session` header on its two checkout POSTs
(`withActivitySession()`), so the backend's order_placed event carries the session for the funnel.

Privacy rules:
- **No cookies.** The only thing stored is a random id in sessionStorage (`forgewell_activity_session`), scoped to one tab.
- **Global Privacy Control:** with `navigator.globalPrivacyControl` on, nothing is sent and `fwSessionId()` returns null, so no header either.
- **Server side** (backend `lib/activity.js`):
  - No raw IP or user agent is stored, only a daily-salted hash and the device type.
  - Bots, `/admin*` paths and requests carrying the admin cookie are dropped.
  - Query strings are stripped except `utm_*`.
  - Search terms that look like an email address or phone number are stored as null.
  - Google's renderers and tools are dropped as bots (`Google-InspectionTool`, `GoogleOther`, …). The Google app (`GSA/`) is real people and counts.
  - A **burst** is dropped: one visitor (same daily hash) starting more than 10 new sessions within 60 s, like a crawler opening each page in a fresh tab (a shopper middle-clicking 6–8 product tabs still counts). Tunable in `BURST_MAX_SESSIONS`/`BURST_WINDOW_MS`.
  - `/api/track` always answers 204, so **every event that isn't stored gets one `[track]` log line in pm2** with its reason: `rate_limited` (once per IP per minute), `invalid_json`, `bot`, `admin` (your own browsing while an admin session cookie exists), `gpc`, `invalid` (+ which check), `burst`, `body_error`, or `insert failed` with the Postgres code. These lines never contain an IP, session id or search text. A user agent appears only on bot and burst lines (trimmed to 120 characters). To see drops: `sudo pm2 logs forgewell-backend --nostream --lines 2000 | grep "\[track\]"`.
- **Server-side events** (signup, login, order_placed, order_paid) are written by the backend itself and can't be sent from a browser.

**pm2 must stay in fork mode with one instance.** The visitor-hash salt lives only in that
process's memory and is replaced at midnight America/Chicago (`ACTIVITY_TZ`). In cluster mode,
each process would have its own salt and count the same visitor more than once. Moving to cluster mode
means moving the salt to a shared, non-persisted store first (for example Redis with
persistence off for that key). Day boundaries everywhere (rollup, "today", charts) are
`ACTIVITY_TZ`. The backend's job keeps raw events for `ACTIVITY_RETENTION_DAYS` (default 90),
then only the daily rollup remains. See backend `activity-migration.sql`.

### Affiliate code (Refer & Earn)

An approved affiliate has ONE code (`customers.referral_code`), used as the link (`/?ref=CODE`) or
typed: in `index.html`'s Sign Up "Affiliate code (optional)" field (prefilled from a stored link
code), or in the cart's promo code box (the same box as coupons; coupons can never equal an affiliate
code). A signed-in customer with no paid order gets the admin-set first-order discount (Affiliate >
Settings, "New-customer discount", 0 = none and no "N% off" text anywhere); it competes with bulk and
coupons, biggest single discount wins. The backend decides and enforces everything (sign-in required,
first order only, no own code, no re-attribution); `cart.html`/`checkout.html` only preview it via
`POST /api/referrals/code-check` and `GET /api/referrals/my-first-order-discount`, and checkout
errors carry `codeError: true` so they show next to the promo code. Commission: the first paid order
of a referred customer only, worded by the backend (`commission.summary` from
`/api/content/referral-program-settings`). The footer's "Become an Affiliate" goes to
`account.html#referrals`; signed out, `account.html` sends visitors to `login.html?next=...`, which
returns them there after login (same-site paths only).

### Search engines (robots, sitemap, head tags)

Under the account-required-to-browse rule (see the login gate below), only the **ungated** pages are
for search engines: `/` (`index.html`), `product.html`, `coa.html`, `about-us`, `why-us`, `faqs`,
`contact`, `shipping`, `ruo-agreement`, `terms` and `privacy`. `home.html`, `shop.html` and `login.html` carry
`<meta name="robots" content="noindex">`.

- **`robots.txt`** (repo root) disallows `/admin*`, `/account*`, `/checkout*`, cart/orders/
  order-confirmation/reset-password and `/api/`, but **allows** `/api/products`, `/api/content/`,
  `/api/lots/` and `/api/auth/me`. Pages render their content from those endpoints in the browser,
  so blocking them would make pages render empty for Google. `/api/auth/me` must stay allowed: the
  home/shop login gate redirects only on a real 401 and *reveals the page* on any other failure. A
  robots-blocked fetch would show the gated catalog to Googlebot (cloaking).
- **`sitemap.xml`** is generated by the backend (`GET /api/sitemap.xml`, `lib/sitemap.js`) from the
  products table. nginx serves it at `/sitemap.xml` through a `location = /sitemap.xml` proxy, so
  there's no file here. It lists the public pages plus **one URL per product family**:
  `/product.html?id=<the family's lowest-strength listed product>`. A family is a
  `groupKeyFor()` group (vials and kits are separate families).
- **Static pages** have a unique `<title>`, meta description, canonical link and `og:*`/`twitter:card`
  tags hard-coded in `<head>`. The default `og:image` is `images/forgewell-logo-full.png`.
- **`product.html`** sets its own tags from JS (`setProductHeadMeta()`):
  - Title "Tirzepatide 20mg — Forgewell".
  - A fixed research-use-only description. It says "Third-party tested, with lot tracking and a
    Certificate of Analysis" only when `current_lot_has_coa` (from `/api/products`) is true: the
    product's current, non-voided lot has a COA linked to it. A kit uses its backing vial's flag,
    since kits have no lots of their own. Otherwise it says "Lot-tracked." `spec_has_coa` is not
    used for this: it means the latest COA uploaded, which can belong to an older lot.
  - `og:image` = the product image.
  - Canonical = the family URL (`familyCanonicalId()`).
  - Error states get `noindex` (`renderError()`).
- **The "lowest strength" rule is duplicated:** `strengthAmount()`/`packCount()`/`compareStrength()`/
  `familyCanonicalId()` in `product.html` mirror backend `lib/sitemap.js`. Change both together, or
  the sitemap and the canonicals will name different products. The rule: lowest first number in
  `dosage` (mg-normalized), then smallest pack, then id.
- **All SEO wording is research-use-only:** no human use, dosing or benefit claims, and no prices
  or Product structured data (Google's shopping policies).
- **Error text:** `index.html`/`login.html` sign-in error sentences are inserted by JS only when
  `?error=...` says so, so they never sit in the page for snippets.
- `index.html` (`/`) has a short descriptive intro and links to the public pages, above the
  consent and sign-in steps.

### Product pages are rendered dynamically

`shop.html` fetches the live catalog from `GET /api/products` and renders cards into `#grid`
(category tabs + pagination). `home.html` does its own separate `GET /api/products` fetch and renders
a fixed top-8 selection into `#most-popular-grid` (a horizontal-scroll list, no pagination/filtering).
Both pages render `.card` markup via the same `buildCardHtml()` function, duplicated in each file per
the no-shared-JS rule above. Clicking a card navigates to `/product.html?id=<productId>`, which
re-fetches `/api/products`, finds the matching product client-side, and renders it into
`#product-root`. The header search box's "jump to product" feature on all 16 pages that embed the
shared header (see above) also routes to `/product.html?id=<productId>` against the same live
catalog. The 20 legacy pre-rendered `forgewell-product-<slug>.html` pages and the `PRODUCT_PAGE_MAP`
object that used to route search to them have been removed — `product.html` is now the only
per-product page.

### Strengths and stock (one family, per-strength stock)

Each strength (mg option, or kit dosage × pack size) is its own `products` row with its own
`stock_status`, which `/api/products` sends as the **effective** per-strength status (paused, or no
sellable vials — backend `lib/inventory.js`). There is no family table: strengths are grouped by
name with `groupKeyFor()` (duplicated in `shop.html`, `product.html`, `home.html`, and backend
`lib/popularity.js`). The backend never decides stock per family; checkout refuses an out-of-stock
strength by its own id.

- `shop.html` `applyFamilyStock()`: a card is out of stock only when **every** strength is.
  Otherwise the card is built from the cheapest **in-stock** strength (link, Add/Buy, price, sale
  badge, photo). "In Stock Only" uses the same family flag, and so does ordering: under every sort
  option, in-stock cards come first and out-of-stock cards sink to the bottom, each group keeping
  the chosen sort's order (`sortGroupList()`, before pagination). The shop's tab/sort/filter/page/
  scroll (`forgewell_shop_state`, sessionStorage, saved on a product click and on `pagehide`) is
  restored only when returning: from `product.html` (referrer) or a Back/Forward navigation. A fresh
  visit (nav link, logo, bookmark) starts clean. The controls have `autocomplete="off"` so the
  browser never refills them over the restored state.
- `product.html`: opening an out-of-stock strength switches to the cheapest in-stock sibling
  (same pack size first). The sibling is rendered **in place** and `history.replaceState()` moves
  the address bar to its `&from=<id>` URL. It is not a navigation, because the family's canonical URL
  (its lowest strength, see "Search engines" below) is often an out-of-stock strength, and a redirect
  away from a canonical URL is an error to search engines. The notice ("10mg is currently out of
  stock. Showing 20mg.") links back to the 10mg page with `&exact=1`.
  `&exact=1` means "this exact strength": no switch. Out-of-stock strength pills are marked "Out of
  stock" but stay clickable and open with `&exact=1`, so visitors can use "Notify When In Stock" for
  that strength. Pills for a combination that doesn't exist stay disabled.
- `cart.html` item links carry `&exact=1`. `home.html` Most Popular replaces an out-of-stock pick
  with its family's cheapest in-stock strength, de-duplicated.

### Client-side state is localStorage, not cookies

- `forgewell_cart` — JSON array of `{ productId, name, price, qty }` (no image field — `cart.html`
  looks up each item's image by matching `productId` against a live `GET /api/products` fetch instead).
  Written by `addToCart`/`saveCart` on every page with the cart script block; rendered only by
  `cart.html`'s `renderCartPage()`; read (and cleared on a successful order) by `checkout.html`.
- `forgewell_checkout_email`, `forgewell_shipping_address` — collected on `checkout.html`'s own page-level
  form (not a modal — see Checkout flow), saved right before the `/api/checkout` POST, and reused to
  autofill the form on a future visit.
- `forgewell_last_order_id` — set right before redirecting to the payment provider's `paymentUrl`, read by
  `order-confirmation.html`.
- `forgewell_age_verified` — set to `'yes'` by the age-gate overlay (see below) once a visitor accepts;
  read on every load of `home.html`/`shop.html` to decide whether to show the gate again.

Session/auth state (`/api/auth/me`, `/api/admin/me`) is **cookie-based** (`credentials: 'include'` on every
fetch) — separate from the localStorage cart state. Customer auth (`/api/auth/*`) and admin auth
(`/api/admin/*`) are independent sessions; `admin.html` never touches `/api/auth/*`.

### Age-gate overlay (home.html, shop.html)

`home.html` and `shop.html` each open with a full-page `#age-gate-overlay` / `#age-gate-modal` — a
fixed, `z-index:9999` modal ("Research use only") with three checkboxes (age 21+ confirmation,
research-use agreement, and a "Remember my choice" box checked by default) and two buttons. **Accept**
stays visually disabled (`opacity:0.5; pointer-events:none`) until both the age and research-use
checkboxes are checked, at which point a `.enabled` class makes it clickable; clicking it writes
`forgewell_age_verified = 'yes'` to localStorage only if "Remember my choice" is still checked, then
removes the overlay. **Exit** ignores checkbox state entirely and immediately hard-navigates to
`https://www.google.com` — it's a way off the site, not a "no" answer the page does anything else with.
On every load, an inline script (right after the modal's own markup, before the
`header.html`/`footer.html` fetch) checks `forgewell_age_verified` first and removes the overlay
immediately if it's already `'yes'`, so returning visitors never see it flash.

This is implemented independently on **three** pages, `home.html`, `shop.html` and `product.html`.
They use the same markup, CSS, script and wording, copy-pasted per the no-shared-JS rule (see above),
so a wording change goes in all three. `product.html` got it because it's where visitors from search
engines land. It's an overlay, so the real product content still renders underneath for crawlers.
All three use the same `forgewell_age_verified` key, so accepting on one covers the others. It's
deliberately **not** on the other pages that share `header.html`/`footer.html` (landing directly on
`cart.html`, or the policy pages, skips it), nor on `admin.html`/`order-confirmation.html`.

### Mandatory login gate (home.html, shop.html)

`home.html` and `shop.html` are **not** freely guest-browsable — account creation is mandatory to
browse either one. Each opens with `<style>html:not(.gw-auth-ok){ visibility:hidden; }</style>` plus an
inline script (before anything else in `<head>`, ahead of even the age-gate markup) that calls
`GET /api/auth/me` with `credentials:'include'`: a non-ok response (or a network failure) immediately
`window.location.replace()`s the visitor to `/index.html` — the real landing page, with its own
Log In/Sign Up form (`#tab-login`/`#tab-signup`) and the age-verification/research-use agreement
checkboxes. A successful response instead adds the `gw-auth-ok` class, which is what actually reveals
the hidden page content. This hides the real page and bounces an unauthenticated visitor straight to
the sign-in step rather than flashing gated content first — a direct/bookmarked link to `home.html` or
`shop.html` can't bypass it either, since the check runs before the page renders anything.

This is a separate, earlier gate from the age-gate overlay documented above, which still runs
unchanged for whoever *does* have a session but hasn't accepted it yet on this device/browser — the
two are independent and both can apply in sequence (login gate first, then age-gate on first visit
after signing in).

**`product.html`, `cart.html`, and `checkout.html` are unaffected by this login gate** — none of them
carry the `gw-auth-ok`/`/api/auth/me` check, so all three remain fully reachable without an account.
Guest checkout is still the default and fully supported at the actual point of purchase (see the
Checkout flow section below); it's specifically the two catalog-browsing entry points, not the
purchase path itself, that now require signing in first.

### Checkout flow

Both the cart and checkout are dedicated pages — `cart.html` and `checkout.html` — not panels or
modals. The header's `.cart-icon` is a plain `<a href="/cart.html">` (in `header.html`) with no
click-handler JS of its own. There used to be a JS-built `<div id="cart-panel">`
(`buildCartPanel()`/`renderCart()`) that the cart-icon opened, and a JS-built `#checkout-email-overlay`
modal (`getCheckoutInfo()`) that both the cart and a card's "Buy Now" opened for contact/shipping
info — both were duplicated on every page and are gone now. `cart.html` and `checkout.html` follow the
same shared-header/footer pattern as the other 14 pages, but `cart.html` is the only one that renders
cart *contents* (see previous section) and `checkout.html` is the only one with the contact/shipping
form and shipping-method selector. The hamburger dropdown's links (same seven as `.header-nav-links` —
see the header section above) still don't include a cart or checkout entry, since the header row's
cart icon already covers it.

Every "buy" entry point now converges on `checkout.html`: `cart.html`'s "Proceed to Checkout" button,
a product card's "Buy Now" button (`home.html`/`shop.html`), and `product.html`'s own dedicated
"Buy Now" button all just add to the cart if needed (skipped for `cart.html`, which already has
items) and `window.location.href = '/checkout.html'` — no more per-entry-point modal or direct
`/api/checkout` call. This is a real behavior change for card-level Buy Now: it used to check out only
that one item, ignoring whatever else was in the cart; now it adds the item to the cart and checks out
the whole cart.

`checkout.html` redirects to `/cart.html` immediately if `forgewell_cart` is empty (nothing to check
out). It shows the same contact/shipping fields the old modal had (email, full name, address line 1,
line 2 optional, city, state, zip, country — defaults to `US`), autofilled from
`forgewell_checkout_email`/`forgewell_shipping_address` with the same validation rules as before, plus
a shipping-method radio group (`SHIPPING_METHODS` — USPS Flat Rate $11.99, UPS/FedEx Ground $14.99,
UPS/FedEx 2nd Day Air $21.99) that recalculates the displayed order total live on change. **That total
is a client-side preview only** — same caveat as the existing bulk/cart discount preview
(`calculateCartDiscount`): the external backend "recalculates the real charge from scratch," and
today's `/api/checkout` POST body is unchanged (`{ items: [{ productId, qty }], customerEmail,
shippingAddress }` — no shipping method included), so there's no guarantee the shown total matches
what's actually charged. On success (`payment.paymentUrl` present) the cart is cleared and the browser
redirects to the external hosted payment page, same as before.

### Trust badges (product.html)

Below the Add to Cart/Buy Now buttons, `renderProduct()` renders a `.trust-badges` grid (2 columns)
of five icon+label items — Third-Party Tested, Free Shipping Over $250, 14-Day Returns, Batch & Lot
Tracking, Secure Ordering — preceded by a `.trust-note` line ("For laboratory research use only.").
This replaced an earlier plain-text `.trust-row` (`COA Available` / `Third-Party Tested` /
`Ships Discreetly`, no icons) — don't expect to find `.trust-row` in the codebase anymore. Each
badge's SVG is inlined directly in the JS template string using the same convention as the header's
icons (`viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
stroke-linejoin="round"`, 16px here vs. the header's 20px) so they read as part of the same icon
family. This block exists only on `product.html` — it's not part of the shared `header.html`/
`footer.html` fragments and isn't duplicated anywhere else, so a wording or icon change is a
single-file edit.

### Images

Product images live in `images/` and are referenced as `images/<name>.png`. `resolveImagePath()`
(duplicated in `product.html`, `shop.html`, `home.html`, and `cart.html` — the pages that render an
actual product image, as opposed to just a product name/price) treats a path starting with `http` as
absolute, one starting with `/` as already site-rooted, and everything else gets a leading `/`
prepended (paths come from the product DB as `images/foo.png`, relative to site root).

### Favicon

`favicon.svg` (primary) and `favicon.png` (256×256 fallback for browsers without SVG favicon support)
live in the repo root and are the same anvil-and-spark mark used inline in `header.html`'s
`.logo-mark` SVG, but re-centered: the header copy's `viewBox="0 0 200 200"` doesn't actually bound
its own artwork (paths run from x:20–158, y:-20–92), which is fine inline where the header's flexbox
clips/positions it, but would crop the flame's tip and sit off-center as a standalone icon. `favicon.svg`
uses the same `<path>`/`<rect>` data with `viewBox="4 -49 170 170"` instead — recomputed to center that
exact bounding box with even padding on all sides — and nothing else. `favicon.png` was rendered from
that SVG via headless Chromium (no image-conversion tool is installed in this environment) rather than
hand-drawn, so the two stay pixel-faithful to each other. Every one of the 18 real pages (the 16 with
`header.html`/`footer.html` plus `admin.html` and `order-confirmation.html`, which don't use those
fragments but still need a tab icon) links both directly in its own `<head>`:
```html
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="alternate icon" href="/favicon.png">
```
This is a `<head>`-only asset with no shared-fragment mechanism backing it (unlike header/footer), so a
future logo change means re-deriving both files and touching all 18 pages' `<head>`, not just one file.

### Certificate of Analysis (COA) PDFs

`coa/` holds one PDF per product, named `<product.id>.pdf` — the same `id` already used in that
product's own URL (`/product.html?id=<productId>`). There's no manifest or database entry to keep in
sync: `product.html`'s `checkCoaExists()` does a `HEAD /coa/<id>.pdf` request on page load and treats
any non-200 or network error as "no PDF," so a product with no file there just shows nothing — never a
broken link. This was a deliberate choice over a manifest file specifically to avoid a second thing
that could drift out of sync with what's actually in the folder; dropping in a correctly-named PDF is
the whole workflow.

When a PDF exists, `wireCoaLink()` does two things: it reveals `#gallery-thumbs` (CSS for this already
existed, unused, before this feature) with two thumbnails — the vial photo (`data-role="image-thumb"`,
clickable, swaps `#gallery-main-img`'s `src`; this generalizes if a product ever gets more than one
photo) and a document-icon thumbnail that opens the PDF via a plain `target="_blank"` link, no JS
needed for that part — and it also points the pre-existing (previously dead, `href="#"`) "View
Certificate of Analysis" link near the Buy buttons at the same PDF. Both start hidden in the initial
render and only appear once `checkCoaExists()` resolves true; with no COA, the gallery looks exactly
like it did before this feature (single image, no thumbnail row).

### Backup files

`shop.html.backup`, `shop.html.backup2`, `shop.html.backup-20260804` are snapshots left in the repo root —
not served, not linked, not part of the live site. Don't edit them as if they were live pages.

## Open items

- **Login gate fails open (home.html, shop.html), not built yet.** `checkSession()` sends a
  visitor to the sign-in page only on a real 401 from `/api/auth/me`. On any other failure (5xx,
  network error, timeout), it retries once and then reveals the gated catalog. That was deliberate,
  so a blip doesn't log out a signed-in customer. But it means a backend outage, or any client whose
  auth check fails, sees the catalog without an account. For crawlers this is guarded by robots.txt
  allowing `/api/auth/me` and by `noindex` on both pages. Consider failing closed: redirect to
  sign-in on any auth-check failure, perhaps after the existing retry, with a "couldn't check your
  session" message so a signed-in customer knows to try again. Note it in the change, because it
  turns any `/api/auth/me` outage into "everyone is sent to sign-in".

**Coupon/discount follow-ups (from the 2026-12-08 coupon hardening; not built):**

- **Customer-facing order cancel.** A customer can't cancel their own unpaid order. Today a
  coupon held by an unpaid order is only freed when its stock hold expires (card 30 min,
  PayRam 2 h) or the order is cancelled (PayRam CANCELLED webhook, or the 48 h sweep). Checkout's
  "You have an unpaid order (FW-…)" message offers only a finish link (PayRam), plus the
  hold's end time. A cancel would need: a signed-in owner check, `pending_payment` only, never a
  card order whose `reference_id` is set (a charge may have reached Intuit), `releaseOrder()`,
  and a decision about the open PayRam invoice. It changes the payment flow, so get approval first.
- **`per_customer_limit` > 1 needs a migration.** `coupon_redemptions` has UNIQUE (email, code),
  so only a customer's first use is ever recorded, and a limit of 2+ would never be reached. Admin
  create/edit refuse it for now (`COUPON_LIMIT_ABOVE_ONE_ERROR` in backend `routes/admin.js`, and the
  note in `admin.html`'s coupon form). Fix: drop or replace that unique key (e.g. unique on
  `order_id`), then lift the check. The duplicate-redemption alert (`lib/couponRedemption.js`) then
  only fires for an over-limit race.
- **Cross-device cart clear.** The cart (`forgewell_cart`) is cleared only in the browser that
  reached `order-confirmation.html`. Spec:
  - Backend: `GET /api/cart/mine` also returns `lastPaidOrderAt`, the newest `paid_at` for the
    customer.
  - Frontend: `saveCart()` writes `forgewell_cart_updated_at`. On `cart.html` and the pages that
    already run `reconcileCartWithServer()`, for a signed-in customer: clear the local cart when the
    server cart is empty and `lastPaidOrderAt` is later than `forgewell_cart_updated_at`.
  - A local cart with no timestamp yet (written before this change) is cleared only if its items
    exactly match the last paid order's line items.
  - This replaces the `forgewell_last_order_id` gate, which only works in the browser that placed
    the order.
