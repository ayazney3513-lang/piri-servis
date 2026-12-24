#!/usr/bin/env bash
# Piri Servis - Linux VDS kurulumu (Ubuntu / Debian)
set -e
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DIR=/opt/piri-servis
PORT=8091
[ "$(id -u)" = 0 ] || { echo "root olarak çalıştırın: sudo bash $0"; exit 1; }
echo ">> Node.js kontrol ediliyor"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  apt-get update -y && apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
echo ">> Dosyalar $DIR klasörüne kopyalanıyor"
mkdir -p "$DIR"
cp -r "$SRC"/server.js "$SRC"/legacy.js "$SRC"/printer.js "$SRC"/fonts "$SRC"/package.json "$SRC"/public "$SRC"/node_modules "$DIR"/
id piriservis >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin piriservis
mkdir -p "$DIR/data" && chown -R piriservis:piriservis "$DIR"
cat > /etc/systemd/system/piri-servis.service <<UNIT
[Unit]
Description=Piri Servis sunucusu
After=network.target
[Service]
WorkingDirectory=$DIR
ExecStart=$(command -v node) server.js
Restart=always
RestartSec=3
User=piriservis
Environment=PORT=$PORT
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now piri-servis
systemctl restart piri-servis
command -v ufw >/dev/null && ufw allow $PORT/tcp >/dev/null 2>&1 || true
sleep 2
IP=$(curl -s -m5 https://api.ipify.org || echo "?")
if curl -s -m5 http://localhost:$PORT/api/ping | grep -q piri-servis; then
  echo "=============================================="
  echo " KURULUM TAMAM - sunucu çalışıyor"
  echo " Sunucu adresi: $IP"
  echo " Tarayıcıdan:   http://$IP:$PORT"
  echo "=============================================="
else
  echo "Sunucu başlatılamadı:"; journalctl -u piri-servis -n 30 --no-pager
fi
