#!/usr/bin/env bash
# Перенос выкачанных каталогов ВК на другую машину по SSH, без пережатия фото.
#
#   ./push.sh user@host:/path/to/dest [id ...]
#
# Отправляет каждый каталог потоком tar через ssh: файлы не копятся во временный
# архив, диск на этой машине не нужен. Прерванную передачу можно просто запустить
# заново — уже доехавшие файлы пропускаются (tar --skip-old-files на приёмнике).

set -euo pipefail

DEST="${1:?укажите приёмник, например: user@1.2.3.4:/srv/vk}"
shift || true
IDS=("$@")
[ ${#IDS[@]} -gt 0 ] || { echo 'укажите id каталогов: push.sh user@host:/path <id> [<id> ...]' >&2; exit 1; }

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../out" && pwd)"

# Ключ можно задать через SSH_KEY=~/.ssh/xxx ./push.sh ...
SSHOPT=(-o BatchMode=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=6)
[ -n "${SSH_KEY:-}" ] && SSHOPT+=(-i "$SSH_KEY")
REMOTE="${DEST%%:*}"
RPATH="${DEST#*:}"

ssh "${SSHOPT[@]}" "$REMOTE" "mkdir -p '$RPATH'"

SENT=()

for id in "${IDS[@]}"; do
  [ -d "$SRC/$id" ] || { echo "нет каталога $SRC/$id — пропускаю"; continue; }
  bytes=$(du -sb "$SRC/$id" | cut -f1)
  echo "==> $id ($(numfmt --to=iec "$bytes"))"
  tar -C "$SRC" -cf - "$id" \
    | ssh "${SSHOPT[@]}" "$REMOTE" "tar -C '$RPATH' -xf - --skip-old-files"
  echo "    отправлен"
  SENT+=("$id")
done

# Манифесты только для реально отправленных каталогов
for id in "${SENT[@]}"; do
  f="$(dirname "${BASH_SOURCE[0]}")/MD5SUMS-$id.txt"
  [ -e "$f" ] && scp -q ${SSH_KEY:+-i "$SSH_KEY"} "$f" "$DEST/"
done

echo
echo "Готово. Проверить целостность на приёмнике:"
for id in "${SENT[@]}"; do
  echo "  cd $RPATH/$id && md5sum -c ../MD5SUMS-$id.txt --quiet && echo 'OK $id'"
done
