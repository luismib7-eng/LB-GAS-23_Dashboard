import { test } from "node:test";
import assert from "node:assert/strict";
import { nuevoBackend, conFetch, peticion } from "./_simulador.mjs";
import { onRequestPost as perfil } from "../functions/api/perfil.js";
import { onRequestPost as prueba } from "../functions/api/prueba.js";
import { onRequestPost as checkout } from "../functions/api/checkout.js";
import { onRequestPost as portal } from "../functions/api/portal.js";
import { onRequestGet as me } from "../functions/api/me.js";
import { onRequestGet as publico } from "../functions/api/publico.js";
import { onRequestGet as salud } from "../functions/api/salud.js";
import { onRequestPost as invitar, onRequestDelete as quitar } from "../functions/api/miembros.js";
import { RFC_PUBLICO_GENERAL } from "../web/js/sat.js";

const SITIO = "https://monitor.lbgas.mx";
const PERFIL_OK = { nombre: "Ana", estados: ["Jalisco"], requiere_factura: true, rfc: "abc010203xy9",
  razon_social: "Gasolinera Ejemplo SA de CV", regimen_fiscal: "601", cp_fiscal: "44100", uso_cfdi: "G03" };

async function llamar(fn, b, env, ruta, op = {}) {
  const r = await fn({ request: peticion(SITIO + ruta, { origen: SITIO, ...op }), env });
  return { status: r.status, json: await r.json() };
}

function form(llamada) { return llamada.form; }

test("perfil: valida RFC, CP, régimen y uso; normaliza mayúsculas; rechaza entidades de más", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("a@ejemplo.mx");
    const mal = await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token,
      cuerpo: { ...PERFIL_OK, rfc: "123", cp_fiscal: "4410", regimen_fiscal: "999", uso_cfdi: "Z99" } });
    assert.equal(mal.status, 400);
    assert.deepEqual(Object.keys(mal.json.campos).sort(), ["cp_fiscal", "regimen_fiscal", "rfc", "uso_cfdi"]);
    const demas = await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token,
      cuerpo: { estados: ["Jalisco", "Colima", "Nayarit"] } });
    assert.equal(demas.status, 400);
    const ok = await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: PERFIL_OK });
    assert.equal(ok.status, 200);
    const p = b.perfil(u.id);
    assert.equal(p.rfc, "ABC010203XY9");
    assert.equal(p.razon_social, "GASOLINERA EJEMPLO SA DE CV");
    assert.deepEqual(p.estados, ["Jalisco"]);
  } finally { r0(); }
});

test("perfil: «no requiero factura» guarda los datos de público en general", async () => {
  const b = nuevoBackend(); const env = b.env({ CP_EMISOR: "45010" }); const r0 = conFetch(b);
  try {
    const u = b.usuario("b@ejemplo.mx");
    await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: { requiere_factura: false, estados: ["Colima"] } });
    const p = b.perfil(u.id);
    assert.equal(p.rfc, RFC_PUBLICO_GENERAL);
    assert.equal(p.regimen_fiscal, "616");
    assert.equal(p.uso_cfdi, "S01");
    assert.equal(p.cp_fiscal, "45010");
  } finally { r0(); }
});

test("perfil: con plan vigente, el cambio de entidades espera 30 días", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("c@ejemplo.mx");
    await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: PERFIL_OK });
    b.tablas.subscriptions.push({ id: "x", user_id: u.id, origen: "stripe", estado: "active", estaciones: 1,
      fin: new Date(Date.now() + 9e8).toISOString(), estados: null, alcance_nacional: false, creado: new Date().toISOString() });
    const r = await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: { estados: ["Sonora"] } });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, "cambio_estados_limitado");
    const igual = await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: { estados: ["Jalisco"], nombre: "Ana B" } });
    assert.equal(igual.status, 200, "guardar sin cambiar entidades no se bloquea");
  } finally { r0(); }
});

test("perfil: un Origin ajeno se rechaza", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("d@ejemplo.mx");
    const r = await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, origen: "https://malicioso.example", cuerpo: PERFIL_OK });
    assert.equal(r.status, 403);
  } finally { r0(); }
});

