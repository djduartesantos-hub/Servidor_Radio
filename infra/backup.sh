#!/bin/sh
# Backup agendado (serviço `backup` do docker-compose, perfil "backup").
# Corre na imagem postgres:16-alpine: pg_dump da mesma versão do servidor
# + cópia das pastas das rádios do volume partilhado, com rotação.
# Variáveis: PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD
#            BACKUP_INTERVAL_HOURS (0 = uma vez e sai) BACKUP_KEEP
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
DATA_DIR="${STREAM_DATA_DIR:-/data}"
KEEP="${BACKUP_KEEP:-7}"
INTERVAL_HOURS="${BACKUP_INTERVAL_HOURS:-24}"

run_backup() {
  stamp="$(date +%Y-%m-%d_%H-%M-%S)"
  dir="$BACKUP_DIR/backup-$stamp"
  mkdir -p "$dir"
  echo "[backup] a criar $dir"
  pg_dump --no-owner --no-privileges -f "$dir/database.sql"
  if [ -d "$DATA_DIR/radios" ]; then
    mkdir -p "$dir/radios"
    # Media, capas e configs; logs ficam de fora.
    (cd "$DATA_DIR/radios" && tar cf - --exclude='*.log' .) | (cd "$dir/radios" && tar xf -)
  else
    mkdir -p "$dir/radios"
  fi
  cat > "$dir/manifest.json" <<EOF
{
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "kind": "servidor-radio-backup",
  "database": "pg_dump",
  "dataDir": "$DATA_DIR"
}
EOF
  # Rotação: mantém os $KEEP mais recentes.
  ls -1d "$BACKUP_DIR"/backup-* 2>/dev/null | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do
    echo "[backup] rotação: a remover $old"
    rm -rf "$old"
  done
  echo "[backup] pronto: $dir"
}

if [ "$INTERVAL_HOURS" = "0" ]; then
  run_backup
  exit 0
fi

while true; do
  run_backup || echo "[backup] FALHOU — nova tentativa no próximo ciclo"
  sleep "$((INTERVAL_HOURS * 3600))"
done
