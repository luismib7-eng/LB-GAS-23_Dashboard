/* LB GAS 23 · Monitor de Precios — interacción general del sitio
   Navegación móvil, estados de capacidad, pestañas, aviso de privacidad
   y aparición al desplazarse. Sin dependencias. */
(function () {
  "use strict";

  var root = document.documentElement;
  root.classList.remove("no-js");
  root.classList.add("js");

  var cfg = (window.LBGAS_CONFIG && window.LBGAS_CONFIG.capacidades) || {};

  /* ---------- Estados de capacidad ----------
     El HTML trae la etiqueta «En incorporación» por omisión (estado honesto
     aun sin JavaScript). Solo se retira cuando la configuración lo indica. */
  function aplicarCapacidades() {
    var nodos = document.querySelectorAll("[data-cap]");
    for (var i = 0; i < nodos.length; i++) {
      var n = nodos[i];
      if (cfg[n.getAttribute("data-cap")] === true) {
        n.classList.add("cap-on");
        var badges = n.querySelectorAll(".cap-badge");
        for (var j = 0; j < badges.length; j++) badges[j].hidden = true;
        if (n.classList.contains("panel__meta")) n.hidden = true;
      }
    }
  }

  /* ---------- Navegación móvil ---------- */
  function iniciarMenu() {
    var btn = document.querySelector(".menu-btn");
    var nav = document.getElementById("menu");
    if (!btn || !nav) return;

    function cerrar() {
      nav.classList.remove("is-open");
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-label", "Abrir menú");
    }
    btn.addEventListener("click", function () {
      var abierto = nav.classList.toggle("is-open");
      btn.setAttribute("aria-expanded", abierto ? "true" : "false");
      btn.setAttribute("aria-label", abierto ? "Cerrar menú" : "Abrir menú");
    });
    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) cerrar();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && nav.classList.contains("is-open")) { cerrar(); btn.focus(); }
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 960) cerrar();
    });
  }

  /* ---------- Pestañas accesibles (patrón WAI-ARIA, activación automática) ---------- */
  function iniciarPestanas() {
    var lista = document.querySelector('[role="tablist"]');
    if (!lista) return;
    var tabs = Array.prototype.slice.call(lista.querySelectorAll('[role="tab"]'));

    function activar(tab, enfocar) {
      tabs.forEach(function (t) {
        var sel = t === tab;
        t.setAttribute("aria-selected", sel ? "true" : "false");
        t.tabIndex = sel ? 0 : -1;
        var panel = document.getElementById(t.getAttribute("aria-controls"));
        if (panel) panel.hidden = !sel;
      });
      if (enfocar) tab.focus();
      if (window.matchMedia("(max-width: 860px)").matches && tab.scrollIntoView) {
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }

    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { activar(t, false); });
      t.addEventListener("keydown", function (e) {
        var k = e.key, idx = null;
        if (k === "ArrowDown" || k === "ArrowRight") idx = (i + 1) % tabs.length;
        else if (k === "ArrowUp" || k === "ArrowLeft") idx = (i - 1 + tabs.length) % tabs.length;
        else if (k === "Home") idx = 0;
        else if (k === "End") idx = tabs.length - 1;
        if (idx !== null) { e.preventDefault(); activar(tabs[idx], true); }
      });
    });
  }

  /* ---------- Aviso de privacidad ---------- */
  function iniciarAviso() {
    var dlg = document.getElementById("privacy");
    if (!dlg) return;
    var origen = null;

    function abrir(e) {
      origen = e && e.currentTarget;
      if (typeof dlg.showModal === "function") {
        try { dlg.showModal(); } catch (err) { dlg.setAttribute("open", ""); }
      } else {
        dlg.setAttribute("open", "");
      }
      document.body.classList.add("no-scroll");
    }
    function cerrar() {
      if (typeof dlg.close === "function") { try { dlg.close(); } catch (err) { dlg.removeAttribute("open"); } }
      else dlg.removeAttribute("open");
    }
    dlg.addEventListener("close", function () {
      document.body.classList.remove("no-scroll");
      if (origen && origen.focus) origen.focus();
    });
    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) cerrar(); // clic en el fondo
    });

    var abridores = document.querySelectorAll("[data-open-privacy]");
    for (var i = 0; i < abridores.length; i++) abridores[i].addEventListener("click", abrir);
    var cierres = dlg.querySelectorAll("[data-close-privacy]");
    for (var j = 0; j < cierres.length; j++) cierres[j].addEventListener("click", cerrar);

    if (location.hash === "#aviso-de-privacidad") abrir();
  }

  /* ---------- Aparición al desplazarse ---------- */
  function iniciarAparicion() {
    var els = document.querySelectorAll(".reveal");
    var reducir = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducir || !("IntersectionObserver" in window)) {
      for (var i = 0; i < els.length; i++) els[i].classList.add("is-in");
      return;
    }
    var observador = new IntersectionObserver(function (entradas) {
      entradas.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add("is-in"); observador.unobserve(en.target); }
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    for (var k = 0; k < els.length; k++) observador.observe(els[k]);
  }

  function iniciar() {
    aplicarCapacidades();
    iniciarMenu();
    iniciarPestanas();
    iniciarAviso();
    iniciarAparicion();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
