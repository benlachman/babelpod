# Backlog

## Soak test the AirPlay 2 event channel on real HomePods before the v2.4.9-babelpod.6 tag

Whether the fork's event-channel HKDF info strings and framing match a real HomePod, and whether the drop-outs actually stop, is unproven until a soak on the owner's speakers. The CI streaming test cannot show it (AirPlay 2 there is handshake-only). This gates the `v2.4.9-babelpod.6` tag. The checklist is in `TESTING.md` § "Speaker soak before the `v2.4.9-babelpod.6` tag". The commit to test, and to tag, is node_airtunes2 `53f230c`; the checklist has the package and how to install it. The fork is frozen until the soak is done.

## node_airtunes2 fork: answer requests to resend lost audio packets

A receiver that misses audio packets asks for them on the control port. The fork has never answered: the code was already commented out when we forked it. On Wi-Fi this could cause short gaps, separate from sessions that drop. From `v2.4.9-babelpod.6` the fork logs, at the end of each session, how many packets the receiver asked for. **Decide with the soak's numbers;** if real speakers hardly ever ask, drop this item.

What it would take:

- **History:** keep sent packets for as long as a resend can still be played. The stream runs about 2 s ahead, so at most 2 s, or about 250 packets (352 samples, 8 ms, at most about 1.45 KB each).
- **Memory (calculated, not measured):** about 0.36 MB for each receiver if the encrypted packets are kept, so 3 MB for 8 receivers. Keeping the shared ALAC packet once and encrypting again on request needs about 0.36 MB in total. Either fits a Zero 2 W (BabelPod used 137 MB with 8 receivers).
- **CPU:** resending must not delay the 8 ms packet timer. Measure on the Pi with several receivers.
- **Safety:** requests arrive over UDP and can be forged, so cap the packets resent per request and per second, or the box can be used to flood a speaker.
- **Format:** resent packets have their own framing in AirPlay 1 and AirPlay 2. Check both against pyatv or OwnTone before writing it, and test on real speakers.

## node_airtunes2 fork: AirPlay 2 to an IPv6 address fails

The AirPlay 2 handshake opens IPv4 UDP sockets on the session's local address, which fails when the session runs over IPv6 (reproduced on macOS with `::1`; not tried on Linux). Up to `v2.4.9-babelpod.5` that is an uncaught exception and BabelPod exits; from fork PR #12 only that session ends. BabelPod prefers a receiver's IPv4 address, so only a speaker reachable solely over IPv6 is affected. Fix: open the sockets in the family of the session's address, and answer timing requests there too.

## node_airtunes2 fork: TEARDOWN is not encrypted on an AirPlay 2 session

After pairing, every request goes through the encrypted channel (`sendNextRequest`, `lib/rtsp.js:1336` at `53f230c`) except `TEARDOWN`, which `lib/rtsp.js:1322` writes in the clear. `v2.4.9-babelpod.5` has the same lines. This is from reading the code, plus a run against the fork's own test receiver, which never saw a `TEARDOWN`; no real speaker was checked. A HomePod or Apple TV therefore sees unreadable bytes and a closed connection each time it is deselected or BabelPod stops. AirPlay 1 receivers get a proper one. Left alone because it works today and a fix changes what speakers receive. If the speaker soak shows they mind (a stuck session, or a speaker that stays busy), encrypt it, build a new package and repeat the soak.

## node_airtunes2 fork: `stopAll()` throws after any device was stopped

`airtunes.stopAll()` throws a `TypeError` once any device has been stopped, because `Devices.stop` leaves an `undefined` entry behind (`lib/devices.js`). BabelPod does not call it: shutdown stops each active receiver by its key. Fix: `delete this.devices[key]` in `stop()`, and skip empty entries.

## `systemctl stop` can end with exit status 1

systemd signals `arecord` at the same moment as Node. If Node handles `arecord`'s exit before its own SIGTERM, it takes the "exiting for systemd restart" path and exits 1: the unit shows as failed after a stop, and AirPlay sessions are not closed. Found by reading the code; not seen in a log. Possible fix: put off the decision for a moment after `arecord` exits, or set `KillMode=mixed` so only Node gets the SIGTERM.

## Remember the selected speakers across a restart (owner's decision)

The current selection lives in memory and is empty after every restart; only the default outputs are saved. Restoring it would be a new feature, and a box could then start playing to speakers by itself after a power cut, so it waits for the owner to ask for it.

## Tell clients when pairing works without a shell (with the button)

