// 패드가 접속할 이 PC의 주소를 고른다
const os = require('node:os');
const dgram = require('node:dgram');

const VIRTUAL = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|tailscale|zerotier|vpn|tap|tun|loopback|bluetooth/i;

// 인터넷으로 나갈 때 쓰는 주소. UDP connect는 경로만 정하고 실제로 보내는 것은 없다
function defaultAddress() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (v) => { try { s.close(); } catch { /* 이미 닫힘 */ } resolve(v); };
    s.once('error', () => done(null));
    s.connect(53, '8.8.8.8', () => done(s.address().address));
  });
}

function rank(list, preferred) {
  const score = (a) => (a.virtual ? 10 : 0) + (a.address === preferred ? 0 : 1);
  return [...list].sort((a, b) => score(a) - score(b));
}

async function listAddresses(interfaces = os.networkInterfaces()) {
  const list = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      // 192.168.137.1은 윈도우 모바일 핫스팟이 쓰는 주소
      const hotspot = a.address === '192.168.137.1';
      list.push({ name: hotspot ? '모바일 핫스팟' : name, address: a.address, virtual: !hotspot && VIRTUAL.test(name) });
    }
  }
  return rank(list, await defaultAddress());
}

module.exports = { listAddresses, rank };
