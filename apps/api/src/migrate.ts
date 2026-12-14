import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadConfig } from './config.js';
import { PgStore } from './pg-store.js';
import { seed } from './seed.js';

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL não definido — nada para migrar.');
  process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const sql = await readFile(join(here, '..', 'migrations', '001_init.sql'), 'utf8');
const client = new pg.Client({ connectionString: config.databaseUrl });
await client.connect();
try {
  const { rows } = await client.query(
    "SELECT 1 FROM information_schema.tables WHERE table_name = 'users'",
  );
  if (rows.length === 0) {
    await client.query(sql);
    console.log('[migrate] schema inicial aplicado');
  } else {
    console.log('[migrate] schema já existe, nada a fazer');
  }
} finally {
  await client.end();
}
await seed(config, new PgStore(config.databaseUrl));
