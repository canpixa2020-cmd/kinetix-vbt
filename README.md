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
| `tests/` | 19 proves (`npm test`) |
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
mètriques calculades després de cada rep amb suavitzat centrat; inici concèntric sense excèntrica; i cap
alimentació amb posicions congelades quan es perd l'objectiu. L'original queda a `scripts/reference/`.

## Exactitud mesurada (simulació, no validada amb persones)

- Simulació de Monte Carlo, 150 sèries amb soroll: error absolut de VM amb mediana d'un 5 % i p90 d'un 12 %.
- Pipeline de càmera complet (vídeo sintètic injectat a Chromium a 30 fps): VM real 0,90/0,70/0,50/0,35 → mesurada 0,84/0,68/0,51/0,37; ROM exacte.
- **Biaix sistemàtic**: les reps ràpides surten una mica més lentes i les lentes una mica més ràpides. Això aplana
  el perfil i **infla l'1RM uns +4–7 %** (demo: 104 kg per a un 1RM real de 100).
