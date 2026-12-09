/* GET /api/datos/<archivo> — los datos del tablero, recortados al alcance de
   la suscripción. Acepta el token en Authorization o en la cookie `lbg_at`
   (esta última solo aquí, porque el botón «Histórico» del tablero descarga
   con un <a href> que no lleva encabezados). */

import { manejar, requerirEnv, ErrorHttp } from "../../../lib/http.js";
import { exigirUsuario } from "../../../lib/supabase.js";
import { resolverAcceso } from "../../../lib/acceso.js";
import { responderArchivo, ARCHIVOS } from "../../../lib/datos.js";

export const onRequestGet = manejar(async ({ request, env, params }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  const archivo = String(params.archivo || "");
  if (!ARCHIVOS.has(archivo)) throw new ErrorHttp(404, "archivo_desconocido", "Archivo no disponible.");
  if (!env.DATOS) throw new ErrorHttp(503, "configuracion_incompleta", "Falta el binding de R2 «DATOS» en el proyecto de Pages.");
  const u = await exigirUsuario(env, request, { permitirCookie: true });
  const a = await resolverAcceso(env, u.id);
  if (!a.activo) throw new ErrorHttp(402, "sin_suscripcion", "Tu cuenta no tiene un plan activo.");
  if (a.sinAlcance) throw new ErrorHttp(409, "sin_alcance", "Elige en tu cuenta las entidades que quieres monitorear.");
  return responderArchivo(env.DATOS, archivo, a);
});
