/* POST /api/checkout — crea la sesión de Stripe Checkout.
   Cuerpo: { periodo: "mensual" | "anual", estaciones: 1..15 }

   mensual → modo subscription, tarjeta, precio escalonado por volumen
             (STRIPE_PRICE_MENSUAL) con quantity = estaciones.
   anual   → modo payment (pago único), tarjeta y transferencia SPEI de Stripe,
             un precio por tramo (STRIPE_PRICE_ANUAL_1..5, _6A15). OXXO no: su
             tope por pago es de $10,000 MXN y la anualidad más baja lo rebasa.

   El monto NUNCA viene del navegador: sale del Price de Stripe. */

import { json, manejar, leerJson, requerirEnv, exigirMismoOrigen, sitio, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario, db, eq } from "../../lib/supabase.js";
import { stripe } from "../../lib/stripe.js";
import { resolverAcceso } from "../../lib/acceso.js";
import { faltantesParaContratar } from "../../lib/perfil.js";
import { parametros } from "../../lib/config.js";
import { PRECIOS, tramo, sufijoAnual } from "../../web/js/precios.js";

async function asegurarCliente(env, u, perfil) {
  if (perfil.stripe_customer_id) return perfil.stripe_customer_id;
  // Llave de idempotencia por usuario: dos clics simultáneos crean UN cliente.
  const c = await stripe(env, "POST", "/customers", {
    email: u.email,
    name: perfil.razon_social || perfil.nombre || undefined,
    preferred_locales: ["es-419"],
    metadata: { user_id: u.id, rfc: perfil.rfc || "", regimen_fiscal: perfil.regimen_fiscal || "",
                uso_cfdi: perfil.uso_cfdi || "", cp_fiscal: perfil.cp_fiscal || "" }
  }, { idempotencia: "cliente-" + u.id });
  await db(env).actualizar("profiles", "id=" + eq(u.id) + "&stripe_customer_id=is.null",
    { stripe_customer_id: c.id });
  // Si otra petición ganó la carrera, se usa el que quedó guardado.
  const f = await db(env).seleccionar("profiles", "id=" + eq(u.id) + "&select=stripe_customer_id");
  return (f && f[0] && f[0].stripe_customer_id) || c.id;
}

export const onRequestPost = manejar(async ({ request, env }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY"]);
  exigirMismoOrigen(request, env);
  const u = await exigirUsuario(env, request);
  const { periodo, estaciones } = await leerJson(request);
  const n = Number(estaciones);

  if (periodo !== "mensual" && periodo !== "anual") {
    throw new ErrorHttp(400, "periodo_invalido", "Elige mensual o anual.");
  }
  if (!Number.isInteger(n) || n < 1) throw new ErrorHttp(400, "estaciones_invalidas", "Número de estaciones no válido.");
  if (n > PRECIOS.maxAutoservicio || !tramo(periodo, n)) {
    throw new ErrorHttp(400, "cotizacion",
      "Para más de " + PRECIOS.maxAutoservicio + " estaciones preparamos una cotización. Escríbenos.");
  }

  const a = await resolverAcceso(env, u.id);
  const perfil = a.perfil || {};
  const faltan = faltantesParaContratar(perfil);
  if (faltan.length) {
    throw new ErrorHttp(400, "perfil_incompleto", "Completa tu perfil antes de contratar.", { faltantes: faltan });
  }
  if (!a.esTitular) {
    throw new ErrorHttp(409, "es_miembro", "Tu acceso lo administra el titular de la cuenta.");
  }

  const base = sitio(env, request);
  const p = parametros(env);
  const cliente = await asegurarCliente(env, u, perfil);
  const iva = env.STRIPE_TAX_RATE_IVA ? [env.STRIPE_TAX_RATE_IVA] : undefined;
  const comun = {
    customer: cliente,
    client_reference_id: u.id,
    locale: "es-419",
    success_url: base + "/cuenta/?checkout=ok&session_id={CHECKOUT_SESSION_ID}",
    cancel_url: base + "/cuenta/?checkout=cancelado",
    metadata: { user_id: u.id, periodo, estaciones: String(n) },
    customer_update: { name: "auto", address: "auto" },
    billing_address_collection: "auto"
  };

  let params;
  if (periodo === "mensual") {
    requerirEnv(env, ["STRIPE_PRICE_MENSUAL"]);
    const conMensual = (a.historial || []).some((f) => f.origen === "stripe" &&
      ["active", "trialing", "past_due", "unpaid", "incomplete", "paused"].includes(f.estado));
    if (conMensual) {
      throw new ErrorHttp(409, "ya_suscrito",
        "Ya tienes una suscripción mensual. Cambia estaciones o tarjeta desde «Administrar suscripción».");
    }
    params = {
      ...comun,
      mode: "subscription",
      payment_method_types: ["card"],
      line_items: [{ price: env.STRIPE_PRICE_MENSUAL, quantity: n, tax_rates: iva }],
      subscription_data: { metadata: { user_id: u.id } }
    };
  } else {
    const nombre = "STRIPE_PRICE_ANUAL_" + sufijoAnual(n);
    requerirEnv(env, [nombre]);
    params = {
      ...comun,
      mode: "payment",
      payment_method_types: p.speiHabilitado ? ["card", "customer_balance"] : ["card"],
      line_items: [{ price: env[nombre], quantity: 1, tax_rates: iva }],
      payment_intent_data: { metadata: { user_id: u.id, periodo: "anual", estaciones: String(n) } },
      invoice_creation: { enabled: true, invoice_data: { metadata: { user_id: u.id, estaciones: String(n) } } }
    };
    if (p.speiHabilitado) {
      params.payment_method_options = {
        customer_balance: { funding_type: "bank_transfer", bank_transfer: { type: "mx_bank_transfer" } }
      };
    }
  }

  const s = await stripe(env, "POST", "/checkout/sessions", params);
  return json({ url: s.url });
});
