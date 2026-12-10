/* Página «Mi cuenta»: entrar, perfil y datos fiscales, plan y pagos, usuarios.
   Todo lo que se escribe pasa por /api (el navegador no escribe en la base).
   Texto del servidor siempre con textContent: nunca innerHTML con datos. */

import { PRECIOS, precio, conIva, formatoPesos } from "./precios.js";
import { ESTADOS } from "./estados.js";
import { REGIMENES, USOS_CFDI, RFC_PUBLICO_GENERAL } from "./sat.js";

const $ = (id) => document.getElementById(id);
const S = window.LBGSesion;
const params = new URLSearchParams(location.search);
let datos = null;      // respuesta de /api/me
let publico = null;

/* ---------- utilidades de interfaz ---------- */

function mostrar(id, si) { const el = $(id); if (el) el.hidden = !si; }

function aviso(texto, tipo) {
  const el = $("aviso");
  el.textContent = texto || "";
  el.className = "aviso" + (tipo ? " aviso--" + tipo : "");
  el.hidden = !texto;
  if (texto) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function fecha(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
}

function ocupado(boton, si, texto) {
  if (!boton) return;
  if (si) { boton.dataset.txt = boton.textContent; boton.textContent = texto || "Procesando…"; boton.disabled = true; }
  else { boton.textContent = boton.dataset.txt || boton.textContent; boton.disabled = false; }
}

function limpiarErrores() {
  document.querySelectorAll("[data-error]").forEach((e) => { e.textContent = ""; });
}

function pintarErrores(campos) {
  for (const [k, v] of Object.entries(campos || {})) {
    const el = document.querySelector('[data-error="' + k + '"]');
    if (el) el.textContent = v;
  }
}

function explicarFaltantes(f) {
  const nombres = { estados: "las entidades a monitorear", datos_fiscales: "los datos para tu CFDI", perfil: "tu perfil" };
  return "Para continuar, completa " + f.map((x) => nombres[x] || x).join(" y ") + " en «Perfil y facturación».";
}

/* ---------- entrar ---------- */

function iniciarLogin() {
  $("formLogin").addEventListener("submit", async (e) => {
    e.preventDefault();
    const correo = $("loginCorreo").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(correo)) { aviso("Escribe un correo válido.", "error"); return; }
    const b = e.submitter || e.target.querySelector("button");
    ocupado(b, true, "Enviando…");
    try {
      await S.entrarConCorreo(correo, location.pathname + location.search);
      $("enviadoA").textContent = correo;
      mostrar("secLogin", false);
      mostrar("secEnviado", true);
      aviso("");
    } catch (err) {
      aviso(err.mensaje || "No se pudo enviar el enlace.", "error");
    } finally { ocupado(b, false); }
  });
  $("btnOtroCorreo").addEventListener("click", () => { mostrar("secEnviado", false); mostrar("secLogin", true); });
  $("btnGoogle").addEventListener("click", () => {
    S.entrarConGoogle(location.pathname + location.search).catch((err) => aviso(err.mensaje, "error"));
  });
}

/* ---------- acceso ---------- */

const NOMBRE_ORIGEN = { stripe: "Plan mensual", anual: "Plan anual", cortesia: "Acceso de cliente", prueba: "Prueba gratis" };
const ESTADO_STRIPE = { active: "Activa", trialing: "Activa", past_due: "Pago pendiente" };

