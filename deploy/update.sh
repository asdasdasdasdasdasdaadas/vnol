#!/usr/bin/env bash
# «в ноль.» — обновление на сервере: свежий код из GitHub + перезапуск.
# Использование: sudo bash /opt/vnol/deploy/update.sh [ветка]
set -Eeuo pipefail

APP=vnol
APP_DIR=/opt/vnol
REPO=https://github.com/asdasdasdasdasdasdaadas/vnol.git
BRANCH=${1:-main}

[[ $EUID -eq 0 ]] || { echo "Запусти от root: sudo bash $0" >&2; exit 1; }

echo "▸ Бэкап базы перед обновлением…"
set -a; . /etc/vnol/vnol.env; set +a
sudo -u $APP env DB_FILE="$DB_FILE" node $APP_DIR/deploy/backup.js /var/lib/vnol/backups 14 || true

echo "▸ Скачиваю код ($BRANCH)…"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$TMP/src"
node --check "$TMP/src/server.js"
rsync -a --delete --exclude .git "$TMP/src"/ $APP_DIR/
chown -R root:root $APP_DIR && chmod -R go-w $APP_DIR

echo "▸ Перезапускаю…"
systemctl restart $APP
sleep 2
if curl -fsS "http://127.0.0.1:${PORT:-3000}/api/stats" >/dev/null; then
  echo "Готово: $(git -C "$TMP/src" log -1 --format='%h %s')"
else
  journalctl -u $APP -n 30 --no-pager
  echo "Сервис не отвечает — смотри логи выше" >&2
  exit 1
fi