In `required` mode the pairing window opens only with `SIGUSR2`, which needs a shell. A client cannot tell whether its user could ever pair a second device, so the iOS app hides its "Require pairing" switch. When the box's button is implemented, add `hasPairingButton: true` to `state`: present only when a button is configured and working, absent otherwise, like `canRebootHost`. Additive, documented in `API.md` in the same PR. Another way of opening the window (approval from a paired phone, for example) gets its own field.

**Recovery today, when `required` is on and the only paired device is lost:**

- Git install, with a shell: open the window with `SIGUSR2`, or stop the service and set `authMode` to `"off"` (`API.md` § "Recovering from a lockout").
- Firmware image: none a household could use. Only reflashing, or editing `/data/babelpod.config.json` on the SD card in another machine, which is untested.

**Required of the button work:** the image gets a recovery path a household can use. The planned button (`docs/firmware-image.md` § "Button and LED") covers it if a short press opens the pairing window and the 10-second hold (factory reset) clears the paired clients and returns `authMode` to `"off"`; test both on hardware.

**Proposed, not decided or built:** until then the server refuses `setConfig` `authMode: "required"` on a unit with neither a button nor a shell, with a rejection message that says why. An image that a household can lock itself out of must not ship, and hiding the switch in the app does not stop another paired client from sending it. The server cannot detect a missing shell, so the image has to say so, for example with an environment variable in its unit file, as `BABEL_REBOOT_COMMAND` does for reboot.

## Machine-readable error codes

`serverError` carries only `{ message }`, so a client that must react to a particular failure has to match English text. Known cases:

- **Authentication mode:** the iOS app matches the text of a rejected `setConfig` `authMode` (not paired, invalid value).
- **"Failed to save settings"** and **"Input gain could not be saved."** are sent to every client, not only the one whose change failed, so other clients show an error for something they did not do.

Add an optional `code` (a stable string) to `serverError`, keeping `message` for display, and list the codes in `API.md`. Send a failure caused by one client's request to that client only, unless others need to know.

## node_airtunes2 fork: `add()` with an impossible port is an uncaught exception

`airtunes.add(host, { port: 70000 })` throws from `net.connect` outside any `try`, because `startHandshake` is called after it in `lib/device_airtunes.js`. BabelPod cannot trigger it today: its ports come from mDNS SRV records, which are 16 bits. Refuse a port outside 1-65535 like any other failed connection, before anything else can supply one.

## node_airtunes2 fork: two small gaps in how a session ends

- `RTSP cleanup error from <host>: <reason>` gives only the error's type unless `debug` is on, so a real bug in a device's own cleanup would be hard to find. Log the stack as well.
- An `end` listener added to `device.rtsp` before the library's own, if it throws, stops the device's cleanup and leaves three UDP sockets open. BabelPod adds none.

## Decide what an uncaught exception should do

Any uncaught exception ends the whole server (`process.on('uncaughtException')` in `index.js` exits with status 1 and systemd restarts it after 5 s). So a bug on one speaker's path in `node_airtunes2` stops every output, and if that speaker is a default output it can happen again after each restart. This is a design decision; nothing has been changed yet. Options:

1. **Keep exiting** (what we have today) and fix each path that can throw in the fork. Simple, and a process in an unknown state never keeps running, but the next unknown bug still stops everything.
2. **Contain errors at the library boundary:** wrap the calls into `airtunes`, and the library's own timer and socket callbacks, so an error ends only that speaker. Most of the work is in the fork.
3. **Exit, but remember the speaker:** record which speaker was connecting or playing, and after a restart skip it as a default until the user selects it. The skip must be visible in the app ("AirSpin skipped <Speaker> after a problem"). This stops the restart loop, not the interruption.
4. **Run AirPlay in its own process:** a crash there leaves local outputs, the web UI and the turntable control running. The strongest isolation, but it costs memory (about 40 MB for a second Node process, an estimate) on a 512 MB Pi, and audio has to cross processes.
5. **Catch and carry on:** Node's documentation advises against it, because the process may be left in an inconsistent state.

Suggested: 2 for the paths found so far, plus 3 for the ones not found yet.

## Replace mdns-js for the `_babelpod._tcp` advertisement

BabelPod advertises itself with mdns-js 1.0.3, which looks unmaintained (1.0.3 is the last release) and has bugs we now work around (AirPlay discovery uses dnssd2 and is not affected):