function pintarAcceso() {
  const a = datos.acceso;
  const dl = $("accesoDatos");
  dl.replaceChildren();
  const fila = (k, v) => {
    if (v === undefined || v === null || v === "") return;
    const dt = document.createElement("dt"); dt.textContent = k;
    const dd = document.createElement("dd"); dd.textContent = v;
    dl.append(dt, dd);
  };
  const chip = $("accesoChip");
  if (a.activo) {
    chip.textContent = a.origen === "stripe" ? (ESTADO_STRIPE[a.estado] || a.estado) : "Vigente";
    chip.className = "chip " + (a.estado === "past_due" ? "chip--warn" : "chip--ok");
    $("accesoTexto").textContent = a.es_titular ? "Tu tablero está listo." :
      "Tienes acceso como usuario de una cuenta. Los pagos los administra el titular.";
    fila("Plan", NOMBRE_ORIGEN[a.origen] || a.origen);
    fila("Estaciones", String(a.estaciones));
    fila("Alcance de datos", a.nacional ? "Nacional" : (a.estados.join(", ") || "Sin entidades elegidas"));
    if (a.origen === "stripe") fila(a.cancelar_al_final ? "Termina el" : "Próxima renovación", fecha(a.fin));
    else if (a.fin) fila("Vigente hasta", fecha(a.fin));
    $("accesoErrorPago").textContent = a.error_pago ? "Último cobro: " + a.error_pago + " Actualiza tu tarjeta en «Administrar suscripción»." : "";
    mostrar("accesoErrorPago", !!a.error_pago);
    mostrar("btnAbrirTablero", !a.sin_alcance);
    if (a.sin_alcance) $("accesoTexto").textContent = "Elige abajo las entidades que quieres monitorear para abrir tu tablero.";
  } else {
    chip.textContent = a.motivo === "vencido" ? "Vencido" : "Sin plan";
    chip.className = "chip chip--warn";
    $("accesoTexto").textContent = a.motivo === "vencido"
      ? "Tu acceso terminó. Elige un plan para volver a entrar al tablero."
      : "Todavía no tienes un plan. Activa la prueba gratis o elige un plan.";
    mostrar("btnAbrirTablero", false);
    mostrar("accesoErrorPago", false);
  }
  for (const p of datos.pendientes || []) {
    if (p.estado === "pendiente_pago") {
      fila("Pago anual", "Pendiente: tu acceso se activa en cuanto Stripe confirme la transferencia (" + p.estaciones + " estación(es)).");
    } else if (p.estado === "fallida") {
      fila("Pago anual", "La transferencia no se completó. Puedes intentarlo de nuevo.");
    }
  }
  mostrar("btnPortal", datos.perfil.tiene_cliente_stripe && (!a.activo || a.es_titular));
  mostrar("btnTablero", a.activo && !a.sin_alcance);
}

/* ---------- plan y pago ---------- */

function pintarPlan() {
  const a = datos.acceso;
  // Se ofrece contratar a quien no tiene acceso, a quien está en prueba y a
  // quien tiene anualidad (para renovar). Con mensualidad activa, el cambio
  // de estaciones se hace en el portal de Stripe.
  const mostrarPlan = !datos.tiene_suscripcion_stripe && (!a.activo || (a.es_titular && (a.origen === "prueba" || a.origen === "anual")));
  mostrar("plan", mostrarPlan);
  $("planVigencia").textContent = PRECIOS.vigencia;
  const dias = datos.limites.dias_prueba;
  const puedeProbar = !a.activo && !datos.perfil.prueba_usada && dias > 0;
  mostrar("bloquePrueba", puedeProbar);
  if (puedeProbar) $("pruebaTexto").textContent = dias + " días sin tarjeta. Una estación y las entidades que elijas en tu perfil.";
  if (a.activo && a.origen === "anual") $("planTitulo").textContent = "Renovar o ampliar tu plan anual";
  const spei = publico ? publico.speiHabilitado : true;
  const lblAnual = document.querySelector('#formPlan input[value="anual"]').parentElement;
  lblAnual.lastChild.textContent = spei ? " Anual anticipado: pago único con tarjeta o transferencia SPEI" : " Anual anticipado: pago único con tarjeta";
}

function periodoPlan() {
  const r = document.querySelector('#formPlan input[name="periodo"]:checked');
  return r ? r.value : "mensual";
}

function pintarMonto() {
  const n = Number($("planN").value);
  const p = periodoPlan();
  $("planNOut").textContent = String(n);
  const m = precio(p, n);
  if (m === null) { $("planMonto").textContent = "Cotización"; $("planDetalle").textContent = ""; return; }
  $("planMonto").textContent = formatoPesos(m);
  let d = (p === "mensual" ? "MXN al mes" : "MXN al año") + " + IVA · " + formatoPesos(conIva(m)) + " con IVA";
  if (p === "anual") {
    const doce = precio("mensual", n) * 12;
    if (doce > m) d += " · ahorras " + formatoPesos(doce - m);
  }
  $("planDetalle").textContent = d;
}

