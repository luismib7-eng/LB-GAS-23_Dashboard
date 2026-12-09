/* POST /api/webhooks/stripe — eventos de Stripe.

   1. Verifica la firma contra el cuerpo CRUDO (antes de parsear nada).
   2. Reserva el evento en stripe_events: si ya se procesó, responde 200 y no
      hace nada (Stripe reenvía el mismo evento cuando no recibe 2xx a tiempo).
   3. Procesa. Si falla, deja el error en la bitácora y responde 500 para que
      Stripe reintente; el reintento vuelve a procesar completo.

   Eventos que hay que habilitar en el endpoint (README, paso Stripe):
     checkout.session.completed, checkout.session.async_payment_succeeded,
     checkout.session.async_payment_failed, checkout.session.expired,
     customer.subscription.created, customer.subscription.updated,
     customer.subscription.deleted, invoice.payment_failed, invoice.paid */

import { json, errorJson, requerirEnv } from "../../../lib/http.js";
import { verificarWebhook } from "../../../lib/stripe.js";
import { procesarEvento, reservarEvento, cerrarEvento } from "../../../lib/webhook.js";

export async function onRequestPost({ request, env }) {
  let evento;
  try {
    requerirEnv(env, ["STRIPE_WEBHOOK_SECRET", "STRIPE_SECRET_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
    const crudo = await request.text();
    evento = await verificarWebhook(crudo, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    return errorJson(e);
  }

  try {
    const nuevo = await reservarEvento(env, evento);
    if (!nuevo) return json({ recibido: true, duplicado: true });
    const resumen = await procesarEvento(env, evento);
    await cerrarEvento(env, evento, null);
    return json({ recibido: true, resumen });
  } catch (e) {
    console.error("[webhook]", evento.type, evento.id, e && e.stack ? e.stack : e);
    try { await cerrarEvento(env, evento, e && e.message ? e.message : e); } catch { /* sin bitácora */ }
    return json({ recibido: false, error: "procesamiento" }, 500);
  }
}
