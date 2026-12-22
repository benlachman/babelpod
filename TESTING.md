# BabelPod Testing Guide

## Manual Testing Checklist

### UI Tests

#### Volume Slider
- [ ] Volume slider initializes at 50%
- [ ] Dragging the slider updates the volume smoothly
- [ ] Slider background color updates correctly (red gradient shows progress)
- [ ] Volume changes from the server update both the slider position and background color
- [ ] Rapid slider movements don't flood the server (debounced to 100ms)

#### Input Selection
- [ ] Input devices populate in the dropdown
- [ ] Selecting an input device switches the audio source
- [ ] Current input is displayed correctly in the status area
- [ ] Error messages appear if input device fails

#### Output Selection
- [ ] Output devices appear as checkboxes
- [ ] Local devices are labeled "(Output)"
- [ ] AirPlay devices are labeled "(AirPlay)"
- [ ] Checking/unchecking outputs updates the active outputs list
- [ ] Multiple outputs can be selected simultaneously
- [ ] Rapid checkbox clicking doesn't cause issues (debounced to 150ms)

#### Session Management
- [ ] Only one user can control at a time
- [ ] Overlay appears when another user has control
- [ ] "Take Over Control" button works correctly
- [ ] Session owner can make changes

#### Error and Status Display
- [ ] Connection status shows when connected
- [ ] Disconnection errors are displayed
- [ ] Server errors are shown in red
- [ ] Status messages are shown in green
- [ ] Messages auto-dismiss after appropriate timeout

### Server Tests

#### Error Handling
- [ ] Server doesn't crash when arecord fails
- [ ] Server doesn't crash when aplay fails
- [ ] Server doesn't crash when AirPlay device disconnects
- [ ] Server doesn't crash on mDNS errors
- [ ] Server logs all errors to console

#### Process Management
- [ ] arecord process starts correctly
- [ ] aplay processes start correctly
- [ ] Processes are cleaned up when switching inputs/outputs
- [ ] Graceful shutdown on Ctrl+C (SIGINT)
- [ ] Graceful shutdown on SIGTERM

#### Audio Streaming
- [ ] Audio streams from input to output without glitches
- [ ] Multiple outputs work simultaneously
- [ ] Volume changes affect all outputs
- [ ] Stream continues even if one output fails

#### Device Discovery
- [ ] PCM devices are detected from /proc/asound/pcm
- [ ] AirPlay devices are discovered via mDNS
- [ ] Duplicate AirPlay devices are unified
- [ ] Device list updates when devices appear/disappear

### Authentication end to end (spare Pi)

> **Do not run this on the owner's home Pi (PattyPi) without his go-ahead.** Use a spare Raspberry Pi with a git install and the top-level `babelpod.service`.
>
> CI covers this behaviour with automated tests against a server process (`tests/auth.test.js`, `pairing.test.js`, `clients.test.js`, `uiPairing.test.js` and others). Nothing in the auth feature has run on real hardware yet. This script checks the real unit file, `systemctl kill`, mDNS on the LAN and real browsers.

Work through the steps in order and tick each one that passes. If a step fails, note the step number, what you saw, and the matching journal lines. The script assumes port 3000. Replace `<pi-hostname>` with the Pi's hostname (`hostname` on the Pi) and `<display name>` with the name shown in the web UI.

You need two terminals on the Pi (SSH), a desktop browser (**A**) and a second browser or device (**B**). B can be a private window in a different browser. For step 3a you also need a computer with this repo checked out and `npm ci` run. `socket.io-client` is a devDependency, so the Pi, installed with `--omit=dev`, doesn't have it.

**1. Setup**

