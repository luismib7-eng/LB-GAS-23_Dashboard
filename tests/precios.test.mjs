import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PRECIOS, precio, tramo, sufijoAnual, conIva } from "../web/js/precios.js";

test("lista del 16 de octubre: mensual y anual por número de estaciones", () => {
  const esperado = { 1: [1500, 14400], 2: [2200, 21000], 3: [2900, 27500], 4: [3600, 34500],
    5: [4300, 41000], 6: [5000, 48000], 10: [5000, 48000], 15: [5000, 48000] };
  for (const [n, [m, a]] of Object.entries(esperado)) {
    assert.equal(precio("mensual", Number(n)), m, "mensual " + n);
    assert.equal(precio("anual", Number(n)), a, "anual " + n);
  }
});

test("la regla $1,500 + $700 por sucursal, tope en la sexta, se cumple", () => {
  for (let n = 1; n <= 15; n++) {
    const regla = 1500 + 700 * (Math.min(n, 6) - 1);
    assert.equal(precio("mensual", n), regla, "n=" + n);
  }
});

test("16 o más, cero, fracciones y basura son cotización o inválidos", () => {
  for (const n of [0, 16, 100, 1.5, -1, "x", null]) {
    assert.equal(precio("mensual", n), null);
    assert.equal(precio("anual", n), null);
  }
  assert.equal(tramo("semanal", 1), null);
});

test("sufijo del precio anual por tramo", () => {
  assert.equal(sufijoAnual(1), "1");
  assert.equal(sufijoAnual(5), "5");
  assert.equal(sufijoAnual(6), "6A15");
  assert.equal(sufijoAnual(15), "6A15");
  assert.equal(sufijoAnual(16), null);
});

test("IVA 16% redondeado a centavos", () => {
  assert.equal(conIva(1500), 1740);
  assert.equal(conIva(14400), 16704);
});

test("la anualidad más baja con IVA rebasa el tope de OXXO ($10,000): por eso no se ofrece", () => {
  assert.ok(conIva(PRECIOS.anual[0].monto) > 10000);
});

test("la tabla estática de la landing coincide con precios.js", () => {
  const html = fs.readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const tabla = html.slice(html.indexOf('<table class="tier">'), html.indexOf("</table>", html.indexOf('<table class="tier">')));
  const filas = [...tabla.matchAll(/<tr[^>]*><td>([^<]+)<\/td><td>\$([\d,]+)<\/td><td>\$([\d,]+)<\/td><\/tr>/g)];
  assert.ok(filas.length >= 5, "se esperaban filas de precios en la tabla");
  for (const f of filas) {
    const n = Number(f[1].split(" ")[0]);
    const num = (s) => Number(s.replace(/,/g, ""));
    assert.equal(num(f[2]), precio("mensual", n), "mensual de " + f[1]);
    assert.equal(num(f[3]), precio("anual", n), "anual de " + f[1]);
  }
  assert.ok(html.includes('<span class="mono">$1,500</span><small>MXN al mes + IVA</small>'));
  assert.ok(html.includes('Anual anticipado: <span class="mono">$14,400</span>'));
});
