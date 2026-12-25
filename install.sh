#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
docker compose version >/dev/null || { echo '请先安装 Docker 和 Compose v2'; exit 1; }
if [ ! -e .env ]; then
  command -v openssl >/dev/null || { echo '请先安装 openssl'; exit 1; }
  if docker volume inspect mayu_db >/dev/null 2>&1; then
    echo '已有数据库卷，请先还原原始 .env，避免丢失数据密钥。'
    exit 1
  fi
  printf '请输入站点域名，例如 sms.example.com（不含协议） '
  read -r domain
  printf '%s\n' "$domain" | grep -Eq '^[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}$' || { echo '域名格式无效';exit 1; }
  printf '已有宝塔、1Panel 或 Nginx 反向代理吗？[y/N] '
  read -r mode
  case "$mode" in
    y|Y|yes) profile=panel ;;
    *) profile=https ;;
  esac
  pass=$(openssl rand -hex 16)
  key=$(openssl rand -hex 32)
  printf 'DOMAIN=%s\nADMIN_PASSWORD=%s\nDATA_KEY=%s\nLOCAL_PORT=18766\nCOMPOSE_PROFILES=%s\n' "$domain" "$pass" "$key" "$profile" > .env
  printf '请保存初始后台密码  %s\n请安全备份 .env，禁止公开。\n' "$pass"
fi
chmod 600 .env
docker compose up -d --build --wait --wait-timeout 150
domain=$(sed -n 's/^DOMAIN=//p' .env)
if grep -q '^COMPOSE_PROFILES=panel' .env; then
  printf '请在面板中配置 HTTPS，并反代至 http://127.0.0.1:%s，详见 README。\n' "$(sed -n 's/^LOCAL_PORT=//p' .env)"
fi
slug=$(docker compose exec -T app node -e "const db=new (require('node:sqlite').DatabaseSync)('/data/mayu.sqlite',{readOnly:true});console.log(db.prepare('SELECT slug FROM entrance').get().slug)")
printf '应用容器已启动。请确认域名与证书就绪后访问 https://%s/%s\n' "$domain" "$slug"
