import { test } from "node:test";
import assert from "node:assert/strict";
import { verificarWebhook, firmar, codificar, finDePeriodo, suscripcionDeFactura } from "../lib/stripe.js";

const SECRETO = "whsec_prueba";
const cuerpo = JSON.stringify({ id: "evt_1", type: "invoice.paid", data: { object: {} } });

test("acepta una firma válida y devuelve el evento", async () => {
  const t = Math.floor(Date.now() / 1000);
  const v1 = await firmar(cuerpo, SECRETO, t);
  const e = await verificarWebhook(cuerpo, "t=" + t + ",v1=" + v1, SECRETO);
  assert.equal(e.id, "evt_1");
});

test("acepta si una de varias firmas v1 coincide (rotación de secreto)", async () => {
  const t = Math.floor(Date.now() / 1000);
  const v1 = await firmar(cuerpo, SECRETO, t);
  await verificarWebhook(cuerpo, "t=" + t + ",v1=" + "0".repeat(64) + ",v1=" + v1, SECRETO);
});

test("rechaza cuerpo alterado, secreto distinto, firma vieja y encabezado ausente", async () => {
  const t = Math.floor(Date.now() / 1000);
  const v1 = await firmar(cuerpo, SECRETO, t);
  await assert.rejects(verificarWebhook(cuerpo + " ", "t=" + t + ",v1=" + v1, SECRETO), { codigo: "firma_invalida" });
  await assert.rejects(verificarWebhook(cuerpo, "t=" + t + ",v1=" + v1, "otro"), { codigo: "firma_invalida" });
  const viejo = t - 301;
  const v1v = await firmar(cuerpo, SECRETO, viejo);
  await assert.rejects(verificarWebhook(cuerpo, "t=" + viejo + ",v1=" + v1v, SECRETO), { codigo: "firma_vencida" });
  await assert.rejects(verificarWebhook(cuerpo, null, SECRETO), { codigo: "firma_ausente" });
  await assert.rejects(verificarWebhook(cuerpo, "basura", SECRETO), { codigo: "firma_invalida" });
});

test("codifica objetos anidados como los espera Stripe", () => {
  const q = codificar({ line_items: [{ price: "p", quantity: 2, tax_rates: ["t"] }], metadata: { a: "b c" }, nada: undefined });
  assert.deepEqual(q, [
    "line_items%5B0%5D%5Bprice%5D=p", "line_items%5B0%5D%5Bquantity%5D=2",
    "line_items%5B0%5D%5Btax_rates%5D%5B0%5D=t", "metadata%5Ba%5D=b%20c"
  ]);
});

test("fin de periodo en la raíz (API vieja) o en las partidas (2025-03-31)", () => {
  assert.equal(finDePeriodo({ current_period_end: 10 }), 10);
  assert.equal(finDePeriodo({ items: { data: [{ current_period_end: 20 }, { current_period_end: 30 }] } }), 30);
  assert.equal(suscripcionDeFactura({ subscription: "sub_1" }), "sub_1");
  assert.equal(suscripcionDeFactura({ parent: { subscription_details: { subscription: "sub_2" } } }), "sub_2");
  assert.equal(suscripcionDeFactura({}), null);
});
