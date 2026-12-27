import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from '../src/worker.mjs'
import { mintKey } from '../src/license.mjs'

function fixture(t, live = false) {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../migrations/0001_deliveries.sql', import.meta.url), 'utf8'))
  t.after(() => db.close())
  const mode = live ? 'live' : 'test'
  const env = {
    STRIPE_MODE: mode, STRIPE_SECRET_KEY: 'rk_' + mode + '_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture',
    DMOSH_PAYMENT_LINK_ID: 'plink_dmosh', DMOSH_PRICE_ID: 'price_desktop', DMOSH_PRODUCT_ID: 'prod_dmosh',
    LICENSE_PRIVATE_KEY: randomBytes(32).toString('base64url'), RESEND_API_KEY: 'fixture',
    FROM_EMAIL: 'dmosh@example.test', DOWNLOAD_URL: 'https://example.test/download',
    ORDERS: { prepare: (sql) => ({
      bind(...values) {
        const query = db.prepare(sql)
        const args = Object.fromEntries(values.map((value, i) => ['?' + (i + 1), value]))
        return { first: () => query.get(args), run: () => query.run(args) }
      },
    }) },
  }
  const ref = {
    object: 'checkout.session', id: 'cs_' + mode + '_example', livemode: live, payment_link: env.DMOSH_PAYMENT_LINK_ID,
    customer_details: { email: 'event@example.test' },
  }
  const event = { type: 'checkout.session.completed', livemode: live, data: { object: ref } }
  const item = { quantity: 1, price: { id: env.DMOSH_PRICE_ID, product: { id: env.DMOSH_PRODUCT_ID } } }
  const session = {
    ...ref, payment_link: { id: ref.payment_link }, mode: 'payment', status: 'complete', payment_status: 'paid',
    amount_total: 1900, customer_details: { email: 'buyer@example.test' }, line_items: { data: [item], has_more: false },
  }
  const api = { stripe: () => Response.json(session), resend: () => Response.json({ id: 'receipt' }) }
  const reads = [], sends = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.resend.com/emails') {
      sends.push(options)
      return api.resend()
    }
    reads.push({ url, options })
    return api.stripe()
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  function post(data = event, { stamp = Math.floor(now / 1000), tamper = '', suffix = '' } = {}) {
    const raw = JSON.stringify(data, null, 2)
    const sig = createHmac('sha256', 'whsec_fixture').update(stamp + '.' + raw).digest('hex')
    const request = new Request('https://example.test/', {
      method: 'POST', body: raw + tamper,
      headers: { 'Stripe-Signature': 't=' + stamp + ',v1=' + sig + suffix },
    })
    return worker.fetch(request, env)
  }
  return { db, env, ref, event, session, item, api, reads, sends, post, advance(seconds) { now += seconds * 1000 } }
}

test('signature, configuration and event routing fail before provider calls', async (t) => {
  const { env, post, event, ref, reads, sends } = fixture(t)
  for (const bad of [{ stamp: 1 }, { stamp: 'NaN' }, { tamper: ' ' }, { suffix: ',t=1' }]) {
    assert.equal((await post(event, bad)).status, 400)
  }
  for (const patch of [{ type: 'checkout.session.expired' }, { account: 'acct_other' }, { context: 'acct_other' },
    { livemode: true }, ...[{ payment_link: 'plink_retwin' }, { payment_link: null }, { livemode: true },
      { id: 'cs_live_example' }, { object: 'invoice' }].map((p) => ({ data: { object: { ...ref, ...p } } }))]) {
    assert.equal(await (await post({ ...event, ...patch })).text(), 'ignored')
  }
  for (const field of Object.keys(env)) {
    const saved = env[field]
    env[field] = undefined
    assert.equal((await post()).status, 503, field)
    env[field] = saved
  }
  env.STRIPE_SECRET_KEY = 'rk_live_wrong'
  assert.equal((await post()).status, 503)
  assert.equal(reads.length + sends.length, 0)
})

test('readiness reports a generic version only for complete configuration', async (t) => {
  const { env, post, reads, sends } = fixture(t, true)
  const get = () => worker.fetch(new Request('https://example.test/'), env)
  const ready = await get()
  assert.equal(ready.status, 200)
  assert.equal(ready.headers.get('Cache-Control'), 'no-store')
  assert.equal(await ready.text(), 'dmosh fulfillment v2')
  for (const floor of ['', 'REPLACE_CUTOVER_EPOCH', '0', String(Date.now()), String(Math.floor(Date.now() / 1000) + 60)]) {
    env.DMOSH_CUTOVER_EPOCH = floor
    assert.equal((await get()).status, 503)
    assert.equal((await post()).status, 503)
  }
  delete env.DMOSH_CUTOVER_EPOCH
  delete env.ORDERS
  assert.equal((await get()).status, 503)
  assert.equal(reads.length + sends.length, 0)
})

test('live cutover ignores older signed events and accepts new success on a preexisting session', async (t) => {
  const { env, post, event, ref, session, reads, sends } = fixture(t, true)
  const floor = Math.floor(Date.now() / 1000) - 10
  env.DMOSH_CUTOVER_EPOCH = String(floor)
  ref.created = session.created = floor - 3600
  const delayed = { ...event, type: 'checkout.session.async_payment_succeeded' }
  for (const source of [event, delayed]) {
    const ignored = await post({ ...source, created: floor - 1 })
    assert.equal(ignored.status, 200)
    assert.equal(await ignored.text(), 'ignored')
  }
  for (const created of [undefined, null, 0, String(floor), floor + 0.5]) {
    assert.equal((await post({ ...event, created })).status, 503)
  }
  assert.equal(reads.length + sends.length, 0)
  assert.equal(await (await post({ ...delayed, created: floor })).text(), 'ok')
  assert.equal(await (await post({ ...event, created: floor + 1 })).text(), 'ok')
  assert.equal(reads.length, 2)
  assert.equal(sends.length, 1)
})

