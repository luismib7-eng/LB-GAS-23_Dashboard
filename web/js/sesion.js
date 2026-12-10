/* =====================================================================
   LB GAS 23 · sesión compartida por /cuenta y /app
   ---------------------------------------------------------------------
   Script clásico (no módulo) porque el tablero lo carga antes de arrancar.
   Requiere /vendor/supabase.js cargado antes.

   Expone window.LBGSesion:
     iniciar()      → Promise<{ publico, sesion, usuario }>
     token()        → token de acceso vigente (o "")
     api(ruta, op)  → fetch a /api con Authorization y JSON; rechaza con
                      { status, error, mensaje, ... } cuando no es 2xx
     entrarConCorreo(email, volverA) / entrarConGoogle(volverA)
     salir(destino) → cierra sesión y borra datos locales del tablero
   ===================================================================== */
(function () {
  "use strict";

  var publico = null;
  var cliente = null;
  var tokenActual = "";
  var COOKIE = "lbg_at";
  var LLAVE_USUARIO = "lbgas23:usuario";

  function ponerCookie(sesion) {
    try {
      if (sesion && sesion.access_token) {
        var seg = Math.max(60, Math.min(3600, (sesion.expires_at || 0) - Math.floor(Date.now() / 1000)));
        document.cookie = COOKIE + "=" + encodeURIComponent(sesion.access_token) +
          "; Path=/api/datos; Max-Age=" + seg + "; SameSite=Strict" +
          (location.protocol === "https:" ? "; Secure" : "");
      } else {
        document.cookie = COOKIE + "=; Path=/api/datos; Max-Age=0; SameSite=Strict";
      }
    } catch (e) { /* sin cookies: solo falla la descarga del histórico */ }
  }

  function leerLocal(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function escribirLocal(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* modo privado */ } }

  /* Datos que el tablero guarda en el navegador: copia del padrón, estaciones
     elegidas, simulador. Se borran al salir y cuando entra OTRO usuario en el
     mismo navegador, para que nadie vea lo de la sesión anterior. La
     preferencia de tema y el consentimiento se conservan. */
  function borrarDatosLocales() {
    try {
      var borrar = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf("combustibles:") === 0 && k !== "combustibles:tema") borrar.push(k);
      }
      borrar.forEach(function (k) { localStorage.removeItem(k); });
    } catch (e) { /* sin almacenamiento */ }
    try {
      if (window.caches && caches.keys) {
        caches.keys().then(function (ks) {
          ks.forEach(function (k) { if (/-datos$/.test(k)) caches.delete(k); });
        });
      }
    } catch (e) { /* sin Cache API */ }
  }

  function cambiarUsuario(id) {
    var previo = leerLocal(LLAVE_USUARIO);
    if (id && previo && previo !== id) borrarDatosLocales();
    if (id) escribirLocal(LLAVE_USUARIO, id);
  }

  function cargarPublico() {
    return fetch("/api/publico", { headers: { Accept: "application/json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      });
  }

  function iniciar() {
    return cargarPublico().then(function (p) {
      publico = p;
      if (!p.configurado || !window.supabase) {
        return { publico: p, sesion: null, usuario: null, sinConfigurar: true };
      }
      cliente = window.supabase.createClient(p.supabaseUrl, p.supabaseAnonKey, {
        auth: {
          persistSession: true, autoRefreshToken: true, detectSessionInUrl: true,
          flowType: "implicit", storageKey: "lbgas23-sesion"
        }
      });
      cliente.auth.onAuthStateChange(function (_evento, sesion) {
        tokenActual = (sesion && sesion.access_token) || "";
        ponerCookie(sesion);
        if (sesion && sesion.user) cambiarUsuario(sesion.user.id);
      });
      return cliente.auth.getSession().then(function (r) {
        var s = r && r.data ? r.data.session : null;
        tokenActual = (s && s.access_token) || "";
        ponerCookie(s);
        if (s && s.user) cambiarUsuario(s.user.id);
        // Quita el fragmento con tokens de la barra de direcciones.
        if (location.hash && /access_token|error_description/.test(location.hash)) {
          history.replaceState(null, "", location.pathname + location.search);
        }
        return { publico: p, sesion: s, usuario: s ? s.user : null };
      });
    });
  }

  function api(ruta, op) {
    op = op || {};
    var h = { Accept: "application/json" };
    if (tokenActual) h.Authorization = "Bearer " + tokenActual;
    var init = { method: op.method || "GET", headers: h };
    if (op.body !== undefined) {
      h["Content-Type"] = "application/json";
      init.body = JSON.stringify(op.body);
    }
    return fetch(ruta, init).then(function (r) {
      return r.text().then(function (t) {
        var d = null;
        try { d = t ? JSON.parse(t) : null; } catch (e) { d = { mensaje: t }; }
        if (!r.ok) {
          var err = d || {};
          err.status = r.status;
          if (!err.mensaje) err.mensaje = "Error " + r.status;
          throw err;
        }
        return d;
      });
    });
  }

  /* Descarga texto (CSV de /api/datos) con el token de la sesión. */
  function texto(ruta) {
    var h = {};
    if (tokenActual) h.Authorization = "Bearer " + tokenActual;
    return fetch(ruta, { headers: h }).then(function (r) {
      if (!r.ok) throw { status: r.status, mensaje: "No se pudo descargar " + ruta + " (" + r.status + ")" };
      return r.text();
    });
  }

  function volverUrl(volverA) {
    var destino = volverA || (location.pathname + location.search);
    return location.origin + destino;
  }

  function entrarConCorreo(email, volverA) {
    if (!cliente) return Promise.reject({ mensaje: "El acceso aún no está configurado." });
    return cliente.auth.signInWithOtp({
      email: email,
      options: { emailRedirectTo: volverUrl(volverA), shouldCreateUser: true }
    }).then(function (r) {
      if (r.error) throw { mensaje: traducirError(r.error) };
      return true;
    });
  }

  function entrarConGoogle(volverA) {
    if (!cliente) return Promise.reject({ mensaje: "El acceso aún no está configurado." });
    return cliente.auth.signInWithOAuth({ provider: "google", options: { redirectTo: volverUrl(volverA) } })
      .then(function (r) { if (r.error) throw { mensaje: traducirError(r.error) }; });
  }

  function traducirError(e) {
    var m = String((e && e.message) || e || "");
    if (/rate limit|too many/i.test(m)) return "Se enviaron demasiados correos. Espera unos minutos e inténtalo de nuevo.";
    if (/not authorized|signups not allowed/i.test(m)) return "Este correo no puede recibir el enlace todavía (revisa la configuración de correo de Supabase).";
    if (/invalid.*email/i.test(m)) return "El correo no es válido.";
    return "No se pudo enviar el enlace: " + m;
  }

  function salir(destino) {
    borrarDatosLocales();
    ponerCookie(null);
    try { localStorage.removeItem(LLAVE_USUARIO); } catch (e) { /* nada */ }
    var fin = function () { location.assign(destino || "/"); };
    if (!cliente) return fin();
    return cliente.auth.signOut().then(fin, fin);
  }

  window.LBGSesion = {
    iniciar: iniciar,
    token: function () { return tokenActual; },
    api: api,
    texto: texto,
    entrarConCorreo: entrarConCorreo,
    entrarConGoogle: entrarConGoogle,
    salir: salir,
    publico: function () { return publico; }
  };
})();
