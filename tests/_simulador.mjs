/* Simulador en memoria de Supabase (PostgREST + Auth) y de la API de Stripe,
   para probar las funciones de /api sin red. Implementa SOLO los patrones de
   consulta que usa lib/supabase.js: eq, neq, is.null, select, order,
   on_conflict con merge o ignore, PATCH y DELETE con filtros y la RPC
   usuario_por_correo. Las restricciones únicas replican la migración SQL. */

export const SUPA = "https://simulado.supabase.co";

let contador = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++contador).padStart(12, "0");

export function nuevoBackend() {
  const t = { profiles: [], subscriptions: [], miembros: [], stripe_events: [], alertas_config: [], alertas_envios: [] };
  const usuarios = new Map();          // id -> { id, email }
  const tokens = new Map();            // token -> id
  const stripeLlamadas = [];
  const stripeObjetos = { subscriptions: new Map() };

  const unicos = {
    profiles: [["id"], ["stripe_customer_id"]],
    subscriptions: [["id"], ["stripe_subscription_id"], ["stripe_checkout_session_id"]],
    miembros: [["titular_id", "email"]],
    stripe_events: [["id"]],
    alertas_config: [["user_id"]],
    alertas_envios: [["id"], ["user_id", "fecha_corte"]]
  };

  function choca(tabla, fila, excepto) {
    for (const cols of unicos[tabla]) {
      if (cols.some((c) => fila[c] === null || fila[c] === undefined)) continue;
      const otra = t[tabla].find((r) => r !== excepto && cols.every((c) => r[c] === fila[c]));
      if (otra) return otra;
    }
    if (tabla === "subscriptions" && fila.origen === "prueba") {
      const otra = t.subscriptions.find((r) => r !== excepto && r.origen === "prueba" && r.user_id === fila.user_id);
      if (otra) return otra;
    }
    return null;
  }

  function filtros(q) {
    const fs = [];
    for (const [k, v] of q) {
      if (["select", "order", "on_conflict", "limit"].includes(k)) continue;
      const i = v.indexOf(".");
      fs.push({ col: k, op: v.slice(0, i), val: decodeURIComponent(v.slice(i + 1)) });
    }
    return (r) => fs.every((f) => {
      const x = r[f.col];
      if (f.op === "eq") return String(x) === f.val;
      if (f.op === "neq") return String(x) !== f.val;
      if (f.op === "in") return f.val.replace(/^\(|\)$/g, "").split(",").map(decodeURIComponent).includes(String(x));
      if (f.op === "is") return f.val === "null" ? (x === null || x === undefined) : String(x) === f.val;
      throw new Error("operador no simulado: " + f.op);
    });
  }

  function defaults(tabla, f) {
    const ahora = new Date().toISOString();
    if (tabla === "profiles") return { estados: [], prueba_usada: false, requiere_factura: true, creado: ahora, ...f };
    if (tabla === "subscriptions") return { id: uuid(), estaciones: 1, cancelar_al_final: false, alcance_nacional: false,
      estados: null, radio_km: 5, max_usuarios: null, creado: ahora, ...f };
    if (tabla === "stripe_events") return { intentos: 1, procesado: null, error: null, recibido: ahora, ...f };
    if (tabla === "miembros") return { creado: ahora, user_id: null, ...f };
    if (tabla === "alertas_config") return { activo: true, permisos: [], umbral: 0.1, incluir_miembros: false, ...f };
    if (tabla === "alertas_envios") return { id: uuid(), destinatarios: [], resumen: null, error: null, creado: ahora, ...f };
    return f;
  }

  function respuesta(status, cuerpo) {
    return new Response(cuerpo === undefined ? "" : JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });
  }

  async function rest(url, init) {
    const u = new URL(url);
    const ruta = u.pathname.replace("/rest/v1/", "");
    const metodo = (init && init.method) || "GET";
    const prefer = (init && init.headers && (init.headers.Prefer || init.headers.prefer)) || "";
    const cuerpo = init && init.body ? JSON.parse(init.body) : null;

    if (ruta === "rpc/usuario_por_correo") {
      const e = String(cuerpo.p_email).toLowerCase();
      const hit = [...usuarios.values()].find((x) => x.email === e);
      return respuesta(200, hit ? hit.id : null);
    }
    const tabla = t[ruta];
    if (!tabla) return respuesta(404, { message: "tabla " + ruta });
    const pred = filtros(u.searchParams);

    if (metodo === "GET") return respuesta(200, structuredClone(tabla.filter(pred)));
    if (metodo === "POST") {
      const conflicto = u.searchParams.get("on_conflict");
      const out = [];
      for (const f0 of cuerpo) {
        const f = defaults(ruta, f0);
        let otra = null;
        if (conflicto) {
          const cols = conflicto.split(",");
          otra = tabla.find((r) => cols.every((c) => r[c] === f[c] && f[c] !== undefined && f[c] !== null));
        } else otra = choca(ruta, f, null);
        if (otra) {
          if (prefer.includes("ignore-duplicates")) continue;
          if (prefer.includes("merge-duplicates")) { Object.assign(otra, f0); out.push(otra); continue; }
          return respuesta(409, { code: "23505", message: "duplicate key" });
        }
        if (choca(ruta, f, null)) return respuesta(409, { code: "23505", message: "duplicate key" });
        tabla.push(f);
        out.push(f);
      }
      return respuesta(201, structuredClone(out));
    }
    if (metodo === "PATCH") {
      const out = [];
      for (const r of tabla.filter(pred)) { Object.assign(r, cuerpo); out.push(r); }
      return respuesta(200, structuredClone(out));
    }
    if (metodo === "DELETE") {
      const quitar = tabla.filter(pred);
      t[ruta] = tabla.filter((r) => !quitar.includes(r));
      return respuesta(200, structuredClone(quitar));
    }
    return respuesta(405, {});
  }

  function crearUsuarioInterno(email) {
    const id = uuid();
    usuarios.set(id, { id, email: email.toLowerCase() });
    t.profiles.push(defaults("profiles", { id, email: email.toLowerCase() }));
    // Trigger al_crear_usuario: liga invitaciones pendientes.
    for (const m of t.miembros) if (!m.user_id && m.email === email.toLowerCase()) m.user_id = id;
    return id;
  }

  async function auth(url, init) {
    const u = new URL(url);
    const h = (init && init.headers) || {};
    if (u.pathname === "/auth/v1/user") {
      const tok = String(h.Authorization || "").replace("Bearer ", "");
      const id = tokens.get(tok);
      if (!id) return respuesta(401, { msg: "invalid" });
      return respuesta(200, usuarios.get(id));
    }
    if (u.pathname === "/auth/v1/admin/users" || u.pathname === "/auth/v1/invite") {
      const b = JSON.parse(init.body);
      const id = crearUsuarioInterno(b.email);
      return respuesta(200, { id, email: b.email });
    }
    return respuesta(404, {});
  }

  /* ---- Stripe ---- */
  function decodificarForm(s) {
    const o = {};
    for (const par of String(s || "").split("&")) {
      if (!par) continue;
      const [k, v] = par.split("=").map(decodeURIComponent);
      o[k] = v;
    }
    return o;
  }

  async function stripeApi(url, init) {
    const u = new URL(url);
    const ruta = u.pathname.replace("/v1", "");
    const metodo = (init && init.method) || "GET";
    const form = decodificarForm(init && init.body);
    stripeLlamadas.push({ metodo, ruta, form, idem: init && init.headers && init.headers["Idempotency-Key"] });
    if (ruta === "/customers" && metodo === "POST") return respuesta(200, { id: "cus_" + (++contador) });
    if (ruta.startsWith("/customers/")) return respuesta(200, { id: ruta.split("/")[2] });
    if (ruta === "/checkout/sessions") return respuesta(200, { id: "cs_test_" + (++contador), url: "https://checkout.stripe.com/c/pay/simulado" });
    if (ruta === "/billing_portal/sessions") return respuesta(200, { url: "https://billing.stripe.com/p/session/simulado" });
    if (ruta.startsWith("/subscriptions/")) {
      const id = ruta.split("/")[2];
      const s = stripeObjetos.subscriptions.get(id);
      return s ? respuesta(200, s) : respuesta(404, { error: { message: "No such subscription" } });
    }
    return respuesta(404, { error: { message: "ruta no simulada " + ruta } });
  }

  async function fetchSimulado(entrada, init) {
    const url = typeof entrada === "string" ? entrada : entrada.url;
    if (url.startsWith(SUPA + "/rest/v1/")) return rest(url, init);
    if (url.startsWith(SUPA + "/auth/v1/")) return auth(url, init);
    if (url.startsWith("https://api.stripe.com/v1/")) return stripeApi(url, init);
    throw new Error("fetch fuera del simulador: " + url);
  }

  return {
    tablas: t, usuarios, tokens, stripeLlamadas, stripeObjetos, fetch: fetchSimulado,
    usuario(email) {
      const id = crearUsuarioInterno(email);
      const tok = "tok_" + id + "_xxxxxxxxxxxxxxxx";
      tokens.set(tok, id);
      return { id, token: tok };
    },
    perfil(id) { return t.profiles.find((p) => p.id === id); },
    env(extra = {}) {
      return {
        SUPABASE_URL: SUPA, SUPABASE_ANON_KEY: "sb_publishable_simulada",
        SUPABASE_SERVICE_ROLE_KEY: "sb_secret_simulada",
        STRIPE_SECRET_KEY: "sk_test_simulada", STRIPE_WEBHOOK_SECRET: "whsec_simulado",
        STRIPE_PRICE_MENSUAL: "price_mensual", STRIPE_TAX_RATE_IVA: "txr_iva",
        STRIPE_PRICE_ANUAL_1: "price_a1", STRIPE_PRICE_ANUAL_2: "price_a2", STRIPE_PRICE_ANUAL_3: "price_a3",
        STRIPE_PRICE_ANUAL_4: "price_a4", STRIPE_PRICE_ANUAL_5: "price_a5", STRIPE_PRICE_ANUAL_6A15: "price_a6",
        SITIO_URL: "https://monitor.lbgas.mx",
        ...extra
      };
    }
  };
}

