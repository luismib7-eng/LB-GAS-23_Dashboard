/* GET /api/me — quién soy, mi perfil y mi acceso. Lo usa la página de cuenta. */

import { json, manejar, requerirEnv } from "../../lib/http.js";
import { exigirUsuario, db, eq } from "../../lib/supabase.js";
import { resolverAcceso } from "../../lib/acceso.js";
import { faltantesParaContratar } from "../../lib/perfil.js";
import { parametros } from "../../lib/config.js";

export const onRequestGet = manejar(async ({ request, env }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  const u = await exigirUsuario(env, request);
  const a = await resolverAcceso(env, u.id);
  const p = parametros(env);

  let miembros = [];
  if (a.esTitular) {
    miembros = await db(env).seleccionar("miembros",
      "titular_id=" + eq(u.id) + "&select=email,user_id,creado&order=creado.asc") || [];
  }

  const perfil = a.perfil || {};
  return json({
    usuario: { id: u.id, email: u.email },
    perfil: {
      nombre: perfil.nombre || "", empresa: perfil.empresa || "", telefono: perfil.telefono || "",
      tipo_usuario: perfil.tipo_usuario || "",
      estados: perfil.estados || [],
      requiere_factura: perfil.requiere_factura !== false,
      rfc: perfil.rfc || "", razon_social: perfil.razon_social || "",
      regimen_fiscal: perfil.regimen_fiscal || "", cp_fiscal: perfil.cp_fiscal || "",
      uso_cfdi: perfil.uso_cfdi || "",
      tiene_cliente_stripe: !!perfil.stripe_customer_id,
      prueba_usada: !!perfil.prueba_usada
    },
    faltantes: faltantesParaContratar(perfil),
    acceso: a.activo ? {
      activo: true, origen: a.origen, estado: a.estado, periodo: a.periodo || null,
      fin: a.fin, cancelar_al_final: a.cancelarAlFinal, estaciones: a.estaciones,
      nacional: a.nacional, estados: a.estados, sin_alcance: a.sinAlcance,
      es_titular: a.esTitular, max_usuarios: a.maxUsuarios,
      error_pago: a.fila.ultimo_error_pago || null
    } : { activo: false, motivo: a.motivo },
    // Para que la cuenta muestre un pago anual pendiente (SPEI) o fallido.
    pendientes: (a.historial || [])
      .filter((f) => f.origen === "anual" && ["pendiente_pago", "fallida", "expirada"].includes(f.estado))
      .slice(0, 3).map((f) => ({ estado: f.estado, estaciones: f.estaciones, creado: f.creado })),
    tiene_suscripcion_stripe: (a.historial || []).some((f) => f.origen === "stripe" &&
      ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"].includes(f.estado)),
    miembros,
    limites: { max_estados: p.maxEstadosAutoservicio, dias_prueba: p.diasPrueba }
  });
});
