// Vercel Cron: GET /api/instagram-refresh (scheduled in vercel.json)
// Long-lived Instagram tokens last 60 days. Refreshing one that is still valid (and at least
// 24 hours old) restarts its 60 days, so a monthly refresh keeps the feed working.
// Vercel sends "Authorization: Bearer <CRON_SECRET>" on cron calls; anything else is rejected.

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' })
  }

  const token = process.env.INSTAGRAM_ACCESS_TOKEN
  if (!token) {
    return res.status(503).json({ error: 'Instagram is not configured' })
  }

  try {
    const url = new URL('https://graph.instagram.com/refresh_access_token')
    url.searchParams.set('grant_type', 'ig_refresh_token')
    url.searchParams.set('access_token', token)

    const upstream = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!upstream.ok) {
      console.error('Instagram token refresh failed with status', upstream.status)
      return res.status(502).json({ error: 'Token refresh failed' })
    }

    const body = await upstream.json()
    // If Instagram ever returns a different token string, the env var must be updated by hand.
    // The token itself is never logged or returned.
    const rotated = body.access_token && body.access_token !== token
    if (rotated) console.error('Instagram returned a new token: update INSTAGRAM_ACCESS_TOKEN in Vercel')
    return res.status(200).json({ ok: true, expires_in_days: Math.round((body.expires_in || 0) / 86400), rotated: Boolean(rotated) })
  } catch (error) {
    console.error('Instagram token refresh error:', error.name)
    return res.status(502).json({ error: 'Token refresh failed' })
  }
}
