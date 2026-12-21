#!/usr/bin/env bash
# «в ноль.» — обновление на сервере: свежий код из GitHub + перезапуск.
# Использование: sudo bash /opt/vnol/deploy/update.sh [ветка] [--winter]
set -Eeuo pipefail

APP=vnol
APP_DIR=/opt/vnol
REPO=https://github.com/asdasdasdasdasdasdaadas/vnol.git
BRANCH=${1:-main}

[[ $EUID -eq 0 ]] || { echo "Запусти от root: sudo bash $0" >&2; exit 1; }

set -a; . /etc/vnol/vnol.env; set +a

# Шаг 1: бэкап и свежий код. Потом перезапускаем уже НОВУЮ версию этого скрипта —
# bash читает файл по ходу выполнения, и без перезапуска доработал бы старый текст (новые шаги бы не выполнились)
if [[ ${VNOL_SYNCED:-} != 1 ]]; then
  echo "▸ Бэкап базы перед обновлением…"
  sudo -u $APP env DB_FILE="$DB_FILE" node $APP_DIR/deploy/backup.js /var/lib/vnol/backups 14 || true

  echo "▸ Скачиваю код ($BRANCH)…"
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$TMP/src"
  node --check "$TMP/src/server.js"
  rsync -a --delete --exclude .git "$TMP/src"/ $APP_DIR/
  chown -R root:root $APP_DIR && chmod -R go-w $APP_DIR
  REV=$(git -C "$TMP/src" log -1 --format='%h %s')
  rm -rf "$TMP"; trap - EXIT
  exec env VNOL_SYNCED=1 VNOL_REV="$REV" bash "$APP_DIR/deploy/update.sh" "$@"
fi

# Caddy: старый лимит 64KB не пропускал PDF-чеки — поднимаем до 5MB (один раз, только наш Caddyfile)
CADDYFILE=/etc/caddy/Caddyfile
if [[ -f $CADDYFILE ]] && grep -q "# managed-by-vnol" $CADDYFILE && grep -qE "max_size[[:space:]]+64KB" $CADDYFILE; then
  echo "▸ Поднимаю лимит размера запроса в Caddy до 5MB (для PDF-чеков)…"
  cp $CADDYFILE "$CADDYFILE.bak.$(date +%s)"
  sed -i -E "s/max_size[[:space:]]+64KB/max_size 5MB/" $CADDYFILE
  if caddy validate --config $CADDYFILE --adapter caddyfile >/dev/null 2>&1; then systemctl reload caddy
  else echo "Caddyfile не прошёл проверку — смотри $CADDYFILE" >&2; fi
fi

# Caddy: файлы подтверждения домена (Mail.ru, Яндекс, Google) отдаём по http без редиректа на https —
# проверяющие роботы не ходят по 308. Остальной http по-прежнему уходит на https (один раз, только наш Caddyfile)
if [[ -f $CADDYFILE ]] && grep -q "# managed-by-vnol" $CADDYFILE && ! grep -q "# vnol-http-verify" $CADDYFILE; then
  DOM=$(grep -E '^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}[[:space:]]*\{' $CADDYFILE | grep -v '^www\.' | head -1 | awk '{print $1}')
  PRT=$(grep -oE 'reverse_proxy[[:space:]]+127\.0\.0\.1:[0-9]+' $CADDYFILE | head -1 | grep -oE '[0-9]+$')
  if [[ -n $DOM && -n $PRT ]]; then
    echo "▸ Caddy: файлы подтверждения домена по http без редиректа…"
    BAK="$CADDYFILE.bak.$(date +%s)"; cp $CADDYFILE "$BAK"
    cat >> $CADDYFILE <<CADDY

