/* POST /api/portal — abre el Customer Portal de Stripe: cancelar, cambiar
   número de estaciones (quantity), actualizar tarjeta y descargar recibos.
   La configuración del portal (qué se permite) se define en el Dashboard de
   Stripe o con scripts/stripe_configurar.mjs; su id va en STRIPE_PORTAL_CONFIG. */

import { json, manejar, requerirEnv, exigirMismoOrigen, sitio, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario, db, eq } from "../../lib/supabase.js";
import { stripe } from "../../lib/stripe.js";

export const onRequestPost = manejar(async ({ request, env }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY"]);
  exigirMismoOrigen(request, env);
  const u = await exigirUsuario(env, request);
  const f = await db(env).seleccionar("profiles", "id=" + eq(u.id) + "&select=stripe_customer_id");
  const cliente = f && f[0] && f[0].stripe_customer_id;
  if (!cliente) throw new ErrorHttp(404, "sin_cliente", "Todavía no tienes pagos registrados.");
  const params = { customer: cliente, return_url: sitio(env, request) + "/cuenta/", locale: "es-419" };
  if (env.STRIPE_PORTAL_CONFIG) params.configuration = env.STRIPE_PORTAL_CONFIG;
  const s = await stripe(env, "POST", "/billing_portal/sessions", params);
  return json({ url: s.url });
});