test("prueba gratis: exige entidad, se activa una sola vez y da 1 estación", async () => {
  const b = nuevoBackend(); const env = b.env({ DIAS_PRUEBA: "7" }); const r0 = conFetch(b);
  try {
    const u = b.usuario("p@ejemplo.mx");
    const sin = await llamar(prueba, b, env, "/api/prueba", { metodo: "POST", token: u.token, cuerpo: {} });
    assert.equal(sin.status, 400);
    await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: { estados: ["Jalisco"] } });
    const ok = await llamar(prueba, b, env, "/api/prueba", { metodo: "POST", token: u.token, cuerpo: {} });
    assert.equal(ok.status, 200);
    const fila = b.tablas.subscriptions.find((s) => s.user_id === u.id);
    assert.equal(fila.origen, "prueba");
    assert.equal(fila.estaciones, 1);
    const dias = (Date.parse(fila.fin) - Date.parse(fila.inicio)) / 86400000;
    assert.equal(Math.round(dias), 7);
    const otra = await llamar(prueba, b, env, "/api/prueba", { metodo: "POST", token: u.token, cuerpo: {} });
    assert.equal(otra.status, 409);
  } finally { r0(); }
});

test("checkout: rechaza 16 estaciones, perfil incompleto y periodo inválido", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("e@ejemplo.mx");
    assert.equal((await llamar(checkout, b, env, "/api/checkout", { metodo: "POST", token: u.token, cuerpo: { periodo: "mensual", estaciones: 16 } })).json.error, "cotizacion");
    assert.equal((await llamar(checkout, b, env, "/api/checkout", { metodo: "POST", token: u.token, cuerpo: { periodo: "semanal", estaciones: 1 } })).json.error, "periodo_invalido");
    const inc = await llamar(checkout, b, env, "/api/checkout", { metodo: "POST", token: u.token, cuerpo: { periodo: "mensual", estaciones: 1 } });
    assert.equal(inc.json.error, "perfil_incompleto");
    assert.deepEqual(inc.json.faltantes.sort(), ["datos_fiscales", "estados"]);
    assert.equal(b.stripeLlamadas.length, 0, "no se llama a Stripe con datos incompletos");
  } finally { r0(); }
});

test("checkout mensual: suscripción, tarjeta, precio escalonado con quantity, IVA y metadata", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("f@ejemplo.mx");
    await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: PERFIL_OK });
    const r = await llamar(checkout, b, env, "/api/checkout", { metodo: "POST", token: u.token, cuerpo: { periodo: "mensual", estaciones: 4 } });
    assert.equal(r.status, 200);
    assert.match(r.json.url, /^https:\/\/checkout\.stripe\.com\//);
    const cliente = b.stripeLlamadas.find((l) => l.ruta === "/customers");
    assert.equal(cliente.idem, "cliente-" + u.id, "cliente con llave de idempotencia por usuario");
    const s = form(b.stripeLlamadas.find((l) => l.ruta === "/checkout/sessions"));
    assert.equal(s.mode, "subscription");
    assert.equal(s["line_items[0][price]"], "price_mensual");
    assert.equal(s["line_items[0][quantity]"], "4");
    assert.equal(s["line_items[0][tax_rates][0]"], "txr_iva");
    assert.equal(s["payment_method_types[0]"], "card");
    assert.equal(s["payment_method_types[1]"], undefined);
    assert.equal(s.client_reference_id, u.id);
    assert.equal(s["subscription_data[metadata][user_id]"], u.id);
    assert.equal(s.success_url, SITIO + "/cuenta/?checkout=ok&session_id={CHECKOUT_SESSION_ID}");
    assert.ok(!Object.keys(s).some((k) => /amount|unit_amount/.test(k)), "el monto nunca viaja desde la API: sale del Price");
    assert.equal(b.perfil(u.id).stripe_customer_id, cliente.form ? b.perfil(u.id).stripe_customer_id : null);
  } finally { r0(); }
});

test("checkout anual: pago único, tarjeta + SPEI (mx_bank_transfer), precio del tramo, factura de Stripe", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("g@ejemplo.mx");
    await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: PERFIL_OK });
    await llamar(checkout, b, env, "/api/checkout", { metodo: "POST", token: u.token, cuerpo: { periodo: "anual", estaciones: 9 } });
    const s = form(b.stripeLlamadas.find((l) => l.ruta === "/checkout/sessions"));
    assert.equal(s.mode, "payment");
    assert.equal(s["line_items[0][price]"], "price_a6");
    assert.equal(s["line_items[0][quantity]"], "1");
    assert.equal(s["payment_method_types[0]"], "card");
    assert.equal(s["payment_method_types[1]"], "customer_balance");
    assert.equal(s["payment_method_options[customer_balance][bank_transfer][type]"], "mx_bank_transfer");
    assert.equal(s["metadata[estaciones]"], "9");
    assert.ok(!Object.values(s).includes("oxxo"), "OXXO no se ofrece");
  } finally { r0(); }
});

