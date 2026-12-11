/**
 * Velocitat mitjana (VM) a l'1RM (MVT) per exercici. Editable per l'usuari: l'1RM estimat és molt sensible a aquest valor.
 *  - Sentadilles: Martínez-Cava et al. 2019 (VM a l'1RM 0,28 ± 0,04 completa; 0,29 paral·lela i mitja).
 *  - Pes mort: Morán-Navarro et al. 2021 (VM a l'1RM 0,24 ± 0,03).
 *  - Press militar: Hernández-Belmonte et al. 2021 (MPV a l'1RM ~0,19; a l'1RM MPV ≈ VM).
 *  - Press banca: 0,17 (González-Badillo & Sánchez-Medina 2010, MPV); no verificat amb el text complet.
 */
export const DEFAULT_EXERCISES: { name: string; mvt: number }[] = [
  { name: 'Sentadilla', mvt: 0.28 },
  { name: 'Sentadilla paral·lela', mvt: 0.29 },
  { name: 'Mitja sentadilla', mvt: 0.29 },
  { name: 'Press banca', mvt: 0.17 },
  { name: 'Pes mort', mvt: 0.24 },
  { name: 'Press militar', mvt: 0.19 },
];

/** MVT per defecte de la versió anterior: si l'usuari no els va canviar, s'actualitzen als valors amb font. */
export const LEGACY_DEFAULT_MVT: Record<string, number> = { Sentadilla: 0.3, 'Pes mort': 0.15 };
