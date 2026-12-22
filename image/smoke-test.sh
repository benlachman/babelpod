#!/bin/bash
# Mounts a built image and checks its contents. Needs root and an arm64 host
# (it runs the image's own Node through chroot).
#
# Usage: sudo image/smoke-test.sh <airspin-version.img | airspin-version.img.xz>
#        sudo image/smoke-test.sh --self-test    (checks the cleanup guard; needs no image)
set -uo pipefail

# Root filesystem budget in MiB used (df), 5% above the 501 MiB reached when it was
# set, so the image can't grow unnoticed. Raising it is a deliberate change: do it in
# its own commit and record what grew, and why, in docs/baselines.md. The design
# target is 600 MB, 572 MiB (docs/firmware-image.md). Re-baseline it if root_part_size
# in image/config/airspin.yaml changes: df "used" includes filesystem overhead that
# scales with the partition.
root_used_limit_mib=526

# Files that need full perl or mention a tool this image removed (docs/baselines.md) but
# are fine without it. Each line: a path in the image, then why. Anything else found fails.
removed_tool_allowlist='
/usr/sbin/alsa-info diagnostics script; runs lspci and lsusb only if they are installed
/usr/lib/modules/*/dtb/overlays/README documentation of overlay parameters, not a call
/usr/lib/ssl/misc/tsget.pl the OpenSSL sample timestamp client (needs Getopt::Std); nothing on the unit runs it
/usr/lib/aarch64-linux-gnu/perl-base/Getopt/Long.pm perl-base itself; loads Pod::Usage only inside HelpMessage
/usr/sbin/adduser loads Encode and I18N::Langinfo in eval; the check below runs it with perl-base only
/usr/sbin/deluser same, plus File::Find for --remove-home only; the check below runs it with perl-base only
/usr/share/perl5/Debconf/AutoSelect.pm loads Glib::Object::Introspection in a BEGIN eval and ignores the error
/usr/share/perl5/Debconf/Log.pm loads Sys::Syslog only when debconf.conf sets Log; a check below says it does not
/usr/share/perl5/Debconf/FrontEnd/Gnome.pm optional debconf frontend, chosen only by DEBIAN_FRONTEND; AutoSelect falls back
/usr/share/perl5/Debconf/FrontEnd/Web.pm optional debconf frontend, as above (needs CGI, which full perl lacks too)
/usr/share/perl5/Debconf/FrontEnd/Readline.pm optional debconf frontend, as above (needs Term::ReadLine from full perl)
/usr/share/perl5/Debconf/Element/Gnome* widgets of the Gnome frontend above (need Gtk3, which full perl lacks too)
/usr/share/perl5/Debconf/DbDriver/LDAP.pm optional debconf database, used only if debconf.conf names it (needs Net::LDAP)
/usr/share/bug/linux-*/include-pci kernel reportbug hook (runs lspci); only reportbug runs it, and a check below says reportbug is absent
/usr/share/bug/linux-*/include-usb kernel reportbug hook (runs lsusb); as above
/usr/share/rsync/scripts/lsh the rsync sample local-shell script; needs full perl (use English) and nothing invokes it
'

# Everything cleanup() reads is set here, before the trap, so an early failure
# can't make cleanup itself fail.
scratch_directory=
mount_point=
boot_mount_point=
overlay_store=
overlay_root=
loop_device=
failures=0

# Deletes the scratch directory only if nothing under it is still mounted.
# Never recurses across filesystems either (--one-file-system).
remove_scratch_directory() {
  if [ -z "$scratch_directory" ] || [ ! -d "$scratch_directory" ]; then
    return 0
  fi
  local mounts
  if ! mounts=$(findmnt --raw --noheadings --output TARGET); then
    echo "WARNING: cannot list mounts, not removing $scratch_directory" >&2
    return 1
  fi
  local still_mounted
  still_mounted=$(printf '%s\n' "$mounts" | awk -v directory="$scratch_directory" '$0 == directory || index($0, directory "/") == 1')
  if [ -n "$still_mounted" ]; then
    echo "WARNING: not removing $scratch_directory, still mounted:" >&2
    echo "$still_mounted" >&2
    return 1
  fi
  rm -r --one-file-system -- "$scratch_directory"
}

