/* Quién puede ver qué. Una sola función decide el acceso; la usan /api/me,
   /api/config, /api/datos y /api/miembros. Si mañana cambia una regla, cambia
   aquí y en ningún otro lugar (lección de los errores 21–29: dos caminos al
   mismo cálculo terminan divergiendo). */

import { db, eq } from "./supabase.js";
import { normalizarEstado } from "../web/js/estados.js";

/* Status de Stripe que conservan el acceso. past_due mantiene el acceso
   mientras Stripe reintenta el cobro (Smart Retries); al agotar reintentos la
   suscripción pasa a unpaid o canceled y el acceso se corta solo. */
const STRIPE_CON_ACCESO = new Set(["active", "trialing", "past_due"]);

export function filaVigente(f, ahora = Date.now()) {
  if (f.origen === "stripe") {
    if (!STRIPE_CON_ACCESO.has(f.estado)) return false;
    // Margen de 3 días sobre el fin de periodo: el webhook de renovación
    // puede tardar y no se debe cortar a un cliente que sí pagó.
    if (f.fin && Date.parse(f.fin) + 3 * 86400000 < ahora) return false;
    return true;
  }
  if (f.estado !== "activa") return false;
  if (f.inicio && Date.parse(f.inicio) > ahora) return false;
  if (f.fin && Date.parse(f.fin) < ahora) return false;
  return true;
}

/* Orden de preferencia cuando hay varias filas vigentes: la que da más
   estaciones; a igualdad, la de pago antes que la prueba. */
const PESO_ORIGEN = { cortesia: 4, stripe: 3, anual: 3, prueba: 1 };

export function elegirFila(filas, ahora = Date.now()) {
  const vig = filas.filter((f) => filaVigente(f, ahora));
  if (!vig.length) return null;
  vig.sort((a, b) =>
    (b.alcance_nacional ? 1 : 0) - (a.alcance_nacional ? 1 : 0) ||
    b.estaciones - a.estaciones ||
    (PESO_ORIGEN[b.origen] || 0) - (PESO_ORIGEN[a.origen] || 0) ||
    (Date.parse(b.fin || "9999-12-31") - Date.parse(a.fin || "9999-12-31")));
  return vig[0];
}

function limpiarEstados(lista) {
  const out = [];
  for (const e of lista || []) {
    const n = normalizarEstado(e);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/* Calcula el acceso efectivo de un usuario: el suyo o, si es miembro, el de
   su titular. Devuelve siempre un objeto; `activo` dice si puede entrar. */
export async function resolverAcceso(env, userId, ahora = Date.now()) {
  const base = db(env);
  const [propias, perfiles, membresias] = await Promise.all([
    base.seleccionar("subscriptions", "user_id=" + eq(userId) + "&select=*"),
    base.seleccionar("profiles", "id=" + eq(userId) + "&select=*"),
    base.seleccionar("miembros", "user_id=" + eq(userId) + "&select=titular_id"),
  ]);
  const perfil = (perfiles && perfiles[0]) || null;

  let fila = elegirFila(propias || [], ahora);
  let titularId = userId;
  let perfilTitular = perfil;

  if (!fila && membresias && membresias.length) {
    for (const m of membresias) {
      const subs = await base.seleccionar("subscriptions", "user_id=" + eq(m.titular_id) + "&select=*");
      const f = elegirFila(subs || [], ahora);
      if (f) {
        fila = f;
        titularId = m.titular_id;
        const pt = await base.seleccionar("profiles", "id=" + eq(m.titular_id) + "&select=*");
        perfilTitular = (pt && pt[0]) || null;
        break;
      }
    }
  }

  const historial = (propias || []).slice().sort((a, b) => Date.parse(b.creado) - Date.parse(a.creado));

  if (!fila) {
    return {
      activo: false, perfil, titularId: userId, esTitular: true,
      motivo: historial.length ? "vencido" : "sin_suscripcion",
      historial
    };
  }

  const nacional = !!fila.alcance_nacional;
  const estados = nacional ? [] :
    limpiarEstados(fila.estados && fila.estados.length ? fila.estados : (perfilTitular && perfilTitular.estados));

  return {
    activo: true,
    perfil,
    titularId,
    esTitular: titularId === userId,
    fila,
    origen: fila.origen,
    estado: fila.estado,
    periodo: fila.periodo,
    fin: fila.fin,
    cancelarAlFinal: !!fila.cancelar_al_final,
    estaciones: fila.estaciones,
    radioKm: Number(fila.radio_km || 5),
    nacional,
    estados,
    // Sin estados elegidos no hay recorte que servir: el tablero lo explica.
    sinAlcance: !nacional && estados.length === 0,
    maxUsuarios: fila.max_usuarios || Number(env.MAX_USUARIOS_POR_CUENTA || 3),
    historial
  };
}
