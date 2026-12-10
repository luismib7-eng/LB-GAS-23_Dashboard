/* Reglas de las alertas por correo. Las usan /api/alertas (lo que configura
   el cliente) y /api/interno/alertas (la lista que procesa el trabajo diario).
   El acceso se decide con elegirFila() de lib/acceso.js: una sola regla. */

import { elegirFila } from "./acceso.js";

/* Formatos de permiso que conviven en el padrón: PL/XXXXX/EXP/ES/AAAA y
   CNE/PL/XXX/EXP/ES/AAAA. */
export const RX_PERMISO = /^(CNE\/)?PL\/\d{1,6}\/EXP\/ES\/\d{4}$/;

export function normalizarPermiso(p) {
  return String(p || "").replace(/\s+/g, "").toUpperCase();
}

/* ¿Esta fila de acceso incluye alertas? Las alertas son parte del servicio
   contratado: la prueba gratis no las trae, salvo ALERTAS_EN_PRUEBA=si. */
export function filaConAlertas(fila, env) {
  if (!fila) return false;
  if (fila.origen === "prueba") return String(env.ALERTAS_EN_PRUEBA || "").toLowerCase() === "si";
  return true;
}

export function umbralValido(u) {
  const x = Number(u);
  return Number.isFinite(x) && x >= 0.01 && x <= 5 ? Math.round(x * 100) / 100 : null;
}

/* Arma la lista de cuentas que el trabajo diario debe procesar, a partir de
   las tablas ya leídas en bloque. Pura: se prueba sin base de datos. */
export function cuentasParaAlertas({ configs, subs, perfiles, miembros }, env, ahora = Date.now()) {
  const subsPor = new Map(), perfilPor = new Map(), miembrosPor = new Map();
  for (const s of subs || []) { if (!subsPor.has(s.user_id)) subsPor.set(s.user_id, []); subsPor.get(s.user_id).push(s); }
  for (const p of perfiles || []) perfilPor.set(p.id, p);
  for (const m of miembros || []) { if (!miembrosPor.has(m.titular_id)) miembrosPor.set(m.titular_id, []); miembrosPor.get(m.titular_id).push(m); }

  const out = [];
  for (const c of configs || []) {
    if (!c.activo) continue;
    const fila = elegirFila(subsPor.get(c.user_id) || [], ahora);
    if (!filaConAlertas(fila, env)) continue;
    const permisos = [...new Set((c.permisos || []).map(normalizarPermiso).filter((p) => RX_PERMISO.test(p)))]
      .slice(0, fila.estaciones);
    if (!permisos.length) continue;
    const perfil = perfilPor.get(c.user_id) || {};
    const destinatarios = [];
    if (perfil.email) destinatarios.push(perfil.email.toLowerCase());
    if (c.incluir_miembros) {
      for (const m of miembrosPor.get(c.user_id) || []) {
        const e = String(m.email || "").toLowerCase();
        if (e && !destinatarios.includes(e)) destinatarios.push(e);
      }
    }
    if (!destinatarios.length) continue;
    out.push({
      user_id: c.user_id,
      destinatarios,
      permisos,
      umbral: Number(c.umbral || 0.1),
      radio_km: Number(fila.radio_km || 5),
      nombre: perfil.empresa || perfil.nombre || ""
    });
  }
  return out;
}
