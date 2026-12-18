#!/usr/bin/env node
// Genera un enllaç d'importació per a KinetiX Nutrició a partir d'un JSON de resultat (estructura del prompt).
// Ús: node scripts/enllac-apat.mjs resultat.json [HH:MM] [url_base]
// L'app valida el JSON i recalcula tots els números amb el perfil, sessions i diari del dispositiu.
import { readFileSync } from 'node:fs';

const [fitxer, hora, base = 'https://canpixa2020-cmd.github.io/kinetix-vbt/nutricio/'] = process.argv.slice(2);
if (!fitxer) {
  console.error('Ús: node scripts/enllac-apat.mjs resultat.json [HH:MM] [url_base]');
  process.exit(1);
}
if (hora && !/^\d{2}:\d{2}$/.test(hora)) {
  console.error("L'hora ha de ser HH:MM");
  process.exit(1);
}
const r = JSON.parse(readFileSync(fitxer, 'utf8'));
const paquet = hora ? { h: hora, r } : { r };
const b64 = Buffer.from(JSON.stringify(paquet), 'utf8').toString('base64url');
console.log(`${base}#importa=${b64}`);
