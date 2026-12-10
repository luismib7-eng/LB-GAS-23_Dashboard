/* Parámetros del negocio que se ajustan sin tocar código (variables de entorno
   NO secretas). Valores por omisión documentados en .env.example. */

export function parametros(env) {
  const n = (v, d, min, max) => {
    const x = Number(v);
    return Number.isFinite(x) && x >= min && x <= max ? x : d;
  };
  return {
    diasPrueba: n(env.DIAS_PRUEBA, 7, 0, 60),
    maxEstadosAutoservicio: n(env.MAX_ESTADOS_AUTOSERVICIO, 2, 1, 32),
    maxUsuariosPorCuenta: n(env.MAX_USUARIOS_POR_CUENTA, 3, 1, 50),
    // Días mínimos entre cambios de entidades con acceso vigente: evita rotar
    // de estado en estado para llevarse el padrón completo con un solo plan.
    diasEntreCambiosEstado: n(env.DIAS_ENTRE_CAMBIOS_DE_ESTADO, 30, 0, 365),
    radioKm: n(env.RADIO_KM_POR_OMISION, 5, 1, 50),
    googleHabilitado: String(env.GOOGLE_HABILITADO || "").toLowerCase() === "si",
    speiHabilitado: String(env.SPEI_HABILITADO || "si").toLowerCase() !== "no",
    // CP del emisor: lo exige el CFDI a público en general (LugarExpedicion).
    cpEmisor: String(env.CP_EMISOR || "").trim(),
    demoUrl: String(env.DEMO_URL || "").trim(),
    contacto: {
      whatsapp: String(env.CONTACTO_WHATSAPP || "").trim(),
      correo: String(env.CONTACTO_CORREO || "").trim()
    }
  };
}
