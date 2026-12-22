/* =============================================================
   auto.js — Registro automático desde los correos de los bancos
   El trabajo pesado lo hace el Apps Script del Gmail de Héctor
   (Correos.gs, plantilla en docs/correos-automaticos.gs):
     · compras con tarjeta (BAC / Davivienda) → egreso directo
       (origen "correo"; categoría aprendida o sugerida por Claude)
     · a «pendientes» va solo lo que necesita una respuesta, y no suma
       hasta tenerla:
         - "transferencia": salió de una cuenta y el banco no dice a quién
         - "trabajo": compra con tarjeta que puede ser del trabajo
         - "repetido": se parece a algo que ya anotaron
   Aquí: la franja de Inicio y la hoja «Por confirmar», el estado en
   Ajustes y la detección de duplicados al anotar a mano.
   Lo que solo le falta la categoría NO pasa por aquí: ya está sumado y
   se ve en Movimientos → «Sin categoría».
   ============================================================= */

(function () {

  const DIA_MS = 86400000;
  const VENTANA_DUP_MS = 2 * DIA_MS;      // ± 2 días para considerar "el mismo gasto"
  const TOLERANCIA_L = 1.0;               // al anotar a mano se redondea (464.11 → 464)

  function esAuto(t) {
    return t?.origen === "correo";
  }

  function parecida(a, b) {
    return Math.abs(Number(a) - Number(b)) <= TOLERANCIA_L;
  }

  // Egresos que ya entraron solos (desde el correo) y se parecen al que se va
  // a anotar, del más cercano en fecha al más lejano
  function duplicados({ tipo, monto, moneda, fecha }) {
    if (tipo !== "egreso") return [];
    const f = fecha instanceof Date ? fecha.getTime() : Date.now();
    const lejos = t => Math.abs(UI.txDate(t).getTime() - f);
    return (window.Store.transacciones || []).filter(t => {
      if (!esAuto(t) || t.tipo !== "egreso") return false;
      const original = (t.moneda || "HNL") === (moneda || "HNL") ? Number(t.montoOriginal ?? t.monto) : NaN;
      return parecida(original, monto) && lejos(t) <= VENTANA_DUP_MS;
    }).sort((a, b) => lejos(a) - lejos(b));
  }

  // Pendiente del banco que podría ser lo que se está anotando a mano. No
  // se exige el mismo banco (a veces se anota en otro), por eso la app
  // PREGUNTA antes de enlazarlo: puede ser otro gasto del mismo monto.
  // Si hay varios, primero el del mismo banco y el más parecido.
  // descartados: los que ya dijeron que son otro gasto.
  function pendienteQueCoincide({ monto, moneda, fecha, cuenta, descartados = [] }) {
    const f = fecha instanceof Date ? fecha.getTime() : Date.now();
    const puntaje = p => [
      p.cuenta === cuenta ? 0 : 1,
      Math.abs(Number(p.montoOriginal ?? p.monto) - Number(monto)),
      Math.abs(UI.txDate(p).getTime() - f)
    ];
    return (window.Store.pendientes || []).filter(p => {
      if (descartados.includes(p.id)) return false;
      if ((p.moneda || "HNL") !== (moneda || "HNL")) return false;
      if (!parecida(p.montoOriginal ?? p.monto, monto)) return false;
      return Math.abs(UI.txDate(p).getTime() - f) <= VENTANA_DUP_MS;
    }).sort((a, b) => {
      const x = puntaje(a), y = puntaje(b);
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    })[0] || null;
  }

  function describirOrigen(t) {
    const partes = [];
    if (t.fuente) partes.push(t.fuente);
    if (t.tarjeta) partes.push(t.tarjeta);
    if (t.comercio) partes.push(t.comercio);
    if (t.buzon) partes.push("correo de " + t.buzon);
    return partes.join(" · ");
  }

  function montoPendiente(p) {
    return p.moneda === "USD"
      ? "$" + Number(p.montoOriginal).toFixed(2)
      : UI.fmtL(p.montoOriginal ?? p.monto);
  }

  // ---------- ¿Por qué espera una respuesta? ----------
  // "compra": se parecía a uno anotado a mano, pero ese ya no está o ya quedó
  // con otro aviso del banco. Ya no hay con qué enlazarla: ¿es otro gasto?
  function motivo(p) {
    if (p.posibleDuplicadoDe) {
      if (window.Store.anotadoDe(p)) return "repetido";
      return p.comercio || p.tarjeta ? "compra" : "transferencia";
    }
    if (p.motivo === "trabajo" || p.motivo === "transferencia") return p.motivo;
    return p.comercio || p.tarjeta ? "trabajo" : "transferencia";   // avisos de versiones anteriores
  }

  // ---------- Inicio: franja «por confirmar» ----------
  // Solo lo que espera una respuesta de ustedes.
  function renderBanner() {
    const el = document.getElementById("auto-banner");
    if (!el) return;
    const pend = window.Store.pendientes || [];
    el.classList.toggle("hidden", pend.length === 0);
    if (pend.length === 0) return;
    const n = { transferencia: 0, trabajo: 0, repetido: 0, compra: 0 };
    pend.forEach(p => { n[motivo(p)]++; });
    const partes = [];
    if (n.transferencia) partes.push(`${n.transferencia} transferencia${n.transferencia > 1 ? "s" : ""}`);
    if (n.trabajo) partes.push(n.trabajo > 1 ? `${n.trabajo} compras que pueden ser del trabajo` : "1 compra que puede ser del trabajo");
    if (n.compra) partes.push(`${n.compra} compra${n.compra > 1 ? "s" : ""}`);
    if (n.repetido) partes.push(n.repetido > 1 ? `${n.repetido} que quizá ya anotaron` : "1 que quizá ya anotaron");
    const ultima = partes.pop();
    el.querySelector(".ab-titulo").textContent = `${pend.length} por confirmar`;
    el.querySelector(".ab-texto").textContent = partes.length ? `${partes.join(", ")} y ${ultima}` : ultima;
  }

  // ---------- Hoja «Por confirmar» ----------
  function abrirPendientes() {
    renderPendientes();
    UI.openModal("modal-pendientes");
  }

  // «BAC ****2222 de Sonia» / «BAC · AMEX 2222 de Sonia» /
  // «Davivienda ****4444 · Banca movil» (Davivienda sí dice por dónde salió)
  function deDonde(p) {
    const detalle = String(p.detalle || "");
    const cuenta = (detalle.match(/\*{2,}\d{3,4}/) || [])[0] || "";
    const canal = (detalle.match(/\(([^)]+)\)\s*$/) || [])[1] || "";
    const tarjeta = String(p.tarjeta || "").replace(/^Davivienda\s+/i, "tarjeta ");
    const partes = [UI.bancoCorto(p.cuenta), cuenta || (tarjeta && "· " + tarjeta)].filter(Boolean).join(" ");
    return partes + (p.buzon ? " de " + p.buzon : "") +
      (canal && !/monto enviado/i.test(canal) ? " · " + UI.mayuscula(canal.trim().toLowerCase()) : "");
  }

  function cuando(p) {
    const f = UI.txDate(p);
    return `${UI.fmtDia(f)}, ${UI.fmtHora(f)}`;
  }

  // El banco no dice a quién se envió, pero si ese mismo monto ya salió de esa
  // misma cuenta y dijeron qué era, se ofrece repetir esa respuesta.
  function comoLaUltimaVez(p) {
    const desde = UI.txDate(p).getTime() - 120 * DIA_MS;
    return (window.Store.transacciones || []).find(t =>
      esAuto(t) && t.tipo === "egreso" && window.Categorias.valida(t.categoria) &&
      t.fuente === p.fuente && (t.detalle || "") === (p.detalle || "") &&
      (t.moneda || "HNL") === (p.moneda || "HNL") &&
      Math.abs(Number(t.montoOriginal ?? t.monto) - Number(p.montoOriginal ?? p.monto)) < 0.011 &&
      UI.txDate(t).getTime() >= desde) || null;
  }

  function boton(texto, accion, clase = "btn-outline") {
    return `<button type="button" class="btn btn-sm ${clase}" data-accion="${accion}">${texto}</button>`;
  }

  // Pregunta, datos y respuestas según el motivo
  function contenido(p) {
    const m = motivo(p);
    const esc = UI.escapeHtml;
    const nombre = p.comercio ? esc(UI.nombreComercio(p.comercio)) : "";
    if (m === "repetido") return {
      pregunta: "¿Ya lo habían anotado?", nombre,
      nota: p.pista ? esc(p.pista) : "",
      botones: boton("Sí, es el mismo", "mismo", "btn-primary") + boton("No, es otro gasto", "gasto")
    };
    const sug = window.Categorias.valida(p.categoriaSugerida) ? p.categoriaSugerida : "";
    if (m === "compra") {
      const sigue = (window.Store.transacciones || []).some(t => t.id === p.posibleDuplicadoDe);
      return {
        pregunta: "¿Es otro gasto de ustedes?", nombre,
        nota: sigue
          ? "Se parece a uno que ya anotaron, pero ese ya quedó con otro aviso del banco."
          : "Se parecía a uno que habían anotado y que ya no está en Movimientos.",
        botones: (sug
          ? boton(`Sí: ${esc(sug)}`, "rapido", "btn-primary ancho") + boton("Sí, otra categoría", "gasto")
          : boton("Sí, registrarlo", "gasto", "btn-primary")) + boton("No, descartarlo", "repetido")
      };
    }
    if (m === "trabajo") {
      return {
        pregunta: "¿Es de ustedes o del trabajo?", nombre,
        nota: p.pista ? esc(p.pista) : "",
        botones: (sug
          ? boton(`Es nuestro: ${esc(sug)}`, "rapido", "btn-primary ancho") + boton("Nuestro, otra categoría", "gasto")
          : boton("Es nuestro", "gasto", "btn-primary")) + boton("Del trabajo", "trabajo")
      };
    }
    const prev = comoLaUltimaVez(p);
    return {
      pregunta: "¿Fue un gasto de ustedes?", nombre: "Transferencia",
      nota: prev
        ? `El ${esc(UI.fmtShortDate(prev.fecha))} salió este mismo monto de esa cuenta y fue «${esc(prev.categoria)}».`
        : "El banco no dice a quién se le envió.",
      botones: (prev
        ? boton(`Sí: ${esc(prev.categoria)}, como la última vez`, "repetir", "btn-primary ancho") + boton("Sí, otra categoría", "gasto")
        : boton("Sí, es gasto nuestro", "gasto", "btn-primary ancho")) +
        boton("Traslado o pago de tarjeta", "traslado") + boton("Del trabajo", "trabajo", prev ? "btn-outline ancho" : "btn-outline")
    };
  }

  function renderPendientes() {
    const ul = document.getElementById("lista-pendientes");
    if (!ul) return;
    const items = window.Store.pendientes || [];
    if (items.length === 0) {
      ul.innerHTML = `<li class="empty">No hay nada por confirmar ✓</li>`;
      return;
    }
    ul.replaceChildren(...items.map(p => {
      const c = contenido(p);
      const li = document.createElement("li");
      li.className = "pend-item";
      li.dataset.id = p.id;
      li.innerHTML = `
        <p class="pend-pregunta">${c.pregunta}</p>
        <div class="pend-top">
          <span class="pend-nombre">${c.nombre}</span>
          <strong class="pend-monto">${UI.escapeHtml(montoPendiente(p))}</strong>
        </div>
        <p class="pend-meta">${UI.escapeHtml(deDonde(p))} · ${UI.escapeHtml(cuando(p))}</p>
        ${c.nota ? `<p class="pend-nota">${c.nota}</p>` : ""}
        <div class="pend-acciones">${c.botones}</div>`;
      li.querySelector(".pend-acciones").addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (b) responder(p, b.dataset.accion, li);
      });
      return li;
    }));
  }

  async function responder(p, accion, li) {
    if (accion === "gasto") {                       // elegir categoría y registrar
      UI.closeModal("modal-pendientes");
      window.App.abrirDesdePendiente(p);
      return;
    }
    // un segundo toque mientras se guarda no hace nada
    li.querySelectorAll("button").forEach(b => { b.disabled = true; });
    try {
      if (accion === "rapido" || accion === "repetir") {
        const prev = accion === "repetir" ? comoLaUltimaVez(p) : null;
        const categoria = prev ? prev.categoria : p.categoriaSugerida;
        await window.App.registrarPendiente(p, {
          categoria, descripcion: prev ? window.Movimientos.descripcionPropia(prev) : (p.comercio || "")
        });
        UI.toast(`Registrado en ${categoria} ✓`, "success");
      } else if (accion === "mismo") {
        const deshacer = await window.Store.enlazarPendiente(p);
        if (!deshacer) {                            // cambió en el otro teléfono
          renderPendientes();
          UI.toast("Ese movimiento ya no está disponible: respondan otra vez", "error");
          return;
        }
        UI.toast("Listo, no se cuenta dos veces", "success", { accion: { texto: "Deshacer", fn: deshacer } });
      } else {
        await descartar(p, accion);
      }
      if ((window.Store.pendientes || []).filter(x => x.id !== p.id).length === 0) UI.closeModal("modal-pendientes");
    } catch (e) {
      UI.toast("Error: " + e.message, "error");
      li.querySelectorAll("button").forEach(b => { b.disabled = false; });
    }
  }

  // No es un gasto de la familia: no se suma. Queda en la papelera por si acaso.
  const DESCARTES = {                                // motivo en la papelera, aviso
    trabajo: ["Del trabajo (no es gasto de la familia)", "Del trabajo: no se suma"],
    traslado: ["Traslado entre cuentas o pago de tarjeta", "Traslado: no se suma"],
    repetido: ["Ya estaba anotado", "Descartado: no se suma"]
  };
  async function descartar(p, accion) {
    const [porQue, aviso] = DESCARTES[accion];
    const aprende = accion === "trabajo" && !!p.comercio;
    const reglaAntes = window.Store.regla(p.comercio);
    await window.Store.aPapelera("pendientes", p, porQue);
    if (aprende) recordarAmbito(p.comercio, "trabajo");
    UI.toast(aviso, "success", {
      accion: { texto: "Deshacer", fn: async () => {
        await window.Store.recuperar({ ...p, _coleccion: "pendientes" });
        if (aprende) await window.Store.restaurarRegla(p.comercio, reglaAntes);
      } }
    });
  }

  function recordarAmbito(comercio, ambito) {
    window.Store.marcarAmbito(comercio, ambito).catch(e => console.warn("ámbito:", e));
  }

  // ---------- Ajustes: estado del registro automático ----------
  function renderEstadoAjustes() {
    const badge = document.getElementById("auto-estado");
    if (!badge) return;
    const est = window.Store.autoEstado;
    const ultima = est?.ultimaRevision?.toDate?.() || null;
    const activo = !!ultima && (Date.now() - ultima.getTime()) < 30 * 60000;
    const conError = !!est?.ultimoError;
    badge.textContent = !ultima ? "Sin activar" : conError ? "Con error" : activo ? "✓ Activo" : "Detenido";
    badge.className = "notif-badge " + (!ultima ? "off" : conError ? "err" : activo ? "ok" : "off");

    const ahora = new Date();
    const delMes = (window.Store.transacciones || []).filter(t => {
      if (!esAuto(t)) return false;
      const f = UI.txDate(t);
      return f.getFullYear() === ahora.getFullYear() && f.getMonth() === ahora.getMonth();
    });
    const set = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    set("auto-ultima", ultima ? `${UI.fmtDia(ultima)}, ${UI.fmtHora(ultima)}` : "—");
    set("auto-mes", `${delMes.length} (${UI.fmtL(delMes.reduce((a, t) => a + Number(t.monto || 0), 0))})`);
    set("auto-pend", String((window.Store.pendientes || []).length));
    const cierre = est?.cierreUltimo?.toDate?.() || null;
    set("auto-cierre", cierre ? `${UI.fmtDia(cierre)}: ${est.cierreResumen || "sin novedades"}` : "Esta noche");
    const errEl = document.getElementById("auto-error");
    if (errEl) {
      errEl.textContent = conError ? "Último error: " + est.ultimoError : "";
      errEl.classList.toggle("hidden", !conError);
    }
  }

  window.Auto = {
    esAuto, duplicados, pendienteQueCoincide, describirOrigen, montoPendiente, motivo,
    renderBanner, abrirPendientes, renderPendientes, recordarAmbito, renderEstadoAjustes
  };
})();
