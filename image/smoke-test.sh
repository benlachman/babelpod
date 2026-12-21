#!/bin/bash
# Mounts a built image and checks its contents. Needs root and an arm64 host
# (it runs the image's own Node through chroot).
#
# Usage: sudo image/smoke-test.sh <airspin-version.img | airspin-version.img.xz>
set -uo pipefail

image_path=${1:?usage: smoke-test.sh <image or image.xz>}
scratch_directory=$(mktemp -d)
mount_point=$scratch_directory/root
loop_device=
failures=0

cleanup() {
  umount "$mount_point" 2>/dev/null || true
  [ -n "$loop_device" ] && losetup --detach "$loop_device"
  rm -r "$scratch_directory"
}
trap cleanup EXIT

check() {
  local description=$1
  shift
  if "$@" >/dev/null 2>&1; then
    echo "ok    $description"
  else
    echo "FAIL  $description"
    failures=$((failures + 1))
  fi
}

case $image_path in
  *.xz)
    raw_image=$scratch_directory/image.img
    xz --decompress --stdout "$image_path" > "$raw_image"
    ;;
  *) raw_image=$image_path ;;
esac

loop_device=$(losetup --partscan --find --show "$raw_image")
partprobe "$loop_device" 2>/dev/null || true
mkdir "$mount_point"
mount -o ro "${loop_device}p2" "$mount_point"
echo "Root filesystem usage:"
df -h "$mount_point" | tail -1
du -sh "$mount_point" 2>/dev/null

check "BabelPod is installed" test -f "$mount_point/opt/babelpod/index.js"
check "BabelPod dependencies are installed" test -d "$mount_point/opt/babelpod/node_modules/express"
check "node is 24.x" bash -c "chroot '$mount_point' /usr/local/bin/node --version | grep -q '^v24\.'"
check "airtunes2 native binding loads under this node" chroot "$mount_point" /usr/local/bin/node -e "require('/opt/babelpod/node_modules/airtunes2/build/Release/airtunes')"
check "airtunes2 loads under this node" chroot "$mount_point" /usr/local/bin/node -e "require('/opt/babelpod/node_modules/airtunes2')"
check "babelpod.service is enabled" bash -c "[ \"\$(systemctl --root='$mount_point' is-enabled babelpod.service)\" = enabled ]"
check "babelpod.service sets BABELPOD_DATA_DIR=/data" grep -q '^Environment=BABELPOD_DATA_DIR=/data$' "$mount_point/etc/systemd/system/babelpod.service"
check "avahi-daemon is enabled" bash -c "[ \"\$(systemctl --root='$mount_point' is-enabled avahi-daemon.service)\" = enabled ]"
check "NetworkManager is enabled" bash -c "[ \"\$(systemctl --root='$mount_point' is-enabled NetworkManager.service)\" = enabled ]"
for unit in apt-daily.timer apt-daily-upgrade.timer e2scrub_all.timer e2scrub_reap.service \
  man-db.timer ModemManager.service cloud-init-main.service cloud-final.service ssh.service; do
  check "$unit is masked" bash -c "[ \"\$(systemctl --root='$mount_point' is-enabled '$unit' 2>&1)\" = masked ]"
done
check "hostname is airspin" bash -c "[ \"\$(cat '$mount_point/etc/hostname')\" = airspin ]"
check "airspin-hostname.service is enabled" bash -c "[ \"\$(systemctl --root='$mount_point' is-enabled airspin-hostname.service)\" = enabled ]"
check "first-boot scripts are executable" test -x "$mount_point/usr/local/sbin/airspin-set-hostname" -a -x "$mount_point/usr/local/sbin/airspin-seed-config"
check "no SSH server installed" test ! -e "$mount_point/usr/sbin/sshd"
check "no gcc" bash -c "! ls '$mount_point'/usr/bin/gcc* '$mount_point'/usr/bin/*-gcc* 2>/dev/null | grep -q ."
check "no g++" bash -c "! ls '$mount_point'/usr/bin/g++* '$mount_point'/usr/bin/*-g++* 2>/dev/null | grep -q ."
check "no make" test ! -e "$mount_point/usr/bin/make"
check "no man-db" test ! -e "$mount_point/usr/bin/man"
check "/data exists" test -d "$mount_point/data"
check "babelpod user exists" grep -q '^babelpod:' "$mount_point/etc/passwd"
check "firmware version is recorded" test -s "$mount_point/etc/airspin-version"

if [ "$failures" -ne 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All checks passed"
