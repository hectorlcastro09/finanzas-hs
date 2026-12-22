/* =====================================================================
   Correos.gs — Registro automático desde los avisos de los bancos
   (Finanzas H&S · vive en el MISMO proyecto de Apps Script que las
   notificaciones y el reporte mensual)

   Cada 5 minutos (trigger de tiempo) revisa el Gmail de Héctor:
     · Compras con tarjeta → EGRESO directo en la app:
         - BAC:        notificacion_hn@baccredomatic.com
                       «BAC Credomatic Informa» (solo Estado = Aprobada)
         - Davivienda: honduras.alertastarjetas@davivienda.com.hn
                       «Notificación de transacción»
       Categoría: 1) regla aprendida para ese comercio (las que ustedes
       corrigen en la app), 2) si no hay, la sugiere Claude (créditos de
       API, ~US$ 0.005 por comercio nuevo; se recuerda), 3) si no hay
       llave o no está seguro: «Sin categoría» (ya suma; en la app se ve
       en Movimientos → «Sin categoría»).
     · A «pendientes» («Por confirmar» en la app; NO suman hasta que
       respondan) va SOLO lo que necesita una respuesta, con su «motivo»:
         - "transferencia": débitos de cuenta. El banco no dice a quién, y
           pueden ser traslados entre sus cuentas o pagos de tarjeta;
         - "trabajo": compra con tarjeta con una señal concreta de que pudo
           ser del trabajo (lo dice Claude, o ustedes la vez pasada). Si
           responden «es nuestro», ese comercio ya no vuelve a preguntar;
         - "repetido": se parece a algo que ya anotaron a mano.
       De dónde salen los débitos de cuenta:
         - BAC:        alerta@baccredomatic.com «Notificación Movimiento
                       Monetario» (Monto enviado)
         - Davivienda: notificaciones.banco@davivienda.com.hn «Débito a
                       Cuenta»
   Sin duplicados:
     · cada correo se procesa una sola vez (ids en Script Properties) y
       el documento se crea con id «auto_<idCorreo>» (crear dos veces
       el mismo da 409 y no pasa nada);
     · si ya anotaron ese gasto a mano (mismo monto exacto y mismo banco,
       ±2 días), NO se crea otro: se enlaza el correo al registro existente
       y se aprende la categoría que le pusieron para ese comercio;
     · si se PARECE a algo anotado (monto con ±L 1 de diferencia u otro
       banco), no se suma solo: queda «por confirmar» con la pista
       «parece que ya lo anotaron» (mejor preguntar que contar doble);
     · si en la app responden que son dos gastos distintos («No, es otro
       gasto» o «Registrar igual»), el cierre de la noche lo respeta
       (campo «noEsElMismo» con el id del otro);
     · si el MISMO cargo llega en dos correos (el banco repite el aviso, o
       llega directo y también reenviado), se registra una sola vez: mismo
       banco, tarjeta, comercio, monto y hora exacta del aviso. Vale también
       si a ese cargo ya le dijeron que no en la app (está en la papelera).
   Avisos del correo de Sonia (u otro buzón de la familia):
     · en el Gmail de ella, un filtro reenvía SOLO los avisos de BAC al
       Gmail de Héctor (el reenvío automático de Gmail conserva el
       remitente del banco). Entran por las mismas fuentes y con las
       mismas reglas; cada movimiento guarda de qué buzón vino («buzon»).
   Además, igual que si lo anotaran en el teléfono:
     · aviso por correo a ambos si supera el umbral de la app;
     · alarmas del presupuesto mensual (20 %, 10 %, 5 %… una vez por mes).

   Requisitos del proyecto:
     · Servicio avanzado «Gmail API» agregado (identificador «Gmail»).
     · appsscript.json con los scopes de abajo (gmail.readonly = solo
       lectura del correo; nunca envía ni borra desde Gmail).
     · Llave del API de Claude (opcional) en Propiedades del script:
       ANTHROPIC_API_KEY. Nunca en el código ni en el repositorio.

   Utilidades (ejecutar desde el editor):
     1) probarLecturaCorreos()    → lee los últimos avisos de cada banco y
                                    muestra en el registro lo que entendió.
                                    NO escribe nada.
     2) probarClasificador()      → pregunta a Claude por 6 comercios de
                                    ejemplo (necesita la llave). NO escribe.
     3) activarRegistroAutomatico() → instala el trigger cada 5 min y
                                    toma como inicio AHORA (no importa
                                    correos viejos).
     4) importarDesde("2026-11-01") → mueve el inicio a esa fecha para
                                    recuperar avisos recientes (máx. 10
                                    días); lo ya anotado a mano se enlaza.
        recuperarDesdeInicioDeMes() → lo mismo desde el día 1 del mes en
                                    curso (sirve con el botón Ejecutar).
     5) desactivarRegistroAutomatico() → quita el trigger.
     6) clasificarSinCategoria()  → con la llave ya puesta, le pide a Claude
                                    la categoría de las compras automáticas
                                    que quedaron «Sin categoría».
     7) cierreDiario()            → corre sola cada noche (11 p. m.): quita
                                    duplicados seguros (doble toque; lo anotado
                                    a mano que repite un cargo que ya entró
                                    solo) y avisa los dudosos. Lo borrado va a
                                    la colección «papelera» (recuperable).
                                    También avisa si Gmail mandó a Spam algún
                                    aviso del banco (desde ahí no se registra);
                                    solo de los que Gmail comprobó que son del
                                    banco: a una imitación no se le hace caso.
     8) probarAvisosReenviados()  → dice si están llegando los avisos
                                    reenviados desde el correo de Sonia, si
                                    alguno cayó en Spam y qué se entendió de
                                    cada uno. NO escribe nada.
     9) probarLlave()             → para después de renovar la llave de
                                    Claude: dice si la que está puesta sirve.
                                    No gasta crédito y NO escribe nada.
   ===================================================================== */

const COR_PROYECTO = "flujo-matrimonial";
const COR_BASE = "https://firestore.googleapis.com/v1/projects/" + COR_PROYECTO +
  "/databases/(default)/documents/hogar/principal";
const COR_TZ = "America/Tegucigalpa";               // UTC-6 fijo, sin horario de verano
const COR_DESTINOS = "hectorlcastro09@gmail.com, soniag.chinchilla@gmail.com";
const COR_CORREO_ERRORES = "hectorlcastro09@gmail.com";
// Otros buzones de la familia cuyos avisos del banco llegan REENVIADOS al Gmail
// de Héctor por un filtro de Gmail. No cambia qué se lee: solo se anota de
// quién es el aviso (campo «buzon») y lo usa probarAvisosReenviados().
const COR_BUZONES = [
  { correo: "soniag.chinchilla@gmail.com", nombre: "Sonia" }
];
const COR_REMITENTE = "Finanzas H&S";
const COR_MODELO = "claude-opus-5-5";
const COR_VENTANA_DIAS = 10;                       // solo se miran avisos de los últimos 10 días
const COR_DUP_MS = 2 * 86400000;                   // ± 2 días = "el mismo gasto"
const COR_TOLERANCIA_L = 1.0;                      // redondeos al anotar a mano (464.11 → 464)
const COR_FRESCO_MS = 6 * 3600000;                 // solo se avisa por correo lo de las últimas 6 h
const COR_SIN_COMERCIO = "Compra con tarjeta";      // lo que se anota si el aviso no dice dónde fue:
const COR_CLAVE_SIN_COMERCIO = "COMPRA_CON_TARJETA"; // no es un lugar, y no se aprende nada de él
const COR_CIERRE_DIAS = 10;                        // el cierre diario revisa los últimos 10 días
const COR_DOBLE_TOQUE_MS = 120000;                 // mismos datos con ≤ 2 min de diferencia = doble registro
const COR_MAX_IDS = 400;                           // ids procesados que se recuerdan
const COR_TIEMPO_MAX_MS = 4 * 60000;               // Apps Script corta a los 6 min: parar antes y seguir en la próxima corrida
const COR_PROP_DESDE = "corDesde";                 // epoch ms: desde cuándo se leen avisos
const COR_PROP_IDS = "corProcesados";              // JSON [ids de Gmail ya procesados]
const COR_PROP_AVISO_ERROR = "corUltimoAvisoError"; // "yyyy-MM-dd": 1 correo de error por día
const COR_PROP_ESTADO = "corUltimoEstado";         // epoch ms de la última escritura de config/auto
const COR_MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio",
  "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const COR_ESCALERA_PCT = [20, 10, 5, 4, 3, 2, 1];
const COR_PRESUPUESTO_DEFAULT = 100000;
const COR_UMBRAL_DEFAULT = 1000;

const COR_FUENTES = [
  { id: "bac-tarjeta", nombre: "BAC tarjeta", banco: "BAC Credomatic", tipo: "tarjeta",
    remitente: "notificacion_hn@baccredomatic.com",
    q: 'from:notificacion_hn@baccredomatic.com subject:"BAC Credomatic Informa"' },
  { id: "davi-tarjeta", nombre: "Davivienda tarjeta", banco: "Davivienda", tipo: "tarjeta",
    remitente: "honduras.alertastarjetas@davivienda.com.hn",
    q: 'from:honduras.alertastarjetas@davivienda.com.hn subject:"Notificación de transacción"' },
  { id: "bac-cuenta", nombre: "BAC cuenta", banco: "BAC Credomatic", tipo: "cuenta",
    remitente: "alerta@baccredomatic.com",
    q: 'from:alerta@baccredomatic.com subject:"Notificación Movimiento Monetario"' },
  { id: "davi-cuenta", nombre: "Davivienda cuenta", banco: "Davivienda", tipo: "cuenta",
    remitente: "notificaciones.banco@davivienda.com.hn",
    q: 'from:notificaciones.banco@davivienda.com.hn subject:"Débito a Cuenta"' }
];