# Unmounts in reverse order of mounting, checking each, then detaches the loop device
# Fails the script (exit status 1) if anything stays mounted or the loop device stays attached.
cleanup() {
  local target cleanup_failed=0
  for target in "$overlay_root/dev" "$overlay_root" "$overlay_store" "$mount_point/dev" "$mount_point/mnt" "$boot_mount_point" "$mount_point"; do
    if [ "$target" != /dev ] && [ "$target" != /mnt ] && mountpoint -q "$target" 2>/dev/null; then
      if ! umount "$target"; then
        echo "WARNING: could not unmount $target; what holds it:" >&2
        findmnt -R "$target" >&2; fuser -vm "$target" >&2
        sleep 2
        umount "$target" || { echo "ERROR: $target is still mounted" >&2; cleanup_failed=1; }
      fi
    fi
  done
  if [ -n "$loop_device" ]; then
    losetup --detach "$loop_device" || { echo "ERROR: could not detach $loop_device" >&2; cleanup_failed=1; }
  fi
  remove_scratch_directory || cleanup_failed=1
  if [ "$cleanup_failed" -ne 0 ]; then exit 1; fi
  echo "Cleanup: everything unmounted, loop device detached, scratch directory removed"
}

# Proof that the guard refuses to delete while something is mounted underneath.
# Usage: sudo image/smoke-test.sh --self-test   (needs no image)
if [ "${1:-}" = --self-test ]; then
  scratch_directory=$(mktemp -d) || exit 1
  mkdir "$scratch_directory/busy"
  mount -t tmpfs tmpfs "$scratch_directory/busy"
  touch "$scratch_directory/busy/canary"
  if remove_scratch_directory 2>/dev/null; then
    echo "FAIL  removal went ahead with a mount still under the scratch directory"
    umount "$scratch_directory/busy"
    exit 1
  fi
  if [ ! -e "$scratch_directory/busy/canary" ]; then
    echo "FAIL  the guard refused but the contents are gone"
    exit 1
  fi
  echo "ok    removal refused while a mount is still under the scratch directory"
  umount "$scratch_directory/busy" || exit 1
  remove_scratch_directory || exit 1
  if [ -e "$scratch_directory" ]; then
    echo "FAIL  scratch directory not removed once unmounted"
    exit 1
  fi
  echo "ok    removed once nothing is mounted"
  exit 0
fi

image_path=${1:?usage: smoke-test.sh <image or image.xz> | --self-test}
scratch_directory=$(mktemp -d) || exit 1
mount_point=$scratch_directory/root
boot_mount_point=$scratch_directory/boot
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
mkdir "$boot_mount_point"
mount -o ro "${loop_device}p1" "$boot_mount_point"
# Root size report. The summary renders it, so keep the listings inside a code block.
root_used_mib=$(( $(df --output=used -k "$mount_point" | tail -1) / 1024 ))
echo "Root filesystem used: ${root_used_mib} MiB of a ${root_used_limit_mib} MiB limit"
echo '```'
echo "Largest directories (MiB, du -x, three levels deep):"
du -x -m -d 3 "$mount_point" 2>/dev/null | sort -rn | head -40 | sed "s|$mount_point||"
echo
echo "Largest packages (KiB installed, from the image's dpkg status):"
dpkg-query --admindir="$mount_point/var/lib/dpkg" -Wf '${Installed-Size}\t${Package}\n' | sort -rn | head -40
echo '```'

check "root filesystem uses ${root_used_mib} MiB (limit ${root_used_limit_mib} MiB)" test "$root_used_mib" -le "$root_used_limit_mib"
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
check "vcgencmd is on PATH (undervoltage diagnostics)" chroot "$mount_point" sh -c 'command -v vcgencmd'
check "airspin-throttle-log.service and its timer are enabled" bash -c "[ \"\$(systemctl --root='$mount_point' is-enabled airspin-throttle-log.service airspin-throttle-log.timer | sort -u)\" = enabled ]"
echo "Units that pull in bluetooth.target:"; grep -rl 'bluetooth\.target' "$mount_point"/etc/systemd "$mount_point"/usr/lib/systemd "$mount_point"/usr/lib/udev 2>/dev/null | sed "s|^$mount_point|  |"
check "Node's licence is in /usr/share/doc/nodejs" test -s "$mount_point/usr/share/doc/nodejs/LICENSE"
dpkg_audit=$(chroot "$mount_point" dpkg --audit 2>&1)
check "dpkg --audit is clean${dpkg_audit:+: $dpkg_audit}" test -z "$dpkg_audit"

