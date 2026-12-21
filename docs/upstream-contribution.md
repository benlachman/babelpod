# Possible upstream contributions (afaden/babelpod)

Status 2026-12-21. Nothing here has been sent upstream. `afaden/babelpod` is read-only for us; only Ben can approve contact with it.

## Upstream at a glance

- Default branch `master`, head `12d0605` (2023-06-17, Andrew Faden). 20 commits in total; the last two years of history are all before mid-2023.
- Our `master` contains upstream's whole history (merge base is upstream's head). Upstream has 0 commits we lack; we have 118 it lacks, 97 files changed, about +27,300/-350 lines. Upstream is `index.js` (271 lines), `index.html` (146), `package.json`, README and LICENSE.md (MIT, same as ours).
- No tests, no CI, no lockfile, no CONTRIBUTING file (GitHub's community profile lists none; the README "Contributing" heading is empty).
- Dependencies: `airtunes2` pinned to ciderapp/node_airtunes2 `a8df031` by git URL, `express ^4.17.1`, `mdns-js ^1.0.3`, `socket.io ^2.2.0`. No Node version stated. A fresh install resolves 17 `npm audit` findings (1 critical).
- Activity: 22 open issues, 1 open PR (#31 by DerDaku, 2023-11-13, no maintainer comment in 2+ years). The owner last replied to issues in 2023; issues are answered by community members. A PR would likely sit unreviewed. Merge is unlikely; the value is mostly a public record and help to other users.
- Two PRs from our account exist on afaden and are closed: #33 (opened and closed 2026-05-13) and #34 (opened and closed 2026-12-21; opened by mistake). Nothing is pending there.

## Candidate changes

Cherry-picking onto upstream's head was tried for every item in (a) and (b) (`git cherry-pick --no-commit` on a scratch branch from upstream/master). **All conflict**: our commits build on rewrites of `index.js` (dnssd2, `lib/`, v1 API, `duplicator`), so none apply as they are. Anything we send must be written fresh against upstream's 271 lines. Two such changes are prepared (below).

### (a) General and self-contained

| Change (our PRs) | Upstream bug? | Cherry-pick | Size | Fork needed? |
|---|---|---|---|---|
| aplay/arecord failure handling: spawn `error` handlers, arecord exit, `{end: false}` pipes (#3, #14, #98, #96) | Yes, confirmed in upstream (see `upstream/claude_local_child-process-failures`) | conflicts | 15 lines when rewritten for upstream | No |
| Dependency security updates (#38) | Yes: 17 audit findings on a fresh install | conflicts (package.json) | ~25 lines | No for express/socket.io; socket.io 2 to 4 would break the bundled client |
| Atomic config writes (#45) | No: upstream stores no config | n/a | n/a | No |
| Tracked lockfile and `npm ci` (#53, #55) | Reproducibility only | conflicts | 7,900 lines of lockfile, includes our fork tarball | Lockfile would pin our fork unless regenerated |
| Tests (#15, #16, #99) | No bug, but upstream has none | conflicts | thousands of lines, tied to our API | No, but would need a test harness upstream has not asked for |
| mDNS/discovery fixes: watchdog (#33), IPv4 preference (#39), restart on new address (#64) | Partly: mdns-js update handling differs; the watchdog is for dnssd2 | conflicts | 300 to 800 lines | Built on `dnssd2`, not upstream's `mdns-js` |
| Duplicate AirPlay outputs (#29) | No: upstream already dedupes by id | n/a | n/a | No |
| ToVoid stall (fixed incidentally in our rewrite) | Yes (see `upstream/claude_local_none-output-discards-audio`) | n/a | 1 line | No |

### (b) Useful but entangled with our features

- AirPlay 2 path for HomePod/Apple TV (#31): needs the `features` bit 48 check from the TXT record and `airplay2: true`. Upstream's airtunes2 supports `airplay2`, but upstream's mdns-js records would need parsing. Bigger than a drive-by PR.
- Many-HomePod crash (#35), pairing-failure surfacing (#61), volume once ready (#63): written against our fork's behaviour and our `lib/airplay*`.
- Software input gain and level meter (#48), autoconnect (#14), per-output volume (#23, #24, #25): features on our v1 API.
- Turntable power and auto-off (#18 to #26, #47): Matter plug feature.

### (c) AirSpin-specific, not for upstream

Pairing and authentication (#77 to #83, #92 to #97), unit id and default names (#43, #90), firmware image, RAUC and QEMU boot test (#52, #54, #66, #70, #76), Host/Origin checks (#50), branding, CLAUDE.md, CI and agent workflow (#44 and the `CLAUDE.md` updates), design docs, our airtunes2 fork and its release tarball (#32, #36, #37).

## Recommended first pull requests

Both are independent, written against upstream's code, and verified with a fake `arecord`/`aplay` on `PATH` and a socket.io client (upstream has no tests, so no test files were added; adding a test framework would be a bigger ask than the fix).

1. `upstream/claude_local_child-process-failures` (e65740d). Recommended first.
2. `upstream/claude_local_none-output-discards-audio` (d06f842). Tiny; low impact on its own.

### Draft PR 1

**Title:** Keep the server and output running when arecord or aplay fails

**Description:**

Two failures when arecord or aplay stop working are not handled today.

1. If the program cannot be started (for example `alsa-utils` is not installed), the child process emits `error` with no listener and Node exits on the uncaught exception. Selecting an input takes the whole server down.
2. If arecord exits by itself (a USB sound card is unplugged, the device is busy), `pipe()` ends the output stream. aplay exits and AirPlay streams stop. Choosing another input afterwards writes into an ended stream, so nothing is heard until the output is selected again.

This adds `error` handlers for arecord and aplay, logs arecord's exit, and pipes with `{end: false}`.

How I checked it: no tests exist, so I used a fake `arecord` on `PATH` that dies after a moment and a fake `aplay` that appends stdin to a file, driven by a socket.io client. Before: after the first input dies and a second is chosen, no audio reaches aplay. After: it does. With `arecord` missing, the server exited with `spawn arecord ENOENT` before and stays up and logs the error after. `node -c index.js` passes.

### Draft PR 2

**Title:** Let the None output consume audio instead of stalling the input

**Description:**

`ToVoid._write` never calls its callback, so the first write never completes. When the output is None and an input is selected, `pipe()` pauses the input once the stream buffer is full and arecord blocks on a full stdout pipe, then overruns its capture buffer. This calls the callback so the audio is dropped as intended.

How I checked it: with a fake `arecord` that writes 5 MB and then records that it finished, the write never finished before this change and does after. `node -c index.js` passes.
