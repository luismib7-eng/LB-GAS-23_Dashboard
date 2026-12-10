#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Publicación automática en X (Twitter) del corte diario de precios
=================================================================

Una lectura SOMERA del mercado, pensada para llamar la atención de dueños de
estaciones y comercializadoras: promedio nacional, el cambio del día, cuántas
estaciones publican en el tope del compromiso voluntario y el movimiento
estatal más grande. Nunca nombra estaciones ni grupos operadores: el detalle
por estación y por radio es lo que recibe el cliente que contrata (alertas por
correo, scripts/alertas_suscriptores.py).

Reglas que este script respeta
  1.1  Cada cifra sale de un archivo del repositorio, del mismo corte. Si un
       dato falta o no cuadra, la línea se omite; nunca se rellena.
  4    La Estrategia Nacional es un pacto VOLUNTARIO: se dice así, sin hablar
       de incumplimiento ni de multas. Los topes se leen de index.html
       (TOPE_ESTRATEGIA) y se aplican igual que el tablero: precio >= tope.
  1.5  Con menos de --minimo-estaciones en el corte, no se publica.

Dos modos
  · BORRADOR (por omisión): arma el texto y lo muestra (y lo escribe en el
    resumen de GitHub Actions). No llama a X ni anota nada.
  · PUBLICAR: solo con --publicar Y las cuatro llaves de X. Anota el post en
    publicaciones_x.csv; un corte ya publicado no se vuelve a publicar.

Costo (pay-per-use de X, 2026): un post sin enlace cuesta mucho menos que uno
con enlace. Por eso el enlace es opcional (--enlace o X_ENLACE).

Uso
  python3 scripts/publicar_x.py --origen .                 # borrador
  python3 scripts/publicar_x.py --origen . --publicar      # publica (con llaves)
  python3 scripts/publicar_x.py --origen . --json          # métricas, para revisar

