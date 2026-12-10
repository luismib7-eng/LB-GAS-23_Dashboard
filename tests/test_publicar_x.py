# -*- coding: utf-8 -*-
"""Pruebas del publicador de X y de las alertas por correo (python3 -m unittest)."""
import contextlib
import copy
import csv
import io
import json
import os
import random
import re
import sys
import tempfile
import unittest
from unittest import mock

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(RAIZ, "scripts"))
import publicar_x as px            # noqa: E402
import alertas_suscriptores as al  # noqa: E402


def leer(nombre):
    with io.open(os.path.join(RAIZ, nombre), encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh))


class Metricas(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = px.metricas(RAIZ)

    def test_promedio_nacional_sale_del_historico_tal_cual(self):
        h = [r for r in leer("historico.csv") if r["Ambito"] == "nacional" and r["Fecha"] == self.m["corte"]]
        for r in h:
            self.assertEqual(self.m["nacional"][r["Producto"]]["promedio"], round(float(r["Promedio"]), 2))

    def test_distribucion_recalculada_de_forma_independiente(self):
        filas = [r for r in leer("fallback.csv") if r["Fecha"] == self.m["corte"]]
        die = [float(r["Diesel"]) for r in filas if r["Diesel"]]
        esperado = round(100.0 * sum(1 for p in die if p >= 27.0) / len(die), 1)
        self.assertEqual(self.m["distribucion"]["Diesel"]["en_o_sobre_tope_pct"], esperado)
        self.assertEqual(self.m["estaciones_corte"], len(filas))

    def test_topes_vienen_del_index_html(self):
        self.assertEqual(self.m["topes"]["Regular"], 24.0)
        self.assertEqual(self.m["topes"]["Diesel"], 27.0)


class Texto(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = px.metricas(RAIZ)
        cls.nombres = {r["Estacion"] for r in leer("catalogo_estaciones.csv") if len(r["Estacion"]) > 12}

    def test_peso_x(self):
        self.assertEqual(px.peso_x("abc"), 3)
        self.assertEqual(px.peso_x("Diésel ñ · –"), 12)
        self.assertEqual(px.peso_x("⛽"), 2)
        self.assertEqual(px.peso_x("ver https://monitor.lbgas.mx/algo/muy/largo"), 4 + 23)

    def test_resumen_y_alertas_caben_en_280_y_no_nombran_estaciones(self):
        rnd = random.Random(7)
        for i in range(300):
            mm = copy.deepcopy(self.m)
            for p in mm["nacional"].values():
                p["cambio"] = round(rnd.uniform(-0.5, 0.5), 2)
            for d in mm["distribucion"].values():
                d["cambio_pp"] = round(rnd.uniform(-5, 5), 1)
            for e in mm["estatal"].values():
                e["cambio"] = round(rnd.uniform(-1, 1), 2)
            al_ = px.detectar_alertas(mm, 0.05, 0.20, 1.0)
            enlace = "https://monitor.lbgas.mx" if i % 2 else ""
            tipo, t = px.componer(mm, al_, enlace=enlace)
            self.assertLessEqual(px.peso_x(t), 280, t)
            self.assertIn("8 dic 2026" if mm["corte"] == "2026-12-08" else "corte", t)
            self.assertEqual(tipo, "alerta" if al_ else "resumen")
            for n in self.nombres:
                self.assertNotIn(n, t)
            # El pacto se describe como voluntario; nunca como multa o ilegalidad.
            self.assertNotRegex(t.lower(), r"multa|ilegal|incumpl|sanci")

    def test_sin_cambios_no_hay_alerta(self):
        mm = copy.deepcopy(self.m)
        for p in mm["nacional"].values():
            p["cambio"] = 0.0
        for d in mm["distribucion"].values():
            d["cambio_pp"] = 0.0
        for e in mm["estatal"].values():
            e["cambio"] = 0.0
        self.assertEqual(px.detectar_alertas(mm, 0.05, 0.20, 1.0), [])


class Oauth(unittest.TestCase):
    def test_vector_publicado_por_x(self):
        ll = {"X_API_KEY": "xvz1evFS4wEEPTGEFPHBog", "X_API_SECRET": "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
              "X_ACCESS_TOKEN": "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
              "X_ACCESS_TOKEN_SECRET": "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE"}
        h = px.cabecera_oauth1("POST", "https://api.twitter.com/1.1/statuses/update.json", ll,
                               nonce="kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg", ts=1318622958,
                               extra={"status": "Hello Ladies + Gentlemen, a signed OAuth request!", "include_entities": "true"})
        self.assertIn('oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"', h)
        self.assertNotIn("status=", h)


class Bitacora(unittest.TestCase):
    def test_un_corte_publicado_no_se_vuelve_a_publicar(self):
        d = tempfile.mkdtemp()
        self.assertFalse(px.ya_publicado(d, "2026-12-08"))
        px.anotar(d, {"fecha_corte": "2026-12-08", "tipo": "resumen", "publicado_en": "x", "id_post": "1", "texto": "a,b\nc"})
        self.assertTrue(px.ya_publicado(d, "2026-12-08"))
        self.assertFalse(px.ya_publicado(d, "2026-12-09"))

    def test_borrador_no_llama_a_la_red(self):
        with mock.patch("urllib.request.urlopen", side_effect=AssertionError("no debía llamar a X")), \
             mock.patch.object(sys, "argv", ["publicar_x.py", "--origen", RAIZ, "--max-dias", "100000"]), \
             mock.patch.dict(os.environ, {"X_API_KEY": "k", "X_API_SECRET": "s", "X_ACCESS_TOKEN": "t", "X_ACCESS_TOKEN_SECRET": "u"}), \
             contextlib.redirect_stdout(io.StringIO()):
            px.main()

    def test_publicar_sin_llaves_no_llama_a_la_red(self):
        limpio = {k: v for k, v in os.environ.items() if not k.startswith("X_")}
        with mock.patch("urllib.request.urlopen", side_effect=AssertionError("no debía llamar a X")), \
             mock.patch.object(sys, "argv", ["publicar_x.py", "--origen", RAIZ, "--publicar", "--max-dias", "100000"]), \
             mock.patch.dict(os.environ, limpio, clear=True), \
             contextlib.redirect_stdout(io.StringIO()):
            px.main()

    def test_publicar_firma_y_anota(self):
        d = tempfile.mkdtemp()
        for f in ("historico.csv", "fallback.csv", "movimientos.csv", "index.html"):
            os.symlink(os.path.join(RAIZ, f), os.path.join(d, f))
        visto = {}

        class Resp:
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return json.dumps({"data": {"id": "1999"}}).encode()

        def falso(req, timeout=0):
            visto["url"] = req.full_url
            visto["auth"] = req.headers["Authorization"]
            visto["cuerpo"] = json.loads(req.data)
            return Resp()
        with mock.patch("urllib.request.urlopen", side_effect=falso), \
             mock.patch.object(sys, "argv", ["publicar_x.py", "--origen", d, "--publicar", "--max-dias", "100000"]), \
             mock.patch.dict(os.environ, {"X_API_KEY": "k", "X_API_SECRET": "s", "X_ACCESS_TOKEN": "t", "X_ACCESS_TOKEN_SECRET": "u"}):
            with contextlib.redirect_stdout(io.StringIO()):
                px.main()
                px.main()   # segunda vez: ya publicado, no vuelve a llamar
        self.assertEqual(visto["url"], "https://api.x.com/2/tweets")
        self.assertTrue(visto["auth"].startswith("OAuth "))
        self.assertLessEqual(px.peso_x(visto["cuerpo"]["text"]), 280)
        filas = list(csv.DictReader(io.open(os.path.join(d, px.BITACORA), encoding="utf-8")))
        self.assertEqual(len(filas), 1)
        self.assertEqual(filas[0]["id_post"], "1999")


class Alertas(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.d = al.cargar(RAIZ)
        mov = [r for r in leer("movimientos.csv") if r["Fecha"] == cls.d["corte"] and r["Municipio"] == "Guadalajara"]
        cls.permiso = mov[0]["Permiso CRE"]

    def test_competidores_dentro_del_radio_y_sobre_el_umbral(self):
        c = {"user_id": "u", "destinatarios": ["a@b.mx"], "permisos": [self.permiso], "umbral": 0.05, "radio_km": 10}
        a = al.analizar(c, self.d)
        e = a["estaciones"][0]
        yo = self.d["catalogo"][self.permiso]
        for m in e["competidores"]:
            otro = self.d["catalogo"][m["permiso"]]
            self.assertLessEqual(al.km(yo["lat"], yo["lon"], otro["lat"], otro["lon"]), 10)
            self.assertGreaterEqual(abs(m["cambio"]), 0.05 - 1e-9)
            self.assertNotEqual(m["permiso"], self.permiso)
        # Recuento independiente de movimientos en el radio
        esperado = 0
        for r in leer("movimientos.csv"):
            if r["Fecha"] != self.d["corte"] or r["Permiso CRE"] == self.permiso:
                continue
            o = self.d["catalogo"].get(r["Permiso CRE"])
            if o and o["lat"] is not None and al.km(yo["lat"], yo["lon"], o["lat"], o["lon"]) <= 10 and abs(float(r["Cambio"])) >= 0.05 - 1e-9:
                esperado += 1
        self.assertEqual(len(e["competidores"]), esperado)
        self.assertTrue(a["novedad"])

    def test_correo_escapa_html_y_trae_fuente(self):
        d = copy.deepcopy(self.d)
        d["catalogo"][self.permiso]["estacion"] = "<script>alert(1)</script>"
        c = {"user_id": "u", "destinatarios": ["a@b.mx"], "permisos": [self.permiso], "umbral": 0.10, "radio_km": 5}
        asunto, h, t = al.componer_correo(c, al.analizar(c, d), "https://monitor.lbgas.mx")
        self.assertNotIn("<script>", h)
        self.assertIn("&lt;script&gt;", h)
        self.assertIn("Comisión Nacional de Energía", t)
        self.assertIn("no estima márgenes", t)

    def test_permiso_inexistente_se_declara_no_se_inventa(self):
        c = {"user_id": "u", "destinatarios": ["a@b.mx"], "permisos": ["PL/1/EXP/ES/2099"], "umbral": 0.1, "radio_km": 5}
        a = al.analizar(c, self.d)
        self.assertTrue(a["estaciones"][0]["no_encontrada"])
        self.assertFalse(a["novedad"])


if __name__ == "__main__":
    unittest.main()
