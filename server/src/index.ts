import { createServer } from 'node:http'
import bcrypt from 'bcryptjs'
import { createApp } from './app.js'
import { prisma } from './db.js'
import { corsOrigins, env } from './env.js'
import { initRealtime } from './realtime.js'

// First deploy: create the owner account from ADMIN_USERNAME / ADMIN_PASSWORD if no admin exists yet.
if ((await prisma.admin.count()) === 0) {
  if (env.ADMIN_USERNAME && env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length >= 8) {
    await prisma.admin.create({ data: { username: env.ADMIN_USERNAME, passwordHash: await bcrypt.hash(env.ADMIN_PASSWORD, 12) } })
    console.log(`Created admin "${env.ADMIN_USERNAME}". You can now remove ADMIN_PASSWORD from the environment.`)
  } else {
    console.warn('No admin account yet. Set ADMIN_USERNAME and ADMIN_PASSWORD (8+ characters) and restart, or run `npm run admin -w server`.')
  }
}

const server = createServer(createApp())
initRealtime(server, corsOrigins)
server.listen(env.PORT, () => console.log(`Server listening on http://localhost:${env.PORT}`))

const shutdown = () => server.close(() => prisma.$disconnect().finally(() => process.exit(0)))
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
