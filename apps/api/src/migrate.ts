import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadConfig } from './config.js';
import { PgStore } from './pg-store.js';
import { seed } from './seed.js';

/**
 * Runner de migrations idempotente: aplica apps/api/migrations/*.sql por
 * ordem, registando cada uma em schema_migrations. Bases criadas antes
 * deste runner (schema já presente sem registo) marcam a 001 como aplicada.
 */
const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL não definido — nada para migrar.');
  process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '..', 'migrations');
const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();

const client = new pg.Client({ connectionString: config.databaseUrl });
await client.connect();
try {
  await client.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
  );
  const { rows: applied } = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
  const done = new Set(applied.map((r) => r.name));
  if (done.size === 0) {
    const { rows } = await client.query(
      "SELECT 1 FROM information_schema.tables WHERE table_name = 'users'",
    );
    if (rows.length > 0 && files[0]) {
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [files[0]]);
      done.add(files[0]);
      console.log(`[migrate] schema pré-existente: ${files[0]} marcada como aplicada`);
    }
  }
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(join(migrationsDir, file), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      console.log(`[migrate] aplicada: ${file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
  console.log('[migrate] base de dados atualizada');
} finally {
  await client.end();
}
await seed(config, new PgStore(config.databaseUrl));