- `Advertisement.stop()` filters `internal.services` the wrong way round (`service === self`, `lib/advertisement.js` lines 176–177), keeping the stopped advertisement and dropping every other one, so a stopped name keeps answering. `probeAndAdvertise` has the same wrong-way filter on `internal.probes` (line 111).
- The goodbye sent by `stop()` calls `networking.stop()` on the single process-wide `Networking` (lines 179–184), closing every socket, including ones a newer advertisement has just bound.
- `Networking.started` is never set to true, so each `start()` opens new sockets.
- Every announcement sets the cache-flush bit on the shared `_babelpod._tcp` PTR record, which can briefly flush other BabelPods' PTR records from browsers' caches.
- We depend on two private paths (`lib/babelpodAdvertisement.js`): `mdns-js/lib/packetfactory` (`buildANPacket`), and the advertisement's internal fields (`options.name`, `options.txt`, `nameSuffix`, `alias`, `status`), to update the TXT record and rename in place (PRs #82 and #85).
- A rename is not conflict-probed: mdns-js cannot re-probe a running advertisement, so two boxes given the same display name would both claim it.

A replacement must pass, as a scripted test rather than by hand, the checks run manually for PR #85: start the server, rename it twice with `setConfig` `displayName`, and confirm with `dns-sd -L` (or `avahi-browse -rt`) that only the newest name resolves; and flip `authMode` with `setConfig` and confirm the `auth=` TXT value changes within a few seconds without a restart. It must also probe for conflicts on first publish and on rename.

## Surface undervoltage and throttling in the app

The firmware image logs `vcgencmd get_throttled` to the journal at boot and hourly (`airspin-throttle-log.service` and its timer, tag `airspin-throttle`), but a shipped unit has no login, so nobody sees it. Undervoltage from a weak USB supply is the likeliest field fault on a Pi Zero 2 W and shows up as dropouts. Read the flags in the server (from `/dev/vcio`, or `vcgencmd` outside the service sandbox), add them to `state` and the diagnostics bundle, and show a warning in the web UI and iOS app when bit 0 or 16 (undervoltage now / since boot) or 2 or 18 (throttled) is set. A real value has not been observed yet: QEMU's mailbox returns none.

## Decide whether the image needs Bluetooth (Wi-Fi provisioning)

The firmware image has the Zero 2 W's Bluetooth firmware but no bluez, so nothing uses the radio. Bluetooth input was removed; BLE could still be a way to provision Wi-Fi. Decide before the provisioning work starts.

## Decide whether rsync belongs on the image

rsync is in the firmware image although nothing on the unit uses it; its sample `lsh` script is allowlisted in `image/smoke-test.sh` because it needs full perl. Find which layer pulls it in and remove it if nothing needs it.

## Log arecord/aplay xruns (overruns and underruns) so dropouts are visible in the journal

Today a dropout leaves no trace in the journal, so a field report of skipping audio can't be told apart from a network problem.

## Test turntable plug commissioning from scratch (real hardware)