/* ------------------------------------------------------------------ */
/* Función principal (la apunta el trigger de cada 5 minutos)          */
/* ------------------------------------------------------------------ */

function revisarCorreos() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return;                 // otra corrida en curso
  const inicio = Date.now();
  const props = PropertiesService.getScriptProperties();
  const desde = Number(props.getProperty(COR_PROP_DESDE)) || 0;
  if (!desde) { lock.releaseLock(); return; }       // no activado
  const r = { nuevos: 0, pendientes: 0, enlazados: 0, ignorados: 0, repetidos: 0, errores: [], cortado: false };
  try {
    const hechos = corLeerIds_(props);
    const piso = Math.max(desde, Date.now() - COR_VENTANA_DIAS * 86400000);
    let ctx = null;                                 // config, reglas, etc.: solo si hay algo nuevo

    COR_FUENTES.forEach(function (f) {
      if (r.cortado) return;
      corListarMensajes_(f.q + " after:" + Math.floor(piso / 1000)).forEach(function (ref) {
        if (r.cortado || hechos.has(ref.id)) return;
        // cerca del límite de Apps Script (p. ej. al recuperar varios días):
        // lo que falte sigue en la próxima corrida, sin perder lo hecho
        if (Date.now() - inicio > COR_TIEMPO_MAX_MS) { r.cortado = true; return; }
        let msg;
        try { msg = corLeerMensaje_(ref.id); }
        catch (err) { r.errores.push(f.nombre + ": no se pudo leer el correo (" + err + ")"); return; }
        if (msg.fecha.getTime() < desde) return;    // anterior a la activación: no se toca
        if (msg.de.indexOf(f.remitente) < 0) { hechos.add(ref.id); r.ignorados++; return; }
        try {
          const mov = corInterpretar_(f, msg);
          if (!mov) { hechos.add(ref.id); r.ignorados++; return; }   // rechazada, crédito, retención…
          ctx = ctx || corContexto_();
          const res = corRegistrar_(f, mov, msg, ctx, r.errores);
          r[res] = (r[res] || 0) + 1;
          hechos.add(ref.id);
          corGuardarIds_(props, hechos);            // ya escribió en Firestore: anotarlo enseguida
        } catch (err) {
          if (err && err.formato) {                 // el banco cambió el formato: avisar y no reintentar
            hechos.add(ref.id);
            r.errores.push(f.nombre + " (" + Utilities.formatDate(msg.fecha, COR_TZ, "dd/MM HH:mm") + "): " + err.message);
          } else {                                  // red / Firestore: se reintenta en la próxima corrida
            r.errores.push(f.nombre + ": " + (err && err.message ? err.message : err));
          }
        }
      });
    });
    corGuardarIds_(props, hechos);
  } catch (err) {
    r.errores.push(String(err && err.message ? err.message : err));
  } finally {
    try { corGuardarEstado_(r, props); } catch (_) { /* el estado es informativo */ }
    if (r.errores.length) corAvisarError_(props, r.errores);
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Gmail (servicio avanzado, solo lectura)                             */
/* ------------------------------------------------------------------ */

function corListarMensajes_(q) {
  const out = [];
  let token = null;
  do {
    const res = Gmail.Users.Messages.list("me", { q: q, maxResults: 100, pageToken: token || undefined });
    (res.messages || []).forEach(function (m) { out.push(m); });
    token = res.nextPageToken;
  } while (token && out.length < 300);
  return out.reverse();                             // del más viejo al más nuevo
}

function corLeerMensaje_(id) {
  const m = Gmail.Users.Messages.get("me", id, { format: "full" });
  const headers = {};
  ((m.payload && m.payload.headers) || []).forEach(function (h) { headers[h.name.toLowerCase()] = h.value; });
  const partes = { plain: [], html: [] };
  corRecorrerPartes_(m.payload, partes);
  const html = partes.html.join("\n");
  const texto = html ? corHtmlATexto_(html) : partes.plain.join("\n");
  return {
    id: id,
    fecha: new Date(Number(m.internalDate)),
    de: String(headers["from"] || "").toLowerCase(),
    asunto: String(headers["subject"] || ""),
    buzon: corBuzon_(headers),
    etiquetas: m.labelIds || [],
    texto: texto
  };
}

// ¿De qué buzón de la familia viene el aviso? "" = llegó directo al de Héctor.
// El reenvío automático de Gmail agrega «X-Forwarded-For: <origen> <destino>»
// y deja intacto el «To» original (el correo de quien recibió el aviso).
function corBuzon_(headers) {
  const pistas = (String(headers["x-forwarded-for"] || "") + " " + String(headers["to"] || "")).toLowerCase();
  for (let i = 0; i < COR_BUZONES.length; i++) {
    if (pistas.indexOf(COR_BUZONES[i].correo) >= 0) return COR_BUZONES[i].nombre;
  }
  return "";
}

function corRecorrerPartes_(p, acc) {
  if (!p) return;
  const tipo = String(p.mimeType || "").toLowerCase();
  if (p.body && p.body.data && (tipo === "text/plain" || tipo === "text/html")) {
    const ct = ((p.headers || []).filter(function (h) { return /^content-type$/i.test(h.name); })[0] || {}).value || "";
    const charset = ((ct.match(/charset="?([^";]+)"?/i) || [])[1] || "UTF-8").trim();
    const txt = corDecodificar_(p.body.data, charset);
    (tipo === "text/html" ? acc.html : acc.plain).push(txt);
  }
  (p.parts || []).forEach(function (h) { corRecorrerPartes_(h, acc); });
}

// El servicio avanzado entrega el cuerpo como bytes; por si llegara en
// base64url, también se decodifica.
function corDecodificar_(data, charset) {
  let bytes = data;
  if (typeof data === "string") {
    let s = data.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    bytes = Utilities.base64Decode(s);
  }
  try { return Utilities.newBlob(bytes).getDataAsString(charset); }
  catch (_) { return Utilities.newBlob(bytes).getDataAsString("UTF-8"); }
}

function corHtmlATexto_(html) {
  const ent = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
    aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", uuml: "ü",
    Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ", Uuml: "Ü" };
  return String(html)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|td|th|li|h\d|pre|table|center)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|[a-z]+);/gi, function (m, e) {
      if (e.charAt(0) === "#") return String.fromCharCode(Number(e.slice(1)));
      return ent.hasOwnProperty(e) ? ent[e] : m;
    })
    .replace(/[ \t\r ]+/g, " ")
    .split("\n").map(function (s) { return s.trim(); }).filter(Boolean).join("\n");
}

/* ------------------------------------------------------------------ */
/* Interpretación de cada aviso                                        */
/* ------------------------------------------------------------------ */

function corErrorFormato_(msg) {
  const e = new Error(msg);
  e.formato = true;
  return e;
}

// → { monto, moneda, fecha, comercio?, tarjeta?, detalle } o null si no es un gasto
function corInterpretar_(f, msg) {
  if (f.id === "bac-tarjeta") return corBacTarjeta_(msg);
  if (f.id === "davi-tarjeta") return corDaviTarjeta_(msg);
  if (f.id === "bac-cuenta") return corBacCuenta_(msg);
  if (f.id === "davi-cuenta") return corDaviCuenta_(msg);
  return null;
}

// "L 2220", "L 7902.04", "USD 12.99", "$ 5.00", "LPS 1,234.50"
function corMonto_(txt) {
  const m = String(txt || "").replace(/\s+/g, " ").trim()
    .match(/^(L|LPS|HNL|USD|US\$|\$)\.?\s*([\d,]+(?:\.\d{1,2})?)$/i);
  if (!m) return null;
  const valor = Number(m[2].replace(/,/g, ""));
  if (!(valor > 0)) return null;
  return { valor: valor, moneda: /^(USD|US\$|\$)$/i.test(m[1]) ? "USD" : "HNL" };
}

// Horario de BAC: "2026/11/01-15:05:24" (hora de Honduras)
function corFechaBac_(txt) {
  const m = String(txt || "").match(/(\d{4})\/(\d{2})\/(\d{2})-(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 6, +m[5], +(m[6] || 0)));
}

function corBacTarjeta_(msg) {
  const L = msg.texto.split("\n");
  const iMonto = L.indexOf("Monto");
  if (iMonto < 0) throw corErrorFormato_("aviso de tarjeta BAC sin el campo «Monto»");
  let iValor = -1;
  for (let i = iMonto + 1; i < Math.min(L.length, iMonto + 6); i++) {
    if (corMonto_(L[i])) { iValor = i; break; }
  }
  if (iValor < 0) throw corErrorFormato_("aviso de tarjeta BAC con monto ilegible");
  const monto = corMonto_(L[iValor]);
  const comercio = L.slice(iMonto + 1, iValor).join(" ").trim();
  const iEstado = L.indexOf("Estado");
  const estado = iEstado >= 0
    ? (L.slice(iEstado + 1, iEstado + 4).filter(function (s) {
        return /^(aprobad|rechazad|denegad|declinad|revers|anulad)/i.test(s);
      })[0] || "")
    : "";
  if (!/^aprobad/i.test(estado)) return null;       // solo compras aprobadas
  // En el correo de BAC es una tabla: primero los encabezados «Tipo de compra |
  // Estado» y después los valores «Tarjeta Presente | Aprobada». Por eso el tipo
  // va justo después de «Estado» (verificado con correos reales; NO es iTipo + 1).
  const iTipo = L.indexOf("Tipo de compra");
  const tipoCompra = iEstado >= 0 && iTipo >= 0 ? (L[iEstado + 1] || "") : "";
  const iHor = L.indexOf("Horario");
  const horario = iHor >= 0 ? corFechaBac_(L[iHor + 1]) : null;
  const fecha = horario || msg.fecha;
  const tarjeta = (msg.texto.match(/\b(MASTERCARD|VISA|AMEX|AMERICAN EXPRESS)\s+(\d{4})\b/i) || []);
  return {
    monto: monto.valor, moneda: monto.moneda, fecha: fecha,
    // el banco da la hora con segundos: sirve para reconocer el mismo aviso si llega repetido
    fechaExacta: !!horario && /\d{2}:\d{2}:\d{2}/.test(L[iHor + 1]),
    comercio: comercio || COR_SIN_COMERCIO,
    tarjeta: tarjeta[1] ? tarjeta[1].toUpperCase() + " " + tarjeta[2] : "",
    detalle: tipoCompra
  };
}

