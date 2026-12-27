# dmosh license fulfillment

This Cloudflare Worker handles direct-account Stripe Checkout Sessions for one dmosh desktop Payment Link. A signed event can identify a session. Only a fresh Stripe lookup can authorize delivery. The Worker accepts one matching unit on a completed, paid, positive-value one-time purchase. [Stripe's fulfillment guide](https://docs.stripe.com/checkout/fulfillment) covers delayed payments and concurrent notifications.

## Local verification

Use Node 22.13+ or 24 and install this directory's dependencies with `npm ci`. Run `npm run test:checkout` for signed fixtures, mocked Stripe and Resend requests and an in-memory SQLite ledger. Run `npm test` to include the Rust `licctl` interoperability test. The latter requires Cargo. Both tests use temporary signing keys.

## Set up an isolated test destination

1. Copy `wrangler.toml` to the ignored `wrangler.test.toml`. Give the test Worker its own name, set the four commented variables under `[vars]`, and fill in the `ORDERS` binding with a dedicated D1 database. Apply `migrations/0001_deliveries.sql` before routing traffic. Pass the correct `--config` to Wrangler for every operation. The checked-in template lacks the required account configuration.
2. Set `STRIPE_MODE` to `test`. Read `DMOSH_PAYMENT_LINK_ID` (`plink_`), `DMOSH_PRICE_ID` (`price_`) and `DMOSH_PRODUCT_ID` (`prod_`) from the same Stripe sandbox. The public buy URL has a different identifier. Verify the link sells the intended desktop license with fixed quantity one. Check active links, legacy offers, local currencies, promotions and taxes before switching over. The configured Price identifies the offer even when a paid total varies.
3. Use Worker secrets for `STRIPE_SECRET_KEY` (prefer a restricted key with read access to Checkout Sessions and their expanded line items), `STRIPE_WEBHOOK_SECRET` (this destination's signing secret), `RESEND_API_KEY` and `LICENSE_PRIVATE_KEY` (a separate test Ed25519 seed). Keep all credentials separate from Retwin. The sender and download URL come from `FROM_EMAIL` and `DOWNLOAD_URL`. Test mode sends only to [Resend's simulated delivery address](https://resend.com/docs/dashboard/emails/send-test-emails). Use synthetic buyers because the key encodes the Checkout email.
4. Subscribe the account's own snapshot destination to `checkout.session.completed` and `checkout.session.async_payment_succeeded`. The Worker ignores Connect and organization-context events. Check for old unfiltered destinations before making test purchases. Test one dmosh and one Retwin order against both endpoints. Replay both events sequentially and concurrently. Confirm a single dmosh delivery for its own paid order and none for unrelated, unpaid or canceled orders. A generic Stripe fixture lacks the configured objects.

## Production cutover

Preserve the current dmosh signing seed, the embedded desktop public key and the original email-based license format. Use a distinct live configuration, D1 database, `live` mode, live IDs and correct destination credentials. Verify every active route and its permissions before switching the existing endpoint. Reconcile purchases sent by the old Worker before replaying historical events. The new ledger starts empty. Ensure the old unfiltered handler no longer receives events before sharing an account with Retwin.

In the live configuration set `DMOSH_CUTOVER_EPOCH` to the first Stripe event creation second the new ledger should handle. Use ten-digit Unix seconds in UTC at or before deployment. Inspect the last successful deliveries and pending purchases before choosing the boundary. Keep that value stable across deployments. Omit it for a new installation without older orders. Test mode ignores it.

The boundary applies to the signed event's `created` field. Earlier events are acknowledged without sending mail, even on replay. An event exactly at the boundary is eligible. A new asynchronous success can finish an older session. Check overlapping old and new deliveries and reconcile any older unsettled sessions manually. Check payment, refund and dispute history in Stripe and previous delivery in Resend before manual issuance. This handler checks the paid session only and does not handle refunds or revoke offline keys.

A GET returns `dmosh fulfillment v2` when the required settings are present. An incomplete configuration or malformed or future live boundary returns HTTP 503. Verify signed deliveries separately to check provider permissions and database access. A paid single-unit order on the expected link with a different price or product returns HTTP 503 without sending. Review the offer and current payment before retrying. Other links are ignored.

## Retries and reconciliation

A D1 row per mode and Checkout Session holds a request fingerprint, timestamps and a 60-second send lease. A successful Resend API acceptance records `sent_at`. Inbox delivery is separate. Duplicate successful sessions return HTTP 200. Configuration failures, missing paid-order email, transient errors and unconfirmed in-flight deliveries return HTTP 503 so Stripe can retry.

The same order always uses the same [Resend idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys). Automatic sends stop after 23 hours from the first attempt, before Resend's 24-hour window closes. Changed message content also prevents an automatic retry. Monitor rows with `sent_at IS NULL` and failed Stripe deliveries. Compare the Stripe session and Resend delivery history before resolving a stuck row or authorizing a manual send. Never clear a row and replay blindly.
