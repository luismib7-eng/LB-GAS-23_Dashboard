/* POST /api/prueba — activa la prueba gratis, sin tarjeta y sin Stripe.
   Una por usuario (índice único en la base). Alcance: 1 estación y las
   entidades que el usuario eligió en su perfil. */

import { json, manejar, requerirEnv, exigirMismoOrigen, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario, db, eq } from "../../lib/supabase.js";
import { resolverAcceso } from "../../lib/acceso.js";
import { parametros } from "../../lib/config.js";

export const onRequestPost = manejar(async ({ request, env }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  exigirMismoOrigen(request, env);
  const u = await exigirUsuario(env, request);
  const p = parametros(env);
  if (p.diasPrueba <= 0) throw new ErrorHttp(403, "prueba_deshabilitada", "La prueba gratis no está disponible.");

  const a = await resolverAcceso(env, u.id);
  if (a.activo) throw new ErrorHttp(409, "ya_tiene_acceso", "Tu cuenta ya tiene acceso vigente.");
  const perfil = a.perfil || {};
  if (perfil.prueba_usada) throw new ErrorHttp(409, "prueba_usada", "La prueba gratis ya se usó en esta cuenta.");
  if (!perfil.estados || !perfil.estados.length) {
    throw new ErrorHttp(400, "faltan_estados", "Elige primero la entidad que quieres monitorear.", { faltantes: ["estados"] });
  }

  const ahora = new Date();
  const fin = new Date(ahora.getTime() + p.diasPrueba * 86400000);
  try {
    await db(env).insertar("subscriptions", [{
      user_id: u.id, origen: "prueba", estado: "activa", estaciones: 1,
      inicio: ahora.toISOString(), fin: fin.toISOString(), radio_km: p.radioKm,
      etiqueta: "Prueba gratis " + p.diasPrueba + " días"
    }]);
  } catch (e) {
    if (e.dbStatus === 409) throw new ErrorHttp(409, "prueba_usada", "La prueba gratis ya se usó en esta cuenta.");
    throw e;
  }
  await db(env).actualizar("profiles", "id=" + eq(u.id), { prueba_usada: true });
  return json({ ok: true, fin: fin.toISOString() });
});
