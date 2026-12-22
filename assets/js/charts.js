/* =============================================================
   charts.js — Gráficos de Resumen (v3.1)
   - En qué se fue el dinero: barras ordenadas, en HTML (se leen y se
     tocan mejor que una dona con ocho colores)
   - Mes a mes y por banco: Chart.js, con su tabla al lado
   Los colores salen de los tokens --viz-* de style.css: hay un par para
   claro y otro para oscuro, revisados para daltonismo y contraste.
   ============================================================= */

(function () {

  const charts = { monthly: null, accounts: null };
  const TOPE_CATEGORIAS = 8;
  let verTodas = false;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => UI.escapeHtml(s);

  function token(nombre) {
    return getComputedStyle(document.documentElement).getPropertyValue(nombre).trim();
  }

  // Eje corto: «L 40 mil»
  function fmtEje(n) {
    if (Math.abs(n) >= 1000) return `${Number(n / 1000).toLocaleString("es-HN", { maximumFractionDigits: 1 })} mil`;
    return Number(n).toLocaleString("es-HN", { maximumFractionDigits: 0 });
  }

  function crear(clave, canvas, config) {
    if (charts[clave]) { charts[clave].destroy(); charts[clave] = null; }
    if (config && canvas) charts[clave] = new Chart(canvas, config);
  }

  function destroyAll() {
    Object.keys(charts).forEach(k => crear(k, null, null));
  }

  function opciones(horizontal) {
    const texto = token("--text-muted"), fuerte = token("--text");
    const valor = {
      beginAtZero: true, border: { display: false },
      grid: { color: token("--viz-grid"), lineWidth: 1, drawTicks: false },
      ticks: { color: texto, maxTicksLimit: 5, padding: 6, font: { size: 11 }, callback: v => fmtEje(v) }
    };
    const nombre = {
      border: { color: token("--viz-grid") }, grid: { display: false },
      ticks: { color: horizontal ? fuerte : texto, font: { size: 12 }, maxRotation: 0, autoSkip: false }
    };
    return {
      indexAxis: horizontal ? "y" : "x",
      responsive: true, maintainAspectRatio: false,
      // tocar cerca basta: responde toda la franja del mes o del banco
      interaction: { mode: "index", intersect: false, axis: horizontal ? "y" : "x" },
      animation: { duration: 250 },
      plugins: {
        legend: {
          position: "top", align: "start",
          labels: { color: texto, boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 3, padding: 14, font: { size: 12 } }
        },
        tooltip: {
          backgroundColor: token("--surface-alt"), titleColor: fuerte, bodyColor: fuerte,
          borderColor: token("--viz-grid"), borderWidth: 1, padding: 10, boxWidth: 10, boxHeight: 10, boxPadding: 5,
          callbacks: { label: c => ` ${c.dataset.label}: ${UI.fmtLShort(horizontal ? c.parsed.x : c.parsed.y)}` }
        }
      },
      scales: horizontal ? { x: valor, y: nombre } : { x: nombre, y: valor }
    };
  }

  function series(ingresos, egresos) {
    const comun = { borderRadius: 4, maxBarThickness: 16, categoryPercentage: 0.62, barPercentage: 0.88 };
    return [
      { label: "Ingresos", data: ingresos, backgroundColor: token("--viz-income"), ...comun },
      { label: "Egresos", data: egresos, backgroundColor: token("--viz-expense"), ...comun }
    ];
  }

  // Sin la «L» en cada celda para que las cuatro columnas quepan en el teléfono
  function tabla(id, encabezado, filas) {
    const num = n => Number(n).toLocaleString("es-HN", { maximumFractionDigits: 0 });
    $(id).innerHTML = `<table><thead><tr><th>${encabezado} (en L)</th><th>Ingresos</th><th>Egresos</th><th>Balance</th></tr></thead><tbody>${
      filas.map(([n, i, e]) => `<tr><th>${esc(n)}</th><td>${num(i)}</td><td>${num(e)}</td><td>${i < e ? "−" : "+"}${num(Math.abs(i - e))}</td></tr>`).join("")
    }</tbody></table>`;
  }

  // Ingresos y egresos de cada mes del año en curso (desde el primero con datos)
  function renderMonthly(transacciones) {
    const hoy = new Date();
    const anio = hoy.getFullYear();
    $("chart-monthly-title").textContent = `Mes a mes, ${anio}`;
    const ing = new Array(12).fill(0), egr = new Array(12).fill(0);
    let primero = hoy.getMonth();
    transacciones.forEach(t => {
      const f = UI.txDate(t);
      if (f.getFullYear() !== anio || f.getMonth() > hoy.getMonth()) return;
      primero = Math.min(primero, f.getMonth());
      (t.tipo === "ingreso" ? ing : egr)[f.getMonth()] += Number(t.monto);
    });
    const meses = [];
    for (let m = primero; m <= hoy.getMonth(); m++) meses.push(m);
    const nombre = (m, largo) => UI.mayuscula(new Date(anio, m, 1).toLocaleDateString("es-HN", { month: largo ? "long" : "short" }).replace(".", ""));
    crear("monthly", $("chart-monthly"), {
      type: "bar",
      data: { labels: meses.map(m => nombre(m)), datasets: series(meses.map(m => ing[m]), meses.map(m => egr[m])) },
      options: opciones(false)
    });
    tabla("tabla-monthly", "Mes", [...meses].reverse().map(m => [nombre(m, true), ing[m], egr[m]]));
  }

  // Ranking de categorías del período; tocar una abre sus movimientos
  function renderCategorias(transacciones, alTocar) {
    const acc = {};
    let total = 0;
    transacciones.forEach(t => {
      if (t.tipo !== "egreso") return;
      const k = window.Categorias.valida(t.categoria) ? t.categoria : window.Categorias.SIN;
      acc[k] = (acc[k] || 0) + Number(t.monto);
      total += Number(t.monto);
    });
    const filas = Object.entries(acc).sort((a, b) => b[1] - a[1]);
    const ul = $("chart-categories");
    const mas = $("cat-ver-todas");
    mas.classList.toggle("hidden", filas.length <= TOPE_CATEGORIAS);
    mas.textContent = verTodas ? "Ver menos" : `Ver las ${filas.length} categorías`;
    mas.onclick = () => { verTodas = !verTodas; renderCategorias(transacciones, alTocar); };
    if (!filas.length) { ul.innerHTML = `<li class="empty">Sin egresos en el período.</li>`; return; }
    const max = filas[0][1];
    ul.replaceChildren(...filas.slice(0, verTodas ? filas.length : TOPE_CATEGORIAS).map(([cat, monto]) => {
      const li = document.createElement("li");
      const pct = monto / total * 100;
      li.innerHTML = `<button type="button" class="cb-fila">
        <span class="cb-icono" aria-hidden="true">${UI.iconoCategoria(cat, "egreso")}</span>
        <span class="cb-cuerpo">
          <span class="cb-linea"><span class="cb-nombre">${esc(cat)}</span><strong>${UI.fmtLShort(monto)}</strong><small>${pct < 1 ? "<1" : Math.round(pct)} %</small></span>
          <span class="cb-barra"><i style="width:${Math.max(1, monto / max * 100).toFixed(1)}%"></i></span>
        </span>
      </button>`;
      li.firstElementChild.addEventListener("click", () => alTocar(cat));
      return li;
    }));
  }

  // Ingresos y egresos por banco (según el período elegido)
  function renderBancos(transacciones) {
    const acc = {};
    transacciones.forEach(t => {
      const o = (acc[UI.bancoCorto(t.cuenta)] ??= [0, 0]);
      o[t.tipo === "ingreso" ? 0 : 1] += Number(t.monto);
    });
    const filas = Object.entries(acc).map(([n, [i, e]]) => [n, i, e])
      .sort((a, b) => (b[1] + b[2]) - (a[1] + a[2])).slice(0, 10);
    // el alto crece con la cantidad de bancos: barras siempre del mismo grueso
    $("caja-accounts").style.height = Math.max(150, 74 + filas.length * 46) + "px";
    crear("accounts", $("chart-accounts"), filas.length ? {
      type: "bar",
      data: { labels: filas.map(f => f[0]), datasets: series(filas.map(f => f[1]), filas.map(f => f[2])) },
      options: opciones(true)
    } : null);
    tabla("tabla-accounts", "Banco", filas);
  }

  window.Charts = {
    // delPeriodo: lo filtrado · todas: para «mes a mes», que no depende del filtro
    renderAll(delPeriodo, todas, alTocarCategoria) {
      renderCategorias(delPeriodo, alTocarCategoria);
      if (typeof Chart === "undefined") return;          // sin red la primera vez: quedan las listas
      renderMonthly(todas);
      renderBancos(delPeriodo);
    },
    destroyAll
  };
})();