function corDaviTarjeta_(msg) {
  const t = msg.texto.replace(/\s+/g, " ");
  const m = t.match(/tarjeta Davivienda No\.?\s*(\d{4}) fue utilizada recientemente en (.+?)\s*,\s*por un monto de ([\d,]+(?:\.\d+)?)\s+(Lempiras?|D[oó]lares)/i);
  if (!m) throw corErrorFormato_("aviso de tarjeta Davivienda con formato desconocido");
  const crudo = m[2];
  if (/TEMPORARY HOLD|AUTHORIZATION HOLD|VERIFICACI[OÓ]N/i.test(crudo)) return null;  // retención de prueba, no es gasto
  const comercio = crudo
    .replace(/\s*\+?\d[\d\- ]{6,}\d/g, " ")     // teléfonos
    .replace(/\s+[A-Z]{2}\s*$/, "")             // país al final ("US", "HN")
    .replace(/\s+/g, " ").trim();
  return {
    monto: Number(m[3].replace(/,/g, "")),
    moneda: /^d/i.test(m[4]) ? "USD" : "HNL",
    fecha: msg.fecha,
    comercio: comercio || COR_SIN_COMERCIO,
    tarjeta: "Davivienda " + m[1],
    detalle: ""
  };
}

function corBacCuenta_(msg) {
  const t = msg.texto.replace(/\s+/g, " ");
  if (!/monto enviado/i.test(t)) return null;      // solo salidas de dinero
  const m = t.match(/por un monto de\s+([\d,]+\.\d{2})\s*(LPS|USD|US\$)/i);
  if (!m) throw corErrorFormato_("aviso de cuenta BAC con monto ilegible");
  const f = t.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+a las\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/i);
  const fecha = f ? new Date(Date.UTC(+f[3], +f[2] - 1, +f[1], +f[4] + 6, +f[5], +(f[6] || 0))) : msg.fecha;
  const cuenta = (t.match(/n[uú]mero\s+\*+(\d{3,4})/i) || [])[1] || "";
  return {
    monto: Number(m[1].replace(/,/g, "")), moneda: /^L/i.test(m[2]) ? "HNL" : "USD", fecha: fecha,
    fechaExacta: !!(f && f[6]),
    detalle: "Débito de la cuenta" + (cuenta ? " ****" + cuenta : "") + " (monto enviado)"
  };
}

function corDaviCuenta_(msg) {
  const t = msg.texto.replace(/\s+/g, " ");
  const m = t.match(/debito de su cuenta\s+(\d{3,4}),?\s*por un monto de\s+(L|\$|USD)?\s*([\d,]+\.\d{2}),?\s*transacci[oó]n realizada en\s+([A-Za-z ]+)/i);
  if (!m) throw corErrorFormato_("aviso de débito Davivienda con formato desconocido");
  return {
    monto: Number(m[3].replace(/,/g, "")), moneda: m[2] && /\$|USD/i.test(m[2]) ? "USD" : "HNL",
    fecha: msg.fecha,
    detalle: "Débito de la cuenta ****" + m[1] + " (" + m[4].trim() + ")"
  };
}

/* ------------------------------------------------------------------ */
/* Registro en Firestore                                                */
/* ------------------------------------------------------------------ */

// Datos que se leen una sola vez por corrida (y solo si hay algo nuevo)
function corContexto_() {
  const app = corLeerDoc_("/config/app") || {};
  const categorias = corListarColeccion_("/categorias").map(function (d) { return d.nombre; })
    .filter(function (n) { return n; });
  const reglas = {};
  corListarColeccion_("/reglas").forEach(function (d) {
    if (d.__id && d.__id !== COR_CLAVE_SIN_COMERCIO && (d.categoria || d.ambito)) {
      reglas[d.__id] = {
        categoria: d.categoria || "", origen: d.origen || "", comercio: d.comercio || "",
        // "personal" | "trabajo" (lo dijeron ustedes) | "duda" (lo dijo Claude)
        ambito: d.ambito || "", ambitoVia: d.ambitoVia || "", ambitoMotivo: d.ambitoMotivo || ""
      };
    }
  });
  const tasa = Number(app.tasaCambioActual) > 0 ? Number(app.tasaCambioActual) : 24.6;
  return {
    tasa: tasa,
    umbral: Number(app.notifUmbral) > 0 ? Number(app.notifUmbral) : COR_UMBRAL_DEFAULT,
    avisosActivos: !!(app.notifUrl && app.notifSecret),
    presupuesto: app.presupuestoMensual === undefined || app.presupuestoMensual === null
      ? COR_PRESUPUESTO_DEFAULT : (Number(app.presupuestoMensual) || 0),
    categorias: categorias,
    reglas: reglas
  };
}

// → "nuevos" | "pendientes" | "enlazados" | "ignorados" (este correo ya estaba registrado)
//   | "repetidos" (otro correo con este mismo cargo ya se registró)
// (errores: lista de la corrida, para lo que falle DESPUÉS de guardar)
function corRegistrar_(f, mov, msg, ctx, errores) {
  errores = errores || [];
  const tasa = mov.moneda === "USD" ? ctx.tasa : null;
  const montoHNL = mov.moneda === "USD" ? Math.round(mov.monto * ctx.tasa * 100) / 100 : mov.monto;

  // ¿ya lo anotaron a mano? (o este mismo correo ya quedó registrado)
  const previo = corBuscarManual_(f.banco, mov, msg.id);
  if (previo && previo.yaRegistrado) return previo.repetido ? "repetidos" : "ignorados";   // no se registra ni se enlaza otra vez
  // ¿ya dijeron que no a este mismo cargo (del trabajo, traslado, eliminado)?
  if (corDescartado_(f.banco, mov)) return "repetidos";
  if (previo && previo.exacto) {
    // mismo monto exacto y mismo banco → es el mismo: se enlaza (no se duplica)
    const enlace = {
      gmailId: msg.id, vinculadoCorreo: true, fuente: f.nombre,
      comercio: mov.comercio || "", tarjeta: mov.tarjeta || ""
    };
    if (mov.fechaExacta) enlace.fechaAviso = mov.fecha;   // para reconocer este aviso si llega repetido
    if (msg.buzon) enlace.buzon = msg.buzon;
    corPatch_("/transacciones/" + previo.id, enlace);
    // y se aprende la categoría que le pusieron a ese comercio
    if (mov.comercio && previo.categoria && previo.categoria !== "Sin categoría") {
      corAprender_(mov.comercio, previo.categoria, ctx);
    }
    return "enlazados";
  }

  // ¿Hay que preguntarles? Solo por uno de estos motivos
  let motivo = previo ? "repetido" : (f.tipo === "cuenta" ? "transferencia" : "");
  // ¿este mismo aviso ya está «por confirmar»? (llegó repetido)
  if (motivo && corPendienteRepetido_(f.banco, mov, msg.id)) return "repetidos";

  const cat = f.tipo === "tarjeta" ? corCategoria_(mov.comercio, mov, ctx) : null;
  if (!motivo && cat.ambito === "duda") {
    motivo = "trabajo";
    if (corPendienteRepetido_(f.banco, mov, msg.id)) return "repetidos";
  }
  if (motivo) {
    const pend = {
      motivo: motivo,
      monto: montoHNL, montoOriginal: mov.monto, moneda: mov.moneda, tasaCambio: tasa,
      cuenta: f.banco, fecha: mov.fecha, fuente: f.nombre, detalle: mov.detalle || "",
      gmailId: msg.id, creadoEn: new Date()
    };
    if (motivo === "trabajo" && cat.pista) pend.pista = cat.pista;
    if (mov.comercio) pend.comercio = mov.comercio;
    if (mov.tarjeta) pend.tarjeta = mov.tarjeta;
    if (mov.fechaExacta) pend.fechaAviso = mov.fecha;
    if (msg.buzon) pend.buzon = msg.buzon;
    if (cat && cat.categoria !== "Sin categoría") pend.categoriaSugerida = cat.categoria;
    if (previo) {
      pend.posibleDuplicadoDe = previo.id;
      pend.pista = "Parece que ya lo anotaron: " + (previo.categoria || "egreso") + " " +
        corFmtL_(previo.monto) + " en " + (previo.cuenta || "—") + " (" +
        Utilities.formatDate(previo.fecha, COR_TZ, "dd/MM") + ")";
    }
    corCrear_("/pendientes", "auto_" + msg.id, pend);
    return "pendientes";
  }

  const tx = {
    tipo: "egreso", persona: "hs",
    monto: montoHNL, montoOriginal: mov.monto, moneda: mov.moneda, tasaCambio: tasa,
    categoria: cat.categoria, descripcion: mov.comercio,
    metodoPago: "tarjeta_credito",
    cuenta: f.banco, fecha: mov.fecha,
    creadoPor: "correo", creadoEn: new Date(),
    origen: "correo", fuente: f.nombre, comercio: mov.comercio,
    tarjeta: mov.tarjeta || "", gmailId: msg.id, categoriaVia: cat.via,
    detalle: mov.detalle || ""
  };
  if (mov.fechaExacta) tx.fechaAviso = mov.fecha;
  if (msg.buzon) tx.buzon = msg.buzon;
  const creado = corCrear_("/transacciones", "auto_" + msg.id, tx);
  if (creado) {
    // El egreso ya quedó guardado: si falla el aviso o el presupuesto se
    // reporta, pero el correo cuenta como procesado.
    try { corAvisoMovimiento_(tx, ctx); }
    catch (err) { errores.push(f.nombre + ": no se envió el aviso del movimiento (" + (err && err.message ? err.message : err) + ")"); }
    try { corRevisarPresupuesto_(tx, ctx); }
    catch (err) { errores.push(f.nombre + ": no se revisó el presupuesto (" + (err && err.message ? err.message : err) + ")"); }
  }
  return "nuevos";
}

