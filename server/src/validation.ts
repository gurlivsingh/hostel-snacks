import { z } from 'zod'

/** Accepts "98765 43210", "+91 9876543210", "09876543210"; returns the 10-digit number or "" if invalid. */
export function normalizePhone(input: string) {
  let digits = input.replace(/\D/g, '')
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  return /^[6-9]\d{9}$/.test(digits) ? digits : ''
}

export const phoneSchema = z.string().max(20).transform(normalizePhone).refine(Boolean, 'Enter a valid 10-digit mobile number')
export const orderNumberSchema = z.string().trim().toUpperCase().regex(/^SN[A-Z0-9]{6}$/, 'Enter a valid order ID (like SN7K3P9Q)')

export const checkoutSchema = z.object({
  name: z.string().trim().min(2, 'Enter your name').max(60, 'Name is too long'),
  phone: phoneSchema,
  items: z
    .array(z.object({ productId: z.string().min(1).max(40), quantity: z.number().int().min(1).max(50) }))
    .min(1, 'Your cart is empty')
    .max(40, 'Too many different items in one order'),
})

// UPI apps show this as "UPI Ref No.", "UTR" or "UPI transaction ID": always 12 digits.
export const upiRefSchema = z.string().max(40).transform((v) => v.replace(/\s/g, '')).pipe(z.string().regex(/^\d{12}$/, 'Enter the 12-digit UPI reference number from your payment app'))

const rupees = z.number().int('Use whole rupees').min(1, 'Must be at least ₹1').max(100000)
const imageUrl = z.string().trim().max(500).url('Enter a valid image link').startsWith('https://', 'Image links must start with https://')

export const productSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  description: z.string().trim().max(500).default(''),
  price: rupees,
  mrp: rupees.nullable().default(null),
  categoryId: z.string().min(1, 'Choose a category'),
  imageUrl: imageUrl.nullable().or(z.literal('').transform(() => null)).default(null),
  isActive: z.boolean().default(true),
  isFeatured: z.boolean().default(false),
  lowStockThreshold: z.number().int().min(0).max(10000).nullable().default(null),
})

export const settingsSchema = z.object({
  storeName: z.string().trim().min(1, 'Store name is required').max(60),
  logoUrl: imageUrl.nullable().or(z.literal('').transform(() => null)),
  hostelName: z.string().trim().max(80),
  roomNumber: z.string().trim().max(20),
  pickupInstructions: z.string().trim().max(500),
  contactNumber: z.string().trim().max(20),
  upiId: z.string().trim().max(100).regex(/^$|^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a UPI ID like name@okaxis'),
  upiName: z.string().trim().max(60),
  isOpen: z.boolean(),
  lowStockThreshold: z.number().int().min(0).max(10000),
  minOrderValue: z.number().int().min(0).max(100000),
})
