# Kinetix VBT — app mòbil (React + Vite + Capacitor)

Integra `KinetixVBTEngine` amb la càmera del mòbil. Mostra VM, reps, ROM i % de pèrdua en temps real,
desa les sèries amb `stopSet()` i calcula el perfil càrrega-velocitat i l'1RM amb `KinetixVBTEngine.estimate1RM()`.

## Estructura

| Fitxer | Funció |
|---|---|
| `src/engine/kinetix-vbt-engine.ts` | Motor (API pública intacta; nucli cinemàtic revisat, vegeu més avall) |
| `src/components/LiveView.tsx` | Càmera → `processVideoFrame()` a cada fotograma (`requestVideoFrameCallback` amb la marca de temps de captura), toc per fixar l'objectiu, cercle de calibració, mode simulador → `feedExternalCoordinates()` |
| `src/App.tsx` | Mètriques en directe, inici i aturada de sèrie, historial, configuració |
| `src/lib/profile.ts` | Regles de fiabilitat al voltant d'`estimate1RM()`: ≥3 càrregues, MVT per exercici, finestra temporal, R², extrapolació |
| `src/lib/storage.ts` | Persistència (localStorage) i exportació JSON |
| `src/sim/barSimulator.ts` | Trajectòries de barra de velocitat coneguda (proves i demo) |
| `src/lib/modes.ts` | Modes d'entrenament, equacions generals en VM, objectiu i feedback de zona |
| `tests/` | 30 proves (`npm test`) |
| `scripts/accuracy-report.ts` | Comparativa d'exactitud: `npx vite-node scripts/accuracy-report.ts` (`ENGINE=original` per a l'original) |

## Executar

```bash
npm install
npm run dev        # http://<ip>:5173 — getUserMedia requereix HTTPS o localhost al mòbil
npm test
```

## Mòbil amb Capacitor

```bash
npm i @capacitor/android@6 @capacitor/ios@6
npx cap add android && npx cap add ios
npm run cap:sync
```
- **Android** (`android/app/src/main/AndroidManifest.xml`): `<uses-permission android:name="android.permission.CAMERA" />`.
  A més, el WebView ha d'acceptar la petició de càmera; Capacitor 6 ho fa si el permís està concedit.
- **iOS** (`ios/App/App/Info.plist`): `NSCameraUsageDescription` = "Mesura la velocitat de la barra".
- **Persistència**: localStorage dins del WebView d'iOS es pot esborrar quan hi ha poc espai.
  Per a dades d'entrenament reals, canvia `storage.ts` a `@capacitor/preferences` o SQLite.

## Ús correcte (determina la precisió)

1. Mòbil **fix en un trípode**, perpendicular al pla del disc, a l'altura de la barra. Un càmera inclinada escurça el recorregut.
2. Enganxa un **adhesiu de color viu** al centre del disc i toca'l a la pantalla. Un disc negre sobre fons fosc no es pot rastrejar per color.
3. Ajusta el **radi del disc** perquè el cercle discontinu coincideixi amb la vora. Un 5 % d'error aquí és un 5 % d'error a totes les velocitats.
4. Comprova els fps que mostra la pantalla: a 30 fps les reps ràpides surten subestimades.

## Modes d'entrenament per velocitat

| Mode | % 1RM | Atura la sèrie a pèrdua de VM |
|---|---|---|
| Força màxima | 80–90 % | 15 % |
| Potència | 40–60 % | 10 % |
| Hipertròfia funcional | 65–80 % | 25 % |
| Lliure | — | configurable |

Rangs i llindars: valors de partida de la literatura VBT, editables a *Calibració i configuració*.
La **VM objectiu** surt del perfil propi si hi ha 1RM vàlid (≥3 càrregues). Si no n'hi ha, surt de l'equació general
en **velocitat mitjana** (la que mesura el motor) del grup González-Badillo / Pallarés, copiada del text complet:

