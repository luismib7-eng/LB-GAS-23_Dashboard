/* El recorte que sirve /api/datos debe ser IDÉNTICO, fila por fila, al que
   preparar_cliente.py generó para ENERSO (6 entidades), que es el recorte en
   producción y auditado. Se genera con publicar_r2.py en una carpeta temporal,
   se sirve con la función real y se compara contra clientes/enerso/. */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { nuevoBackend, conFetch, bucketLocal, peticion } from "./_simulador.mjs";
import { onRequestGet as datos } from "../functions/api/datos/[archivo].js";
import { onRequestGet as config } from "../functions/api/config.js";

const RAIZ = new URL("..", import.meta.url).pathname;
const ENERSO = ["Jalisco", "Guanajuato", "Michoacán", "Aguascalientes", "Colima", "Zacatecas"];
let dir, bucket;

function filasCsv(texto) {
  const salida = execFileSync("python3", ["-I", "-c",
    "import csv,io,sys,json;print(json.dumps(sorted(list(csv.reader(io.StringIO(sys.stdin.read())))[1:])))"],
    { input: texto, maxBuffer: 1 << 28 }).toString();
  return JSON.parse(salida);
}
const encabezado = (t) => t.replace(/^﻿/, "").split(/\r?\n/)[0];

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lbgas23-r2-"));
  fs.rmSync(dir, { recursive: true });
  execFileSync("python3", ["scripts/publicar_r2.py", "--origen", ".", "--salida", dir, "--sin-subir"], { cwd: RAIZ });
});

async function preparar(fila) {
  const b = nuevoBackend();
  const u = b.usuario("enerso@ejemplo.mx");
  b.tablas.subscriptions.push({ id: "s1", user_id: u.id, origen: "cortesia", estado: "activa", estaciones: 10,
    alcance_nacional: false, estados: ENERSO, radio_km: 5, fin: null, creado: new Date().toISOString(), ...fila });
  bucket = await bucketLocal(dir, "v1/cortes/prueba/");
  return { b, u, env: b.env({ DATOS: bucket }) };
}

for (const archivo of ["fallback.csv", "catalogo_estaciones.csv", "denue.csv", "conducta.csv", "historico.csv"]) {
  test("recorte de " + archivo + " idéntico al de la instancia de ENERSO", async () => {
    const { b, u, env } = await preparar();
    const restaurar = conFetch(b);
    try {
      const r = await datos({ request: peticion("https://x/api/datos/" + archivo, { token: u.token }), env, params: { archivo } });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("Cache-Control"), "private, no-store, max-age=0");
      const texto = await r.text();
      const ref = fs.readFileSync(path.join(RAIZ, "clientes/enerso", archivo), "utf8");
      assert.equal(encabezado(texto), encabezado(ref));
      assert.deepEqual(filasCsv(texto), filasCsv(ref));
    } finally { restaurar(); }
  });
}

test("la cookie lbg_at sirve para descargar (botón Histórico) y un archivo ajeno da 404", async () => {
  const { b, u, env } = await preparar();
  const restaurar = conFetch(b);
  try {
    const r = await datos({ request: peticion("https://x/api/datos/historico.xlsx", { cookie: "otra=1; lbg_at=" + u.token }), env, params: { archivo: "historico.xlsx" } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("Content-Disposition"), /attachment/);
    const r2 = await datos({ request: peticion("https://x/api/datos/movimientos.csv", { token: u.token }), env, params: { archivo: "movimientos.csv" } });
    assert.equal(r2.status, 404);
    const r3 = await datos({ request: peticion("https://x/api/datos/../../.dev.vars", { token: u.token }), env, params: { archivo: "../../.dev.vars" } });
    assert.equal(r3.status, 404);
  } finally { restaurar(); }
});

test("sin sesión 401; con sesión pero sin plan 402; plan vencido 402", async () => {
  const { b, env } = await preparar({ fin: new Date(Date.now() - 86400000).toISOString() });
  const restaurar = conFetch(b);
  try {
    const sin = await datos({ request: peticion("https://x/api/datos/fallback.csv"), env, params: { archivo: "fallback.csv" } });
    assert.equal(sin.status, 401);
    const falso = await datos({ request: peticion("https://x/api/datos/fallback.csv", { token: "tok_inventado_xxxxxxxxxxxxxxxx" }), env, params: { archivo: "fallback.csv" } });
    assert.equal(falso.status, 401);
    const otro = b.usuario("sinplan@ejemplo.mx");
    const r = await datos({ request: peticion("https://x/api/datos/fallback.csv", { token: otro.token }), env, params: { archivo: "fallback.csv" } });
    assert.equal(r.status, 402);
    const titular = [...b.usuarios.values()].find((x) => x.email === "enerso@ejemplo.mx");
    const tok = [...b.tokens.entries()].find(([, id]) => id === titular.id)[0];
    const venc = await datos({ request: peticion("https://x/api/datos/fallback.csv", { token: tok }), env, params: { archivo: "fallback.csv" } });
    assert.equal(venc.status, 402);
  } finally { restaurar(); }
});

test("alcance nacional sirve el archivo completo, byte por byte", async () => {
  const { b, u, env } = await preparar({ alcance_nacional: true, estados: null });
  const restaurar = conFetch(b);
  try {
    const r = await datos({ request: peticion("https://x/api/datos/fallback.csv", { token: u.token }), env, params: { archivo: "fallback.csv" } });
    const a = Buffer.from(await r.arrayBuffer());
    assert.ok(a.equals(fs.readFileSync(path.join(RAIZ, "fallback.csv"))));
  } finally { restaurar(); }
});

test("un miembro hereda el alcance del titular; /api/config arma las fuentes del tablero", async () => {
  const { b, u, env } = await preparar();
  const m = b.usuario("ventas@ejemplo.mx");
  b.tablas.miembros.push({ titular_id: u.id, email: "ventas@ejemplo.mx", user_id: m.id });
  const restaurar = conFetch(b);
  try {
    const r = await config({ request: peticion("https://x/api/config", { token: m.token }), env });
    assert.equal(r.status, 200);
    const c = await r.json();
    assert.equal(c.FALLBACK_CSV, "/api/datos/fallback.csv");
    assert.equal(c.MIS_MAX, 10);
    assert.equal(c.RADIO_KM, 5);
    assert.equal(c._ACCESO.alcance, ENERSO.join(", "));
    const d = await datos({ request: peticion("https://x/api/datos/catalogo_estaciones.csv", { token: m.token }), env, params: { archivo: "catalogo_estaciones.csv" } });
    const ref = fs.readFileSync(path.join(RAIZ, "clientes/enerso/catalogo_estaciones.csv"), "utf8");
    assert.deepEqual(filasCsv(await d.text()), filasCsv(ref));
  } finally { restaurar(); }
});
