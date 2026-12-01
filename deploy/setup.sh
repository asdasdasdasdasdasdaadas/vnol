#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  «в ноль.» — автоустановка на чистый сервер Ubuntu 22.04+/Debian 12+
#
#  Ставит Node.js 24, Caddy (автоматический HTTPS от Let's Encrypt), создаёт
#  системного пользователя, сервис systemd, файрвол и ежедневные бэкапы базы.
#  Скрипт можно запускать повторно — он обновит код и ничего не сломает.
#
#  Использование (на сервере, от root):
#    git clone https://github.com/asdasdasdasdasdasdaadas/vnol.git && cd vnol
#    sudo bash deploy/setup.sh --domain vnol.me
#
#  Флаги (всё необязательно — чего нет, скрипт спросит):
#    --domain vnol.me         домен сайта (A-запись уже должна смотреть на сервер)
#    --www                    ещё и www.vnol.me с редиректом на основной домен
#    --email you@mail.com     почта для Let's Encrypt (уведомления о сертификате)
#    --anore-key an_live_…    API-ключ Anore (пусто = демо-режим)
#    --anore-secret …         секретный ключ кассы Anore
#    --anore-shop 1           ID кассы (только для аккаунтного ключа)
#    --repo URL --branch main откуда брать код, если скрипт запущен не из репозитория
#    --no-firewall            не трогать ufw
#    -y                       не задавать вопросов (взять значения из флагов)
# ─────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail

APP=vnol
APP_DIR=/opt/vnol
DATA_DIR=/var/lib/vnol
ENV_DIR=/etc/vnol
ENV_FILE=$ENV_DIR/vnol.env
PORT=3000
REPO=https://github.com/asdasdasdasdasdasdaadas/vnol.git
BRANCH=main
DOMAIN="" EMAIL="" WWW=0 FIREWALL=1 YES=0
ANORE_KEY="" ANORE_SECRET="" ANORE_SHOP=""

c_green=$'\e[32m' c_red=$'\e[31m' c_dim=$'\e[2m' c_off=$'\e[0m'
say()  { printf '%s▸%s %s\n' "$c_green" "$c_off" "$*"; }
warn() { printf '%s!%s %s\n' "$c_red" "$c_off" "$*" >&2; }
die()  { warn "$*"; exit 1; }
trap 'warn "Ошибка в строке $LINENO. Установка прервана."' ERR

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --www) WWW=1; shift ;;
    --anore-key) ANORE_KEY="${2:-}"; shift 2 ;;
    --anore-secret) ANORE_SECRET="${2:-}"; shift 2 ;;
    --anore-shop) ANORE_SHOP="${2:-}"; shift 2 ;;
    --repo) REPO="${2:-}"; shift 2 ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --no-firewall) FIREWALL=0; shift ;;
    -y|--yes) YES=1; shift ;;
    -h|--help) sed -n '2,27p' "$0"; exit 0 ;;
    *) die "Неизвестный флаг: $1 (см. --help)" ;;
  esac
done

[[ $EUID -eq 0 ]] || die "Запусти от root: sudo bash deploy/setup.sh"
command -v apt-get >/dev/null || die "Нужен Ubuntu или Debian (apt)."

ask() { # ask VAR "Вопрос" [скрыть ввод]
  local __var=$1 __q=$2 __secret=${3:-} __ans=""
  [[ -n "${!__var}" || $YES -eq 1 || ! -r /dev/tty ]] && return 0
  if [[ -n $__secret ]]; then read -rsp "$__q" __ans </dev/tty; echo; else read -rp "$__q" __ans </dev/tty; fi
  printf -v "$__var" '%s' "$__ans"
}

# ── 0. Параметры ─────────────────────────────────────────────────────────────
EXISTING_ENV=0; [[ -f $ENV_FILE ]] && EXISTING_ENV=1
if [[ $EXISTING_ENV -eq 1 && -z $DOMAIN ]]; then
  DOMAIN=$(sed -n 's#^PUBLIC_URL=https\?://##p' "$ENV_FILE" | head -1)
