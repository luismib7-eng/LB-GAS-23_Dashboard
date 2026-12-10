/* Procesamiento de eventos de Stripe → tabla subscriptions.

   Principios:
   1. IDEMPOTENCIA. Cada evento se registra en stripe_events por su id. Un
      evento ya procesado se responde 200 sin tocar nada. Uno que falló a
      medias se vuelve a procesar completo en el reintento de Stripe.
   2. EL ESTADO SE LEE DE STRIPE, NO DEL EVENTO. Para suscripciones se pide la
      suscripción actual a la API y se escribe eso. Así no importa el orden en
      que lleguen los eventos (Stripe no garantiza orden): el último en
      procesarse siempre escribe el estado verdadero.
   3. LOS PAGOS ANUALES SE OTORGAN UNA SOLA VEZ por sesión de Checkout
      (columna única stripe_checkout_session_id). */

import { db, eq } from "./supabase.js";
import { stripe, finDePeriodo, inicioDePeriodo, suscripcionDeFactura } from "./stripe.js";

const iso = (seg) => (seg ? new Date(seg * 1000).toISOString() : null);

function sumarMeses(fecha, meses) {
  const d = new Date(fecha.getTime());
  const dia = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + meses);
  // 31 de enero + 1 mes no debe caer en marzo.
  if (d.getUTCDate() < dia) d.setUTCDate(0);
  return d;
}

async function usuarioDeCliente(env, customerId) {
  if (!customerId) return null;
  const f = await db(env).seleccionar("profiles", "stripe_customer_id=" + eq(customerId) + "&select=id");
  return f && f[0] ? f[0].id : null;
}

async function ligarCliente(env, userId, customerId) {
  if (!userId || !customerId) return;
  await db(env).actualizar("profiles", "id=" + eq(userId) + "&stripe_customer_id=is.null",
    { stripe_customer_id: customerId });
}

export async function sincronizarSuscripcion(env, subId, userIdPista) {
  const sub = await stripe(env, "GET", "/subscriptions/" + encodeURIComponent(subId));
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer && sub.customer.id;
  const userId = (sub.metadata && sub.metadata.user_id) || userIdPista || await usuarioDeCliente(env, customer);
  if (!userId) {
    // Sin dueño identificable no se puede otorgar acceso. Se registra y se
    // responde 200: reintentar no lo arreglaría. Caso típico: suscripción
    // creada a mano en el Dashboard sin metadata user_id.
    console.warn("[webhook] suscripción sin usuario identificable:", subId);
    return { omitido: "sin_usuario" };
  }
  const item = (sub.items && sub.items.data && sub.items.data[0]) || {};
  const fila = {
    user_id: userId,
    origen: "stripe",
    estado: sub.status,
    periodo: "mensual",
    estaciones: Math.max(1, Number(item.quantity || 1)),
    inicio: iso(inicioDePeriodo(sub)),
    fin: iso(finDePeriodo(sub)),
    cancelar_al_final: !!(sub.cancel_at_period_end || sub.cancel_at),
    stripe_subscription_id: sub.id,
    stripe_price_id: (item.price && item.price.id) || null
  };
  await db(env).upsert("subscriptions", [fila], "stripe_subscription_id");
  await ligarCliente(env, userId, customer);
  return { suscripcion: sub.id, estado: sub.status };
}

/* Registra una compra anual cuyo pago aún no llega (SPEI pendiente). No
   sobrescribe una fila existente: si async_payment_succeeded llegó antes que
   checkout.session.completed, la fila ya está activa y se queda así. */
async function registrarAnualPendiente(env, s, userId) {
  await db(env).insertar("subscriptions", [{
    user_id: userId,
    origen: "anual",
    estado: "pendiente_pago",
    periodo: "anual",
    estaciones: Math.max(1, Number((s.metadata && s.metadata.estaciones) || 1)),
    stripe_checkout_session_id: s.id
  }], { ignorarDuplicados: true, conflicto: "stripe_checkout_session_id" });
  return { anual: s.id, estado: "pendiente_pago" };
}