# Undeclared uses of what docs/baselines.md removed: full perl, and the console, device-tree,
# USB/PCI and EEPROM tools. Searches maintainer scripts and the files under /etc, /usr/bin,
# /usr/sbin, /usr/lib, /usr/libexec and /usr/share (kernel postinst.d and initramfs hooks included).
search_paths=("$mount_point"/etc "$mount_point"/usr/bin "$mount_point"/usr/sbin "$mount_point"/usr/lib "$mount_point"/usr/libexec "$mount_point"/usr/share)
searched_files=$({ find "$mount_point/var/lib/dpkg/info" -regextype egrep -regex '.*\.(preinst|postinst|prerm|postrm|config)$'
  find "${search_paths[@]}" -xdev -type f; })
perl_scripts=$(echo "$searched_files" | xargs -d '\n' awk 'FNR == 1 && /^#!.*perl/ { print FILENAME } { nextfile }' 2>/dev/null)
tool_mentions=$(echo "$searched_files" | xargs -d '\n' grep -IlwE 'loadkeys|setfont|dtoverlay|dtparam|dtmerge|lsusb|lspci|rpi-eeprom[a-z-]*' 2>/dev/null)
# A perl script is fine if every module it uses or requires loads with perl-base alone.
# (Not perl -c: that runs BEGIN blocks, and some of these scripts act at compile time.)
perl_modules=$(for script in $perl_scripts; do
  grep -hoE '^[[:space:]]*(use|require)[[:space:]]+[A-Z][A-Za-z0-9_:]*' "$script" | awk '$2 !~ /::$/ { print $2 }'; done | sort -u)
# Some modules open /dev/null as they load: a private /dev with only that (the host's is never mounted).
# The last line must be the sentinel, so a perl that dies or exits early fails the check.
mount -t tmpfs -o mode=755 tmpfs "$mount_point/dev" && mknod -m 666 "$mount_point/dev/null" c 1 3
# shellcheck disable=SC2016,SC2086 # perl code in single quotes; one argument per module
module_check=$(chroot "$mount_point" /usr/bin/perl -e 'for (@ARGV) { (my $file = "$_.pm") =~ s{::}{/}g;
  next if eval { require $file; 1 }; print "$_\n"; print STDERR "  $_: ", (split /\n/, $@)[0], "\n" }
  print "all-modules-checked\n"' $perl_modules)
umount "$mount_point/dev" || exit 1
check "every perl module the scripts use was checked ($(echo "$perl_modules" | grep -c .))" test "$(echo "$module_check" | tail -n 1)" = all-modules-checked
missing_modules=$(echo "$module_check" | grep -v '^all-modules-checked$')
perl_failures=$(for module in $missing_modules; do
  grep -lE "^[[:space:]]*(use|require)[[:space:]]+$module([^A-Za-z0-9_:]|\$)" $perl_scripts; done | sort -u)
echo "Perl modules not in perl-base: ${missing_modules:-none}" | paste -sd' '
echo "Perl scripts ($(echo "$perl_scripts" | grep -c .)):"; echo "${perl_scripts:-none}" | sed "s|^$mount_point|  |"
echo "Of those, using a module perl-base lacks:"; echo "${perl_failures:-none}" | sed "s|^$mount_point|  |"
echo "Files naming a removed tool:"; echo "${tool_mentions:-none}" | sed "s|^$mount_point|  |"
unexplained=$(printf '%s\n' $perl_failures $tool_mentions | sed "s|^$mount_point||" | sort -u | while read -r path; do
  allowed=no
  while read -r pattern _; do
    # shellcheck disable=SC2053 # the allowlist holds glob patterns
    [ -n "$pattern" ] && [[ $path == $pattern ]] && allowed=yes
  done <<< "$removed_tool_allowlist"
  [ -n "$path" ] && [ "$allowed" = no ] && echo "$path"; done | paste -sd' ')
# Proof for the adduser and deluser entries: run both, with perl-base only, on a writable
# overlay of the image (the image itself stays read-only and unchanged).
overlay_store=$scratch_directory/overlay-store
overlay_root=$scratch_directory/overlay-root
mkdir "$overlay_store" "$overlay_root"
mount -t tmpfs tmpfs "$overlay_store" && mkdir "$overlay_store/upper" "$overlay_store/work"
mount -t overlay overlay -o "lowerdir=$mount_point,upperdir=$overlay_store/upper,workdir=$overlay_store/work" "$overlay_root"
mount -t tmpfs -o mode=755 tmpfs "$overlay_root/dev" && mknod -m 666 "$overlay_root/dev/null" c 1 3
check "adduser --system and deluser work with perl-base alone" chroot "$overlay_root" sh -c \
  'adduser --system --no-create-home --quiet smoke-test-user && id smoke-test-user && deluser --quiet smoke-test-user && ! id smoke-test-user'
