# Prueba de navegador (opcional). Requiere: pip install playwright && playwright install chromium.
# 1) node scripts/construir_web.mjs  2) python3 scripts/publicar_r2.py --origen . --salida /tmp/r2 --sin-subir
# 3) node tests/e2e/servidor.mjs 8799 /tmp/r2   4) python3 tests/e2e/navegador.py  (desde la raíz del repo)
import json, sys, time, base64
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8799"
tok = json.load(open("tests/e2e/.tokens.json"))

def sesion(u, email):
    exp = int(time.time()) + 3600
    b64 = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")
    # Un JWT de forma válida para supabase-js; el servidor simulado reconoce
    # el token por su texto completo, que se registra abajo.
    return {"access_token": u["token"], "refresh_token": "r", "expires_in": 3600, "expires_at": exp,
            "token_type": "bearer", "user": {"id": u["id"], "email": email, "aud": "authenticated", "role": "authenticated",
            "app_metadata": {}, "user_metadata": {}, "created_at": "2026-12-09T00:00:00Z"}}

res = {}
with sync_playwright() as p:
    nav = p.chromium.launch()

    # 1) Sin sesión: /app/ redirige a /cuenta/
    ctx = nav.new_context(viewport={"width": 1440, "height": 900})
    pg = ctx.new_page()
    pg.goto(BASE + "/app/")
    pg.wait_for_url("**/cuenta/**", timeout=15000)
    res["sin_sesion_redirige"] = pg.url
    pg.screenshot(path="/tmp/lbgas23-e2e-cuenta_login.png")
    ctx.close()

    # 2) Titular con cortesía ENERSO: el tablero carga datos por /api/datos
    ctx = nav.new_context(viewport={"width": 1440, "height": 900})
    s = sesion(tok["titular"], "enerso@ejemplo.mx")
    ctx.add_init_script("localStorage.setItem('lbgas23-sesion', %s); localStorage.setItem('lbgas23:consentimiento:v1','1');" % json.dumps(json.dumps(s)))
    pg = ctx.new_page()
    errores, peticiones = [], []
    pg.on("console", lambda m: errores.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: errores.append("pageerror: " + str(e)))
    pg.on("requestfinished", lambda r: peticiones.append((r.url, r.response().status if r.response() else None, r.headers.get("authorization", "")[:12])))
    pg.goto(BASE + "/app/")
    pg.wait_for_function("() => document.querySelector('#appTitle') && window.APP_CONFIG && window.APP_CONFIG.MIS_MAX === 10", timeout=20000)
    time.sleep(6)
    res["datos"] = [(u.replace(BASE, ""), st, a) for (u, st, a) in peticiones if "/api/" in u]
    res["errores_consola"] = errores[:10]
    res["estado"] = pg.evaluate("() => (document.getElementById('statusText')||document.querySelector('[id*=status]')||{}).textContent")
    res["botones_cuenta"] = pg.evaluate("() => [...document.querySelectorAll('.topbar__tools a, .topbar__tools button')].map(b=>b.textContent.trim()).slice(-3)")
    res["estados_en_selector"] = pg.evaluate("() => { const s=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>o.textContent.includes('Jalisco'))); return s ? [...s.options].map(o=>o.textContent.trim()).slice(0,9) : null }")
    res["filas_tabla"] = pg.evaluate("() => document.querySelectorAll('table tbody tr').length")
    pg.screenshot(path="/tmp/lbgas23-e2e-tablero.png")

    # 3) Mi cuenta del mismo titular
    pg.goto(BASE + "/cuenta/")
    pg.wait_for_selector("#secPanel:not([hidden])", timeout=15000)
    time.sleep(1)
    res["cuenta_chip"] = pg.text_content("#accesoChip")
    res["cuenta_datos"] = pg.text_content("#accesoDatos")
    pg.screenshot(path="/tmp/lbgas23-e2e-cuenta_titular.png", full_page=True)
    ctx.close()

    # 4) Usuario sin plan: el tablero muestra la pantalla de plan
    ctx = nav.new_context(viewport={"width": 1440, "height": 900})
    s = sesion(tok["sinPlan"], "sinplan@ejemplo.mx")
    ctx.add_init_script("localStorage.setItem('lbgas23-sesion', %s);" % json.dumps(json.dumps(s)))
    pg = ctx.new_page()
    pg.goto(BASE + "/app/")
    pg.wait_for_selector("text=Tu cuenta no tiene un plan activo", timeout=15000)
    res["sin_plan_app"] = "pantalla de plan mostrada"
    pg.goto(BASE + "/cuenta/?accion=contratar&estaciones=4&periodo=anual")
    pg.wait_for_selector("#plan:not([hidden])", timeout=15000)
    time.sleep(0.5)
    res["cuenta_sin_plan_monto"] = pg.text_content("#planMonto") + " | " + pg.text_content("#planDetalle")
    pg.screenshot(path="/tmp/lbgas23-e2e-cuenta_sin_plan.png", full_page=True)
    ctx.close()

    # 5) Landing con la calculadora
    ctx = nav.new_context(viewport={"width": 1440, "height": 900})
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(BASE + "/#planes")
    pg.fill("#calcN", "7") if False else pg.eval_on_selector("#calcN", "e => { e.value = 7; e.dispatchEvent(new Event('input')); }")
    res["landing_calc"] = pg.text_content("#calcMonto") + " | " + pg.text_content("#calcDetalle")
    pg.locator("#calculadora").screenshot(path="/tmp/lbgas23-e2e-landing_calc.png")
    pg.locator("#para-quien").screenshot(path="/tmp/lbgas23-e2e-landing_paraquien.png")
    res["landing_errores"] = errs
    ctx = nav.new_context(viewport={"width": 390, "height": 844})
    pg = ctx.new_page(); pg.goto(BASE + "/")
    res["landing_movil_desborde"] = pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    nav.close()

print(json.dumps(res, ensure_ascii=False, indent=1))
