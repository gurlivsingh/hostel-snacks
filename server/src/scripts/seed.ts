// Starting menu, imported from the owner's Notion "Stock" table (prices and quantities) plus MRPs from the rate list.
// Runs on every deploy but only inserts into an empty database, so it never overwrites the owner's edits.
import { prisma, getSettings } from '../db.js'

type Item = [name: string, price: number, stock: number, mrp: number | null]
const CATALOG: [category: string, items: Item[]][] = [
  ['Chips', [
    ['Green Lays', 30, 9, 25], ['Blue Lays', 30, 4, 25], ["Sizzlin' Hot Lays", 30, 0, 25],
    ['Kurkure', 30, 4, 20], ['Kurkure Chilli Chataka', 30, 5, 20], ['Kurkure Solid Masti', 30, 3, 20],
    ['Tedhe Medhe', 25, 8, 20], ['Protein Chips', 45, 1, 40], ['Bikaji Bhel Puri', 80, 0, 50],
  ]],
  ['Noodles', [['Maggi', 20, 7, 15], ['Maggi Masala', 10, 3, 5], ['Wai Wai Cup Noodles Veg', 80, 5, 55], ['Wai Wai Cup Noodles Non Veg', 80, 3, 55]]],
  ['Soft Drinks', [['Red Bull', 150, 3, 125], ['Hell', 90, 5, 60], ['Coke Zero 750ml', 55, 2, 40], ['Coke Zero 250ml', 25, 0, 10], ['Diet Coke 200ml', 50, 0, 30]]],
  ['Biscuits', [['Oreo', 20, 1, 10], ['Dark Fantasy', 10, 0, 5], ['Hide and Seek', 35, 0, 30], ['Bourbon', 40, 0, 35]]],
  ['Chocolate', [['Munch', 25, 4, 20]]],
  ['Chewing Gum', [['Happydent', 20, 10, 10]]],
]
const FEATURED = new Set(['Maggi', 'Red Bull', 'Kurkure Chilli Chataka', 'Dark Fantasy'])

if ((await prisma.category.count()) === 0) {
  for (const [index, [name, items]] of CATALOG.entries()) {
    const category = await prisma.category.create({ data: { name, sortOrder: index } })
    for (const [product, price, stock, mrp] of items) {
      await prisma.product.create({
        data: {
          name: product, price, mrp, stock, categoryId: category.id, isFeatured: FEATURED.has(product),
          inventory: stock ? { create: { transactionType: 'ADJUSTMENT', quantity: stock, previousStock: 0, newStock: stock, note: 'Opening stock (from Notion)' } } : undefined,
        },
      })
    }
  }
  console.log(`Seeded ${CATALOG.length} categories and ${CATALOG.reduce((n, [, items]) => n + items.length, 0)} products.`)
}
await getSettings()
await prisma.$disconnect()
