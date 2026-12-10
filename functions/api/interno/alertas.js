/* /api/interno/alertas — SOLO para el trabajo diario de GitHub Actions
   (scripts/alertas_suscriptores.py). Se autentica con ALERTAS_TOKEN, un
   secreto compartido; ningún navegador lo usa.

     GET                                          → cuentas a procesar
     POST { accion: "reservar", user_id, fecha_corte }  → { id } o { ya: true }
     POST { accion: "cerrar", id, estado, destinatarios, resumen, error }

   La reserva es la idempotencia: una fila por cuenta y corte (restricción
   única). Un envío «fallido» se puede reservar de nuevo; uno «enviado» o
   «sin_novedad», no. */

import { json, manejar, leerJson, requerirEnv, ErrorHttp } from "../../../lib/http.js";
import { db, eq } from "../../../lib/supabase.js";
import { cuentasParaAlertas } from "../../../lib/alertas.js";

function igual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

function autorizar(request, env) {
  requerirEnv(env, ["ALERTAS_TOKEN", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
  if (String(env.ALERTAS_TOKEN).length < 32) {
    throw new ErrorHttp(503, "configuracion_incompleta", "ALERTAS_TOKEN debe tener al menos 32 caracteres.");
  }
  const h = request.headers.get("Authorization") || "";
  if (!igual(h, "Bearer " + env.ALERTAS_TOKEN)) throw new ErrorHttp(401, "no_autorizado", "No autorizado.");
}

const lista = (ids) => "in.(" + ids.map((x) => encodeURIComponent(x)).join(",") + ")";

export const onRequestGet = manejar(async ({ request, env }) => {
  autorizar(request, env);
  const base = db(env);
  const configs = await base.seleccionar("alertas_config", "activo=eq.true&select=*") || [];
  if (!configs.length) return json({ cuentas: [] });
  const ids = configs.map((c) => c.user_id);
  const [subs, perfiles, miembros] = await Promise.all([
    base.seleccionar("subscriptions", "user_id=" + lista(ids) + "&select=*"),
    base.seleccionar("profiles", "id=" + lista(ids) + "&select=id,email,nombre,empresa"),
    base.seleccionar("miembros", "titular_id=" + lista(ids) + "&select=titular_id,email,user_id")
  ]);
  return json({ cuentas: cuentasParaAlertas({ configs, subs, perfiles, miembros }, env) });
});

const ESTADOS_CIERRE = new Set(["enviado", "fallido", "sin_novedad"]);

export const onRequestPost = manejar(async ({ request, env }) => {
  autorizar(request, env);
  const e = await leerJson(request, 65536);
  const base = db(env);
  if (e.accion === "reservar") {
    if (!e.user_id || !/^\d{4}-\d{2}-\d{2}$/.test(String(e.fecha_corte || ""))) {
      throw new ErrorHttp(400, "datos_invalidos", "Faltan user_id o fecha_corte.");
    }
    const ins = await base.insertar("alertas_envios", [{ user_id: e.user_id, fecha_corte: e.fecha_corte, estado: "enviando" }],
      { ignorarDuplicados: true, conflicto: "user_id,fecha_corte" });
    if (ins && ins.length) return json({ id: ins[0].id });
    const prev = await base.seleccionar("alertas_envios",
      "user_id=" + eq(e.user_id) + "&fecha_corte=" + eq(e.fecha_corte) + "&select=id,estado");
    if (prev && prev[0] && prev[0].estado === "fallido") {
      await base.actualizar("alertas_envios", "id=" + eq(prev[0].id), { estado: "enviando", error: null });
      return json({ id: prev[0].id, reintento: true });
    }
    return json({ ya: true, estado: prev && prev[0] ? prev[0].estado : null });
  }
  if (e.accion === "cerrar") {
    if (!e.id || !ESTADOS_CIERRE.has(e.estado)) throw new ErrorHttp(400, "datos_invalidos", "Cierre no válido.");
    await base.actualizar("alertas_envios", "id=" + eq(e.id), {
      estado: e.estado,
      destinatarios: Array.isArray(e.destinatarios) ? e.destinatarios.slice(0, 20) : [],
      resumen: e.resumen || null,
      error: e.error ? String(e.error).slice(0, 1000) : null
    });
    return json({ ok: true });
  }
  throw new ErrorHttp(400, "accion_desconocida", "Acción no reconocida.");
});