// Egreso anotado a mano que corresponde a este aviso:
//   { id, yaRegistrado: true } → ESTE correo ya está en un movimiento
//                                (corrida anterior cortada, o confirmado en la app)
//   { id, yaRegistrado: true, repetido: true } → OTRO correo con este mismo
//                                cargo ya está en un movimiento
//   { id, exacto: true }  → mismo monto exacto y mismo banco (es el mismo)
//   { id, exacto: false } → se parece (±L 1 o en otro banco): preguntar
//   null                  → no hay nada parecido
function corBuscarManual_(banco, mov, gmailId) {
  const ini = new Date(mov.fecha.getTime() - COR_DUP_MS);
  const fin = new Date(mov.fecha.getTime() + COR_DUP_MS);
  const filas = corFetch_(":runQuery", "post", {
    structuredQuery: {
      from: [{ collectionId: "transacciones" }],
      where: { compositeFilter: { op: "AND", filters: [
        { fieldFilter: { field: { fieldPath: "fecha" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: ini.toISOString() } } },
        { fieldFilter: { field: { fieldPath: "fecha" }, op: "LESS_THAN_OR_EQUAL", value: { timestampValue: fin.toISOString() } } }
      ] } },
      orderBy: [{ field: { fieldPath: "fecha" }, direction: "ASCENDING" }],
      limit: 300
    }
  }) || [];
  let exacto = null, parecido = null, ya = null, rep = null, distE = Infinity, distP = Infinity;
  filas.forEach(function (fila) {
    if (!fila.document) return;
    const d = corDocAObjeto_(fila.document);
    if (gmailId && d.gmailId === gmailId) { ya = { id: d.__id, yaRegistrado: true }; return; }
    if (d.tipo !== "egreso") return;
    if (d.origen === "correo" || d.gmailId) {
      // ya salió de un aviso: solo importa si es ESTE mismo cargo en otro correo
      if (!rep && corMismoAviso_(d, banco, mov, false)) rep = { id: d.__id, yaRegistrado: true, repetido: true };
      return;
    }
    const original = (d.moneda || "HNL") === mov.moneda
      ? Number(d.montoOriginal != null ? d.montoOriginal : d.monto) : NaN;
    const diff = Math.abs(original - mov.monto);
    if (!(diff <= COR_TOLERANCIA_L)) return;
    const dist = Math.abs(d.fecha.getTime() - mov.fecha.getTime());
    const info = { id: d.__id, categoria: d.categoria || "", monto: Number(d.monto) || 0,
      cuenta: d.cuenta || "", fecha: d.fecha };
    if (diff < 0.011 && d.cuenta === banco) {
      if (dist < distE) { exacto = info; distE = dist; }
    } else if (dist < distP) { parecido = info; distP = dist; }
  });
  if (ya) return ya;
  if (rep) return rep;
  if (exacto) { exacto.exacto = true; return exacto; }
  if (parecido) { parecido.exacto = false; return parecido; }
  return null;
}

// ¿«d» (movimiento o pendiente que salió de un aviso) es el MISMO cargo que
// «mov»? Solo cuando el banco da la hora exacta: mismo banco, moneda, monto,
// comercio y tarjeta, y la misma hora al segundo. Pasa si el banco repite el
// aviso o si llega directo y también reenviado desde otro buzón.
function corMismoAviso_(d, banco, mov, esPendiente) {
  if (!mov.fechaExacta) return false;
  const hora = d.fechaAviso instanceof Date ? d.fechaAviso
    : ((esPendiente || d.origen === "correo") && d.fecha instanceof Date ? d.fecha : null);
  if (!hora || Math.abs(hora.getTime() - mov.fecha.getTime()) >= 1000) return false;
  if (d.cuenta !== banco || (d.moneda || "HNL") !== mov.moneda) return false;
  const original = Number(d.montoOriginal != null ? d.montoOriginal : d.monto);
  if (!(Math.abs(original - mov.monto) < 0.011)) return false;
  if (corClave_(d.comercio) !== corClave_(mov.comercio)) return false;
  if (d.tarjeta && mov.tarjeta && d.tarjeta !== mov.tarjeta) return false;
  if (d.detalle && mov.detalle && d.detalle !== mov.detalle) return false;
  return true;
}

// ¿Este mismo cargo ya está en la papelera, porque llegó antes en otro correo y
// en la app respondieron que no se cuenta? Sin hora exacta no se puede saber.
function corDescartado_(banco, mov) {
  if (!mov.fechaExacta) return false;
  const limite = function (op, ms) {
    return { fieldFilter: { field: { fieldPath: "fechaAviso" }, op: op,
      value: { timestampValue: new Date(mov.fecha.getTime() + ms).toISOString() } } };
  };
  const filas = corFetch_(":runQuery", "post", { structuredQuery: {
    from: [{ collectionId: "papelera" }],
    where: { compositeFilter: { op: "AND", filters: [
      limite("GREATER_THAN_OR_EQUAL", -1000), limite("LESS_THAN_OR_EQUAL", 1000)] } },
    limit: 50
  } }) || [];
  return filas.some(function (fila) {
    return fila.document && corMismoAviso_(corDocAObjeto_(fila.document), banco, mov, true);
  });
}

// ¿Ya hay un «por confirmar» de este mismo cargo, salido de otro correo?
function corPendienteRepetido_(banco, mov, gmailId) {
  if (!mov.fechaExacta) return false;
  return corListarColeccion_("/pendientes").some(function (p) {
    return p.gmailId !== gmailId && corMismoAviso_(p, banco, mov, true);
  });
}

/* ------------------------------------------------------------------ */
/* Categoría: regla aprendida → Claude → «Sin categoría»               */
/* Ámbito: ¿gasto de la familia, o hay señales de que es del trabajo?  */
/* ------------------------------------------------------------------ */

// Misma normalización que Store.claveComercio() en la app. "" = no hay un
// comercio del que se pueda aprender algo.
function corClave_(comercio) {
  const clave = String(comercio || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ /g, "_")
    .slice(0, 120);
  return clave === COR_CLAVE_SIN_COMERCIO ? "" : clave;
}

// → { categoria, via, ambito: "personal" | "duda", pista }
// Un comercio que ya tiene categoría y nadie marcó como del trabajo entra solo,
// como siempre: a Claude se le pregunta solo por comercios nuevos.
function corCategoria_(comercio, mov, ctx) {
  const clave = corClave_(comercio);
  const regla = (clave && ctx.reglas[clave]) || {};
  const conAmbito = function (categoria, via, r) {
    const a = corAmbito_(r);
    return { categoria: categoria, via: via, ambito: a.ambito, pista: a.pista };
  };
  if (regla.categoria && ctx.categorias.indexOf(regla.categoria) >= 0) return conAmbito(regla.categoria, "regla", regla);

  const llave = PropertiesService.getScriptProperties().getProperty("ANTHROPIC_API_KEY");
  if (!llave || !clave) return conAmbito("Sin categoría", "ninguna", regla);
  try {
    const r = corPreguntarClaude_(llave, comercio, mov, ctx);
    if (r) {
      const valida = r.categoria !== "Sin categoría" && ctx.categorias.indexOf(r.categoria) >= 0;
      const nuevo = {};
      if (valida) { nuevo.categoria = r.categoria; nuevo.origen = "ia"; }
      // lo que ustedes ya respondieron sobre ese comercio no se toca
      if (r.ambito === "duda" && !regla.ambito) {
        nuevo.ambito = "duda";
        nuevo.ambitoVia = "ia";
        nuevo.ambitoMotivo = r.motivo;
      }
      if (Object.keys(nuevo).length) {
        nuevo.comercio = comercio;
        ctx.reglas[clave] = Object.assign({}, regla, nuevo);
        try {
          corPatch_("/reglas/" + clave, Object.assign({ actualizado: new Date() }, nuevo));
        } catch (_) { /* recordar es opcional */ }
      }
      return conAmbito(valida ? r.categoria : "Sin categoría", valida ? "ia" : "ninguna", ctx.reglas[clave] || regla);
    }
  } catch (err) {
    console.warn("clasificador: " + err);
  }
  return conAmbito("Sin categoría", "ninguna", regla);
}

// Lo que se sabe de ese comercio:
//   "personal" (o nada) → entra solo
//   "duda"              → se pregunta, con la señal que vio Claude
//   "trabajo"           → se vuelve a preguntar. Nunca se descarta solo: en el
//                         mismo lugar también pueden comprar algo para la casa
function corAmbito_(regla) {
  if (regla.ambito === "trabajo") return { ambito: "duda", pista: "La última vez dijeron que era del trabajo." };
  if (regla.ambito === "duda") return { ambito: "duda", pista: regla.ambitoMotivo || "" };
  return { ambito: "personal", pista: "" };
}

// Regla aprendida de lo que ustedes anotaron a mano (no pisa una corrección
// hecha en la app: esas ya tienen origen "usuario").
function corAprender_(comercio, categoria, ctx) {
  const clave = corClave_(comercio);
  if (!clave || ctx.categorias.indexOf(categoria) < 0) return;
  const actual = ctx.reglas[clave];
  if (actual && actual.origen === "usuario") return;
  ctx.reglas[clave] = Object.assign({}, actual, { categoria: categoria, origen: "usuario", comercio: comercio });
  try {
    corPatch_("/reglas/" + clave, { comercio: comercio, categoria: categoria, origen: "usuario", actualizado: new Date() });
  } catch (_) { /* recordar es opcional */ }
}

