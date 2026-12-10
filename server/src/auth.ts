import jwt from 'jsonwebtoken'
import type { RequestHandler, Response } from 'express'
import { env, isProd } from './env.js'
import { HttpError } from './db.js'

const COOKIE = 'admin_token'
const SESSION_DAYS = 7

export const signToken = (adminId: string) => jwt.sign({ sub: adminId }, env.JWT_SECRET, { algorithm: 'HS256', expiresIn: `${SESSION_DAYS}d` })

export function verifyToken(token: string | undefined): string | null {
  if (!token) return null
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] })
    return typeof payload === 'object' && typeof payload.sub === 'string' ? payload.sub : null
  } catch {
    return null
  }
}

export const tokenFromCookies = (header?: string) =>
  header?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1)

export const setSessionCookie = (res: Response, token: string) =>
  res.cookie(COOKIE, token, { httpOnly: true, secure: isProd, sameSite: 'lax', path: '/', maxAge: SESSION_DAYS * 86_400_000 })

export const clearSessionCookie = (res: Response) => res.clearCookie(COOKIE, { httpOnly: true, secure: isProd, sameSite: 'lax', path: '/' })

/** Admin API guard: valid session cookie, plus a custom header on writes (blocks cross-site form posts). */
export const requireAdmin: RequestHandler = (req, res, next) => {
  const adminId = verifyToken(tokenFromCookies(req.headers.cookie))
  if (!adminId) throw new HttpError(401, 'Please log in again.')
  if (req.method !== 'GET' && req.get('x-requested-with') !== 'fetch') throw new HttpError(403, 'Request blocked.')
  res.locals.adminId = adminId
  next()
}