/* Instala el simulador como fetch global mientras dura la prueba. */
export function conFetch(backend) {
  const original = globalThis.fetch;
  globalThis.fetch = backend.fetch;
  return () => { globalThis.fetch = original; };
}

/* Bucket R2 falso sobre una carpeta local (la salida de publicar_r2.py). */
export async function bucketLocal(dir, prefijoCorte) {
  const fs = await import("node:fs");
  const path = await import("node:path");
  return {
    async get(llave) {
      let ruta;
      if (llave === "v1/actual.json") {
        return { text: async () => JSON.stringify({ corte: "prueba", prefijo: prefijoCorte }) };
      }
      ruta = path.join(dir, llave.slice(prefijoCorte.length));
      if (!fs.existsSync(ruta)) return null;
      const datos = fs.readFileSync(ruta);
      return {
        body: new Blob([datos]).stream(),
        text: async () => datos.toString("utf8")
      };
    }
  };
}

export function peticion(url, { metodo = "GET", token, cuerpo, cookie, origen } = {}) {
  const h = new Headers();
  if (token) h.set("Authorization", "Bearer " + token);
  if (cookie) h.set("Cookie", cookie);
  if (origen) h.set("Origin", origen);
  if (cuerpo !== undefined) h.set("Content-Type", "application/json");
  return new Request(url, { method: metodo, headers: h, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
}
