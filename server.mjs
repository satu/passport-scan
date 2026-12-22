// One-off passport collector. Serves two pages, keeps what it receives in memory only, opens a
// temporary Cloudflare tunnel, and forgets everything when it stops.
import http from 'node:http';
import { Resolver } from 'node:dns/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const NAME = process.env.NAME || 'your friend'; // whose name your friends see
const HOURS = Math.min(Number(process.env.HOURS ?? 48), 500); // switches itself off after this long

// Letters and digits only, so chat apps don't mangle the links
const secret = bytes => randomBytes(bytes).toString('hex');
const SCAN = `/scan/${secret(12)}`; // can only send
const RESULTS = `/results/${secret(12)}`; // can only read and delete
const KEY = secret(16); // sits after the # of both links, which browsers never send, so Cloudflare can't read the details
const offAt = Date.now() + HOURS * 3600e3;
let entries = [];

// --- Files, read once and compressed once -----------------------------------------------------
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const escape = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const files = new Map();
for (const file of readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile())) {
  const full = path.join(file.parentPath ?? file.path, file.name), type = TYPES[path.extname(file.name)] ?? 'application/octet-stream';
  let body = readFileSync(full);
  if (type.startsWith('text/html')) body = Buffer.from(body.toString().replaceAll('{{NAME}}', escape(NAME)).replaceAll('{{Name}}', escape(NAME[0].toUpperCase() + NAME.slice(1))));
  files.set(`/app/${path.relative(dir, full).split(path.sep).join('/')}`, { type, body, gzip: gzipSync(body) });
}

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; media-src blob: mediastream:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

// A phone that drops out halfway through sending must not take the program down
const server = http.createServer((req, res) => handle(req, res).catch(() => res.destroy()));
async function handle(req, res) {
  const send = (status, body = '', headers = {}) => { res.writeHead(status, { ...HEADERS, 'Cache-Control': 'no-store', ...headers }); res.end(body); };
  const file = (name, cache) => {
    const f = files.get(name), zip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    send(200, zip ? f.gzip : f.body, { 'Content-Type': f.type, Vary: 'Accept-Encoding', ...(zip && { 'Content-Encoding': 'gzip' }), ...(cache && { 'Cache-Control': 'public, max-age=3600' }) });
  };
  const route = `${req.method} ${req.url.split('?')[0]}`;

  if (route === `GET ${SCAN}`) return file('/app/scan.html');
  if (route === `GET ${RESULTS}`) return file('/app/results.html');
  if (route === `GET ${RESULTS}/entries`) return send(200, JSON.stringify({ entries, friend: SCAN, offAt }), { 'Content-Type': 'application/json' });
  if (route === `POST ${RESULTS}/off`) { entries = []; send(204); return setTimeout(stop, 300, 'Deleted everything and switched off.'); }

  if (route === `POST ${SCAN}`) {
    let body = '';
    for await (const chunk of req) if ((body += chunk).length > 4000) return send(413);
    if (!/^[\w-]{40,}$/.test(body)) return send(400); // only sealed details, never readable ones
    if (entries.length >= 20) return send(429);
    entries.push({ at: Date.now(), sealed: body });
    console.log(`  ${new Date().toLocaleTimeString()}  Received a passport (${entries.length} so far)`);
    return send(204);
  }

  if (req.method === 'GET' && files.has(req.url) && !req.url.endsWith('.html')) return file(req.url, true);
  send(404, 'Not found');
}

// --- Tunnel ------------------------------------------------------------------------------------
let tunnel, stopping = false;
function stop(message) {
  if (stopping) return;
  stopping = true;
  entries = [];
  if (message) console.log(`\n  ${message}\n`);
  tunnel?.kill();
  process.exit(0);
}
process.on('SIGINT', () => stop('Switched off. Nothing was kept.'));
process.on('SIGTERM', () => stop('Switched off. Nothing was kept.'));
setTimeout(stop, HOURS * 3600e3, `Switched off after ${HOURS} hours. Nothing was kept.`);

function announce(origin) {
  console.log(`
  Ready. Open this one yourself, on your phone or computer. It shows the results:

    ${origin}${RESULTS}#${KEY}

  Send this one to your friends (the page above has a Share button for it):

    ${origin}${SCAN}#${KEY}

  Everything is wiped when you press "Delete everything" there, when you press Ctrl+C here,
  or after ${HOURS} hours. Restarting makes new links.
`);
}

// Cloudflare can take minutes to publish a new address, and a phone that looks it up too early
// remembers for a while that it doesn't exist. So the links are only shown once it does.
async function published(host) {
  const resolver = new Resolver({ timeout: 5000, tries: 2 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']); // not this machine's own, which would remember the miss
  for (let n = 0; !stopping; n++) {
    try { await resolver.resolve4(host); return; } catch (error) {
      if (error.code !== 'ENOTFOUND' && error.code !== 'ENODATA') {
        console.log('\n  Could not check whether the address is published yet. If the links don\'t open, wait a few minutes.');
        return;
      }
    }
    if (n === 2) console.log('\n  Connected. Waiting for Cloudflare to publish the address, which can take 20 minutes or more.\n  Leave this running: starting again gets a new address and a new wait.');
    await new Promise(done => setTimeout(done, 5000));
  }
}

function openTunnel(port) {
  console.log('\n  Opening a temporary Cloudflare tunnel...');
  // An empty config, because one left over from another tunnel would take the place of these settings
  tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--config', os.devNull, '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '', origin = '', ready = false;
  tunnel.stderr.setEncoding('utf8').on('data', text => {
    log = (log + text).slice(-6000);
    origin ||= log.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? '';
    if (origin && !ready && log.includes('Registered tunnel connection')) { ready = true; published(new URL(origin).hostname).then(() => { if (!stopping) announce(origin); }); }
  });
  const said = () => log.trim().split('\n').slice(-8).map(l => `    ${l.slice(0, 200)}`).join('\n');
  setTimeout(() => { if (!ready) console.error(`\n  Still not connected. cloudflared says:\n\n${said()}\n`); }, 25_000).unref();
  tunnel.on('error', () => {
    console.error('\n  cloudflared is not installed. Either run this with Docker (see README.md) or install it from\n  https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/\n');
    process.exit(1);
  });
  tunnel.on('exit', code => {
    if (stopping) return;
    console.error(`\n  The tunnel closed (code ${code}). cloudflared said:\n\n${said()}\n`);
    process.exit(1);
  });
}

// Reachable only from this machine and through the tunnel, on whichever port is free
server.listen(Number(process.env.PORT ?? 0), '127.0.0.1', () => {
  const { port } = server.address();
  if (process.env.TUNNEL === '0') announce(`http://localhost:${port}`); else openTunnel(port);
});