| Exercici | %1RM = | Font | VM a l'1RM |
|---|---|---|---|
| Sentadilla completa | −12,266·VM² − 82,567·VM + 124,75 | Martínez-Cava et al., J Sports Sci 2019 | 0,28 ± 0,04 |
| Sentadilla paral·lela | 9,548·VM² − 123,460·VM + 137,74 | ídem | 0,29 ± 0,03 |
| Mitja sentadilla | 44,314·VM² − 180,000·VM + 148,53 | ídem | 0,29 ± 0,04 |
| Pes mort | 3,129·VM² − 82,178·VM + 120,38 | Morán-Navarro et al., Eur J Sport Sci 2021 | 0,24 ± 0,03 |
| Press militar | 10,592·VM² − 77,083·VM + 115,35 | Hernández-Belmonte et al., Biol Sport 2021 | ~0,19 (MPV) |
| Press banca | — (només s'ha trobat en MPV) | — | 0,17 (no verificat) |

Press banca: sense equació en VM verificada, la velocitat objectiu només es calcula amb el perfil propi.
Amb la millor VM de la sèrie, l'app indica si la càrrega és dins la zona, massa ràpida o massa lenta, i quants kg cal
canviar (amb perfil propi).

## Càmera a 60 fps

Es demanen 60 fps de forma esglaonada: exacte a 720p → exacte a 480p → preferència. Exigir-los sense alternativa fa fallar
la càmera als dispositius que no els suporten. La pantalla mostra la resolució i els fps obtinguts.

## Canvis al motor (API idèntica)

L'original calculava la velocitat fotograma a fotograma. Amb 1,5 px de soroll de tracking, això dona uns ±0,3 m/s
de soroll, per sobre dels llindars de fase (0,04–0,08 m/s). Resultat amb l'original (`docs/accuracy-original.txt`):

| Escenari | Original | Revisat |
|---|---|---|
| Sentadilla, soroll 1,5 px | 2/4 reps | 4/4 |
| Press banca pesat amb punt de bloqueig | **0/3** | 3/3 |
| Press banca amb pausa 1 s | **0/3** | 3/3 |
| Pes mort (comença a baix) | 2/3 | 3/3 |

Canvis: velocitat per regressió en una finestra de 150 ms; detecció de fases per desplaçament amb histèresi de 3 cm;
mètriques calculades després de cada rep amb suavitzat centrat; inici concèntric sense excèntrica; cap
alimentació amb posicions congelades quan es perd l'objectiu; i es descarten les reps amb salts de tracking (>12 cm entre fotogrames). L'original queda a `scripts/reference/`.

## Exactitud mesurada (simulació, no validada amb persones)

- Simulació de Monte Carlo, 150 sèries amb soroll: error absolut de VM amb mediana d'un 5 % i p90 d'un 12 %.
- Pipeline de càmera complet (vídeo sintètic injectat a Chromium a 30 fps): VM real 0,90/0,70/0,50/0,35 → mesurada 0,84/0,68/0,51/0,37; ROM exacte.
- **Biaix sistemàtic**: les reps ràpides surten una mica més lentes i les lentes una mica més ràpides. Això aplana
  el perfil i **infla l'1RM uns +4–7 %** (demo: 104 kg per a un 1RM real de 100).

## KinetiX Nutrició (app independent)

App separada de KinetiX VBT: `apps/nutricio/` (HTML, manifest, icones, service worker) amb el codi a `src/nutrition/`.
Es publica a `/nutricio/` (`npm run dev:nutricio`, `npm run build:nutricio`). L'app de KinetiX no la inclou.


Analitza la foto d'un plat amb Claude (visió + sortida estructurada) seguint `docs/prompts/nutricio_prompt.txt`,
i l'avalua amb el context d'entrenament (Strava o sessions afegides a mà).

| Fitxer | Funció |
|---|---|
| `src/nutrition/engine.ts` | Càlculs deterministes: totals a partir dels aliments, coherència kcal, desglossament de greixos, mode de l'àpat, finestra metabòlica, pisos de RED-S, disponibilitat energètica, objectius diaris i balanç |
| `src/nutrition/claude.ts` | Crida a l'API (`claude-opus-5-5`, JSON Schema, fallbacks del servidor) i reducció de la foto |
| `src/nutrition/schema.ts` | JSON Schema estricte de la resposta |
| `src/nutrition/strava.ts` | OAuth amb l'aplicació d'API pròpia i importació d'activitats |
| `src/nutrition/NutritionView.tsx` | Perfil i bloc, sessions, foto, resultat i diari del dia |
| `tests/nutrition.test.ts` | 16 proves de les regles del prompt |

Repartiment de feina: el model identifica aliments, estima grams i redacta el feedback; l'app recalcula els
números i decideix els camps amb regla fixa (mode, finestra, RED-S, balanç), de manera que una dada absent
no es pot inventar.

**Mode subscripció (per defecte, sense cost d'API)**: sense clau, «Copiar i obrir Claude» copia el prompt amb el
context calculat i obre claude.ai; s'hi adjunta la foto, i la resposta enganxada a l'app es valida, es recalcula
i es desa al diari igual que en el mode API.

**Sense foto**: es pot descriure l'àpat per text (també en mode API). Sense foto, el model usa racions habituals si
no hi ha quantitats i la confiança màxima és «mitjana». «Enganxar i calcular» llegeix el porta-retalls i calcula en
un sol toc.

**Enllaç d'importació**: `node scripts/enllac-apat.mjs resultat.json [HH:MM]` genera un enllaç
`…/nutricio/#importa=…`. En obrir-lo, l'app valida el JSON, el recalcula amb el perfil, les sessions i el diari
del dispositiu i el mostra per desar-lo. No conté cap dada personal més que el resultat de l'àpat.

**Balanç del dia**: objectiu de dèficit (−15 %, màx. 500 kcal, mai per sota de 30 kcal/kg de massa magra;
proteïna 2,2 g/kg), manteniment o superàvit (+10 %, 250–500 kcal). Els CHO segueixen la càrrega d'entrenament i el
dèficit surt primer del greix (mínim 0,8 g/kg). Mostra el consumit (àpats desats) i el que falta o sobra.

**Configuració** (a la mateixa app): clau de l'API de Claude (opcional, de pagament) i, opcionalment, Client ID i Client Secret
d'una aplicació de Strava (strava.com/settings/api, «Authorization Callback Domain» = el domini on s'obre l'app).

**Límits coneguts**
- Clau i secret es desen al dispositiu: només per a ús personal. Per distribuir l'app, cal un backend que faci
  les crides a Claude i l'intercanvi de tokens de Strava.
- Les kcal de despesa basal s'estimen (24 kcal/kg × 1,5) perquè el perfil no té edat ni alçada.
- Intensitat de Strava: es detecten sèries per les voltes (≥ 4 min a ≥ 1,25× la velocitat mitjana, o ≥ 1,05× FTP), després IF = potència/FTP en ciclisme i, si no hi ha res més, l'esforç relatiu. Es pot corregir a la llista. El pes s'importa del perfil de Strava.
- Estimació visual de grams: error típic del 20–40 %, sobretot en oli i salses.
