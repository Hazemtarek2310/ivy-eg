import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// Local development only: serves /api/instagram from the same function Vercel would run,
// reading INSTAGRAM_ACCESS_TOKEN from .env.local (git-ignored, never sent to the browser).
function instagramDevApi(env) {
  return {
    name: 'instagram-dev-api',
    configureServer(server) {
      server.middlewares.use('/api/instagram', async (req, res) => {
        process.env.INSTAGRAM_ACCESS_TOKEN = env.INSTAGRAM_ACCESS_TOKEN || ''
        const { default: handler } = await import('./api/instagram.js')
        const adapter = {
          setHeader: (k, v) => res.setHeader(k, v),
          status(code) { res.statusCode = code; return this },
          json(body) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)) }
        }
        await handler({ method: req.method }, adapter)
      })
    }
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return { plugins: [react(), instagramDevApi(env)] }
})
