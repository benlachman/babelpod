# AirSpin firmware image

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
- BabelPod in `/opt/babelpod`, installed with `npm install --omit=dev` at build time. `babelpod.service` runs it as the `babelpod` user, enabled, with `BABELPOD_DATA_DIR=/data`.
- Hostname `airspin` in the image. On first boot `airspin-hostname.service` (before NetworkManager and avahi) renames the unit to `airspin-XXXX`, the last 4 hex of `sha256(Pi serial from /proc/cpuinfo)`, and does nothing once the hostname already has that form. **This must match the unit id in `lib/unitIdentity.js` once PR 43 lands.** The renamed `/etc/hostname` will need to live on `/data` when the root goes read-only.
- `airspin-seed-config` (run before BabelPod starts) writes `/data/babelpod.config.json` with `"autoOffIdleEnabled": true` only if no config exists there. BabelPod does not read `/data` yet (see below), so this takes effect once it does.
- No SSH server. The default `pi` account has no password.
- `make` stays installed (something in the base depends on it); gcc and g++ are gone.
- Masked: apt-daily and apt-daily-upgrade timers, man-db, e2scrub, ModemManager, cloud-init units. No man pages, no compilers (they are installed for the build and autoremoved).

## Known gaps in this slice

- **Native addon:** the airtunes2 release tarball only has a prebuilt addon for Node 20, so the image build compiles it with `node-gyp` (that is why `g++`, `make` and `python3` are installed temporarily). Node 24's headers need C++20 while the fork's `binding.gyp` pins C++17, so the install script patches it in the installed copy. npm 11 also gates dependency install scripts and cannot approve a tarball-URL package, so the script runs airtunes2's install script explicitly. Both go away once the fork ships a Node 24 release (F2 item 2).
- **`BABELPOD_DATA_DIR` is not read by BabelPod yet.** Until it is, BabelPod writes `babelpod.config.json` and `.matter-storage` beside `index.js`, so `/opt/babelpod` itself is owned by the service user.
- **No lockfile:** `package-lock.json` is gitignored, so dependency versions follow the ranges in `package.json`.
- Bluetooth is not installed (the design removes Bluetooth input), so `bluetoothctl` is absent and BabelPod logs that Bluetooth support is unavailable.

## Deferred to later changes

- `/data` as its own partition, `rootA`/`rootB` A/B layout and `tryboot`, read-only root with tmpfs overlays, journal in `/data`.
- First-boot Wi-Fi setup network, captive portal and provisioning API.
- Client tokens and `authMode: required`.
- Diagnostics bundle, ADC device-tree overlay, status LED and button GPIO config, removing `vc4-kms-v3d` / CMA reservation (check `config.txt` in the built image).
- Signed update bundles (RAUC) and release signing.
- QEMU boot test and the on-hardware timing rig.
- Source offer alongside release images (AGPL).