- [ ] 1.1 On the Pi, in the repo: `git checkout master && git pull origin master && npm ci --omit=dev && sudo systemctl restart babelpod`. Expected: `git log -1 --oneline` matches `origin/master` on GitHub, and `systemctl is-active babelpod` prints `active`.
- [ ] 1.2 In terminal 2: `journalctl -u babelpod -f`. Keep it open. Expected: `Babelpod listening on port: 3000`.
- [ ] 1.3 In terminal 1, note the start time and find the data directory: `TEST_START="$(date '+%Y-%m-%d %H:%M:%S')"; systemctl show babelpod -p Environment -p WorkingDirectory`. If `Environment` has `BABELPOD_DATA_DIR=<dir>`, that's the data directory, and the journal printed `Data directory: <dir>` at startup. Otherwise it's the directory that holds `index.js` (on a git install, normally `/home/pi/babelpod`). Then run `DATA_DIR=<that directory>; ls -l "$DATA_DIR"/babelpod.config.json "$DATA_DIR"/clients.json`. `clients.json` is not there until something pairs. Back up both files: `cp -p "$DATA_DIR"/babelpod.config.json ~/babelpod.config.json.before-auth-test; cp -p "$DATA_DIR"/clients.json ~/clients.json.before-auth-test 2>/dev/null`.
- [ ] 1.4 Define a pairing helper in terminal 1. It sends `Host: <pi-hostname>.local:3000` explicitly and keeps every response (including tokens) in `~/auth-test-responses.txt`, which step 7 uses:
  ```bash
  pair() { curl -sS -i -X POST http://127.0.0.1:3000/api/pair -H "Host: $(hostname).local:3000" -H 'Content-Type: application/json' -d "{\"label\":\"$1\"}" | tee -a ~/auth-test-responses.txt; echo; }
  ```
- [ ] 1.5 Open `http://<pi-hostname>.local:3000` in browser A. Expected: "Connected to BabelPod server" and the normal controls. Don't open B yet.

**2. `authMode` `off` (the default)**

- [ ] 2.1 TXT record. On a Mac: `dns-sd -B _babelpod._tcp`, then `dns-sd -L "<display name>" _babelpod._tcp` (Ctrl-C each). On Linux: `avahi-browse -rt _babelpod._tcp`. Expected: the TXT record has `auth=off` (and `id=<16 hex digits>`).
- [ ] 2.2 In A, change the volume and toggle an output. Expected: it works with no pairing prompt.
- [ ] 2.3 In A, open **Settings** and find **Paired Devices**. Expected: "Authentication: off", a **Pair this browser** button, and an empty list.
- [ ] 2.4 Click **Pair this browser**. Expected: a "Pair this browser" screen with the name filled in (for example "Chrome on Mac"). Click **Pair**. Expected: the screen closes, the page reconnects, and Settings shows "✓ This browser is paired" with "<name> (this browser)" in the list. The journal shows `Paired client "<name>" (<id>)` and then `Socket <socket id> authenticated as paired client "<name>" (<id>)`.
- [ ] 2.5 In terminal 1: `pair "curl test"`. Expected: `HTTP/1.1 200 OK`, `Cache-Control: no-store`, `Set-Cookie: babelpod_token=…; Max-Age=315360000; Path=/; Expires=…; HttpOnly; SameSite=Strict`, and a body of `{"id":"<16 hex digits>","token":"<token>","label":"curl test"}`. A's list gains "curl test" without a reload. Copy this token for step 3a.
- [ ] 2.6 Rate limit (5 a minute across all senders). Wait 60 s after the last pairing, then: `for i in 1 2 3 4 5 6; do pair "rate limit $i" | grep -E '^HTTP|^Retry-After'; done`. Expected: five `HTTP/1.1 200 OK`, then `HTTP/1.1 429 Too Many Requests` with `Retry-After: <seconds, at most 60>`. The 429 body (in `~/auth-test-responses.txt`) is `{"error":"Too many pairing requests. Wait a minute, then try again."}`.
- [ ] 2.7 Wait 60 s before step 4. The limit still applies while the pairing window is open, so a pairing inside the same minute gets `429`.

**3. Turning authentication on**

There's no web UI toggle yet; it ships with the iOS app. Use 3a, or 3b if you have no computer with a checkout. Before you start, open browser B at `http://<pi-hostname>.local:3000` and don't pair it. Expected: B works, and its Paired Devices list doesn't mark any entry "(this browser)".

