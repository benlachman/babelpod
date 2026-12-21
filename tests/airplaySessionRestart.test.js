const {
  applyAirplayAnnouncement,
  settleAirplayHosts,
  buildUnifiedOutputs,
  isLinkLocalIpv6Address,
} = require('../lib/devices');
const { airplayOutputsToRestart } = require('../lib/airplaySessionRestart');

const LINK_LOCAL = 'fe80::6245:bdff:feb1:835f';
const IPV4 = '10.0.0.5';
const announcement = (addresses) => ({
  fullname: 'Kitchen._airplay._tcp.local',
  addresses,
  port: 7000,
  txt: { deviceid: 'AA:BB:CC:DD:EE:FF' },
});

// What index.js does with an announcement: apply it, then decide what to restart.
function announce(devicesBefore, addresses, { active = [], ready = [], selected = ['air:Kitchen'] } = {}) {
  const { devices } = applyAirplayAnnouncement(devicesBefore, announcement(addresses), active);
  return {
    devices,
    restart: airplayOutputsToRestart({
      devicesBefore,
      devicesAfter: devices,
      unifiedOutputs: buildUnifiedOutputs([], devices),
      selectedOutputIds: selected,
      readyDeviceKeys: new Set(ready),
    }),
  };
}

const knownOnLinkLocal = () => applyAirplayAnnouncement([], announcement([LINK_LOCAL])).devices;

describe('isLinkLocalIpv6Address', () => {
  test('is true only for fe80::/10', () => {
    expect(isLinkLocalIpv6Address(LINK_LOCAL)).toBe(true);
    expect(isLinkLocalIpv6Address('FEBF::1')).toBe(true);
    expect(isLinkLocalIpv6Address(IPV4)).toBe(false);
    expect(isLinkLocalIpv6Address('169.254.1.2')).toBe(false);
    expect(isLinkLocalIpv6Address('fec0::1')).toBe(false);
    expect(isLinkLocalIpv6Address(undefined)).toBe(false);
  });
});

describe('airplayOutputsToRestart (#59)', () => {
  test('restarts a selected output whose session was never started on the link-local address', () => {
    const { restart } = announce(knownOnLinkLocal(), [LINK_LOCAL, IPV4]);
    expect(restart).toEqual(['air:Kitchen']);
  });

  test('restarts one whose session on the old address dropped', () => {
    // dropped: no longer active, and no longer ready
    const { restart } = announce(knownOnLinkLocal(), [IPV4], { active: [], ready: [] });
    expect(restart).toEqual(['air:Kitchen']);
  });

  test('restarts one still connecting on the old address, whose better address is held back', () => {
    const before = knownOnLinkLocal();
    const { devices, restart } = announce(before, [LINK_LOCAL, IPV4], { active: [`${LINK_LOCAL}:7000`] });
    expect(devices[0]).toMatchObject({ host: LINK_LOCAL, pendingHost: IPV4 });
    expect(restart).toEqual(['air:Kitchen']);
  });

  test('restarts when a pending address settles after the session dropped', () => {
    const before = [{ ...knownOnLinkLocal()[0], pendingHost: IPV4 }];
    const devicesAfter = settleAirplayHosts(before, []);
    expect(devicesAfter[0].host).toBe(IPV4);
    expect(airplayOutputsToRestart({
      devicesBefore: before,
      devicesAfter,
      unifiedOutputs: buildUnifiedOutputs([], devicesAfter),
      selectedOutputIds: ['air:Kitchen'],
      readyDeviceKeys: new Set(),
    })).toEqual(['air:Kitchen']);
  });

  test('leaves a session that is ready alone: the new address waits until it stops', () => {
    const { restart } = announce(knownOnLinkLocal(), [LINK_LOCAL, IPV4], {
      active: [`${LINK_LOCAL}:7000`], ready: [`${LINK_LOCAL}:7000`],
    });
    expect(restart).toEqual([]);
  });

  test('ignores outputs that are not selected', () => {
    expect(announce(knownOnLinkLocal(), [IPV4], { selected: [] }).restart).toEqual([]);
    expect(announce(knownOnLinkLocal(), [IPV4], { selected: ['air:Other'] }).restart).toEqual([]);
  });

  test('ignores a repeat announcement that changes nothing, or a new receiver', () => {
    const onIpv4 = applyAirplayAnnouncement([], announcement([IPV4])).devices;
    expect(announce(onIpv4, [IPV4]).restart).toEqual([]);
    expect(announce(onIpv4, [IPV4, LINK_LOCAL]).restart).toEqual([]); // worse address never displaces it
    expect(announce([], [IPV4]).restart).toEqual([]);
  });

  test('restarts a stereo pair once, not once per speaker', () => {
    const pairAnnouncement = (name, address) => ({
      fullname: `${name}._airplay._tcp.local`, addresses: [address], port: 7000, txt: { gpn: 'Pair', deviceid: name },
    });
    let devices = [];
    ['Left', 'Right'].forEach((name, index) => {
      devices = applyAirplayAnnouncement(devices, pairAnnouncement(name, `fe80::${index + 1}`)).devices;
    });
    const devicesBefore = devices;
    ['Left', 'Right'].forEach((name, index) => {
      devices = applyAirplayAnnouncement(devices, pairAnnouncement(name, `10.0.0.${index + 1}`)).devices;
    });
    expect(airplayOutputsToRestart({
      devicesBefore,
      devicesAfter: devices,
      unifiedOutputs: buildUnifiedOutputs([], devices),
      selectedOutputIds: ['airpair:Pair'],
      readyDeviceKeys: new Set(),
    })).toEqual(['airpair:Pair']);
  });
});
