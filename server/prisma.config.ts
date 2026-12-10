import { defineConfig, env } from 'prisma/config'

try { process.loadEnvFile() } catch { /* no .env file: real environment variables are used */ }

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'tsx src/scripts/seed.ts' },
  datasource: { url: env('DATABASE_URL') },
})