- [ ] 3a. **`setConfig` from a paired client.** On the computer with the checkout, in the repo directory, run the command below with `BABELPOD_TOKEN` set to the token from 2.5. It takes over the session, which A shows as "You are not controlling BabelPod", and sends `setConfig` `{ authMode: "required" }`:
  ```bash
  BABELPOD_URL=http://<pi-hostname>.local:3000 BABELPOD_TOKEN=<token from 2.5> AUTH_MODE=required node -e '
  const { io } = require("socket.io-client");
  const { BABELPOD_URL, BABELPOD_TOKEN, AUTH_MODE } = process.env;
  const socket = io(BABELPOD_URL, { auth: BABELPOD_TOKEN ? { token: BABELPOD_TOKEN } : {}, reconnection: false });
  socket.on("connect_error", (error) => { console.log("connect_error:", error.message); process.exit(1); });
  socket.on("serverError", ({ message }) => console.log("serverError:", message));
  socket.on("state", (state) => {
    const you = state.clients.find((client) => client.isYou);
    console.log(`connected: authMode ${state.config.authMode}, paired as ${you ? you.label : "(not paired)"}`);
    if (!AUTH_MODE) return socket.close();
    socket.emit("takeover");
    socket.emit("setConfig", { authMode: AUTH_MODE });
  });
  socket.on("config", (config) => { console.log(`authMode is now ${config.authMode}`); socket.close(); });
  '
  ```
  First run it without the `BABELPOD_TOKEN=…` part. Expected: `connected: authMode off, paired as (not paired)`, `serverError: Pair this device before changing authentication; not saved.` and `authMode is now off`. Then run it as shown. Expected: `connected: authMode off, paired as curl test`, then `authMode is now required`. The journal shows `[mdns] Advertising auth=required` and `Authentication turned on; disconnected 1 unpaired connection(s)`. The count is the unpaired connections open at the time: B, and any other unpaired tab. Without `AUTH_MODE` the command only connects and reports, which steps 5 and 6 use.
- [ ] 3b. **Config file.** On the Pi: `node -e 'const fs=require("fs"),f=process.argv[1],c=JSON.parse(fs.readFileSync(f,"utf8"));c.authMode=process.argv[2];fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$DATA_DIR/babelpod.config.json" required && grep '"authMode"' "$DATA_DIR/babelpod.config.json" && sudo systemctl restart babelpod`. Run it as the file's owner, which is the service user. Expected: `"authMode": "required",` and no `Invalid authMode` warning in the journal.
- [ ] 3.1 TXT record as in 2.1. Expected: `auth=required`. With 3a it updates in place. If a cached `auth=off` shows, run the browse again.
- [ ] 3.2 Browser B. Expected: "Disconnected from server. Attempting to reconnect...", then a full-screen "This AirSpin requires pairing." with a name field and **Pair**. The journal shows `Refused connection: missing or unknown client token`, at most once a minute.
- [ ] 3.3 Browser A. Expected: it stays connected with 3a, or reconnects by itself after the restart with 3b, and keeps working with no pairing screen. Settings shows "Authentication: required" and no **Pair this browser** button. If A shows "You are not controlling BabelPod" after 3a, click **Take Over Control**.

**4. Pairing in `required` mode**

