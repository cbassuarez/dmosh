// This destination only handles direct-account dmosh Payment Link purchases.
import { mintKey } from './license.mjs'
import { deliver } from './delivery.mjs'

const enc = new TextEncoder()
const events = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])
const id = (value) => typeof value === 'string' ? value : value?.id

// Verify the original bytes, including whitespace. During a signing-secret
// rotation Stripe can supply more than one v1 signature.
async function verifyStripe(raw, header, secret) {
  const fields = (header ?? '').split(',').map((part) => part.trim())
  const times = fields.filter((field) => field.startsWith('t='))
  if (times.length !== 1 || !/^t=\d+$/.test(times[0])) return false
  const t = times[0].slice(2)
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false
  const prefix = enc.encode(t + '.')
  const payload = new Uint8Array(prefix.length + raw.byteLength)
  payload.set(prefix)
  payload.set(new Uint8Array(raw), prefix.length)
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  for (const field of fields) {
    if (!/^v1=[0-9a-f]{64}$/.test(field)) continue
    const signature = Uint8Array.from(field.slice(3).match(/../g), (pair) => parseInt(pair, 16))
    if (await crypto.subtle.verify('HMAC', key, signature, payload)) return true
  }
  return false
}

function configured(env) {
  // An absent floor is allowed for fresh installations. An invalid or future
  // floor must fail visibly so a bad cutover cannot discard new purchases.
  const floor = env.DMOSH_CUTOVER_EPOCH
  return ['test', 'live'].includes(env.STRIPE_MODE) &&
    (env.STRIPE_MODE !== 'live' || floor === undefined ||
      (/^[1-9][0-9]{9}$/.test(floor) && Number(floor) <= Math.floor(Date.now() / 1000))) &&
    /^(sk|rk)_(test|live)_[a-zA-Z0-9]+$/.test(env.STRIPE_SECRET_KEY) &&
    env.STRIPE_SECRET_KEY.split('_')[1] === env.STRIPE_MODE &&
    /^whsec_\S+$/.test(env.STRIPE_WEBHOOK_SECRET) &&
    /^plink_[a-zA-Z0-9]+$/.test(env.DMOSH_PAYMENT_LINK_ID) &&
    /^price_[a-zA-Z0-9]+$/.test(env.DMOSH_PRICE_ID) &&
    /^prod_[a-zA-Z0-9]+$/.test(env.DMOSH_PRODUCT_ID) &&
    env.ORDERS?.prepare && env.LICENSE_PRIVATE_KEY && env.RESEND_API_KEY && env.FROM_EMAIL && env.DOWNLOAD_URL
}

async function paidBuyer(env, ref) {
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions/' + ref + '?expand[]=line_items', {
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Stripe-Version': '2026-11-18.endive' },
    redirect: 'manual',
  })
  if (!response.ok) throw new Error('Stripe retrieval failed')
  const session = await response.json()
  if (session?.object !== 'checkout.session' || session.id !== ref) throw new Error('Wrong session')
  if (session.livemode !== (env.STRIPE_MODE === 'live') || id(session.payment_link) !== env.DMOSH_PAYMENT_LINK_ID ||
      session.mode !== 'payment' || session.status !== 'complete' || session.payment_status !== 'paid' ||
      !Number.isSafeInteger(session.amount_total) || session.amount_total <= 0) return null
  const items = session.line_items
  if (!Array.isArray(items?.data) || typeof items.has_more !== 'boolean') throw new Error('Missing line items')
  if (items.has_more || items.data.length !== 1) return null
  const [item] = items.data
  if (item?.quantity !== 1) return null
  // A paid order on our own link may signal an offer change. Surface it for
  // review instead of acknowledging it as a different merchant's checkout.
  if (item.price?.id !== env.DMOSH_PRICE_ID || id(item.price.product) !== env.DMOSH_PRODUCT_ID) {
    throw new Error('Paid offer mismatch')
  }
  const email = session.customer_details?.email?.trim() || session.customer_email?.trim()
  if (!email) throw new Error('Missing buyer')
  return email
}

function emailHtml(env, key) {
  return `
    <div style="font-family:system-ui,sans-serif;line-height:1.5;color:#1a1a1a">
      <h2 style="margin:0 0 8px">Thanks for buying dmosh desktop</h2>
      <p style="color:#555">Download the app, then paste your license key into it to activate.</p>
      <p><a href="${env.DOWNLOAD_URL}" style="display:inline-block;background:#ff5135;color:#fff;text-decoration:none;font-weight:600;padding:10px 16px;border-radius:8px">Download dmosh desktop</a></p>
      <p style="margin:16px 0 4px;color:#555">Your license key:</p>
      <pre style="background:#f0f0ef;padding:12px;border-radius:8px;white-space:pre-wrap;word-break:break-all;font-size:13px">${key}</pre>
      <p style="color:#888;font-size:13px">Open dmosh desktop → it runs a free trial → paste this key to unlock it permanently. Keep this email; the key works offline, forever.</p>
    </div>`
}

export default {
  async fetch(request, env) {
    if (request.method === 'GET') {
      const ready = configured(env)
      return new Response(ready ? 'dmosh fulfillment v2' : 'configuration incomplete', {
        status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' },
      })
    }
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 })
    if (!configured(env)) return new Response('configuration incomplete', { status: 503 })

    let event
    try {
      const raw = await request.arrayBuffer()
      if (!await verifyStripe(raw, request.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET)) {
        return new Response('invalid signature', { status: 400 })
      }
      event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
    } catch {
      return new Response('bad request', { status: 400 })
    }

    const live = env.STRIPE_MODE === 'live'
    const ref = event?.data?.object
    if (!events.has(event?.type) || event.livemode !== live || event.account != null || event.context != null ||
        ref?.object !== 'checkout.session' || ref.livemode !== live ||
        typeof ref.id !== 'string' || !/^cs_(test|live)_[a-zA-Z0-9]+$/.test(ref.id) || !ref.id.startsWith('cs_' + env.STRIPE_MODE + '_') ||
        id(ref.payment_link) !== env.DMOSH_PAYMENT_LINK_ID) return new Response('ignored')

    // A replay has a fresh signature timestamp but retains the original event
    // creation time. Never reject a new successful payment based on session age.
    if (live && env.DMOSH_CUTOVER_EPOCH !== undefined) {
      if (!Number.isSafeInteger(event.created) || event.created <= 0) {
        return new Response('fulfillment pending', { status: 503 })
      }
      if (event.created < Number(env.DMOSH_CUTOVER_EPOCH)) return new Response('ignored')
    }

    try {
      const email = await paidBuyer(env, ref.id)
      if (!email) return new Response('ignored')
      const body = JSON.stringify({
        from: env.FROM_EMAIL,
        to: live ? email : 'delivered@resend.dev',
        subject: 'Your dmosh desktop license key',
        html: emailHtml(env, mintKey(env.LICENSE_PRIVATE_KEY, email)),
      })
      await deliver(env, 'dmosh/' + env.STRIPE_MODE + '/' + ref.id, body)
      return new Response('ok')
    } catch {
      // Stripe can retry without exposing provider responses or license data.
      return new Response('fulfillment pending', { status: 503 })
    }
  },
}
