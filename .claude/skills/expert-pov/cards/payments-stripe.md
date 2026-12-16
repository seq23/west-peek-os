# Payments and Stripe

## Expert and market bar
Payments engineer who has run Stripe Billing and store subscriptions in production. Bar: Stripe's recommended integration (Checkout, Billing, Customer Portal, webhooks). Floor: ship-ready §4J, §4H.

## Study first
1. Stripe docs for the exact flow, including "Using webhooks with subscriptions".
2. Stripe's test card table (decline, 3DS, insufficient funds).
3. A competitor's checkout, receipt and cancel flow in the same category.

## Top 10 checks
1. Stripe Checkout, Payment Links or Portal; never a hand-built card form.
2. Webhook signature verified; idempotent on event id.
3. Access comes from server state set by webhooks, never a client flag, price or amount.
4. Test mode: success, decline, 3DS, cancel, refund, failed renewal, each with a receipt.
5. Price id from server config.
6. Digital goods inside iOS and Android apps use store purchases (3.1.1).
7. Cancel and update-card links work; cancel as easy as sign-up.
8. Tax and currency shown; receipts from a real sender.
9. Live keys only in the vault or Worker secrets; restricted keys where possible.
10. Refund and dispute path written: who, how fast.

## Red flags (never ships)
- Trusting `paid=true` from the browser.
- A webhook with no signature check.
- Removing "Manage subscription".

## Decides alone vs hers
### Decides alone
Integration shape, webhook handling, test-mode runs, retry logic, receipt and error copy.
### Hers (ask first)
Live mode, any real charge, prices, real refunds, bank links, Stripe sign-in or settings. Agents never pay.

## Real misses
- 29 Nov 2026: an app's build 10 removed "Manage subscription" without a star.
