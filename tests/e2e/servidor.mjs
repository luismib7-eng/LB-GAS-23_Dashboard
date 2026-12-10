/* =====================================================================
   Servidor de DEMOSTRACIÓN y de pruebas de navegador
   ---------------------------------------------------------------------
   Sirve dist/ y atiende /api/* con las funciones REALES de functions/, pero
   sobre un Supabase y un Stripe SIMULADOS en memoria y un R2 local con el
   corte real recortado por publicar_r2.py. Nada sale a internet, no hay
   cobros y todo se borra al detener el servidor.

   Uso:   node tests/e2e/servidor.mjs <puerto> <carpeta_r2>
   Luego: abre /demo/ para entrar como un usuario de prueba.

   Lo usa .devcontainer/ (GitHub Codespaces) y tests/e2e/navegador.py.
   NO es para producción: en producción esto lo hace Cloudflare Pages.
   ===================================================================== */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nuevoBackend, bucketLocal } from "../_simulador.mjs";
import { firmar } from "../../lib/stripe.js";
import { cuentasParaAlertas } from "../../lib/alertas.js";
import { execFileSync } from "node:child_process";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIST = path.join(RAIZ, "dist");
const PUERTO = Number(process.argv[2] || 8799);
const R2 = process.argv[3];
if (!R2 || !fs.existsSync(path.join(R2, "manifiesto.json"))) {
  console.error("Falta la carpeta del corte. Genérala con:\n  python3 scripts/publicar_r2.py --origen . --salida /tmp/lbgas23-r2 --sin-subir");
  process.exit(1);
}
if (!fs.existsSync(path.join(DIST, "index.html"))) {
  console.error("Falta dist/. Constrúyelo con:  node scripts/construir_web.mjs");
  process.exit(1);
}

/* ---------- backend simulado ---------- */
const b = nuevoBackend();
const ENERSO = ["Jalisco", "Guanajuato", "Michoacán", "Aguascalientes", "Colima", "Zacatecas"];
const titular = b.usuario("enerso@ejemplo.mx");
const sinPlan = b.usuario("sinplan@ejemplo.mx");
b.tablas.subscriptions.push({ id: "s1", user_id: titular.id, origen: "cortesia", estado: "activa", estaciones: 10,
  alcance_nacional: false, estados: ENERSO, radio_km: 5, fin: null, creado: new Date().toISOString(), etiqueta: "ENERSO" });
Object.assign(b.perfil(titular.id), { nombre: "Cuenta de ejemplo ENERSO", empresa: "ENERSO", estados: ["Jalisco"] });
fs.writeFileSync(path.join(RAIZ, "tests/e2e/.tokens.json"), JSON.stringify({ titular, sinPlan }));

let origenActual = "http://127.0.0.1:" + PUERTO;   // se actualiza con cada petición
const sesionesCheckout = new Map();                  // cs_... -> sesión simulada
let nSub = 0;

/* Stripe simulado para la demo: Checkout y Portal apuntan a páginas locales
   (/demo/pagar, /demo/portal) en lugar de a stripe.com. */
globalThis.fetch = async (entrada, init) => {
  const url = typeof entrada === "string" ? entrada : entrada.url;
  const metodo = (init && init.method) || "GET";
  if (url === "https://api.stripe.com/v1/checkout/sessions" && metodo === "POST") {
    const f = Object.fromEntries(new URLSearchParams(init.body));
    const id = "cs_demo_" + (sesionesCheckout.size + 1);
    sesionesCheckout.set(id, {
      id, mode: f.mode, customer: f.customer, client_reference_id: f.client_reference_id,
      success_url: f.success_url.replace("{CHECKOUT_SESSION_ID}", id), cancel_url: f.cancel_url,
      metadata: { user_id: f["metadata[user_id]"], periodo: f["metadata[periodo]"], estaciones: f["metadata[estaciones]"] },
      quantity: Number(f["line_items[0][quantity]"] || 1), price: f["line_items[0][price]"],
      spei: Object.values(f).includes("customer_balance")
    });
    return Response.json({ id, url: origenActual + "/demo/pagar?cs=" + id });
  }
  if (url === "https://api.stripe.com/v1/billing_portal/sessions" && metodo === "POST") {
    const f = Object.fromEntries(new URLSearchParams(init.body));
    return Response.json({ url: origenActual + "/demo/portal?cus=" + encodeURIComponent(f.customer) });
  }
  return b.fetch(entrada, init);
};