// → { categoria, ambito: "personal" | "duda", motivo } o null (no respondió bien)
function corPreguntarClaude_(llave, comercio, mov, ctx) {
  const reglas = Object.keys(ctx.reglas).map(function (k) {
    return Object.assign({ nombre: ctx.reglas[k].comercio || k }, ctx.reglas[k]);
  });
  const ejemplos = reglas.filter(function (r) { return r.origen === "usuario" && r.categoria; })
    .slice(0, 40)
    .map(function (r) { return "- " + r.nombre + " → " + r.categoria; });
  const respondidos = reglas.filter(function (r) { return r.ambitoVia === "usuario" && r.ambito; })
    .slice(0, 40)
    .map(function (r) { return "- " + r.nombre + " → " + (r.ambito === "trabajo" ? "era del trabajo" : "era de la familia"); });
  const sistema =
    "Clasificas compras con tarjeta de una familia de San Pedro Sula, Honduras, en UNA de sus categorías de gastos. " +
    "Pistas: restaurantes, cafeterías, heladerías y comida rápida → Restaurante; supermercados, despensas y pulperías → Supermercado; " +
    "gasolineras → Combustible; farmacias → Farmacéutico; compras por internet, suscripciones digitales y apps → Online; " +
    "envíos y paquetería → Logística; tiendas de ropa, calzado, hogar y departamentales → Tiendas & departamentos. " +
    "Si el comercio no permite saberlo con razonable seguridad, responde \"Sin categoría\".\n\n" +
    "Con la misma tarjeta a veces pagan algo del trabajo, que no es gasto de la familia. En «ambito» responde \"personal\" o \"duda\". " +
    "Casi todo es personal: comida, supermercado, gasolina, farmacia, médicos, ropa, hogar, colegio, viajes, suscripciones, envíos " +
    "y cualquier comercio que no diga nada especial. Responde \"duda\" solo si hay una señal concreta: el comercio vende sobre todo a " +
    "empresas o a profesionales (insumos o equipo para clínicas, repuestos industriales, maquinaria, trámites de aduana o de empresa, " +
    "software para negocios), o se parece a uno que la familia ya dijo que era del trabajo. Un nombre desconocido o un monto alto no " +
    "son señal: a la familia le molesta que le pregunten de más. En «motivo» escribe esa señal en español, en menos de 60 caracteres y " +
    "sin repetir el nombre del comercio (por ejemplo: \"Vende repuestos industriales\"); si es personal, déjalo vacío." +
    (ejemplos.length ? "\n\nAsí ha clasificado la familia otros comercios:\n" + ejemplos.join("\n") : "") +
    (respondidos.length ? "\n\nLo que la familia ha respondido cuando se le preguntó si era del trabajo:\n" + respondidos.join("\n") : "");
  const cuerpo = {
    model: COR_MODELO,
    max_tokens: 4096,
    fallbacks: "default",
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: {
        type: "object",
        properties: {
          categoria: { type: "string", enum: ctx.categorias.concat(["Sin categoría"]) },
          ambito: { type: "string", enum: ["personal", "duda"] },
          motivo: { type: "string" }
        },
        required: ["categoria", "ambito", "motivo"],
        additionalProperties: false
      } }
    },
    system: sistema,
    messages: [{ role: "user", content:
      "Comercio: " + comercio + "\nMonto: " + (mov.moneda === "USD" ? "US$ " : "L ") + mov.monto +
      (mov.detalle ? "\nTipo de compra: " + mov.detalle : "") }]
  };
  const res = UrlFetchApp.fetch("https://api.anthropic.com/v1/messages", {
    method: "post",
    contentType: "application/json",
    headers: {
      "x-api-key": llave,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "server-side-fallback-2026-07-01"
    },
    payload: JSON.stringify(cuerpo),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    throw new Error("API de Claude " + res.getResponseCode() + ": " + res.getContentText().slice(0, 300));
  }
  const r = JSON.parse(res.getContentText());
  // Solo una respuesta que terminó bien cumple el esquema. Si declinó o se
  // cortó, queda «Sin categoría» y entra como gasto de la familia.
  if (r.stop_reason !== "end_turn") return null;
  const textos = (r.content || []).filter(function (b) { return b.type === "text"; });
  if (!textos.length) return null;
  const d = JSON.parse(textos[textos.length - 1].text);
  return {
    categoria: String(d.categoria || "Sin categoría"),
    ambito: d.ambito === "duda" ? "duda" : "personal",
    motivo: String(d.motivo || "").trim().slice(0, 90)
  };
}

/* ------------------------------------------------------------------ */
/* Avisos por correo (mismas reglas que la app)                        */
/* ------------------------------------------------------------------ */

function corFmtL_(n) {
  const num = Number(n) || 0;
  const p = Math.abs(num).toFixed(2).split(".");
  p[0] = p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (num < 0 ? "-L " : "L ") + p[0] + "." + p[1];
}

function corAvisoMovimiento_(tx, ctx) {
  if (!ctx.avisosActivos || !(tx.monto > ctx.umbral)) return;
  if (Date.now() - tx.fecha.getTime() > COR_FRESCO_MS) return;   // recuperados de días atrás: sin correo
  const usd = tx.moneda === "USD" ? " ($" + Number(tx.montoOriginal).toFixed(2) + " USD)" : "";
  const lineas = [
    "Nuevo EGRESO registrado (automático, desde el aviso del banco)",
    "",
    "Monto:  " + corFmtL_(tx.monto) + usd,
    "Banco:  " + tx.cuenta,
    "Categoría:  " + tx.categoria + (tx.categoria === "Sin categoría" ? " (se la pueden poner en Movimientos → Sin categoría)" : ""),
    "Comercio:  " + tx.comercio
  ];
  if (tx.tarjeta) lineas.push("Tarjeta:  " + tx.tarjeta);
  if (tx.buzon) lineas.push("Aviso recibido en el correo de " + tx.buzon);
  lineas.push("Fecha:  " + Utilities.formatDate(tx.fecha, COR_TZ, "dd/MM/yyyy HH:mm"));
  lineas.push("", "— Finanzas H&S");
  MailApp.sendEmail({
    to: COR_DESTINOS, name: COR_REMITENTE,
    subject: "💸 Egreso de " + corFmtL_(tx.monto) + " — Finanzas H&S",
    body: lineas.join("\n")
  });
}

// Port de presupuesto.js → onEgresoCreado (una alarma por umbral y por mes)
function corRevisarPresupuesto_(tx, ctx) {
  const p = ctx.presupuesto;
  if (!(p > 0) || !ctx.avisosActivos) return;
  const mes = Utilities.formatDate(new Date(), COR_TZ, "yyyy-MM");
  if (Utilities.formatDate(tx.fecha, COR_TZ, "yyyy-MM") !== mes) return;

  const partes = mes.split("-");
  const ini = new Date(Date.UTC(+partes[0], +partes[1] - 1, 1, 6, 0, 0));
  const fin = new Date(Date.UTC(+partes[0], +partes[1], 1, 6, 0, 0));
  const filas = corFetch_(":runQuery", "post", {
    structuredQuery: {
      from: [{ collectionId: "transacciones" }],
      where: { compositeFilter: { op: "AND", filters: [
        { fieldFilter: { field: { fieldPath: "fecha" }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: ini.toISOString() } } },
        { fieldFilter: { field: { fieldPath: "fecha" }, op: "LESS_THAN", value: { timestampValue: fin.toISOString() } } }
      ] } },
      orderBy: [{ field: { fieldPath: "fecha" }, direction: "ASCENDING" }],
      limit: 2000
    }
  }) || [];
  let gastado = 0;
  filas.forEach(function (fila) {
    if (!fila.document) return;
    const d = corDocAObjeto_(fila.document);
    if (d.tipo === "egreso") gastado += Number(d.monto) || 0;
  });
  const restante = p - gastado;

  const alertas = corLeerDoc_("/config/alertas") || {};
  const mismoMes = alertas.mes === mes;
  const enviadas = mismoMes && Array.isArray(alertas.enviadas) ? alertas.enviadas.map(Number) : [];
  const nuevas = COR_ESCALERA_PCT.filter(function (pct) {
    return restante <= p * pct / 100 && enviadas.indexOf(pct) < 0;
  });
  if (nuevas.length === 0) return;
  // marcar ANTES de enviar (igual que la app)
  corPatch_("/config/alertas", { mes: mes, enviadas: enviadas.concat(nuevas) });

  const excedido = restante < 0;
  const mesLabel = COR_MESES[Number(partes[1]) - 1] + " de " + partes[0];
  const pct = Math.round((gastado / p) * 100);
  const lineas = [
    "AVISO DE PRESUPUESTO — " + mesLabel,
    "",
    excedido
      ? "Ya se excedió el presupuesto del mes por " + corFmtL_(-restante) + "."
      : "Solo les quedan " + corFmtL_(restante) + " para gastar este mes.",
    "Gastado: " + corFmtL_(gastado) + " de " + corFmtL_(p) + " (" + pct + "%)",
    "",
    "Último egreso: " + corFmtL_(tx.monto) + " — " + tx.categoria + " (" + tx.cuenta + ", " + tx.comercio + ")",
    "",
    "— Finanzas H&S"
  ];
  MailApp.sendEmail({
    to: COR_DESTINOS, name: COR_REMITENTE,
    subject: excedido
      ? "🚨 Presupuesto excedido por " + corFmtL_(-restante) + " — Finanzas H&S"
      : "⚠️ Presupuesto: quedan " + corFmtL_(restante) + " este mes — Finanzas H&S",
    body: lineas.join("\n")
  });
}

