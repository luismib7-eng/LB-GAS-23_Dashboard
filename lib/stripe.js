/* Cliente mínimo de la API de Stripe y verificación de firma de webhooks.
   Sin SDK: fetch + Web Crypto, que existen igual en Cloudflare Workers y en
   Node 18+. Así lo mismo corre en producción, en los scripts y en las pruebas.

   La llave secreta (sk_test_ / sk_live_) solo vive en variables de entorno
   del servidor. */

import { ErrorHttp } from "./http.js";

export const STRIPE_API = "https://api.stripe.com/v1";
/* Versión de API fijada: el webhook y el código deben leer la misma forma. */
export const STRIPE_VERSION = "2025-03-31.basil";

/* Codifica objetos anidados al formato de Stripe: a[b][0][c]=valor. */
export function codificar(obj, prefijo = "", partes = []) {
  if (obj === null || obj === undefined) return partes;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => codificar(v, prefijo + "[" + i + "]", partes));
  } else if (typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      codificar(v, prefijo ? prefijo + "[" + k + "]" : k, partes);
    }
  } else {
    partes.push(encodeURIComponent(prefijo) + "=" + encodeURIComponent(String(obj)));
  }
  return partes;
}

export async function stripe(env, metodo, ruta, params, { idempotencia } = {}) {
  const clave = env.STRIPE_SECRET_KEY;
  if (!clave) throw new ErrorHttp(503, "configuracion_incompleta", "Falta STRIPE_SECRET_KEY.");
  const h = {
    Authorization: "Bearer " + clave,
    "Stripe-Version": STRIPE_VERSION
  };
  let url = STRIPE_API + ruta;
  let body;
  if (params && metodo === "GET") {
    const q = codificar(params).join("&");
    if (q) url += (url.includes("?") ? "&" : "?") + q;
  } else if (params) {
    h["Content-Type"] = "application/x-www-form-urlencoded";
    body = codificar(params).join("&");
  }
  if (idempotencia) h["Idempotency-Key"] = idempotencia;
  const r = await fetch(url, { method: metodo, headers: h, body });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (d.error && d.error.message) || ("HTTP " + r.status);
    console.error("[stripe]", metodo, ruta, r.status, msg);
    const e = new ErrorHttp(502, "stripe", "Stripe rechazó la operación: " + msg);
    e.stripe = d.error || null;
    e.stripeStatus = r.status;
    throw e;
  }
  return d;
}

/* ---------- Webhooks ---------- */

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function igualTiempoConstante(a, b) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

export async function firmar(payload, secreto, t) {
  const llave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(t + "." + payload));
  return hex(sig);
}

/* Verifica el encabezado Stripe-Signature (t=...,v1=...) contra el cuerpo
   CRUDO. Rechaza firmas viejas (más de `tolerancia` segundos) para que un
   evento capturado no se pueda repetir. Devuelve el evento ya parseado. */
export async function verificarWebhook(payload, encabezado, secreto, { tolerancia = 300, ahora } = {}) {
  if (!secreto) throw new ErrorHttp(503, "configuracion_incompleta", "Falta STRIPE_WEBHOOK_SECRET.");
  if (!encabezado) throw new ErrorHttp(400, "firma_ausente", "Falta el encabezado Stripe-Signature.");
  let t = null;
  const v1 = [];
  for (const parte of encabezado.split(",")) {
    const i = parte.indexOf("=");
    if (i < 0) continue;
    const k = parte.slice(0, i).trim(), v = parte.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") v1.push(v);
  }
  if (!t || !/^\d+$/.test(t) || !v1.length) {
    throw new ErrorHttp(400, "firma_invalida", "Encabezado Stripe-Signature mal formado.");
  }
  const segundos = Math.floor((ahora || Date.now()) / 1000);
  if (Math.abs(segundos - Number(t)) > tolerancia) {
    throw new ErrorHttp(400, "firma_vencida", "La firma del webhook está fuera de la ventana de tolerancia.");
  }
  const esperada = await firmar(payload, secreto, t);
  if (!v1.some((s) => igualTiempoConstante(s, esperada))) {
    throw new ErrorHttp(400, "firma_invalida", "La firma del webhook no coincide.");
  }
  try {
    return JSON.parse(payload);
  } catch {
    throw new ErrorHttp(400, "json_invalido", "El cuerpo del webhook no es JSON.");
  }
}

/* El fin del periodo vigente de una suscripción. Desde la API 2025-03-31 vive
   en cada partida (items.data[].current_period_end); antes, en la raíz. */
export function finDePeriodo(sub) {
  if (sub.current_period_end) return sub.current_period_end;
  const items = (sub.items && sub.items.data) || [];
  const fines = items.map((i) => i.current_period_end).filter(Boolean);
  return fines.length ? Math.max(...fines) : null;
}

export function inicioDePeriodo(sub) {
  if (sub.current_period_start) return sub.current_period_start;
  const items = (sub.items && sub.items.data) || [];
  const v = items.map((i) => i.current_period_start).filter(Boolean);
  return v.length ? Math.min(...v) : null;
}

/* La suscripción de una factura. En la API 2025-03-31 se movió a
   invoice.parent.subscription_details.subscription. */
export function suscripcionDeFactura(inv) {
  if (inv.subscription) return typeof inv.subscription === "string" ? inv.subscription : inv.subscription.id;
  const p = inv.parent && inv.parent.subscription_details;
  if (p && p.subscription) return typeof p.subscription === "string" ? p.subscription : p.subscription.id;
  return null;
}
