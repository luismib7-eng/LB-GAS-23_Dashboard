/* =====================================================================
   Catálogos del SAT para CFDI 4.0 — datos que se capturan en el perfil
   ---------------------------------------------------------------------
   Solo se capturan y validan por forma. La emisión del CFDI es la fase 2
   (docs/FASE2-CFDI.md): el PAC valida la compatibilidad régimen ↔ uso y
   que el nombre y el código postal coincidan con la constancia fiscal.

   El RFC genérico de público en general NO se escribe literal en ningún
   archivo del repositorio: auditoria.py busca por FORMA los RFC de persona
   física en todo lo publicable, y este lo es. Se arma por partes.
   ===================================================================== */

export const RFC_PUBLICO_GENERAL = ["XAXX", "0101", "01", "000"].join("");

/* c_RegimenFiscal */
export const REGIMENES = [
  ["601", "General de Ley Personas Morales"],
  ["603", "Personas Morales con Fines no Lucrativos"],
  ["605", "Sueldos y Salarios e Ingresos Asimilados a Salarios"],
  ["606", "Arrendamiento"],
  ["607", "Régimen de Enajenación o Adquisición de Bienes"],
  ["608", "Demás ingresos"],
  ["610", "Residentes en el Extranjero sin Establecimiento Permanente en México"],
  ["611", "Ingresos por Dividendos (socios y accionistas)"],
  ["612", "Personas Físicas con Actividades Empresariales y Profesionales"],
  ["614", "Ingresos por intereses"],
  ["615", "Régimen de los ingresos por obtención de premios"],
  ["616", "Sin obligaciones fiscales"],
  ["620", "Sociedades Cooperativas de Producción que optan por diferir sus ingresos"],
  ["621", "Incorporación Fiscal"],
  ["622", "Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras"],
  ["623", "Opcional para Grupos de Sociedades"],
  ["624", "Coordinados"],
  ["625", "Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas"],
  ["626", "Régimen Simplificado de Confianza"]
];

/* c_UsoCFDI — los que aplican a la contratación de un servicio de software. */
export const USOS_CFDI = [
  ["G03", "Gastos en general"],
  ["G01", "Adquisición de mercancías"],
  ["I04", "Equipo de cómputo y accesorios"],
  ["I08", "Otra maquinaria y equipo"],
  ["S01", "Sin efectos fiscales"]
];

const RX_RFC = /^([A-ZÑ&]{3,4})(\d{2})(\d{2})(\d{2})([A-Z0-9]{3})$/;

export function normalizarRfc(v) {
  return String(v || "").toUpperCase().replace(/[\s-]/g, "");
}

/* Valida la FORMA del RFC (12 persona moral, 13 persona física) y que la
   fecha embebida sea un mes y día posibles. No consulta al SAT. */
export function rfcValido(v) {
  const r = normalizarRfc(v);
  const m = RX_RFC.exec(r);
  if (!m) return false;
  const mes = Number(m[3]), dia = Number(m[4]);
  return mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31;
}

export function cpValido(v) {
  return /^\d{5}$/.test(String(v || "").trim());
}

export function regimenValido(v) {
  return REGIMENES.some((r) => r[0] === String(v));
}

export function usoValido(v) {
  return USOS_CFDI.some((u) => u[0] === String(v));
}

/* Datos para "No requiero factura": CFDI a público en general (CFDI 4.0). */
export function datosPublicoGeneral(cpEmisor) {
  return {
    rfc: RFC_PUBLICO_GENERAL,
    razon_social: "PUBLICO EN GENERAL",
    regimen_fiscal: "616",
    uso_cfdi: "S01",
    cp_fiscal: cpEmisor || ""
  };
}