function iniciarPlan() {
  $("planN").max = String(PRECIOS.maxAutoservicio);
  $("planN").addEventListener("input", pintarMonto);
  $("formPlan").addEventListener("change", pintarMonto);
  const n = Number(params.get("estaciones"));
  if (Number.isInteger(n) && n >= 1 && n <= PRECIOS.maxAutoservicio) $("planN").value = String(n);
  if (params.get("periodo") === "anual") document.querySelector('#formPlan input[value="anual"]').checked = true;
  pintarMonto();

  $("formPlan").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (datos.faltantes.length) { aviso(explicarFaltantes(datos.faltantes), "error"); $("perfil").scrollIntoView({ behavior: "smooth" }); return; }
    const b = $("btnContratar");
    ocupado(b, true, "Abriendo el pago seguro…");
    try {
      const r = await S.api("/api/checkout", { method: "POST", body: { periodo: periodoPlan(), estaciones: Number($("planN").value) } });
      location.assign(r.url);
    } catch (err) {
      ocupado(b, false);
      aviso(err.faltantes ? explicarFaltantes(err.faltantes) : err.mensaje, "error");
    }
  });

  $("btnPrueba").addEventListener("click", async (e) => {
    if (!datos.perfil.estados.length) {
      aviso("Elige primero en «Perfil y facturación» la entidad que quieres monitorear y guarda.", "error");
      $("perfil").scrollIntoView({ behavior: "smooth" });
      return;
    }
    ocupado(e.currentTarget, true, "Activando…");
    try {
      await S.api("/api/prueba", { method: "POST", body: {} });
      aviso("Prueba activada. Ya puedes abrir tu tablero.", "ok");
      await cargar();
    } catch (err) { aviso(err.mensaje, "error"); }
    finally { ocupado(e.currentTarget, false); }
  });

  $("btnPortal").addEventListener("click", async (e) => {
    ocupado(e.currentTarget, true, "Abriendo…");
    try { const r = await S.api("/api/portal", { method: "POST", body: {} }); location.assign(r.url); }
    catch (err) { ocupado(e.currentTarget, false); aviso(err.mensaje, "error"); }
  });
}

/* ---------- perfil ---------- */

function opciones(select, lista, vacio) {
  select.replaceChildren();
  const o0 = document.createElement("option"); o0.value = ""; o0.textContent = vacio; select.append(o0);
  for (const [c, n] of lista) {
    const o = document.createElement("option"); o.value = c; o.textContent = c + " · " + n; select.append(o);
  }
}

function iniciarPerfil() {
  opciones($("pfRegimen"), REGIMENES, "Elige tu régimen fiscal");
  opciones($("pfUso"), USOS_CFDI, "Elige el uso del CFDI");
  const caja = $("pfEstados");
  for (const e of ESTADOS) {
    const l = document.createElement("label");
    const i = document.createElement("input");
    i.type = "checkbox"; i.value = e; i.name = "estados";
    l.append(i, document.createTextNode(e));
    caja.append(l);
  }
  caja.addEventListener("change", limitarEstados);
  $("pfSinFactura").addEventListener("change", () => mostrar("pfFiscales", !$("pfSinFactura").checked));
  $("pfRfc").addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase().replace(/\s/g, ""); });

  $("formPerfil").addEventListener("submit", async (e) => {
    e.preventDefault();
    limpiarErrores();
    const sinFactura = $("pfSinFactura").checked;
    const cuerpo = {
      nombre: $("pfNombre").value, empresa: $("pfEmpresa").value, telefono: $("pfTelefono").value,
      tipo_usuario: $("pfTipo").value,
      estados: [...document.querySelectorAll('#pfEstados input:checked')].map((i) => i.value),
      requiere_factura: !sinFactura
    };
    if (!sinFactura) Object.assign(cuerpo, {
      rfc: $("pfRfc").value, razon_social: $("pfRazon").value, regimen_fiscal: $("pfRegimen").value,
      cp_fiscal: $("pfCp").value, uso_cfdi: $("pfUso").value
    });
    const b = e.submitter || e.target.querySelector('button[type="submit"]');
    ocupado(b, true, "Guardando…");
    try {
      await S.api("/api/perfil", { method: "POST", body: cuerpo });
      $("perfilEstado").textContent = "Guardado.";
      await cargar();
    } catch (err) {
      pintarErrores(err.campos);
      aviso(err.mensaje, "error");
    } finally { ocupado(b, false); }
  });
}

function maxEstados() {
  return (datos && datos.limites.max_estados) || 2;
}

function limitarEstados() {
  const max = maxEstados();
  const marcados = document.querySelectorAll('#pfEstados input:checked').length;
  document.querySelectorAll('#pfEstados input').forEach((i) => { i.disabled = !i.checked && marcados >= max; });
}

