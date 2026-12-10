#!/usr/bin/env node
/* =====================================================================
   Configura Stripe a partir de web/js/precios.js. Idempotente.
   ---------------------------------------------------------------------
   Crea (o reutiliza si ya existen):
     · Producto «LB GAS 23 · Monitor de Precios» (id fijo lbgas23_monitor)
     · Precio MENSUAL recurrente, escalonado por volumen (quantity = estaciones)
     · 6 precios ANUALES de pago único (1, 2, 3, 4, 5 y 6 a 15 estaciones)
     · Tasa de IVA 16% exclusiva (precios más IVA)
     · Configuración del Customer Portal (cambiar estaciones, tarjeta,
       recibos, cancelar al final del periodo)
     · Con --webhook: el endpoint de webhooks con los eventos necesarios

   Uso:
     STRIPE_SECRET_KEY=sk_test_... SITIO_URL=https://monitor.lbgas.mx \
       node scripts/stripe_configurar.mjs [--webhook] [--produccion]

   Lee también .dev.vars si existe. Con una llave sk_live_ se niega a correr
   sin --produccion. Al final imprime las variables para Cloudflare Pages.

   Stripe no permite cambiar el monto de un precio existente. Si cambia la
   lista, sube VERSION_LISTA: se crean precios nuevos con otro lookup_key y
   los clientes actuales conservan el precio con el que contrataron.
   ===================================================================== */

import fs from "node:fs";
import { PRECIOS, sufijoAnual } from "../web/js/precios.js";
import { stripe } from "../lib/stripe.js";

const VERSION_LISTA = "20261016";
const PRODUCTO = "lbgas23_monitor";
const EVENTOS = [
  "checkout.session.completed", "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed", "checkout.session.expired",
  "customer.subscription.created", "customer.subscription.updated",
  "customer.subscription.deleted", "invoice.payment_failed", "invoice.paid"
];