test('test mode ignores the live cutover setting', async (t) => {
  const { env, post, event, sends } = fixture(t)
  env.DMOSH_CUTOVER_EPOCH = String(Math.floor(Date.now() / 1000))
  assert.equal(await (await post({ ...event, created: 1 })).text(), 'ok')
  assert.equal(sends.length, 1)
})

test('paid same-link product and price mismatches require review and stay retryable', async (t) => {
  const { db, post, api, item, session, sends } = fixture(t, true)
  const original = api.stripe
  for (const price of [{ ...item.price, product: 'prod_retwin' }, { ...item.price, id: 'price_retwin' }, null]) {
    api.stripe = () => Response.json({ ...session, line_items: { has_more: false, data: [{ ...item, price }] } })
    const result = await post()
    assert.equal(result.status, 503)
    assert.equal(await result.text(), 'fulfillment pending')
  }
  assert.equal(sends.length, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dmosh_deliveries').get().n, 0)
  api.stripe = original
  assert.equal((await post()).status, 200)
  assert.equal(sends.length, 1)
})

test('re-fetch ignores other links, unpaid and mixed orders', async (t) => {
  const { post, api, session, sends, item } = fixture(t)
  for (const patch of [
    { payment_status: 'unpaid' }, { status: 'open' }, { mode: 'subscription' }, { amount_total: 0 }, { livemode: true },
    { payment_link: 'plink_retwin' }, { line_items: { has_more: true, data: [item] } },
    { line_items: { has_more: false, data: [item, item] } },
    { line_items: { has_more: false, data: [{ ...item, quantity: 2 }] } },
  ]) {
    api.stripe = () => Response.json({ ...session, ...patch })
    assert.equal(await (await post()).text(), 'ignored')
  }
  for (const patch of [{ id: 'cs_test_other' }, { line_items: null }, { customer_details: null }]) {
    api.stripe = () => Response.json({ ...session, ...patch })
    assert.equal((await post()).status, 503)
  }
  api.stripe = () => new Response('private provider details', { status: 500 })
  const failure = await post()
  assert.equal(failure.status, 503)
  assert.equal(await failure.text(), 'fulfillment pending')
  assert.equal(sends.length, 0)
})

test('delayed success and concurrent replays have one durable delivery and the original license format', async (t) => {
  const { db, env, post, session, event, sends, reads, advance } = fixture(t)
  session.payment_status = 'unpaid'
  await post()
  assert.equal(sends.length, 0)
  session.payment_status = 'paid'
  const delayed = { ...event, type: 'checkout.session.async_payment_succeeded' }
  const results = await Promise.all([post(delayed, { suffix: ',v1=' + '0'.repeat(64) }), post(delayed), post()])
  assert.ok(results.every((res) => [200, 503].includes(res.status)))
  assert.equal(reads.length, 4)
  assert.equal(reads[0].url, 'https://api.stripe.com/v1/checkout/sessions/cs_test_example?expand[]=line_items')
  assert.equal(reads[0].options.headers.Authorization, 'Bearer ' + env.STRIPE_SECRET_KEY)
  advance(7 * 86400)
  assert.equal((await post()).status, 200)
  assert.equal(sends.length, 1)
  assert.equal(sends[0].headers['Idempotency-Key'], 'dmosh/test/cs_test_example')
  const body = JSON.parse(sends[0].body)
  assert.equal(body.to, 'delivered@resend.dev')
  assert.ok(body.html.includes(mintKey(env.LICENSE_PRIVATE_KEY, 'buyer@example.test')))
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dmosh_deliveries WHERE sent_at IS NOT NULL').get().n, 1)
})

test('live-mode fixture uses the retrieved fallback address and accepts expanded link or string product', async (t) => {
  const { post, ref, item, session, sends } = fixture(t, true)
  ref.payment_link = { id: ref.payment_link }
  item.price.product = item.price.product.id
  session.customer_email = 'fallback@example.test'
  session.customer_details = null
  assert.equal((await post()).status, 200)
  assert.equal(JSON.parse(sends[0].body).to, session.customer_email)
})

test('lost provider or database confirmation retries identically and stops on success', async (t) => {
  const { post, sends, api, advance, env } = fixture(t)
  const success = api.resend
  api.resend = () => new Response('private details', { status: 500 })
  const failure = await post()
  assert.equal(failure.status, 503)
  assert.equal(await failure.text(), 'fulfillment pending')
  assert.equal((await post()).status, 503)
  advance(61)
  env.DOWNLOAD_URL += '/changed'
  assert.equal((await post()).status, 503)
  assert.equal(sends.length, 1)
  env.DOWNLOAD_URL = 'https://example.test/download'
  api.resend = success
  assert.equal((await post()).status, 200)
  assert.equal((await post()).status, 200)
  assert.equal(sends.length, 2)
  assert.deepEqual(sends[0], sends[1])
})

test('ambiguous delivery past the safe retry window requires reconciliation', async (t) => {
  const { post, sends, db, advance } = fixture(t)
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON dmosh_deliveries BEGIN SELECT RAISE(ABORT, 'busy'); END")
  assert.equal((await post()).status, 503)
  db.exec('DROP TRIGGER fail')
  advance(24 * 3600)
  assert.equal((await post()).status, 503)
  assert.equal(sends.length, 1)
})
