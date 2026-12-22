/* =============================================================
   app.js — Bootstrap principal y wiring (v3.1)
   - Boot con onAuthStateChanged (la sesión restaura sin red)
   - Inicio: fotos de la familia, resumen del mes, captura rápida
     y últimos movimientos
   - Captura rápida unificada (persona: "hs"); la misma hoja sirve
     para editar un movimiento y para confirmar un pendiente del banco
   - Resumen: presupuesto, en qué se fue el dinero y gráficos
   - Dictado por voz (Web Speech API, es-HN)
   La lista vive en movimientos.js y las categorías en categorias.js.
   ============================================================= */

(function () {

  const TIPO_INGRESO = "ingreso";
  const TIPO_EGRESO = "egreso";
  const LS_CUENTA = "hs_last_cuenta";
  const LS_METODO = "hs_last_metodo";
  const LS_CAT_EGRESO = "hs_last_cat_egreso";
  const LS_CAT_INGRESO = "hs_last_cat_ingreso";

  // Catálogo fijo de bancos de Honduras — vive en el código para estar
  // disponible al instante (sin depender de Firestore) y es compartido:
  // un solo "BAC Credomatic" para ambos. "Efectivo" cubre lo que no
  // pasa por banco.
  const BANCOS = [
    "Efectivo",
    "BAC Credomatic",
    "BANADESA",
    "Banco Atlántida",
    "Banco Azteca",
    "Banco de Honduras",
    "Banco de los Trabajadores",
    "Banco de Occidente",
    "Banco Popular",
    "Banco Promerica",
    "Banhcafé",
    "Banpaís",
    "Banrural",
    "Davivienda",
    "Ficensa",
    "Ficohsa",
    "Lafise"
  ];

  let unsubscribe = null;
  let authBooted = false;
  // modo: "nuevo" | "editar" | "pendiente" (confirmar un débito leído del correo)
  const quick = {
    tipo: TIPO_EGRESO, cat: null, sinCatOk: false,
    modo: "nuevo", tx: null, pendiente: null,
    guardando: false,
    coincide: null,     // «¿Es el mismo movimiento?» → sí: id del pendiente
    distintos: []       // ids de los parecidos que dijeron que son OTRO gasto
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => UI.escapeHtml(s);
  function setText(id, txt) { const el = $(id); if (el) el.textContent = txt; }

  // ============ Boot ============
  document.addEventListener("DOMContentLoaded", () => {
    UI.initTheme();
    syncThemeMeta();
    initThemeControls();
    UI.initConfirm();
    UI.initAtras();
    registerServiceWorker();
    bindStaticUI();
    window.Categorias.init();
    window.Movimientos.init();
    medirHeader();
    initVoice();

    updateConnectionStatus();
    window.addEventListener("online", updateConnectionStatus);
    window.addEventListener("offline", updateConnectionStatus);

    // limpieza de flags de la v1 (ya no se usan)
    localStorage.removeItem("hs_authenticated");
    sessionStorage.removeItem("hs_authenticated");

    // Puerta de entrada: Firebase restaura la sesión guardada (offline OK)
    window.FBase.onAuthChange(async (user) => {
      $("splash").classList.add("hidden");
      if (user) {
        $("view-login").classList.remove("active");
        if (!authBooted) {
          authBooted = true;
          await onAuthed();
        }
      } else {
        authBooted = false;
        teardown();
        $("app").classList.add("hidden");
        $("view-login").classList.add("active");
      }
    });
  });

  // ============ Login ============
  $("form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = $("login-password").value;
    const remember = $("remember-device").checked;
    const errEl = $("login-error");
    errEl.classList.add("hidden");
    try {
      await window.FBase.signInShared(pw, remember);
      $("login-password").value = "";
      // onAuthChange se encarga del resto
    } catch (err) {
      errEl.textContent = err.message || "No se pudo iniciar sesión";
      errEl.classList.remove("hidden");
    }
  });

  $("toggle-pw").addEventListener("click", () => {
    const input = $("login-password");
    input.type = input.type === "password" ? "text" : "password";
  });

  // ============ Tras autenticarse ============
  async function onAuthed() {
    $("app").classList.remove("hidden");
    try {
      await window.Exchange.init();
      await window.Store.bootstrapIfEmpty();
    } catch (e) {
      console.warn("init:", e);
    }
    window.Store.startListeners();
    window.Notify.init().then(renderNotifAjustes).catch(() => {});
    window.Presupuesto.init().then(renderAll).catch(() => {});
    unsubscribe = window.Store.subscribe(renderAll);
    renderAll();
    UI.showView("inicio");
    // las fotos cargan después del primer render (no bloquean nada)
    setTimeout(() => window.Fondos.start(), 300);
  }

  function teardown() {
    window.Store.stopListeners();
    window.Fondos.stop();
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  }

  // ============ Render principal ============
  function renderAll() {
    renderChip();
    renderPresupuesto();
    renderInicio();
    window.Movimientos.render();
    renderNotifAjustes();
    renderTasaConfig();
    window.Auto.renderBanner();
    window.Auto.renderEstadoAjustes();
    // los gráficos solo se dibujan si Resumen está a la vista
    if (UI.currentView === "resumen") renderResumen();
    if (!$("modal-pendientes").classList.contains("hidden")) window.Auto.renderPendientes();
  }

  window.addEventListener("view:changed", (e) => {
    if (e.detail === "resumen") renderResumen();
    if (e.detail === "inicio") renderInicio();
    if (e.detail === "movimientos") window.Movimientos.render();
  });

  // Alto real del header: con la banda de presupuesto a la vista es más alto
  // y los días de la lista quedaban escondidos debajo.
  function medirHeader() {
    const h = document.querySelector(".app-header");
    if (!h || !("ResizeObserver" in window)) return;
    new ResizeObserver(() => {
      if (h.offsetHeight) document.documentElement.style.setProperty("--header-h", h.offsetHeight + "px");
    }).observe(h);
  }

  // ============ Chip de balance (mes + año) ============
  function totalesMes(fechaRef) {
    let ingresos = 0, egresos = 0;
    window.Store.transacciones.forEach(t => {
      const f = UI.txDate(t);
      if (f.getFullYear() !== fechaRef.getFullYear() || f.getMonth() !== fechaRef.getMonth()) return;
      if (t.tipo === TIPO_INGRESO) ingresos += Number(t.monto);
      else egresos += Number(t.monto);
    });
    return { ingresos, egresos, balance: ingresos - egresos };
  }

  function renderChip() {
    const now = new Date();
    let anio = 0;
    window.Store.transacciones.forEach(t => {
      const f = UI.txDate(t);
      if (f.getFullYear() !== now.getFullYear()) return;
      anio += (t.tipo === TIPO_INGRESO ? 1 : -1) * Number(t.monto);
    });
    const mes = totalesMes(now).balance;
    const mesEl = $("chip-mes");
    const mesLbl = now.toLocaleDateString("es-HN", { month: "short" }).replace(".", "");
    mesEl.textContent = `${mesLbl} ${UI.fmtSigned(mes)}`;
    mesEl.classList.toggle("pos", mes >= 0);
    mesEl.classList.toggle("neg", mes < 0);
    $("chip-anio").textContent = `${now.getFullYear()} ${UI.fmtSigned(anio)}`;
  }

  // ============ Banda de presupuesto (segunda fila del header) ============
  function renderPresupuesto() {
    const bar = $("budget-bar");
    if (!bar || !window.Presupuesto) return;
    const est = window.Presupuesto.estado();
    const visible = est.activo && est.restante <= est.maxUmbral;
    bar.classList.toggle("hidden", !visible);
    if (!visible) return;
    const cincoPct = est.presupuesto * 0.05;
    bar.classList.toggle("warn", est.restante > cincoPct);
    bar.classList.toggle("danger", est.restante <= cincoPct && est.restante >= 0);
    bar.classList.toggle("over", est.restante < 0);
    bar.textContent = est.restante < 0
      ? "Presupuesto excedido por " + UI.fmtLShort(-est.restante)
      : "Quedan " + UI.fmtLShort(est.restante) + " para gastar este mes";
  }

  // ============ Inicio ============
  function renderInicio() {
    const ahora = new Date();
    setText("hero-saludo", UI.saludo(ahora));
    setText("hero-fecha", ahora.toLocaleDateString("es-HN", { weekday: "long", day: "numeric", month: "long" }));

    const t = totalesMes(ahora);
    setText("ms-mes", ahora.toLocaleDateString("es-HN", { month: "long" }));
    setText("ms-ing", UI.fmtLShort(t.ingresos));
    setText("ms-egr", UI.fmtLShort(t.egresos));
    const bal = $("ms-bal");
    bal.textContent = UI.fmtSigned(t.balance);
    bal.classList.toggle("neg", t.balance < 0);
    bal.classList.toggle("pos", t.balance >= 0);

    // los 4 registrados más recientemente (no por fecha del gasto)
    const orden = (x) => x.creadoEn?.toMillis?.() ?? Date.now();
    const recientes = [...window.Store.transacciones].sort((a, b) => orden(b) - orden(a)).slice(0, 4);
    const ul = $("list-recientes");
    ul.innerHTML = "";
    if (recientes.length === 0) {
      ul.innerHTML = `<li class="empty">Aún no hay movimientos.</li>`;
    } else {
      recientes.forEach(tx => ul.appendChild(window.Movimientos.item(tx, { conFecha: true })));
    }
  }

  // ============ Resumen ============
  function renderResumen() {
    const period = UI.state.filters.period;
    const filtered = UI.filterByPeriod(window.Store.transacciones, period);
    const ingresos = filtered.filter(t => t.tipo === TIPO_INGRESO).reduce((a, t) => a + Number(t.monto), 0);
    const egresos = filtered.filter(t => t.tipo === TIPO_EGRESO).reduce((a, t) => a + Number(t.monto), 0);
    const balance = ingresos - egresos;

    // el balance manda: verde si sobró, rojo si se gastó de más
    $("kpi-principal").classList.toggle("neg", balance < 0);
    $("kpi-cash").textContent = (balance >= 0 ? "+" : "−") + UI.fmtL(Math.abs(balance));
    $("kpi-income").textContent = UI.fmtLShort(ingresos);
    $("kpi-expense").textContent = UI.fmtLShort(egresos);
    $("kpi-cash-sub").textContent = ingresos > 0
      ? (balance >= 0
        ? `Ahorraron el ${Math.round((balance / ingresos) * 100)} % de lo que entró`
        : `Se gastó ${Math.round((-balance / ingresos) * 100)} % más de lo que entró`)
      : "Sin ingresos en el período";

    renderMedidorPresupuesto(period);
    window.Charts.renderAll(filtered, window.Store.transacciones, abrirCategoria);
  }

  // Cuánto del presupuesto va gastado (solo tiene sentido en el mes en curso)
  function renderMedidorPresupuesto(period) {
    const caja = $("presu-card");
    const est = window.Presupuesto.estado();
    const visible = period === "month" && est.activo;
    caja.classList.toggle("hidden", !visible);
    if (!visible) return;
    const ahora = new Date();
    const pct = est.gastado / est.presupuesto * 100;
    const nivel = est.restante < 0 ? "over" : pct >= 80 ? "warn" : "ok";
    const dias = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0).getDate() - ahora.getDate() + 1;
    $("presu-titulo").textContent = `Presupuesto de ${ahora.toLocaleDateString("es-HN", { month: "long" })}`;
    $("presu-pct").textContent = `${Math.round(pct)} %`;
    const barra = $("presu-barra");
    barra.className = "medidor " + nivel;
    barra.setAttribute("aria-valuenow", String(Math.min(100, Math.round(pct))));
    barra.firstElementChild.style.width = Math.min(100, pct).toFixed(1) + "%";
    // si se pasaron, la rayita marca hasta dónde llegaba el presupuesto
    const marca = $("presu-marca");
    marca.classList.toggle("hidden", est.restante >= 0);
    if (est.restante < 0) marca.style.left = (est.presupuesto / est.gastado * 100).toFixed(1) + "%";
    $("presu-texto").textContent = est.restante < 0
      ? `Llevan ${UI.fmtLShort(est.gastado)} de ${UI.fmtLShort(est.presupuesto)}: ${UI.fmtLShort(-est.restante)} de más.`
      : `Llevan ${UI.fmtLShort(est.gastado)} de ${UI.fmtLShort(est.presupuesto)}. Quedan ${UI.fmtLShort(est.restante)}: ${UI.fmtLShort(est.restante / dias)} por día hasta fin de mes.`;
  }

  // Tocar una categoría en Resumen → sus movimientos, en el mismo período
  function abrirCategoria(cat) {
    if (cat === window.Categorias.SIN) { window.Movimientos.abrir({ filtro: "sincat" }); return; }
    const hoy = new Date();
    const mes = {
      month: null,
      prev: UI.mesISO(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)),
      year: String(hoy.getFullYear()),
      all: "todo"
    }[UI.state.filters.period];
    window.Movimientos.abrir({ filtro: "egreso", cat, mes });
  }

  $("filter-period").addEventListener("change", (e) => {
    UI.state.filters.period = e.target.value;
    renderResumen();
  });

  // ============ Captura rápida / edición / confirmar pendiente ============
  $("btn-quick-ingreso").addEventListener("click", () => openQuick(TIPO_INGRESO));
  $("btn-quick-egreso").addEventListener("click", () => openQuick(TIPO_EGRESO));

  function openQuick(tipo, opciones = {}) {
    const tx = opciones.tx || null;
    const pend = opciones.pendiente || null;
    Object.assign(quick, {
      tipo, sinCatOk: false, cat: null, tx, pendiente: pend,
      modo: tx ? "editar" : pend ? "pendiente" : "nuevo",
      guardando: false, coincide: null, distintos: []
    });

    $("form-quick").reset();
    $("q-tipo").value = tipo;
    const nombre = tipo === TIPO_INGRESO ? "ingreso" : "egreso";
    $("quick-title").textContent = quick.modo === "editar" ? `Editar ${nombre}`
      : quick.modo === "pendiente" ? "Confirmar egreso" : `Nuevo ${nombre}`;
    $("modal-quick").dataset.tipo = tipo;

    const base = tx || pend;
    const moneda = base?.moneda === "USD" ? "USD" : "HNL";
    $(moneda === "USD" ? "q-mon-usd" : "q-mon-hnl").checked = true;
    const m0 = base ? Number(base.montoOriginal ?? base.monto) : 0;
    $("q-monto").value = base ? (Number.isInteger(m0) ? String(m0) : m0.toFixed(2)) : "";
    $("q-fecha").value = base ? UI.fechaLocalISO(UI.txDate(base)) : UI.fechaLocalISO();
    // «Débito de la cuenta ****…» lo escribió el banco, no dice nada: se deja
    // vacía para que anoten a quién o para qué fue
    const esTransferencia = !!pend && !pend.comercio;
    $("q-descripcion").value = tx ? window.Movimientos.descripcionPropia(tx) : (pend?.comercio || "");
    $("q-descripcion").placeholder = esTransferencia ? "¿A quién o para qué fue? (opcional)" : "Opcional / detalle";

    // método por defecto: el último usado en este teléfono
    const metodo = tx ? tx.metodoPago
      : pend ? (pend.tarjeta ? "tarjeta_credito" : "transferencia")
      : localStorage.getItem(LS_METODO);
    if (metodo) $("q-metodo").value = metodo;

    populateQuickBancos(tx ? UI.bancoLabel(tx.cuenta) : pend ? pend.cuenta : null);
    buildChips(tx ? tx.categoria : pend ? (pend.categoriaSugerida || null) : null);
    updateConversionPreview();

    // de dónde vino (correo del banco)
    const origen = $("q-origen");
    if ((tx && window.Auto.esAuto(tx)) || pend) {
      const desc = window.Auto.describirOrigen(base) || "aviso del banco";
      origen.textContent = `⚡ Entró solo desde el correo: ${desc}`;
      origen.classList.remove("hidden");
    } else {
      origen.classList.add("hidden");
    }

    if (quick.modo === "editar" || esTransferencia) $("q-detalles").setAttribute("open", "");
    else $("q-detalles").removeAttribute("open");
    $("q-eliminar").classList.toggle("hidden", quick.modo !== "editar");
    // solo lo que entró solo del banco puede ser, por error, algo del trabajo
    $("q-trabajo").classList.toggle("hidden", !(tx && tipo === TIPO_EGRESO && window.Auto.esAuto(tx)));
    $("q-guardar").textContent = quick.modo === "editar" ? "Guardar cambios"
      : quick.modo === "pendiente" ? "Registrar egreso" : "Guardar";
    $("q-guardar").disabled = false;

    UI.openModal("modal-quick");
    if (quick.modo === "nuevo") setTimeout(() => $("q-monto").focus(), 120);
  }

  function populateQuickBancos(seleccion) {
    const sel = $("q-cuenta");
    const opciones = [...BANCOS];
    if (seleccion && !opciones.includes(seleccion)) opciones.push(seleccion);
    sel.innerHTML = opciones.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join("");
    const last = localStorage.getItem(LS_CUENTA);
    sel.value = seleccion || (BANCOS.includes(last) ? last : "Efectivo");
  }

  function buildChips(seleccion) {
    const cont = $("q-chips");
    const label = $("q-chips-label");
    cont.innerHTML = "";
    quick.cat = null;

    const addChip = (text, value, onSelect, conIcono) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.innerHTML = (conIcono ? `<span aria-hidden="true">${UI.iconoCategoria(value, quick.tipo)}</span> ` : "") + esc(text);
      b.dataset.value = value;
      b.addEventListener("click", () => {
        cont.querySelectorAll(".chip").forEach(c => c.classList.remove("active"));
        b.classList.add("active");
        onSelect(value);
      });
      cont.appendChild(b);
      return b;
    };

    if (quick.tipo === TIPO_INGRESO) {
      label.textContent = "Tipo de ingreso";
      const last = seleccion || localStorage.getItem(LS_CAT_INGRESO) || "Salario";
      const sal = addChip("Salario", "Salario", v => { quick.cat = v; }, true);
      const otr = addChip("Otros", "Otros", v => {
        quick.cat = v;
        // "Otros" pide una pequeña descripción de qué ingreso es
        $("q-detalles").setAttribute("open", "");
        $("q-descripcion").focus();
      }, true);
      const esOtros = last !== "Salario";
      (esOtros ? otr : sal).classList.add("active");
      quick.cat = esOtros ? (seleccion && seleccion !== "Salario" ? seleccion : "Otros") : "Salario";
    } else {
      label.textContent = "Categoría";
      const Cat = window.Categorias;
      const base = quick.tx || quick.pendiente;
      const elegida = Cat.valida(seleccion) ? seleccion
        : (quick.modo === "nuevo" ? localStorage.getItem(LS_CAT_EGRESO) : null);
      // sin categoría todavía: las más probables para ESE movimiento
      const top = base && !elegida ? Cat.sugerir(base, 6) : Cat.frecuentes(6);
      if (elegida && !top.includes(elegida)) top.unshift(elegida);
      top.forEach(cat => {
        const chip = addChip(cat, cat, v => { quick.cat = v; }, true);
        if (cat === elegida) { chip.classList.add("active"); quick.cat = cat; }
      });
      addChip("Otra…", "__otra", () => {
        // el chip no queda marcado hasta elegir una de la hoja
        marcarCategoria(quick.cat);
        Cat.elegir({ alElegir: marcarCategoria, sugeridas: base ? Cat.sugerir(base, 6) : null });
      });
    }
  }

  // Deja «cat» como la categoría elegida (agrega su chip si no estaba)
  function marcarCategoria(cat) {
    const cont = $("q-chips");
    if (!window.Categorias.valida(cat)) cat = null;
    quick.cat = cat;
    let chip = [...cont.children].find(c => c.dataset.value === cat);
    if (cat && !chip) {
      buildChips(cat);
      chip = [...cont.children].find(c => c.dataset.value === cat);
    }
    [...cont.children].forEach(c => c.classList.toggle("active", c === chip));
  }

  // Conversión en vivo
  function updateConversionPreview() {
    const monto = UI.parseMontoTexto($("q-monto").value);
    const moneda = document.querySelector("input[name='q-moneda']:checked")?.value || "HNL";
    $("q-simbolo").textContent = moneda === "USD" ? "$" : "L";
    const el = $("q-conversion");
    if (moneda === "USD" && monto > 0) {
      const tasa = window.Exchange.current.rate;
      el.textContent = `≈ ${UI.fmtL(monto * tasa)} (tasa: ${Number(tasa).toFixed(4)})`;
      el.classList.remove("hidden");
    } else {
      el.classList.add("hidden");
    }
  }
  $("q-monto").addEventListener("input", updateConversionPreview);
  document.querySelectorAll("input[name='q-moneda']").forEach(r => r.addEventListener("change", updateConversionPreview));

  $("form-quick").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (quick.guardando) return;            // doble toque en "Guardar" = un solo registro

    const tipo = $("q-tipo").value;
    const monto = UI.parseMontoTexto($("q-monto").value);
    const moneda = document.querySelector("input[name='q-moneda']:checked")?.value || "HNL";
    const descripcion = $("q-descripcion").value.trim();
    const metodoPago = $("q-metodo").value;
    const cuenta = $("q-cuenta").value;
    const fechaStr = $("q-fecha").value;

    if (!monto || monto <= 0) { UI.toast("Escribe el monto", "error"); return; }

    // Desde aquí un segundo toque ya no hace nada. (Antes la marca se ponía
    // después de esperar a guardar la categoría nueva, y en ese hueco un
    // doble toque registraba dos veces.)
    quick.guardando = true;
    $("q-guardar").disabled = true;
    const soltar = () => { quick.guardando = false; $("q-guardar").disabled = false; };

    let categoria = quick.cat;
    if (tipo === TIPO_EGRESO) {
      // Guardar sin categoría solo si lo dicen: antes quedaba «Sin categoría»
      // sin avisar y el movimiento seguía apareciendo por clasificar.
      if (!categoria && !quick.sinCatOk) {
        soltar();
        const base = quick.tx || quick.pendiente || { descripcion };
        window.Categorias.elegir({
          titulo: "¿En qué categoría va?",
          sugeridas: window.Categorias.sugerir(base, 6),
          alElegir: (cat) => { marcarCategoria(cat); $("form-quick").requestSubmit(); },
          alDejarSin: () => { quick.sinCatOk = true; $("form-quick").requestSubmit(); }
        });
        return;
      }
      categoria = categoria || "Sin categoría";
    } else {
      categoria = categoria || "Salario";
      if (categoria === "Otros" && !descripcion) {
        $("q-detalles").setAttribute("open", "");
        UI.toast("Describe de qué es el ingreso", "error");
        soltar();
        return;
      }
    }

    // Fecha: si no se tocó, se conserva la hora original (la de la compra
    // en los automáticos); si se cambió, mediodía del día elegido.
    const base = quick.tx || quick.pendiente;
    let fecha;
    if (base && fechaStr === UI.fechaLocalISO(UI.txDate(base))) fecha = UI.txDate(base);
    else fecha = fechaStr ? new Date(fechaStr + "T12:00:00") : new Date();

    // ¿Ya entró solo desde el correo? (evita anotar dos veces la misma compra)
    if (quick.modo === "nuevo") {
      const dups = window.Auto.duplicados({ tipo, monto, moneda, fecha })
        .filter(d => !quick.distintos.includes(d.id));
      if (dups.length) {
        soltar();
        const lista = dups.slice(0, 3)
          .map(d => `${window.Movimientos.titulo(d)}, ${UI.fmtL(d.monto)} el ${UI.fmtShortDate(d.fecha)}`).join("; ");
        UI.confirmModal(
          "¿Ya está registrado?",
          dups.length === 1
            ? `Este gasto parece haber entrado solo desde el correo del banco: ${lista}. ¿Registrarlo de todos modos?`
            : `Ya entraron solos ${dups.length} gastos parecidos: ${lista}. ¿Registrar este como uno más?`,
          () => { quick.distintos.push(...dups.map(d => d.id)); $("form-quick").requestSubmit(); },
          { okText: "Registrar igual", peligro: false }
        );
        return;
      }
    }

    // ¿Es un movimiento del banco que espera confirmación? Puede ser otro
    // gasto del mismo monto, o de otro banco: se pregunta antes de enlazarlo.
    let coincide = null;
    if (quick.modo === "nuevo" && tipo === TIPO_EGRESO) {
      coincide = window.Auto.pendienteQueCoincide({ monto, moneda, fecha, cuenta, descartados: quick.distintos });
      if (coincide && quick.coincide !== coincide.id) {
        soltar();
        const p = coincide;
        const donde = p.comercio ? ` en ${UI.nombreComercio(p.comercio)}` : "";
        UI.confirmModal(
          "¿Es el mismo movimiento?",
          `${UI.bancoLabel(p.cuenta)} avisó ${window.Auto.montoPendiente(p)}${donde} el ${UI.fmtShortDate(p.fecha)} y está por confirmar. ¿Es este mismo gasto?`,
          () => { quick.coincide = p.id; $("form-quick").requestSubmit(); },
          {
            okText: "Sí, es el mismo", cancelText: "No, es otro", peligro: false,
            onNo: () => { quick.distintos.push(p.id); $("form-quick").requestSubmit(); }
          }
        );
        return;
      }
    }

    try {
      const datos = { tipo, monto, moneda, categoria, descripcion, metodoPago, cuenta, fecha };
      if (quick.modo === "editar") {
        const tx = quick.tx;
        // las otras compras de ese comercio que también estaban sin categoría
        const iguales = window.Categorias.sinCategoria(tx) && window.Categorias.valida(categoria)
          ? window.Categorias.delMismoComercio(tx).filter(x => x.id !== tx.id) : [];
        await window.Store.updateTransaccion(tx.id, datos);
        if (iguales.length) await window.Store.categorizar(iguales.map(x => x.id), categoria);
        // aprender: la próxima compra en este comercio ya entra con esta categoría
        if (window.Auto.esAuto(tx) && tx.comercio && tipo === TIPO_EGRESO &&
            window.Categorias.valida(categoria) && categoria !== tx.categoria) {
          window.Store.guardarRegla(tx.comercio, categoria).catch(err => console.warn("regla:", err));
        }
        UI.closeModal("modal-quick");
        UI.toast("Cambios guardados" + (iguales.length
          ? ` también en ${iguales.length === 1 ? "la otra compra" : `las otras ${iguales.length} compras`} de ${UI.nombreComercio(tx.comercio)}` : "") +
          avisoSinSenal(), "success");
        return;
      }

      if (quick.pendiente) await registrarPendiente(quick.pendiente, datos);
      else await registrar(datos, { coincide, distintos: quick.distintos });

      // recordar preferencias de este teléfono
      if (quick.modo === "nuevo") {
        localStorage.setItem(LS_CUENTA, cuenta);
        localStorage.setItem(LS_METODO, metodoPago);
        if (tipo === TIPO_EGRESO && window.Categorias.valida(categoria)) localStorage.setItem(LS_CAT_EGRESO, categoria);
        if (tipo === TIPO_INGRESO) localStorage.setItem(LS_CAT_INGRESO, quick.cat || "Salario");
      }

      UI.closeModal("modal-quick");
      UI.toast(
        (tipo === TIPO_INGRESO ? "Ingreso registrado ✓" : "Egreso registrado ✓") +
        (coincide ? " · enlazado con el aviso del banco" : "") + avisoSinSenal(),
        "success"
      );
    } catch (err) {
      UI.toast("Error: " + err.message, "error");
    } finally {
      quick.guardando = false;
      quick.coincide = null;
      quick.distintos = [];
      $("q-guardar").disabled = false;
    }
  });

  function avisoSinSenal() {
    return navigator.onLine === false ? " en el teléfono; se sincroniza al volver la señal" : "";
  }

  // Guarda un movimiento nuevo y hace lo que sigue: aviso por correo si pasa
  // el umbral y alarmas del presupuesto (solo en el teléfono que lo crea).
  // pendiente: aviso del banco que se confirma · coincide: aviso que se enlaza
  // a lo anotado a mano. Los dos le pasan sus datos al movimiento, igual que
  // hace el script, para que ese correo no se use después contra otro gasto.
  // distintos: los parecidos que dijeron que son otro gasto (si no se guarda,
  // el cierre de la noche los volvía a tomar por duplicados y quitaba uno).
  async function registrar(datos, { pendiente = null, coincide = null, distintos = [] } = {}) {
    const aviso = pendiente || coincide;
    const extra = aviso ? {
      gmailId: aviso.gmailId, fuente: aviso.fuente, comercio: aviso.comercio,
      tarjeta: aviso.tarjeta, buzon: aviso.buzon, fechaAviso: aviso.fechaAviso,
      ...(pendiente ? { origen: "correo", detalle: aviso.detalle } : { vinculadoCorreo: true })
    } : {};
    const id = await window.Store.addTransaccion(
      { persona: "hs", ...datos, ...extra, ...(distintos.length ? { noEsElMismo: [...distintos] } : {}) },
      { borrarPendienteId: aviso?.id || null }
    );
    const montoHNL = datos.moneda === "USD" ? datos.monto * window.Exchange.current.rate : datos.monto;
    window.Notify.maybeSend({ ...datos, monto: montoHNL, montoOriginal: datos.monto });
    if (datos.tipo === TIPO_EGRESO) {
      window.Presupuesto.onEgresoCreado({
        id, montoHNL, fecha: datos.fecha, categoria: datos.categoria, cuenta: datos.cuenta
      });
    }
    return id;
  }

  // Confirmar un aviso del banco. Desde «Por confirmar» con un toque solo
  // llegan categoría y descripción; el resto sale del propio aviso.
  async function registrarPendiente(p, cambios) {
    const datos = {
      tipo: TIPO_EGRESO,
      monto: Number(p.montoOriginal ?? p.monto),
      moneda: p.moneda || "HNL",
      descripcion: p.comercio || "",
      metodoPago: p.tarjeta ? "tarjeta_credito" : "transferencia",
      cuenta: p.cuenta,
      fecha: UI.txDate(p),
      ...cambios
    };
    const id = await registrar(datos, { pendiente: p, distintos: p.posibleDuplicadoDe ? [p.posibleDuplicadoDe] : [] });
    if (p.comercio) {
      // «es nuestro»: la próxima compra ahí entra sola y con su categoría
      if (window.Auto.motivo(p) === "trabajo") window.Auto.recordarAmbito(p.comercio, "personal");
      if (window.Categorias.valida(datos.categoria)) {
        window.Store.guardarRegla(p.comercio, datos.categoria).catch(e => console.warn("regla:", e));
      }
    }
    return id;
  }

  // alDeshacer: lo que haya que revertir además de devolver el movimiento
  async function quitarMovimiento(tx, motivo, texto, alDeshacer) {
    try {
      const copia = await window.Store.deleteTransaccion(tx.id, motivo);
      UI.closeModal("modal-quick");
      if (!copia) return;
      UI.toast(texto, "success", { accion: { texto: "Deshacer", fn: async () => {
        await window.Store.recuperar({ ...copia, _coleccion: "transacciones" });
        await alDeshacer?.();
      } } });
    } catch (e) { UI.toast("Error: " + e.message, "error"); }
  }

  // Entró solo, pero era una compra del trabajo: deja de sumar
  $("q-trabajo").addEventListener("click", () => {
    const tx = quick.tx;
    if (!tx) return;
    const reglaAntes = window.Store.regla(tx.comercio);
    if (tx.comercio) window.Auto.recordarAmbito(tx.comercio, "trabajo");
    quitarMovimiento(tx, "Del trabajo (no es gasto de la familia)", "Del trabajo: ya no se suma",
      () => { if (tx.comercio) return window.Store.restaurarRegla(tx.comercio, reglaAntes); });
  });

  $("q-eliminar").addEventListener("click", () => {
    const tx = quick.tx;
    if (!tx) return;
    UI.confirmModal(
      "Eliminar movimiento",
      `¿Eliminar este ${tx.tipo} de ${UI.fmtL(tx.monto)}? Sale del historial y de los totales; queda en Ajustes → Papelera por si hay que recuperarlo.`,
      () => quitarMovimiento(tx, "Eliminado en la app", "Movimiento eliminado"),
      { okText: "Eliminar" }
    );
  });

  // Desde la hoja «Por confirmar», cuando hay que elegir la categoría
  function abrirDesdePendiente(p) {
    openQuick(TIPO_EGRESO, { pendiente: p });
  }

  // ============ Papelera (en Ajustes) ============
  async function renderPapelera() {
    const ul = $("lista-papelera");
    ul.innerHTML = `<li class="empty">Buscando…</li>`;
    let items;
    try { items = await window.Store.listarPapelera(); }
    catch (e) { ul.innerHTML = `<li class="empty">No se pudo leer: ${esc(e.message)}</li>`; return; }
    if (items.length === 0) { ul.innerHTML = `<li class="empty">Está vacía.</li>`; return; }
    ul.replaceChildren(...items.map(it => {
      const li = document.createElement("li");
      li.className = "pap-item";
      const nombre = it._coleccion === "pendientes" && !it.comercio ? "Transferencia" : window.Movimientos.titulo(it);
      li.innerHTML = `
        <div class="pap-datos">
          <strong>${esc(nombre)} · ${esc(UI.fmtL(it.monto))}</strong>
          <span>${esc(UI.bancoCorto(it.cuenta))} · ${esc(UI.fmtShortDate(it.fecha))}</span>
          <span>${esc(it._motivo || "Quitado")}</span>
        </div>
        <button type="button" class="btn btn-sm btn-outline">Recuperar</button>`;
      li.querySelector("button").addEventListener("click", async (e) => {
        e.target.disabled = true;
        try {
          await window.Store.recuperar(it, { dePapelera: true });
          li.remove();
          if (!ul.children.length) ul.innerHTML = `<li class="empty">Está vacía.</li>`;
          UI.toast(it._coleccion === "pendientes" ? "Volvió a «Por confirmar»" : "Volvió a Movimientos", "success");
        } catch (err) { e.target.disabled = false; UI.toast("Error: " + err.message, "error"); }
      });
      return li;
    }));
  }

  // ============ Dictado por voz ============
  function initVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micMonto = $("q-mic");
    const micDesc = $("q-mic-desc");
    if (!SR) {
      micMonto.classList.add("hidden");
      micDesc.classList.add("hidden");
      return;
    }
    let activo = null;

    function dictate(btn, onText) {
      if (activo) { try { activo.abort(); } catch (_) {} activo = null; return; }
      const rec = new SR();
      rec.lang = "es-HN";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      activo = rec;
      btn.classList.add("listening");
      rec.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        if (transcript) onText(transcript);
      };
      rec.onerror = (ev) => {
        if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
          UI.toast("Permiso de micrófono denegado", "error");
        } else if (ev.error !== "aborted" && ev.error !== "no-speech") {
          UI.toast("No se pudo escuchar, intenta de nuevo", "error");
        }
      };
      rec.onend = () => {
        btn.classList.remove("listening");
        activo = null;
      };
      try { rec.start(); } catch (_) { btn.classList.remove("listening"); activo = null; }
    }

    micMonto.addEventListener("click", () => dictate(micMonto, (texto) => {
      const t = texto.toLowerCase();
      // moneda dictada: "veinte dólares" → USD; "lempiras" → HNL
      if (/d[oó]lar|usd/.test(t)) {
        $("q-mon-usd").checked = true;
      } else if (/lempira/.test(t)) {
        $("q-mon-hnl").checked = true;
      }
      // el STT normaliza los números a dígitos ("mil quinientos" → 1,500)
      const m = t.match(/\d[\d.,]*/);
      const valor = m ? UI.parseMontoTexto(m[0]) : 0;
      if (valor > 0) {
        $("q-monto").value = String(valor);
        updateConversionPreview();
      } else {
        UI.toast(`No entendí el monto ("${texto}")`, "error");
      }
    }));

    micDesc.addEventListener("click", () => dictate(micDesc, (texto) => {
      const input = $("q-descripcion");
      input.value = (input.value + " " + texto).trim();
    }));
  }

  // ============ Notificaciones por correo (en Ajustes) ============
  function renderNotifAjustes() {
    const badge = $("notif-estado");
    if (!badge || !window.Notify) return;
    const est = window.Notify.estado();
    badge.textContent = est.configurado ? "✓ Activas" : "Sin configurar";
    badge.className = "notif-badge " + (est.configurado ? "ok" : "off");

    const umbral = $("notif-umbral");
    if (umbral && document.activeElement !== umbral) umbral.value = est.umbral;
    const url = $("notif-url");
    if (url && document.activeElement !== url) url.value = est.url || "";

    const presu = $("presu-mensual");
    if (presu && window.Presupuesto && document.activeElement !== presu) {
      presu.value = window.Presupuesto.mensual || "";
    }
  }

  $("btn-notif-save").addEventListener("click", async () => {
    const umbral = parseFloat($("notif-umbral").value);
    const url = $("notif-url").value.trim();
    const clave = $("notif-clave").value.trim();
    if (!umbral || umbral <= 0) { UI.toast("Umbral inválido", "error"); return; }
    if (url && !/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) {
      UI.toast("La URL debe ser la del script de Google (termina en /exec)", "error");
      return;
    }
    const presuRaw = $("presu-mensual").value.trim();
    const presu = presuRaw === "" ? 0 : parseFloat(presuRaw);
    if (isNaN(presu) || presu < 0) { UI.toast("Presupuesto inválido", "error"); return; }
    try {
      await window.Notify.saveConfig({ umbral, url, clave });
      await window.Presupuesto.saveConfig(presu);
      $("notif-clave").value = "";
      renderNotifAjustes();
      renderPresupuesto();
      UI.toast("Notificaciones guardadas ✓", "success");
    } catch (e) { UI.toast("Error: " + e.message, "error"); }
  });

  // ============ Tema ============
  function initThemeControls() {
    const mode = UI.getThemeMode();
    const radio = document.querySelector(`input[name='tema'][value='${mode}']`);
    if (radio) radio.checked = true;
    document.querySelectorAll("input[name='tema']").forEach(r => {
      r.addEventListener("change", () => UI.applyTheme(r.value));
    });
    window.addEventListener("theme:changed", () => {
      syncThemeMeta();
      // los charts leen los colores del CSS al renderizar
      if (!$("app").classList.contains("hidden") && UI.currentView === "resumen") renderResumen();
    });
  }

  function syncThemeMeta() {
    const meta = $("meta-theme");
    if (meta) meta.setAttribute("content", UI.isDarkNow() ? "#0b1310" : "#f4f6f3");
  }

  // ============ Contraseña ============
  $("form-password").addEventListener("submit", (e) => {
    e.preventDefault();
    const actual = $("pw-actual").value;
    const nueva = $("pw-nueva").value;
    const confirma = $("pw-confirma").value;
    if (nueva !== confirma) { UI.toast("La confirmación no coincide", "error"); return; }
    UI.confirmModal(
      "Cambiar contraseña",
      "El otro teléfono se desconectará dentro de ~1 hora y deberá entrar con la nueva contraseña. ¿Continuar?",
      async () => {
        try {
          await window.FBase.changePassword(actual, nueva);
          $("form-password").reset();
          UI.toast("Contraseña actualizada ✓", "success");
        } catch (err) {
          UI.toast(err.message, "error");
        }
      },
      { okText: "Cambiar", peligro: false }
    );
  });

  // ============ Configuración: tasa ============
  function renderTasaConfig() {
    const cur = window.Exchange.current;
    const input = $("tasa-input");
    if (document.activeElement !== input) input.value = Number(cur.rate).toFixed(4);
    $("tasa-fuente").textContent =
      cur.source === "api" ? "API automática" : cur.source === "manual" ? "Manual" : "Por defecto";
    $("tasa-fecha").textContent = cur.date ? UI.fmtDate(cur.date) : "—";
  }

  $("btn-tasa-api").addEventListener("click", async () => {
    const ok = await window.Exchange.refreshFromApi();
    if (ok) { renderTasaConfig(); UI.toast("Tasa actualizada desde API", "success"); }
    else { UI.toast("No se pudo obtener la tasa", "error"); }
  });

  $("btn-tasa-save").addEventListener("click", async () => {
    const rate = parseFloat($("tasa-input").value);
    if (!rate || rate <= 0) { UI.toast("Tasa inválida", "error"); return; }
    try {
      await window.Exchange.setManualRate(rate);
      renderTasaConfig();
      UI.toast("Tasa guardada", "success");
    } catch (e) { UI.toast("Error: " + e.message, "error"); }
  });

  // ============ Respaldo ============
  $("btn-export").addEventListener("click", async () => {
    const data = await window.Store.exportData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `finanzas-hs-${UI.fechaLocalISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    UI.toast("Respaldo exportado", "success");
  });

  $("file-import").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    UI.confirmModal(
      "Importar respaldo",
      "Esto reemplazará TODOS los datos actuales por los del archivo. ¿Continuar?",
      async () => {
        try {
          const data = JSON.parse(await file.text());
          await window.Store.importData(data);
          UI.toast("Respaldo importado", "success");
        } catch (err) {
          UI.toast("Error: " + err.message, "error");
        } finally {
          e.target.value = "";
        }
      },
      { okText: "Reemplazar todo", onCancel: () => { e.target.value = ""; } }
    );
  });

  $("btn-logout").addEventListener("click", () => {
    UI.confirmModal("Cerrar sesión", "¿Salir de la app en este dispositivo?", async () => {
      teardown();
      await window.FBase.signOutShared();
      // onAuthChange muestra el login
    }, { okText: "Salir" });
  });

  // ============ UI bindings ============
  function bindStaticUI() {
    document.querySelectorAll(".nav-btn").forEach(btn => {
      btn.addEventListener("click", () => UI.showView(btn.dataset.view));
    });
    // cada botón/fondo con data-close-modal cierra SOLO su propio modal
    document.querySelectorAll("[data-close-modal]").forEach(el => {
      el.addEventListener("click", () => {
        const modal = el.closest(".modal");
        if (modal) UI.closeModal(modal.id);
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const arriba = UI.modalDeArriba();
      if (arriba) UI.closeModal(arriba.id);
    });
    $("chip-balance").addEventListener("click", () => UI.showView("resumen"));
    $("mes-strip").addEventListener("click", () => UI.showView("resumen"));
    $("ver-todos").addEventListener("click", () => window.Movimientos.abrir());
    $("budget-bar").addEventListener("click", () => {
      UI.state.filters.period = "month";
      $("filter-period").value = "month";
      UI.showView("resumen");
    });
    $("auto-banner").addEventListener("click", () => window.Auto.abrirPendientes());
    $("btn-ver-pendientes").addEventListener("click", () => window.Auto.abrirPendientes());
    $("det-papelera").addEventListener("toggle", (e) => { if (e.target.open) renderPapelera(); });
  }

  function updateConnectionStatus() {
    const dot = $("connection-status");
    if (!dot) return;
    if (navigator.onLine) {
      dot.classList.add("online"); dot.classList.remove("offline");
      dot.title = "En línea";
    } else {
      dot.classList.add("offline"); dot.classList.remove("online");
      dot.title = "Sin conexión — los datos se sincronizarán cuando vuelva";
    }
  }

  // ============ Service worker + aviso de actualización ============
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    const sw = navigator.serviceWorker;
    const banner = $("update-banner");
    banner.addEventListener("click", () => location.reload());

    // La versión nueva toma el control en cuanto termina de bajar: se avisa ahí.
    // («updatefound» se perdía: el navegador la busca por su cuenta al abrir, a
    // veces antes de llegar a esta línea, y el aviso no salía.)
    const yaInstalada = !!sw.controller;     // la primera vez no es una actualización
    sw.addEventListener("controllerchange", () => {
      if (yaInstalada) banner.classList.remove("hidden");
    });

    window.addEventListener("load", () => {
      sw.register("sw.js").then(reg => {
        // iOS mantiene la PWA viva por días: buscar actualización al volver
        document.addEventListener("visibilitychange", () => {
          if (!document.hidden) reg.update().catch(() => {});
        });
      }).catch(err => console.warn("SW reg failed:", err));
    });
  }

  window.App = {
    abrirMovimiento: (t) => openQuick(t.tipo, { tx: t }),
    abrirDesdePendiente, registrarPendiente
  };
})();
