import { PrismaPg } from '@prisma/adapter-pg'
import { Prisma, PrismaClient } from './generated/prisma/client.js'
import { env } from './env.js'

export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
  transactionOptions: { maxWait: 10_000, timeout: 15_000 }, // a rush of orders queues on row locks instead of failing
})
export type Tx = Prisma.TransactionClient

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

export type LockedProduct = { id: string; name: string; stock: number }

/** Row-locks products in id order, so two stock edits at once can never deadlock or overwrite each other. */
export function lockProducts(tx: Tx, ids: string[]) {
  if (!ids.length) return Promise.resolve([] as LockedProduct[])
  return tx.$queryRaw<LockedProduct[]>`
    SELECT id, name, stock FROM "Product"
    WHERE id IN (${Prisma.join([...new Set(ids)])}) ORDER BY id FOR UPDATE`
}


/** The store has exactly one settings row; create it on first use. */
export const getSettings = () => prisma.storeSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} })

// India has no daylight saving, so IST is always UTC+05:30.
const IST_OFFSET_MS = 330 * 60_000
export const istDayStart = (d = new Date()) => new Date(Math.floor((d.getTime() + IST_OFFSET_MS) / 86_400_000) * 86_400_000 - IST_OFFSET_MS)
export const istDateKey = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
/** "2026-12-10" (an IST calendar date) -> the UTC instant that day starts. */
export const istDateToUtc = (key: string) => new Date(`${key}T00:00:00+05:30`)
