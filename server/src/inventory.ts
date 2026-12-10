import { prisma, lockProducts, HttpError } from './db.js'
import type { StoreSettings } from './generated/prisma/client.js'
import { emitCatalogChanged } from './realtime.js'

export type StockChange = { productId: string; type: 'RESTOCK' | 'ADJUSTMENT'; delta?: number; set?: number; expected?: number }

/**
 * Stock changes from the admin, applied all-or-nothing with row locks.
 * `expected` is the stock the admin saw; if it changed meanwhile (another tab or device), the change is refused instead of overwriting it.
 */
export async function adjustStock(changes: StockChange[], note?: string) {
  await prisma.$transaction(async (tx) => {
    const products = new Map((await lockProducts(tx, changes.map((c) => c.productId))).map((p) => [p.id, p]))
    for (const c of changes) {
      const p = products.get(c.productId)
      if (!p) throw new HttpError(404, 'Product not found.')
      if (c.expected !== undefined && c.expected !== p.stock)
        throw new HttpError(409, `${p.name}: stock was changed to ${p.stock} somewhere else while you were editing. Reload and try again.`)
      const newStock = c.set ?? p.stock + (c.delta ?? 0)
      if (newStock < 0) throw new HttpError(409, `${p.name}: stock cannot go below 0.`)
      if (newStock === p.stock) continue
      await tx.product.update({ where: { id: p.id }, data: { stock: newStock } })
      await tx.inventoryTransaction.create({
        data: { productId: p.id, transactionType: c.type, quantity: newStock - p.stock, previousStock: p.stock, newStock, note: note || null },
      })
      p.stock = newStock
    }
  })
  emitCatalogChanged()
}

type StockFields = { stock: number; lowStockThreshold: number | null }

export const thresholdOf = (p: StockFields, s: StoreSettings) => p.lowStockThreshold ?? s.lowStockThreshold
export const isLowStock = (p: StockFields, s: StoreSettings) => p.stock > 0 && p.stock <= thresholdOf(p, s)
