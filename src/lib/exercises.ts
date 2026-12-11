/**
 * Velocitat mitjana a l'1RM (MVT) per exercici. Valors orientatius de la literatura VBT
 * (González-Badillo, Sánchez-Medina i altres); varien entre persones i tècniques.
 * L'usuari els pot ajustar: l'1RM estimat és molt sensible a aquest valor.
 */
export const DEFAULT_EXERCISES: { name: string; mvt: number }[] = [
  { name: 'Sentadilla', mvt: 0.3 },
  { name: 'Press banca', mvt: 0.17 },
  { name: 'Pes mort', mvt: 0.15 },
  { name: 'Press militar', mvt: 0.19 },
];