umount "$overlay_root/dev" "$overlay_root" "$overlay_store" || exit 1
check "reportbug is not installed (the kernel's bug hooks need lspci and lsusb)" bash -c "! chroot '$mount_point' dpkg-query -W reportbug"
check "debconf.conf sets no Log option (Debconf::Log would need Sys::Syslog)" bash -c "! grep -qiE '^[[:space:]]*Log:' '$mount_point/etc/debconf.conf'"
check "no unexplained perl script or use of a removed tool${unexplained:+: $unexplained}" test -z "$unexplained"
check "no SSH server installed" test ! -e "$mount_point/usr/sbin/sshd"
check "no gcc" bash -c "! ls '$mount_point'/usr/bin/gcc* '$mount_point'/usr/bin/*-gcc* 2>/dev/null | grep -q ."
check "no g++" bash -c "! ls '$mount_point'/usr/bin/g++* '$mount_point'/usr/bin/*-g++* 2>/dev/null | grep -q ."
check "no man-db" test ! -e "$mount_point/usr/bin/man"
check "/data exists" test -d "$mount_point/data"
check "/opt/babelpod and index.js are owned by root:root" bash -c "[ \"\$(stat -c %U:%G '$mount_point/opt/babelpod' '$mount_point/opt/babelpod/index.js' | sort -u)\" = root:root ]"
check "nothing under /opt/babelpod is owned by the babelpod user" bash -c "[ -z \"\$(find '$mount_point/opt/babelpod' -xdev -user babelpod -print -quit)\" ]"
check "nothing under /opt/babelpod is group- or world-writable" bash -c "[ -z \"\$(find '$mount_point/opt/babelpod' -xdev ! -type l -perm /022 -print -quit)\" ]"
check "babelpod.service sets NoNewPrivileges=yes" grep -q '^NoNewPrivileges=yes$' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets ProtectSystem=strict" grep -q '^ProtectSystem=strict$' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets ReadWritePaths=/data" grep -q '^ReadWritePaths=/data$' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets DeviceAllow=char-alsa" grep -q '^DeviceAllow=char-alsa ' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets SupplementaryGroups=audio" grep -q '^SupplementaryGroups=audio$' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets SystemCallErrorNumber=EPERM" grep -q '^SystemCallErrorNumber=EPERM$' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets an empty CapabilityBoundingSet" grep -q '^CapabilityBoundingSet=$' "$mount_point/etc/systemd/system/babelpod.service"
check "babelpod.service sets BABEL_REBOOT_COMMAND empty (reboot off)" grep -q '^Environment=BABEL_REBOOT_COMMAND=$' "$mount_point/etc/systemd/system/babelpod.service"
# The image is mounted read-only, so "can't write" is checked from modes and ownership: the
# directory and its files are root-owned with no group/world write, and the service user is neither root nor in root's group.
check "babelpod is not in the root group" bash -c "! chroot '$mount_point' id -nG babelpod | tr ' ' '\n' | grep -qx root"
check "the babelpod user can load the app and airtunes2" chroot "$mount_point" runuser -u babelpod -- /usr/local/bin/node -e "require('/opt/babelpod/node_modules/airtunes2')"
# The same imports as lib/plugController.js: matter.js still loads after the node_modules trim
check "the babelpod user can import matter.js" chroot "$mount_point" runuser -u babelpod -- sh -c "cd /opt/babelpod && /usr/local/bin/node --input-type=module -e \"await import('@matter/main'); await import('@matter/main/clusters'); await import('@matter/main/types'); await import('@project-chip/matter.js'); await import('@project-chip/matter.js/device')\""
check "the babelpod user can read index.js" chroot "$mount_point" runuser -u babelpod -- test -r /opt/babelpod/index.js
check "babelpod user exists" grep -q '^babelpod:' "$mount_point/etc/passwd"
check "firmware version is recorded" test -s "$mount_point/etc/airspin-version"