function pintarPerfil() {
  const p = datos.perfil;
  $("pfNombre").value = p.nombre; $("pfEmpresa").value = p.empresa; $("pfTelefono").value = p.telefono;
  $("pfTipo").value = p.tipo_usuario || "";
  const elegidos = new Set(p.estados);
  document.querySelectorAll('#pfEstados input').forEach((i) => { i.checked = elegidos.has(i.value); });
  const a = datos.acceso;
  const fijo = a.activo && (a.nacional || !a.es_titular);
  $("pfEstadosNota").textContent = fijo
    ? (a.nacional ? "Tu plan tiene alcance nacional." : "El alcance de datos lo define el titular de la cuenta.")
    : "Puedes elegir hasta " + maxEstados() + " entidad(es). Con un plan activo, el cambio de entidades está disponible una vez cada 30 días.";
  document.querySelectorAll('#pfEstados input').forEach((i) => { i.disabled = fijo; });
  if (!fijo) limitarEstados();
  const sinFactura = !p.requiere_factura || p.rfc === RFC_PUBLICO_GENERAL;
  $("pfSinFactura").checked = sinFactura && !!p.rfc;
  mostrar("pfFiscales", !$("pfSinFactura").checked);
  if (!sinFactura) {
    $("pfRfc").value = p.rfc; $("pfRazon").value = p.razon_social; $("pfRegimen").value = p.regimen_fiscal;
    $("pfCp").value = p.cp_fiscal; $("pfUso").value = p.uso_cfdi;
  }
}

/* ---------- usuarios ---------- */

function pintarUsuarios() {
  const a = datos.acceso;
  const ver = a.activo && a.es_titular;
  mostrar("usuarios", ver);
  if (!ver) return;
  const lista = $("usuariosLista");
  lista.replaceChildren();
  $("usuariosTexto").textContent = "Sin costo por usuario. Tu plan incluye hasta " + a.max_usuarios +
    " usuarios contándote a ti. Cada uno entra con su propio correo.";
  for (const m of datos.miembros) {
    const li = document.createElement("li");
    const t = document.createElement("span");
    t.textContent = m.email + (m.user_id ? "" : " · invitación enviada");
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn btn--ghost btn--sm"; b.textContent = "Quitar";
    b.addEventListener("click", async () => {
      ocupado(b, true, "…");
      try { await S.api("/api/miembros", { method: "DELETE", body: { email: m.email } }); await cargar(); }
      catch (err) { ocupado(b, false); aviso(err.mensaje, "error"); }
    });
    li.append(t, b);
    lista.append(li);
  }
}

function iniciarUsuarios() {
  $("formUsuario").addEventListener("submit", async (e) => {
    e.preventDefault();
    const correo = $("usCorreo").value.trim();
    const b = e.submitter || e.target.querySelector("button");
    ocupado(b, true, "Invitando…");
    try {
      const r = await S.api("/api/miembros", { method: "POST", body: { email: correo } });
      aviso(r.invitado ? "Invitación enviada a " + correo + "." : correo + " ya tiene acceso a tu cuenta.", "ok");
      $("usCorreo").value = "";
      await cargar();
    } catch (err) { aviso(err.mensaje, "error"); }
    finally { ocupado(b, false); }
  });
}


/* ---------- alertas por correo ---------- */

let alertas = null;          // respuesta de /api/alertas
let catalogo = null;         // estaciones del alcance del cliente (permiso → datos)
let seleccion = [];          // permisos elegidos

/* CSV con comillas (RFC 4180), suficiente para catalogo_estaciones.csv. */
function parsearCsv(texto) {
  const filas = [];
  let fila = [], campo = "", comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ",") { fila.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && texto[i + 1] === "\n") i++;
      fila.push(campo); filas.push(fila); fila = []; campo = "";
    } else campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas.filter((f) => f.length > 1);
}

async function cargarCatalogo() {
  if (catalogo) return catalogo;
  const filas = parsearCsv((await S.texto("/api/datos/catalogo_estaciones.csv")).replace(/^\uFEFF/, ""));
  const enc = filas.shift();
  const i = (n) => enc.indexOf(n);
  const [ip, ie, im, ies] = [i("Permiso CRE"), i("Estacion"), i("Municipio"), i("Estado")];
  catalogo = new Map();
  for (const f of filas) {
    const p = (f[ip] || "").replace(/\s+/g, "").toUpperCase();
    if (p) catalogo.set(p, { permiso: p, estacion: f[ie] || "", municipio: f[im] || "", estado: f[ies] || "" });
  }
  return catalogo;
}

