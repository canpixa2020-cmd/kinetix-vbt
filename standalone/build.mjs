// Genera standalone/index.html (archivo único) y la carpeta site/ que se publica (index.html + modo sin conexión).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const js = (file) =>
  execFileSync('npx', ['esbuild', file, '--format=esm', '--target=es2019', '--log-level=warning'], { encoding: 'utf8' })
    .replace(/^export\s*\{[\s\S]*?\};?\s*$/m, '')
    .replace(/^import .*$/gm, '');

const tpl = readFileSync('standalone/template.html', 'utf8');
const out = tpl.replace('/*__ENGINE__*/', () => js('src/engine/kinetix-vbt-engine.ts')).replace('/*__SIM__*/', () => js('src/sim/barSimulator.ts')).replace('/*__TRACKER__*/', () => js('src/engine/plateTracker.ts'));
if (/export\s*\{|__ENGINE__|__SIM__|__TRACKER__/.test(out)) throw new Error('Build incompleto');
writeFileSync('standalone/index.html', out);

rmSync('site', { recursive: true, force: true });
mkdirSync('site');
writeFileSync('site/index.html', out);
for (const f of ['sw.js', 'manifest.webmanifest']) copyFileSync(`standalone/${f}`, `site/${f}`);
for (const s of [180, 192, 512]) copyFileSync(`public/icon-${s}.png`, `site/icon-${s}.png`);
console.log('standalone/index.html y site/ generados', (out.length / 1024).toFixed(1), 'KB');
