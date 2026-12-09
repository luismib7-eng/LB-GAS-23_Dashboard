/* /api/miembros — usuarios adicionales de una cuenta (sin costo por usuario,
   con tope: subscriptions.max_usuarios o MAX_USUARIOS_POR_CUENTA, contando al
   titular).
     GET    → lista
     POST   { email } → agrega e invita por correo
     DELETE { email } → quita */

import { json, manejar, leerJson, requerirEnv, exigirMismoOrigen, sitio, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario, db, eq, usuarioPorCorreo, invitarUsuario } from "../../lib/supabase.js";
import { resolverAcceso } from "../../lib/acceso.js";

const RX_CORREO = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

async function titularConAcceso(env, request) {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  const u = await exigirUsuario(env, request);
  const a = await resolverAcceso(env, u.id);
  if (!a.activo || !a.esTitular) {
    throw new ErrorHttp(403, "no_titular", "Solo el titular de una cuenta con plan activo administra usuarios.");
  }
  return { u, a };
}

export const onRequestGet = manejar(async ({ request, env }) => {
  const { u, a } = await titularConAcceso(env, request);
  const lista = await db(env).seleccionar("miembros", "titular_id=" + eq(u.id) + "&select=email,user_id,creado&order=creado.asc");
  return json({ miembros: lista || [], max_usuarios: a.maxUsuarios });
});

export const onRequestPost = manejar(async ({ request, env }) => {
  exigirMismoOrigen(request, env);
  const { u, a } = await titularConAcceso(env, request);
  const { email } = await leerJson(request);
  const correo = String(email || "").trim().toLowerCase();
  if (!RX_CORREO.test(correo)) throw new ErrorHttp(400, "correo_invalido", "Correo no válido.");
  if (correo === u.email) throw new ErrorHttp(400, "es_titular", "Ese es tu propio correo.");
  const base = db(env);
  const actuales = await base.seleccionar("miembros", "titular_id=" + eq(u.id) + "&select=email") || [];
  if (actuales.some((m) => m.email === correo)) return json({ ok: true, ya_estaba: true });
  if (actuales.length + 1 >= a.maxUsuarios) {
    throw new ErrorHttp(409, "tope_usuarios", "Tu plan incluye hasta " + a.maxUsuarios + " usuarios, contándote a ti.");
  }
  let id = await usuarioPorCorreo(env, correo);
  let invitado = false;
  if (!id) {
    id = await invitarUsuario(env, correo, sitio(env, request) + "/app/");
    invitado = true;
  }
  await base.insertar("miembros", [{ titular_id: u.id, email: correo, user_id: id || null }],
    { ignorarDuplicados: true, conflicto: "titular_id,email" });
  return json({ ok: true, invitado });
});

export const onRequestDelete = manejar(async ({ request, env }) => {
  exigirMismoOrigen(request, env);
  const { u } = await titularConAcceso(env, request);
  const { email } = await leerJson(request);
  const correo = String(email || "").trim().toLowerCase();
  await db(env).borrar("miembros", "titular_id=" + eq(u.id) + "&email=" + eq(correo));
  return json({ ok: true });
});
