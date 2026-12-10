/* Armado de los CSV que recibe cada suscriptor, a partir de los recortes que
   scripts/publicar_r2.py deja en el bucket privado de R2.

   Disposición en R2 (prefijo v1/):
     actual.json                                  → { corte, prefijo } del corte vigente
     cortes/<AAAA-MM-DD>/encabezados/<archivo>    → primera línea del CSV
     cortes/<AAAA-MM-DD>/estados/<clave>/<archivo>→ filas de esa entidad, SIN encabezado
     cortes/<AAAA-MM-DD>/historico/nacional.csv   → filas de ámbito nacional, SIN encabezado
     cortes/<AAAA-MM-DD>/completos/<archivo>      → archivo nacional completo

   El Worker no parsea CSV: concatena flujos (encabezado + cuerpos). Así el
   costo de CPU no depende del tamaño del archivo y el recorte es físico —lo
   que no corresponde al suscriptor nunca sale del bucket—, igual que en
   preparar_cliente.py. */

import { ErrorHttp } from "./http.js";
import { claveEstado } from "../web/js/estados.js";

export const PREFIJO = "v1/";

/* Archivos recortados por entidad. */
export const POR_ESTADO = new Set(["fallback.csv", "catalogo_estaciones.csv", "denue.csv", "conducta.csv"]);
/* Agregados sin identidad de estación: se sirven completos a todo suscriptor
   vigente (preparar_cliente.py ya los copiaba completos a cada instancia). */
export const COMPLETOS = new Set(["reporte_mercado.csv", "historico.xlsx"]);
export const ARCHIVOS = new Set([...POR_ESTADO, ...COMPLETOS, "historico.csv"]);

export async function corteVigente(bucket) {
  const obj = await bucket.get(PREFIJO + "actual.json");
  if (!obj) throw new ErrorHttp(503, "sin_datos", "Todavía no hay un corte publicado en el almacenamiento privado.");
  const a = JSON.parse(await obj.text());
  if (!a || !a.prefijo || !a.corte) throw new ErrorHttp(503, "sin_datos", "El índice del corte vigente está incompleto.");
  return a;
}

/* Lista de llaves de R2 que forman el archivo para este acceso, en orden. */
export function llavesPara(archivo, acceso, prefijoCorte) {
  if (!ARCHIVOS.has(archivo)) return null;
  const p = prefijoCorte;
  if (COMPLETOS.has(archivo) || acceso.nacional) return [{ llave: p + "completos/" + archivo, completo: true }];
  const claves = acceso.estados.map(claveEstado);
  const lista = [{ llave: p + "encabezados/" + archivo, encabezado: true }];
  if (archivo === "historico.csv") lista.push({ llave: p + "historico/nacional.csv" });
  for (const c of claves) lista.push({ llave: p + "estados/" + c + "/" + archivo });
  return lista;
}

const TIPOS = {
  ".csv": "text/csv; charset=utf-8",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
};

/* Devuelve un Response que transmite las piezas en orden sin cargarlas en
   memoria. Una pieza ausente (entidad sin estaciones) se omite; la falta del
   encabezado o de un archivo completo es error: el corte está incompleto. */
export async function responderArchivo(bucket, archivo, acceso) {
  const corte = await corteVigente(bucket);
  const piezas = llavesPara(archivo, acceso, corte.prefijo);
  if (!piezas) throw new ErrorHttp(404, "archivo_desconocido", "Archivo no disponible.");

  const objetos = [];
  for (const pz of piezas) {
    const o = await bucket.get(pz.llave);
    if (!o) {
      if (pz.encabezado || pz.completo) {
        throw new ErrorHttp(503, "corte_incompleto", "El corte vigente no tiene " + archivo + ".");
      }
      continue;
    }
    objetos.push(o);
  }

  const ext = archivo.slice(archivo.lastIndexOf("."));
  const enc = {
    "Content-Type": TIPOS[ext] || "application/octet-stream",
    "Cache-Control": "private, no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "X-Corte": corte.corte
  };
  if (ext === ".xlsx") enc["Content-Disposition"] = 'attachment; filename="historico-precios-' + corte.corte + '.xlsx"';

  if (objetos.length === 1) return new Response(objetos[0].body, { headers: enc });

  const { readable, writable } = new TransformStream();
  (async () => {
    try {
      for (const o of objetos) await o.body.pipeTo(writable, { preventClose: true });
      await writable.close();
    } catch (e) {
      console.error("[datos] fallo al transmitir", archivo, e);
      try { await writable.abort(e); } catch { /* ya cerrado */ }
    }
  })();
  return new Response(readable, { headers: enc });
}
