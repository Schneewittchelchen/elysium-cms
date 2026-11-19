import { z } from 'zod';
import type { AppContext } from './context';
import { now } from '../db/connection';
import { hashPassword } from '../lib/crypto';
import { conflict } from '../lib/errors';
import { seedContentTypes, seedDemoPages, seedRoles } from './seed';
import { emailSchema, passwordSchema } from '../routes/helpers';

const frontendSchema = z.object({
  name: z.string().trim().min(1).max(40),
  url: z.url({ protocol: /^https?$/, error: 'Ungültige URL' }).transform((u) => u.replace(/\/+$/, '')),
});

/** Eingaben einer Installation – identisch für Browser-Wizard und Terminal-CLI. */
export const installInputSchema = z.object({
  site: z.object({
    name: z.string().trim().min(1, 'Bitte gib einen Namen ein').max(120),
    /** Kurzform aus dem Browser-Wizard: eine einzelne Live-URL */
    frontendUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/, error: 'Ungültige URL' })]).default(''),
    frontends: z.array(frontendSchema).max(20).optional(),
  }),
  admin: z.object({
    name: z.string().trim().min(1, 'Bitte gib einen Namen ein').max(120),
    email: emailSchema,
    password: passwordSchema,
  }),
  demoContent: z.boolean().default(true),
});

export type InstallInput = z.infer<typeof installInputSchema>;

/** Führt die Installation aus und gibt die ID des ersten Administrators zurück. */
export async function performInstall(ctx: AppContext, input: InstallInput): Promise<number> {
  if (ctx.settings.isInstalled()) throw conflict('Mediend ist bereits installiert.');
  const passwordHash = await hashPassword(input.admin.password);
  const frontends =
    input.site.frontends ?? (input.site.frontendUrl ? [{ name: 'Live', url: input.site.frontendUrl.replace(/\/+$/, '') }] : []);

  const userId = ctx.db.transaction(() => {
    if (ctx.settings.isInstalled()) throw conflict('Mediend ist bereits installiert.');
    const ts = now();
    const adminRoleId = seedRoles(ctx.db);
    const res = ctx.db
      .prepare('INSERT INTO users (email, name, password_hash, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)')
      .run(input.admin.email, input.admin.name, passwordHash, ts, ts);
    const id = Number(res.lastInsertRowid);
    ctx.db.prepare('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)').run(id, adminRoleId);
    ctx.settings.setSite({ ...ctx.settings.site(), name: input.site.name, frontends });
    seedContentTypes(ctx);
    if (input.demoContent) seedDemoPages(ctx, id);
    ctx.settings.set('installed_at', ts);
    ctx.versions.ensureLive(); // veröffentlichte Demo-Seiten bekommen ihre erste Version
    return id;
  })();

  ctx.install.token = null;
  ctx.audit(null, 'system.install', 'system', null, `Installation durch ${input.admin.email}`);
  return userId;
}
