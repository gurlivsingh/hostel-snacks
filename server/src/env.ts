import { z } from 'zod'

try { process.loadEnvFile() } catch { /* no .env file: real environment variables are used */ }

const optional = z.string().optional().transform((v) => v?.trim() || undefined)

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  CLOUDINARY_URL: optional,
  CORS_ORIGINS: optional,
  ADMIN_USERNAME: optional,
  ADMIN_PASSWORD: optional,
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  console.error('Invalid environment variables:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'))
  process.exit(1)
}

export const env = parsed.data
export const isProd = env.NODE_ENV === 'production'
export const corsOrigins = env.CORS_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
