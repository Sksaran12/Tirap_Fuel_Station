# Backups — Tirap Fuel Station Manager

Supabase's free plan has **no scheduled backups**. If the project is paused,
deleted, or a bad edit lands, the only way back is a copy you made yourself.
This document is that copy.

## One command

```powershell
cd backend
npm run db:backup
```

Output goes to `backups/` at the repo root (gitignored):

```text
backups/tirap-2026-11-23_18-10.sql    ← pg_dump, preferred
backups/tirap-2026-11-23_18-10.json   ← Prisma snapshot, automatic fallback
```

The script prints table names and row counts only. It never prints
`DATABASE_URL`, the password or the owner hash.

## How it chooses a format

| Situation | What happens |
| --- | --- |
| `pg_dump` is on `PATH` | Plain-SQL dump (`--format=plain`), restorable with `psql` |
| `pg_dump` is missing | Falls back to a JSON snapshot of every `public` table via Prisma |
| `--json` passed | Always JSON |
| `--sql` passed | Always `pg_dump`; exits 1 if it is not installed |

`pg_dump` is the better artifact. Install the PostgreSQL client tools once
(Windows: the "Command Line Tools" option in the PostgreSQL installer) and the
script switches to it automatically.

## Options

```powershell
npm run db:backup -- --json                 # force a JSON snapshot
npm run db:backup -- --sql                  # force pg_dump
npm run db:backup -- --r2                   # also upload the file to the R2 bucket
npm run db:backup -- --out D:\Tirap-Backups # write somewhere else
```

`--r2` needs the four `CF_*` / `R2_*` variables in `backend/.env`; without them
it warns and skips the upload. The file lands at `backups/<filename>` inside the
private bucket.

## When to run it

| When | Why |
| --- | --- |
| **Weekly** | The baseline for a small shop; keeps a rolling history |
| **Before `prisma db push`** | A schema change is the most likely way to lose data |
| **Before a holiday / long shutdown** | Supabase free pauses after ~7 days idle |
| **Before handing over to the client** | So there is a known-good copy from day one |
| **Before any bulk correction** | Re-opening and editing old closed days |

## Where to keep the files

Keep at least one copy **off this laptop** — Google Drive, OneDrive, an external
drive, or the R2 bucket (`--r2`). A backup on the same disk as the project is not
a backup.

`backups/` is gitignored on purpose: the dump contains every sale, party name and
password hash. Never commit it and never email it unencrypted.

## Restore

### From a `.sql` dump (recommended)

Restore into an **empty** database. `pg_dump --format=plain` emits `CREATE TABLE`
and `COPY`, so restoring over live data fails on existing objects.

```powershell
psql "postgresql://postgres.<REF>:<PASSWORD>@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require" -f backups/tirap-2026-11-23_18-10.sql
```

Then point `DATABASE_URL` at that database (or the restored Supabase project) and
run `npm run check:db` to confirm all 20 tables are present.

> Restoring into the **live** Supabase project overwrites it. Pause the client's
> use first, and take a fresh backup before you start.

### From a `.json` snapshot

The JSON file is an inspection and emergency artifact, not a one-command
restore: it has rows but no constraints or sequences. Use it to recover specific
records (a day's nozzle readings, a party's transactions) by reading the table
you need and writing those rows back through the API or Prisma Studio:

```powershell
cd backend
npm run db:studio
```

If you need a full JSON restore, ask for a restore script — do not hand-edit the
file into SQL.

## Verify a backup

A backup you have never opened is a guess. After each run:

1. Check the printed table count is **20** and the row total is plausible.
2. Check the file size is not `0.00 MB`.
3. For SQL, confirm it ends with PostgreSQL's dump footer:

```powershell
Get-Content backups\tirap-*.sql -Tail 5
# ... PostgreSQL database dump complete
```

## What is *not* in the backup

| Item | Where it lives | How to protect it |
| --- | --- | --- |
| Uploaded files / day CSV archives | Cloudflare R2 | R2 keeps object versions; copy the bucket periodically |
| Environment secrets | Render dashboard + `backend/.env` | Store in a password manager, never in git |
| Render / Vercel settings | Their dashboards | `render.yaml` covers most of Render; Vercel is one rewrite rule |

The database backup protects the ledger. R2 and the secrets need their own copy.
