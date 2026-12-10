/* POST /api/perfil — guarda datos de contacto, entidades y datos para CFDI.
   Toda escritura pasa por aquí: el navegador no puede escribir en `profiles`
   (RLS sin políticas de escritura). */

import { json, manejar, leerJson, requerirEnv, exigirMismoOrigen, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario, db, eq } from "../../lib/supabase.js";
import { validarPerfil } from "../../lib/perfil.js";
import { resolverAcceso } from "../../lib/acceso.js";
import { parametros } from "../../lib/config.js";
import { stripe } from "../../lib/stripe.js";

function mismosEstados(a, b) {
  const x = [...(a || [])].sort().join("|"), y = [...(b || [])].sort().join("|");
  return x === y;
}

export const onRequestPost = manejar(async ({ request, env }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  exigirMismoOrigen(request, env);
  const u = await exigirUsuario(env, request);
  const entrada = await leerJson(request);
  const p = parametros(env);
  const cambios = validarPerfil(entrada, { maxEstados: p.maxEstadosAutoservicio, cpEmisor: p.cpEmisor });

  if ("estados" in cambios) {
    const a = await resolverAcceso(env, u.id);
    const actual = (a.perfil && a.perfil.estados) || [];
    if (!mismosEstados(actual, cambios.estados)) {
      // Con acceso vigente que usa el recorte del perfil, el cambio de
      // entidades se limita en el tiempo.
      const usaPerfil = a.activo && a.esTitular && !a.nacional && !(a.fila.estados && a.fila.estados.length);
      const ultimo = a.perfil && a.perfil.estados_cambiados ? Date.parse(a.perfil.estados_cambiados) : 0;
      const espera = p.diasEntreCambiosEstado * 86400000;
      if (usaPerfil && actual.length && ultimo && Date.now() - ultimo < espera) {
        const desde = new Date(ultimo + espera).toISOString().slice(0, 10);
        throw new ErrorHttp(409, "cambio_estados_limitado",
          "Las entidades de tu plan se pueden cambiar cada " + p.diasEntreCambiosEstado +
          " días. Próximo cambio disponible: " + desde + ".", { campos: { estados: "Disponible desde " + desde } });
      }
      cambios.estados_cambiados = new Date().toISOString();
    } else {
      delete cambios.estados;
    }
  }

  if (!Object.keys(cambios).length) return json({ ok: true, sin_cambios: true });
  const filas = await db(env).actualizar("profiles", "id=" + eq(u.id), cambios);
  const perfil = filas && filas[0];

  // El cliente de Stripe lleva la razón social y el RFC para los recibos. Si
  // falla, el perfil ya quedó guardado: no se revierte por eso.
  if (perfil && perfil.stripe_customer_id && env.STRIPE_SECRET_KEY &&
      ("razon_social" in cambios || "rfc" in cambios || "nombre" in cambios)) {
    try {
      await stripe(env, "POST", "/customers/" + encodeURIComponent(perfil.stripe_customer_id), {
        name: perfil.razon_social || perfil.nombre || undefined,
        metadata: { rfc: perfil.rfc || "", regimen_fiscal: perfil.regimen_fiscal || "",
                    uso_cfdi: perfil.uso_cfdi || "", cp_fiscal: perfil.cp_fiscal || "" }
      });
    } catch (e) { console.warn("[perfil] no se actualizó el cliente de Stripe:", e.message); }
  }
  return json({ ok: true });
});
