/* /api/alertas — configuración de las alertas por correo del titular.
     GET  → configuración, límites y últimos envíos
     POST { activo, permisos[], umbral, incluir_miembros } */

import { json, manejar, leerJson, requerirEnv, exigirMismoOrigen, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario, db, eq } from "../../lib/supabase.js";
import { resolverAcceso } from "../../lib/acceso.js";
import { RX_PERMISO, normalizarPermiso, filaConAlertas, umbralValido } from "../../lib/alertas.js";

async function contexto(env, request) {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  const u = await exigirUsuario(env, request);
  const a = await resolverAcceso(env, u.id);
  if (!a.activo) throw new ErrorHttp(402, "sin_suscripcion", "Las alertas requieren un plan activo.");
  if (!a.esTitular) throw new ErrorHttp(403, "no_titular", "Las alertas las configura el titular de la cuenta.");
  if (!filaConAlertas(a.fila, env)) {
    throw new ErrorHttp(403, "requiere_plan", "Las alertas por correo de tus estaciones y su radio se activan al contratar un plan.");
  }
  return { u, a };
}

export const onRequestGet = manejar(async ({ request, env }) => {
  const { u, a } = await contexto(env, request);
  const base = db(env);
  const [conf, envios] = await Promise.all([
    base.seleccionar("alertas_config", "user_id=" + eq(u.id) + "&select=*"),
    base.seleccionar("alertas_envios", "user_id=" + eq(u.id) +
      "&select=fecha_corte,estado,destinatarios,resumen,creado&order=fecha_corte.desc&limit=10")
  ]);
  const c = (conf && conf[0]) || { activo: false, permisos: [], umbral: 0.1, incluir_miembros: false };
  return json({
    config: { activo: !!c.activo, permisos: c.permisos || [], umbral: Number(c.umbral), incluir_miembros: !!c.incluir_miembros },
    max_estaciones: a.estaciones,
    radio_km: a.radioKm,
    correo: u.email,
    envios: envios || []
  });
});

export const onRequestPost = manejar(async ({ request, env }) => {
  exigirMismoOrigen(request, env);
  const { u, a } = await contexto(env, request);
  const e = await leerJson(request);
  const permisos = [];
  for (const p of Array.isArray(e.permisos) ? e.permisos : []) {
    const n = normalizarPermiso(p);
    if (!RX_PERMISO.test(n)) throw new ErrorHttp(400, "permiso_invalido", "Permiso con formato no válido: " + String(p).slice(0, 40));
    if (!permisos.includes(n)) permisos.push(n);
  }
  if (permisos.length > a.estaciones) {
    throw new ErrorHttp(400, "demasiadas_estaciones", "Tu plan incluye " + a.estaciones + " estación(es) para alertas.");
  }
  const umbral = umbralValido(e.umbral === undefined ? 0.1 : e.umbral);
  if (umbral === null) throw new ErrorHttp(400, "umbral_invalido", "El cambio mínimo debe estar entre $0.01 y $5.00.");
  const fila = { user_id: u.id, activo: e.activo !== false, permisos, umbral, incluir_miembros: !!e.incluir_miembros };
  await db(env).upsert("alertas_config", [fila], "user_id");
  return json({ ok: true, config: fila });
});