export async function otorgarAnual(env, s, userId, ahora = new Date()) {
  const base = db(env);
  const existentes = await base.seleccionar("subscriptions",
    "stripe_checkout_session_id=" + eq(s.id) + "&select=id,estado");
  if (existentes && existentes[0] && existentes[0].estado === "activa") {
    return { anual: s.id, estado: "activa", repetido: true };
  }
  // Si ya tiene otra anualidad vigente, la nueva empieza cuando termina esa:
  // renovar antes de tiempo no le quita días al cliente.
  const vigentes = await base.seleccionar("subscriptions",
    "user_id=" + eq(userId) + "&origen=eq.anual&estado=eq.activa&select=fin");
  let inicio = ahora;
  for (const v of vigentes || []) {
    if (v.fin && Date.parse(v.fin) > inicio.getTime()) inicio = new Date(Date.parse(v.fin));
  }
  const fin = sumarMeses(inicio, 12);
  const datos = {
    user_id: userId,
    origen: "anual",
    estado: "activa",
    periodo: "anual",
    estaciones: Math.max(1, Number((s.metadata && s.metadata.estaciones) || 1)),
    inicio: inicio.toISOString(),
    fin: fin.toISOString(),
    stripe_checkout_session_id: s.id,
    ultimo_error_pago: null
  };
  await base.upsert("subscriptions", [datos], "stripe_checkout_session_id");
  return { anual: s.id, estado: "activa", fin: datos.fin };
}

async function marcarAnual(env, s, estado, error) {
  await db(env).actualizar("subscriptions",
    "stripe_checkout_session_id=" + eq(s.id) + "&estado=neq.activa",
    { estado, ultimo_error_pago: error || null });
  return { anual: s.id, estado };
}

/* Despacha un evento ya verificado. Devuelve un resumen para la bitácora. */
export async function procesarEvento(env, evento) {
  const o = evento.data && evento.data.object ? evento.data.object : {};
  switch (evento.type) {
    case "checkout.session.completed": {
      const userId = o.client_reference_id || (o.metadata && o.metadata.user_id) ||
        await usuarioDeCliente(env, o.customer);
      if (!userId) return { omitido: "sin_usuario" };
      await ligarCliente(env, userId, o.customer);
      if (o.mode === "subscription" && o.subscription) {
        const id = typeof o.subscription === "string" ? o.subscription : o.subscription.id;
        return sincronizarSuscripcion(env, id, userId);
      }
      if (o.mode === "payment") {
        if (o.payment_status === "paid") return otorgarAnual(env, o, userId);
        return registrarAnualPendiente(env, o, userId);
      }
      return { omitido: "modo_" + o.mode };
    }
    case "checkout.session.async_payment_succeeded": {
      const userId = o.client_reference_id || (o.metadata && o.metadata.user_id) ||
        await usuarioDeCliente(env, o.customer);
      if (!userId) return { omitido: "sin_usuario" };
      return otorgarAnual(env, o, userId);
    }
    case "checkout.session.async_payment_failed":
      return marcarAnual(env, o, "fallida", "El pago por transferencia no se completó.");
    case "checkout.session.expired":
      if (o.mode === "payment") return marcarAnual(env, o, "expirada", null);
      return { omitido: "expirada_sin_efecto" };
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return sincronizarSuscripcion(env, o.id, o.metadata && o.metadata.user_id);
    case "invoice.payment_failed": {
      const subId = suscripcionDeFactura(o);
      if (!subId) return { omitido: "factura_sin_suscripcion" };
      const r = await sincronizarSuscripcion(env, subId, null);
      const motivo = (o.last_finalization_error && o.last_finalization_error.message) ||
        "El cobro de la mensualidad fue rechazado.";
      await db(env).actualizar("subscriptions", "stripe_subscription_id=" + eq(subId),
        { ultimo_error_pago: motivo });
      return r;
    }
    case "invoice.paid": {
      const subId = suscripcionDeFactura(o);
      if (!subId) return { omitido: "factura_sin_suscripcion" };
      const r = await sincronizarSuscripcion(env, subId, null);
      await db(env).actualizar("subscriptions", "stripe_subscription_id=" + eq(subId),
        { ultimo_error_pago: null });
      return r;
    }
    default:
      return { omitido: "tipo_no_manejado" };
  }
}

/* Reserva el evento en la bitácora. Devuelve false si ya estaba procesado. */
export async function reservarEvento(env, evento) {
  const base = db(env);
  const ins = await base.insertar("stripe_events", [{ id: evento.id, tipo: evento.type }],
    { ignorarDuplicados: true, conflicto: "id" });
  if (ins && ins.length) return true;               // primera vez
  const prev = await base.seleccionar("stripe_events", "id=" + eq(evento.id) + "&select=procesado,intentos");
  if (prev && prev[0] && prev[0].procesado) return false;   // duplicado ya aplicado
  await base.actualizar("stripe_events", "id=" + eq(evento.id),
    { intentos: ((prev && prev[0] && prev[0].intentos) || 1) + 1 });
  return true;                                       // reintento de uno que falló
}

export async function cerrarEvento(env, evento, error) {
  await db(env).actualizar("stripe_events", "id=" + eq(evento.id),
    error ? { error: String(error).slice(0, 1000) } : { procesado: new Date().toISOString(), error: null });
}
