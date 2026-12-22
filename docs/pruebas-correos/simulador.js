// Simulación local de Correos.gs: Gmail, Firestore, propiedades, correo y API de
// Claude de mentira. mundo.claude(responder) pone la llave y contesta por Claude.
const fs = require("fs");
const vm = require("vm");

const BASE = "https://firestore.googleapis.com/v1/projects/flujo-matrimonial/databases/(default)/documents/hogar/principal";
const NOMBRE = "projects/flujo-matrimonial/databases/(default)/documents/hogar/principal";
const TZ_MS = 6 * 3600000;

function tip(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(tip) } };
  if (typeof v === "object") { const f = {}; for (const k in v) f[k] = tip(v[k]); return { mapValue: { fields: f } }; }
  return { stringValue: String(v) };
}
function untip(v) {
  if (v == null) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return "T:" + v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(untip);
  if ("mapValue" in v) { const o = {}; const f = v.mapValue.fields || {}; for (const k in f) o[k] = untip(f[k]); return o; }
  return null;
}
function cmpVal(a, b) {
  const x = "timestampValue" in a ? Date.parse(a.timestampValue) : ("stringValue" in a ? a.stringValue : Number(a.doubleValue ?? a.integerValue));
  const y = "timestampValue" in b ? Date.parse(b.timestampValue) : ("stringValue" in b ? b.stringValue : Number(b.doubleValue ?? b.integerValue));
  return x < y ? -1 : x > y ? 1 : 0;
}

