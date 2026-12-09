#!/usr/bin/env node
/* =====================================================================
   Alta manual de acceso (cortesía) — clientes que ya pagan por fuera de
   Stripe, como ENERSO. No pasa por Stripe ni envía cobros.
   ---------------------------------------------------------------------
   Uso:
     node scripts/alta_cortesia.mjs --correo direccion@enerso.mx \
       --etiqueta "ENERSO · Licencia Comercializadora" \
       --estados "Jalisco,Guanajuato,Michoacán,Aguascalientes,Colima,Zacatecas" \
       --estaciones 10 --radio 5 --usuarios 5 \
       --miembros "ventas@enerso.mx,operacion@enerso.mx" \
       --hasta 2027-10-07

     --nacional          en lugar de --estados: alcance nacional
     --hasta AAAA-MM-DD  fin del acceso (sin él, no vence)
     --baja              cancela la cortesía de ese correo
     --listar            muestra las cortesías vigentes

   Variables: SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY (o .dev.vars).
   El usuario se crea ya confirmado y SIN correo. Para entrar, la persona
   abre /cuenta/, escribe su correo y recibe el enlace de acceso.
   ===================================================================== */

import fs from "node:fs";
import { db, eq, usuarioPorCorreo, crearUsuario } from "../lib/supabase.js";
import { normalizarEstado } from "../web/js/estados.js";

function cargarDevVars() {
  if (!fs.existsSync(".dev.vars")) return;
  for (const linea of fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/.exec(linea);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

function leerArgs(argv) {
  const a = { banderas: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) continue;
    const nombre = k.slice(2);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) a.banderas.add(nombre);
    else { a[nombre] = v; i++; }
  }
  return a;
}

async function usuario(env, correo) {
  let id = await usuarioPorCorreo(env, correo);
  if (!id) { id = await crearUsuario(env, correo); console.log("✓ Usuario creado:", correo); }
  else console.log("· Usuario existente:", correo);
  return id;
}

async function main() {
  cargarDevVars();
  const env = process.env;
  for (const v of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    if (!env[v]) { console.error("Falta " + v); process.exit(1); }
  }
  const a = leerArgs(process.argv.slice(2));
  const base = db(env);

  if (a.banderas.has("listar")) {
    const filas = await base.seleccionar("subscriptions",
      "origen=eq.cortesia&estado=eq.activa&select=user_id,etiqueta,estaciones,alcance_nacional,estados,fin,max_usuarios");
    console.table(filas || []);
    return;
  }

  const correo = String(a.correo || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(correo)) { console.error("--correo no válido"); process.exit(1); }

  if (a.banderas.has("baja")) {
    const id = await usuarioPorCorreo(env, correo);
    if (!id) { console.error("No existe el usuario " + correo); process.exit(1); }
    const r = await base.actualizar("subscriptions", "user_id=" + eq(id) + "&origen=eq.cortesia&estado=eq.activa",
      { estado: "cancelada", fin: new Date().toISOString() });
    console.log("✓ Cortesías canceladas:", (r || []).length);
    return;
  }

  const nacional = a.banderas.has("nacional");
  let estados = null;
  if (!nacional) {
    if (!a.estados) { console.error("Indica --estados \"A,B\" o --nacional"); process.exit(1); }
    estados = a.estados.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
      const n = normalizarEstado(s);
      if (!n) { console.error("Entidad no reconocida: " + s); process.exit(1); }
      return n;
    });
  }
  const estaciones = Number(a.estaciones || 1);
  if (!Number.isInteger(estaciones) || estaciones < 1) { console.error("--estaciones no válido"); process.exit(1); }
  let fin = null;
  if (a.hasta) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.hasta)) { console.error("--hasta debe ser AAAA-MM-DD"); process.exit(1); }
    fin = new Date(a.hasta + "T23:59:59-06:00").toISOString();
  }

  const id = await usuario(env, correo);
  const fila = {
    user_id: id, origen: "cortesia", estado: "activa", estaciones,
    inicio: new Date().toISOString(), fin,
    alcance_nacional: nacional, estados,
    radio_km: Number(a.radio || 5),
    max_usuarios: a.usuarios ? Number(a.usuarios) : null,
    etiqueta: a.etiqueta || "Cortesía",
    notas: "Alta por scripts/alta_cortesia.mjs el " + new Date().toISOString().slice(0, 10)
  };
  const previas = await base.seleccionar("subscriptions", "user_id=" + eq(id) + "&origen=eq.cortesia&select=id");
  if (previas && previas.length) {
    await base.actualizar("subscriptions", "id=" + eq(previas[0].id), fila);
    console.log("✓ Cortesía actualizada");
  } else {
    await base.insertar("subscriptions", [fila]);
    console.log("✓ Cortesía creada");
  }

  const miembros = String(a.miembros || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const m of miembros) {
    const mid = await usuario(env, m);
    await base.insertar("miembros", [{ titular_id: id, email: m, user_id: mid }],
      { ignorarDuplicados: true, conflicto: "titular_id,email" });
    console.log("  ↳ miembro:", m);
  }
  console.log("\nAlcance:", nacional ? "nacional" : estados.join(", "), "· estaciones:", estaciones,
    "· vence:", fin ? a.hasta : "sin vencimiento");
  console.log("La persona entra en /cuenta/ con su correo y recibe el enlace de acceso.");
}

main().catch((e) => { console.error("✗", e.message || e, e.db ? JSON.stringify(e.db) : ""); process.exit(1); });
