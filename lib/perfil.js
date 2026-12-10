/* Validación del perfil y de los datos fiscales que captura el cliente. */

import { ErrorHttp } from "./http.js";
import { normalizarEstado } from "../web/js/estados.js";
import {
  normalizarRfc, rfcValido, cpValido, regimenValido, usoValido, datosPublicoGeneral
} from "../web/js/sat.js";

const TIPOS = new Set(["dueno", "supervisor", "distribuidor", "otro"]);

function texto(v, max) {
  if (v === undefined || v === null) return null;
  const t = String(v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (t.length > max) throw new ErrorHttp(400, "campo_largo", "Un campo excede " + max + " caracteres.");
  return t;
}

/* Devuelve el objeto de cambios para `profiles`, ya validado.
   maxEstados: cuántas entidades puede elegir (autoservicio). */
export function validarPerfil(entrada, { maxEstados, cpEmisor }) {
  const e = entrada || {};
  const cambios = {};
  const errores = {};

  for (const [campo, max] of [["nombre", 120], ["empresa", 160], ["telefono", 30]]) {
    if (campo in e) cambios[campo] = texto(e[campo], max);
  }
  if (cambios.telefono && !/^[0-9+()\s-]{7,30}$/.test(cambios.telefono)) errores.telefono = "Teléfono no válido.";

  if ("tipo_usuario" in e) {
    if (e.tipo_usuario && !TIPOS.has(e.tipo_usuario)) errores.tipo_usuario = "Tipo de usuario no válido.";
    else cambios.tipo_usuario = e.tipo_usuario || null;
  }

  if ("estados" in e) {
    const lista = Array.isArray(e.estados) ? e.estados : [];
    const limpios = [];
    for (const x of lista) {
      const n = normalizarEstado(x);
      if (!n) { errores.estados = "Entidad no reconocida: " + String(x).slice(0, 40); break; }
      if (!limpios.includes(n)) limpios.push(n);
    }
    if (limpios.length > maxEstados) {
      errores.estados = "Tu plan permite elegir hasta " + maxEstados + " entidad(es).";
    }
    cambios.estados = limpios;
  }

  if ("requiere_factura" in e) {
    const requiere = e.requiere_factura !== false;
    cambios.requiere_factura = requiere;
    if (!requiere) {
      Object.assign(cambios, datosPublicoGeneral(cpEmisor));
      if (!cambios.cp_fiscal) delete cambios.cp_fiscal;
    } else {
      const rfc = normalizarRfc(e.rfc);
      if (!rfcValido(rfc)) errores.rfc = "RFC con formato no válido (12 caracteres persona moral, 13 persona física).";
      const razon = texto(e.razon_social, 254);
      if (!razon) errores.razon_social = "Escribe la razón social tal como aparece en tu constancia fiscal.";
      if (!regimenValido(e.regimen_fiscal)) errores.regimen_fiscal = "Elige el régimen fiscal.";
      if (!cpValido(e.cp_fiscal)) errores.cp_fiscal = "El código postal fiscal debe tener 5 dígitos.";
      if (!usoValido(e.uso_cfdi)) errores.uso_cfdi = "Elige el uso del CFDI.";
      Object.assign(cambios, {
        rfc, razon_social: razon ? razon.toUpperCase() : null,
        regimen_fiscal: String(e.regimen_fiscal || ""), cp_fiscal: String(e.cp_fiscal || "").trim(),
        uso_cfdi: String(e.uso_cfdi || "")
      });
    }
  }

  if (Object.keys(errores).length) {
    throw new ErrorHttp(400, "datos_invalidos", "Revisa los campos marcados.", { campos: errores });
  }
  return cambios;
}

/* ¿Tiene lo mínimo para cobrarle? Datos fiscales (o "no requiero factura")
   y al menos una entidad para el recorte de datos. */
export function faltantesParaContratar(perfil) {
  const f = [];
  if (!perfil) return ["perfil"];
  if (!perfil.estados || !perfil.estados.length) f.push("estados");
  const fiscales = perfil.rfc && perfil.razon_social && perfil.regimen_fiscal && perfil.uso_cfdi &&
    (perfil.requiere_factura === false || perfil.cp_fiscal);
  if (!fiscales) f.push("datos_fiscales");
  return f;
}
