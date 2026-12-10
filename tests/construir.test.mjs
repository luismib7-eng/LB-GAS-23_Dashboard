import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { prepararTablero } from "../scripts/construir_web.mjs";

const RAIZ = new URL("..", import.meta.url).pathname;

test("el tablero de /app/ difiere el script de la app, carga la sesión y abre la CSP a Supabase", () => {
  const html = fs.readFileSync(path.join(RAIZ, "index.html"), "utf8");
  const out = prepararTablero(html);
  assert.equal((out.match(/<script id="app" type="text\/plain">/g) || []).length, 1);
  assert.ok(!out.includes('<script id="app">'));
  const iConfig = out.indexOf('<script id="config">'), iArr = out.indexOf('src="arranque.js"'), iApp = out.indexOf('<script id="app"');
  assert.ok(iConfig < iArr && iArr < iApp, "el arranque va entre la configuración y la aplicación");
  assert.ok(out.includes("connect-src 'self' https://*.supabase.co;"));
  assert.ok(!out.includes("ni recaba datos personales"));
  // Fuera de esos cambios, el contenido de la aplicación es el mismo.
  const app = (h, abre) => h.slice(h.indexOf(abre) + abre.length, h.indexOf("</script>", h.indexOf(abre)));
  assert.equal(app(out, '<script id="app" type="text/plain">'), app(html, '<script id="app">'));
});

test("el index.html de la raíz NO se modifica (sigue sirviendo a GitHub Pages y a preparar_cliente.py)", () => {
  const html = fs.readFileSync(path.join(RAIZ, "index.html"), "utf8");
  assert.equal((html.match(/<script id="app">/g) || []).length, 1);
  assert.ok(!html.includes("arranque.js"));
});

test("la construcción completa no publica ningún archivo de datos", () => {
  execFileSync("node", ["scripts/construir_web.mjs"], { cwd: RAIZ });
  const lista = [];
  const recorrer = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name); e.isDirectory() ? recorrer(p) : lista.push(path.relative(path.join(RAIZ, "dist"), p)); } };
  recorrer(path.join(RAIZ, "dist"));
  assert.deepEqual(lista.filter((f) => /\.(csv|xlsx|xml)$/i.test(f)), ["sitemap.xml"]);
  for (const f of ["index.html", "cuenta/index.html", "app/index.html", "app/sw.js", "app/arranque.js",
    "legal/terminos.html", "legal/privacidad.html", "_headers", "_routes.json", "vendor/supabase.js", "js/precios.js"]) {
    assert.ok(lista.includes(f), "falta " + f);
  }
  const rutas = JSON.parse(fs.readFileSync(path.join(RAIZ, "dist/_routes.json"), "utf8"));
  assert.deepEqual(rutas.include, ["/api/*"]);
});

test("ninguna llave secreta ni la palabra service_role aparece en lo publicado", () => {
  const sospechosos = /sk_live_[0-9a-zA-Z]{8}|sk_test_[0-9a-zA-Z]{8}|whsec_[0-9a-zA-Z]{8}|SERVICE_ROLE_KEY/;
  const revisar = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) revisar(p);
    else if (/\.(html|js|css|txt|json)$/.test(e.name)) assert.ok(!sospechosos.test(fs.readFileSync(p, "utf8")), "posible secreto en " + p);
  } };
  revisar(path.join(RAIZ, "dist"));
});

test("sw.js deja pasar /api/ sin caché y subió de versión", () => {
  const sw = fs.readFileSync(path.join(RAIZ, "sw.js"), "utf8");
  assert.match(sw, /url\.pathname\.indexOf\("\/api\/"\) === 0\) return;/);
  assert.match(sw, /VERSION = "lbgas23-v13"/);
});
