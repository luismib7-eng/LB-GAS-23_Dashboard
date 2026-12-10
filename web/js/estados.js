/* =====================================================================
   Entidades federativas — FUENTE ÚNICA para el sitio y el servidor
   ---------------------------------------------------------------------
   `nombre` es EXACTAMENTE el valor de la columna `Estado` de
   catalogo_estaciones.csv y fallback.csv (con acentos). `clave` es la
   carpeta en R2. scripts/publicar_r2.py calcula la misma clave con la
   misma regla (minúsculas, sin acentos, espacios a guiones) y
   tests/estados.test.mjs comprueba que coincidan con los datos reales.

   Las filas con Estado vacío o «No especificado» no pertenecen a ninguna
   entidad: no entran en ningún recorte estatal (igual que en
   preparar_cliente.py). Solo las ve una suscripción de alcance nacional.
   ===================================================================== */

export const ESTADOS = [
  "Aguascalientes", "Baja California", "Baja California Sur", "Campeche",
  "Chiapas", "Chihuahua", "Ciudad de México", "Coahuila", "Colima",
  "Durango", "Guanajuato", "Guerrero", "Hidalgo", "Jalisco", "México",
  "Michoacán", "Morelos", "Nayarit", "Nuevo León", "Oaxaca", "Puebla",
  "Querétaro", "Quintana Roo", "San Luis Potosí", "Sinaloa", "Sonora",
  "Tabasco", "Tamaulipas", "Tlaxcala", "Veracruz", "Yucatán", "Zacatecas"
];

export function claveEstado(nombre) {
  return String(nombre || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().trim().replace(/\s+/g, "-");
}

const POR_CLAVE = new Map(ESTADOS.map((n) => [claveEstado(n), n]));

/* Acepta nombre o clave; devuelve el nombre oficial o null. */
export function normalizarEstado(valor) {
  return POR_CLAVE.get(claveEstado(valor)) || null;
}