In-app plug setup (`setupTurntablePlug`, PR #26) is deployed, but only the **boot-reconnect** path (`init`→`connect` to the already-commissioned plug) and the runtime-engagement of matter.js (commissioning begins, fails cleanly on a bad code) have been verified on hardware. A **full from-scratch commission via the in-app flow has not been exercised on a real plug** — doing so requires decommissioning the current plug (stop service, clear `.matter-storage/`, then commission a fresh plug in pairing mode through the web UI Settings form). Verify this end-to-end before relying on the in-app path to onboard a new plug.

## node_airtunes2 fork: surface RTSP failures

Fixed on the fork's `babelpod` branch (fork PRs #8 and #10) and arrives with `v2.4.9-babelpod.6`: a refused `SETUP` or `RECORD` ends the session instead of reporting `ready`, and every unsuccessful answer before `ready` is logged with its code. Remove this item when BabelPod moves to that release. Until then BabelPod can report a speaker as connected that never accepted the session.

## iOS App: First-Interaction Gesture Delay

The first tap on interactive controls (Toggle switches, Menu items) after the app connects to the server has a ~2-4 second delay before the action fires. Subsequent taps respond instantly. The console logs `Gesture: System gesture gate timed out.` when the delayed action finally resolves.

**What we know:**
- Timing logs confirm the tap is received by SwiftUI immediately (a `simultaneousGesture(TapGesture())` fires at the correct time), but the control's own action (Toggle binding setter, Button action) is delayed ~4 seconds
- The delay is consistent on first interaction after connection, then disappears for subsequent interactions
- The issue affects standard Apple controls: `Toggle(.switch)`, `Button`, and `Menu` items
- The `System gesture gate timed out` message comes from `_UISystemGestureGateGestureRecognizer`, an internal UIKit recognizer
- The app uses a `ScrollView` inside a `NavigationStack`, which is a common layout
- `UIScrollView.appearance().delaysContentTouches = false` was tried without effect
- Removing `NavigationStack` entirely did not resolve it
- Removing the `PulseAnimationModifier` (`.repeatForever` animation) did not resolve it
- Replacing controls with raw `onTapGesture` bypasses the delay but is not a real fix

**Reproduce:** Launch app → connect to server → immediately tap any Toggle or Menu item → observe ~4s delay and console warning

## Software Pre-amp / Input Gain Control

The Burr-Brown/TI USB Audio CODEC has no ALSA capture volume control — gain is fixed at the hardware level. Line-level input (e.g., laptop headphone out) measures ~-55dB RMS and needs ~42dB of boost to be usable. Currently the workaround is using the phono preamp stage on the external switch, which adds analog gain but also applies RIAA EQ coloring.

**Goal:** Add a configurable software gain stage so line-level sources work without external amplification.

**Status:** Server (`setInputGain`, `inputGain`, `inputLevel`; see API.md) and web UI are done, using an in-process Int16 gain transform rather than `sox`. Remaining: SwiftUI gain slider and level meter.


## Remaining items from the AirSpin server spec (v1.1)

`airspin/docs/babelpod-server-spec.md` (branch `claude/turntable-homekit-volume-LXDRd`) specifies four features. Turntable power (§0/§3: Matter plug + silence auto-off + `turntablePower` events) and per-output volume (§1) are implemented. Still open:

- **HTTP command endpoint (§4):** `POST /api/setVolume|setOutputVolume|setTurntablePower` + `GET /api/state` with a shared-secret token, for AirSpin App Intents / Siri Shortcuts. Privileged (bypasses session owner), routes through the same control core, LAN only.
- **HomeKit volume accessory (§5):** HAP-NodeJS Lightbulb whose `Brightness` maps to volume (the only Siri-controllable numeric), two-way sync, per-output Lightbulbs once §1 lands.

## iOS App: in-app turntable plug setup parity

The server + web UI support commissioning a Matter plug from the app via `setupTurntablePlug { pairingCode }` (runtime, no restart; see API.md). The power control is hidden until `state.turntablePower` is present (capability by presence), and config now redacts `turntablePlugPairingCode`. For parity, AirSpin should: show a plug-setup form in settings when `state.turntablePower` is absent (instructions + pairing-code field), emit `setupTurntablePlug`, show a pending state and resolve on the next `turntablePower` broadcast (success) or `serverError` (failure, ~60–75s timeout), and hide the form once configured. No removal needed (single plug, no in-app removal server-side).

## iOS App: per-speaker default volumes parity

The server + web UI support `defaultOutputVolumes` (per-speaker default volume map applied on autoconnect; see API.md "Instance Configuration"). AirSpin's "save current as defaults" (`BabelPodClientView.swift`, ~line 968) only saves `defaultOutputIds` + a single `defaultVolume`, so saving defaults from iOS loses the per-speaker balance. For parity, AirSpin should read `config.defaultOutputVolumes`, include it when saving defaults (e.g. from the current per-output volumes of the selected speakers), and ideally expose per-speaker default sliders in its settings. Degrades gracefully today — iOS ignores the field and balanced autoconnect still works regardless of which client armed it.

## iOS App: Push Notification to Turn Off Record Player

When autoconnect transitions from silence to idle (speakers released after 5 minutes of silence), send a push notification from the iOS app reminding the user to turn off the record player. The record is still spinning in the runout groove — the user may have walked away.

*Partially superseded:* the server can now power the turntable off itself after sustained silence via the Matter smart plug (`autoOffEnabled`). A notification remains useful for setups without a smart plug, or as a heads-up that auto-off happened.

Should be gated by a toggle in settings (off by default). Requires the server to emit the silence→idle transition event.

- **iOS:** Register for push notifications, display alert when backgrounded
- **Web:** Use the Web Notifications API (`Notification.requestPermission()` + `new Notification(...)`) — works even when the tab is in the background, no server-side push infrastructure needed

## iOS App: Unused ServicePickerView

`BabelUI/ServicePickerView.swift` defines a service picker component that is not integrated into the app. Either integrate it into the connection flow or remove it to reduce dead code.

## iOS App: Error History

Server errors and status messages are shown as transient toasts. There is no persistent error log in the app — once dismissed, messages are gone. Consider adding an error history view for debugging.

## Image seeds `autoOffIdleEnabled` true while the server default is false: record why, or align them

`airspin-seed-config` writes `"autoOffIdleEnabled": true` into a new image's `/data/babelpod.config.json`, but the server default (`index.js`) and a git install are off, so the two differ. Record the reason for the difference in `docs/firmware-image.md` and `DECISIONS.md`, or make them the same.
