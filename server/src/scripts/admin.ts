// Creates the admin account, or resets its password if it exists.
// Usage (PowerShell): $env:ADMIN_USERNAME="owner"; $env:ADMIN_PASSWORD="a-long-password"; npm run admin -w server
import bcrypt from 'bcryptjs'
import { prisma } from '../db.js'
import { env } from '../env.js'

const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = env
if (!username || !password || password.length < 8) {
  console.error('Set ADMIN_USERNAME and ADMIN_PASSWORD (at least 8 characters) first.')
  process.exit(1)
}
const passwordHash = await bcrypt.hash(password, 12)
await prisma.admin.upsert({ where: { username }, create: { username, passwordHash }, update: { passwordHash } })
console.log(`Admin "${username}" is ready. Log in at /admin.`)
await prisma.$disconnect()
