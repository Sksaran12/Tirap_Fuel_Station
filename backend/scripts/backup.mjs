#!/usr/bin/env node
/**
 * Back up the Tirap database.
 *
 * Supabase's free plan has no scheduled backups, so this is the safety net.
 *
 *   cd backend
 *   npm run db:backup              # pg_dump if installed, otherwise JSON
 *   npm run db:backup -- --json    # force a Prisma JSON snapshot
 *   npm run db:backup -- --sql     # force pg_dump (fails if it is missing)
 *   npm run db:backup -- --r2      # also upload the file to the R2 bucket
 *   npm run db:backup -- --out D:\Tirap-Backups
 *
 * The script never prints DATABASE_URL, the password or the owner hash.
 * Files land in `backups/` at the repo root (gitignored).
 */
import { config } from 'dotenv'
import path from 'node:path'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Load backend/.env no matter which directory the script is started from.
const here = path.dirname(fileURLToPath(import.meta.url))
config({ path: path.resolve(here, '../.env') })
config() // fallback for a .env in the current working directory

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  const value = index >= 0 ? args[index + 1] : undefined
  return value && !value.startsWith('--') ? value : fallback
}

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) {
  console.error('DATABASE_URL is not set. Add it to backend/.env first.')
  process.exit(1)
}

const forceJson = flag('--json')
const forceSql = flag('--sql')
const alsoUpload = flag('--r2')
const outDir = path.resolve(option('--out', path.resolve(here, '../../backups')))

// Timestamp in the station's timezone, so the filename matches the business day.
const stamp = (() => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date())
  const get = (type) => parts.find((part) => part.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}_${get('hour')}-${get('minute')}`
})()

fs.mkdirSync(outDir, { recursive: true })

/** Strip anything that could carry the database password into a log line. */
const redact = (text) =>
  String(text ?? '')
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgresql://<redacted>')
    .slice(0, 1000)

/** pg_dump speaks libpq, which rejects Prisma-only query parameters. */
function libpqUrl(raw) {
  const url = new URL(raw)
  for (const key of ['schema', 'connection_limit', 'pgbouncer', 'statement_cache_size']) {
    url.searchParams.delete(key)
  }
  if (!url.searchParams.get('sslmode')) url.searchParams.set('sslmode', 'require')
  return url.toString()
}

function pgDumpVersion() {
  const probe = spawnSync('pg_dump', ['--version'], { encoding: 'utf8' })
  return !probe.error && probe.status === 0 ? probe.stdout.trim() : null
}

function writeSql() {
  const file = path.join(outDir, `tirap-${stamp}.sql`)
  console.log('Running pg_dump…')
  const dump = spawnSync(
    'pg_dump',
    [
      '--no-owner',
      '--no-privileges',
      '--format=plain',
      '--file',
      file,
      '--dbname',
      libpqUrl(databaseUrl),
    ],
    { encoding: 'utf8', maxBuffer: 1024 * 1024 * 512 }
  )
  if (dump.status !== 0) {
    console.error(`pg_dump failed: ${redact(dump.stderr || dump.error?.message)}`)
    fs.rmSync(file, { force: true })
    return null
  }
  return file
}

async function writeJson() {
  const { prisma } = await import('../src/db.js')
  const file = path.join(outDir, `tirap-${stamp}.json`)
  console.log('Exporting every public table through Prisma…')

  const tables = await prisma.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`
  )

  const snapshot = {
    exportedAt: new Date().toISOString(),
    timezone: 'Asia/Kolkata',
    tables: {},
  }
  let totalRows = 0

  for (const { table_name: name } of tables) {
    const identifier = `"public"."${String(name).replace(/"/g, '""')}"`
    const rows = await prisma.$queryRawUnsafe(`SELECT * FROM ${identifier}`)
    snapshot.tables[name] = rows
    totalRows += rows.length
    console.log(`  ${String(name).padEnd(26)} ${rows.length}`)
  }

  snapshot.tableCount = tables.length
  snapshot.totalRows = totalRows

  // Prisma returns BigInt for counts and Decimal for money; both need a nudge.
  const json = JSON.stringify(
    snapshot,
    (_key, value) => {
      if (typeof value === 'bigint') return value.toString()
      if (value && typeof value === 'object' && typeof value.toFixed === 'function') {
        return value.toString()
      }
      return value
    },
    2
  )

  fs.writeFileSync(file, json, 'utf8')
  await prisma.$disconnect()
  console.log(`\n${tables.length} tables, ${totalRows} rows`)
  return file
}

async function upload(file) {
  const { r2, R2_BUCKET, r2Configured } = await import('../src/r2.js')
  if (!r2Configured) {
    console.warn('R2 is not configured — skipping upload.')
    return
  }
  const { PutObjectCommand } = await import('@aws-sdk/client-s3')
  const key = `backups/${path.basename(file)}`
  await r2.send(
    new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: fs.readFileSync(file),
      ContentType: file.endsWith('.json') ? 'application/json' : 'application/sql',
    })
  )
  console.log(`Uploaded to R2: ${key}`)
}

let file = null

if (!forceJson) {
  const version = pgDumpVersion()
  if (version) {
    console.log(version)
    file = writeSql()
  } else if (forceSql) {
    console.error('pg_dump is not installed. Install the PostgreSQL client tools, or run with --json.')
    process.exit(1)
  } else {
    console.log('pg_dump not found — falling back to a Prisma JSON snapshot.')
  }
}

if (!file) file = await writeJson()

const { size } = fs.statSync(file)
console.log(`\nBackup written: ${file}`)
console.log(`Size: ${(size / 1024 / 1024).toFixed(2)} MB`)

if (alsoUpload) await upload(file)