# The first-boot hostname suffix must match the app's derivation (unit id = first
# 16 hex of sha256(lowercase serial); suffix = its last 4 characters).
reference_script="require('crypto').createHash('sha256').update(process.argv[1].toLowerCase()).digest('hex').slice(0, 16).slice(-4)"
# Serials go in through a bind mount over the image's /mnt (the root is read-only)
cpuinfo_directory=$scratch_directory/cpuinfo
mkdir "$cpuinfo_directory"
mount --bind "$cpuinfo_directory" "$mount_point/mnt"
# A private /dev with only /dev/null (the script redirects to it); the host's /dev is never mounted
mount -t tmpfs -o mode=755 tmpfs "$mount_point/dev"
mknod -m 666 "$mount_point/dev/null" c 1 3
cli=/opt/babelpod/lib/unitIdentity.js
check "lib/unitIdentity.js (with its CLI) is in the image" grep -q -- '--hostname-suffix' "$mount_point$cli"
for serial in 100000001234abcd 00000000DEADBEEF 10000000ABCDEF01 ffffffffffffffff; do
  printf 'Hardware\t: BCM2835\nSerial\t\t: %s\n' "$serial" > "$cpuinfo_directory/cpuinfo"
  from_shell=$(chroot "$mount_point" /usr/local/sbin/airspin-set-hostname --shell-suffix-for "$serial" 2>&1)
  from_reference=$(chroot "$mount_point" /usr/local/bin/node -p "$reference_script" "$serial" 2>&1)
  from_cli=$(chroot "$mount_point" /usr/local/bin/node "$cli" --hostname-suffix --cpuinfo /mnt/cpuinfo 2>&1)
  from_script=$(chroot "$mount_point" /usr/local/sbin/airspin-set-hostname --suffix-from-cpuinfo /mnt/cpuinfo 2>&1)
  check "shell suffix for $serial matches the reference derivation ($from_shell)" test "$from_shell" = "$from_reference"
  check "unitIdentity CLI for $serial matches the reference ($from_cli)" test "$from_cli" = "$from_reference"
  check "airspin-set-hostname (through the CLI) for $serial matches the CLI ($from_script)" test "$from_script" = "$from_cli"
done
printf 'Serial\t\t: 0000000000000000\n' > "$cpuinfo_directory/cpuinfo"
chroot "$mount_point" /usr/local/bin/node "$cli" --hostname-suffix --cpuinfo /mnt/cpuinfo >/dev/null 2>&1
check "the CLI exits 1 on an all-zero serial" test "$?" -eq 1
check "airspin-set-hostname leaves the hostname alone on an all-zero serial" bash -c "! chroot '$mount_point' /usr/local/sbin/airspin-set-hostname --suffix-from-cpuinfo /mnt/cpuinfo"
umount "$mount_point/dev" || exit 1
umount "$mount_point/mnt" || exit 1
check "an all-zero serial is rejected" bash -c "! chroot '$mount_point' /usr/local/sbin/airspin-set-hostname --shell-suffix-for 0000000000000000"
check "a short serial is rejected" bash -c "! chroot '$mount_point' /usr/local/sbin/airspin-set-hostname --shell-suffix-for 1234"
check "seed-config runs as the service user" bash -c "grep -q '^ExecStartPre=/usr/local/sbin/airspin-seed-config' '$mount_point/etc/systemd/system/babelpod.service'"

# Wi-Fi regulatory country: US in the modprobe option and on the kernel command line
check "cfg80211 regulatory domain is US" grep -q 'ieee80211_regdom=US' "$mount_point/etc/modprobe.d/cfg80211_regdomain.conf"
check "kernel command line sets cfg80211.ieee80211_regdom=US" grep -q 'cfg80211.ieee80211_regdom=US' "$boot_mount_point/cmdline.txt"
check "no saved rfkill block" bash -c "! grep -rqs '^1' '$mount_point/var/lib/systemd/rfkill'"

# Nobody can log in on the console or the default account
check "pi account password is locked" bash -c "awk -F: '\$1==\"pi\" {print \$2}' '$mount_point/etc/shadow' | grep -q '^[!*]'"
check "pi account has no login shell" grep -q '^pi:.*:/usr/sbin/nologin$' "$mount_point/etc/passwd"
check "pi is not in sudo" bash -c "! grep -q '^sudo:.*[:,]pi\(,\|\$\)' '$mount_point/etc/group'"
check "no console autologin configured" bash -c "! grep -rqsi autologin '$mount_point/etc/systemd' '$mount_point/etc/default' '$mount_point/usr/lib/systemd/system'"
check "serial-getty@ is masked" bash -c "[ \"\$(readlink '$mount_point/etc/systemd/system/serial-getty@.service')\" = /dev/null ]"
check "kernel command line has no serial console" bash -c "! grep -Eq 'console=(serial|ttyAMA|ttyS)' '$boot_mount_point/cmdline.txt'"

if [ "$failures" -ne 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "All checks passed"