function crearMundo(fuente) {
  const db = new Map();            // "/coleccion/id" → fields tipados
  const buzon = [];                // mensajes de Gmail
  const props = new Map();
  const correos = [];
  const logs = [];
  const llamadas = { firestore: 0, gmailList: 0, gmailGet: 0, claude: [] };
  let responder = null;            // cuerpo de la petición → { codigo, stop, texto }
  const llaves = {};               // llave → código con que responde la API de modelos

  const resp = (codigo, cuerpo) => ({
    getResponseCode: () => codigo,
    getContentText: () => (typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo))
  });
  const docJson = (ruta) => ({ name: NOMBRE + ruta, fields: db.get(ruta) });

  function firestore(ruta, params) {
    llamadas.firestore++;
    const metodo = String(params.method || "get").toLowerCase();
    const cuerpo = params.payload ? JSON.parse(params.payload) : null;
    if (ruta === ":runQuery") {
      const q = cuerpo.structuredQuery;
      const col = "/" + q.from[0].collectionId + "/";
      const filtros = q.where ? (q.where.compositeFilter ? q.where.compositeFilter.filters.map(f => f.fieldFilter) : [q.where.fieldFilter]) : [];
      let docs = [...db.keys()].filter(k => k.startsWith(col) && k.slice(col.length).indexOf("/") < 0);
      docs = docs.filter(k => filtros.every(f => {
        const v = db.get(k)[f.field.fieldPath];
        if (!v) return false;
        const c = cmpVal(v, f.value);
        return f.op === "GREATER_THAN_OR_EQUAL" ? c >= 0 : f.op === "LESS_THAN_OR_EQUAL" ? c <= 0
          : f.op === "LESS_THAN" ? c < 0 : f.op === "EQUAL" ? c === 0 : (() => { throw new Error("op " + f.op); })();
      }));
      if (q.orderBy) {
        const campo = q.orderBy[0].field.fieldPath;
        docs = docs.filter(k => db.get(k)[campo]).sort((a, b) => cmpVal(db.get(a)[campo], db.get(b)[campo]));
      }
      if (q.limit) docs = docs.slice(0, q.limit);
      return resp(200, docs.length ? docs.map(k => ({ document: docJson(k), readTime: "x" })) : [{ readTime: "x" }]);
    }
    const [camino, consulta] = ruta.split("?");
    const seg = camino.split("/").filter(Boolean);
    const qs = new URLSearchParams(consulta || "");
    if (seg.length === 1) {                       // colección
      if (metodo === "get") {
        const pre = "/" + seg[0] + "/";
        const docs = [...db.keys()].filter(k => k.startsWith(pre)).map(docJson);
        return resp(200, { documents: docs });
      }
      if (metodo === "post") {
        const id = qs.get("documentId");
        const k = "/" + seg[0] + "/" + id;
        if (db.has(k)) return resp(409, { error: { status: "ALREADY_EXISTS" } });
        db.set(k, cuerpo.fields || {});
        return resp(200, docJson(k));
      }
    }
    if (seg.length === 2) {                       // documento
      const k = "/" + seg.join("/");
      if (metodo === "get") return db.has(k) ? resp(200, docJson(k)) : resp(404, { error: {} });
      if (metodo === "patch") {
        const mascara = qs.getAll("updateMask.fieldPaths");
        const actual = Object.assign({}, db.get(k) || {});
        mascara.forEach(c => { if (cuerpo.fields && c in cuerpo.fields) actual[c] = cuerpo.fields[c]; else delete actual[c]; });
        db.set(k, actual);
        return resp(200, docJson(k));
      }
      if (metodo === "delete") { db.delete(k); return resp(200, {}); }
    }
    throw new Error("Firestore falso: no sé " + metodo + " " + ruta);
  }

  function coincide(m, q, incluirSpam) {
    const de = (q.match(/from:(\S+)/) || [])[1];
    const asunto = (q.match(/subject:"([^"]+)"/) || [])[1];
    const after = (q.match(/after:(\d+)/) || [])[1];
    const nuevo = (q.match(/newer_than:(\d+)d/) || [])[1];
    const soloSpam = /in:spam/.test(q);
    const spam = m.labelIds.includes("SPAM"), trash = m.labelIds.includes("TRASH");
    if (soloSpam && !spam) return false;
    if (!soloSpam && !incluirSpam && (spam || trash)) return false;
    if (de && m.headers.From.toLowerCase().indexOf(de.toLowerCase()) < 0) return false;
    if (asunto && m.headers.Subject.toLowerCase().indexOf(asunto.toLowerCase()) < 0) return false;
    if (after && m.internalDate / 1000 <= Number(after)) return false;
    if (nuevo && m.internalDate < Date.now() - Number(nuevo) * 86400000) return false;
    return true;
  }

  const ctx = {
    console: { log: (...a) => logs.push(a.join(" ")), warn: (...a) => logs.push("WARN " + a.join(" ")), error: (...a) => logs.push("ERROR " + a.join(" ")) },
    UrlFetchApp: {
      fetch(url, params) {
        if (url.startsWith(BASE)) return firestore(url.slice(BASE.length), params);
        if (url === "https://api.anthropic.com/v1/messages" && responder) {
          const cuerpo = JSON.parse(params.payload);
          llamadas.claude.push({ cuerpo, headers: params.headers });
          const r = responder(cuerpo);
          return resp(r.codigo || 200, r.codigo && r.codigo !== 200 ? { type: "error", error: { type: "api_error" } }
            : { stop_reason: r.stop || "end_turn", content: [{ type: "thinking", thinking: "" },
              { type: "text", text: typeof r.texto === "string" ? r.texto : JSON.stringify(r.texto) }] });
        }
        if (/^https:\/\/api\.anthropic\.com\/v1\/models\/[\w-]+$/.test(url)) {
          const codigo = llaves[params.headers["x-api-key"]] || 401;
          return resp(codigo, codigo === 200 ? { type: "model" } : { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
        }
        throw new Error("fetch inesperado: " + url);
      }
    },
    Gmail: { Users: { Messages: {
      list(_yo, o) {
        llamadas.gmailList++;
        const ms = buzon.filter(m => coincide(m, o.q, !!o.includeSpamTrash)).sort((a, b) => b.internalDate - a.internalDate);
        return { messages: ms.slice(0, o.maxResults || 100).map(m => ({ id: m.id })) };
      },
      get(_yo, id, o) {
        llamadas.gmailGet++;
        const m = buzon.find(x => x.id === id);
        if (!m) throw new Error("no existe " + id);
        // un encabezado puede venir varias veces (lista): en el orden del correo
        const headers = Object.keys(m.headers).flatMap(n => [].concat(m.headers[n]).map(value => ({ name: n, value })));
        if (o && o.format === "metadata") {
          const quiero = (o.metadataHeaders || []).map(s => s.toLowerCase());
          return { id, labelIds: m.labelIds, internalDate: String(m.internalDate), payload: { headers: headers.filter(h => quiero.includes(h.name.toLowerCase())) } };
        }
        return { id, labelIds: m.labelIds, internalDate: String(m.internalDate), payload: {
          mimeType: "multipart/alternative", headers,
          parts: [{ mimeType: "text/html", headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }],
            body: { data: Buffer.from(m.html, "utf8").toString("base64url") } }] } };
      }
    } } },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => { props.set(k, String(v)); },
      deleteProperty: k => { props.delete(k); }
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    MailApp: { sendEmail(a, b, c) { correos.push(typeof a === "object" ? a : { to: a, subject: b, body: c }); } },
    ScriptApp: { getOAuthToken: () => "tok", getProjectTriggers: () => [], newTrigger: () => { throw new Error("no"); } },
    Utilities: {
      formatDate(d, _tz, fmt) {
        const l = new Date(d.getTime() - TZ_MS);
        const p = n => String(n).padStart(2, "0");
        return fmt.replace(/yyyy|MM|dd|HH|mm|ss/g, t => ({ yyyy: l.getUTCFullYear(), MM: p(l.getUTCMonth() + 1), dd: p(l.getUTCDate()),
          HH: p(l.getUTCHours()), mm: p(l.getUTCMinutes()), ss: p(l.getUTCSeconds()) })[t]);
      },
      base64Decode: s => Array.from(Buffer.from(s, "base64")),
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes).toString("utf8") })
    }
  };
  vm.createContext(ctx);
  vm.runInContext(fuente + "\n;globalThis.__api = { revisarCorreos, cierreDiario, probarLecturaCorreos, COR_FUENTES," +
    " probarAvisosReenviados: (typeof probarAvisosReenviados === 'function' ? probarAvisosReenviados : null)," +
    " probarLlave: (typeof probarLlave === 'function' ? probarLlave : null) };", ctx, { filename: "Correos.gs" });

  // --- semillas ---
  const set = (ruta, obj) => { const f = {}; for (const k in obj) f[k] = tip(obj[k]); db.set(ruta, f); };
  set("/config/app", { notifUrl: "https://x", notifSecret: "s", notifUmbral: 1000, presupuestoMensual: 100000, tasaCambioActual: 24.6 });
  ["Restaurante", "Supermercado", "Combustible", "Gastos médicos", "Otros"].forEach((n, i) => set("/categorias/c" + i, { nombre: n }));
  props.set("corDesde", String(Date.now() - 5 * 86400000));

  return {
    db, buzon, props, correos, logs, llamadas, llaves, set, api: ctx.__api,
    correr() { this.api.revisarCorreos(); },
    olvidarIds() { props.delete("corProcesados"); },
    claude(fn) { responder = fn; props.set("ANTHROPIC_API_KEY", "llave-de-mentira"); },
    ver(col) {
      const pre = "/" + col + "/";
      return [...db.keys()].filter(k => k.startsWith(pre)).sort().map(k => {
        const o = { id: k.slice(pre.length) }; const f = db.get(k);
        for (const c in f) o[c] = untip(f[c]);
        return o;
      });
    },
    estado() { const f = db.get("/config/auto"); return f ? { resumen: untip(f.ultimoResumen), error: untip(f.ultimoError), cierre: f.cierreResumen ? untip(f.cierreResumen) : undefined } : null; }
  };
}

