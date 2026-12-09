#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Publica el corte del día en el almacenamiento PRIVADO (Cloudflare R2)
=====================================================================

Corre en GitHub Actions DESPUÉS de que el corte diario ya quedó guardado en git
(los acumulativos —historico.csv, movimientos.csv— nunca dependen de este paso;
regla 1.2). Lee los CSV de la raíz y deja en R2:

    v1/cortes/<AAAA-MM-DD>/encabezados/<archivo>           primera línea
    v1/cortes/<AAAA-MM-DD>/estados/<clave>/<archivo>       filas de la entidad, sin encabezado
    v1/cortes/<AAAA-MM-DD>/historico/nacional.csv          filas de ámbito nacional, sin encabezado
    v1/cortes/<AAAA-MM-DD>/completos/<archivo>             archivo nacional tal cual
    v1/cortes/<AAAA-MM-DD>/manifiesto.json                 conteos por entidad
    v1/actual.json                                         puntero al corte vigente (se escribe AL FINAL)

El puntero se escribe solo cuando todo lo demás subió: un suscriptor nunca ve
un corte a medias. Se conservan los últimos N cortes (--conservar, 3).

Recorte, con las mismas reglas que preparar_cliente.py (error 20):
  · fallback.csv y catalogo_estaciones.csv  → por columna `Estado`.
  · denue.csv y conducta.csv (sin `Estado`) → por `Permiso CRE` contra el
    universo de permisos del catálogo de esa entidad. Si un archivo no trae
    ninguna de las dos columnas, el script se DETIENE: jamás copia un archivo
    nacional dentro de un recorte estatal.
  · historico.csv → filas `estado` de la entidad; las `nacional`, aparte.

Uso
---
    # Solo generar en una carpeta local, sin subir (para revisar):
    python3 scripts/publicar_r2.py --origen . --salida /tmp/r2 --sin-subir

    # Generar y subir (variables R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
    # R2_SECRET_ACCESS_KEY, R2_BUCKET):
    python3 scripts/publicar_r2.py --origen .
