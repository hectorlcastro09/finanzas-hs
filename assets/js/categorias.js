/* =============================================================
   categorias.js — Todo lo de elegir categoría (v3.1)
   - faltantes(): egresos que siguen sin categoría (a mano o del banco)
   - sugerir(): las más probables para un movimiento, por lo que ya
     eligieron en ese comercio, por las palabras, por el mismo monto
     (transferencias) y por lo más usado con esa forma de pago
   - clasificar(): un toque. Si es una compra del banco, pone la misma
     categoría a las demás de ese comercio y la recuerda para la próxima
   - elegir(): hoja con todas las categorías, buscador y «crear nueva»
   ============================================================= */

(function () {

  const SIN = "Sin categoría";
  const $ = (id) => document.getElementById(id);
  const esc = (s) => UI.escapeHtml(s);

  function valida(c) {
    return !!c && c !== SIN;
  }

  function sinCategoria(t) {
    return t.tipo === "egreso" && !valida(t.categoria);
  }

  function faltantes() {
    return (window.Store.transacciones || []).filter(sinCategoria);
  }

  // ---------- Sugerencias ----------
  // Palabras del comercio o de la descripción → categoría. Solo se sugiere si
  // esa categoría existe en la lista de la familia.
  const PISTAS = [
    [/restaur|pizza|burger|cafe|coffee|pollo|kfc|denny|wendy|mcdonald|espresso|baleada|sushi|taco|comida|almuerzo|cena|desayuno/, "Restaurante"],
    [/super|mercado|colonia|paiz|walmart|maxi despensa|price ?smart|pulperia|despensa/, "Supermercado"],
    [/gasolin|combustible|texaco|shell|puma|\buno\b|diesel/, "Combustible"],
    [/farmacia|pharma|kielsa|siman|medicina/, "Farmacéutico"],
    [/netflix|spotify|amazon|amzn|google|apple|itunes|temu|shein|disney|openai|anthropic|claude|paypal|ebay|aliexpress|youtube/, "Online"],
    [/hospital|clinica|doctor|laborator|pediatr|consulta|vacuna/, "Gastos médicos"],
    [/ortodon|dental/, "Gastos ortodoncia"],
    [/colegio|escuela|kinder|guarderia|universidad|matricula|curso/, "Gastos educativos"],
    [/hotel|avianca|copa air|airbnb|booking|aerolinea|vuelo|viaje/, "Viajes"],
    [/dhl|fedex|cargo|encomienda|envio|flete|courier/, "Logística"],
    [/infantil|bebe|baby|juguet|panal|leche nido/, "Inversión bebé Elízabeth"],
    [/cumple|regalo|fiesta|globo|pinata|navidad/, "Celebraciones"],
    [/pastel|reposter|dulce|donut|helad/, "Pastelería y similares"],
    [/tienda|zapat|ropa|carrion|boutique|zara|comercial|variedades|hogar/, "Tiendas & departamentos"],
    [/\benee\b|\beeh\b|energia|electric|\bluz\b/, "Electricidad"],
    [/\bagua\b|aguas de|sanaa/, "Servicio de agua"],
    [/internet|cable|tigo|claro|\bwifi\b/, "Internet"],
    [/llanta|taller|repuesto|autolote|car ?wash|lavado/, "Mantenimiento vehículo"],
    [/barber|corte de pelo|peluquer/, "Barbería"],
    [/cine|cinema|metrocinema|cinemark/, "Cine"],
    [/libro|libreria/, "Libros"],
    [/limpieza|empleada|quincena/, "Trabajadora"]
  ];
  const VACIAS = new Set(["de", "del", "la", "las", "los", "el", "y", "e", "en", "a", "por", "con"]);

  function palabras(s) {
    return UI.norm(s).split(/[^a-z0-9]+/).filter(p => p.length > 1 && !VACIAS.has(p));
  }

  function clave(t) {
    return t.comercio ? window.Store.claveComercio(t.comercio) : "";
  }

  // Categorías ya usadas por comercio. Se calcula una vez por cada versión de
  // la lista (el arreglo cambia con cada actualización de Firestore).
  let indiceDe = null, indice = null;
  function usadasPorComercio() {
    const txs = window.Store.transacciones;
    if (indiceDe === txs) return indice;
    indice = new Map();
    txs.forEach(t => {
      if (t.tipo !== "egreso" || !valida(t.categoria)) return;
      const k = clave(t);
      if (!k) return;
      const o = indice.get(k) || {};
      o[t.categoria] = (o[t.categoria] || 0) + 1;
      indice.set(k, o);
    });
    indiceDe = txs;
    return indice;
  }

  // Las más usadas en los últimos 90 días (todas, o solo con una forma de pago)
  function masUsadas(metodo) {
    const desde = Date.now() - 90 * 86400000;
    const veces = {};
    (window.Store.transacciones || []).forEach(t => {
      if (t.tipo !== "egreso" || !valida(t.categoria)) return;
      if (metodo && t.metodoPago !== metodo) return;
      if (UI.txDate(t).getTime() < desde) return;
      veces[t.categoria] = (veces[t.categoria] || 0) + 1;
    });
    return Object.entries(veces).sort((a, b) => b[1] - a[1]).map(e => e[0]);
  }

  // Las más usadas; si faltan, se completa con la lista
  function frecuentes(n) {
    const top = masUsadas();
    for (const c of window.Store.categorias.map(x => x.nombre)) {
      if (top.length >= n) break;
      if (!top.includes(c) && c !== "Otros") top.push(c);
    }
    return top.slice(0, n);
  }

  function sugerir(t, n = 3) {
    const existe = new Map(window.Store.categorias.map(c => [UI.norm(c.nombre), c.nombre]));
    const out = [];
    const agregar = (c) => {
      const real = c && existe.get(UI.norm(c));
      if (real && valida(real) && !out.includes(real)) out.push(real);
    };
    // 1) lo que ya eligieron en ese mismo comercio
    const previas = usadasPorComercio().get(clave(t));
    if (previas) Object.entries(previas).sort((a, b) => b[1] - a[1]).forEach(e => agregar(e[0]));
    if (t.comercio) agregar(window.Store.regla(t.comercio)?.categoria);
    // 2) el nombre de la categoría aparece (casi) completo en el texto
    const texto = `${t.comercio || ""} ${t.descripcion || ""}`;
    const tengo = new Set(palabras(texto));
    window.Store.categorias
      .map(c => {
        const p = palabras(c.nombre);
        return { c: c.nombre, parte: p.length ? p.filter(x => tengo.has(x)).length / p.length : 0 };
      })
      .filter(x => x.parte >= 0.5)
      .sort((a, b) => b.parte - a.parte)
      .forEach(x => agregar(x.c));
    // 3) palabras conocidas
    const plano = UI.norm(texto);
    PISTAS.forEach(([re, c]) => { if (re.test(plano)) agregar(c); });
    // 4) una transferencia no dice a quién fue, pero los pagos se repiten: lo
    //    que fue otra vez ese mismo monto (de la más reciente a la más antigua)
    const metodo = t.metodoPago || (t.tarjeta ? "tarjeta_credito" : "transferencia");
    if (!clave(t)) {
      window.Store.transacciones.forEach(x => {
        if (x.id !== t.id && x.tipo === "egreso" && x.metodoPago === metodo &&
            Math.abs(Number(x.monto) - Number(t.monto)) < 0.011) agregar(x.categoria);
      });
    }
    // 5) lo que más pagan de esa forma y 6) lo que más usan
    masUsadas(metodo).forEach(agregar);
    frecuentes(n + 4).forEach(agregar);
    return out.slice(0, n);
  }

  // ---------- Clasificar con un toque ----------
  // Las otras compras sin categoría de ese mismo comercio (incluye a «t»)
  function delMismoComercio(t) {
    const k = clave(t);
    const iguales = k ? faltantes().filter(x => clave(x) === k) : [];
    return iguales.some(x => x.id === t.id) ? iguales : [t, ...iguales];
  }

  async function clasificar(t, categoria) {
    const grupo = delMismoComercio(t);
    const antes = grupo.map(x => ({ id: x.id, categoria: x.categoria || null }));
    const reglaAntes = window.Store.regla(t.comercio);
    try {
      await window.Store.categorizar(grupo.map(x => x.id), categoria);
      if (t.comercio) window.Store.guardarRegla(t.comercio, categoria).catch(e => console.warn("regla:", e));
    } catch (e) {
      UI.toast("Error: " + e.message, "error");
      return;
    }
    const nombre = t.comercio ? UI.nombreComercio(t.comercio) : (t.descripcion || UI.fmtL(t.monto));
    UI.toast(
      grupo.length > 1 ? `${grupo.length} compras de ${nombre} → ${categoria}` : `${nombre} → ${categoria}`,
      "success",
      { accion: { texto: "Deshacer", fn: async () => {
        // todas estaban igual: sin categoría
        await window.Store.categorizar(antes.map(x => x.id), antes[0].categoria);
        if (t.comercio) await window.Store.restaurarRegla(t.comercio, reglaAntes);
      } } }
    );
  }

  // ---------- Hoja «Elegir categoría» ----------
  let alElegir = null;
  let alDejarSin = null;

  function elegir(opts) {
    alElegir = opts.alElegir;
    alDejarSin = opts.alDejarSin || null;
    $("cat-titulo").textContent = opts.titulo || "Elegir categoría";
    const sub = $("cat-subtitulo");
    sub.textContent = opts.subtitulo || "";
    sub.classList.toggle("hidden", !opts.subtitulo);
    $("cat-dejar-sin").classList.toggle("hidden", !alDejarSin);
    $("cat-buscar").value = "";
    pintarOpciones(opts.sugeridas);
    UI.openModal("modal-categorias");
    $("cat-lista").scrollTop = 0;
  }

  function opcion(nombre) {
    return `<button type="button" class="cat-opcion" data-cat="${esc(nombre)}"><span aria-hidden="true">${UI.iconoCategoria(nombre, "egreso")}</span>${esc(nombre)}</button>`;
  }

  let sugeridasActuales = [];
  function pintarOpciones(sugeridas) {
    if (sugeridas) sugeridasActuales = sugeridas;
    const lista = $("cat-lista");
    const q = $("cat-buscar").value.trim();
    const todas = window.Store.categorias.map(c => c.nombre).filter(valida)
      .sort((a, b) => a.localeCompare(b, "es"));
    let html = "";
    if (q) {
      const n = UI.norm(q);
      const halladas = todas.filter(c => UI.norm(c).includes(n))
        .sort((a, b) => UI.norm(b).startsWith(n) - UI.norm(a).startsWith(n));
      if (halladas.length) html += `<div class="cat-grid">${halladas.map(opcion).join("")}</div>`;
      if (n === UI.norm(SIN)) {
        html += `<p class="cat-nota">«${SIN}» no es una categoría: es lo que queda cuando no eligen ninguna.</p>`;
      } else if (!todas.some(c => UI.norm(c) === n)) {
        html += `<button type="button" class="cat-opcion cat-crear" data-nueva="${esc(q)}">＋ Crear «${esc(q)}»</button>`;
      }
    } else {
      const arriba = sugeridasActuales.length ? sugeridasActuales : frecuentes(6);
      html += `<h4>${sugeridasActuales.length ? "Sugeridas" : "Las más usadas"}</h4><div class="cat-grid">${arriba.map(opcion).join("")}</div>`;
      const grupos = new Map();
      window.Store.categorias.forEach(c => {
        if (!valida(c.nombre) || arriba.includes(c.nombre)) return;
        const g = c.grupo || "Otros";
        if (!grupos.has(g)) grupos.set(g, []);
        grupos.get(g).push(c.nombre);
      });
      grupos.forEach((cats, g) => {
        cats.sort((a, b) => a.localeCompare(b, "es"));
        html += `<h4>${esc(g)}</h4><div class="cat-grid">${cats.map(opcion).join("")}</div>`;
      });
    }
    lista.innerHTML = html;
  }

  function terminar(nombre) {
    const fn = alElegir;
    alElegir = null;
    UI.closeModal("modal-categorias");
    if (fn) fn(nombre);
  }

  function init() {
    $("cat-buscar").addEventListener("input", () => pintarOpciones());
    // Enter = la primera de la lista (o crear, si no hay ninguna)
    $("cat-buscar").addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if ($("cat-buscar").value.trim()) $("cat-lista").querySelector(".cat-opcion")?.click();
    });
    $("cat-lista").addEventListener("click", (e) => {
      const b = e.target.closest(".cat-opcion");
      if (!b) return;
      if (b.dataset.nueva) {
        const nueva = UI.mayuscula(b.dataset.nueva.trim());
        // sin esperar al servidor: sin conexión esa promesa no termina
        window.Store.addCategoria(nueva, "Otros").catch(err => console.warn("categoría:", err));
        terminar(nueva);
      } else {
        terminar(b.dataset.cat);
      }
    });
    $("cat-dejar-sin").addEventListener("click", () => {
      const fn = alDejarSin;
      alDejarSin = null;
      UI.closeModal("modal-categorias");
      if (fn) fn();
    });
  }

  window.Categorias = {
    SIN, valida, sinCategoria, faltantes, frecuentes, sugerir, delMismoComercio, clasificar, elegir, init
  };
})();
