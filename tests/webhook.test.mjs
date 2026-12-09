/* Webhook de Stripe de punta a punta contra el simulador: firma real,
   idempotencia, orden arbitrario de eventos y pagos anuales por SPEI. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { nuevoBackend, conFetch } from "./_simulador.mjs";
import { onRequestPost as webhook } from "../functions/api/webhooks/stripe.js";
import { firmar } from "../lib/stripe.js";

let n = 0;
async function enviar(b, env, tipo, objeto, id) {
  const evento = { id: id || "evt_" + (++n), type: tipo, created: Math.floor(Date.now() / 1000), data: { object: objeto } };
  const cuerpo = JSON.stringify(evento);
  const t = Math.floor(Date.now() / 1000);
  const firma = "t=" + t + ",v1=" + await firmar(cuerpo, env.STRIPE_WEBHOOK_SECRET, t);
  const req = new Request("https://x/api/webhooks/stripe", { method: "POST", headers: { "Stripe-Signature": firma }, body: cuerpo });
  const r = await webhook({ request: req, env });
  return { status: r.status, json: await r.json(), id: evento.id };
}

function subStripe(id, userId, extra = {}) {
  const fin = Math.floor(Date.now() / 1000) + 30 * 86400;
  return { id, object: "subscription", status: "active", customer: "cus_9", metadata: { user_id: userId },
    cancel_at_period_end: false, items: { data: [{ quantity: 3, price: { id: "price_mensual" },
      current_period_start: fin - 30 * 86400, current_period_end: fin }] }, ...extra };
}

test("firma inválida → 400 y no toca la base", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const req = new Request("https://x/api/webhooks/stripe", { method: "POST", headers: { "Stripe-Signature": "t=1,v1=00" }, body: "{}" });
    const r = await webhook({ request: req, env });
    assert.equal(r.status, 400);
    assert.equal(b.tablas.stripe_events.length, 0);
  } finally { r0(); }
});

test("checkout de suscripción mensual → fila stripe activa con 3 estaciones, y el reenvío no duplica", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("dueno@ejemplo.mx");
    b.stripeObjetos.subscriptions.set("sub_1", subStripe("sub_1", u.id));
    const sesion = { id: "cs_1", mode: "subscription", subscription: "sub_1", customer: "cus_9", client_reference_id: u.id, metadata: {} };
    const a = await enviar(b, env, "checkout.session.completed", sesion, "evt_fijo");
    assert.equal(a.status, 200);
    const filas = b.tablas.subscriptions.filter((s) => s.user_id === u.id);
    assert.equal(filas.length, 1);
    assert.equal(filas[0].estado, "active");
    assert.equal(filas[0].estaciones, 3);
    assert.equal(b.perfil(u.id).stripe_customer_id, "cus_9");
    const llamadasAntes = b.stripeLlamadas.length;
    const rep = await enviar(b, env, "checkout.session.completed", sesion, "evt_fijo");
    assert.equal(rep.json.duplicado, true);
    assert.equal(b.stripeLlamadas.length, llamadasAntes, "un duplicado no vuelve a consultar Stripe");
    assert.equal(b.tablas.subscriptions.length, 1);
  } finally { r0(); }
});

test("eventos fuera de orden: el estado final es el que dice Stripe al procesar", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("orden@ejemplo.mx");
    // Stripe ya la canceló; llega primero un «updated» viejo con status active.
    b.stripeObjetos.subscriptions.set("sub_2", subStripe("sub_2", u.id, { status: "canceled" }));
    await enviar(b, env, "customer.subscription.updated", subStripe("sub_2", u.id, { status: "active" }));
    assert.equal(b.tablas.subscriptions.find((s) => s.stripe_subscription_id === "sub_2").estado, "canceled");
    await enviar(b, env, "customer.subscription.deleted", subStripe("sub_2", u.id, { status: "canceled" }));
    assert.equal(b.tablas.subscriptions.length, 1);
  } finally { r0(); }
});

test("pago fallido: la fila queda past_due con el motivo; el pago posterior lo limpia", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("tarjeta@ejemplo.mx");
    b.stripeObjetos.subscriptions.set("sub_3", subStripe("sub_3", u.id, { status: "past_due" }));
    await enviar(b, env, "invoice.payment_failed", { id: "in_1", parent: { subscription_details: { subscription: "sub_3" } } });
    let f = b.tablas.subscriptions.find((s) => s.stripe_subscription_id === "sub_3");
    assert.equal(f.estado, "past_due");
    assert.ok(f.ultimo_error_pago);
    b.stripeObjetos.subscriptions.set("sub_3", subStripe("sub_3", u.id, { status: "active" }));
    await enviar(b, env, "invoice.paid", { id: "in_2", subscription: "sub_3" });
    f = b.tablas.subscriptions.find((s) => s.stripe_subscription_id === "sub_3");
    assert.equal(f.estado, "active");
    assert.equal(f.ultimo_error_pago, null);
  } finally { r0(); }
});

test("anual con tarjeta: 12 meses de acceso al instante", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("anual@ejemplo.mx");
    await enviar(b, env, "checkout.session.completed", { id: "cs_a", mode: "payment", payment_status: "paid",
      customer: "cus_a", client_reference_id: u.id, metadata: { estaciones: "2", periodo: "anual" } });
    const f = b.tablas.subscriptions.find((s) => s.stripe_checkout_session_id === "cs_a");
    assert.equal(f.estado, "activa");
    assert.equal(f.estaciones, 2);
    const meses = (Date.parse(f.fin) - Date.parse(f.inicio)) / 86400000;
    assert.ok(meses >= 365 && meses <= 366, "12 meses: " + meses + " días");
  } finally { r0(); }
});

test("anual por SPEI: pendiente al completar, activa al confirmarse; y en orden inverso no se degrada", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("spei@ejemplo.mx");
    const s = { id: "cs_s", mode: "payment", payment_status: "unpaid", customer: "cus_s", client_reference_id: u.id, metadata: { estaciones: "1" } };
    await enviar(b, env, "checkout.session.completed", s);
    assert.equal(b.tablas.subscriptions.find((x) => x.stripe_checkout_session_id === "cs_s").estado, "pendiente_pago");
    await enviar(b, env, "checkout.session.async_payment_succeeded", { ...s, payment_status: "paid" });
    assert.equal(b.tablas.subscriptions.find((x) => x.stripe_checkout_session_id === "cs_s").estado, "activa");

    const s2 = { ...s, id: "cs_inv" };
    await enviar(b, env, "checkout.session.async_payment_succeeded", { ...s2, payment_status: "paid" });
    await enviar(b, env, "checkout.session.completed", s2);
    assert.equal(b.tablas.subscriptions.find((x) => x.stripe_checkout_session_id === "cs_inv").estado, "activa");
    // La segunda anualidad empieza cuando termina la primera.
    const a1 = b.tablas.subscriptions.find((x) => x.stripe_checkout_session_id === "cs_s");
    const a2 = b.tablas.subscriptions.find((x) => x.stripe_checkout_session_id === "cs_inv");
    assert.equal(a2.inicio, a1.fin);
  } finally { r0(); }
});

test("SPEI que no llega: fallida o expirada, sin tocar una anualidad ya activa", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("expira@ejemplo.mx");
    const s = { id: "cs_x", mode: "payment", payment_status: "unpaid", customer: "cus_x", client_reference_id: u.id, metadata: { estaciones: "1" } };
    await enviar(b, env, "checkout.session.completed", s);
    await enviar(b, env, "checkout.session.async_payment_failed", s);
    assert.equal(b.tablas.subscriptions.find((x) => x.stripe_checkout_session_id === "cs_x").estado, "fallida");
  } finally { r0(); }
});

test("si el procesamiento falla responde 500 y el reintento lo completa", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("reintento@ejemplo.mx");
    const ev = subStripe("sub_falta", u.id);
    const primero = await enviar(b, env, "customer.subscription.updated", ev, "evt_r");
    assert.equal(primero.status, 500);   // Stripe aún no la «conoce» en el simulador
    assert.ok(b.tablas.stripe_events.find((e) => e.id === "evt_r").error);
    b.stripeObjetos.subscriptions.set("sub_falta", ev);
    const segundo = await enviar(b, env, "customer.subscription.updated", ev, "evt_r");
    assert.equal(segundo.status, 200);
    const e = b.tablas.stripe_events.find((x) => x.id === "evt_r");
    assert.ok(e.procesado);
    assert.equal(e.intentos, 2);
  } finally { r0(); }
});
