#!/usr/bin/env node
/* =====================================================================
   Construye dist/ — lo ÚNICO que publica Cloudflare Pages.
   ---------------------------------------------------------------------
   Comando de compilación en Cloudflare Pages:  node scripts/construir_web.mjs
   Directorio de salida:                        dist

   Arma:
     dist/            ← web/ (landing, cuenta, legales, js, css, vendor)
     dist/app/        ← el tablero: index.html de la RAÍZ con dos cambios
                        (arranque con sesión y <script id="app"> diferido),
                        más sw.js, manifest.json e iconos.
     dist/_routes.json← las Functions solo atienden /api/*

   Y se NIEGA a terminar si en dist/ queda un solo archivo de datos (.csv,
   .xlsx, .xml): los datos viven en R2, detrás de /api/datos. Esa negativa es
   la garantía física de que el sitio público ya no sirve el padrón.

   Sin dependencias: Node 18+.
   ===================================================================== */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB = path.join(RAIZ, "web");
const DIST = path.join(RAIZ, "dist");
const APP_ARCHIVOS = ["sw.js", "manifest.json", "favicon.png", "apple-touch-icon.png",
  "icono-192.png", "icono-512.png", "icono-512-maskable.png"];
const PROHIBIDOS = /\.(csv|xlsx|xls|xml|tsv|json)$/i;
/* Excepciones con nombre y ruta exactos: no son datos del padrón. */
const PERMITIDOS = new Set(["sitemap.xml", "_routes.json", "app/manifest.json"]);

function falla(msg) {
  console.error("\n✗ " + msg + "\n");
  process.exit(1);
}

function contar(texto, sub) {
  let n = 0, i = 0;
  while ((i = texto.indexOf(sub, i)) !== -1) { n++; i += sub.length; }
  return n;
}

/* Tablero para /app/: arranque con sesión antes de la aplicación. */
export function prepararTablero(html) {
  const ABRE_CONFIG = '<script id="config">';
  const ABRE_APP = '<script id="app">';
  if (contar(html, ABRE_CONFIG) !== 1) falla('index.html debe tener exactamente un <script id="config">.');
  if (contar(html, ABRE_APP) !== 1) falla('index.html debe tener exactamente un <script id="app">.');

  const finConfig = html.indexOf("</script>", html.indexOf(ABRE_CONFIG));
  if (finConfig < 0) falla("No se encontró el cierre del bloque de configuración.");
  const corte = finConfig + "</script>".length;
  const arranque =
    '\n<!-- Modo suscripción (insertado por scripts/construir_web.mjs) -->\n' +
    '<script src="/vendor/supabase.js"></script>\n' +
    '<script src="/js/sesion.js"></script>\n' +
    '<script src="arranque.js"></script>\n';
  let out = html.slice(0, corte) + arranque + html.slice(corte);

  // La aplicación no se ejecuta sola: la ejecuta arranque.js con la
  // configuración del usuario ya mezclada.
  out = out.replace(ABRE_APP, '<script id="app" type="text/plain">');

  // La CSP en <meta> del tablero solo permite conectarse a 'self'. Con
  // sesión, supabase-js renueva el token contra *.supabase.co cada hora: sin
  // este ajuste la renovación se bloquea y la sesión se cae a los 60 minutos.
  const CSP_VIEJA = "connect-src 'self';";
  if (contar(out, CSP_VIEJA) !== 1) falla("No se encontró exactamente un `connect-src 'self';` en la CSP del tablero.");
  out = out.replace(CSP_VIEJA, "connect-src 'self' https://*.supabase.co;");

  // Texto del aviso de almacenamiento: con cuentas, «no recaba datos
  // personales» dejaría de ser cierto para el servicio (regla 1.6).
  const viejo = "No usa cookies de rastreo ni recaba datos personales.";
  const nuevo = "No usa cookies de rastreo ni de publicidad. Los datos de tu cuenta se tratan conforme al " +
    '<a href="/legal/privacidad.html">Aviso de Privacidad</a>.';
  if (out.includes(viejo)) out = out.replace(viejo, nuevo);
  else console.warn("! No se encontró el texto del aviso de almacenamiento en index.html; revisa que siga siendo cierto.");

  if (!out.includes('<script id="app" type="text/plain">') || !out.includes('src="arranque.js"')) {
    falla("La preparación del tablero no quedó completa.");
  }
  return out;
}

function copiarDir(origen, destino, excluir = () => false) {
  fs.mkdirSync(destino, { recursive: true });
  for (const e of fs.readdirSync(origen, { withFileTypes: true })) {
    const o = path.join(origen, e.name), d = path.join(destino, e.name);
    if (excluir(o, e)) continue;
    if (e.isDirectory()) copiarDir(o, d, excluir);
    else fs.copyFileSync(o, d);
  }
}

function listar(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listar(p));
    else out.push(p);
  }
  return out;
}

function construir() {
  fs.rmSync(DIST, { recursive: true, force: true });

  // 1) Sitio: todo web/ salvo la carpeta app/ (se arma aparte).
  copiarDir(WEB, DIST, (o) => path.relative(WEB, o) === "app");

  // 2) Tablero
  const app = path.join(DIST, "app");
  fs.mkdirSync(app, { recursive: true });
  const html = fs.readFileSync(path.join(RAIZ, "index.html"), "utf8");
  fs.writeFileSync(path.join(app, "index.html"), prepararTablero(html));
  fs.copyFileSync(path.join(WEB, "app", "arranque.js"), path.join(app, "arranque.js"));
  for (const f of APP_ARCHIVOS) {
    const o = path.join(RAIZ, f);
    if (!fs.existsSync(o)) falla("Falta " + f + " en la raíz del repositorio.");
    fs.copyFileSync(o, path.join(app, f));
  }

  // 3) Rutas de Functions: solo /api/*. Lo demás es estático y no consume
  //    peticiones del plan de Workers.
  fs.writeFileSync(path.join(DIST, "_routes.json"),
    JSON.stringify({ version: 1, include: ["/api/*"], exclude: [] }, null, 2) + "\n");

  // 4) Candado: ningún archivo de datos en lo publicado.
  const archivos = listar(DIST);
  const datos = archivos.filter((f) => PROHIBIDOS.test(f) &&
    !PERMITIDOS.has(path.relative(DIST, f).split(path.sep).join("/")));
  if (datos.length) {
    falla("dist/ contiene archivos de datos y NO se publica:\n  " +
      datos.map((f) => path.relative(RAIZ, f)).join("\n  "));
  }

  const peso = archivos.reduce((s, f) => s + fs.statSync(f).size, 0);
  console.log("✓ dist/ listo: " + archivos.length + " archivos, " + (peso / 1048576).toFixed(2) +
    " MB, sin archivos de datos.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  construir();
}