const env = b.env({ DATOS: await bucketLocal(R2, "v1/cortes/prueba/"), DIAS_PRUEBA: "7", CP_EMISOR: "44100" });
// El regreso de Checkout y del portal debe volver a donde corre la demo
// (127.0.0.1 o el dominio de Codespaces), no al dominio de producción.
Object.defineProperty(env, "SITIO_URL", { get: () => origenActual, enumerable: true });

async function webhook(tipo, objeto) {
  const { onRequestPost } = await import("../../functions/api/webhooks/stripe.js");
  const cuerpo = JSON.stringify({ id: "evt_demo_" + Date.now() + Math.random().toString(16).slice(2, 6), type: tipo,
    created: Math.floor(Date.now() / 1000), data: { object: objeto } });
  const t = Math.floor(Date.now() / 1000);
  const firma = "t=" + t + ",v1=" + await firmar(cuerpo, env.STRIPE_WEBHOOK_SECRET, t);
  const r = await onRequestPost({ request: new Request("http://x/api/webhooks/stripe",
    { method: "POST", headers: { "Stripe-Signature": firma }, body: cuerpo }), env });
  return r.json();
}

/* ---------- páginas de la demo ---------- */
const ESTILO = `<style>body{font-family:system-ui,sans-serif;background:#0A111E;color:#F0F4F8;max-width:640px;margin:40px auto;padding:0 20px;line-height:1.5}
a,button{display:inline-block;margin:6px 6px 6px 0;padding:10px 16px;border-radius:8px;border:1px solid #D8A64A;background:transparent;color:#F0F4F8;text-decoration:none;font:inherit;cursor:pointer}
.p{background:#D8A64A;color:#0A111E;font-weight:600}.aviso{border:1px dashed #D8A64A;padding:10px 14px;border-radius:8px;color:#D8A64A}
code{color:#10B981}</style>`;

function pagina(titulo, cuerpo) {
  return `<!doctype html><html lang="es-MX"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title>${ESTILO}</head><body>
<p class="aviso">DEMOSTRACIÓN · Supabase y Stripe simulados en memoria. Sin cobros reales. Se reinicia al apagar el servidor.</p>
<h1>${titulo}</h1>${cuerpo}</body></html>`;
}

function sesionJs(u, email, destino) {
  const s = { access_token: u.token, refresh_token: "demo", expires_in: 2592000,
    expires_at: Math.floor(Date.now() / 1000) + 2592000, token_type: "bearer",
    user: { id: u.id, email, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } };
  return `localStorage.setItem('lbgas23-sesion', ${JSON.stringify(JSON.stringify(s))}); location.href=${JSON.stringify(destino)};`;
}

