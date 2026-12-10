// Real PostgreSQL binaries from npm, for local development and tests only.
import EmbeddedPostgres from 'embedded-postgres'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export async function startPostgres({ dir, port, database, persistent = true }) {
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent, onLog: () => {},
    initdbFlags: ['--encoding=UTF8', '--locale=C'], // otherwise Windows picks WIN1252 and text like ₹ or − fails to save
  })
  if (!existsSync(join(dir, 'PG_VERSION'))) await pg.initialise()
  await pg.start()
  try { await pg.createDatabase(database) } catch { /* already exists */ }
  return { pg, url: `postgresql://postgres:postgres@localhost:${port}/${database}` }
}