/* ------------------------------------------------------------------ */
/* Estado (lo muestra la app en Ajustes) y avisos de error              */
/* ------------------------------------------------------------------ */

// Se escribe si pasó algo o cada ~25 min (la app lo usa para mostrar
// "Activo"); así los teléfonos no se refrescan cada 5 minutos por nada.
function corGuardarEstado_(r, props) {
  const huboAlgo = r.nuevos || r.pendientes || r.enlazados || r.repetidos || r.errores.length || r.cortado;
  const ultima = Number(props.getProperty(COR_PROP_ESTADO)) || 0;
  if (!huboAlgo && Date.now() - ultima < 25 * 60000) return;
  const partes = [];
  if (r.nuevos) partes.push(r.nuevos + " nuevo(s)");
  if (r.pendientes) partes.push(r.pendientes + " por confirmar");
  if (r.enlazados) partes.push(r.enlazados + " ya anotado(s)");
  if (r.repetidos) partes.push(r.repetidos + " aviso(s) repetido(s) que no se contaron dos veces");
  if (r.cortado) partes.push("quedan avisos: siguen en la próxima revisión");
  corPatch_("/config/auto", {
    ultimaRevision: new Date(),
    ultimoResumen: partes.join(", "),
    ultimoError: r.errores.length ? r.errores.join(" | ").slice(0, 500) : "",
    version: 1
  });
  props.setProperty(COR_PROP_ESTADO, String(Date.now()));
}

function corAvisarError_(props, errores) {
  const hoy = Utilities.formatDate(new Date(), COR_TZ, "yyyy-MM-dd");
  if (props.getProperty(COR_PROP_AVISO_ERROR) === hoy) return;   // máximo uno por día
  props.setProperty(COR_PROP_AVISO_ERROR, hoy);
  try {
    MailApp.sendEmail(COR_CORREO_ERRORES,
      "⚠️ Registro automático del banco: hubo un problema — Finanzas H&S",
      "El registro automático encontró esto (se reintenta solo cada 5 minutos):\n\n- " +
      errores.join("\n- ") + "\n\nSi el banco cambió el formato de sus avisos, hay que ajustar Correos.gs.");
  } catch (_) { /* queda en el registro de ejecuciones */ }
}

/* ------------------------------------------------------------------ */
/* Ids ya procesados                                                    */
/* ------------------------------------------------------------------ */

function corLeerIds_(props) {
  try { return new Set(JSON.parse(props.getProperty(COR_PROP_IDS) || "[]")); }
  catch (_) { return new Set(); }
}

function corGuardarIds_(props, set) {
  const lista = Array.from(set);
  props.setProperty(COR_PROP_IDS, JSON.stringify(lista.slice(-COR_MAX_IDS)));
}

/* ------------------------------------------------------------------ */
/* Firestore REST (token del dueño del proyecto, vía IAM)              */
/* ------------------------------------------------------------------ */

function corFetch_(ruta, metodo, payload) {
  const params = {
    method: metodo || "get",
    headers: {
      Authorization: "Bearer " + ScriptApp.getOAuthToken(),
      "x-goog-user-project": COR_PROYECTO
    },
    muteHttpExceptions: true
  };
  if (payload !== undefined) {
    params.contentType = "application/json";
    params.payload = JSON.stringify(payload);
  }
  const res = UrlFetchApp.fetch(COR_BASE + ruta, params);
  const codigo = res.getResponseCode();
  if (codigo === 404) return null;
  if (codigo === 409) { const e = new Error("ya existe"); e.existe = true; throw e; }
  if (codigo < 200 || codigo >= 300) {
    throw new Error("Firestore " + codigo + " en " + ruta + ": " + res.getContentText().slice(0, 300));
  }
  return JSON.parse(res.getContentText() || "{}");
}

function corTipado_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(corTipado_) } };
  if (typeof v === "object") {
    const fields = {};
    Object.keys(v).forEach(function (k) { fields[k] = corTipado_(v[k]); });
    return { mapValue: { fields: fields } };
  }
  return { stringValue: String(v) };
}

// Los montos siempre como double (igual que los guarda el teléfono)
function corCampos_(obj) {
  const fields = {};
  Object.keys(obj).forEach(function (k) {
    const v = obj[k];
    fields[k] = (k === "monto" || k === "montoOriginal" || k === "tasaCambio") && typeof v === "number"
      ? { doubleValue: v } : corTipado_(v);
  });
  return { fields: fields };
}

function corValor_(v) {
  if (v == null) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return new Date(v.timestampValue);
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(corValor_);
  if ("mapValue" in v) {
    const o = {};
    const f = v.mapValue.fields || {};
    Object.keys(f).forEach(function (k) { o[k] = corValor_(f[k]); });
    return o;
  }
  return null;
}

function corDocAObjeto_(doc) {
  const o = { __id: String(doc.name || "").split("/").pop() };
  const f = doc.fields || {};
  Object.keys(f).forEach(function (k) { o[k] = corValor_(f[k]); });
  return o;
}

function corLeerDoc_(ruta) {
  const d = corFetch_(ruta, "get");
  return d && d.fields ? corDocAObjeto_(d) : null;
}

function corListarColeccion_(ruta) {
  const out = [];
  let token = "";
  do {
    const d = corFetch_(ruta + "?pageSize=300" + (token ? "&pageToken=" + encodeURIComponent(token) : ""), "get") || {};
    (d.documents || []).forEach(function (doc) { out.push(corDocAObjeto_(doc)); });
    token = d.nextPageToken || "";
  } while (token);
  return out;
}

// true si lo creó; false si ya existía (mismo correo procesado antes)
function corCrear_(coleccion, id, obj) {
  try {
    corFetch_(coleccion + "?documentId=" + encodeURIComponent(id), "post", corCampos_(obj));
    return true;
  } catch (err) {
    if (err && err.existe) return false;
    throw err;
  }
}

// Actualiza SOLO los campos dados (el resto del documento queda igual)
function corPatch_(ruta, obj) {
  const mascara = Object.keys(obj).map(function (k) {
    return "updateMask.fieldPaths=" + encodeURIComponent(k);
  }).join("&");
  return corFetch_(ruta + "?" + mascara, "patch", corCampos_(obj));
}

/* ------------------------------------------------------------------ */
/* Cierre diario (11 p. m.): limpieza de duplicados                    */
/* ------------------------------------------------------------------ */

