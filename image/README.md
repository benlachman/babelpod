# AirSpin firmware image

> **No image goes to any user before the QEMU boot test passes.**
>
> **Status: booted under QEMU only, not for end users.** CI builds the image, checks it by loop-mounting the root filesystem, then boots it under QEMU (see "Boot test"). Nobody has booted it on a Pi Zero 2 W, so Wi-Fi and real audio hardware are untested. Don't flash it for anything but development.

Builds a flashable Raspberry Pi Zero 2 W image that runs BabelPod. The design is in `docs/firmware-image.md` (on the `docs/claude_local_firmware-image` branch). This is the first slice: a bootable system with BabelPod installed. A/B updates, provisioning and the rest come later.

## Builder

[`rpi-image-gen`](https://github.com/raspberrypi/rpi-image-gen), pinned to a commit in `build.sh`. It runs as a regular user and builds the root filesystem with mmdebstrap, so the build executes the image's arm64 binaries natively. Use an arm64 host (the CI workflow uses `ubuntu-24.04-arm`).

## Build locally

On a Debian trixie or Ubuntu 24.04 arm64 machine with sudo and about 15 GB free:

```bash
image/build.sh 0.1.0        # writes image/work/airspin-0.1.0.img.xz
sudo image/smoke-test.sh image/work/airspin-0.1.0.img.xz
```

`build.sh` installs rpi-image-gen's host dependencies (`install_deps.sh`, needs sudo) unless `AIRSPIN_SKIP_DEPENDENCIES` is set. Flash the result with Raspberry Pi Imager ("Use custom"), or `xz -dc airspin-0.1.0.img.xz | sudo dd of=/dev/sdX bs=4M`.

## Layout

| Path | Purpose |
|---|---|
| `config/airspin.yaml` | Device (`rpizero2w`), partition sizes, hostname `airspin` |
| `layer/airspin.yaml` | Packages, node/version pins, units to mask |
| `layer/airspin.d/customize.overlay/` | Files copied into the image (the `babelpod.service` unit) |
| `layer/airspin.d/scripts/install-babelpod` | Installs Node and BabelPod, then removes the build tools |
| `build.sh`, `smoke-test.sh` | Build driver and the loop-mount checks CI runs |

## What's in the image

- Debian 13 (trixie) arm64 with the Raspberry Pi kernel and firmware, from the Raspberry Pi archive.
- NetworkManager (with wpa_supplicant), avahi, ALSA utilities, systemd-timesyncd.
- Node 24 from the official tarball in `/usr/local`, pinned in `layer/airspin.yaml` and checked against its SHA-256. npm is removed after the build.
- BabelPod in `/opt/babelpod`, installed with `npm ci --omit=dev` at build time. `babelpod.service` runs it as the `babelpod` user, enabled, with `BABELPOD_DATA_DIR=/data`. `/opt/babelpod` is `root:root` and not writable by the service user; the unit is sandboxed (see below).
- Hostname `airspin` in the image. On first boot `airspin-hostname.service` (before NetworkManager and avahi) renames the unit to `airspin-XXXX` and does nothing once the hostname already has that form. XXXX is the app's own derivation (`lib/unitIdentity.js`: unit id = first 16 hex of `sha256(lowercase Pi serial)`, XXXX = its last 4): once PR 43 is merged the script uses its CLI (`node /opt/babelpod/lib/unitIdentity.js --hostname-suffix`; exit 1 means no usable serial, so the hostname is left alone), and until then the shell fallback with the same derivation (sha256 of the lowercase serial, hex characters 13–16). The CLI is on PR 43's branch but not merged, so today every unit uses the fallback. The serial must be 16 hex digits and not all zeros. The smoke test checks the shell derivation against an independent reference and, once `lib/unitIdentity.js` is present, against `deriveUnitId`. `/etc/hostname` will need to live on `/data` when the root goes read-only.
- `airspin-seed-config` (run as the `babelpod` user before BabelPod starts) writes `/data/babelpod.config.json` with `"autoOffIdleEnabled": true` only if no config exists there. BabelPod does not read `/data` yet (see below), so this takes effect once it does.
- No SSH server. The `pi` account that rpi-image-gen always creates is locked (no password, no sudo, shell `/usr/sbin/nologin`). No console autologin is configured, the serial console is removed from the kernel command line, and `serial-getty@` is masked. The smoke test asserts each.
- Wi-Fi regulatory country `US` (`ieee80211.regdom` in `config/airspin.yaml`, written by rpi-image-gen to `/etc/modprobe.d/cfg80211_regdomain.conf`, and `cfg80211.ieee80211_regdom=US` on the kernel command line). Without a country the kernel uses the restrictive world domain, which would break the setup network. The image saves no rfkill state, so Wi-Fi is not blocked. Units sold elsewhere will need a country decision.
- Root filesystem: 501 MiB used. The smoke test fails above 526 MiB; `docs/baselines.md` lists what was removed to get there and how to raise the limit. `raspi-utils-core` stays for `vcgencmd get_throttled` (undervoltage). No `rpi-eeprom` (the Zero 2 W has no EEPROM), the rest of `raspi-utils` (`dtoverlay`, EEPROM and OTP tools), console keyboard and font setup, perl (except the essential `perl-base`), binutils or `make`.
- `airspin-throttle-log.service` (root, sandboxed to `/dev/vcio`) logs `vcgencmd get_throttled` to the journal under the tag `airspin-throttle` at boot, and `airspin-throttle-log.timer` repeats it hourly. `throttled=0x0` is healthy; bit 0 is undervoltage now, bit 16 undervoltage since boot. Under QEMU it prints no real value, and a value from real hardware has not been observed yet.
- Node's licence is in `/usr/share/doc/nodejs/LICENSE`.
- Masked: apt-daily and apt-daily-upgrade timers, man-db, e2scrub, ModemManager, cloud-init units. No man pages or Debian changelogs, no compilers (they are installed for the build and autoremoved), and no TypeScript sources, type declarations or source maps in `node_modules`.

## Service sandbox

The image's `babelpod.service` sets `NoNewPrivileges`, an empty capability set, `ProtectSystem=strict` with only `/data` writable, private `/tmp`, no `/home`, protected kernel tunables/modules/logs/cgroups/clock, ALSA-only device access (`DevicePolicy=closed`, `DeviceAllow=char-alsa rw`), `AF_INET AF_INET6 AF_UNIX AF_NETLINK` sockets, no namespaces, and `@system-service` system calls. CI scores it with `systemd-analyze security --offline` and fails above 4.0.

Left off on purpose: `MemoryDenyWriteExecute` (V8's JIT needs writable+executable memory), `RestrictRealtime` (the unit uses realtime I/O scheduling), `PrivateDevices` and `ProcSubset=pid` (ALSA devices and `/proc/asound`). The boot test runs the service under these limits with a virtual sound card; real audio hardware is not verified. The repository's top-level `babelpod.service` (the home Pi) is unchanged.

**Host reboot:** the app's default reboot command is `sudo -n systemctl reboot`, which cannot work here (no sudo rule for `babelpod`, and `NoNewPrivileges` rules sudo out). The image unit sets `BABEL_REBOOT_COMMAND=` (empty), so the server leaves `canRebootHost` out of `state` and ignores `rebootHost` (see `API.md`). A working reboot through a polkit rule is a later item.

## Boot test

`image/boot-test/run.sh` (a CI step after the smoke test, before the image is uploaded) boots a copy of the image under QEMU's `raspi3b` machine: the same BCM2710 SoC as the Pi Zero 2 W, so the image's own `kernel8.img`, Zero 2 W device tree and kernel command line boot from an emulated SD card. (The Pi kernel has no virtio, so it cannot boot on `-M virt`; no KVM machine emulates a Pi, so this is full emulation and slow.) The copy gets a one-shot test service (`image/boot-test/guest/`) and nothing else. It fails the job unless:

- `babelpod.service` is `active (running)` and stays up 30 s with the same PID and no restart;
- the web UI answers and a Socket.IO connection receives `state` (checked from inside the guest);
- with the kernel's `snd-dummy` card loaded, BabelPod lists it, and under the unit's own sandbox (a copy of the installed unit with only `ExecStart` replaced) `/proc/asound` is readable and `arecord`/`aplay` open the card;
- the same sandbox can join the mDNS multicast groups, writes to `/data` but not `/opt/babelpod` or `/etc`, and the running service has `NoNewPrivs`, a seccomp filter and no capabilities and holds a UDP socket on port 5353;
- the hostname is `airspin-XXXX` if the virtual Pi has a usable serial, otherwise stays `airspin` with `airspin-hostname.service` logging why;
- the journal has no `EPERM`, `seccomp`, audit denial or `Operation not permitted` for `babelpod.service`;
- `airspin-throttle-log.service` ran at boot and logged under `airspin-throttle` (QEMU's VideoCore mailbox returns no real value, so the content is not checked);
- `systemctl --failed` is empty. The log also prints any warning naming a tool `docs/baselines.md` lists as removed.

Stand-ins the harness adds to the copy: the test service, a udev rule that sets `RPI_ONBOOTDEV` on the SD card (the Pi firmware does this; the image's udev rules turn it into `/dev/disk/by-slot/*`, which `fstab` uses, and without it the boot drops to emergency mode), the kernel `snd-dummy` module for a sound card, and a `dummy0` interface when the emulated USB network has no IPv4 address yet. The kernel command line is the image's own with the root device and console swapped (`root=/dev/mmcblk0p2`, `console=ttyAMA1`). A boot takes about 3 minutes under emulation, and `babelpod.service` waits its 60 s for an IPv4 address there because the image has no wired network profile.

The serial console log and the guest journal are uploaded as the `boot-test-*` artifact (7 days).

**Not covered:** the Pi firmware and VideoCore boot, `config.txt` and device-tree overlays, real audio hardware (a virtual dummy card stands in), Wi-Fi and Bluetooth, the real Pi serial number, the sound card timing, and real mDNS peers (the emulated network has none, so AirPlay discovery finds nothing).

## First boot on a real Zero 2 W

What QEMU can't prove. The image has no login, so most checks read the card afterwards on a Linux machine: one with a recent systemd for `journalctl -D` (Debian 13 or Ubuntu 24.04, so it reads the image's journal format) and, for the last row, a Debian-family host for `dpkg --root`. Before the first boot, give it a Wi-Fi network: mount the root partition (`sudo mount /dev/sdX2 /mnt`) and write `/mnt/etc/NetworkManager/system-connections/test.nmconnection` (mode 0600, owner root) with `[connection] id=test type=wifi`, `[wifi] ssid=<network>`, `[wifi-security] key-mgmt=wpa-psk psk=<password>` and `[ipv4] method=auto`. Boot it with a USB audio interface attached, use it as listed, power it off, and mount the card again. Then `J="journalctl -D /mnt/var/log/journal --no-pager -b $(journalctl -D /mnt/var/log/journal --list-boots --no-pager | tail -n 1 | awk '{print $2}')"`.

| Check | Command | Expected |
|---|---|---|
| No failed units | `$J \| grep -E 'Failed with result\|Failed to start'` | No output |
| No warnings naming removed tools | `$J -p warning \| grep -Ei 'vconsole\|console-setup\|keyboard\|eeprom\|loadkeys\|setfont\|perl\|dtoverlay'` | No output |
| Wi-Fi associates | `$J -u NetworkManager \| grep -E "device \(wlan0\): state change: .* -> activated"` | One line |
| Regulatory domain US | `$J -k \| grep -o 'cfg80211.ieee80211_regdom=US'` and `$J -k \| grep -i 'regulatory' \| grep -i fail` | First prints the setting; second prints nothing |
| Wi-Fi firmware loads | `$J -k \| grep brcmfmac` | A `Firmware: BCM43430` (or 43436) version line; no `failed`, `error` or `-2` lines |
| Bluetooth | `$J \| grep -Ei 'bluetooth\|bluetoothd'` and `$J -p err \| grep -i blue` | `Reached target bluetooth.target` may appear (see "Known gaps"); no failed Bluetooth unit, and no `bluetoothd` (bluez is not installed) |
| Undervoltage | `$J -t airspin-throttle` | `throttled=0x0` with a good supply. Bit 0 or 16 set means undervoltage |
| Hostname from the serial | `cat /mnt/etc/hostname`; `$J -u airspin-hostname` | `airspin-` and four hex digits; the log names the change |
| Audio for 10 minutes | Capture from the USB input and play to a local and an AirPlay output from the web UI for 10 minutes; then `$J -u babelpod \| grep -i servererror` | Capture and playback run the whole time, it sounds right by ear with no dropouts, and no `serverError`. BabelPod does not log xruns yet (`BACKLOG.md`), so they can't be counted |
| Survives a power cut | While playing, pull the power; re-power, wait 2 minutes, open the web UI; afterwards `journalctl -D /mnt/var/log/journal --list-boots` | UI works and plays again; both boots are listed |
| mDNS and the UI | From a Mac on the same network: `dns-sd -B _babelpod._tcp` and `curl -s -o /dev/null -w '%{http_code}\n' http://airspin-XXXX.local:3000/` | The unit is listed; `200` |
| Root size and packages | `df -m /mnt \| tail -n 1`; `sudo dpkg --root=/mnt --audit` | About 501 MiB used; no output from `dpkg --audit` |

Limits of the automated checks behind this table: the smoke test's perl check is static (it sees only top-of-line `use` and `require`, not modules loaded by string `eval` or computed names), and `airspin-throttle-log.service` has run only under QEMU, so no real `throttled=` value has ever been observed.

## What an image cannot do yet, and how it differs from a git install

- **No login:** no SSH (`ssh.service`, `ssh.socket` and `sshd.service` are masked), the `pi` account is locked with shell `nologin` and no sudo, and `serial-getty@` is masked. Read logs by mounting the SD card and running `journalctl -D` (see the first-boot checklist below).
- **Updates only by reflashing:** there is no git or npm in the image and the apt timers are masked. A/B updates and RAUC are not implemented.
- **No host reboot from the app:** `BABEL_REBOOT_COMMAND` is empty, so `canRebootHost` is absent from `state` and the web UI hides the button.
- **Wi-Fi by file only:** write a NetworkManager `.nmconnection` file onto the card. There is no SoftAP, captive portal or button provisioning yet, and the regulatory domain is fixed to US.
- **Sandboxed service:** BabelPod runs as the user `babelpod` with only the ALSA devices, only `/data` writable and no capabilities. A git install runs unsandboxed.
- **No Bluetooth stack:** bluez is not installed.
- **Auth off:** `authMode` ships as `off`, as the server default does.
- **Idle auto-off on:** `airspin-seed-config` seeds `autoOffIdleEnabled: true` into a new `/data/babelpod.config.json`; on a git install it defaults to off.
- **Fewer system tools:** `rpi-eeprom`, the rest of `raspi-utils`, perl, binutils, `make`, man pages and console keyboard and font setup are removed to save space; `docs/baselines.md` has the full list.

## Known gaps in this slice

- **Native addon:** the airtunes2 release tarball only has a prebuilt addon for Node 20, so the image build compiles it with `node-gyp` (that is why `g++`, `make` and `python3` are installed temporarily). Node 24's headers need C++20 while the fork's `binding.gyp` pins C++17, so the install script patches it in the installed copy. npm 11 also gates dependency install scripts and cannot approve a tarball-URL package, so the script runs airtunes2's install script explicitly. Both go away once the fork ships a Node 24 release (F2 item 2).
- **Lockfile:** dependencies are installed with `npm ci --omit=dev` from `package-lock.json`, which records an `integrity` hash for the airtunes2 tarball.
- `bluetooth.target` is reached at boot even though nothing uses Bluetooth. The boot test prints the journal lines: the kernel's `hci_uart_bcm` driver binds the Zero 2 W's Bluetooth UART (from the device tree) and registers `hci0`, and `Reached target bluetooth.target` follows. systemd's `/usr/lib/udev/rules.d/99-systemd.rules`, the only file in the image that names the target (the smoke test prints it), pulls the target in for a Bluetooth device. Under QEMU `hci0` then logs `command 0xfc18 tx timeout` and `Failed to set baudrate`, because the emulated UART has no Bluetooth chip behind it. No bluez is installed, so no `bluetoothd` runs.
- Bluetooth is not installed, so `bluetoothctl` is absent. BabelPod itself no longer has Bluetooth input (removed in PR #46); a saved default input that is a `bluealsa:` id from before then is not found, and at startup it logs `Default input <id> is not available (Bluetooth input has been removed)` and uses the first available input instead.

## Deferred to later changes

- `/data` as its own partition, `rootA`/`rootB` A/B layout and `tryboot`, read-only root with tmpfs overlays, journal in `/data`.
- First-boot Wi-Fi setup network, captive portal and provisioning API.
- Turning auth on: the server side (client tokens, pairing, `authMode`) is merged, but the image ships with `authMode` off. Still missing is what lets a box in `required` mode be paired without a shell: the box button and the provisioning token (`docs/firmware-image.md`).
- Diagnostics bundle, ADC device-tree overlay, status LED and button GPIO config, removing `vc4-kms-v3d` / CMA reservation (check `config.txt` in the built image).
- Signed update bundles (RAUC) and release signing.
- The on-hardware timing rig.
- Publishing the image on a release. The release step was removed on purpose: until it is decided, the image is a workflow artifact only (7 days). It returns later as an unsigned draft release for offline signing, with the AGPL source offer.
