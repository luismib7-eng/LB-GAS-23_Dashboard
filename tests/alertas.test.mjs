import { test } from "node:test";
import assert from "node:assert/strict";
import { nuevoBackend, conFetch, peticion } from "./_simulador.mjs";
import { onRequestGet as getAlertas, onRequestPost as postAlertas } from "../functions/api/alertas.js";
import { onRequestGet as getInterno, onRequestPost as postInterno } from "../functions/api/interno/alertas.js";
import { cuentasParaAlertas } from "../lib/alertas.js";

const SITIO = "https://monitor.lbgas.mx";
const TOKEN = "t".repeat(40);
const futuro = () => new Date(Date.now() + 30 * 86400000).toISOString();

function plan(b, u, extra = {}) {
  b.tablas.subscriptions.push({ id: "s-" + u.id, user_id: u.id, origen: "stripe", estado: "active", estaciones: 2,
    fin: futuro(), radio_km: 5, alcance_nacional: false, estados: ["Jalisco"], creado: new Date().toISOString(), ...extra });
}
async function llamar(fn, env, ruta, op = {}) {
  const r = await fn({ request: peticion(SITIO + ruta, { origen: SITIO, ...op }), env });
  return { status: r.status, json: await r.json() };
}

test("la prueba gratis no trae alertas: responde requiere_plan (la invitación a contratar)", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("p@ejemplo.mx");
    plan(b, u, { origen: "prueba", estado: "activa", estaciones: 1 });
    const r = await llamar(getAlertas, env, "/api/alertas", { token: u.token });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, "requiere_plan");
    const r2 = await llamar(getAlertas, b.env({ ALERTAS_EN_PRUEBA: "si" }), "/api/alertas", { token: u.token });
    assert.equal(r2.status, 200);
  } finally { r0(); }
});

test("configurar: valida permisos, tope de estaciones del plan y umbral", async () => {
  const b = nuevoBackend(); const env = b.env(); const r0 = conFetch(b);
  try {
    const u = b.usuario("c@ejemplo.mx"); plan(b, u);
    const mal = await llamar(postAlertas, env, "/api/alertas", { metodo: "POST", token: u.token, cuerpo: { permisos: ["hola"] } });
    assert.equal(mal.json.error, "permiso_invalido");
    const demas = await llamar(postAlertas, env, "/api/alertas", { metodo: "POST", token: u.token,
      cuerpo: { permisos: ["PL/1/EXP/ES/2015", "PL/2/EXP/ES/2015", "CNE/PL/3/EXP/ES/2025"] } });
    assert.equal(demas.json.error, "demasiadas_estaciones");
    const umb = await llamar(postAlertas, env, "/api/alertas", { metodo: "POST", token: u.token, cuerpo: { permisos: [], umbral: 9 } });
    assert.equal(umb.json.error, "umbral_invalido");
    const ok = await llamar(postAlertas, env, "/api/alertas", { metodo: "POST", token: u.token,
      cuerpo: { permisos: [" pl/1/exp/es/2015 ", "CNE/PL/3/EXP/ES/2025"], umbral: 0.15, incluir_miembros: true } });
    assert.equal(ok.status, 200);
    assert.deepEqual(b.tablas.alertas_config[0].permisos, ["PL/1/EXP/ES/2015", "CNE/PL/3/EXP/ES/2025"]);
    const g = await llamar(getAlertas, env, "/api/alertas", { token: u.token });
    assert.equal(g.json.max_estaciones, 2);
    assert.equal(g.json.config.umbral, 0.15);
  } finally { r0(); }
});

test("interno: sin el token correcto, 401; con token corto, 503", async () => {
  const b = nuevoBackend(); const r0 = conFetch(b);
  try {
    assert.equal((await llamar(getInterno, b.env({ ALERTAS_TOKEN: TOKEN }), "/api/interno/alertas")).status, 401);
    assert.equal((await llamar(getInterno, b.env({ ALERTAS_TOKEN: TOKEN }), "/api/interno/alertas", { token: "x".repeat(40) })).status, 401);
    assert.equal((await llamar(getInterno, b.env({ ALERTAS_TOKEN: "corto" }), "/api/interno/alertas", { token: "corto" })).status, 503);
  } finally { r0(); }
});