// Revisa los movimientos de los últimos 10 días:
//  1) DOBLE TOQUE: anotados a mano con los mismos datos y guardados con
//     ≤ 2 minutos de diferencia → se deja uno.
//  2) A MANO + DEL BANCO: un egreso anotado a mano que repite un cargo que
//     ya entró solo (monto exacto, mismo banco, ± 2 días) → se deja el de
//     mano (con la categoría que ustedes eligieron), se le pasan los datos
//     del banco y se quita el automático.
//  3) PARECIDOS (±L 1 u otro banco): NO se borran; van en el correo del
//     cierre para que decidan en la app.
//  Los que ya respondieron que son dos gastos distintos, y lo que recuperaron
//  de la papelera, no se tocan ni se vuelven a preguntar.
//  4) AVISOS EN SPAM: si Gmail mandó a Spam algún aviso del banco (pasa sobre
//     todo con los reenviados desde otro buzón), desde ahí no se registra:
//     se avisa para que lo marquen «No es spam». Solo si Gmail comprobó que
//     es del banco: nunca se les pide sacar de Spam una imitación.
// Lo borrado se copia antes a «papelera» con el motivo (recuperable). Si no
// hubo nada, no llega ningún correo.
function cierreDiario() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  const res = { borrados: [], revisar: [], errores: [], spam: [], sinComprobar: 0 };
  // Un fallo (p. ej. Firestore 429/5xx) en un movimiento no detiene el resto,
  // y lo que ya se quitó igual sale en el correo del cierre.
  const fallo = function (que, err) {
    res.errores.push(que + ": " + (err && err.message ? err.message : err));
  };
  let ctx = null;
  try {
    const ahora = Date.now();
    const filas = corFetch_(":runQuery", "post", { structuredQuery: {
      from: [{ collectionId: "transacciones" }],
      where: { fieldFilter: { field: { fieldPath: "fecha" }, op: "GREATER_THAN_OR_EQUAL",
        value: { timestampValue: new Date(ahora - COR_CIERRE_DIAS * 86400000).toISOString() } } },
      orderBy: [{ field: { fieldPath: "fecha" }, direction: "ASCENDING" }],
      limit: 1000
    } }) || [];
    const txs = filas.filter(function (f) { return f.document; })
      .map(function (f) { return corDocAObjeto_(f.document); });
    const borrados = {};
    const creado = function (t) { return t.creadoEn instanceof Date ? t.creadoEn.getTime() : 0; };
    // «recuperado»: ya lo sacaron de la papelera en la app; no es un duplicado
    const aMano = function (t) { return t.origen !== "correo" && !t.gmailId && !t.recuperado && !borrados[t.__id]; };
    const original = function (t) { return Number(t.montoOriginal != null ? t.montoOriginal : t.monto); };
    // ¿ya respondieron en la app que son dos gastos distintos?
    const dijeronQueNo = function (x, y) {
      return [].concat(x.noEsElMismo || []).indexOf(y.__id) >= 0 ||
        [].concat(y.noEsElMismo || []).indexOf(x.__id) >= 0;
    };

    // 1) doble toque (solo lo anotado a mano: cada cargo del banco es único)
    const grupos = {};
    txs.filter(aMano).forEach(function (t) {
      const k = [t.tipo, Number(t.monto).toFixed(2), t.categoria || "", t.cuenta || "",
        String(t.descripcion || "").trim(), t.moneda || "HNL",
        Utilities.formatDate(t.fecha, COR_TZ, "yyyy-MM-dd")].join("|");
      (grupos[k] = grupos[k] || []).push(t);
    });
    Object.keys(grupos).forEach(function (k) {
      const g = grupos[k].sort(function (a, b) { return creado(a) - creado(b); });
      for (let i = 1; i < g.length; i++) {
        const seg = (creado(g[i]) - creado(g[i - 1])) / 1000;
        if (creado(g[i]) && creado(g[i - 1]) && seg <= COR_DOBLE_TOQUE_MS / 1000) {
          try {
            corAPapelera_(g[i], "Doble registro: mismos datos guardados con " + Math.round(seg) + " s de diferencia");
            borrados[g[i].__id] = true;
            res.borrados.push({ t: g[i], motivo: "doble registro" });
          } catch (err) { fallo("Doble registro " + corFilaCierre_(g[i]), err); }
        }
      }
    });

    // 2) y 3) cargos que entraron solos contra lo anotado a mano
    txs.filter(function (a) { return a.origen === "correo" && a.tipo === "egreso" && !a.recuperado && !borrados[a.__id]; })
      .forEach(function (a) {
        try {
          const cerca = function (m) {
            return aMano(m) && m.tipo === "egreso" && !dijeronQueNo(a, m) &&
              (m.moneda || "HNL") === (a.moneda || "HNL") &&
              Math.abs(m.fecha.getTime() - a.fecha.getTime()) <= COR_DUP_MS;
          };
          const exactos = txs.filter(function (m) {
            return cerca(m) && Math.abs(original(m) - original(a)) < 0.011 && m.cuenta === a.cuenta;
          }).sort(function (x, y) {
            return Math.abs(x.fecha.getTime() - a.fecha.getTime()) - Math.abs(y.fecha.getTime() - a.fecha.getTime());
          });
          if (exactos.length) {
            const m = exactos[0];
            // Primero se quita el automático y después se enlaza el de mano:
            // si algo falla a mitad, el gasto sigue contado una sola vez.
            corAPapelera_(a, "Repetía un egreso anotado a mano (mismo monto y banco): se dejó el anotado a mano, con los datos del banco");
            borrados[a.__id] = true;
            res.borrados.push({ t: a, motivo: "ya estaba anotado a mano" });
            // El de mano ya es ESTE cargo: no se usa contra otro cargo igual
            // (p. ej. dos cafés de L 85 el mismo día y solo uno anotado a mano).
            m.gmailId = a.gmailId || a.__id;
            const enlace = {
              gmailId: a.gmailId || "", vinculadoCorreo: true, fuente: a.fuente || "",
              comercio: a.comercio || "", tarjeta: a.tarjeta || ""
            };
            // la hora exacta del aviso: si ese mismo aviso llega repetido, se reconoce
            if (a.fechaAviso instanceof Date) enlace.fechaAviso = a.fechaAviso;
            if (a.buzon) enlace.buzon = a.buzon;
            corPatch_("/transacciones/" + m.__id, enlace);
            if (a.comercio && m.categoria && m.categoria !== "Sin categoría") {
              try {
                ctx = ctx || corContexto_();
                corAprender_(a.comercio, m.categoria, ctx);
              } catch (_) { /* aprender es opcional */ }
            }
            return;
          }
          // parecidos: solo avisar, y solo si alguno de los dos es de las últimas 26 h
          txs.filter(function (m) {
            return cerca(m) && Math.abs(original(m) - original(a)) <= COR_TOLERANCIA_L &&
              Math.max(creado(m), creado(a)) >= ahora - 26 * 3600000;
          }).forEach(function (m) { res.revisar.push({ a: a, m: m }); });
        } catch (err) { fallo(corFilaCierre_(a), err); }
      });
  } catch (err) {
    fallo("Cierre", err);                             // p. ej. no se pudo leer la lista
  } finally {
    try {
      const enSpam = corAvisosEnSpam_();
      res.spam = enSpam.delBanco;
      res.sinComprobar = enSpam.sinComprobar;
    } catch (err) { fallo("Revisión de Spam", err); }
    try {
      corPatch_("/config/auto", {
        cierreUltimo: new Date(),
        cierreResumen: (res.borrados.length === 0 ? "sin duplicados" : res.borrados.length === 1 ? "1 duplicado quitado"
          : res.borrados.length + " duplicados quitados") +
          (res.revisar.length ? ", " + res.revisar.length + " para revisar" : "") +
          (res.spam.length ? ", " + res.spam.length + " aviso(s) del banco en Spam" : "") +
          (res.sinComprobar ? ", " + res.sinComprobar + " en Spam sin comprobar (no abrir)" : "") +
          (res.errores.length ? ", " + res.errores.length + " con error" : "")
      });
    } catch (err) { fallo("Estado del cierre", err); }
    try {
      if (res.borrados.length || res.revisar.length || res.errores.length || res.spam.length) corCorreoCierre_(res);
    } catch (err) { console.error("Correo del cierre: " + err); }
    lock.releaseLock();
  }
}

// Avisos de los últimos 2 días que Gmail dejó en Spam (ahí no se leen):
//   delBanco:     ["BAC tarjeta, 21/12 14:05", …] → comprobados por Gmail
//   sinComprobar: cuántos dicen ser del banco y no pasaron esa comprobación
function corAvisosEnSpam_() {
  const r = { delBanco: [], sinComprobar: 0 };
  COR_FUENTES.forEach(function (f) {
    const res = Gmail.Users.Messages.list("me", {
      q: f.q + " in:spam newer_than:2d", includeSpamTrash: true, maxResults: 20 });
    (res.messages || []).forEach(function (ref) {
      const m = Gmail.Users.Messages.get("me", ref.id, { format: "metadata", metadataHeaders: ["Authentication-Results"] });
      if (corEsDelBanco_(m, f)) {
        r.delBanco.push(f.nombre + ", " + Utilities.formatDate(new Date(Number(m.internalDate)), COR_TZ, "dd/MM HH:mm"));
      } else r.sinComprobar++;
    });
  });
  return r;
}

// ¿Gmail comprobó que el correo salió del dominio del banco (DMARC)? Vale solo
// el primer «Authentication-Results»: lo pone el Gmail que recibe, encima de
// cualquiera que el correo ya trajera escrito. Los dos bancos publican DMARC,
// y el reenvío automático de Gmail lo conserva.
function corEsDelBanco_(m, f) {
  const h = ((m.payload && m.payload.headers) || []).filter(function (x) {
    return x.name.toLowerCase() === "authentication-results";
  })[0];
  let v = h ? String(h.value).toLowerCase().replace(/\s+/g, " ").trim() : "";
  // sin los comentarios entre paréntesis (ahí también aparece «dmarc=»)
  for (let antes = ""; antes !== v;) { antes = v; v = v.replace(/\([^()]*\)/g, ""); }
  if (v.indexOf("mx.google.com;") !== 0) return false;
  const dmarc = v.match(/dmarc=[^;]*/g) || [];        // más de uno = alguien lo coló en otro dato
  const p = dmarc.length === 1 && dmarc[0].match(/^dmarc=pass +header\.from=(\S+)$/);
  return !!p && p[1] === f.remitente.split("@")[1];
}

// Copia el movimiento a «papelera» (con el motivo) y lo borra.
function corAPapelera_(t, motivo) {
  const copia = {};
  Object.keys(t).forEach(function (k) { if (k !== "__id") copia[k] = t[k]; });
  copia._coleccion = "transacciones";
  copia._motivo = motivo;
  copia._eliminadoEn = new Date();
  corCrear_("/papelera", t.__id, copia);
  corFetch_("/transacciones/" + t.__id, "delete");
}

// «03/11  L 85.00  Comida · CAFÉ X (BAC Credomatic)»
function corFilaCierre_(t) {
  return Utilities.formatDate(t.fecha, COR_TZ, "dd/MM") + "  " + corFmtL_(t.monto) + "  " +
    (t.categoria || "—") + (t.comercio ? " · " + t.comercio : (t.descripcion ? " · " + t.descripcion : "")) +
    " (" + (t.cuenta || "—") + ")";
}

function corCorreoCierre_(res) {
  const fila = function (t) { return "  · " + corFilaCierre_(t); };
  const L = ["CIERRE DEL DÍA — " + Utilities.formatDate(new Date(), COR_TZ, "dd/MM/yyyy"), ""];
  if (res.borrados.length) {
    L.push("Quité " + res.borrados.length + " registro(s) duplicado(s); quedaron en la papelera por si hay que recuperarlos:");
    res.borrados.forEach(function (b) { L.push(fila(b.t) + " — " + b.motivo); });
    L.push("");
  }
  if (res.revisar.length) {
    L.push("Para revisar en la app (NO los toqué; si es el mismo gasto, borren uno):");
    res.revisar.forEach(function (r) {
      L.push(fila(r.a) + " ← del banco");
      L.push(fila(r.m) + " ← anotado a mano");
    });
    L.push("");
  }
  if (res.spam.length) {
    L.push("Gmail mandó " + res.spam.length + " aviso(s) del banco a Spam, y desde ahí no se registran:");
    res.spam.forEach(function (s) { L.push("  · " + s); });
    L.push("Búscalos en tu Gmail (carpeta Spam) y toca «No es spam»: entran solos en unos minutos.");
    if (res.sinComprobar) {
      L.push(res.sinComprobar === 1
        ? "OJO: también hay 1 correo que dice ser del banco y Gmail no pudo comprobarlo. Ese déjalo en Spam, sin abrirlo."
        : "OJO: también hay " + res.sinComprobar + " correos que dicen ser del banco y Gmail no pudo comprobarlo. Esos déjalos en Spam, sin abrirlos.");
    }
    L.push("");
  }
  if (res.errores.length) {
    L.push("No pude terminar con esto (se intenta otra vez en el próximo cierre):");
    res.errores.forEach(function (e) { L.push("  · " + e); });
    L.push("");
  }
  L.push("— Finanzas H&S");
  MailApp.sendEmail({
    to: COR_CORREO_ERRORES, name: COR_REMITENTE,
    subject: (res.errores.length || res.spam.length ? "⚠️ " : "🧹 ") + "Cierre del día: " + res.borrados.length + " duplicado(s) quitado(s)" +
      (res.revisar.length ? ", " + res.revisar.length + " para revisar" : "") +
      (res.spam.length ? ", " + res.spam.length + " aviso(s) en Spam" : "") +
      (res.errores.length ? ", " + res.errores.length + " con error" : "") + " — Finanzas H&S",
    body: L.join("\n")
  });
}