- [ ] 4.1 In B, click **Pair**. Expected: "Pairing…", then "Press the button on your AirSpin". B repeats the request about every 2 s; DevTools → Network shows `POST /api/pair` answered `403`.
- [ ] 4.2 Within 2 minutes, on the Pi: `sudo systemctl kill --kill-whom=main -s USR2 babelpod`. Expected: the journal shows `Pairing window open for 2 minutes`, then within about 2 s `Paired client "<B's name>" (<id>)`, `Pairing window closed: a client paired` and `Socket … authenticated as paired client "<B's name>" (<id>)`. B's pairing screen closes and B works. A's list gains B.
- [ ] 4.3 Straight away, with the window just used: `pair "second in same window"`. Expected: `HTTP/1.1 403 Forbidden` with `{"error":"Pairing is closed. Press the button on your AirSpin, then try again."}`. One token per opening.
- [ ] 4.4 Expiry: `sudo systemctl kill --kill-whom=main -s USR2 babelpod` (journal: `Pairing window open for 2 minutes`), pair nothing, wait 2 min 10 s, then `pair "after expiry"`. Expected: `403` with the same body.
- [ ] 4.5 If B waits more than 2 minutes in 4.1 without a key press, it stops with "Pairing timed out. Try again." and a **Try Again** button. Optional.
- [ ] 4.6 **Audio keeps playing.** In A, select an input and at least one output, and play something you can hear (a local ALSA output runs `aplay`; AirPlay outputs run inside Node). On the Pi: `pgrep -a arecord; pgrep -a aplay`, then `sudo systemctl kill --kill-whom=main -s USR2 babelpod` (on systemd before 252, `--kill-who=main`; that version boundary comes from upstream systemd commit 4ccde410a3fc, not from the man pages), then `pgrep -a arecord; pgrep -a aplay` again. Expected: the journal shows `Pairing window open for 2 minutes`; both `pgrep` runs list the same processes with the same PIDs; you hear no gap; in the same shell as step 1.3 (it set `$TEST_START`), `journalctl -u babelpod --since "$TEST_START" -o cat | grep -E 'arecord exited|aplay exited|exiting for systemd restart'` prints nothing. Pair nothing; the window closes by itself after 2 minutes.

  Why `--kill-whom=main`: by default `systemctl kill` signals every process in the unit, not only Node. `arecord` and `aplay` keep the default action for `SIGUSR2`, which is to exit. Without the option, `arecord` exits, the server logs `arecord exited … signal: SIGUSR2` and `exiting for systemd restart`, and systemd restarts it, which also closes the pairing window just opened. An `aplay` output stops silently and stays selected. Don't run the old command as part of this script: it adds a `Scheduled restart job` that fails 7.2.

**5. Revoking a client**

- [ ] 5.1 In A (the session owner; use **Take Over Control** if needed), open Settings → Paired Devices and click **Remove** next to B. Expected: a confirm dialog, `Remove "<B's name>"? It will need to pair again.` Click OK.
- [ ] 5.2 Expected: the journal shows `Revoked paired client "<B's name>" (<id>)`. B is disconnected and shows "This AirSpin requires pairing." again. A's list no longer has B.
- [ ] 5.3 Reload B. Expected: still the pairing screen, because its old cookie is refused.
- [ ] 5.4 In A, remove "curl test". Expected: `Revoked paired client "curl test" (<id>)`. On the computer with the checkout, run the 3a command with that token and without `AUTH_MODE`. Expected: `connect_error: unauthorized`. Remove the "rate limit" entries too.

**6. Lockout recovery** (API.md § "Recovering from a lockout", README § Security)

Stop the service before editing either file. On shutdown the server writes any pending last-used update to `clients.json`, which can recreate a file you deleted while it ran.

- [ ] 6.1 **`authMode` off.** `sudo systemctl stop babelpod`, then the 3b `node -e` command with `off` in place of `required`, then `sudo systemctl start babelpod`. Expected: TXT `auth=off`. B, and any other unpaired browser, connects and works without pairing. A is still paired ("✓ This browser is paired").
- [ ] 6.2 Back to `required`: stop the service, run the 3b command with `required`, and start it again. Expected: TXT `auth=required`. A works and B gets the pairing screen.
- [ ] 6.3 **Delete `clients.json`.** `sudo systemctl stop babelpod && rm "$DATA_DIR/clients.json" && sudo systemctl start babelpod`. Expected: `authMode` stays `required`, because deleting the file only removes every client. Both A and B get "This AirSpin requires pairing.", and the 3a command with any old token prints `connect_error: unauthorized`.
- [ ] 6.4 **Pairing window.** In A, click **Pair**, then on the Pi run `sudo systemctl kill --kill-whom=main -s USR2 babelpod`. Expected: A pairs as in 4.2 and works, and its list holds only A.

**7. Logs**