test("interno: lista cuentas con plan vigente, recorta permisos al plan e incluye miembros si se pidió", async () => {
  const b = nuevoBackend(); const env = b.env({ ALERTAS_TOKEN: TOKEN }); const r0 = conFetch(b);
  try {
    const a = b.usuario("a@ejemplo.mx"); plan(b, a, { estaciones: 1, radio_km: 8 });
    const v = b.usuario("vencido@ejemplo.mx"); plan(b, v, { estado: "canceled" });
    const p = b.usuario("prueba@ejemplo.mx"); plan(b, p, { origen: "prueba", estado: "activa" });
    b.tablas.miembros.push({ titular_id: a.id, email: "socio@ejemplo.mx", user_id: null });
    for (const u of [a, v, p]) b.tablas.alertas_config.push({ user_id: u.id, activo: true, umbral: 0.2, incluir_miembros: true,
      permisos: ["PL/1/EXP/ES/2015", "PL/2/EXP/ES/2015"] });
    const r = await llamar(getInterno, env, "/api/interno/alertas", { token: TOKEN });
    assert.equal(r.status, 200);
    assert.equal(r.json.cuentas.length, 1);
    const c = r.json.cuentas[0];
    assert.equal(c.user_id, a.id);
    assert.deepEqual(c.permisos, ["PL/1/EXP/ES/2015"], "recortado a 1 estación del plan");
    assert.deepEqual(c.destinatarios, ["a@ejemplo.mx", "socio@ejemplo.mx"]);
    assert.equal(c.radio_km, 8);
    assert.equal(c.umbral, 0.2);
  } finally { r0(); }
});

test("interno: la reserva es idempotente y un envío fallido se puede reintentar", async () => {
  const b = nuevoBackend(); const env = b.env({ ALERTAS_TOKEN: TOKEN }); const r0 = conFetch(b);
  try {
    const u = b.usuario("r@ejemplo.mx");
    const res = (cuerpo) => llamar(postInterno, env, "/api/interno/alertas", { metodo: "POST", token: TOKEN, cuerpo });
    const r1 = await res({ accion: "reservar", user_id: u.id, fecha_corte: "2026-12-08" });
    assert.ok(r1.json.id);
    const r2 = await res({ accion: "reservar", user_id: u.id, fecha_corte: "2026-12-08" });
    assert.equal(r2.json.ya, true);
    await res({ accion: "cerrar", id: r1.json.id, estado: "fallido", error: "smtp" });
    const r3 = await res({ accion: "reservar", user_id: u.id, fecha_corte: "2026-12-08" });
    assert.equal(r3.json.reintento, true);
    await res({ accion: "cerrar", id: r1.json.id, estado: "enviado", destinatarios: ["r@ejemplo.mx"], resumen: { cambios_radio: 3 } });
    assert.equal((await res({ accion: "reservar", user_id: u.id, fecha_corte: "2026-12-08" })).json.ya, true);
    assert.equal(b.tablas.alertas_envios.length, 1);
    assert.equal(b.tablas.alertas_envios[0].estado, "enviado");
    assert.equal((await res({ accion: "cerrar", id: r1.json.id, estado: "inventado" })).status, 400);
  } finally { r0(); }
});

test("cuentasParaAlertas ignora configuraciones apagadas y cuentas sin correo", () => {
  const ahora = Date.now();
  const subs = [{ user_id: "u1", origen: "cortesia", estado: "activa", estaciones: 3, fin: null, radio_km: 5 }];
  const r = cuentasParaAlertas({
    configs: [{ user_id: "u1", activo: false, permisos: ["PL/1/EXP/ES/2015"] }],
    subs, perfiles: [{ id: "u1", email: "x@y.mx" }], miembros: []
  }, {}, ahora);
  assert.deepEqual(r, []);
  const r2 = cuentasParaAlertas({
    configs: [{ user_id: "u1", activo: true, permisos: ["PL/1/EXP/ES/2015"] }],
    subs, perfiles: [{ id: "u1", email: "" }], miembros: []
  }, {}, ahora);
  assert.deepEqual(r2, []);
});
