// Local proxy relay: Chromium -> 127.0.0.1:18080 (no auth) -> sandbox proxies.
// Tailnet destinations (100.64.0.0/10) go via the :3130 tunnel proxy port,
// everything else via the :3128 egress proxy port. Auth comes from env.
const net = require('net');

const proxyEnv = process.env.https_proxy || process.env.HTTPS_PROXY || '';
const u = new URL(proxyEnv);
const UP_HOST = u.hostname;
const AUTH = 'Basic ' + Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64');
const PORT = 18080;

function upstreamPort(host) {
  const m = String(host).match(/^100\.(\d+)\./);
  if (m && Number(m[1]) >= 64 && Number(m[1]) <= 127) return 3130;
  return Number(u.port || 3128);
}

const server = net.createServer((client) => {
  let buf = Buffer.alloc(0);
  const onData = (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const idx = buf.indexOf('\r\n\r\n');
    if (idx === -1) return;
    client.removeListener('data', onData);
    const head = buf.slice(0, idx).toString('latin1');
    const rest = buf.slice(idx + 4);
    const firstLine = head.split('\r\n')[0];
    const cm = firstLine.match(/^CONNECT\s+(\S+)\s+HTTP/i);
    let destHost = '';
    if (cm) destHost = cm[1].split(':')[0];
    else {
      const um = firstLine.match(/^\S+\s+https?:\/\/([^/:]+)/i);
      if (um) destHost = um[1];
    }
    const upPort = upstreamPort(destHost);
    const up = net.connect(upPort, UP_HOST, () => {
      if (cm) {
        up.write(`CONNECT ${cm[1]} HTTP/1.1\r\nHost: ${cm[1]}\r\nProxy-Authorization: ${AUTH}\r\nProxy-Connection: Keep-Alive\r\n\r\n`);
      } else {
        const lines = head.split('\r\n');
        lines.splice(1, 0, `Proxy-Authorization: ${AUTH}`);
        up.write(lines.join('\r\n') + '\r\n\r\n');
        if (rest.length) up.write(rest);
        up.pipe(client); client.pipe(up);
      }
    });
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
    if (cm) {
      let ubuf = Buffer.alloc(0);
      const onUp = (c2) => {
        ubuf = Buffer.concat([ubuf, c2]);
        const j = ubuf.indexOf('\r\n\r\n');
        if (j === -1) return;
        up.removeListener('data', onUp);
        const statusLine = ubuf.slice(0, j).toString('latin1').split('\r\n')[0];
        if (/ 200 /.test(statusLine)) {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          const leftover = ubuf.slice(j + 4);
          if (leftover.length) client.write(leftover);
          if (rest.length) up.write(rest);
          up.pipe(client); client.pipe(up);
        } else {
          client.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          client.destroy(); up.destroy();
        }
      };
      up.on('data', onUp);
    }
  };
  client.on('data', onData);
  client.on('error', () => {});
});
server.listen(PORT, '127.0.0.1', () => console.log(`relay listening on 127.0.0.1:${PORT}`));