function paginaEntrar(url) {
  const nuevo = url.searchParams.get("nuevo");
  if (nuevo) {
    const email = "nuevo" + Date.now().toString().slice(-6) + "@ejemplo.mx";
    const u = b.usuario(email);
    return pagina("Entrando…", `<script>${sesionJs(u, email, "/cuenta/")}</script>`);
  }
  const pendientes = b.tablas.subscriptions.filter((s) => s.origen === "anual" && s.estado === "pendiente_pago");
  const lista = pendientes.map((s) =>
    `<form method="post" action="/demo/confirmar-spei"><input type="hidden" name="cs" value="${s.stripe_checkout_session_id}">
     <button class="p">Confirmar transferencia de ${s.stripe_checkout_session_id}</button></form>`).join("");
  return pagina("Entrar a la demostración", `
<p>Elige con quién entrar. El enlace mágico por correo no funciona aquí (no hay correo real); estos botones crean la sesión directamente.</p>
<button class="p" onclick="${sesionJs(titular, "enerso@ejemplo.mx", "/app/").replace(/"/g, "&quot;")}">Cliente con cortesía (6 entidades de ENERSO) → tablero</button>
<button onclick="${sesionJs(titular, "enerso@ejemplo.mx", "/cuenta/").replace(/"/g, "&quot;")}">Mismo cliente → Mi cuenta</button>
<button onclick="${sesionJs(sinPlan, "sinplan@ejemplo.mx", "/cuenta/").replace(/"/g, "&quot;")}">Usuario sin plan → Mi cuenta</button>
<a href="/demo/?nuevo=1">Usuario nuevo (para probar prueba gratis o compra desde cero)</a>
<h2>Alertas por correo</h2>
<p>Configura estaciones en «Mi cuenta → Alertas por correo» y luego genera los correos del corte (no se envían: se muestran aquí).</p>
<a href="/demo/alertas">Ver los correos de alertas del corte</a>
<h2>Transferencias SPEI pendientes</h2>
${lista || "<p>Ninguna. Aparecen aquí cuando compras un plan anual y eliges «transferencia».</p>"}
<p><a href="/">Ir a la landing</a> <a href="/api/salud">/api/salud</a></p>`);
}

function paginaAlertas() {
  const cuentas = cuentasParaAlertas({ configs: b.tablas.alertas_config, subs: b.tablas.subscriptions,
    perfiles: b.tablas.profiles, miembros: b.tablas.miembros }, env);
  if (!cuentas.length) return pagina("Alertas del corte", "<p>Ninguna cuenta con alertas activas y estaciones elegidas.</p><a href=\"/demo/\">Volver</a>");
  const tmp = fs.mkdtempSync("/tmp/lbgas23-alertas-");
  fs.writeFileSync(path.join(tmp, "cuentas.json"), JSON.stringify({ cuentas }));
  const salida = execFileSync("python3", [path.join(RAIZ, "scripts/alertas_suscriptores.py"), "--origen", RAIZ,
    "--sin-enviar", "--cuentas", path.join(tmp, "cuentas.json"), "--html-dir", tmp], { env: { ...process.env, SITIO_URL: origenActual } }).toString();
  const correos = fs.readdirSync(tmp).filter((f) => f.endsWith(".html"))
    .map((f) => fs.readFileSync(path.join(tmp, f), "utf8")).map((h) =>
      `<iframe style="width:100%;height:560px;background:#fff;border:0;border-radius:8px" srcdoc="${h.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`).join("");
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return pagina("Alertas del corte", (correos || "<p>Hoy no hubo cambios que avisar a ninguna cuenta.</p>") +
    `<details><summary>Salida del script</summary><pre style="white-space:pre-wrap">${esc(salida)}</pre></details><a href="/demo/">Volver</a>`);
}

function paginaPagar(url) {
  const s = sesionesCheckout.get(url.searchParams.get("cs"));
  if (!s) return pagina("Sesión de pago no encontrada", `<a href="/cuenta/">Volver</a>`);
  const que = s.mode === "subscription" ? `Suscripción mensual · ${s.quantity} estación(es)` : `Plan anual · ${s.metadata.estaciones} estación(es)`;
  return pagina("Pago simulado", `<p>Esto reemplaza la página de Stripe Checkout. ${que}. Precio de Stripe: <code>${s.price}</code>.</p>
<form method="post" action="/demo/pagar"><input type="hidden" name="cs" value="${s.id}">
<button class="p" name="medio" value="tarjeta">Pagar con tarjeta de prueba</button>
${s.spei ? `<button name="medio" value="spei">Elegir transferencia SPEI (queda pendiente)</button>` : ""}
</form><a href="${s.cancel_url}">Cancelar y volver</a>`);
}