"""

import argparse
import csv
import io
import json
import os
import shutil
import sys
import tempfile
import unicodedata
from collections import defaultdict

PREFIJO = "v1/"
POR_ESTADO = ["fallback.csv", "catalogo_estaciones.csv"]
POR_PERMISO = ["denue.csv", "conducta.csv"]
COMPLETOS = ["fallback.csv", "catalogo_estaciones.csv", "denue.csv", "conducta.csv",
             "historico.csv", "reporte_mercado.csv", "historico.xlsx"]
OBLIGATORIOS = ["fallback.csv", "catalogo_estaciones.csv", "historico.csv"]

# Debe coincidir con web/js/estados.js (lo comprueba tests/estados.test.mjs).
ESTADOS = [
    "Aguascalientes", "Baja California", "Baja California Sur", "Campeche",
    "Chiapas", "Chihuahua", "Ciudad de México", "Coahuila", "Colima",
    "Durango", "Guanajuato", "Guerrero", "Hidalgo", "Jalisco", "México",
    "Michoacán", "Morelos", "Nayarit", "Nuevo León", "Oaxaca", "Puebla",
    "Querétaro", "Quintana Roo", "San Luis Potosí", "Sinaloa", "Sonora",
    "Tabasco", "Tamaulipas", "Tlaxcala", "Veracruz", "Yucatán", "Zacatecas",
]


def clave_estado(nombre):
    s = unicodedata.normalize("NFD", str(nombre or ""))
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return "-".join(s.lower().strip().split())


def normaliza_permiso(p):
    k = "".join(str(p or "").split()).upper()
    return k[4:] if k.startswith("CNE/") else k


def leer(ruta):
    with io.open(ruta, encoding="utf-8-sig", newline="") as fh:
        r = csv.reader(fh)
        try:
            enc = next(r)
        except StopIteration:
            return [], []
        return enc, [fila for fila in r if fila and any(c.strip() for c in fila)]


def escribir_lineas(ruta, filas):
    """Escribe filas CSV con salto \\n. Cada archivo termina en salto de línea,
    para que la concatenación encabezado + cuerpos dé un CSV válido."""
    os.makedirs(os.path.dirname(ruta), exist_ok=True)
    with io.open(ruta, "w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh, lineterminator="\n")
        w.writerows(filas)


def generar(origen, salida, minimo_filas):
    for f in OBLIGATORIOS:
        if not os.path.exists(os.path.join(origen, f)):
            sys.exit("Falta %s en %s: no se publica un corte incompleto." % (f, origen))

    manifiesto = {"archivos": {}, "estados": {}}
    validos = set(ESTADOS)

    # 1) Catálogo y padrón: por Estado
    universo = defaultdict(set)          # estado -> permisos de su catálogo
    for archivo in POR_ESTADO:
        enc, filas = leer(os.path.join(origen, archivo))
        if "Estado" not in enc:
            sys.exit("%s no trae columna `Estado`: no se puede recortar." % archivo)
        if len(filas) < minimo_filas:
            sys.exit("%s trae %d filas (mínimo %d). Se detiene la publicación: "
                     "un corte así de corto es síntoma de un fallo de origen (regla 1.5)."
                     % (archivo, len(filas), minimo_filas))
        ie = enc.index("Estado")
        ip = enc.index("Permiso CRE") if "Permiso CRE" in enc else None
        por = defaultdict(list)
        fuera = 0
        for fila in filas:
            e = fila[ie].strip() if ie < len(fila) else ""
            if e not in validos:
                fuera += 1
                continue
            por[e].append(fila)
            if archivo == "catalogo_estaciones.csv" and ip is not None and ip < len(fila):
                universo[e].add(normaliza_permiso(fila[ip]))
        escribir_lineas(os.path.join(salida, "encabezados", archivo), [enc])
        for e in ESTADOS:
            escribir_lineas(os.path.join(salida, "estados", clave_estado(e), archivo), por.get(e, []))
            manifiesto["estados"].setdefault(clave_estado(e), {"nombre": e})[archivo] = len(por.get(e, []))
        manifiesto["archivos"][archivo] = {"filas": len(filas), "sin_entidad": fuera}

    # 2) Archivos sin Estado: por permiso contra el universo de cada entidad
    for archivo in POR_PERMISO:
        ruta = os.path.join(origen, archivo)
        if not os.path.exists(ruta):
            manifiesto["archivos"][archivo] = {"ausente": True}
            # El tablero tolera que falten; se publica un encabezado vacío no:
            # se omite y /api/datos responderá 503 para ese archivo opcional.
            continue
        enc, filas = leer(ruta)
        if "Permiso CRE" not in enc:
            sys.exit("%s no trae `Estado` ni `Permiso CRE`. Copiarlo entero dentro de un "
                     "recorte estatal fue el error 20. Decide el recorte antes de publicar." % archivo)
        ip = enc.index("Permiso CRE")
        dueno = defaultdict(list)       # permiso -> estados que lo tienen en su catálogo
        for e, perms in universo.items():
            for p in perms:
                dueno[p].append(e)
        por = defaultdict(list)
        sin = 0
        for fila in filas:
            p = normaliza_permiso(fila[ip] if ip < len(fila) else "")
            es = dueno.get(p)
            if not es:
                sin += 1
                continue
            for e in es:
                por[e].append(fila)
        escribir_lineas(os.path.join(salida, "encabezados", archivo), [enc])
        for e in ESTADOS:
            escribir_lineas(os.path.join(salida, "estados", clave_estado(e), archivo), por.get(e, []))
            manifiesto["estados"][clave_estado(e)][archivo] = len(por.get(e, []))
        manifiesto["archivos"][archivo] = {"filas": len(filas), "sin_entidad": sin}

    # 3) Histórico: nacional aparte, cada entidad con sus filas `estado`
    enc, filas = leer(os.path.join(origen, "historico.csv"))
    for c in ("Ambito", "Clave"):
        if c not in enc:
            sys.exit("historico.csv no trae la columna `%s`." % c)
    ia, ic = enc.index("Ambito"), enc.index("Clave")
    nacional, por = [], defaultdict(list)
    for fila in filas:
        if fila[ia] == "nacional":
            nacional.append(fila)
        elif fila[ia] == "estado" and fila[ic] in validos:
            por[fila[ic]].append(fila)
    escribir_lineas(os.path.join(salida, "encabezados", "historico.csv"), [enc])
    escribir_lineas(os.path.join(salida, "historico", "nacional.csv"), nacional)
    for e in ESTADOS:
        escribir_lineas(os.path.join(salida, "estados", clave_estado(e), "historico.csv"), por.get(e, []))
        manifiesto["estados"][clave_estado(e)]["historico.csv"] = len(por.get(e, []))
    manifiesto["archivos"]["historico.csv"] = {"filas": len(filas), "nacional": len(nacional)}

    # 4) Completos, byte por byte
    os.makedirs(os.path.join(salida, "completos"), exist_ok=True)
    for archivo in COMPLETOS:
        ruta = os.path.join(origen, archivo)
        if os.path.exists(ruta):
            shutil.copyfile(ruta, os.path.join(salida, "completos", archivo))

    # 5) Fecha del corte: la más reciente del padrón
    enc, filas = leer(os.path.join(origen, "fallback.csv"))
    i = enc.index("Fecha") if "Fecha" in enc else None
    fechas = sorted({f[i] for f in filas if i is not None and i < len(f) and f[i]})
    if not fechas:
        sys.exit("fallback.csv no trae fechas: no se puede fechar el corte.")
    manifiesto["corte"] = fechas[-1]
    with io.open(os.path.join(salida, "manifiesto.json"), "w", encoding="utf-8") as fh:
        json.dump(manifiesto, fh, ensure_ascii=False, indent=1)
    return manifiesto


def cliente_r2():
    try:
        import boto3
    except ImportError:
        sys.exit("Falta boto3: pip install boto3")
    faltan = [v for v in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET")
              if not os.environ.get(v)]
    if faltan:
        sys.exit("Faltan variables: %s" % ", ".join(faltan))
    s3 = boto3.client(
        "s3",
        endpoint_url="https://%s.r2.cloudflarestorage.com" % os.environ["R2_ACCOUNT_ID"],
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto",
    )
    return s3, os.environ["R2_BUCKET"]


TIPOS = {".csv": "text/csv; charset=utf-8", ".json": "application/json",
         ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}


def subir(salida, corte, conservar):
    s3, bucket = cliente_r2()
    prefijo = PREFIJO + "cortes/%s/" % corte
    n = 0
    for base, _dirs, archivos in os.walk(salida):
        for a in sorted(archivos):
            ruta = os.path.join(base, a)
            rel = os.path.relpath(ruta, salida).replace(os.sep, "/")
            ext = os.path.splitext(a)[1].lower()
            s3.upload_file(ruta, bucket, prefijo + rel,
                           ExtraArgs={"ContentType": TIPOS.get(ext, "application/octet-stream")})
            n += 1
    # Verificación antes de mover el puntero: el encabezado del padrón y un
    # archivo completo deben existir en el bucket.
    for llave in ("encabezados/fallback.csv", "completos/fallback.csv", "manifiesto.json"):
        s3.head_object(Bucket=bucket, Key=prefijo + llave)
    puntero = json.dumps({"corte": corte, "prefijo": prefijo}).encode("utf-8")
    s3.put_object(Bucket=bucket, Key=PREFIJO + "actual.json", Body=puntero,
                  ContentType="application/json")
    print("Subidos %d objetos a %s y puntero actualizado al corte %s." % (n, prefijo, corte))

    # Limpieza: se conservan los `conservar` cortes más recientes.
    pag = s3.get_paginator("list_objects_v2")
    cortes = set()
    for p in pag.paginate(Bucket=bucket, Prefix=PREFIJO + "cortes/", Delimiter="/"):
        for cp in p.get("CommonPrefixes", []):
            cortes.add(cp["Prefix"])
    viejos = sorted(cortes)[:-conservar] if conservar > 0 else []
    for v in viejos:
        if v == prefijo:
            continue
        llaves = []
        for p in pag.paginate(Bucket=bucket, Prefix=v):
            llaves += [{"Key": o["Key"]} for o in p.get("Contents", [])]
        for i in range(0, len(llaves), 1000):
            s3.delete_objects(Bucket=bucket, Delete={"Objects": llaves[i:i + 1000]})
        print("Borrado el corte viejo %s (%d objetos)." % (v, len(llaves)))


def main():
    ap = argparse.ArgumentParser(description="Publica el corte en R2, recortado por entidad.")
    ap.add_argument("--origen", default=".")
    ap.add_argument("--salida", default="", help="Carpeta de trabajo (por omisión, una temporal)")
    ap.add_argument("--sin-subir", action="store_true", help="Solo generar, no subir")
    ap.add_argument("--conservar", type=int, default=3, help="Cortes a conservar en R2")
    ap.add_argument("--minimo-filas", type=int, default=10000,
                    help="Filas mínimas en el padrón y el catálogo para publicar")
    args = ap.parse_args()

    salida = args.salida or tempfile.mkdtemp(prefix="lbgas23-r2-")
    if os.path.abspath(salida).startswith(os.path.abspath(args.origen) + os.sep):
        sys.exit("--salida no puede quedar dentro del repositorio: GitHub Pages lo publicaría.")
    if os.path.isdir(salida) and os.listdir(salida):
        # Solo se vacía una carpeta que este mismo script generó antes.
        if not os.path.exists(os.path.join(salida, "manifiesto.json")):
            sys.exit("--salida %s ya tiene archivos que no generó este script. Usa una carpeta vacía." % salida)
        shutil.rmtree(salida)
    os.makedirs(salida, exist_ok=True)

    m = generar(args.origen, salida, args.minimo_filas)
    total = sum(v.get("fallback.csv", 0) for v in m["estados"].values())
    print("Corte %s · %d filas del padrón repartidas en %d entidades (sin entidad: %d)."
          % (m["corte"], total, len(m["estados"]), m["archivos"]["fallback.csv"]["sin_entidad"]))
    if args.sin_subir:
        print("Generado en %s (sin subir)." % salida)
        return
    subir(salida, m["corte"], args.conservar)


if __name__ == "__main__":
    main()