Variables (secretos de GitHub): X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN,
X_ACCESS_TOKEN_SECRET. Opcionales: X_ENLACE, X_ETIQUETAS, X_FIRMA,
X_UMBRAL_NACIONAL (0.05), X_UMBRAL_ESTATAL (0.20), X_UMBRAL_TOPE_PP (1.0).
"""

import argparse
import base64
import csv
import datetime
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import sys
import time
import urllib.parse
import urllib.request

BITACORA = "publicaciones_x.csv"
CAMPOS_BITACORA = ["fecha_corte", "tipo", "publicado_en", "id_post", "texto"]
MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]
NOMBRE = {"Regular": "Regular", "Premium": "Premium", "Diesel": "Diésel"}
LIMITE_X = 280


# ───────────────────────── lectura ─────────────────────────

def leer_csv(ruta):
    if not os.path.exists(ruta):
        return []
    with io.open(ruta, encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


def numero(v):
    try:
        x = float(str(v).strip())
        return x if x > 0 else None
    except (TypeError, ValueError):
        return None


def topes_desde_index(origen):
    """Lee TOPE_ESTRATEGIA del index.html: la misma fuente que usa el tablero."""
    with io.open(os.path.join(origen, "index.html"), encoding="utf-8") as fh:
        t = fh.read()
    m = re.search(r"TOPE_ESTRATEGIA:\s*{(.*?)}", t, re.S)
    if not m:
        return {}
    bloque = m.group(1)
    topes = {}
    for prod, clave in (("Regular", "regular"), ("Diesel", "diesel")):
        mm = re.search(r"\b%s:\s*([0-9]+(?:\.[0-9]+)?)" % clave, bloque)
        if mm:
            topes[prod] = float(mm.group(1))
    v = re.search(r'vigencia:\s*"([^"]*)"', bloque)
    if v:
        topes["vigencia"] = v.group(1)
    return topes


# ───────────────────────── métricas ─────────────────────────

def metricas(origen):
    """Todo lo que puede decir el post, con su fuente. Lo que falta queda None."""
    hist = leer_csv(os.path.join(origen, "historico.csv"))
    nac = [h for h in hist if h.get("Ambito") == "nacional"]
    fechas = sorted({h["Fecha"] for h in nac})
    if len(fechas) < 2:
        return None
    D, P = fechas[-1], fechas[-2]

    def promedio(filas, fecha, prod, clave=None):
        for h in filas:
            if h["Fecha"] == fecha and h["Producto"] == prod and (clave is None or h["Clave"] == clave):
                return numero(h["Promedio"]), int(float(h.get("Estaciones") or 0))
        return None, 0

    m = {"corte": D, "anterior": P, "nacional": {}, "fuente": "historico.csv"}
    for prod in ("Regular", "Premium", "Diesel"):
        hoy, n = promedio(nac, D, prod)
        ayer, _ = promedio(nac, P, prod)
        if hoy is None:
            continue
        m["nacional"][prod] = {
            "promedio": round(hoy, 2), "estaciones": n,
            "cambio": round(hoy - ayer, 2) if ayer is not None else None
        }

    # Distribución del corte (fallback.csv, mismo día que el histórico)
    topes = topes_desde_index(origen)
    m["topes"] = topes
    fb = [r for r in leer_csv(os.path.join(origen, "fallback.csv")) if r.get("Fecha") == D]
    m["estaciones_corte"] = len(fb)
    m["distribucion"] = {}
    for prod in ("Regular", "Diesel"):
        precios = [p for p in (numero(r.get(prod)) for r in fb) if p is not None]
        if not precios or prod not in topes:
            continue
        tope = topes[prod]
        d = {
            "con_precio": len(precios),
            "tope": tope,
            "en_o_sobre_tope_pct": round(100.0 * sum(1 for p in precios if p >= tope - 1e-9) / len(precios), 1),
            "exacto_tope_pct": round(100.0 * sum(1 for p in precios if abs(p - tope) < 1e-9) / len(precios), 1),
        }
        # El peldaño comercial: un centavo abajo del tope.
        peldano = round(tope - 0.01, 2)
        d["peldano"] = peldano
        d["peldano_pct"] = round(100.0 * sum(1 for p in precios if abs(p - peldano) < 1e-9) / len(precios), 1)
        m["distribucion"][prod] = d

    # Mismo cálculo para el corte anterior, para medir el cambio en puntos.
    fb_ant = [r for r in leer_csv(os.path.join(origen, "fallback.csv")) if r.get("Fecha") == P]
    for prod, d in m["distribucion"].items():
        precios = [p for p in (numero(r.get(prod)) for r in fb_ant) if p is not None]
        if precios:
            ant = 100.0 * sum(1 for p in precios if p >= d["tope"] - 1e-9) / len(precios)
            d["cambio_pp"] = round(d["en_o_sobre_tope_pct"] - ant, 1)

    # Movimiento estatal más grande del día (promedios del histórico)
    est = [h for h in hist if h.get("Ambito") == "estado"]
    m["estatal"] = {}
    for prod in ("Regular", "Diesel"):
        mejor = None
        for clave in sorted({h["Clave"] for h in est if h["Producto"] == prod}):
            hoy, n1 = promedio(est, D, prod, clave)
            ayer, n0 = promedio(est, P, prod, clave)
            # Muestras chicas mueven el promedio por una sola estación.
            if hoy is None or ayer is None or n1 < 30 or n0 < 30:
                continue
            c = round(hoy - ayer, 2)
            if mejor is None or abs(c) > abs(mejor["cambio"]):
                mejor = {"estado": clave, "cambio": c, "promedio": round(hoy, 2), "estaciones": n1}
        if mejor:
            m["estatal"][prod] = mejor

    # Cambios de precio registrados en la bitácora para el corte
    mov = [r for r in leer_csv(os.path.join(origen, "movimientos.csv")) if r.get("Fecha") == D]
    m["movimientos"] = {}
    for prod in ("Regular", "Premium", "Diesel"):
        filas = [r for r in mov if r.get("Producto") == prod]
        if filas:
            subs = sum(1 for r in filas if (numero(r.get("Nuevo")) or 0) > (numero(r.get("Anterior")) or 0))
            m["movimientos"][prod] = {"cambios": len(filas), "alzas": subs, "bajas": len(filas) - subs}
    return m


# ───────────────────────── textos ─────────────────────────

def fecha_corta(iso):
    d = datetime.date.fromisoformat(iso)
    return "%d %s %d" % (d.day, MESES[d.month - 1], d.year)


def pesos(x):
    return "$" + format(x, ",.2f")


def signo(c):
    if c is None:
        return ""
    if abs(c) < 0.005:
        return "sin cambio"
    return ("+" if c > 0 else "-") + "$" + format(abs(c), ".2f")


def peso_x(texto):
    """Longitud ponderada de X (twitter-text v3): la mayoría de los caracteres
    latinos pesa 1; emojis y otros símbolos, 2; cada URL, 23."""
    total = 0
    for parte in re.split(r"(https?://\S+)", texto):
        if re.match(r"https?://", parte):
            total += 23
            continue
        for ch in parte:
            o = ord(ch)
            if o <= 0x10FF or 0x2000 <= o <= 0x200D or 0x2010 <= o <= 0x201F or 0x2032 <= o <= 0x2037:
                total += 1
            else:
                total += 2
    return total


def detectar_alertas(m, umbral_nac, umbral_est, umbral_pp):
    """Eventos del día, del más fuerte al más débil. Lista vacía = día normal."""
    ev = []
    for prod in ("Regular", "Diesel"):
        n = m["nacional"].get(prod)
        if n and n["cambio"] is not None and abs(n["cambio"]) >= umbral_nac:
            ev.append(("nacional", prod, abs(n["cambio"]) / umbral_nac))
        d = m["distribucion"].get(prod)
        if d and d.get("cambio_pp") is not None and abs(d["cambio_pp"]) >= umbral_pp:
            ev.append(("tope", prod, abs(d["cambio_pp"]) / umbral_pp))
        e = m["estatal"].get(prod)
        if e and abs(e["cambio"]) >= umbral_est:
            ev.append(("estatal", prod, abs(e["cambio"]) / umbral_est))
    ev.sort(key=lambda x: -x[2])
    return ev


def componer(m, alertas, enlace="", etiquetas="#gasolina", firma="LB GAS 23 · Monitor de Precios"):
    """Arma el post. Cada línea lleva una prioridad; si el texto pasa de 280
    caracteres se quitan desde la menos importante. Devuelve (tipo, texto)."""
    corte = fecha_corta(m["corte"])
    nac = m["nacional"]
    lineas = []          # (prioridad, texto); 0 no se quita nunca

    if alertas:
        tipo = "alerta"
        clase, prod, _ = alertas[0]
        nom = NOMBRE[prod]
        if clase == "nacional":
            c = nac[prod]["cambio"]
            lineas.append((0, "Alerta · %s: el promedio nacional %s %s centavos en un día, a %s (corte %s)."
                           % (nom, "subió" if c > 0 else "bajó", format(abs(c) * 100, ".0f"),
                              pesos(nac[prod]["promedio"]), corte)))
        elif clase == "tope":
            d = m["distribucion"][prod]
            lineas.append((0, "Alerta · %s: %s%% de las estaciones ya publica %s o más, %s puntos %s que en el corte anterior (%s)."
                           % (nom, format(d["en_o_sobre_tope_pct"], ".1f"), pesos(d["tope"]),
                              format(abs(d["cambio_pp"]), ".1f"), "más" if d["cambio_pp"] > 0 else "menos", corte)))
        else:
            e = m["estatal"][prod]
            lineas.append((0, "Alerta · %s en %s: el promedio estatal %s %s centavos en un día, a %s (corte %s)."
                           % (nom, e["estado"], "subió" if e["cambio"] > 0 else "bajó",
                              format(abs(e["cambio"]) * 100, ".0f"), pesos(e["promedio"]), corte)))
    else:
        tipo = "resumen"
        lineas.append((0, "Precios al público · corte %s" % corte))

    partes = []
    for prod in ("Regular", "Premium", "Diesel"):
        n = nac.get(prod)
        if n:
            c = n["cambio"]
            extra = (" (%s)" % signo(c)) if (c is not None and abs(c) >= 0.005) else ""
            partes.append("%s %s%s" % (NOMBRE[prod], pesos(n["promedio"]), extra))
    if partes:
        lineas.append((1, "Promedio nacional: " + " · ".join(partes)))

    # Los días se alternan qué dato de distribución entra primero, para que la
    # cuenta no repita la misma frase todos los días.
    par = datetime.date.fromisoformat(m["corte"]).toordinal() % 2 == 0
    p_diesel, p_regular = (3, 4) if par else (4, 3)
    dd = m["distribucion"].get("Diesel")
    if dd:
        lineas.append((p_diesel, "%s%% vende diésel en %s o más (pacto voluntario: menos de %s)."
                       % (format(dd["en_o_sobre_tope_pct"], ".1f"), pesos(dd["tope"]), pesos(dd["tope"]))))
    dr = m["distribucion"].get("Regular")
    if dr and dr["peldano_pct"] >= 10:
        lineas.append((p_regular, "%s%% vende Regular en %s exacto." % (format(dr["peldano_pct"], ".1f"), pesos(dr["peldano"]))))
    if alertas and alertas[0][0] != "estatal":
        e = m["estatal"].get(alertas[0][1])
        if e and abs(e["cambio"]) >= 0.01:
            lineas.append((5, "Mayor movimiento estatal: %s, %s." % (e["estado"], signo(e["cambio"]))))

    # La fuente casi nunca se quita: es lo que hace verificable el post.
    lineas.append((2, "Fuente: CNE, %s estaciones." % format(m["estaciones_corte"], ",")))
    cierre = " ".join(x for x in (firma, enlace, etiquetas) if x)

    activas = list(lineas)
    while True:
        cuerpo = "\n".join(t for _, t in activas)
        texto = cuerpo + ("\n" + cierre if cierre else "")
        if peso_x(texto) <= LIMITE_X:
            return tipo, texto
        quitables = [l for l in activas if l[0] > 0]
        if not quitables:
            return tipo, activas[0][1][:LIMITE_X]
        activas.remove(max(quitables, key=lambda l: l[0]))


# ───────────────────────── X ─────────────────────────

def _pct(s):
    return urllib.parse.quote(str(s), safe="~-._")


def cabecera_oauth1(metodo, url, llaves, nonce=None, ts=None, extra=None):
    """OAuth 1.0a (contexto de usuario). Con cuerpo JSON, el cuerpo no entra
    en la firma: solo los parámetros oauth_*."""
    oauth = {
        "oauth_consumer_key": llaves["X_API_KEY"],
        "oauth_nonce": nonce or secrets.token_hex(16),
        "oauth_signature_method": "HMAC-SHA1",
        "oauth_timestamp": str(ts or int(time.time())),
        "oauth_token": llaves["X_ACCESS_TOKEN"],
        "oauth_version": "1.0",
    }
    # `extra`: parámetros de consulta o de formulario, que sí se firman. Para
    # POST /2/tweets (cuerpo JSON) no hay ninguno; existe para la prueba con
    # el ejemplo publicado en la documentación de X.
    todos = dict(oauth, **(extra or {}))
    params = "&".join("%s=%s" % (_pct(k), _pct(todos[k])) for k in sorted(todos))
    base = "&".join([metodo.upper(), _pct(url), _pct(params)])
    llave = _pct(llaves["X_API_SECRET"]) + "&" + _pct(llaves["X_ACCESS_TOKEN_SECRET"])
    firma = base64.b64encode(hmac.new(llave.encode(), base.encode(), hashlib.sha1).digest()).decode()
    oauth["oauth_signature"] = firma
    return "OAuth " + ", ".join('%s="%s"' % (_pct(k), _pct(oauth[k])) for k in sorted(oauth))


URL_POSTS = "https://api.x.com/2/tweets"


def publicar_en_x(texto, llaves):
    cuerpo = json.dumps({"text": texto}).encode("utf-8")
    req = urllib.request.Request(URL_POSTS, data=cuerpo, method="POST", headers={
        "Authorization": cabecera_oauth1("POST", URL_POSTS, llaves),
        "Content-Type": "application/json",
        "User-Agent": "lbgas23-monitor/1.0",
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            d = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detalle = e.read().decode("utf-8", "replace")[:500]
        raise SystemExit("X rechazó la publicación (HTTP %s): %s" % (e.code, detalle))
    pid = (d.get("data") or {}).get("id")
    if not pid:
        raise SystemExit("X respondió sin id de publicación: %s" % json.dumps(d)[:300])
    return pid


# ───────────────────────── bitácora ─────────────────────────

def ya_publicado(origen, corte):
    return any(r.get("fecha_corte") == corte and r.get("id_post") for r in leer_csv(os.path.join(origen, BITACORA)))


def anotar(origen, fila):
    ruta = os.path.join(origen, BITACORA)
    nuevo = not os.path.exists(ruta)
    with io.open(ruta, "a", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=CAMPOS_BITACORA, lineterminator="\n")
        if nuevo:
            w.writeheader()
        w.writerow(fila)


def resumen_actions(texto):
    ruta = os.environ.get("GITHUB_STEP_SUMMARY")
    if ruta:
        with io.open(ruta, "a", encoding="utf-8") as fh:
            fh.write(texto + "\n")


# ───────────────────────── principal ─────────────────────────

def main():
    ap = argparse.ArgumentParser(description="Publica en X la lectura somera del corte.")
    ap.add_argument("--origen", default=".")
    ap.add_argument("--publicar", action="store_true", help="Publicar de verdad (requiere las llaves de X)")
    ap.add_argument("--json", action="store_true", help="Imprimir las métricas y salir")
    ap.add_argument("--minimo-estaciones", type=int, default=10000)
    ap.add_argument("--max-dias", type=int, default=3,
                    help="No publicar un corte con más de N días de antigüedad")
    ap.add_argument("--enlace", default=os.environ.get("X_ENLACE", "").strip())
    args = ap.parse_args()

    f = lambda n, d: float(os.environ.get(n) or d)
    m = metricas(args.origen)
    if not m:
        sys.exit("historico.csv no tiene dos fechas nacionales: no hay nada que comparar.")
    if args.json:
        print(json.dumps(m, ensure_ascii=False, indent=1))
        return
    if m["estaciones_corte"] < args.minimo_estaciones:
        sys.exit("El corte %s trae %d estaciones (mínimo %d): no se publica (regla 1.5)."
                 % (m["corte"], m["estaciones_corte"], args.minimo_estaciones))
    edad = (datetime.date.today() - datetime.date.fromisoformat(m["corte"])).days
    if edad > args.max_dias:
        print("::notice::El último corte es del %s (%d días). No se publica un dato viejo." % (m["corte"], edad))
        return

    alertas = detectar_alertas(m, f("X_UMBRAL_NACIONAL", 0.05), f("X_UMBRAL_ESTATAL", 0.20), f("X_UMBRAL_TOPE_PP", 1.0))
    # Variable vacía = valor por omisión; «ninguna» = sin etiquetas o sin firma.
    def opcion(nombre, defecto):
        v = (os.environ.get(nombre) or "").strip()
        return "" if v.lower() == "ninguna" else (v or defecto)
    tipo, texto = componer(m, alertas, enlace=args.enlace,
                           etiquetas=opcion("X_ETIQUETAS", "#gasolina"),
                           firma=opcion("X_FIRMA", "LB GAS 23 · Monitor de Precios"))
    print("─── %s · %d de %d caracteres ───\n%s\n" % (tipo.upper(), peso_x(texto), LIMITE_X, texto))

    llaves = {k: os.environ.get(k, "").strip() for k in
              ("X_API_KEY", "X_API_SECRET", "X_ACCESS_TOKEN", "X_ACCESS_TOKEN_SECRET")}
    if not args.publicar:
        resumen_actions("### Borrador para X (no publicado)\n\n```\n%s\n```\n" % texto)
        print("Modo BORRADOR: no se publicó. Para publicar: --publicar y las llaves de X.")
        return
    faltan = [k for k, v in llaves.items() if not v]
    if faltan:
        resumen_actions("### Borrador para X (faltan llaves: %s)\n\n```\n%s\n```\n" % (", ".join(faltan), texto))
        print("::notice::Faltan llaves de X (%s): solo borrador." % ", ".join(faltan))
        return
    if ya_publicado(args.origen, m["corte"]):
        print("El corte %s ya se publicó en X. Nada que hacer." % m["corte"])
        return

    pid = publicar_en_x(texto, llaves)
    anotar(args.origen, {"fecha_corte": m["corte"], "tipo": tipo,
                         "publicado_en": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                         "id_post": pid, "texto": texto})
    resumen_actions("### Publicado en X\n\nhttps://x.com/i/web/status/%s\n\n```\n%s\n```\n" % (pid, texto))
    print("Publicado: https://x.com/i/web/status/%s" % pid)


if __name__ == "__main__":
    main()
