# Performance Baselines

Measured on PattyPi, the development Pi: Raspberry Pi Zero 2 W, Debian 13 (trixie), kernel 6.12, Node 20.19.5, BabelPod with airtunes2 `2.4.9-babelpod.5`, USB audio CODEC input. Update this file when a change could move these numbers.

## Idle (no audio streaming)

Dec 21 2026 at 03:15 EST, 24 days and 16 hours after the last boot (Nov 26 at 10:45), a 300 s sample.

| | Value |
|---|---|
| BabelPod CPU | 3.7% of one core |
| Whole system busy | 1.4% of all 4 cores |
| BabelPod memory (RSS) | 104 MB now, 150 MB high-water mark since boot |
| JS heap | 62 of 70 MB |
| Free memory | 187 MB of 415 MB, 41 MB in zram swap |
| SoC temperature | 41 °C, never throttled |

From Nov 26 to Dec 21, BabelPod's RSS went from about 140 MB in its first hour to about 100 MB, and free memory stayed between 172 and 193 MB. Memory didn't grow.

## Streaming, by speaker count

Silent test audio (±1 LSB noise through `snd-aloop`), which costs the same as music because ALAC packets are a fixed size. AirPlay 2 receivers, mostly HomePods.

| Receivers | BabelPod CPU | BabelPod RSS | Date | Notes |
|---|---|---|---|---|
| 6 | 20–35% of one core, 48% peak | ≤ 127 MB | Nov 24 2026 | No errors or drops in about 6 minutes, including two all-at-once reconnects |
| 8 | about 30% of one core | about 137 MB, flat | Nov 23 2026 | Connecting all 8 at once stalls about 1.8 s and skips about 1.3 s of audio, once |

Not yet measured: 1, 2 and 4 receivers.

## Boot

From `systemd-analyze` on Dec 21 2026 (boot of Nov 26):

| | Value |
|---|---|
| Kernel | 6.4 s |
| Userspace to `Startup finished` | 44.5 s |
| BabelPod service ready | about 47 s after power-on, 16 s of it inside the service, mostly waiting for an IPv4 address |
| Slowest units | `cloud-init-main` 8.7 s, `apt-daily` 7.9 s, `NetworkManager` 6.5 s |

After every restart, audio capture stalls for 2.5–3.5 s in the first minute, and up to about 6.6 s of audio is skipped.

## Firmware image root filesystem

