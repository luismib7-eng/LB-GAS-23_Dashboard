/* GET /api/publico — configuración pública que necesitan la landing, la
   página de cuenta y el tablero. Solo valores que pueden verse en el
   navegador: la URL de Supabase y su llave pública (anon/publishable) están
   diseñadas para ser públicas; la seguridad la da RLS. */

import { json, manejar } from "../../lib/http.js";
import { parametros } from "../../lib/config.js";
import { PRECIOS } from "../../web/js/precios.js";

export const onRequestGet = manejar(async ({ env }) => {
  const p = parametros(env);
  return json({
    supabaseUrl: env.SUPABASE_URL || "",
    supabaseAnonKey: env.SUPABASE_ANON_KEY || "",
    configurado: !!(env.SUPABASE_URL && env.SUPABASE_ANON_KEY),
    modoPrueba: String(env.STRIPE_SECRET_KEY || "").startsWith("sk_test_"),
    diasPrueba: p.diasPrueba,
    maxEstadosAutoservicio: p.maxEstadosAutoservicio,
    maxUsuariosPorCuenta: p.maxUsuariosPorCuenta,
    googleHabilitado: p.googleHabilitado,
    speiHabilitado: p.speiHabilitado,
    demoUrl: p.demoUrl,
    contacto: p.contacto,
    precios: PRECIOS
  }, 200, { "Cache-Control": "public, max-age=300" });
});