test("checkout: con mensualidad ya activa remite al portal; el portal exige cliente de Stripe", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("h@ejemplo.mx");
    assert.equal((await llamar(portal, b, env, "/api/portal", { metodo: "POST", token: u.token, cuerpo: {} })).status, 404);
    await llamar(perfil, b, env, "/api/perfil", { metodo: "POST", token: u.token, cuerpo: PERFIL_OK });
    b.perfil(u.id).stripe_customer_id = "cus_h";
    b.tablas.subscriptions.push({ id: "y", user_id: u.id, origen: "stripe", estado: "active", estaciones: 2,
      fin: new Date(Date.now() + 9e8).toISOString(), creado: new Date().toISOString() });
    const r = await llamar(checkout, b, env, "/api/checkout", { metodo: "POST", token: u.token, cuerpo: { periodo: "mensual", estaciones: 3 } });
    assert.equal(r.json.error, "ya_suscrito");
    const p = await llamar(portal, b, env, "/api/portal", { metodo: "POST", token: u.token, cuerpo: {} });
    assert.equal(p.status, 200);
    assert.equal(form(b.stripeLlamadas.find((l) => l.ruta === "/billing_portal/sessions")).customer, "cus_h");
  } finally { r0(); }
});

test("/api/me y /api/publico no exponen secretos; /api/salud solo nombra lo que falta", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("i@ejemplo.mx");
    const m = await llamar(me, b, env, "/api/me", { token: u.token });
    assert.equal(m.status, 200);
    assert.equal(m.json.acceso.activo, false);
    const pub = await llamar(publico, b, env, "/api/publico");
    const texto = JSON.stringify(pub.json) + JSON.stringify(m.json);
    for (const s of [env.SUPABASE_SERVICE_ROLE_KEY, env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET]) {
      assert.ok(!texto.includes(s), "fuga de " + s);
    }
    assert.equal(pub.json.modoPrueba, true);
    const sa = await llamar(salud, b, { ...env, STRIPE_WEBHOOK_SECRET: "" }, "/api/salud");
    assert.deepEqual(sa.json.faltan, ["STRIPE_WEBHOOK_SECRET"]);
    assert.ok(!JSON.stringify(sa.json).includes(env.STRIPE_SECRET_KEY));
  } finally { r0(); }
});

test("miembros: el titular invita hasta el tope y puede quitar; un miembro no administra", async () => {
  const b = nuevoBackend(); const env = b.env({ MAX_USUARIOS_POR_CUENTA: "3" }); const r0 = conFetch(b);
  try {
    const u = b.usuario("titular@ejemplo.mx");
    b.tablas.subscriptions.push({ id: "z", user_id: u.id, origen: "cortesia", estado: "activa", estaciones: 2, fin: null,
      estados: ["Jalisco"], alcance_nacional: false, creado: new Date().toISOString() });
    const a = await llamar(invitar, b, env, "/api/miembros", { metodo: "POST", token: u.token, cuerpo: { email: "uno@ejemplo.mx" } });
    assert.equal(a.status, 200);
    assert.equal(a.json.invitado, true);
    await llamar(invitar, b, env, "/api/miembros", { metodo: "POST", token: u.token, cuerpo: { email: "dos@ejemplo.mx" } });
    const tope = await llamar(invitar, b, env, "/api/miembros", { metodo: "POST", token: u.token, cuerpo: { email: "tres@ejemplo.mx" } });
    assert.equal(tope.json.error, "tope_usuarios");
    const unoId = b.tablas.miembros.find((m) => m.email === "uno@ejemplo.mx").user_id;
    const tokUno = "tok_" + unoId + "_xxxxxxxxxxxxxxxx"; b.tokens.set(tokUno, unoId);
    const noTit = await llamar(invitar, b, env, "/api/miembros", { metodo: "POST", token: tokUno, cuerpo: { email: "x@ejemplo.mx" } });
    assert.equal(noTit.status, 403);
    await llamar(quitar, b, env, "/api/miembros", { metodo: "DELETE", token: u.token, cuerpo: { email: "dos@ejemplo.mx" } });
    assert.equal(b.tablas.miembros.length, 1);
  } finally { r0(); }
});
