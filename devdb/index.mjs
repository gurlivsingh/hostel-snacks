// `npm run db` — runs a local PostgreSQL on port 5433 until you press Ctrl+C. Data is kept in devdb/data.
import { fileURLToPath } from 'node:url'
import { startPostgres } from './pg.mjs'

const { pg, url } = await startPostgres({ dir: fileURLToPath(new URL('./data', import.meta.url)), port: 5433, database: 'snacks' })
console.log(`PostgreSQL is running.\nDATABASE_URL=${url}\nPress Ctrl+C to stop.`)
const stop = async () => { await pg.stop(); process.exit(0) }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
