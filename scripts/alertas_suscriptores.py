#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Alertas diarias por correo para clientes con plan
=================================================

Es la versión de fondo de lo que en X se publica somero. Por cada estación que
el cliente vigila (hasta las estaciones contratadas), con el corte del día:

  · los cambios de precio de SU estación respecto al corte anterior;
  · los competidores dentro de SU radio (el del plan, 5 km por omisión, en
    línea recta) que movieron precio al menos el umbral que él eligió;
  · su precio de hoy y si está en el tope del compromiso voluntario o arriba
    (mismo criterio que el tablero: precio >= tope).

Solo se envía correo si hay algo que contar. Cada cuenta recibe como máximo un
correo por corte (lo garantiza la reserva en /api/interno/alertas).

Fuentes (regla 1.1): movimientos.csv (cambios del corte), fallback.csv (precio
vigente), catalogo_estaciones.csv (identidad y coordenadas, llave = permiso,
único en el catálogo), index.html (topes). No estima márgenes ni pronostica.

Uso
  python3 scripts/alertas_suscriptores.py --origen .            # envía
  python3 scripts/alertas_suscriptores.py --origen . --sin-enviar --cuentas prueba.json

Variables: SITIO_URL, ALERTAS_TOKEN (el mismo de Cloudflare Pages),
RESEND_API_KEY, ALERTAS_REMITENTE (p. ej. «LB GAS 23 <alertas@lbgas.mx>»).
"""

import argparse
import csv
import datetime
import html
import io
import json
import math
import os
import sys
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from publicar_x import topes_desde_index, numero, fecha_corta, pesos  # noqa: E402

NOMBRE = {"Regular": "Regular", "Premium": "Premium", "Diesel": "Diésel"}
MAX_COMPETIDORES = 10


def leer_csv(ruta):
    if not os.path.exists(ruta):
        return []
    with io.open(ruta, encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


def norm_permiso(p):
    return "".join(str(p or "").split()).upper()


def km(lat1, lon1, lat2, lon2):
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def cargar(origen):
    cat = {}
    for r in leer_csv(os.path.join(origen, "catalogo_estaciones.csv")):
        lat, lon = numero(r.get("Lat")), None
        try:
            lon = float(r.get("Lon"))
        except (TypeError, ValueError):
            pass
        # Misma caja envolvente de México que el tablero.
        if lat is None or lon is None or not (14.0 <= lat <= 33.0 and -118.5 <= lon <= -86.0):
            lat = lon = None
        cat[norm_permiso(r.get("Permiso CRE"))] = {
            "estacion": r.get("Estacion", ""), "municipio": r.get("Municipio", ""),
            "estado": r.get("Estado", ""), "lat": lat, "lon": lon}
    fb = leer_csv(os.path.join(origen, "fallback.csv"))
    corte = max((r["Fecha"] for r in fb if r.get("Fecha")), default=None)
    precios = {}
    for r in fb:
        if r.get("Fecha") == corte:
            precios[norm_permiso(r.get("Permiso CRE"))] = {p: numero(r.get(p)) for p in ("Regular", "Premium", "Diesel")}
    mov = {}
    for r in leer_csv(os.path.join(origen, "movimientos.csv")):
        if r.get("Fecha") == corte:
            mov.setdefault(norm_permiso(r.get("Permiso CRE")), []).append({
                "producto": r.get("Producto"), "anterior": numero(r.get("Anterior")),
                "nuevo": numero(r.get("Nuevo")), "cambio": float(r.get("Cambio") or 0)})
    return {"corte": corte, "catalogo": cat, "precios": precios, "movimientos": mov,
            "topes": topes_desde_index(origen)}


def analizar(cuenta, d):
    """Hallazgos de una cuenta. Pura: se prueba con datos del repositorio."""
    radio, umbral = float(cuenta["radio_km"]), float(cuenta["umbral"])
    puntos = [(p, v) for p, v in d["catalogo"].items() if v["lat"] is not None]
    estaciones = []
    for permiso in cuenta["permisos"]:
        yo = d["catalogo"].get(norm_permiso(permiso))
        if not yo:
            estaciones.append({"permiso": permiso, "no_encontrada": True})
            continue
        e = {"permiso": permiso, "estacion": yo["estacion"], "municipio": yo["municipio"], "estado": yo["estado"],
             "precio": d["precios"].get(norm_permiso(permiso), {}),
             "propios": d["movimientos"].get(norm_permiso(permiso), []),
             "competidores": [], "en_radio": 0, "sin_coordenada": yo["lat"] is None, "tope": []}
        for prod in ("Regular", "Diesel"):
            p, t = e["precio"].get(prod), d["topes"].get(prod)
            if p is not None and t is not None and p >= t - 1e-9:
                e["tope"].append({"producto": prod, "precio": p, "tope": t})
        if yo["lat"] is not None:
            for p, v in puntos:
                if p == norm_permiso(permiso):
                    continue
                dist = km(yo["lat"], yo["lon"], v["lat"], v["lon"])
                if dist > radio:
                    continue
                e["en_radio"] += 1
                for m in d["movimientos"].get(p, []):
                    if abs(m["cambio"]) >= umbral - 1e-9:
                        e["competidores"].append(dict(m, permiso=p, estacion=v["estacion"],
                                                      municipio=v["municipio"], km=round(dist, 1)))
            e["competidores"].sort(key=lambda m: (-abs(m["cambio"]), m["km"]))
        estaciones.append(e)
    novedad = any(e.get("propios") or e.get("competidores") for e in estaciones)
    return {"corte": d["corte"], "estaciones": estaciones, "novedad": novedad,
            "radio_km": radio, "umbral": umbral}


def cambio_txt(c):
    return ("+" if c > 0 else "-") + "$" + format(abs(c), ".2f")


def componer_correo(cuenta, a, sitio):
    corte = fecha_corta(a["corte"])
    n_comp = sum(len(e.get("competidores", [])) for e in a["estaciones"])
    n_prop = sum(len(e.get("propios", [])) for e in a["estaciones"])
    partes = []
    if n_comp:
        partes.append("%d cambio%s en tu radio" % (n_comp, "" if n_comp == 1 else "s"))
    if n_prop:
        partes.append("%d cambio%s en tus estaciones" % (n_prop, "" if n_prop == 1 else "s"))
    asunto = "LB GAS 23 · %s · %s" % (" y ".join(partes) or "sin cambios", corte)

    txt, h = [], []
    h.append('<div style="font-family:Arial,Helvetica,sans-serif;color:#1C2C47;max-width:640px">')
    h.append('<h2 style="color:#1E3A5F;margin:0 0 4px">Alertas de precios · corte %s</h2>' % html.escape(corte))
    h.append('<p style="margin:0 0 16px;color:#555">Competidores a %s km o menos (en línea recta) que movieron su precio %s o más.</p>'
             % (format(a["radio_km"], "g"), html.escape(pesos(a["umbral"]))))
    txt.append("Alertas de precios · corte %s" % corte)
    txt.append("Competidores a %s km o menos que movieron su precio %s o más.\n" % (format(a["radio_km"], "g"), pesos(a["umbral"])))

    for e in a["estaciones"]:
        if e.get("no_encontrada"):
            h.append('<p><b>%s</b>: no aparece en el catálogo de la CNE de este corte.</p>' % html.escape(e["permiso"]))
            txt.append("%s: no aparece en el catálogo de la CNE de este corte.\n" % e["permiso"])
            continue
        titulo = "%s · %s, %s" % (e["estacion"], e["municipio"], e["estado"])
        h.append('<h3 style="color:#1E3A5F;border-top:2px solid #1E3A5F;padding-top:10px;margin:18px 0 6px">%s</h3>' % html.escape(titulo))
        h.append('<p style="margin:0 0 6px;color:#555">Permiso %s</p>' % html.escape(e["permiso"]))
        txt.append("== %s (permiso %s)" % (titulo, e["permiso"]))
        precios = " · ".join("%s %s" % (NOMBRE[p], pesos(v)) for p, v in e["precio"].items() if v)
        if precios:
            h.append("<p style=\"margin:0 0 6px\">Tu precio hoy: <b>%s</b></p>" % html.escape(precios))
            txt.append("Tu precio hoy: " + precios)
        for m in e.get("propios", []):
            linea = "Cambiaste %s: %s → %s (%s)" % (NOMBRE.get(m["producto"], m["producto"]), pesos(m["anterior"]), pesos(m["nuevo"]), cambio_txt(m["cambio"]))
            h.append("<p style=\"margin:0 0 6px\">%s</p>" % html.escape(linea))
            txt.append(linea)
        for t in e.get("tope", []):
            linea = ("Tu %s está en %s, en el tope o arriba del compromiso voluntario de la Estrategia Nacional (menos de %s)."
                     % (NOMBRE[t["producto"]].lower(), pesos(t["precio"]), pesos(t["tope"])))
            h.append("<p style=\"margin:0 0 6px;color:#8a6116\">%s</p>" % html.escape(linea))
            txt.append(linea)
        comp = e.get("competidores", [])
        if comp:
            h.append('<table style="border-collapse:collapse;width:100%;font-size:13px;margin-top:6px">')
            h.append('<tr style="border-top:2px solid #1E3A5F;text-align:left"><th>Competidor</th><th>Km</th><th>Producto</th><th>Antes → hoy</th><th>Cambio</th></tr>')
            for m in comp[:MAX_COMPETIDORES]:
                color = "#B42318" if m["cambio"] > 0 else "#067647"
                h.append('<tr style="border-top:1px solid #e3e8ef"><td>%s<br><span style="color:#777">%s</span></td><td>%s</td><td>%s</td><td>%s → %s</td><td style="color:%s"><b>%s</b></td></tr>'
                         % (html.escape(m["estacion"]), html.escape(m["municipio"]), format(m["km"], ".1f"),
                            html.escape(NOMBRE.get(m["producto"], m["producto"])), html.escape(pesos(m["anterior"])),
                            html.escape(pesos(m["nuevo"])), color, html.escape(cambio_txt(m["cambio"]))))
                txt.append("  %s (%s, %.1f km) %s: %s → %s (%s)" % (m["estacion"], m["municipio"], m["km"],
                           NOMBRE.get(m["producto"], m["producto"]), pesos(m["anterior"]), pesos(m["nuevo"]), cambio_txt(m["cambio"])))
            h.append("</table>")
            if len(comp) > MAX_COMPETIDORES:
                h.append('<p style="color:#555">y %d cambio(s) más; el detalle completo está en tu tablero.</p>' % (len(comp) - MAX_COMPETIDORES))
                txt.append("  y %d cambio(s) más en tu tablero." % (len(comp) - MAX_COMPETIDORES))
        elif not e["sin_coordenada"]:
            if e["en_radio"] == 0:
                linea = "No hay otras estaciones en tu radio."
            elif e["en_radio"] == 1:
                linea = "La única otra estación de tu radio no movió su precio %s o más." % pesos(a["umbral"])
            else:
                linea = "Sin cambios de %s o más entre las %d estaciones de tu radio." % (pesos(a["umbral"]), e["en_radio"])
            h.append('<p style="color:#555;margin:0">%s</p>' % html.escape(linea))
            txt.append(linea)
        else:
            h.append('<p style="color:#555;margin:0">La CNE no publica coordenadas válidas de esta estación: no se puede calcular su radio.</p>')
            txt.append("La CNE no publica coordenadas válidas de esta estación: no se puede calcular su radio.")
        txt.append("")

    pie = ("Fuente: padrón de precios al público de la Comisión Nacional de Energía, corte %s. "
           "Cambios respecto al corte anterior. Distancias en línea recta. "
           "Esta alerta no estima márgenes ni pronostica precios." % corte)
    h.append('<p style="color:#777;font-size:12px;margin-top:22px">%s</p>' % html.escape(pie))
    if sitio:
        h.append('<p style="font-size:12px"><a href="%s/app/">Abrir mi tablero</a> · <a href="%s/cuenta/#alertas">Configurar alertas</a></p>'
                 % (html.escape(sitio), html.escape(sitio)))
    h.append("</div>")
    txt.append(pie)
    if sitio:
        txt.append("Tablero: %s/app/  ·  Configurar alertas: %s/cuenta/#alertas" % (sitio, sitio))
    return asunto, "".join(h), "\n".join(txt)


# ───────────────────────── red ─────────────────────────

def llamar(metodo, url, token, cuerpo=None, extra=None):
    datos = json.dumps(cuerpo).encode("utf-8") if cuerpo is not None else None
    h = {"Authorization": "Bearer " + token, "Accept": "application/json", "User-Agent": "lbgas23-alertas/1.0"}
    if datos is not None:
        h["Content-Type"] = "application/json"
    h.update(extra or {})
    req = urllib.request.Request(url, data=datos, method=metodo, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        raise RuntimeError("%s %s → HTTP %s: %s" % (metodo, url, e.code, e.read().decode("utf-8", "replace")[:300]))


def enviar_resend(llave, remitente, para, asunto, cuerpo_html, cuerpo_txt, idem):
    return llamar("POST", "https://api.resend.com/emails", llave,
                  {"from": remitente, "to": para, "subject": asunto, "html": cuerpo_html, "text": cuerpo_txt},
                  {"Idempotency-Key": idem})


def main():
    ap = argparse.ArgumentParser(description="Envía las alertas diarias a los clientes con plan.")
    ap.add_argument("--origen", default=".")
    ap.add_argument("--sin-enviar", action="store_true", help="No envía ni reserva: imprime los correos")
    ap.add_argument("--cuentas", help="JSON local con cuentas (pruebas), en lugar de pedirlas a la API")
    ap.add_argument("--html-dir", help="Con --sin-enviar: escribe el HTML de cada correo en esta carpeta")
    args = ap.parse_args()

    sitio = os.environ.get("SITIO_URL", "").rstrip("/")
    token = os.environ.get("ALERTAS_TOKEN", "")
    if args.cuentas:
        with io.open(args.cuentas, encoding="utf-8") as fh:
            cuentas = json.load(fh)["cuentas"]
    else:
        if not sitio or not token:
            print("::notice::Sin SITIO_URL o ALERTAS_TOKEN: no hay alertas que enviar todavía.")
            return
        cuentas = llamar("GET", sitio + "/api/interno/alertas", token)["cuentas"]
    if not cuentas:
        print("Ninguna cuenta con alertas activas.")
        return

    d = cargar(args.origen)
    if not d["corte"] or len(d["precios"]) < 10000:
        sys.exit("El corte no está completo (%s estaciones): no se envían alertas." % len(d["precios"]))

    llave = os.environ.get("RESEND_API_KEY", "")
    remitente = os.environ.get("ALERTAS_REMITENTE", "")
    if not args.sin_enviar and (not llave or not remitente):
        print("::notice::Sin RESEND_API_KEY o ALERTAS_REMITENTE: se calcula pero no se envía.")
        args.sin_enviar = True

    enviados = sin_novedad = fallidos = 0
    for c in cuentas:
        a = analizar(c, d)
        resumen = {"estaciones": len(a["estaciones"]),
                   "cambios_radio": sum(len(e.get("competidores", [])) for e in a["estaciones"]),
                   "cambios_propios": sum(len(e.get("propios", [])) for e in a["estaciones"])}
        asunto, cuerpo_html, cuerpo_txt = componer_correo(c, a, sitio)
        if args.sin_enviar:
            if args.html_dir and a["novedad"]:
                os.makedirs(args.html_dir, exist_ok=True)
                with io.open(os.path.join(args.html_dir, "%s.html" % c["user_id"]), "w", encoding="utf-8") as fh:
                    fh.write("<!doctype html><meta charset=utf-8><title>%s</title>%s" % (html.escape(asunto), cuerpo_html))
            print("── %s → %s\n%s\n%s\n" % (c["user_id"], ", ".join(c["destinatarios"]), asunto,
                                         cuerpo_txt if a["novedad"] else "(sin novedad: no se enviaría)"))
            continue
        r = llamar("POST", sitio + "/api/interno/alertas", token,
                   {"accion": "reservar", "user_id": c["user_id"], "fecha_corte": a["corte"]})
        if r.get("ya"):
            continue
        cerrar = {"accion": "cerrar", "id": r["id"], "destinatarios": c["destinatarios"], "resumen": resumen}
        if not a["novedad"]:
            llamar("POST", sitio + "/api/interno/alertas", token, dict(cerrar, estado="sin_novedad"))
            sin_novedad += 1
            continue
        try:
            enviar_resend(llave, remitente, c["destinatarios"], asunto, cuerpo_html, cuerpo_txt,
                          "alerta-%s-%s" % (c["user_id"], a["corte"]))
            llamar("POST", sitio + "/api/interno/alertas", token, dict(cerrar, estado="enviado"))
            enviados += 1
        except Exception as e:  # se anota y se sigue con la siguiente cuenta
            llamar("POST", sitio + "/api/interno/alertas", token, dict(cerrar, estado="fallido", error=str(e)))
            fallidos += 1
            print("::warning::Falló el envío a %s: %s" % (c["user_id"], e))
    print("Corte %s · enviados %d · sin novedad %d · fallidos %d" % (d["corte"], enviados, sin_novedad, fallidos))
    if fallidos:
        sys.exit(1)


if __name__ == "__main__":
    main()
