/* GET /api/config — configuración del tablero para ESTE usuario. El tablero
   la mezcla sobre su window.APP_CONFIG antes de arrancar (web/app/arranque.js).
   Sustituye lo que preparar_cliente.py inyectaba por instancia: fuentes de
   datos, tope de estaciones (MIS_MAX), radio y encuadre. Lo demás (topes de la
   Estrategia, leyenda metodológica, logotipo) se queda como viene en el
   index.html, sin tocarse. */

import { json, manejar, requerirEnv, ErrorHttp } from "../../lib/http.js";
import { exigirUsuario } from "../../lib/supabase.js";
import { resolverAcceso } from "../../lib/acceso.js";

export const onRequestGet = manejar(async ({ request, env }) => {
  requerirEnv(env, ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]);
  const u = await exigirUsuario(env, request);
  const a = await resolverAcceso(env, u.id);
  if (!a.activo) {
    throw new ErrorHttp(402, a.motivo === "vencido" ? "acceso_vencido" : "sin_suscripcion",
      a.motivo === "vencido" ? "Tu acceso terminó. Renueva desde tu cuenta." : "Tu cuenta no tiene un plan activo.");
  }
  if (a.sinAlcance) {
    throw new ErrorHttp(409, "sin_alcance", "Elige en tu cuenta las entidades que quieres monitorear.");
  }
  const d = "/api/datos/";
  return json({
    SHEET_CSV_URL: "", CSV_URL: "", XML_URL: "",
    FALLBACK_CSV: d + "fallback.csv",
    CATALOG_CSV: d + "catalogo_estaciones.csv",
    DENUE_CSV: d + "denue.csv",
    CONDUCTA_CSV: d + "conducta.csv",
    HISTORY_CSV: d + "historico.csv",
    HISTORY_XLSX: d + "historico.xlsx",
    REPORT_CSV: d + "reporte_mercado.csv",
    TAR_CSV: "",
    MIS_MAX: a.estaciones,
    RADIO_KM: a.radioKm,
    ESTADO_POR_DEFECTO: a.estados.length === 1 ? a.estados[0] : "",
    // Más de 2,500 puntos solo hacen falta en vista nacional (ver MAPA_MAX_PUNTOS en index.html).
    MAPA_MAX_PUNTOS: a.nacional ? 16000 : 2500,
    _ACCESO: {
      origen: a.origen, fin: a.fin, estaciones: a.estaciones,
      alcance: a.nacional ? "Nacional" : a.estados.join(", ")
    }
  });
});
