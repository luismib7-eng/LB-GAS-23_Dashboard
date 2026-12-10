/* LB GAS 23 · Monitor de Precios — «La asimetría del centavo»
   EJEMPLO ILUSTRATIVO: las 18 estaciones y sus precios son ficticios
   (regla 1.1). Solo explican el mecanismo; no provienen del padrón. */
(function () {
  "use strict";

  /* Precios ficticios de Regular, en centavos, de 18 competidores en un radio de 5 km. */
  var COMPETIDORES = [2409, 2409, 2405, 2399, 2399, 2399, 2399, 2399, 2399, 2399, 2399,
                      2397, 2395, 2394, 2389, 2389, 2385, 2379];
  var BASE = 2399;        // precio de partida del ejemplo
  var TOPE = 2400;        // compromiso voluntario: Regular MENOR a $24.00 (lectura estricta)
  var MIN = 2379, MAX = 2409;
  var X0 = 2375, X1 = 2413; // dominio del eje
  var TOTAL = COMPETIDORES.length + 1;
  var SVGNS = "http://www.w3.org/2000/svg";

  var $ = function (id) { return document.getElementById(id); };
  var range, svg, fig, precio = BASE;

  function pesos(c) { return "$" + (c / 100).toFixed(2); }
  function valorTexto(c) {
    var p = Math.floor(c / 100), ct = c % 100;
    return p + " pesos con " + ct + " centavos";
  }
  function plural(n, uno, varios) { return n === 1 ? uno : varios; }

  function conteos(p) {
    var c = 0, t = 0, e = 0;
    for (var i = 0; i < COMPETIDORES.length; i++) {
      if (COMPETIDORES[i] < p) c++;
      else if (COMPETIDORES[i] === p) t++;
      else e++;
    }
    return { baratas: c, empatadas: t, caras: e };
  }
  var BASE_C = conteos(BASE);

  /* ---------- Gráfica de puntos (SVG dibujado al tamaño real) ---------- */
  function el(tag, attrs, text) {
    var n = document.createElementNS(SVGNS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function dibujar() {
    if (!svg || !fig) return;
    var W = fig.clientWidth, H = fig.clientHeight;
    if (!W || !H) return;
    var angosto = W < 520;
    var mL = 10, mR = 10, mT = 40, mB = 30;
    var ejeY = H - mB;
    var x = function (c) { return mL + (c - X0) / (X1 - X0) * (W - mL - mR); };
    var r = Math.max(4.5, Math.min(7, W / 110));
    var paso = r * 2 + 3;

    while (svg.firstChild) svg.removeChild(svg.firstChild);
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);

    /* Zona fuera del compromiso (≥ $24.00) */
    var xt = x(TOPE);
    svg.appendChild(el("rect", { x: xt, y: mT - 14, width: Math.max(0, W - mR - xt), height: ejeY - mT + 14, fill: "rgba(216,166,74,0.10)" }));
    svg.appendChild(el("line", { x1: xt, x2: xt, y1: mT - 14, y2: ejeY, stroke: "#D8A64A", "stroke-width": 1.5, "stroke-dasharray": "5 4" }));
    var etq = angosto ? "Tope" : "Tope · menor a $24.00";
    var tx = Math.min(xt + 6, W - mR - (angosto ? 34 : 150));
    svg.appendChild(el("text", { x: tx, y: mT - 2, fill: "#E9BE6C", "font-size": 11.5, "font-family": "IBM Plex Sans, system-ui, sans-serif", "font-weight": 600 }, etq));

    /* Eje y marcas */
    svg.appendChild(el("line", { x1: mL, x2: W - mR, y1: ejeY, y2: ejeY, stroke: "rgba(148,163,184,0.35)", "stroke-width": 1 }));
    var cada = angosto ? 10 : 5;
    for (var m = 2380; m <= 2410; m += cada) {
      var xm = x(m);
      svg.appendChild(el("line", { x1: xm, x2: xm, y1: ejeY, y2: ejeY + 5, stroke: "rgba(148,163,184,0.45)" }));
      svg.appendChild(el("text", { x: xm, y: ejeY + 19, fill: "#6E7D91", "font-size": 11, "font-family": "IBM Plex Mono, monospace", "text-anchor": "middle" }, (m / 100).toFixed(2)));
    }

    /* Puntos agrupados por centavo; tu estación va abajo de su pila */
    var grupos = {};
    COMPETIDORES.forEach(function (p) { (grupos[p] = grupos[p] || []).push("otro"); });
    (grupos[precio] = grupos[precio] || []).unshift("tu");

    Object.keys(grupos).forEach(function (k) {
      var p = Number(k), lista = grupos[k], cx = x(p);
      lista.forEach(function (tipo, i) {
        var cy = ejeY - r - 4 - i * paso;
        if (tipo === "tu") {
          svg.appendChild(el("circle", { cx: cx, cy: cy, r: r + 3.5, fill: "none", stroke: "rgba(34,211,238,0.4)", "stroke-width": 2 }));
          svg.appendChild(el("circle", { cx: cx, cy: cy, r: r + 1, fill: "#22D3EE" }));
          return;
        }
        if (p < precio) svg.appendChild(el("circle", { cx: cx, cy: cy, r: r, fill: "#5B6B80" }));
        else if (p === precio) svg.appendChild(el("circle", { cx: cx, cy: cy, r: r - 1, fill: "#090D12", stroke: "#22D3EE", "stroke-width": 2 }));
        else svg.appendChild(el("circle", { cx: cx, cy: cy, r: r, fill: "#10B981" }));
      });
    });

    /* Marcador de tu precio */
    var xp = x(precio);
    var alto = grupos[precio].length;
    var topePila = ejeY - r - 4 - (alto - 1) * paso - r - 6;
    svg.appendChild(el("line", { x1: xp, x2: xp, y1: 22, y2: Math.max(24, topePila), stroke: "rgba(34,211,238,0.55)", "stroke-width": 1.2 }));
    var txt = "Tú · " + pesos(precio);
    var anchoEt = 86;
    var ex = Math.min(Math.max(xp - anchoEt / 2, mL), W - mR - anchoEt);
    svg.appendChild(el("rect", { x: ex, y: 4, width: anchoEt, height: 20, rx: 6, fill: "#22D3EE" }));
    svg.appendChild(el("text", { x: ex + anchoEt / 2, y: 18, fill: "#041016", "font-size": 12, "font-weight": 600, "font-family": "IBM Plex Mono, monospace", "text-anchor": "middle" }, txt));
  }

  /* ---------- Lecturas ---------- */
  function setHTML(id, html) { var n = $(id); if (n) n.innerHTML = html; }
  function setText(id, t) { var n = $(id); if (n) n.textContent = t; }

  function actualizar() {
    var c = conteos(precio);
    var lugar = c.baratas + 1;
    var p = pesos(precio);

    setText("simOut", p);
    range.value = String(precio);
    range.setAttribute("aria-valuetext", valorTexto(precio));

    setHTML("rdCent", c.empatadas
      ? 'Compartes <span class="mono">' + p + "</span> con " + c.empatadas + " " + plural(c.empatadas, "estación", "estaciones")
      : 'Centavo libre: nadie más cobra <span class="mono">' + p + "</span>");

    setHTML("rdRank", 'Lugar <span class="mono">' + lugar + "</span> de " + TOTAL +
      (c.empatadas ? ", empatado" : ", solo en tu centavo"));

    setText("nC", c.baratas); setText("nT", c.empatadas); setText("nE", c.caras);
    $("sgC").style.flexGrow = c.baratas;
    $("sgT").style.flexGrow = c.empatadas;
    $("sgE").style.flexGrow = c.caras;

    var tope = $("rdTope");
    if (precio >= TOPE) {
      tope.className = "tope-chip tope-chip--out";
      tope.innerHTML = precio === TOPE
        ? 'Fuera en lectura estricta · igual al tope'
        : 'Fuera en lectura estricta · <span class="mono">' + pesos(precio - TOPE) + "</span> arriba del tope";
    } else {
      tope.className = "tope-chip tope-chip--in";
      tope.innerHTML = 'Dentro · a <span class="mono">' + pesos(TOPE - precio) + "</span> del tope";
    }

    var d = precio - BASE, msg;
    if (d === 0) {
      msg = "Punto de partida del ejemplo: estás en el centavo donde se amontona el radio. Prueba <b>−1¢</b>.";
    } else if (d < 0) {
      var pasadas = c.caras - BASE_C.caras;
      var bajada = -d;
      msg = "Bajaste <b>" + bajada + "¢</b> y quedas por debajo de <b>" + pasadas + "</b> " + plural(pasadas, "estación", "estaciones") + " más que en $23.99.";
      if (bajada > 1) msg += " Son " + (pasadas / bajada).toLocaleString("es-MX", { maximumFractionDigits: 1 }) + " por centavo; el primer centavo, solo, rinde 8.";
      msg += c.empatadas ? " Vuelves a compartir centavo con " + c.empatadas + "." : " Tu centavo es solo tuyo.";
    } else {
      var rebasado = c.baratas - BASE_C.baratas;
      msg = "Subiste <b>" + d + "¢</b>: " + rebasado + " " + plural(rebasado, "estación que estaba", "estaciones que estaban") + " en tu precio o arriba " + plural(rebasado, "queda", "quedan") + " ahora por debajo de ti.";
      if (precio >= TOPE) msg += " Además quedas fuera del compromiso voluntario.";
    }
    setHTML("rdMsg", msg);

    dibujar();
  }

  function fijar(c) {
    precio = Math.max(MIN, Math.min(MAX, c));
    actualizar();
  }

  function iniciar() {
    range = $("simRange"); svg = $("simSvg"); fig = $("simFig");
    if (!range || !svg || !fig) return;

    range.style.setProperty("--tope-pos", ((TOPE - MIN) / (MAX - MIN) * 100).toFixed(1) + "%");
    range.addEventListener("input", function () { fijar(Number(range.value)); });

    var botones = document.querySelectorAll("#sim [data-step]");
    for (var i = 0; i < botones.length; i++) {
      botones[i].addEventListener("click", function (e) {
        fijar(precio + Number(e.currentTarget.getAttribute("data-step")));
      });
    }
    var reset = document.querySelector("#sim [data-reset]");
    if (reset) reset.addEventListener("click", function () { fijar(BASE); });

    if ("ResizeObserver" in window) {
      var pendiente = null;
      var observadorFig = new ResizeObserver(function () {
        if (pendiente) cancelAnimationFrame(pendiente);
        pendiente = requestAnimationFrame(dibujar);
      });
      observadorFig.observe(fig);
    } else {
      window.addEventListener("resize", dibujar);
    }
    actualizar();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