- [ ] 7.1 Tokens never logged. On the Pi: `grep -o '"token":"[^"]*"' ~/auth-test-responses.txt | cut -d'"' -f4 | sort -u > ~/auth-test-tokens.txt; wc -l < ~/auth-test-tokens.txt`, which should match the number of `200` answers from `pair`. Then `journalctl -u babelpod --since "$TEST_START" -o cat | grep -c -F -f ~/auth-test-tokens.txt`. Expected: `0`. Also `journalctl -u babelpod --since "$TEST_START" -o cat | grep -c babelpod_token`. Expected: `0`.
- [ ] 7.2 No crashes or permission errors: `journalctl -u babelpod --since "$TEST_START" -o cat | grep -nE 'EPERM|EACCES|^\s+at |Uncaught|TypeError|ReferenceError|Could not save clients.json|Pairing failed'`. Expected: no output. Also `journalctl -u babelpod --since "$TEST_START" -o cat | grep -c 'Scheduled restart job'`. Expected: `0`, since every restart in this script is one you ran. If the Pi rebooted during the test, its clock may jump after boot; use `journalctl -u babelpod -b` instead of `--since`.
- [ ] 7.3 `clients.json` stores hashes, not tokens. `"$DATA_DIR/clients.json"` holds a `tokenHash` for each client and no `token`: `grep -c '"token"' "$DATA_DIR/clients.json"` prints `0`.

**8. Cleanup**

- [ ] 8.1 `sudo systemctl stop babelpod`. Restore the backups from 1.3 with `cp -p ~/babelpod.config.json.before-auth-test "$DATA_DIR/babelpod.config.json"` and, if one was saved, `cp -p ~/clients.json.before-auth-test "$DATA_DIR/clients.json"`; otherwise `rm -f "$DATA_DIR/clients.json"`. Then `sudo systemctl start babelpod`. Expected: TXT `auth=off`, and A and B both work without pairing.
- [ ] 8.2 Delete the token files: `rm -f ~/auth-test-responses.txt ~/auth-test-tokens.txt ~/*.before-auth-test`. In each browser, clear the site's cookies for `<pi-hostname>.local` (the `babelpod_token` cookie is `HttpOnly`, so do it in the browser's site settings).

### Speaker soak before the `v2.4.9-babelpod.6` tag (real receivers)

CI cannot show any of this: its AirPlay 2 test is handshake-only and its AirPlay 1 receiver is shairport-sync. Run it on a spare Pi. Do not run it on the owner's home Pi or speakers without the owner's go-ahead.

