import { createBackup, listBackups, restoreBackupData } from './backup.js';
import { loadConfig } from './config.js';

/**
 * CLI de backups (Fase 5):
 *   npm run backup -w @servidor-radio/api            cria um backup agora
 *   npm run backup -w @servidor-radio/api -- --list  lista backups
 *   npm run backup -w @servidor-radio/api -- --restore <pasta> [--force]
 *       restaura as pastas das rádios (BD: psql, ver README)
 */
const config = loadConfig();
const args = process.argv.slice(2);

if (args.includes('--list')) {
  const backups = await listBackups(config.backup.dir);
  console.log(backups.length ? backups.join('\n') : 'Sem backups em ' + config.backup.dir);
} else if (args.includes('--restore')) {
  const dir = args[args.indexOf('--restore') + 1];
  if (!dir) {
    console.error('Uso: --restore <pasta-do-backup> [--force]');
    process.exit(1);
  }
  const { restoredTo } = await restoreBackupData(dir, config.orchestrator.dataDir, {
    force: args.includes('--force'),
  });
  console.log(`[backup] pastas das rádios restauradas para ${restoredTo}`);
  console.log('[backup] BD: restaura database.sql com psql antes de arrancar a API (ver README).');
} else {
  const { dir, manifest, removed } = await createBackup(config);
  console.log(`[backup] pronto: ${dir}`);
  console.log(
    `[backup] ${manifest.files} ficheiros, ${Math.round(manifest.bytes / 1024)} KiB, BD: ${manifest.database}` +
      (removed.length ? `; rotação removeu: ${removed.join(', ')}` : ''),
  );
}
