import { z } from 'zod';

/** Einstellungen eines Elements: Zeitraum, Umgebungen, Sprachen, Sprungmarke, globaler Block */
const isoOrNull = z
  .union([z.null(), z.iso.datetime({ offset: true, error: 'Ungültiger Zeitpunkt' })])
  .optional();

export const elementSettingsSchema = z
  .object({
    visibleFrom: isoOrNull,
    visibleUntil: isoOrNull,
    environments: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    languages: z.array(z.string().trim().min(1).max(10)).max(60).optional(),
    anchor: z
      .string()
      .trim()
      .max(60)
      .regex(/^([a-z][a-z0-9-]*)?$/, 'Nur Kleinbuchstaben, Ziffern und Bindestriche, Buchstabe am Anfang')
      .optional(),
    /** Globaler Block, auf den das Element zeigt. Beim Speichern: weglassen = behalten, `null` = vom Block lösen. */
    blockId: z.number().int().positive().nullable().optional(),
  })
  .refine((s) => !s.visibleFrom || !s.visibleUntil || Date.parse(s.visibleFrom) < Date.parse(s.visibleUntil), {
    message: '„Sichtbar bis“ muss nach „Sichtbar ab“ liegen',
    path: ['visibleUntil'],
  });
