# LAN Authentication Design

Status: **approved by the product owner on Dec 21 2026; not implemented.** Implementation order: the Origin and Host checks PR first, then tokens.

## Why

Today anyone who can reach port 3000 can control the box: switch inputs and outputs, change volume, pair or switch the turntable plug, reboot the host. That was fine for a hobby server on one person's network. It isn't for a product, for three reasons:

1. **Any web page can drive it.** A page on any site, open in a browser on the same Wi-Fi, can open a WebSocket to `ws://airspin-1a2b.local:3000` and send events. Browsers don't apply the same-origin policy to WebSocket connections; the server has to check `Origin` itself. This is cross-site WebSocket hijacking, and today it works against BabelPod.
2. **DNS rebinding.** A hostile site can point its own hostname at the box's LAN address and then talk to it as a same-origin page, which defeats an `Origin` check unless the server also checks `Host`.
3. **Shared networks.** Guests, roommates, and other devices on the network get full control, including rebooting the box and powering the turntable.

## Threat model

| In scope | Out of scope (for now) |
|---|---|
| Web pages from other sites, in browsers on the LAN | An attacker who can read LAN traffic (no TLS yet, see [Later: TLS](#later-tls)) |
| DNS rebinding | Physical access to the box (they can factory-reset it anyway) |
| Other people and devices on the LAN without a token | Compromised phones that already hold a token |

## Design

### 1. Origin and Host checks (ships first, no client changes)

On every HTTP request and Socket.IO handshake (`allowRequest` in the Socket.IO server options):

- **`Host`** must be one of: an IP literal, `localhost`, any name ending in `.local`, or a name listed in config `allowedHosts`. Anything else gets `403`, with a body listing what's accepted. This defeats DNS rebinding: a rebinding attacker's `Host` is always their own domain, never a `.local` name. While the box is in setup mode, the captive portal answers for every name (`captive.apple.com` and others), so the check is off during setup.
- **`Origin`**, when present, must match the request's own `Host` (same scheme, host and port). A missing `Origin` is allowed. Native apps such as the iOS app don't send one, and browsers leave it out of same-origin GET requests and page loads. Browsers always send it on cross-origin requests and on every WebSocket handshake, which is the attack being blocked. A mismatch is rejected.

This blocks cross-site WebSocket hijacking on its own, needs no client change, and doesn't affect the web UI (same origin) or the iOS app (no `Origin`). It should ship as its own PR before the token work.

### 2. Client tokens

- **Per-client tokens, issued by the unit.** Each paired client (a phone, a browser) gets its own random 256-bit token. The box stores only a SHA-256 hash of each, with a label (`"Ben's iPhone"`), its creation time and its last-used time, in the data directory (`BABELPOD_DATA_DIR`) as `clients.json`, written atomically.
  - Per-client rather than one per-unit token, so the owner can revoke one lost phone without re-pairing every other client. (Decided.)
- **Socket.IO:** the client sends the token in the handshake `auth` payload (`io(url, { auth: { token } })`; the Swift client's `connect(withPayload:)`). A connection without a valid token is refused with `connect_error` and message `unauthorized`. Hashes are compared in constant time.
- **HTTP API (`/api/*`, future):** `Authorization: Bearer <token>`.
- **Web UI:** after pairing, the token is kept in an `HttpOnly`, `SameSite=Strict` cookie, and the server accepts that cookie at the Socket.IO handshake. The page's JavaScript never sees the token.
- **Revocation:** a new `revokeClient` event and a list of clients in settings (iOS and web, for feature parity). Factory reset clears all clients.

### 3. How a client gets a token

**During first-boot setup (iOS app).** The iOS app provisions Wi-Fi over the SoftAP captive portal (see `docs/firmware-image.md`). The provisioning API's final step returns the first client token to the app. Only someone who joined the `AirSpin-XXXX` network during setup can get it. The setup network is WPA2 with a per-unit password printed on the box's label, next to a Wi-Fi QR code, so only someone holding the box can join it (see `docs/firmware-image.md`).

**Adding a client later: pairing window.** A short press of the box's button (the same GPIO button whose long hold does factory reset) opens a 2-minute pairing window, shown by the status LED. While it's open:

- `POST /api/pair` with `{ "label": "..." }` returns a new token. Outside the window it returns `403`.
- The web UI shows "Press the button on your AirSpin" with the request pending, and picks up the token once it's pressed.
- One token per request, and requests are rate-limited (5 a minute).

**After launch: approve from an already-paired client.** The new client's pairing request shows up in the paired iOS app, which approves it. Useful when the box is out of reach. Launch ships with the button only. (Decided.)

### 4. Backward compatibility and rollout

A config setting `authMode`:

| `authMode` | Behavior | Default for |
|---|---|---|
| `off` | Today's behavior plus the Origin and Host checks | Existing installs and `node index.js` during development |
| `required` | Token required for every connection | Firmware images (set at image build) |

- New firmware images start in `required`. Existing BabelPod installs keep `off` until the owner turns it on in settings. Turning it on first pairs the client that's turning it on, so nobody locks themselves out.
- **Capability by presence**, as with the rest of the API: the mDNS TXT record gains `auth=required` or `auth=off`, so the iOS app knows to pair before connecting. Older iOS app versions without pairing can't connect to a `required` box; that's acceptable because the shipping app will have pairing from its first release.
- The unauthenticated surface in `required` mode is: `GET /` (the web UI shell, with no state in it), `POST /api/pair`, and the provisioning API while in SoftAP mode. Nothing else.

### 5. What changes in the API

Additions only, documented in `API.md` when implemented:

- Handshake `auth.token`; `connect_error` `unauthorized`.
- `state.clients` (present only to authenticated clients when `authMode` is `required`): `[{ id, label, createdAt, lastUsedAt, isYou }]`.
- `revokeClient` `{ id }` (session owner only).
- `setConfig` accepts `authMode`.
- HTTP: `POST /api/pair`.

## Later: TLS

Tokens travel in clear text on the LAN, so anyone who can capture traffic on the network can steal one. A follow-up could serve TLS with a self-signed certificate generated per unit at first boot, with the iOS app pinning its fingerprint during provisioning. Browsers would show a certificate warning for the web UI, which is why it isn't in the first version.

## Decisions (Dec 21 2026)

1. Per-client tokens.
2. Pairing with the box's button only for launch; approval from a paired phone comes after launch.
3. The setup network is WPA2 with a per-unit password printed on the label, with a Wi-Fi QR code.
4. The Origin and Host checks ship first, as their own PR.
