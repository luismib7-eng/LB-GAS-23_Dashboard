import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { ESTADOS, claveEstado, normalizarEstado } from "../web/js/estados.js";

const RAIZ = new URL("..", import.meta.url).pathname;

function columnaEstado(archivo) {
  const salida = execFileSync("python3", ["-I", "-c",
    "import csv,io,json,sys;r=csv.DictReader(io.open(sys.argv[1],encoding='utf-8-sig',newline=''));" +
    "print(json.dumps(sorted({f['Estado'] for f in r})))", archivo], { cwd: RAIZ }).toString();
  return new Set(JSON.parse(salida));
}

test("las 32 entidades coinciden con los valores reales del catálogo", () => {
  const reales = [...columnaEstado("catalogo_estaciones.csv")].filter((e) => e && e !== "No especificado");
  assert.deepEqual([...reales].sort(), [...ESTADOS].sort());
  assert.equal(ESTADOS.length, 32);
});

test("claves sin acentos y únicas", () => {
  const claves = ESTADOS.map(claveEstado);
  assert.equal(new Set(claves).size, 32);
  assert.equal(claveEstado("Michoacán"), "michoacan");
  assert.equal(claveEstado("Ciudad de México"), "ciudad-de-mexico");
  assert.equal(claveEstado("México"), "mexico");
  assert.equal(normalizarEstado("nuevo-leon"), "Nuevo León");
  assert.equal(normalizarEstado("Atlantis"), null);
});

test("la clave de JavaScript es la misma que calcula publicar_r2.py", () => {
  const py = execFileSync("python3", ["-I", "-c",
    "import sys,json;sys.path.insert(0,'scripts');import publicar_r2 as p;print(json.dumps([p.clave_estado(e) for e in p.ESTADOS]))"],
    { cwd: RAIZ }).toString();
  assert.deepEqual(JSON.parse(py), ESTADOS.map(claveEstado));
});