Measured in CI by `image/smoke-test.sh`: `df` "used" on the built image's root partition, loop-mounted read-only. Each image build's summary also lists the 40 largest directories (`du -x`, three levels) and packages (`dpkg-query` against the image's own dpkg status). 1 MiB = 1,048,576 bytes.

| | Root used | Image build |
|---|---|---|
| Before trimming (master at `2aa771f`) | 779 MiB (817 MB) | [run 50835059120](https://github.com/benlachman/babelpod/actions/runs/50835059120) |
| After trimming (PR #91) | 501 MiB (525 MB) | [run 50860648350](https://github.com/benlachman/babelpod/actions/runs/50860648350), the last build of the image content PR #91 merges; later commits on the PR changed only docs or merged master, and each [PR check run](https://github.com/benlachman/babelpod/pull/91/checks) prints the same figure |

The smoke test fails above **526 MiB** (552 MB, 5% above what PR #91 reached) (`root_used_limit_mib` at the top of `image/smoke-test.sh`). Raise it only in its own commit, with a line here saying what grew and why, and re-baseline it if `root_part_size` (`image/config/airspin.yaml`) changes, because `df` "used" includes filesystem overhead that scales with the partition. The design target is 600 MB, 572 MiB (`docs/firmware-image.md`).

What PR #91 removed, so a tool missing later can be traced back here:

- **Purged packages** (hook in `image/layer/airspin.yaml`): `rpi-eeprom` (bootloader EEPROM images and updater for the Pi 4 and 5; the Zero 2 W has no EEPROM, 60 MiB), `raspinfo`, `console-setup`, `keyboard-configuration`, `kbd`, `xkb-data`.
- **Removed with them by autoremove**, because nothing else needed them: `console-setup-linux`, `device-tree-compiler`, `kms++-utils`, `libdrm-common`, `libdrm2`, `libdtovl0`, `libfdt1`, `libfmt10`, `libkms++0`, `libpci3`, `libusb-1.0-0`, `pci.ids`, `pciutils`, `python3-pycryptodome`, `raspi-utils`, `raspi-utils-dt`, `raspi-utils-eeprom`, `raspi-utils-otp` (these provide `dtoverlay`, `dtmerge`, `rpi-eeprom-config`, `rpi-otp-private-key` and similar), `usbutils` (`lsusb`).
- **Kept on purpose:** `raspi-utils-core` (marked manual so autoremove leaves it, with its dependencies `libgpiolib0` and `libncurses6`). Its `vcgencmd get_throttled` reports undervoltage and throttling, the likeliest field fault on a Zero 2 W. It also brings `pinctrl`. The smoke test checks `vcgencmd` is on PATH. A shipped unit has no login, so `airspin-throttle-log.service` (root, sandboxed to `/dev/vcio`) logs `vcgencmd get_throttled` to the journal under the tag `airspin-throttle` at boot, and its timer repeats it hourly. The smoke test checks both are enabled; the QEMU boot test checks the service ran and logged. Under QEMU the mailbox returns no real value (the output is `get_throttled`), and a value from real hardware has not been observed yet. Surfacing it in the app is in `BACKLOG.md`.
- **Removed by a second autoremove that does not count recommends or suggests** (nothing depends on them): `binutils`, `binutils-aarch64-linux-gnu`, `binutils-common`, `libbinutils`, `libctf-nobfd0`, `libctf0`, `libgprofng0`, `libsframe1`, `perl`, `libperl5.40`, `perl-modules-5.40`, `liblocale-gettext-perl`, `libgdbm-compat4t64`, `libgdbm6t64`, `make`. `perl-base` (essential) stays.
- **Deleted paths:** `/usr/share/man/*`; `/usr/share/doc/**/changelog*` (copyright files stay); under `/opt/babelpod/node_modules`, every `*.ts`, `*.cts`, `*.mts` (TypeScript sources and type declarations) and `*.map` (source maps). These were about 44 MiB of file data but 109 MiB on disk (`node_modules` went from 167 to 58 MiB), because they are thousands of small matter.js files. The smoke test imports matter.js the way `lib/plugController.js` does to show it still loads.

Checks against an undeclared dependency on something removed: the smoke test requires `dpkg --audit` to be clean; every perl script among the maintainer scripts and under `/usr/bin`, `/usr/sbin` and `/usr/lib` must compile (`perl -c`) with only `perl-base`; and no file there may name `loadkeys`, `setfont`, `dtoverlay`, `dtparam`, `dtmerge`, `lsusb`, `lspci` or `rpi-eeprom*`, unless it is in the commented allowlist at the top of `image/smoke-test.sh`. The QEMU boot test requires `systemctl --failed` to be empty and prints any journal warning naming the removed tools.

What remains large, and why it stays: the Node binary (118 MiB, `/usr/local/bin/node`), matter.js (most of the 58 MiB of `node_modules`; it ships both CommonJS and ES module builds and BabelPod imports only the ES one, but nothing exercises a commissioning in CI, so the CommonJS copy stays), shared libraries (119 MiB), the kernel and its modules (36 MiB, plus 25 MiB in `/boot`), `raspi-firmware` (22 MiB), Python 3 (about 30 MiB; NetworkManager depends on netplan, which is Python), and `firmware-brcm80211` (the Zero 2 W's Wi-Fi firmware, kept whole).

## Not yet measured

- **Power-on to first audio:** needs a timed reboot of the test Pi.
- **End-to-end latency** (line in to sound out of a HomePod): needs a loopback measurement with a microphone or a second input.
