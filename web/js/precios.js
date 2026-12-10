/* =====================================================================
   LB GAS 23 · Lista de precios — FUENTE ÚNICA
   ---------------------------------------------------------------------
   Lista definida el 16 de octubre de 2026: $1,500 la primera estación,
   $700 por cada sucursal adicional y, a partir de la sexta, el precio deja
   de subir. Anualidad anticipada con ~20% de descuento. Todo más IVA.
   Sin cargo de implementación.

   La importan, sin copiarla:
     · functions/   → valida lo que pide el checkout y lo que muestra /api/publico
     · scripts/stripe_configurar.mjs → crea los precios en Stripe con estos montos
     · web/js/cuenta.js y web/js/calculadora.js → lo que ve el cliente

   Si cambia la lista: se edita AQUÍ, se corre otra vez
   `node scripts/stripe_configurar.mjs` (crea precios nuevos; Stripe no deja
   cambiar el monto de un precio existente) y se actualizan las variables
   STRIPE_PRICE_*. La tabla estática de la landing (index.html, sección
   #planes) la vigila tests/precios.test.mjs: si no coincide, la prueba falla.

   La licencia de comercializadora ($8,500/mes o $55,000/año) es otro
   producto y NO está aquí: se vende con propuesta, no en autoservicio.
   ===================================================================== */

export const PRECIOS = {
  vigencia: "16 de octubre de 2026",
  moneda: "MXN",
  ivaTasa: 0.16,
  /* Más de esto es cotización: el checkout lo rechaza. */
  maxAutoservicio: 15,
  /* Montos SIN IVA, en pesos. `hasta` = número máximo de estaciones del tramo. */
  mensual: [
    { hasta: 1, monto: 1500 },
    { hasta: 2, monto: 2200 },
    { hasta: 3, monto: 2900 },
    { hasta: 4, monto: 3600 },
    { hasta: 5, monto: 4300 },
    { hasta: 15, monto: 5000 }
  ],
  anual: [
    { hasta: 1, monto: 14400 },
    { hasta: 2, monto: 21000 },
    { hasta: 3, monto: 27500 },
    { hasta: 4, monto: 34500 },
    { hasta: 5, monto: 41000 },
    { hasta: 15, monto: 48000 }
  ]
};

/* Devuelve el tramo que corresponde a `n` estaciones, o null si es cotización. */
export function tramo(periodo, n) {
  const lista = PRECIOS[periodo];
  const k = Number(n);
  if (!lista || !Number.isInteger(k) || k < 1 || k > PRECIOS.maxAutoservicio) return null;
  for (const t of lista) if (k <= t.hasta) return t;
  return null;
}

/* Monto sin IVA en pesos, o null si es cotización o la entrada no es válida. */
export function precio(periodo, n) {
  const t = tramo(periodo, n);
  return t ? t.monto : null;
}

/* Nombre del tramo anual, que es también el sufijo de la variable de entorno
   STRIPE_PRICE_ANUAL_<sufijo> y el lookup_key del precio en Stripe. */
export function sufijoAnual(n) {
  const t = tramo("anual", n);
  if (!t) return null;
  return t.hasta <= 5 ? String(t.hasta) : "6A15";
}

export function conIva(monto) {
  return Math.round(monto * (1 + PRECIOS.ivaTasa) * 100) / 100;
}

export function formatoPesos(monto) {
  return "$" + Number(monto).toLocaleString("es-MX", {
    minimumFractionDigits: monto % 1 ? 2 : 0,
    maximumFractionDigits: 2
  });
}
