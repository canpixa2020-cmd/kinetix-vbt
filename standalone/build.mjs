// Genera standalone/index.html (archivo único) insertando el motor y el simulador probados.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const js = (file) =>
  execFileSync('npx', ['esbuild', file, '--format=esm', '--target=es2019', '--log-level=warning'], { encoding: 'utf8' })
    .replace(/^export\s*\{[\s\S]*?\};?\s*$/m, '')
    .replace(/^import .*$/gm, '');

const tpl = readFileSync('standalone/template.html', 'utf8');
const out = tpl.replace('/*__ENGINE__*/', () => js('src/engine/kinetix-vbt-engine.ts')).replace('/*__SIM__*/', () => js('src/sim/barSimulator.ts'));
if (/export\s*\{|__ENGINE__|__SIM__/.test(out)) throw new Error('Build incompleto');
writeFileSync('standalone/index.html', out);
console.log('standalone/index.html', (out.length / 1024).toFixed(1), 'KB');