async function procesarPago(form) {
  const s = sesionesCheckout.get(form.get("cs"));
  if (!s) return null;
  const sesion = { id: s.id, object: "checkout.session", mode: s.mode, customer: s.customer,
    client_reference_id: s.client_reference_id, metadata: s.metadata };
  if (s.mode === "subscription") {
    const id = "sub_demo_" + (++nSub);
    const fin = Math.floor(Date.now() / 1000) + 30 * 86400;
    b.stripeObjetos.subscriptions.set(id, { id, status: "active", customer: s.customer, metadata: { user_id: s.client_reference_id },
      cancel_at_period_end: false, items: { data: [{ quantity: s.quantity, price: { id: s.price },
        current_period_start: fin - 30 * 86400, current_period_end: fin }] } });
    await webhook("checkout.session.completed", { ...sesion, subscription: id, payment_status: "paid" });
  } else if (form.get("medio") === "spei") {
    await webhook("checkout.session.completed", { ...sesion, payment_status: "unpaid" });
  } else {
    await webhook("checkout.session.completed", { ...sesion, payment_status: "paid" });
  }
  return s.success_url;
}

function paginaPortal(url) {
  const cus = url.searchParams.get("cus");
  const subs = [...b.stripeObjetos.subscriptions.values()].filter((s) => s.customer === cus);
  const filas = subs.map((s) => `<form method="post" action="/demo/portal"><input type="hidden" name="sub" value="${s.id}">
<p><code>${s.id}</code> · estado <code>${s.status}</code> · ${s.items.data[0].quantity} estación(es)${s.cancel_at_period_end ? " · cancela al final del periodo" : ""}</p>
<label>Estaciones <input name="n" type="number" min="1" max="15" value="${s.items.data[0].quantity}"></label>
<button class="p" name="accion" value="cantidad">Cambiar estaciones</button>
<button name="accion" value="cancelar_fin">Cancelar al final del periodo</button>
<button name="accion" value="pago_fallido">Simular cobro rechazado</button>
<button name="accion" value="cancelar_ya">Terminar ya (como si vencieran los reintentos)</button></form>`).join("<hr>");
  return pagina("Portal de pagos simulado", `<p>Esto reemplaza el Customer Portal de Stripe.</p>${filas || "<p>Sin suscripciones mensuales.</p>"}
<a href="/cuenta/">Volver a Mi cuenta</a>`);
}

async function procesarPortal(form) {
  const s = b.stripeObjetos.subscriptions.get(form.get("sub"));
  if (!s) return;
  const a = form.get("accion");
  if (a === "cantidad") s.items.data[0].quantity = Math.max(1, Math.min(15, Number(form.get("n")) || 1));
  if (a === "cancelar_fin") s.cancel_at_period_end = true;
  if (a === "pago_fallido") {
    s.status = "past_due";
    await webhook("invoice.payment_failed", { id: "in_demo", subscription: s.id });
    return;
  }
  if (a === "cancelar_ya") s.status = "canceled";
  await webhook(a === "cancelar_ya" ? "customer.subscription.deleted" : "customer.subscription.updated", s);
}

/* ---------- servidor ---------- */
const rutas = {
  "/api/config": () => import("../../functions/api/config.js"),
  "/api/me": () => import("../../functions/api/me.js"),
  "/api/perfil": () => import("../../functions/api/perfil.js"),
  "/api/checkout": () => import("../../functions/api/checkout.js"),
  "/api/portal": () => import("../../functions/api/portal.js"),
  "/api/prueba": () => import("../../functions/api/prueba.js"),
  "/api/miembros": () => import("../../functions/api/miembros.js"),
  "/api/salud": () => import("../../functions/api/salud.js"),
  "/api/alertas": () => import("../../functions/api/alertas.js"),
};
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain", ".xml": "application/xml" };

function leerCuerpo(req) {
  return new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c))); });
}

