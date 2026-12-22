/* =============================================================
   movimientos.js — Lista de movimientos (v3.1)
   - Un mes a la vez (‹ Diciembre 2026 ›), o todo el historial
   - Filtros: todos, egresos, ingresos, sin categoría, del banco
   - Buscador: comercio, descripción, categoría, banco o monto, en
     todos los meses
   - «Sin categoría»: cada movimiento trae sus categorías probables;
     al tocar una, sale de la lista
   ============================================================= */

(function () {

  const PASO = 150;                       // movimientos que se pintan por tanda
  const S = {
    mes: null,                            // "2026-12" | "2026" | "todo"
    seguirMes: true,                      // sin elegir otro, siempre el mes en curso
    filtro: "all", texto: "", cat: null, limite: PASO
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => UI.escapeHtml(s);
  const C = () => window.Categorias;

  // ---------- Un movimiento ----------
  // Lo que escribieron ustedes. «Débito de la cuenta ****…» es el texto del
  // banco (así se guardaban las transferencias confirmadas): no cuenta.
  function descripcionPropia(t) {
    const d = t.descripcion || "";
    return window.Auto.esAuto(t) && !t.comercio && d === (t.detalle || "") ? "" : d;
  }

  function titulo(t) {
    const propia = descripcionPropia(t);
    if (t.tipo === "ingreso") return propia || t.categoria || "Ingreso";
    // lo que escribieron manda; si no, el comercio como se lee mejor
    if (t.comercio && (!propia || propia === t.comercio)) return UI.nombreComercio(t.comercio);
    if (propia) return propia;
    if (C().valida(t.categoria)) return t.categoria;
    return window.Auto.esAuto(t) ? "Transferencia" : "Gasto sin descripción";
  }

  // opts.conFecha: la lista no va agrupada por día (Inicio)
  // opts.clasificar: agrega las categorías probables para tocar una
  function item(t, opts = {}) {
    const esIngreso = t.tipo === "ingreso";
    const falta = C().sinCategoria(t);
    const nombre = titulo(t);
    const meta = [];
    if (falta) {
      if (!opts.clasificar) meta.push('<span class="tx-falta">Sin categoría</span>');
    } else if (t.categoria && t.categoria !== nombre) meta.push(esc(t.categoria));
    // el ⚡ va pegado al banco: nunca queda solo en otra línea
    const auto = window.Auto.esAuto(t)
      ? '&nbsp;<span class="tx-auto" role="img" aria-label="Entró solo desde el correo del banco" title="Entró solo desde el correo del banco">⚡</span>' : "";
    meta.push(`<span class="tx-banco">${esc(UI.bancoCorto(t.cuenta))}${auto}</span>`);
    if (t.persona === "hector") meta.push("Héctor");
    if (t.persona === "sonia") meta.push("Sonia");
    if (opts.conFecha) meta.push(esc(UI.fmtShortDate(t.fecha)));

    const li = document.createElement("li");
    li.className = "tx-item";
    li.dataset.id = t.id;
    li.innerHTML = `
      <div class="tx-fila" role="button" tabindex="0">
        <span class="tx-icon ${t.tipo}" aria-hidden="true">${UI.iconoCategoria(t.categoria, t.tipo)}</span>
        <span class="tx-main">
          <span class="tx-title">${esc(nombre)}</span>
          <span class="tx-meta">${meta.join(" · ")}</span>
        </span>
        <span class="tx-amount ${t.tipo}">${UI.fmtMontoHtml(t.monto, esIngreso ? "+" : "−")}
          ${t.moneda === "USD" ? `<span class="tx-usd">US$ ${Number(t.montoOriginal).toFixed(2)}</span>` : ""}
        </span>
      </div>`;
    const fila = li.querySelector(".tx-fila");
    const abrir = () => window.App.abrirMovimiento(t);
    fila.addEventListener("click", abrir);
    fila.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); abrir(); }
    });
    if (opts.clasificar && falta) li.appendChild(sugerencias(t));
    return li;
  }

  function sugerencias(t) {
    const div = document.createElement("div");
    div.className = "tx-sugerencias";
    const otras = C().delMismoComercio(t).length - 1;
    const probables = C().sugerir(t, 3);
    div.innerHTML =
      probables.map(c => `<button type="button" class="chip chip-sm" data-cat="${esc(c)}"><span aria-hidden="true">${UI.iconoCategoria(c, "egreso")}</span> ${esc(c)}</button>`).join("") +
      '<button type="button" class="chip chip-sm chip-otra">Otra…</button>' +
      (otras > 0 ? `<span class="tx-iguales">Vale también para ${otras === 1 ? "la otra compra" : `las otras ${otras} compras`} de este comercio</span>` : "");
    div.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.cat) { C().clasificar(t, b.dataset.cat); return; }
      C().elegir({
        titulo: "¿En qué categoría va?",
        subtitulo: `${titulo(t)} · ${UI.fmtL(t.monto)}`,
        sugeridas: C().sugerir(t, 6),
        alElegir: (cat) => C().clasificar(t, cat)
      });
    });
    return div;
  }

  // ---------- Qué se muestra ----------
  function coincide(t, trozos) {
    const texto = UI.norm([
      t.comercio, t.comercio ? UI.nombreComercio(t.comercio) : "", t.descripcion,
      t.categoria || (t.tipo === "egreso" ? C().SIN : ""), UI.bancoLabel(t.cuenta), t.tarjeta
    ].join(" "));
    const montos = [Number(t.monto).toFixed(2), Number(t.montoOriginal || 0).toFixed(2)];
    return trozos.every(p => {
      const num = p.replace(/,/g, "");
      return texto.includes(p) || (/^\d+(\.\d*)?$/.test(num) && montos.some(m => m.startsWith(num)));
    });
  }

  // Buscar y «sin categoría» miran todos los meses; el resto, el mes elegido
  function todosLosMeses() {
    return !!S.texto || S.filtro === "sincat";
  }

  function visibles() {
    let xs = window.Store.transacciones || [];     // de la más reciente a la más antigua
    if (S.filtro === "ingreso" || S.filtro === "egreso") xs = xs.filter(t => t.tipo === S.filtro);
    else if (S.filtro === "sincat") xs = C().faltantes();
    else if (S.filtro === "auto") xs = xs.filter(t => window.Auto.esAuto(t));
    if (S.cat) xs = xs.filter(t => (C().valida(t.categoria) ? t.categoria : C().SIN) === S.cat);
    if (S.texto) {
      const trozos = UI.norm(S.texto).split(/\s+/).filter(Boolean);
      xs = xs.filter(t => coincide(t, trozos));
    }
    if (!todosLosMeses() && S.mes !== "todo") {
      xs = xs.filter(t => UI.fechaLocalISO(UI.txDate(t)).startsWith(S.mes));
    }
    return xs;
  }

  // ---------- Barra: mes, buscador y filtros ----------
  // Los meses que tienen movimientos, más el actual y el que se está viendo;
  // también los que vienen (la renta anotada con fecha del mes entrante).
  function mesesDisponibles() {
    const meses = new Set([UI.mesISO(), S.mes]);
    (window.Store.transacciones || []).forEach(t => meses.add(UI.fechaLocalISO(UI.txDate(t)).slice(0, 7)));
    return [...meses].filter(m => /^\d{4}-\d{2}$/.test(m))
      .sort().reverse();                           // del más reciente al más antiguo
  }

  function etiquetaMes(v) {
    return v === "todo" ? "Todo el historial" : /^\d{4}$/.test(v) ? `Todo ${v}` : UI.fmtMes(v);
  }

  function pintarBarra() {
    const meses = mesesDisponibles();
    const anios = [...new Set(meses.map(m => m.slice(0, 4)))];
    const sel = $("mes-select");
    const opciones = [
      ...meses.map(m => [m, etiquetaMes(m)]),
      ...anios.map(a => [a, etiquetaMes(a)]),
      ["todo", etiquetaMes("todo")]
    ];
    sel.innerHTML = opciones.map(([v, n]) => `<option value="${v}">${esc(n)}</option>`).join("");
    if (!opciones.some(o => o[0] === S.mes)) S.mes = meses[0];
    sel.value = S.mes;

    const libre = todosLosMeses();
    $("mes-label").textContent = libre ? "Todos los meses" : etiquetaMes(S.mes);
    sel.disabled = libre;
    $("mes-sel").classList.toggle("fijo", libre);
    const i = meses.indexOf(S.mes);
    $("mes-ant").disabled = libre || i < 0 || i >= meses.length - 1;
    $("mes-sig").disabled = libre || i <= 0;

    const faltan = C().faltantes().length;
    const chip = $("filtro-sincat");
    chip.classList.toggle("hidden", faltan === 0 && S.filtro !== "sincat");
    chip.innerHTML = `Sin categoría${faltan ? ` <span class="filtro-n">${faltan}</span>` : ""}`;
    document.querySelectorAll("[data-tx-filter]").forEach(b => {
      const activo = b.dataset.txFilter === S.filtro;
      b.classList.toggle("active", activo);
      b.setAttribute("aria-pressed", String(activo));
    });

    const fcat = $("filtro-cat");
    fcat.classList.toggle("hidden", !S.cat);
    if (S.cat) fcat.innerHTML = `<span aria-hidden="true">${UI.iconoCategoria(S.cat, "egreso")}</span> ${esc(S.cat)} <span class="quitar" aria-hidden="true">✕</span><span class="sr-only">Quitar filtro</span>`;
  }

  // ---------- Totales ----------
  function pintarTotal(items) {
    const suma = (tipo) => items.filter(t => t.tipo === tipo).reduce((a, t) => a + Number(t.monto), 0);
    const ing = suma("ingreso"), egr = suma("egreso");
    const n = `${items.length} movimiento${items.length === 1 ? "" : "s"}`;
    const el = $("mov-total");
    if (S.filtro === "sincat") {
      el.innerHTML = items.length
        ? `<p class="mov-ayuda"><strong>${items.length} sin categoría</strong> (${UI.fmtLShort(egr)}). Toquen la que corresponda y sale de esta lista.</p>` : "";
      return;
    }
    if (ing > 0 && egr > 0) {
      const bal = ing - egr;
      el.innerHTML = `<div class="ms-cols">
        <span class="ms-col"><small>Ingresos</small><strong class="pos">${UI.fmtLShort(ing)}</strong></span>
        <span class="ms-col"><small>Egresos</small><strong>${UI.fmtLShort(egr)}</strong></span>
        <span class="ms-col"><small>Balance</small><strong class="${bal < 0 ? "neg" : "pos"}">${UI.fmtSigned(bal)}</strong></span>
      </div><p class="mov-cuenta">${n}</p>`;
    } else if (items.length) {
      el.innerHTML = `<div class="mov-uno"><span>${ing > 0 ? "Ingresos" : "Egresos"} · ${n}</span><strong class="${ing > 0 ? "pos" : ""}">${UI.fmtLShort(ing || egr)}</strong></div>`;
    } else el.innerHTML = "";
  }

  // ---------- Lista agrupada por día ----------
  function vacio() {
    if (S.texto) return `Nada coincide con «${esc(S.texto)}».`;
    if (S.filtro === "sincat") return "Todo tiene categoría ✓";
    if (S.filtro === "auto") return "En este período no entró nada desde los correos del banco.";
    return S.mes === "todo" ? "Aún no hay movimientos registrados." : `Sin movimientos en ${esc(etiquetaMes(S.mes).toLowerCase())}.`;
  }

  function pintarLista(items) {
    const lista = $("list-movimientos");
    if (items.length === 0) {
      lista.innerHTML = `<li class="empty">${vacio()}</li>`;
      return;
    }
    const neto = {};
    items.forEach(t => {
      const k = UI.fechaLocalISO(UI.txDate(t));
      neto[k] = (neto[k] || 0) + (t.tipo === "ingreso" ? 1 : -1) * Number(t.monto);
    });
    const frag = document.createDocumentFragment();
    let dia = null, ul = null;
    items.slice(0, S.limite).forEach(t => {
      const f = UI.txDate(t);
      const k = UI.fechaLocalISO(f);
      if (k !== dia) {
        dia = k;
        const li = document.createElement("li");
        li.className = "dia";
        li.innerHTML = `<div class="day-head"><div class="day-fila"><span>${esc(UI.fmtDia(f))}</span><span class="day-total${neto[k] > 0 ? " pos" : ""}">${esc(UI.fmtSigned(neto[k]))}</span></div></div><ul class="dia-items"></ul>`;
        ul = li.querySelector("ul");
        frag.appendChild(li);
      }
      ul.appendChild(item(t, { clasificar: S.filtro === "sincat" }));
    });
    if (items.length > S.limite) {
      const mas = document.createElement("li");
      mas.className = "mas";
      mas.innerHTML = `<button type="button" class="btn btn-outline btn-block">Ver ${Math.min(PASO, items.length - S.limite)} anteriores</button>`;
      mas.querySelector("button").addEventListener("click", () => { S.limite += PASO; render(); });
      frag.appendChild(mas);
    }
    lista.replaceChildren(frag);
  }

  function render() {
    if (UI.currentView !== "movimientos") return;     // se pinta al entrar a la sección
    if (S.seguirMes || !S.mes) S.mes = UI.mesISO();
    pintarBarra();
    const items = visibles();
    pintarTotal(items);
    pintarLista(items);
  }

  // Abrir la sección con filtros puestos (desde Inicio o Resumen)
  function abrir({ mes = null, filtro = "all", cat = null } = {}) {
    Object.assign(S, { mes, seguirMes: !mes, filtro, cat, texto: "", limite: PASO });
    $("mov-buscar").value = "";
    mostrarBuscador(false);
    UI.showView("movimientos");
  }

  function mostrarBuscador(si) {
    $("buscador").classList.toggle("hidden", !si);
    $("btn-buscar").setAttribute("aria-expanded", String(si));
    $("btn-buscar").classList.toggle("activo", si);
  }

  function elegirMes(v) {
    S.mes = v;
    S.seguirMes = v === UI.mesISO();
    S.limite = PASO;
    render();
    window.scrollTo({ top: 0 });
  }

  function init() {
    document.querySelectorAll("[data-tx-filter]").forEach(b => b.addEventListener("click", () => {
      S.filtro = b.dataset.txFilter;
      S.cat = null;
      S.limite = PASO;
      render();
      window.scrollTo({ top: 0 });
      b.scrollIntoView({ inline: "center", block: "nearest" });
    }));
    $("filtro-cat").addEventListener("click", () => { S.cat = null; S.limite = PASO; render(); });
    $("mes-select").addEventListener("change", (e) => elegirMes(e.target.value));
    const mover = (paso) => {
      const meses = mesesDisponibles();
      const j = meses.indexOf(S.mes) + paso;
      if (meses[j]) elegirMes(meses[j]);
    };
    $("mes-ant").addEventListener("click", () => mover(1));
    $("mes-sig").addEventListener("click", () => mover(-1));

    $("btn-buscar").addEventListener("click", () => {
      const abrirlo = $("buscador").classList.contains("hidden");
      mostrarBuscador(abrirlo);
      if (abrirlo) $("mov-buscar").focus();
      else if (S.texto) { $("mov-buscar").value = ""; S.texto = ""; render(); }
    });
    let espera = null;
    $("mov-buscar").addEventListener("input", (e) => {
      clearTimeout(espera);
      espera = setTimeout(() => { S.texto = e.target.value.trim(); S.limite = PASO; render(); }, 140);
    });
  }

  window.Movimientos = { init, render, abrir, item, titulo, descripcionPropia, estado: S };
})();
