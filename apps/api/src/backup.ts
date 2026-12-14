import { spawn } from 'node:child_process';
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Config } from './config.js';

/**
 * Backups (Fase 5): pasta datada com dump da BD (pg_dump, quando há
 * DATABASE_URL e binário disponível) + cópia das pastas das rádios
 * (media, capas e configs geradas; logs ficam de fora), manifesto JSON e
 * rotação por número de backups. No Docker Compose há também um serviço
 * `backup` (perfil) com pg_dump da mesma versão do Postgres.
 * Restauro: ver README > Backups e restauro.
 */

export interface BackupManifest {
  createdAt: string;
  kind: 'servidor-radio-backup';
  database: 'pg_dump' | 'none';
  dataDir: string;
  files: number;
  bytes: number;
}

export type CommandRunner = (
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
) => Promise<void>;

export const spawnRunner: CommandRunner = (command, args, env) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolvePromise()
        : reject(new Error(`${command} terminou com código ${code}: ${stderr.slice(-500)}`)),
    );
  });

const stamp = (date: Date) =>
  date.toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);

async function dirStats(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(path).catch(() => ({ size: 0 }))).size;
      }
    }
  };
  await walk(dir);
  return { files, bytes };
}

/** Lista pastas de backup (mais recentes primeiro). */
export async function listBackups(backupDir: string): Promise<string[]> {
  const entries = await readdir(backupDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() && e.name.startsWith('backup-'))
    .map((e) => e.name)
    .sort()
    .reverse();
}

/** Rotação: mantém os `keep` backups mais recentes, apaga os restantes. */
export async function pruneBackups(backupDir: string, keep: number): Promise<string[]> {
  if (keep <= 0) return [];
  const backups = await listBackups(backupDir);
  const removed: string[] = [];
  for (const name of backups.slice(keep)) {
    await rm(join(backupDir, name), { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

export interface CreateBackupOptions {
  now?: Date;
  runner?: CommandRunner;
  /** Binário pg_dump (predefinido: pg_dump no PATH). */
  pgDumpBin?: string;
  logger?: Pick<Console, 'info' | 'warn'>;
}

export async function createBackup(
  config: Config,
  opts: CreateBackupOptions = {},
): Promise<{ dir: string; manifest: BackupManifest; removed: string[] }> {
  const now = opts.now ?? new Date();
  const backupRoot = resolve(config.backup.dir);
  const dir = join(backupRoot, `backup-${stamp(now)}`);
  await mkdir(dir, { recursive: true });

  // 1) Base de dados (se houver): pg_dump em formato SQL simples,
  //    restaurável com psql. A password vai no URL, nunca nos logs.
  let database: BackupManifest['database'] = 'none';
  if (config.databaseUrl) {
    const runner = opts.runner ?? spawnRunner;
    await runner(opts.pgDumpBin ?? 'pg_dump', [
      '--no-owner',
      '--no-privileges',
      '-f',
      join(dir, 'database.sql'),
      config.databaseUrl,
    ]);
    database = 'pg_dump';
  }

  // 2) Pastas das rádios: media, capas e configs. Logs ficam de fora.
  const dataDir = resolve(config.orchestrator.dataDir);
  const radiosDir = join(dataDir, 'radios');
  const targetRadios = join(dir, 'radios');
  const hasRadios = await stat(radiosDir).then(
    (s) => s.isDirectory(),
    () => false,
  );
  if (hasRadios) {
    await cp(radiosDir, targetRadios, {
      recursive: true,
      filter: (source) => !source.endsWith('.log'),
    });
  } else {
    await mkdir(targetRadios, { recursive: true });
  }

  const { files, bytes } = await dirStats(dir);
  const manifest: BackupManifest = {
    createdAt: now.toISOString(),
    kind: 'servidor-radio-backup',
    database,
    dataDir,
    files,
    bytes,
  };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  const removed = await pruneBackups(backupRoot, config.backup.keep);
  (opts.logger ?? console).info(
    `[backup] criado ${dir} (${files} ficheiros, ${Math.round(bytes / 1024)} KiB, BD: ${database})`,
  );
  return { dir, manifest, removed };
}

/**
 * Restauro das pastas das rádios a partir de um backup. Não toca na BD:
 * o database.sql restaura-se com psql (ver README), com a API parada.
 * Recusa sobrescrever dados existentes sem `force`.
 */
export async function restoreBackupData(
  backupDir: string,
  dataDir: string,
  opts: { force?: boolean } = {},
): Promise<{ restoredTo: string }> {
  const source = join(resolve(backupDir), 'radios');
  const target = join(resolve(dataDir), 'radios');
  const sourceOk = await stat(source).then(
    (s) => s.isDirectory(),
    () => false,
  );
  if (!sourceOk) throw new Error(`backup sem pasta radios/: ${backupDir}`);
  const targetExists = await stat(target).then(
    () => true,
    () => false,
  );
  if (targetExists && !opts.force) {
    throw new Error(
      `${target} já existe — para a API, confirma o backup e repete com --force (os dados atuais são substituídos).`,
    );
  }
  if (targetExists) await rm(target, { recursive: true, force: true });
  await mkdir(resolve(dataDir), { recursive: true });
  await cp(source, target, { recursive: true });
  return { restoredTo: target };
}