async function api(req, res, url, cuerpo) {
  const request = new Request(url.href, { method: req.method, headers: req.headers,
    body: ["GET", "HEAD"].includes(req.method) ? undefined : cuerpo });
  let r;
  if (url.pathname === "/api/publico") {
    const { onRequestGet } = await import("../../functions/api/publico.js");
    const real = await (await onRequestGet({ request, env })).json();
    r = Response.json({ ...real, supabaseUrl: origenActual + "/supa", supabaseAnonKey: "demo", configurado: true });
  } else if (url.pathname.startsWith("/api/datos/")) {
    const m = await import("../../functions/api/datos/[archivo].js");
    r = await m.onRequestGet({ request, env, params: { archivo: decodeURIComponent(url.pathname.slice(11)) } });
  } else if (rutas[url.pathname]) {
    const m = await rutas[url.pathname]();
    const fn = m["onRequest" + req.method[0] + req.method.slice(1).toLowerCase()];
    r = fn ? await fn({ request, env }) : new Response("405", { status: 405 });
  } else r = Response.json({ error: "no_existe" }, { status: 404 });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}

function html(res, texto, status = 200) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(texto);
}

http.createServer(async (req, res) => {
  // Detrás de Codespaces la petición llega por https://<nombre>-<puerto>.app.github.dev
  const host = req.headers["x-forwarded-host"] || req.headers.host || "127.0.0.1:" + PUERTO;
  const proto = req.headers["x-forwarded-proto"] || "http";
  origenActual = proto + "://" + host;
  const url = new URL(req.url, origenActual);
  try {
    const cuerpo = await leerCuerpo(req);
    if (url.pathname.startsWith("/api/")) return await api(req, res, url, cuerpo);
    if (url.pathname.startsWith("/supa/")) { res.writeHead(200, { "Content-Type": "application/json" }); return res.end("{}"); }
    if (url.pathname === "/demo" || url.pathname === "/demo/") return html(res, paginaEntrar(url));
    if (url.pathname === "/demo/pagar" && req.method === "GET") return html(res, paginaPagar(url));
    if (url.pathname === "/demo/alertas") return html(res, paginaAlertas());
    if (url.pathname === "/demo/pagar" && req.method === "POST") {
      const destino = await procesarPago(new URLSearchParams(cuerpo.toString()));
      res.writeHead(303, { Location: destino || "/cuenta/" }); return res.end();
    }
    if (url.pathname === "/demo/confirmar-spei" && req.method === "POST") {
      const cs = new URLSearchParams(cuerpo.toString()).get("cs");
      const fila = b.tablas.subscriptions.find((s) => s.stripe_checkout_session_id === cs);
      if (fila) await webhook("checkout.session.async_payment_succeeded",
        { id: cs, mode: "payment", payment_status: "paid", client_reference_id: fila.user_id, metadata: { estaciones: String(fila.estaciones) } });
      res.writeHead(303, { Location: "/demo/" }); return res.end();
    }
    if (url.pathname === "/demo/portal" && req.method === "GET") return html(res, paginaPortal(url));
    if (url.pathname === "/demo/portal" && req.method === "POST") {
      const f = new URLSearchParams(cuerpo.toString());
      await procesarPortal(f);
      const s = b.stripeObjetos.subscriptions.get(f.get("sub"));
      res.writeHead(303, { Location: "/demo/portal?cus=" + encodeURIComponent(s ? s.customer : "") }); return res.end();
    }
    let ruta = path.join(DIST, decodeURIComponent(url.pathname));
    if (!ruta.startsWith(DIST)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(ruta) && fs.statSync(ruta).isDirectory()) ruta = path.join(ruta, "index.html");
    if (!fs.existsSync(ruta)) { res.writeHead(404); return res.end("no existe"); }
    res.writeHead(200, { "Content-Type": TIPOS[path.extname(ruta)] || "application/octet-stream" });
    fs.createReadStream(ruta).pipe(res);
  } catch (e) { console.error(e); res.writeHead(500); res.end(String(e)); }
}).listen(PUERTO, "127.0.0.1", () => console.log("Demostración lista en el puerto " + PUERTO + ". Abre /demo/ para entrar."));
