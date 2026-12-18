import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const brand = '#12594e';
const manifest = JSON.stringify({
  id: '/', name: 'Travel Planner', short_name: 'Travel Planner',
  start_url: '/', scope: '/', display: 'standalone',
  background_color: '#f8f7f1', theme_color: brand,
  icons: [[192, 'any'], [512, 'any'], [512, 'maskable']].map(([size, purpose]) => ({
    src: '/app-' + size + '.png', type: 'image/png', sizes: size + 'x' + size, purpose,
  })),
});

// The app can be installed before login. Never put a trip fragment, a
// selected account, a session or invitation details in these resources.
const head = [
  '<meta name="theme-color" content="' + brand + '">',
  '<link rel="manifest" href="/app.webmanifest">',
  '<link rel="apple-touch-icon" href="/app-180.png">',
  '<script defer src="/install.js"></script>',
].join('\n  ');

export function installPage(html) {
  return String(html).replace('</head>', head + '\n</head>');
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
  return out;
}

// Render the route mark from src/ui/icon.svg on a solid background.
// Keep foreground pixels inside the central 80% circle so the 512 px
// icon also works under Android launcher masks.
function icon(size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = 1 + 3 * size;
  const rows = Buffer.alloc(stride * size);
  for (let j = 0; j < size; j++) {
    const y = (j + 0.5) * 40 / size;
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * 40 / size;
      const route = (x >= 11 && x <= 23 && Math.abs(y - 28) <= 1.2)
        || (x >= 17 && x <= 29 && Math.abs(y - 12) <= 1.2)
        || (x >= 17 && x <= 23 && Math.abs(y - 20) <= 1.2)
        || (x >= 23 && Math.abs(Math.hypot(x - 23, y - 24) - 4) <= 1.2)
        || (x <= 17 && Math.abs(Math.hypot(x - 17, y - 16) - 4) <= 1.2);
      const color = Math.hypot(x - 29, y - 12) <= 3.4 ? 0xffbc6f
        : route || Math.hypot(x - 11, y - 28) <= 3.4 ? 0xffffff : 0x12594e;
      rows.writeUIntBE(color, j * stride + 1 + i * 3, 3);
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const icons = new Map();
export function installAsset(path, res) {
  let type, content;
  const match = /^\/app-(180|192|512)\.png$/.exec(path);
  if (match) {
    if (!icons.has(path)) icons.set(path, icon(Number(match[1])));
    type = 'image/png';
    content = icons.get(path);
  } else if (path === '/app.webmanifest') {
    type = 'application/manifest+json';
    content = manifest;
  } else if (path === '/install.js' || path === '/install-worker.js') {
    const file = path === '/install.js' ? './install-client.mjs' : './install-worker.mjs';
    type = 'text/javascript; charset=utf-8';
    content = readFileSync(new URL(file, import.meta.url));
    if (path === '/install-worker.js') res.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'");
  } else return false;
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Type', type);
  res.end(content);
  return true;
}
