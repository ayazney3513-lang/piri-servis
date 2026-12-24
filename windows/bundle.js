// Kurulum paketine girecek sunucu dosyalarını windows/bundle/server altına toplar.
// Önce server/ klasöründe "npm ci --omit=dev" çalıştırılmış olmalı (ws, pdfkit).
// Node: windows/resources/node/node.exe (GitHub iş akışı indirir).
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'bundle', 'server');
const SKIP = new Set(['data', 'kurulum', 'KURULUM-Windows.bat', 'OKU-BENI.txt', 'public']);

fs.rmSync(path.join(__dirname, 'bundle'), { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'server'))) {
  if (SKIP.has(f)) continue;
  fs.cpSync(path.join(root, 'server', f), path.join(out, f), { recursive: true });
}
fs.cpSync(path.join(root, 'app', 'www'), path.join(out, 'public'), { recursive: true });

const need = ['server.js', 'printer.js', 'fonts/DejaVuSans.ttf', 'node_modules/ws', 'node_modules/pdfkit', 'public/index.html', 'public/core.js', 'public/print.js'];
const missing = need.filter(f => !fs.existsSync(path.join(out, f)));
if (missing.length) { console.error('Eksik dosyalar: ' + missing.join(', ') + '\n(server klasöründe "npm ci --omit=dev" çalıştırdınız mı?)'); process.exit(1); }
const node = path.join(__dirname, 'resources', 'node', 'node.exe');
if (!fs.existsSync(node)) { console.error('resources/node/node.exe yok. Node 24 win-x64 zip dosyasındaki node.exe buraya konmalı.'); process.exit(1); }
console.log('Paket hazır: ' + out);
