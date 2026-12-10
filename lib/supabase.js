/* Cliente mínimo de Supabase para el servidor (Cloudflare Pages Functions).
   Sin dependencias: PostgREST y GoTrue por fetch.

   La service role key (o la nueva "secret key") NUNCA sale del servidor. */

import { ErrorHttp } from "./http.js";

function base(env) {
  return String(env.SUPABASE_URL || "").replace(/\/+$/, "");
}

/* Encabezados con la llave de servicio. Las llaves nuevas (sb_secret_...) no
   son JWT: van solo en `apikey`. Las heredadas (eyJ...) también como Bearer. */
function encabezadosServicio(env, extra = {}) {
  const k = env.SUPABASE_SERVICE_ROLE_KEY;
  const h = { apikey: k, ...extra };
  if (String(k).startsWith("eyJ")) h.Authorization = "Bearer " + k;
  return h;
}

/* Valida el token de sesión preguntándole a Supabase Auth. Funciona igual con
   llaves de firma simétricas o asimétricas y no consume CPU en el Worker
   (es espera de red). Devuelve { id, email } o null. */
export async function usuarioDesdeToken(env, token) {
  if (!token || token.length < 20 || token.length > 4096) return null;
  const r = await fetch(base(env) + "/auth/v1/user", {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: "Bearer " + token }
  });
  if (r.status === 401 || r.status === 403) return null;
  if (!r.ok) throw new ErrorHttp(502, "auth_no_disponible", "No se pudo validar la sesión.");
  const u = await r.json();
  if (!u || !u.id) return null;
  return { id: u.id, email: (u.email || "").toLowerCase() };
}

/* Extrae el token de Authorization: Bearer, o de la cookie `lbg_at` cuando se
   permite (solo descargas GET de datos, que el tablero hace con <a href>). */
export function tokenDeRequest(request, { permitirCookie = false } = {}) {
  const h = request.headers.get("Authorization") || "";
  if (h.toLowerCase().startsWith("bearer ")) return h.slice(7).trim();
  if (permitirCookie) {
    const c = request.headers.get("Cookie") || "";
    const m = /(?:^|;\s*)lbg_at=([^;]+)/.exec(c);
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}

export async function exigirUsuario(env, request, opciones) {
  const token = tokenDeRequest(request, opciones);
  if (!token) throw new ErrorHttp(401, "sin_sesion", "Inicia sesión para continuar.");
  const u = await usuarioDesdeToken(env, token);
  if (!u) throw new ErrorHttp(401, "sesion_invalida", "Tu sesión expiró. Vuelve a entrar.");
  return u;
}

/* ---------- PostgREST con la llave de servicio ---------- */

async function rest(env, metodo, ruta, { cuerpo, prefer, query } = {}) {
  const url = base(env) + "/rest/v1/" + ruta + (query ? "?" + query : "");
  const h = encabezadosServicio(env, { "Content-Type": "application/json", Accept: "application/json" });
  if (prefer) h.Prefer = prefer;
  const r = await fetch(url, { method: metodo, headers: h, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const texto = await r.text();
  let datos = null;
  try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
  if (!r.ok) {
    const e = new ErrorHttp(r.status === 409 ? 409 : 502, "base_de_datos",
      "Error de base de datos.", { detalle_db: datos && datos.code ? datos.code : undefined });
    e.db = datos;
    e.dbStatus = r.status;
    throw e;
  }
  return datos;
}

export function db(env) {
  return {
    seleccionar: (tabla, query) => rest(env, "GET", tabla, { query }),
    insertar: (tabla, filas, { ignorarDuplicados = false, conflicto } = {}) =>
      rest(env, "POST", tabla, {
        cuerpo: filas,
        query: conflicto ? "on_conflict=" + encodeURIComponent(conflicto) : undefined,
        prefer: "return=representation" + (ignorarDuplicados ? ",resolution=ignore-duplicates" : "")
      }),
    upsert: (tabla, filas, conflicto) =>
      rest(env, "POST", tabla, {
        cuerpo: filas,
        query: "on_conflict=" + encodeURIComponent(conflicto),
        prefer: "return=representation,resolution=merge-duplicates"
      }),
    actualizar: (tabla, query, cambios) =>
      rest(env, "PATCH", tabla, { query, cuerpo: cambios, prefer: "return=representation" }),
    borrar: (tabla, query) => rest(env, "DELETE", tabla, { query, prefer: "return=representation" }),
    rpc: (fn, args) => rest(env, "POST", "rpc/" + fn, { cuerpo: args || {} })
  };
}

/* PostgREST: valor literal para un filtro eq. */
export function eq(v) {
  return "eq." + encodeURIComponent(String(v));
}

/* ---------- Administración de usuarios (scripts y miembros) ---------- */

export async function usuarioPorCorreo(env, email) {
  const id = await db(env).rpc("usuario_por_correo", { p_email: email });
  return id || null;
}

/* Crea el usuario ya confirmado (sin enviar correo). Para altas de cortesía. */
export async function crearUsuario(env, email) {
  const r = await fetch(base(env) + "/auth/v1/admin/users", {
    method: "POST",
    headers: encabezadosServicio(env, { "Content-Type": "application/json" }),
    body: JSON.stringify({ email, email_confirm: true })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorHttp(502, "auth_admin", "No se pudo crear el usuario: " + (d.msg || d.message || r.status));
  return d.id;
}

/* Envía la invitación por correo (requiere SMTP propio configurado en Supabase). */
export async function invitarUsuario(env, email, redirigirA) {
  const r = await fetch(base(env) + "/auth/v1/invite", {
    method: "POST",
    headers: encabezadosServicio(env, { "Content-Type": "application/json" }),
    body: JSON.stringify({ email, data: {}, ...(redirigirA ? { redirect_to: redirigirA } : {}) })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErrorHttp(502, "auth_admin", "No se pudo enviar la invitación: " + (d.msg || d.message || r.status));
  return d.id || null;
}
