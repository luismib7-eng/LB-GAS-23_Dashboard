/* Servidor local para pruebas de navegador: sirve dist/ y atiende /api/* con
   las funciones reales sobre el simulador de Supabase/Stripe y un R2 local.
   Uso: node tests/e2e/servidor.mjs <puerto> <carpeta_r2>
   No es para producción: en producción esto lo hace Cloudflare Pages. */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nuevoBackend, bucketLocal } from "../_simulador.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIST = path.join(RAIZ, "dist");
const PUERTO = Number(process.argv[2] || 8799);
const R2 = process.argv[3];

const b = nuevoBackend();
globalThis.fetch = b.fetch;      // las funciones solo hablan con el simulador
const titular = b.usuario("enerso@ejemplo.mx");
const sinPlan = b.usuario("sinplan@ejemplo.mx");
b.tablas.subscriptions.push({ id: "s1", user_id: titular.id, origen: "cortesia", estado: "activa", estaciones: 10,
  alcance_nacional: false, estados: ["Jalisco", "Guanajuato", "Michoacán", "Aguascalientes", "Colima", "Zacatecas"],
  radio_km: 5, fin: null, creado: new Date().toISOString(), etiqueta: "ENERSO" });
Object.assign(b.perfil(titular.id), { nombre: "Bernardo", empresa: "ENERSO", estados: ["Jalisco"], rfc: null });
fs.writeFileSync(path.join(RAIZ, "tests/e2e/.tokens.json"), JSON.stringify({ titular, sinPlan }));

const env = b.env({ DATOS: await bucketLocal(R2, "v1/cortes/prueba/"), SITIO_URL: "http://127.0.0.1:" + PUERTO,
  DIAS_PRUEBA: "7" });

const rutas = {
  "/api/config": () => import("../../functions/api/config.js"),
  "/api/me": () => import("../../functions/api/me.js"),
  "/api/perfil": () => import("../../functions/api/perfil.js"),
  "/api/checkout": () => import("../../functions/api/checkout.js"),
  "/api/prueba": () => import("../../functions/api/prueba.js"),
};
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain", ".xml": "application/xml" };

async function api(req, res, url) {
  const cuerpo = await new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c))); });
  const request = new Request(url.href, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : cuerpo });
  let r;
  if (url.pathname === "/api/publico") {
    r = Response.json({ supabaseUrl: "http://127.0.0.1:" + PUERTO + "/supa", supabaseAnonKey: "anon", configurado: true,
      modoPrueba: true, diasPrueba: 7, maxEstadosAutoservicio: 2, googleHabilitado: false, speiHabilitado: true, demoUrl: "" });
  } else if (url.pathname.startsWith("/api/datos/")) {
    const m = await import("../../functions/api/datos/[archivo].js");
    r = await m.onRequestGet({ request, env, params: { archivo: decodeURIComponent(url.pathname.slice(11)) } });
  } else if (rutas[url.pathname]) {
    const m = await rutas[url.pathname]();
    const fn = m["onRequest" + req.method[0] + req.method.slice(1).toLowerCase()];
    r = fn ? await fn({ request, env }) : new Response("405", { status: 405 });
  } else r = new Response("{}", { status: 404 });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:" + PUERTO);
  try {
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    if (url.pathname.startsWith("/supa/")) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end("{}"); }
    let ruta = path.join(DIST, decodeURIComponent(url.pathname));
    if (!ruta.startsWith(DIST)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(ruta) && fs.statSync(ruta).isDirectory()) ruta = path.join(ruta, "index.html");
    if (!fs.existsSync(ruta)) { res.writeHead(404); return res.end("no"); }
    res.writeHead(200, { "Content-Type": TIPOS[path.extname(ruta)] || "application/octet-stream" });
    fs.createReadStream(ruta).pipe(res);
  } catch (e) { console.error(e); res.writeHead(500); res.end(String(e)); }
}).listen(PUERTO, "127.0.0.1", () => console.log("listo " + PUERTO));
