#!/usr/bin/env node
/**
 * Verify the owner password against the stored bcrypt hash — without printing
 * either one. Use this before handover so the client is never locked out.
 *
 *   cd backend
 *   npm run check:owner                       # checks OWNER_PASSWORD from backend/.env
 *   npm run check:owner -- --password "..."   # checks a specific password
 *
 * Exit codes: 0 match, 1 no match, 2 missing input or account.
 */
import { config } from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
config({ path: path.resolve(here, '../.env') })
config()

const args = process.argv.slice(2)
const index = args.indexOf('--password')
const candidate = index >= 0 ? args[index + 1] : process.env.OWNER_PASSWORD
const username = process.env.OWNER_USERNAME || 'owner'

if (!candidate) {
  console.error('No password to check.')
  console.error('Set OWNER_PASSWORD in backend/.env, or pass -- --password "<the password>".')
  process.exit(2)
}

const { prisma } = await import('../src/db.js')
const bcrypt = (await import('bcryptjs')).default

const user = await prisma.user.findUnique({ where: { username } })
if (!user) {
  console.error(`No user named "${username}". Run: npm run db:seed`)
  await prisma.$disconnect()
  process.exit(2)
}

const matches = await bcrypt.compare(candidate, user.passwordHash)
const sessions = await prisma.session.count({ where: { userId: user.id } })
await prisma.$disconnect()

console.log(`user: ${user.username}`)
console.log(`hash: ${user.passwordHash.slice(0, 7)}… (bcrypt, not printed in full)`)
console.log(`active sessions: ${sessions}`)

if (matches) {
  console.log('\nMATCH — this password logs in. Safe to hand over.')
  process.exit(0)
}

console.log('\nNO MATCH — this password will be rejected at the login screen.')
console.log('Fix: put the password the client will actually use in backend/.env as OWNER_PASSWORD,')
console.log('then change it from Settings → Owner password, or ask for a one-off reset.')
process.exit(1)