function etiquetaEstacion(p) {
  const e = catalogo && catalogo.get(p);
  return e ? e.estacion + " · " + e.municipio + ", " + e.estado + " · " + p : p;
}

function pintarSeleccion() {
  const lista = $("alLista");
  lista.replaceChildren();
  $("alCupo").textContent = "(" + seleccion.length + " de " + alertas.max_estaciones + ")";
  if (!seleccion.length) {
    const li = document.createElement("li");
    li.textContent = "Todavía no eliges estaciones.";
    lista.append(li);
  }
  for (const p of seleccion) {
    const li = document.createElement("li");
    const t = document.createElement("span"); t.textContent = etiquetaEstacion(p);
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn btn--ghost btn--sm"; b.textContent = "Quitar";
    b.addEventListener("click", () => { seleccion = seleccion.filter((x) => x !== p); pintarSeleccion(); });
    li.append(t, b);
    lista.append(li);
  }
  $("alBuscar").disabled = seleccion.length >= alertas.max_estaciones;
}

function buscarEstaciones() {
  const q = $("alBuscar").value.trim().toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const caja = $("alResultados");
  caja.replaceChildren();
  if (q.length < 3 || !catalogo) return;
  const quitar = (t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const hits = [];
  for (const e of catalogo.values()) {
    if (seleccion.includes(e.permiso)) continue;
    if (quitar(e.estacion + " " + e.municipio + " " + e.permiso).includes(q)) hits.push(e);
    if (hits.length >= 12) break;
  }
  $("alBuscarNota").textContent = hits.length ? "" : "Sin coincidencias dentro de las entidades de tu plan.";
  for (const e of hits) {
    const li = document.createElement("li");
    const t = document.createElement("span"); t.textContent = e.estacion + " · " + e.municipio + ", " + e.estado + " · " + e.permiso;
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn btn--ghost btn--sm"; b.textContent = "Agregar";
    b.addEventListener("click", () => {
      if (seleccion.length < alertas.max_estaciones && !seleccion.includes(e.permiso)) seleccion.push(e.permiso);
      $("alBuscar").value = ""; caja.replaceChildren(); pintarSeleccion();
    });
    li.append(t, b);
    caja.append(li);
  }
}

const NOMBRE_ENVIO = { enviado: "Enviado", sin_novedad: "Sin cambios que avisar", fallido: "No se pudo enviar", enviando: "En proceso" };

async function pintarAlertas() {
  const a = datos.acceso;
  const ver = a.activo && a.es_titular;
  mostrar("alertas", ver);
  if (!ver) return;
  try {
    alertas = await S.api("/api/alertas");
  } catch (err) {
    // Prueba gratis: la sección se ve, con la invitación a contratar.
    mostrar("alertasForm", false);
    $("alertasChip").textContent = "Con plan";
    $("alertasChip").className = "chip chip--warn";
    $("alertasTexto").textContent = err.error === "requiere_plan"
      ? "Con un plan contratado recibes cada mañana un correo con los cambios de precio de tus estaciones y de los competidores de su radio."
      : (err.mensaje || "No se pudieron cargar tus alertas.");
    return;
  }
  mostrar("alertasForm", true);
  const c = alertas.config;
  $("alertasChip").textContent = c.activo && c.permisos.length ? "Activas" : "Apagadas";
  $("alertasChip").className = "chip " + (c.activo && c.permisos.length ? "chip--ok" : "chip--warn");
  $("alertasTexto").textContent = "Después de cada corte te escribimos a " + alertas.correo +
    " si cambió el precio de alguna de tus estaciones o el de un competidor a " + alertas.radio_km +
    " km o menos (en línea recta). Si no hubo cambios, no llega correo.";
  $("alActivo").checked = c.activo;
  $("alUmbral").value = Number(c.umbral).toFixed(2);
  $("alMiembros").checked = c.incluir_miembros;
  seleccion = c.permisos.slice();
  try { await cargarCatalogo(); } catch (e) { $("alBuscarNota").textContent = "No se pudo cargar el catálogo de estaciones."; }
  pintarSeleccion();
  const ul = $("alEnvios");
  ul.replaceChildren();
  if (!alertas.envios.length) {
    const li = document.createElement("li"); li.textContent = "Todavía no hay envíos."; ul.append(li);
  }
  for (const e of alertas.envios) {
    const li = document.createElement("li");
    const r = e.resumen || {};
    li.textContent = fecha(e.fecha_corte + "T12:00:00") + " · " + (NOMBRE_ENVIO[e.estado] || e.estado) +
      (e.estado === "enviado" ? " · " + (r.cambios_radio || 0) + " cambio(s) en tu radio" : "");
    ul.append(li);
  }
}

function iniciarAlertas() {
  $("alBuscar").addEventListener("input", buscarEstaciones);
  $("formAlertas").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = e.submitter || e.target.querySelector('button[type="submit"]');
    ocupado(b, true, "Guardando…");
    try {
      await S.api("/api/alertas", { method: "POST", body: {
        activo: $("alActivo").checked, umbral: Number($("alUmbral").value),
        incluir_miembros: $("alMiembros").checked, permisos: seleccion } });
      $("alEstado").textContent = "Guardado.";
      await pintarAlertas();
    } catch (err) { aviso(err.mensaje, "error"); }
    finally { ocupado(b, false); }
  });
}

