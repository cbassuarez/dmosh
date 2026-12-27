// A unique session row and short lease serialize concurrent webhook attempts.
// Keep the provider request stable even after a lost response or a failed
// database update. Stop before Resend's 24-hour deduplication window expires.
export async function deliver(env, order, body) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  const fingerprint = btoa(String.fromCharCode(...new Uint8Array(digest)))
  const now = Math.floor(Date.now() / 1000)
  const claim = await env.ORDERS.prepare(`
    INSERT INTO dmosh_deliveries (order_id, fingerprint, started_at, lease_until)
    VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (order_id) DO UPDATE SET lease_until = excluded.lease_until
      WHERE sent_at IS NULL AND lease_until <= ?3 AND started_at > ?5
        AND fingerprint = excluded.fingerprint
    RETURNING order_id
  `).bind(order, fingerprint, now, now + 60, now - 23 * 3600).first()
  if (!claim) {
    const prior = await env.ORDERS.prepare('SELECT sent_at FROM dmosh_deliveries WHERE order_id = ?1')
      .bind(order).first()
    if (prior?.sent_at != null) return
    throw new Error('Delivery pending or needs reconciliation')
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
      'Idempotency-Key': order,
    },
    redirect: 'manual',
    body,
  })
  if (!response.ok || !(await response.json())?.id) throw new Error('Email not confirmed')
  await env.ORDERS.prepare('UPDATE dmosh_deliveries SET sent_at = ?1 WHERE order_id = ?2')
    .bind(Math.floor(Date.now() / 1000), order).run()
}