fi
ask DOMAIN "Домен сайта (например vnol.me): "
DOMAIN=${DOMAIN#http://}; DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN%%/*}
[[ $DOMAIN =~ ^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$ ]] || die "Некорректный домен: '$DOMAIN'"
if [[ $EXISTING_ENV -eq 0 ]]; then
  ask EMAIL "Почта для Let's Encrypt (Enter — пропустить): "
  ask ANORE_KEY "API-ключ Anore an_test_…/an_live_… (Enter — демо-режим): "
  [[ -n $ANORE_KEY ]] && ask ANORE_SECRET "Секрет вебхука Anore (Enter — без вебхука; ввод скрыт): " secret
  [[ -n $ANORE_KEY ]] && ask ANORE_SHOP "ID кассы Anore (Enter — если ключ от кассы): "
fi
[[ -z $EMAIL || $EMAIL =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || die "Некорректная почта: $EMAIL"
[[ -z $ANORE_KEY || $ANORE_KEY =~ ^an_(test|live)_[A-Za-z0-9_-]+$ ]] || die "Ключ Anore должен начинаться с an_test_ или an_live_"
[[ -z $ANORE_SECRET || $ANORE_SECRET =~ ^[^[:space:]\"\'\\\$\`]+$ ]] || die "Секретный ключ содержит недопустимые символы"
[[ -z $ANORE_SHOP || $ANORE_SHOP =~ ^[0-9]+$ ]] || die "ID кассы — только цифры"
if [[ -n $ANORE_KEY && -z $ANORE_SECRET ]]; then warn "Секрет вебхука не указан — оплаты будут засчитываться фоновой проверкой (до ~1 минуты)"; fi

say "Домен: $DOMAIN$([[ $WWW -eq 1 ]] && echo " + www")"

# ── 1. Пакеты ────────────────────────────────────────────────────────────────
export DEBIAN_FRONTEND=noninteractive
# На свежем сервере apt часто занят автообновлением — ждём до 15 минут, а не падаем
apt_get() { apt-get -o DPkg::Lock::Timeout=900 "$@"; }
if pgrep -x 'apt|apt-get|dpkg|unattended-upgr' >/dev/null 2>&1; then
  say "apt сейчас занят другим процессом (обычно автообновление системы) — жду, пока освободится…"
  pgrep -a -x 'apt|apt-get|dpkg|unattended-upgr' | sed "s/^/  ${c_dim}/;s/$/${c_off}/" || true
fi
# Если прошлая установка оборвалась посреди dpkg — доделываем
dpkg --configure -a >/dev/null 2>&1 || true
say "Обновляю пакеты…"
apt_get update -qq
apt_get install -y -qq ca-certificates curl gnupg git rsync debian-keyring debian-archive-keyring apt-transport-https >/dev/null

# ── 2. Node.js 24 ────────────────────────────────────────────────────────────
node_ok() { command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=5)?0:1)'; }
if ! node_ok; then
  say "Ставлю Node.js 24…"
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt_get update -qq && apt_get install -y -qq nodejs >/dev/null
fi
node_ok || die "Не удалось поставить Node.js 22.5+"
NODE_BIN=$(command -v node)
say "Node.js $(node -v)"

# ── 3. Caddy ─────────────────────────────────────────────────────────────────
if ! command -v caddy >/dev/null; then
  say "Ставлю Caddy…"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt_get update -qq && apt_get install -y -qq caddy >/dev/null
fi
say "$(caddy version | head -1 | cut -d' ' -f1 | sed 's/^/Caddy /')"

# ── 4. Пользователь и код ────────────────────────────────────────────────────
id -u $APP >/dev/null 2>&1 || useradd --system --home-dir $DATA_DIR --shell /usr/sbin/nologin $APP
install -d -o $APP -g $APP -m 0750 $DATA_DIR $DATA_DIR/backups
install -d -o root -g $APP -m 0750 $ENV_DIR

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." 2>/dev/null && pwd || true)
if [[ -n $SRC_DIR && -f $SRC_DIR/server.js && $SRC_DIR != "$APP_DIR" ]]; then
  say "Копирую код из $SRC_DIR в $APP_DIR…"
  install -d -m 0755 $APP_DIR
  rsync -a --delete --exclude .git --exclude .env --exclude 'data.db*' --exclude .claude "$SRC_DIR"/ $APP_DIR/
elif [[ -d $APP_DIR/.git ]]; then
  say "Обновляю код из git…"
  git -C $APP_DIR fetch -q origin "$BRANCH" && git -C $APP_DIR reset -q --hard "origin/$BRANCH"
elif [[ ! -f $APP_DIR/server.js ]]; then
  say "Скачиваю код из $REPO…"
  git clone -q --depth 1 --branch "$BRANCH" "$REPO" $APP_DIR
fi
chown -R root:root $APP_DIR && chmod -R go-w $APP_DIR   # код только для чтения сервисом

# ── 5. Настройки (.env) ──────────────────────────────────────────────────────
if [[ $EXISTING_ENV -eq 0 ]]; then
  say "Создаю $ENV_FILE…"
  umask 027
  cat > "$ENV_FILE" <<EOF
# «в ноль.» — настройки сервера. После правки: systemctl restart $APP
PORT=$PORT
HOST=127.0.0.1
PUBLIC_URL=https://$DOMAIN
TRUST_PROXY=1
DB_FILE=$DATA_DIR/data.db
NO_DEMO=1
ANORE_API_KEY=$ANORE_KEY
ANORE_SECRET=$ANORE_SECRET
ANORE_SHOP_ID=$ANORE_SHOP
EOF
  umask 022
else
  say "Оставляю существующие настройки $ENV_FILE"
  sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=https://$DOMAIN#" "$ENV_FILE"
fi
chown root:$APP "$ENV_FILE" && chmod 0640 "$ENV_FILE"

# ── 6. systemd ───────────────────────────────────────────────────────────────
say "Настраиваю сервис systemd…"
cat > /etc/systemd/system/$APP.service <<EOF
[Unit]
Description=в ноль. — сайт
After=network-online.target
Wants=network-online.target

[Service]
User=$APP
Group=$APP
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
Environment=NODE_ENV=production
ExecStart=$NODE_BIN $APP_DIR/server.js
Restart=always
RestartSec=3

# Песочница: сервису можно писать только в папку с базой
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA_DIR
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
RestrictNamespaces=true
LockPersonality=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CapabilityBoundingSet=
UMask=0027

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q $APP
systemctl restart $APP

# ── 7. Caddy: HTTPS + прокси ─────────────────────────────────────────────────
say "Настраиваю Caddy…"
CADDYFILE=/etc/caddy/Caddyfile
if [[ -f $CADDYFILE ]] && ! grep -q '# managed-by-vnol' $CADDYFILE; then
  cp $CADDYFILE "$CADDYFILE.bak.$(date +%s)"
fi
{
  echo "# managed-by-vnol — файл создан deploy/setup.sh"
  [[ -n $EMAIL ]] && printf '{\n\temail %s\n}\n\n' "$EMAIL"
  [[ $WWW -eq 1 ]] && printf 'www.%s {\n\tredir https://%s{uri} permanent\n}\n\n' "$DOMAIN" "$DOMAIN"
  cat <<EOF
$DOMAIN {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PORT   # Caddy сам ставит X-Forwarded-For с реальным IP
	request_body {
		max_size 64KB
	}
	header -Server
	log {
		output file /var/log/caddy/$APP.log {
			roll_size 10mb
			roll_keep 5
		}
	}
}
EOF
} > $CADDYFILE
caddy fmt --overwrite $CADDYFILE >/dev/null 2>&1 || true
install -d -o caddy -g caddy /var/log/caddy
caddy validate --config $CADDYFILE --adapter caddyfile >/dev/null 2>&1 || { caddy validate --config $CADDYFILE --adapter caddyfile; die "Ошибка в Caddyfile"; }
# validate запускался от root и мог создать файл лога от root — отдаём его Caddy
chown -R caddy:caddy /var/log/caddy
systemctl enable -q caddy
systemctl restart caddy
sleep 2
systemctl is-active -q caddy || { journalctl -u caddy -n 20 --no-pager; die "Caddy не запустился — причина выше"; }

# ── 8. Файрвол ───────────────────────────────────────────────────────────────
if [[ $FIREWALL -eq 1 ]]; then
  command -v ufw >/dev/null || apt_get install -y -qq ufw >/dev/null
  say "Открываю порты 22, 80, 443…"
  ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
  ufw --force enable >/dev/null
fi

# ── 9. Ежедневный бэкап базы ─────────────────────────────────────────────────
cat > /etc/cron.d/$APP-backup <<EOF
# «в ноль.» — бэкап базы каждый день в 04:15, хранится 14 копий
15 4 * * * $APP DB_FILE=$DATA_DIR/data.db $NODE_BIN $APP_DIR/deploy/backup.js $DATA_DIR/backups 14 >/dev/null 2>&1
EOF
chmod 0644 /etc/cron.d/$APP-backup

# ── 10. Проверка ─────────────────────────────────────────────────────────────
say "Проверяю, что сайт поднялся…"
for _ in $(seq 1 20); do
  curl -fsS "http://127.0.0.1:$PORT/api/stats" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/api/stats" >/dev/null || { journalctl -u $APP -n 30 --no-pager; die "Сервис не отвечает"; }

MODE="демо-режим (без оплаты)"
grep -q '^ANORE_API_KEY=an_test_' "$ENV_FILE" && MODE="Anore, тестовый ключ"
grep -q '^ANORE_API_KEY=an_live_' "$ENV_FILE" && MODE="Anore, боевой ключ"
SERVER_IP=$(curl -fsS4 --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')

trap - ERR
cat <<EOF

${c_green}Готово!${c_off}  https://$DOMAIN
  оплата:     $MODE
  код:        $APP_DIR
  база:       $DATA_DIR/data.db   (бэкапы: $DATA_DIR/backups)
  настройки:  $ENV_FILE
  ${c_dim}DNS: A-запись $DOMAIN$([[ $WWW -eq 1 ]] && echo " и www.$DOMAIN") → $SERVER_IP — тогда Caddy сам выпустит HTTPS-сертификат.${c_off}

  Логи:        journalctl -u $APP -f
  Перезапуск:  systemctl restart $APP
  Обновление:  sudo bash $APP_DIR/deploy/update.sh
EOF
