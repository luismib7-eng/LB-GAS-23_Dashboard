/* Utilidades HTTP comunes a todas las funciones de /api. Sin dependencias. */

export class ErrorHttp extends Error {
  constructor(status, codigo, mensaje, extra) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
    this.extra = extra || null;
  }
}

const SIN_CACHE = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff"
};

export function json(datos, status = 200, encabezados = {}) {
  return new Response(JSON.stringify(datos), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SIN_CACHE, ...encabezados }
  });
}

export function errorJson(e) {
  if (e instanceof ErrorHttp) {
    return json({ error: e.codigo, mensaje: e.message, ...(e.extra || {}) }, e.status);
  }
  // Nunca se devuelve el detalle interno al navegador: va al log de Cloudflare.
  console.error("[api] error no controlado:", e && e.stack ? e.stack : e);
  return json({ error: "interno", mensaje: "Error interno. Intenta de nuevo en unos minutos." }, 500);
}

/* Envuelve un manejador para que cualquier excepción salga como JSON. */
export function manejar(fn) {
  return async (ctx) => {
    try {
      return await fn(ctx);
    } catch (e) {
      return errorJson(e);
    }
  };
}

export async function leerJson(request, maxBytes = 16384) {
  const tipo = request.headers.get("Content-Type") || "";
  if (!tipo.toLowerCase().includes("application/json")) {
    throw new ErrorHttp(415, "tipo_no_soportado", "Se esperaba application/json.");
  }
  const texto = await request.text();
  if (texto.length > maxBytes) throw new ErrorHttp(413, "demasiado_grande", "Cuerpo demasiado grande.");
  try {
    return texto ? JSON.parse(texto) : {};
  } catch {
    throw new ErrorHttp(400, "json_invalido", "El cuerpo no es JSON válido.");
  }
}

/* Variables de entorno obligatorias para un endpoint. Si falta alguna, 503
   con el NOMBRE de la variable (nunca su valor), para que el error de
   configuración se vea en lugar de fallar más adelante con algo críptico. */
export function requerirEnv(env, nombres) {
  const faltan = nombres.filter((n) => !env || !env[n] || !String(env[n]).trim());
  if (faltan.length) {
    throw new ErrorHttp(503, "configuracion_incompleta",
      "Falta configurar en el servidor: " + faltan.join(", "), { faltan });
  }
}

/* URL pública del sitio, sin diagonal final. SITIO_URL manda; si falta, se
   usa el origen de la petición (útil en vistas previas de Cloudflare). */
export function sitio(env, request) {
  const s = (env && env.SITIO_URL && String(env.SITIO_URL).trim()) || new URL(request.url).origin;
  return s.replace(/\/+$/, "");
}

/* Solo se aceptan POST de nuestro propio origen. El token viaja en el
   encabezado Authorization (no en cookie) para las escrituras, así que el
   CSRF clásico no aplica; esta revisión es una segunda barrera barata. */
export function exigirMismoOrigen(request, env) {
  const origen = request.headers.get("Origin");
  if (!origen) return;
  const permitido = sitio(env, request);
  const propio = new URL(request.url).origin;
  if (origen !== permitido && origen !== propio) {
    throw new ErrorHttp(403, "origen_no_permitido", "Origen no permitido.");
  }
}
