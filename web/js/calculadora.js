/* Calculadora de la sección Planes y datos públicos de la landing.
   Los montos salen de precios.js, la misma lista con la que se crean los
   precios en Stripe. Sin JavaScript, el formulario igual envía a /cuenta/. */

import { precio, conIva, formatoPesos, PRECIOS } from "./precios.js";

const n = document.getElementById("calcN");
const nOut = document.getElementById("calcNOut");
const monto = document.getElementById("calcMonto");
const detalle = document.getElementById("calcDetalle");
const form = document.getElementById("calculadora");

function periodo() {
  const r = form && form.querySelector('input[name="periodo"]:checked');
  return r ? r.value : "mensual";
}

function pintar() {
  if (!n) return;
  const k = Number(n.value);
  const p = periodo();
  const m = precio(p, k);
  nOut.textContent = String(k);
  if (m === null) {
    monto.textContent = "Cotización";
    detalle.textContent = "";
    return;
  }
  monto.textContent = formatoPesos(m);
  const sufijo = p === "mensual" ? "MXN al mes + IVA" : "MXN al año + IVA";
  detalle.textContent = sufijo + " · " + formatoPesos(conIva(m)) + " con IVA";
  if (p === "anual") {
    const doce = precio("mensual", k) * 12;
    if (doce > m) detalle.textContent += " · ahorras " + formatoPesos(doce - m) + " frente a 12 mensualidades";
  }
}

if (n && form) {
  n.max = String(PRECIOS.maxAutoservicio);
  n.addEventListener("input", pintar);
  form.addEventListener("change", pintar);
  pintar();
}

/* Días de prueba y enlace de demo, desde la configuración del servidor. Si
   la API no responde, la página conserva sus textos por omisión. */
fetch("/api/publico", { headers: { Accept: "application/json" } })
  .then((r) => (r.ok ? r.json() : null))
  .then((p) => {
    if (!p) return;
    if (p.diasPrueba > 0) {
      document.querySelectorAll("[data-txt-prueba]").forEach((el) => {
        el.textContent = el.closest(".calc") ? "Probar " + p.diasPrueba + " días gratis" :
          "Crear cuenta y probar " + p.diasPrueba + " días gratis";
      });
    } else {
      document.querySelectorAll("[data-txt-prueba]").forEach((el) => {
        const a = el.closest("a");
        if (a) a.hidden = true;
      });
    }
    if (p.demoUrl && /^https:\/\//.test(p.demoUrl)) {
      document.querySelectorAll("[data-demo]").forEach((a) => { a.href = p.demoUrl; });
    }
  })
  .catch(() => { /* sin API: textos por omisión */ });