// ---------- correos de ejemplo ----------
const HN = d => { const l = new Date(d.getTime() - TZ_MS); const p = n => String(n).padStart(2, "0");
  return { y: l.getUTCFullYear(), mo: p(l.getUTCMonth() + 1), d: p(l.getUTCDate()), h: p(l.getUTCHours()), mi: p(l.getUTCMinutes()), s: p(l.getUTCSeconds()) }; };
let serie = 0;
// Lo que anota Gmail al recibir: si comprobó o no que salió del dominio del banco
const AUTENTICO = (dominio, reenviado) => "mx.google.com;\r\n       dkim=pass header.i=@" + dominio + " header.s=s1 header.b=AbCd12;\r\n" +
  (reenviado ? "       arc=pass (i=1 spf=pass spfdomain=" + dominio + " dkim=pass dkdomain=" + dominio + " dmarc=pass fromdomain=" + dominio + ");\r\n" : "") +
  "       spf=pass (google.com: domain of avisos@" + dominio + " designates 192.0.2.7 as permitted sender) smtp.mailfrom=avisos@" + dominio + ";\r\n" +
  "       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=" + dominio;
const FALSO = "mx.google.com;\r\n       spf=pass (google.com: domain of x@malo.example designates 192.0.2.66 as permitted sender) smtp.mailfrom=x@malo.example;\r\n" +
  "       dmarc=fail (p=REJECT sp=REJECT dis=QUARANTINE) header.from=baccredomatic.com";
