import express, { type ErrorRequestHandler } from 'express'
import cors from 'cors'
import helmet from 'helmet'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { HttpError } from './db.js'
import { corsOrigins, isProd } from './env.js'
import { adminRouter } from './routes/admin.js'
import { limiter, publicRouter } from './routes/public.js'

const webDist = fileURLToPath(new URL('../../web/dist/', import.meta.url))

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message })
  if (err instanceof z.ZodError) return void res.status(400).json({ error: err.issues[0]?.message ?? 'Invalid input.' })
  if (err?.type === 'entity.too.large') return void res.status(413).json({ error: 'That upload is too large.' })
  if (err?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Invalid request body.' })
  if (err?.code === 'P2002') return void res.status(409).json({ error: 'That name is already in use.' })
  if (err?.code === 'P2025') return void res.status(404).json({ error: 'Not found. It may have been deleted.' })
  if (err?.code === 'P2003') return void res.status(409).json({ error: 'This is still linked to other records.' })
  console.error(err)
  res.status(500).json({ error: 'Something went wrong. Please try again.' })
}

export function createApp() {
  const app = express()
  app.set('trust proxy', 1) // Render sits behind one proxy; needed for real client IPs in rate limiting

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          connectSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://api.fontshare.com'],
          fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdn.fontshare.com'],
          formAction: ["'self'"],
          upgradeInsecureRequests: isProd ? [] : null,
        },
      },
    }),
  )
  // Same-origin by default (the API serves the website). Set CORS_ORIGINS only if the frontend is hosted elsewhere.
  if (corsOrigins.length) app.use(cors({ origin: corsOrigins, credentials: true }))

  app.use('/api/admin/upload', express.json({ limit: '8mb' }))
  app.use(express.json({ limit: '100kb' }))
  app.use('/api', limiter(5, 3000, 'Too many requests. Please slow down.'))
  app.use('/api', publicRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api', (_req, res) => void res.status(404).json({ error: 'Not found.' }))

  if (existsSync(webDist)) {
    app.use('/assets', express.static(webDist + 'assets', { immutable: true, maxAge: '1y' }))
    app.use(express.static(webDist, { index: false }))
    app.use('/admin', (_req, res, next) => { res.set('X-Robots-Tag', 'noindex, nofollow'); next() }) // keep the owner login out of search results
    app.get('/{*path}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(webDist + 'index.html'))
  }

  app.use(errorHandler)
  return app
}