**Build under test:** node_airtunes2 commit `53f230c0e8b607afb83b6c3c2d82fde6b39b17f4` (branch `babelpod`), packed by [this run](https://github.com/benlachman/node_airtunes2/actions/runs/51165338252). That is the commit to tag. Record it with the results; if the fork changes afterwards, repeat the soak on the new commit. Nothing is released or tagged by this.

**Steps 1 and 2 have not been run end to end.** The install was tried in a scratch checkout on macOS, and CI installed the package on arm64 Debian, but nobody has downloaded this artifact or installed it on a Pi. If either step fails, stop and report it.

**1. Get the package**, on a computer signed in to `gh` with access to the fork. The download is available until **2027-03-22**:

```bash
gh api repos/benlachman/node_airtunes2/actions/artifacts/17590929634/zip > airtunes2-soak.zip
shasum -a 256 airtunes2-soak.zip   # 6a25dfe8b1561f4f6ce8badb02c0f723dbebf2d212b9f1c4c80b3256318ceb14
unzip airtunes2-soak.zip
shasum airtunes2-2.4.9-babelpod.6.tgz   # 133c5f89afb172ea5bc451c0fda24bd481f393d3
scp airtunes2-2.4.9-babelpod.6.tgz <spare-pi>:
```

After that date, run the fork's `prebuilt.yml` workflow again on the same commit (it needs a branch at that commit) and use the new run's artifact and checksums; they can differ.

**2. Install it** on the spare Pi, with Node 20 as on the owner's Pi, in a BabelPod checkout of current `master`. It must include "Close AirPlay sessions on shutdown" (`grep -c AIRPLAY_CLOSE_MILLISECONDS index.js` prints 2), or stopping BabelPod loses the counts below:

```bash
npm ci --omit=dev
npm install --no-save --omit=dev ~/airtunes2-2.4.9-babelpod.6.tgz
grep '"version"' node_modules/airtunes2/package.json   # 2.4.9-babelpod.6
node -e "require('airtunes2/build/Release/airtunes.node'); console.log('addon loads')"
sudo systemctl restart babelpod
```

If the addon does not load, npm skipped the package's install script (npm 11 does that by default): run `(cd node_modules/airtunes2 && node scripts/install.js)` and check again. `npm ci` later puts the pinned release back.

**Receivers:** a single HomePod, a HomePod stereo pair, two speakers at once, an Apple TV and shairport-sync. Record each one's model and software version.

**Log:** keep this open. The fork writes these lines straight to the console, so `LOG_LEVEL` does not hide them:

```bash
journalctl -u babelpod -f -o cat | grep -E "[Ee]vent ?(channel|socket)|Handshake reply|RTSP (cleanup )?error|port issues|UDP socket error|Receiver .* asked for|malformed packet|Refusing|sync packets|AirPlay (2|RAOP) session|receiver dropped"
```

**Stopping or restarting BabelPod** closes its AirPlay sessions first, for up to half a second, and each one still logs its `closed` and `asked for` lines. If either is missing after `Shutting down gracefully...`, record it. A crash still loses them.

- [ ] **Event channel (HomePods, Apple TV):** each session logs these lines:
  - `Event channel to <host>:<port> connected`
  - `Event channel to <host>:<port> answered its first request`, only if the speaker sent one.
  - `Event channel to <host>:<port> closed, requests answered: <count>` when the session ends. Write the count down. `0` means the speaker never asked, so that session says nothing about our answers; at least one session per receiver type should show more than 0.
  - Fail if any of these appear: `Event channel error from <host>:` (a frame could not be decrypted), `closed without connecting`, `Skipping the event channel for <host>:`, or `eventsocket.error <code>` while the speaker is still playing.
  - Also fail on `RTSP error from <host>: …`. Expect little detail in it: only one of five fixed messages (such as `could not decrypt response`), or just `Error`, `TypeError` or `RangeError`, because anything longer could contain text from the receiver.
- [ ] **Drop-outs (HomePods, Apple TV):** play for 60 minutes. During the hour change the volume several times, and add and remove a second speaker. There is no `AirPlay receiver dropped:` line and no "disconnected" message in the app. Watch the first two minutes on the Apple TV: a forum report (not confirmed by us) says it can send an event-channel request about a minute in and end the session about 30 s later if nobody answers.
- [ ] **Handshake answers (every receiver):** `Handshake reply from <host>: <REQUEST> got <code> (mode <n>): <action>` appears for each unsuccessful answer while connecting. Record every one. No line means every answer was a success. `ignored` is expected to be harmless: BabelPod's sessions use the fork's mode 0, which carries on after an odd answer to `SETPEERS` or `FLUSH`. `RECORD`, `SETPEERS` and `FLUSH` are sent once per connection (`SETPEERS` and `FLUSH` over AirPlay 2 only); to repeat them, deselect the speaker and select it again. Changing the volume or the input does not send them. Pass: every receiver that played before still plays.
- [ ] **Ports (every receiver):** no `Refusing <host>: the SETUP response had no valid audio port` and no `Not sending sync packets to <host>: the SETUP response had no valid control port`. If a speaker that played before is refused, that is a fail. If the second line appears, the speaker should still play: record it, and whether it stays in time with the others.
- [ ] **Same sender after a restart (HomePods, Apple TV):** with a speaker playing, run `sudo systemctl restart babelpod`, then select the speaker again (BabelPod does not reselect it). It plays without asking for permission again, and the Home app and the speaker show one AirSpin session, not a second or a stuck one. Do this once with the speaker still selected and once after deselecting it.
- [ ] **Free for another sender (HomePods, Apple TV):** deselect a playing speaker and play to it from an iPhone right away. Record how long until it plays, and whether the Home app still shows AirSpin on it. Do the same after `sudo systemctl stop babelpod`. There is no threshold: the fork ends these sessions with a message the speaker cannot read (see `BACKLOG.md`), and this shows whether speakers mind.
- [ ] **Connecting under load:** select every speaker at once, three times, deselecting all of them in between. Each one plays every time, and none of these appear: `port issues`, `Ending the session with <host>: UDP socket error <code>`, `RTSP cleanup error from <host>:`.
- [ ] **Resend requests (every receiver):** `Receiver <host> asked for <count> packets to be resent, in <requests> requests` appears when a session that played ends, also when the count is 0. Record both numbers and how long it played; there is no threshold yet. Nothing is resent today, and one request counts for at most 100 packets. The numbers decide the resend item in `BACKLOG.md`.
- [ ] **Malformed packets:** `Dropped a malformed packet on the <socket> socket: <count> bytes` or `<count> more malformed packets dropped` from a real speaker means the fork rejects something it should accept. Record the socket and size.
- [ ] **Refusals (HomePod or Apple TV):** in the Home app, under Speakers & TV Access, try each setting, then select the speaker. It is deselected each time, with this message:
  - "Only People Sharing This Home": `<Speaker> is set to 'Only People Sharing This Home', which AirSpin can't join. …` That text needs `acl=1` in the speaker's TXT record and a password-type refusal. If the speaker refuses with another code, the message is `<Speaker> refused the connection (code <n>).`; note the code.
  - "Require Password": `<Speaker> needs a code or password to accept AirPlay from AirSpin. …`
  - Set it back to "Anyone on the Same Network" and select it again: it plays.

## Automated Testing

These run in CI on every pull request (`.github/workflows/`):

- **`npm test`** (Jest, `ci.yml`): unit tests for every module in `lib/`, API tests that start the real server and drive every Socket.IO event and HTTP route (`tests/api.test.js`, `auth.test.js`, `pairing.test.js`, `clients.test.js` and others), and web UI tests that load `index.html` (`ui.test.js`, `uiPairing.test.js`). The same job runs `node -c index.js`, ESLint and the stale-lockfile check.
- **Streaming test** (`streaming.yml`): streams a stereo tone from the real server to a shairport-sync container and checks level, frequency, per-channel purity and gaps for AirPlay 1; AirPlay 2 is handshake-only. See `tests/streaming/run.js`.
- **Firmware image** (`image.yml`, only for changes under `image/`): builds the image, smoke-tests it, checks the hardened unit with `image/check-unit-security.sh`, and boots it under QEMU (`image/boot-test/`) before the artifact is uploaded.

Not covered by CI: real ALSA hardware, real AirPlay 2 receivers (HomePods, Apple TVs), the Matter plug, and a boot on a real Pi. Use the manual checklists above for those.

## Performance Testing

### Volume Slider
- Verify debouncing works: Move slider rapidly and check server logs
- Should only see volume updates every 100ms, not on every pixel movement

### Output Selection
- Rapidly toggle multiple checkboxes
- Should only see output updates every 150ms
- No race conditions should occur

### Memory Leaks
- Run server for extended period
- Check memory usage doesn't continuously grow
- Verify all processes are cleaned up when stopping

## Error Scenarios to Test

1. **Device Removed During Use**
   - Start audio playback to a USB device
   - Unplug the device
   - Verify error message appears, server doesn't crash

2. **Network Issues**
   - Start streaming to AirPlay device
   - Disconnect network
   - Verify error message appears, server doesn't crash

3. **Invalid Input Device**
   - Select an input device that doesn't exist
   - Verify error message appears

4. **Permission Issues**
   - Run without proper audio permissions
   - Verify appropriate error messages

5. **Multiple Rapid Changes**
   - Rapidly switch inputs
   - Rapidly toggle outputs
   - Rapidly change volume
   - Verify no crashes, clean state transitions

## Browser Compatibility

Test in:
- [ ] Chrome/Chromium
- [ ] Firefox
- [ ] Safari
- [ ] Mobile Safari (iOS)
- [ ] Chrome Mobile (Android)

## Expected Behavior

### Normal Operation
1. Server starts, binds to port 3000
2. mDNS advertises BabelPod service
3. mDNS discovers AirPlay devices
4. PCM devices are scanned every 10 seconds
5. Web UI connects via Socket.IO
6. First user gets control
7. User selects input and outputs
8. Audio streams in real-time
9. Volume changes propagate to all outputs

### Error Recovery
1. If a process fails, error is logged and emitted to UI
2. Other processes continue operating
3. User can try selecting the device again
4. Server remains running and responsive