# vnol-http-verify — файлы подтверждения домена по http, остальное на https
http://$DOM {
	@verify path_regexp ^/(mailru-domain|yandex_|google)[A-Za-z0-9_-]*\.html\$
	handle @verify {
		reverse_proxy 127.0.0.1:$PRT
	}
	handle {
		redir https://{host}{uri} permanent
	}
}
CADDY
    if caddy validate --config $CADDYFILE --adapter caddyfile >/dev/null 2>&1; then systemctl reload caddy
    else echo "Caddyfile не прошёл проверку — вернул как было ($BAK)" >&2; cp "$BAK" $CADDYFILE; fi
  else echo "Не нашёл домен/порт в $CADDYFILE — http-блок для подтверждения домена не добавлен" >&2; fi
fi

# Т-Банк (эквайринг) работает на сертификате Минцифры — без него сайт не достучится до securepay.tinkoff.ru
RU_CA=/etc/vnol/ru-ca.pem
if [[ ! -s $RU_CA ]]; then
  echo "▸ Ставлю корневой сертификат Минцифры (для эквайринга Т-Банка)…"
  CA_TMP=$(mktemp -d); ok=1
  for c in russian_trusted_root_ca russian_trusted_sub_ca; do
    if curl -fsSL -m 30 -o "$CA_TMP/$c.cer" "https://gu-st.ru/content/Other/doc/$c.cer" \
      && { openssl x509 -in "$CA_TMP/$c.cer" -out "$CA_TMP/$c.pem" 2>/dev/null || openssl x509 -inform DER -in "$CA_TMP/$c.cer" -out "$CA_TMP/$c.pem"; }; then
      cp "$CA_TMP/$c.pem" "/usr/local/share/ca-certificates/$c.crt"
    else ok=0; fi
  done
  if [[ $ok == 1 ]]; then
    cat "$CA_TMP/russian_trusted_root_ca.pem" "$CA_TMP/russian_trusted_sub_ca.pem" > $RU_CA
    update-ca-certificates >/dev/null || true
  else echo "Не скачался сертификат Минцифры — оплата через Т-Банк работать не будет" >&2; fi
  rm -rf "$CA_TMP"
fi
if [[ -s $RU_CA ]] && ! grep -q '^NODE_EXTRA_CA_CERTS=' /etc/vnol/vnol.env; then
  echo "NODE_EXTRA_CA_CERTS=$RU_CA" >> /etc/vnol/vnol.env
fi

if [[ ${2:-} == --winter ]]; then
  # Старый скрипт передаёт аргументы при перезапуске после загрузки новой версии.
  node --check "$APP_DIR/winter.js"
  sudo -u "$APP" env DB_FILE="$DB_FILE" node "$APP_DIR/deploy/backup.js" /var/lib/vnol/backups 14
  ENV_FILE=/etc/vnol/vnol.env
  cp -p "$ENV_FILE" "$ENV_FILE.bak.$(date +%s)"
  TMP_ENV=$(mktemp /etc/vnol/.winter.XXXXXXXX)
  trap 'rm -f "$TMP_ENV"' EXIT
  cp -p "$ENV_FILE" "$TMP_ENV"
  sed -E '/^[[:space:]]*(export[[:space:]]+)?WINTER_(LIVE|PREVIEW|PAYMENTS)[[:space:]]*=/d' "$ENV_FILE" > "$TMP_ENV"
  printf '\nWINTER_LIVE=1\nWINTER_PREVIEW=0\nWINTER_PAYMENTS=1\n' >> "$TMP_ENV"
  mv "$TMP_ENV" "$ENV_FILE"
  trap - EXIT
fi

echo "▸ Перезапускаю…"
systemctl restart $APP
sleep 2
if curl -fsS "http://127.0.0.1:${PORT:-3000}/api/stats" >/dev/null; then
  if [[ ${2:-} == --winter ]]; then
    curl -fsS "http://127.0.0.1:${PORT:-3000}/api/winter" | node -e '
      const state = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      if (!Array.isArray(state.wishes)) process.exit(1);
      console.log("Ёлка открыта на /winter/");
      if (!state.pay) console.warn("Приём платежей недоступен. Проверьте настройки терминала Т-Банка.");
    '
  fi
  echo "Готово: ${VNOL_REV:-}"
else
  journalctl -u $APP -n 30 --no-pager
  echo "Сервис не отвечает — смотри логи выше" >&2
  exit 1
fi
