/* =====================================================================
   LB GAS 23 · Monitor de Precios — configuración del sitio comercial
   ---------------------------------------------------------------------
   ÚNICO lugar que se edita cuando una capacidad del tablero sale a
   producción. Cambia `false` por `true` SOLO cuando la función exista y
   se haya verificado en el index.html del tablero (regla 1.6).

   Con `false`, el sitio muestra la etiqueta «En incorporación».
   Con `true`, la etiqueta desaparece y la capacidad se presenta como
   disponible.

   Estado verificado al 5 de diciembre de 2026, contra
   pendientes-tablero.md (revisión del 30 nov) y la criba del 2 dic:
   ninguna de las cinco está construida todavía.
   ===================================================================== */
window.LBGAS_CONFIG = {
  capacidades: {
    mapaCentavos: false,         // Mapa de centavos del radio (programado 7 dic)
    exposicionComparada: false,  // M1: lectura estricta vs. laxa y holgura de la plaza
    modoDueno: false,            // Modo Dueño · resumen de 60 s (programado 14 dic)
    briefingPdf: false,          // Hoja «Imprimir / Guardar como PDF» (programado 14 dic)
    reaccionRadio: false         // Quién mueve primero y quién reacciona en el radio
  }
};
