/* =====================================================================
   LB GAS 23 · arranque del tablero en modo suscripción
   ---------------------------------------------------------------------
   scripts/construir_web.mjs inserta este archivo en la copia del tablero que
   se publica en /app/, justo después del bloque <script id="config">, y
   convierte <script id="app"> en type="text/plain" para que NO se ejecute
   solo. Este arranque:

     1. Verifica la sesión. Sin sesión → /cuenta/.
     2. Agrega el token a toda petición del tablero hacia /api/.
     3. Pide /api/config: si no hay plan vigente → pantalla con salida a /cuenta/.
     4. Mezcla esa configuración sobre window.APP_CONFIG (fuentes de datos,
        MIS_MAX, radio). Lo demás del index.html —leyenda metodológica, topes,
        logotipo— se queda intacto.
     5. Ejecuta el script de la aplicación, que arranca exactamente igual que
        siempre.

   El index.html de la raíz no se modifica: sigue funcionando como archivo
   estático y con preparar_cliente.py durante la transición.
   ===================================================================== */
(function () {
  "use strict";

  /* Este archivo se carga ANTES que <script id="app"> (va justo después del
     bloque de configuración), así que todo lo que toca el DOM espera a que
     el documento termine de interpretarse. */
  function pantalla(titulo, texto, botones) {
    var fondo = document.createElement("div");
    fondo.setAttribute("role", "alertdialog");
    fondo.setAttribute("aria-live", "polite");
    fondo.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;" +
      "justify-content:center;padding:24px;background:var(--bg,#0A111E);color:var(--text,#F0F4F8);" +
      "font-family:'IBM Plex Sans',system-ui,sans-serif";
    var caja = document.createElement("div");
    caja.style.cssText = "max-width:460px;text-align:center";
    var h = document.createElement("h1");
    h.textContent = titulo;
    h.style.cssText = "font-family:Archivo,system-ui,sans-serif;font-size:22px;margin:0 0 10px";
    var p = document.createElement("p");
    p.textContent = texto;
    p.style.cssText = "opacity:.85;line-height:1.5;margin:0 0 20px";
    caja.appendChild(h);
    caja.appendChild(p);
    (botones || []).forEach(function (b) {
      var a = document.createElement("a");
      a.href = b.href;
      a.textContent = b.texto;
      a.style.cssText = "display:inline-block;margin:4px;padding:10px 18px;border-radius:8px;" +
        "text-decoration:none;font-weight:600;background:" + (b.primario ? "#D8A64A;color:#0A111E" : "transparent;color:inherit;border:1px solid currentColor");
      caja.appendChild(a);
    });
    fondo.appendChild(caja);
    document.body.appendChild(fondo);
    return fondo;
  }

  var cargando = null;

  function envolverFetch() {
    var original = window.fetch.bind(window);
    window.fetch = function (entrada, init) {
      try {
        var url = typeof entrada === "string" ? entrada : (entrada && entrada.url) || "";
        var u = new URL(url, location.href);
        if (u.origin === location.origin && u.pathname.indexOf("/api/") === 0) {
          init = init || {};
          var h = new Headers(init.headers || (typeof entrada !== "string" && entrada.headers) || {});
          var t = window.LBGSesion.token();
          if (t && !h.has("Authorization")) h.set("Authorization", "Bearer " + t);
          init.headers = h;
          // El tablero agrega ?t=<marca> y cache:"no-store"; se respetan.
        }
      } catch (e) { /* URL rara: se deja pasar tal cual */ }
      return original(entrada, init);
    };
  }

  function barraDeCuenta(acceso) {
    var tools = document.querySelector(".topbar__tools");
    if (!tools) return;
    var cuenta = document.createElement("a");
    cuenta.className = "btn btn--ghost";
    cuenta.href = "/cuenta/";
    cuenta.textContent = "Mi cuenta";
    if (acceso && acceso.alcance) cuenta.title = "Alcance: " + acceso.alcance + " · " + acceso.estaciones + " estación(es)";
    var salir = document.createElement("button");
    salir.className = "btn btn--ghost";
    salir.type = "button";
    salir.textContent = "Salir";
    salir.addEventListener("click", function () { window.LBGSesion.salir("/"); });
    tools.appendChild(cuenta);
    tools.appendChild(salir);
  }

  function ejecutarApp() {
    var appScript = document.getElementById("app");
    if (!appScript) {
      pantalla("No se pudo abrir el tablero", "Falta el script de la aplicación en esta copia.", []);
      return;
    }
    var s = document.createElement("script");
    s.text = appScript.textContent;
    appScript.parentNode.insertBefore(s, appScript.nextSibling);
  }

  function principal() {
  cargando = pantalla("Abriendo tu tablero…", "Verificando tu acceso.", []);
  if (!window.LBGSesion) {
    cargando.remove();
    pantalla("No se pudo abrir el tablero", "Falta el módulo de sesión.", [{ href: "/cuenta/", texto: "Ir a mi cuenta", primario: true }]);
    return;
  }

  window.LBGSesion.iniciar().then(function (s) {
    if (s.sinConfigurar) {
      cargando.remove();
      pantalla("Acceso en configuración", "El servicio de acceso todavía no está configurado en este sitio.", []);
      return null;
    }
    if (!s.sesion) {
      location.replace("/cuenta/?siguiente=" + encodeURIComponent("/app/"));
      return null;
    }
    envolverFetch();
    return window.LBGSesion.api("/api/config").then(function (cfg) {
      var acceso = cfg._ACCESO;
      delete cfg._ACCESO;
      window.APP_CONFIG = window.APP_CONFIG || {};
      Object.keys(cfg).forEach(function (k) { window.APP_CONFIG[k] = cfg[k]; });
      cargando.remove();
      barraDeCuenta(acceso);
      ejecutarApp();
    });
  }).catch(function (e) {
    cargando.remove();
    var status = e && e.status;
    if (status === 401) {
      location.replace("/cuenta/?siguiente=" + encodeURIComponent("/app/"));
    } else if (status === 402) {
      pantalla("Tu cuenta no tiene un plan activo", e.mensaje || "", [
        { href: "/cuenta/#plan", texto: "Ver planes", primario: true },
        { href: "/", texto: "Volver al inicio" }
      ]);
    } else if (status === 409) {
      pantalla("Falta un dato de tu cuenta", e.mensaje || "", [{ href: "/cuenta/#perfil", texto: "Completar", primario: true }]);
    } else {
      pantalla("No se pudo abrir el tablero", (e && e.mensaje) || "Revisa tu conexión e inténtalo de nuevo.", [
        { href: "/app/", texto: "Reintentar", primario: true }
      ]);
    }
  });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", principal);
  else principal();
})();