/* ---------- carga ---------- */

async function cargar() {
  datos = await S.api("/api/me");
  pintarAcceso();
  pintarPlan();
  pintarPerfil();
  pintarUsuarios();
  pintarAlertas();
  return datos;
}

/* Tras volver de Stripe el acceso lo escribe el webhook, que puede tardar
   unos segundos. Se consulta hasta 30 s antes de dar otro mensaje. */
async function esperarActivacion() {
  for (let i = 0; i < 10; i++) {
    await cargar();
    if (datos.acceso.activo && datos.acceso.origen !== "prueba") return true;
    if ((datos.pendientes || []).some((p) => p.estado === "pendiente_pago")) return "pendiente";
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

async function principal() {
  iniciarLogin();
  iniciarPlan();
  iniciarPerfil();
  iniciarUsuarios();
  iniciarAlertas();
  $("btnSalir").addEventListener("click", () => S.salir("/"));

  let s;
  try { s = await S.iniciar(); }
  catch { aviso("No se pudo conectar con el servidor. Revisa tu conexión.", "error"); return; }
  publico = s.publico;
  mostrar("avisoModoPrueba", !!(publico && publico.modoPrueba));
  if (s.sinConfigurar) { mostrar("secSinConfigurar", true); return; }
  mostrar("bloqueGoogle", !!publico.googleHabilitado);

  if (!s.sesion) {
    mostrar("secLogin", true);
    if (params.get("accion") === "prueba") aviso("Crea tu cuenta con tu correo para activar la prueba gratis.");
    if (params.get("accion") === "contratar") aviso("Entra con tu correo para continuar con la contratación.");
    return;
  }

  mostrar("secPanel", true);
  mostrar("btnSalir", true);
  try {
    if (params.get("checkout") === "ok") {
      aviso("Pago recibido. Activando tu acceso…");
      const r = await esperarActivacion();
      if (r === true) aviso("Listo: tu plan está activo.", "ok");
      else if (r === "pendiente") aviso("Recibimos tu orden. Si elegiste transferencia SPEI, tu acceso se activa en cuanto Stripe confirme el depósito; te llegará un correo de Stripe con los datos.", "ok");
      else aviso("Tu pago se está confirmando. Si en unos minutos no ves tu plan activo, escríbenos.", "error");
    } else {
      await cargar();
      if (params.get("checkout") === "cancelado") aviso("No se realizó ningún cargo.");
    }
  } catch (err) {
    aviso(err.mensaje || "No se pudo cargar tu cuenta.", "error");
    return;
  }

  const siguiente = params.get("siguiente");
  if (siguiente === "/app/" && datos.acceso.activo && !datos.acceso.sin_alcance) { location.replace("/app/"); return; }
  if (params.get("accion") === "prueba" || params.get("accion") === "contratar") {
    if (datos.faltantes.length) aviso(explicarFaltantes(datos.faltantes));
    $(datos.faltantes.length ? "perfil" : "plan").scrollIntoView({ behavior: "smooth" });
  }
  if (["#plan", "#perfil", "#alertas"].includes(location.hash)) $(location.hash.slice(1)).scrollIntoView();
}

document.documentElement.classList.replace("no-js", "js");
principal();