function cargarDevVars() {
  if (!fs.existsSync(".dev.vars")) return;
  for (const linea of fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(linea);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

const centavos = (pesos) => Math.round(pesos * 100);

async function existe(ruta) {
  try { return await stripe(process.env, "GET", ruta); }
  catch (e) { if (e.stripeStatus === 404) return null; throw e; }
}

async function precioPorLookup(lookup) {
  const r = await stripe(process.env, "GET", "/prices", { lookup_keys: [lookup], active: "true", limit: 1 });
  return r.data && r.data[0] ? r.data[0] : null;
}

async function main() {
  cargarDevVars();
  const env = process.env;
  const args = new Set(process.argv.slice(2));
  const llave = String(env.STRIPE_SECRET_KEY || "");
  if (!llave) { console.error("Falta STRIPE_SECRET_KEY."); process.exit(1); }
  if (llave.startsWith("sk_live_") && !args.has("--produccion")) {
    console.error("Llave de PRODUCCIÓN detectada. Vuelve a correr con --produccion si es intencional.");
    process.exit(1);
  }
  const sitio = String(env.SITIO_URL || "").replace(/\/+$/, "");
  const modo = llave.startsWith("sk_live_") ? "PRODUCCIÓN" : "PRUEBA";
  console.log("Stripe en modo " + modo + "\n");

  // 1) Producto
  let prod = await existe("/products/" + PRODUCTO);
  if (!prod) {
    prod = await stripe(env, "POST", "/products", {
      id: PRODUCTO,
      name: "LB GAS 23 · Monitor de Precios",
      description: "Monitoreo diario del padrón de precios de la CNE por estación, con mercado local por radio.",
      metadata: { lbgas23: "monitor" }
    });
    console.log("✓ Producto creado:", prod.id);
  } else console.log("· Producto existente:", prod.id);

  // 2) Precio mensual escalonado por volumen
  const lookupMensual = "lbgas23_mensual_v" + VERSION_LISTA;
  let mensual = await precioPorLookup(lookupMensual);
  if (!mensual) {
    const tiers = PRECIOS.mensual.map((t) => ({ up_to: t.hasta, flat_amount: centavos(t.monto), unit_amount: 0 }));
    // Stripe exige un último tramo «inf». El checkout y el portal topan en 15;
    // este tramo solo existe por requisito y repite el precio del tope.
    tiers.push({ up_to: "inf", flat_amount: centavos(PRECIOS.mensual[PRECIOS.mensual.length - 1].monto), unit_amount: 0 });
    mensual = await stripe(env, "POST", "/prices", {
      product: prod.id, currency: "mxn", nickname: "Mensual por estaciones (lista " + VERSION_LISTA + ")",
      recurring: { interval: "month" }, billing_scheme: "tiered", tiers_mode: "volume", tiers,
      tax_behavior: "exclusive", lookup_key: lookupMensual,
      metadata: { lbgas23: "mensual", lista: VERSION_LISTA }
    });
    console.log("✓ Precio mensual creado:", mensual.id);
  } else console.log("· Precio mensual existente:", mensual.id);

  // 3) Precios anuales de pago único, uno por tramo
  const anuales = {};
  for (const t of PRECIOS.anual) {
    const suf = sufijoAnual(t.hasta);
    const lookup = "lbgas23_anual_" + suf.toLowerCase() + "_v" + VERSION_LISTA;
    let p = await precioPorLookup(lookup);
    if (!p) {
      const etiqueta = suf === "6A15" ? "6 a 15 estaciones" : t.hasta + (t.hasta === 1 ? " estación" : " estaciones");
      p = await stripe(env, "POST", "/prices", {
        product: prod.id, currency: "mxn", unit_amount: centavos(t.monto),
        nickname: "Anual anticipado · " + etiqueta + " (lista " + VERSION_LISTA + ")",
        tax_behavior: "exclusive", lookup_key: lookup,
        metadata: { lbgas23: "anual", tramo: suf, lista: VERSION_LISTA }
      });
      console.log("✓ Precio anual " + etiqueta + ":", p.id);
    } else console.log("· Precio anual " + suf + " existente:", p.id);
    anuales["STRIPE_PRICE_ANUAL_" + suf] = p.id;
  }

  // 4) IVA 16% exclusivo
  const tasas = await stripe(env, "GET", "/tax_rates", { active: "true", limit: 100 });
  let iva = (tasas.data || []).find((t) => t.metadata && t.metadata.lbgas23 === "iva16");
  if (!iva) {
    iva = await stripe(env, "POST", "/tax_rates", {
      display_name: "IVA", percentage: 16, inclusive: "false", country: "MX", tax_type: "vat",
      description: "IVA 16% (tasa general)", metadata: { lbgas23: "iva16" }
    });
    console.log("✓ Tasa de IVA creada:", iva.id);
  } else console.log("· Tasa de IVA existente:", iva.id);

  // 5) Customer Portal
  const confs = await stripe(env, "GET", "/billing_portal/configurations", { limit: 100 });
  const previa = (confs.data || []).find((c) => c.metadata && c.metadata.lbgas23 === "portal" && c.active);
  const base = {
    business_profile: {
      headline: "LB GAS 23 · Monitor de Precios",
      ...(sitio ? { privacy_policy_url: sitio + "/legal/privacidad.html", terms_of_service_url: sitio + "/legal/terminos.html" } : {})
    },
    default_return_url: sitio ? sitio + "/cuenta/" : undefined,
    features: {
      customer_update: { enabled: "true", allowed_updates: ["email", "address", "name", "tax_id"] },
      invoice_history: { enabled: "true" },
      payment_method_update: { enabled: "true" },
      subscription_cancel: { enabled: "true", mode: "at_period_end", proration_behavior: "none",
        cancellation_reason: { enabled: "true", options: ["too_expensive", "unused", "missing_features", "switched_service", "other"] } },
      subscription_update: {
        enabled: "true", default_allowed_updates: ["quantity"], proration_behavior: "always_invoice",
        products: [{ product: prod.id, prices: [mensual.id],
          adjustable_quantity: { enabled: "true", minimum: 1, maximum: PRECIOS.maxAutoservicio } }]
      }
    },
    metadata: { lbgas23: "portal" }
  };
  let portal;
  try {
    portal = previa
      ? await stripe(env, "POST", "/billing_portal/configurations/" + previa.id, base)
      : await stripe(env, "POST", "/billing_portal/configurations", base);
  } catch (e) {
    // Versiones de cuenta sin adjustable_quantity en el portal: se reintenta sin él.
    console.warn("! El portal rechazó adjustable_quantity; se configura sin tope de cantidad:", e.message);
    delete base.features.subscription_update.products[0].adjustable_quantity;
    portal = previa
      ? await stripe(env, "POST", "/billing_portal/configurations/" + previa.id, base)
      : await stripe(env, "POST", "/billing_portal/configurations", base);
  }
  console.log((previa ? "· Portal actualizado: " : "✓ Portal creado: ") + portal.id);

  // 6) Webhook (opcional)
  let secreto = null;
  if (args.has("--webhook")) {
    if (!sitio) { console.error("--webhook necesita SITIO_URL."); process.exit(1); }
    const url = sitio + "/api/webhooks/stripe";
    const lista = await stripe(env, "GET", "/webhook_endpoints", { limit: 100 });
    const ya = (lista.data || []).find((w) => w.url === url);
    if (ya) {
      await stripe(env, "POST", "/webhook_endpoints/" + ya.id, { enabled_events: EVENTOS });
      console.log("· Webhook existente actualizado:", ya.id, "(su secreto no se vuelve a mostrar; si no lo tienes, bórralo y crea otro)");
    } else {
      const w = await stripe(env, "POST", "/webhook_endpoints", {
        url, enabled_events: EVENTOS, description: "LB GAS 23 · suscripciones"
      });
      secreto = w.secret;
      console.log("✓ Webhook creado:", w.id);
    }
  }

  console.log("\n─── Variables para Cloudflare Pages (" + modo + ") ───");
  console.log("STRIPE_PRICE_MENSUAL=" + mensual.id);
  for (const [k, v] of Object.entries(anuales)) console.log(k + "=" + v);
  console.log("STRIPE_TAX_RATE_IVA=" + iva.id);
  console.log("STRIPE_PORTAL_CONFIG=" + portal.id);
  if (secreto) console.log("STRIPE_WEBHOOK_SECRET=" + secreto + "   ← secreto: guárdalo como Secret, no como variable");
}

main().catch((e) => {
  console.error("\n✗ " + (e.message || e));
  if (e.stripe) console.error(JSON.stringify(e.stripe, null, 2));
  process.exit(1);
});