/* ------------------------------------------------------------------ */
/* Utilidades (ejecutar desde el editor)                               */
/* ------------------------------------------------------------------ */

// 1) Lee los últimos avisos de cada banco y muestra lo que entendió. NO escribe nada.
function probarLecturaCorreos() {
  COR_FUENTES.forEach(function (f) {
    const refs = corListarMensajes_(f.q + " newer_than:60d").slice(-3);
    console.log("== " + f.nombre + ": " + refs.length + " aviso(s) recientes ==");
    refs.forEach(function (ref) {
      const msg = corLeerMensaje_(ref.id);
      let r;
      try { r = corInterpretar_(f, msg); } catch (err) { r = "ERROR: " + err.message; }
      console.log(Utilities.formatDate(msg.fecha, COR_TZ, "dd/MM HH:mm") +
        (msg.buzon ? " [correo de " + msg.buzon + "]" : "") + " → " +
        (r === null ? "(no es gasto: se ignora)" : JSON.stringify(r)));
    });
  });
}

// 2) Prueba el clasificador con 6 comercios: los 4 primeros deben salir
//    «personal» y los 2 últimos, «duda». NO escribe nada.
function probarClasificador() {
  const llave = PropertiesService.getScriptProperties().getProperty("ANTHROPIC_API_KEY");
  if (!llave) { console.log("Falta ANTHROPIC_API_KEY en Propiedades del script."); return; }
  const ctx = corContexto_();
  ["DENNYS 3", "ESPRESSO A PLAZA MODER", "DHL DE HONDURAS WORLDP", "INVERSIONES M Y R S DE RL",
    "DEPOSITO DENTAL CENTRAL", "RODAMIENTOS Y REPUESTOS IND"].forEach(function (c) {
    console.log(c + " → " + JSON.stringify(corPreguntarClaude_(llave, c, { monto: 1500, moneda: "HNL", detalle: "" }, ctx)));
  });
}

// 3) Instala el trigger (cada 5 min) y empieza a leer desde AHORA.
function activarRegistroAutomatico() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(COR_PROP_DESDE)) props.setProperty(COR_PROP_DESDE, String(Date.now()));
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const h = t.getHandlerFunction();
    if (h === "revisarCorreos" || h === "cierreDiario") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("revisarCorreos").timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger("cierreDiario").timeBased().everyDays(1).atHour(23).inTimezone(COR_TZ).create();
  revisarCorreos();
  console.log("Registro automático ACTIVO desde " +
    Utilities.formatDate(new Date(Number(props.getProperty(COR_PROP_DESDE))), COR_TZ, "dd/MM/yyyy HH:mm"));
}

// 4) Recupera avisos desde una fecha (máximo los últimos 10 días).
function importarDesde(fechaISO) {
  const d = new Date((fechaISO || "") + "T00:00:00-06:00");
  if (isNaN(d.getTime())) throw new Error('Usa el formato "2026-11-01"');
  PropertiesService.getScriptProperties().setProperty(COR_PROP_DESDE, String(d.getTime()));
  revisarCorreos();
}

// 6) Con la llave puesta: clasifica las compras automáticas «Sin categoría».
function clasificarSinCategoria() {
  const llave = PropertiesService.getScriptProperties().getProperty("ANTHROPIC_API_KEY");
  if (!llave) { console.log("Falta ANTHROPIC_API_KEY en Propiedades del script."); return; }
  const ctx = corContexto_();
  const filas = corFetch_(":runQuery", "post", { structuredQuery: {
    from: [{ collectionId: "transacciones" }],
    where: { fieldFilter: { field: { fieldPath: "origen" }, op: "EQUAL", value: { stringValue: "correo" } } },
    limit: 500
  } }) || [];
  let n = 0;
  filas.forEach(function (fila) {
    if (!fila.document) return;
    const d = corDocAObjeto_(fila.document);
    if (d.categoria && d.categoria !== "Sin categoría") return;
    const cat = corCategoria_(d.comercio || d.descripcion, { monto: d.montoOriginal, moneda: d.moneda, detalle: d.detalle }, ctx);
    if (cat.categoria !== "Sin categoría") {
      corPatch_("/transacciones/" + d.__id, { categoria: cat.categoria, categoriaVia: cat.via });
      n++;
      console.log((d.comercio || d.descripcion) + " → " + cat.categoria);
    }
  });
  console.log(n + " compra(s) clasificada(s).");
}

// 8) ¿Están llegando los avisos reenviados desde los otros buzones (Sonia)?
//    Busca los de los últimos 15 días, también en Spam y Papelera, y muestra de
//    cada uno dónde quedó y qué se entendió. NO escribe nada.
function probarAvisosReenviados() {
  let total = 0, enSpam = 0, sinComprobar = 0;
  COR_FUENTES.forEach(function (f) {
    const refs = [];
    let token = null;
    do {
      const res = Gmail.Users.Messages.list("me", {
        q: f.q + " newer_than:15d", includeSpamTrash: true, maxResults: 100, pageToken: token || undefined });
      (res.messages || []).forEach(function (m) { refs.push(m); });
      token = res.nextPageToken;
    } while (token && refs.length < 300);
    refs.reverse().forEach(function (ref) {
      // primero solo los encabezados (barato); el cuerpo, solo de los reenviados
      const meta = Gmail.Users.Messages.get("me", ref.id, { format: "metadata", metadataHeaders: ["To", "X-Forwarded-For", "Authentication-Results"] });
      const h = {};
      ((meta.payload && meta.payload.headers) || []).forEach(function (x) { h[x.name.toLowerCase()] = x.value; });
      if (!corBuzon_(h)) return;
      const msg = corLeerMensaje_(ref.id);
      const spam = msg.etiquetas.indexOf("SPAM") >= 0;
      const delBanco = corEsDelBanco_(meta, f);
      const donde = (spam ? "EN SPAM" : msg.etiquetas.indexOf("TRASH") >= 0 ? "en la Papelera" : "recibido") +
        (delBanco ? "" : " (Gmail no comprobó que sea del banco)");
      total++;
      if (spam) { if (delBanco) enSpam++; else sinComprobar++; }
      let r;
      try { r = corInterpretar_(f, msg); } catch (err) { r = "ERROR: " + err.message; }
      console.log(f.nombre + " · " + Utilities.formatDate(msg.fecha, COR_TZ, "dd/MM HH:mm") +
        " · correo de " + msg.buzon + " · " + donde + " → " +
        (r === null ? "(no es gasto: se ignora)" : JSON.stringify(r)));
    });
  });
  if (!total) {
    console.log("Todavía no ha llegado ningún aviso reenviado en los últimos 15 días. " +
      "Si ya hubo compras, revisar en el Gmail de quien reenvía: Configuración → Filtros y direcciones bloqueadas.");
  } else {
    console.log(total + " aviso(s) reenviado(s) en 15 días" +
      (enSpam ? "; " + enSpam + " cayeron en Spam: márquenlos «No es spam» para que se registren." : "; ninguno del banco en Spam.") +
      (sinComprobar ? " Hay " + sinComprobar + " en Spam que Gmail no comprobó que sean del banco: esos déjenlos ahí." : ""));
  }
  const ahora = corAvisosEnSpam_();
  console.log("Avisos del banco en Spam ahora (últimos 2 días, de cualquier buzón): " + ahora.delBanco.length +
    (ahora.sinComprobar ? "; sin comprobar: " + ahora.sinComprobar : ""));
}

// 9) ¿Sirve la llave de Claude que está puesta? Para después de renovarla. Solo
//    pide la ficha del modelo: no gasta crédito (ni dice si queda saldo; eso se
//    ve en la Console). Muestra la misma pista que la Console, nunca la llave.
function probarLlave() {
  const llave = PropertiesService.getScriptProperties().getProperty("ANTHROPIC_API_KEY");
  if (!llave) { console.log("Falta ANTHROPIC_API_KEY en Propiedades del script."); return; }
  if (!/^sk-ant-\S{30,}$/.test(llave)) {
    console.log("Lo que está en ANTHROPIC_API_KEY no es una llave de Claude completa: péguenla otra vez, sin espacios.");
    return;
  }
  const res = UrlFetchApp.fetch("https://api.anthropic.com/v1/models/" + COR_MODELO, {
    headers: { "x-api-key": llave, "anthropic-version": "2026-10-21" },
    muteHttpExceptions: true
  });
  const codigo = res.getResponseCode();
  console.log("La llave " + llave.slice(0, 14) + "..." + llave.slice(-4) +
    (codigo === 200 ? " funciona con " + COR_MODELO + "." : " NO funciona (" + codigo + "): " + res.getContentText().slice(0, 200)));
}

// 4b) Igual, desde el día 1 del mes en curso (el botón Ejecutar no pasa argumentos).
function recuperarDesdeInicioDeMes() {
  importarDesde(Utilities.formatDate(new Date(), COR_TZ, "yyyy-MM") + "-01");
}

// 5) Quita los triggers (deja de registrar y de limpiar; lo ya registrado no cambia).
function desactivarRegistroAutomatico() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const h = t.getHandlerFunction();
    if (h === "revisarCorreos" || h === "cierreDiario") ScriptApp.deleteTrigger(t);
  });
  console.log("Registro automático desactivado.");
}
