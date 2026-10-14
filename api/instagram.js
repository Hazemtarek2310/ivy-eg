// Vercel serverless function: GET /api/instagram
// Reads the latest posts from the Instagram API on the server, so the access token
// (INSTAGRAM_ACCESS_TOKEN, set in the Vercel dashboard) never reaches the browser.

const FIELDS = 'id,media_type,media_url,thumbnail_url,permalink'
const LIMIT = 6
const FETCH_LIMIT = 12 // fetch a few extra so videos without a thumbnail can be skipped

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const token = process.env.INSTAGRAM_ACCESS_TOKEN
  if (!token) {
    return res.status(503).json({ error: 'Instagram is not configured' })
  }

  try {
    const url = new URL('https://graph.instagram.com/me/media')
    url.searchParams.set('fields', FIELDS)
    url.searchParams.set('limit', String(FETCH_LIMIT))
    url.searchParams.set('access_token', token)

    const upstream = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!upstream.ok) {
      // Never forward the upstream body: keep Meta's error details and the token out of responses
      console.error('Instagram API responded with status', upstream.status)
      return res.status(502).json({ error: 'Could not load Instagram posts' })
    }

    const { data = [] } = await upstream.json()
    const posts = data
      .map(item => ({
        id: item.id,
        media_type: item.media_type,
        // Videos expose a thumbnail; photos and carousels expose media_url
        media_url: item.media_type === 'VIDEO' ? item.thumbnail_url : item.media_url,
        permalink: item.permalink
      }))
      .filter(post => post.media_url && post.permalink)
      .slice(0, LIMIT)

    // Cache at the CDN for an hour and serve stale while refreshing, so visitors never
    // wait on Instagram and the API is called at most about once an hour
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400')
    return res.status(200).json({ data: posts })
  } catch (error) {
    console.error('Instagram request failed:', error.name)
    return res.status(502).json({ error: 'Could not load Instagram posts' })
  }
}