function bacTarjeta({ cuando, comercio, monto, tarjeta = "MASTERCARD 1111", estado = "Aprobada", para = "titular@ejemplo.com", reenviadoDe = null, etiquetas = ["INBOX"], llega = null, id = null, comprobado = null }) {
  const t = HN(cuando);
  const html = `<html><head><style>td{color:red}</style></head><body><table><tr><td><h2>BAC Credomatic Informa:</h2></td></tr>
<tr><td><h2>${tarjeta}</h2></td></tr><tr><td><p>Estimado cliente, notificamos que se ha realizado la siguiente transacci&oacute;n con su tarjeta. A continuaci&oacute;n el detalle de la misma.</p></td></tr>
<tr><td><b>Detalles del movimiento:</b></td></tr></table>
<table><tr><th>Comercio</th><th>Monto</th></tr><tr><td>${comercio}</td><td>${monto}</td></tr></table>
<table><tr><th>Horario</th></tr><tr><td>${t.y}/${t.mo}/${t.d}-${t.h}:${t.mi}:${t.s}</td></tr></table>
<table><tr><th>Tipo de compra</th><th>Estado</th></tr><tr><td>Tarjeta Presente</td><td>${estado}</td></tr></table></body></html>`;
  const headers = { "Authentication-Results": comprobado || AUTENTICO("baccredomatic.com", !!reenviadoDe),
    From: "BAC Credomatic <notificacion_hn@baccredomatic.com>", To: para, Subject: "BAC Credomatic Informa" };
  if (reenviadoDe) { headers["X-Forwarded-To"] = "titular@ejemplo.com"; headers["X-Forwarded-For"] = reenviadoDe + " titular@ejemplo.com"; }
  return { id: id || "m" + String(++serie).padStart(15, "0"), internalDate: (llega || new Date(cuando.getTime() + 20000)).getTime(), labelIds: etiquetas, headers, html };
}
function bacCuenta({ cuando, monto, cuenta = "2222", para = "titular@ejemplo.com", reenviadoDe = null, id = null }) {
  const t = HN(cuando);
  const html = `<html><body><table><tr><td>Hola CLIENTE ,</td></tr><tr><td>Se ha realizado una transacci&oacute;n por</td><td>LPS ${monto}</td></tr></table>
<p>Estimado(a) CLIENTE BAC Credomatic le informa que se ha realizado una transacci&oacute;n en su cuenta en LPS, n&uacute;mero *****${cuenta}, por un monto de ${monto} LPS.</p>
<table><tr><td>Fecha</td><td>${t.d}/${t.mo}/${t.y} a las ${t.h}:${t.mi}:${t.s}</td></tr><tr><td>Monto enviado</td><td>${monto} LPS.</td></tr></table></body></html>`;
  const headers = { From: "BAC Honduras <alerta@baccredomatic.com>", To: para, Subject: "Notificación Movimiento Monetario" };
  if (reenviadoDe) headers["X-Forwarded-For"] = reenviadoDe + " titular@ejemplo.com";
  return { id: id || "m" + String(++serie).padStart(15, "0"), internalDate: cuando.getTime() + 20000, labelIds: ["INBOX"], headers, html };
}
function daviTarjeta({ cuando, comercio, monto, tarjeta = "4444" }) {
  const html = `<html><body><p>Le informamos que su tarjeta Davivienda No. ${tarjeta} fue utilizada recientemente en ${comercio} HN, por un monto de ${monto} Lempiras.</p></body></html>`;
  return { id: "m" + String(++serie).padStart(15, "0"), internalDate: cuando.getTime(), labelIds: ["INBOX"],
    headers: { From: "Davivienda <honduras.alertastarjetas@davivienda.com.hn>", To: "titular@ejemplo.com", Subject: "Notificación de transacción" }, html };
}

module.exports = { crearMundo, bacTarjeta, bacCuenta, daviTarjeta, tip, AUTENTICO, FALSO };
