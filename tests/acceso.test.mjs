import { test } from "node:test";
import assert from "node:assert/strict";
import { filaVigente, elegirFila } from "../lib/acceso.js";

const AHORA = Date.parse("2026-12-09T12:00:00Z");
const dia = 86400000;
const iso = (ms) => new Date(ms).toISOString();

test("Stripe: active, trialing y past_due conservan el acceso; canceled y unpaid no", () => {
  const f = (estado) => ({ origen: "stripe", estado, fin: iso(AHORA + 10 * dia) });
  assert.ok(filaVigente(f("active"), AHORA));
  assert.ok(filaVigente(f("trialing"), AHORA));
  assert.ok(filaVigente(f("past_due"), AHORA));
  for (const e of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"]) assert.ok(!filaVigente(f(e), AHORA), e);
});

test("Stripe: 3 días de gracia sobre el fin de periodo por si el webhook tarda", () => {
  assert.ok(filaVigente({ origen: "stripe", estado: "active", fin: iso(AHORA - 2 * dia) }, AHORA));
  assert.ok(!filaVigente({ origen: "stripe", estado: "active", fin: iso(AHORA - 4 * dia) }, AHORA));
});

test("anual, cortesía y prueba: solo «activa» dentro de su vigencia", () => {
  assert.ok(filaVigente({ origen: "anual", estado: "activa", inicio: iso(AHORA - dia), fin: iso(AHORA + dia) }, AHORA));
  assert.ok(!filaVigente({ origen: "anual", estado: "pendiente_pago" }, AHORA));
  assert.ok(!filaVigente({ origen: "prueba", estado: "activa", fin: iso(AHORA - 1) }, AHORA));
  assert.ok(!filaVigente({ origen: "anual", estado: "activa", inicio: iso(AHORA + dia), fin: iso(AHORA + 400 * dia) }, AHORA), "anualidad apilada que aún no empieza");
  assert.ok(filaVigente({ origen: "cortesia", estado: "activa", fin: null }, AHORA), "cortesía sin vencimiento");
  assert.ok(!filaVigente({ origen: "cortesia", estado: "cancelada", fin: null }, AHORA));
});

test("con varias filas vigentes gana la de más estaciones y la pagada sobre la prueba", () => {
  const prueba = { origen: "prueba", estado: "activa", estaciones: 1, fin: iso(AHORA + dia) };
  const pago = { origen: "stripe", estado: "active", estaciones: 1, fin: iso(AHORA + 20 * dia) };
  const grande = { origen: "anual", estado: "activa", estaciones: 6, fin: iso(AHORA + 200 * dia) };
  assert.equal(elegirFila([prueba, pago], AHORA), pago);
  assert.equal(elegirFila([prueba, pago, grande], AHORA), grande);
  assert.equal(elegirFila([{ ...prueba, fin: iso(AHORA - 1) }], AHORA), null);
});
