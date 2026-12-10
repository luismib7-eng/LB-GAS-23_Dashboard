/* GET /api/salud — diagnóstico de configuración. Dice QUÉ falta, nunca
   muestra valores. Útil después de cada despliegue. */

import { json, manejar } from "../../lib/http.js";
import { PRECIOS } from "../../web/js/precios.js";

const OBLIGATORIAS = [
  "SITIO_URL", "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY",
  "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRICE_MENSUAL"
];

export const onRequestGet = manejar(async ({ env }) => {
  const faltan = OBLIGATORIAS.filter((n) => !env[n]);
  const anuales = PRECIOS.anual.map((t) => "STRIPE_PRICE_ANUAL_" + (t.hasta <= 5 ? t.hasta : "6A15"));
  const faltanAnuales = anuales.filter((n) => !env[n]);
  let r2 = "sin_binding";
  if (env.DATOS) {
    try {
      const a = await env.DATOS.get("v1/actual.json");
      r2 = a ? "corte " + JSON.parse(await a.text()).corte : "sin_corte_publicado";
    } catch (e) { r2 = "error"; }
  }
  const llave = String(env.STRIPE_SECRET_KEY || "");
  return json({
    ok: faltan.length === 0 && r2.startsWith("corte"),
    faltan,
    faltan_anuales: faltanAnuales,
    iva: env.STRIPE_TAX_RATE_IVA ? "configurado" : "sin tasa de IVA en Stripe",
    stripe: llave.startsWith("sk_live_") ? "PRODUCCION" : llave.startsWith("sk_test_") ? "prueba" : "sin llave",
    datos: r2,
    alertas: String(env.ALERTAS_TOKEN || "").length >= 32 ? "configuradas" : "sin ALERTAS_TOKEN (las alertas por correo no se envían)"
  });
});
