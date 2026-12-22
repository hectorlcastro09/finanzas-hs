// Pruebas del registro automático (docs/correos-automaticos.gs) SIN tocar datos reales:
// corren el script contra un Gmail y un Firestore de mentira (simulador.js).
//   node docs/pruebas-correos/casos.js docs/correos-automaticos.gs
// Debe terminar en «todo bien». Los correos, tarjetas y cuentas son inventados.
const fs = require("fs");
const { crearMundo, bacTarjeta, bacCuenta, daviTarjeta, AUTENTICO, FALSO } = require("./simulador.js");
const fuente = fs.readFileSync(process.argv[2], "utf8");
const esNuevo = /corMismoAviso_/.test(fuente);
// el buzón que reenvía sus avisos, tal como está en COR_BUZONES del script
const SONIA = (fuente.match(/correo: "([^"]+)", nombre: "Sonia"/) || [])[1] || "otro@ejemplo.com";
const hace = min => new Date(Math.floor((Date.now() - min * 60000) / 1000) * 1000);
const out = {};
let fallos = 0;
const ok = (caso, cond, msg) => { if (!cond) { fallos++; console.log("  ✗ " + caso + ": " + msg); } };
const resumen = m => ({
  tx: m.ver("transacciones").map(t => [t.id, t.monto, t.cuenta, t.categoria, t.origen || "mano", t.comercio || "", t.tarjeta || "", t.gmailId || "", t.vinculadoCorreo ? "vinc" : "", t.buzon || ""].join("|")),
  pend: m.ver("pendientes").map(p => [p.id, p.monto, p.cuenta, p.comercio || p.detalle, p.posibleDuplicadoDe || "", p.buzon || ""].join("|")),
  papelera: m.ver("papelera").map(p => p.id + "|" + p._motivo.slice(0, 30)),
  estado: m.estado(), correos: m.correos.map(c => c.subject)
});
const manual = (m, id, o) => m.set("/transacciones/" + id, Object.assign({ tipo: "egreso", persona: "hs", moneda: "HNL", montoOriginal: o.monto,
  categoria: "Restaurante", descripcion: "a mano", metodoPago: "tarjeta_credito", cuenta: "BAC Credomatic", creadoPor: "hs", creadoEn: new Date() }, o));

// ---- T1: aviso directo de Héctor → 1 egreso
{ const m = crearMundo(fuente); const c = hace(30);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "DENNYS 3", monto: "L 1250.50" }));
  m.correr(); const r = out.T1 = resumen(m);
  ok("T1", r.tx.length === 1 && r.pend.length === 0, "esperaba 1 egreso");
  ok("T1", m.ver("transacciones")[0].fecha === "T:" + c.toISOString(), "fecha del banco");
  ok("T1", r.correos.length === 1 && /Egreso de L 1,250.50/.test(r.correos[0]), "aviso > umbral");
  ok("T1", !m.ver("transacciones")[0].buzon, "sin buzón (directo)");
  // T2: mismo correo otra vez (se olvidan los ids) → no duplica
  m.olvidarIds(); m.correr(); out.T2 = resumen(m);
  ok("T2", out.T2.tx.length === 1, "no debe duplicar el mismo correo");
}
// ---- T3: ya anotado a mano (exacto) → se enlaza
{ const m = crearMundo(fuente); const c = hace(60);
  manual(m, "man1", { monto: 850, fecha: new Date(c.getTime() + 3 * 3600000) });
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "SUPER X", monto: "L 850" }));
  m.correr(); const r = out.T3 = resumen(m);
  ok("T3", r.tx.length === 1 && /vinc/.test(r.tx[0]) && r.pend.length === 0, "debe enlazar, no crear");
}
// ---- T4: parecido (±L1) → por confirmar con pista
{ const m = crearMundo(fuente); const c = hace(60);
  manual(m, "man1", { monto: 464, fecha: c });
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "PACER", monto: "L 464.11" }));
  m.correr(); const r = out.T4 = resumen(m);
  ok("T4", r.tx.length === 1 && r.pend.length === 1 && /man1/.test(r.pend[0]), "pendiente con pista");
}
// ---- T5: débito de cuenta → por confirmar ; T6: rechazada → nada
{ const m = crearMundo(fuente);
  m.buzon.push(bacCuenta({ cuando: hace(40), monto: "400.00" }));
  m.buzon.push(bacTarjeta({ cuando: hace(35), comercio: "TIENDA", monto: "L 99", estado: "Rechazada" }));
  m.correr(); const r = out.T5 = resumen(m);
  ok("T5", r.tx.length === 0 && r.pend.length === 1, "1 pendiente, 0 egresos");
}
// ---- T17: Davivienda sin cambios (dos compras iguales el mismo minuto siguen siendo dos)
{ const m = crearMundo(fuente); const c = hace(50);
  m.buzon.push(daviTarjeta({ cuando: c, comercio: "PACER STORE", monto: "464.11" }));
  m.buzon.push(daviTarjeta({ cuando: c, comercio: "PACER STORE", monto: "464.11" }));
  m.correr(); const r = out.T17 = resumen(m);
  ok("T17", r.tx.length === 2, "Davivienda: 2 avisos = 2 egresos (sin hora exacta no se descarta nada)");
}
// ---- T7: aviso de Sonia reenviado → egreso con su tarjeta
{ const m = crearMundo(fuente); const c = hace(20);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "DISTRIBUIDORA K Y B", monto: "L 1810", tarjeta: "AMEX 3333", para: SONIA, reenviadoDe: SONIA }));
  m.correr(); const r = out.T7 = resumen(m);
  ok("T7", r.tx.length === 1 && /AMEX 3333/.test(r.tx[0]), "1 egreso con la tarjeta de Sonia");
  if (esNuevo) {
    ok("T7", /\|Sonia$/.test(r.tx[0]), "buzón = Sonia");
    ok("T7", m.correos.length === 1 && /correo de Sonia/.test(m.correos[0].body), "el aviso dice de quién es");
  }
}
// ---- T8: el MISMO cargo llega directo y reenviado → 1 solo
{ const m = crearMundo(fuente); const c = hace(25);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "FARMACIA Z", monto: "L 300", tarjeta: "AMEX 3333", para: SONIA }));
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "FARMACIA Z", monto: "L 300", tarjeta: "AMEX 3333", para: SONIA, reenviadoDe: SONIA }));
  m.correr(); const r = out.T8 = resumen(m);
  if (esNuevo) { ok("T8", r.tx.length === 1, "repetido no debe contar doble");
    ok("T8", /repetido/.test(r.estado.resumen), "el estado lo menciona"); }
  // otra corrida: nada cambia
  m.correr(); if (esNuevo) ok("T8", m.ver("transacciones").length === 1, "2.ª corrida estable");
}
// ---- T9: repetido cuando el primero se enlazó a lo anotado a mano
{ const m = crearMundo(fuente); const c = hace(25);
  manual(m, "man1", { monto: 300, fecha: new Date(c.getTime() - 3600000) });
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "FARMACIA Z", monto: "L 300" }));
  m.correr();
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "FARMACIA Z", monto: "L 300", reenviadoDe: SONIA }));
  m.correr(); const r = out.T9 = resumen(m);
  if (esNuevo) ok("T9", r.tx.length === 1 && /vinc/.test(r.tx[0]), "sigue 1 (el de mano, enlazado)");
}
// ---- T10: débito de cuenta repetido → 1 pendiente ; T11: tarjeta parecida repetida → 1 pendiente
{ const m = crearMundo(fuente); const c = hace(25), c2 = hace(45);
  m.buzon.push(bacCuenta({ cuando: c, monto: "400.00" }));
  m.buzon.push(bacCuenta({ cuando: c, monto: "400.00", reenviadoDe: SONIA }));
  manual(m, "man1", { monto: 464, fecha: c2 });
  m.buzon.push(bacTarjeta({ cuando: c2, comercio: "PACER", monto: "L 464.11" }));
  m.buzon.push(bacTarjeta({ cuando: c2, comercio: "PACER", monto: "L 464.11" }));
  m.correr(); const r = out.T10 = resumen(m);
  if (esNuevo) ok("T10", r.pend.length === 2 && r.tx.length === 1, "1 pendiente de cuenta + 1 de tarjeta (no 4)");
}
// ---- T12/T13: NO son repetidos → se cuentan todos
{ const m = crearMundo(fuente); const c = hace(25);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "CAFE W", monto: "L 85" }));
  m.buzon.push(bacTarjeta({ cuando: new Date(c.getTime() + 2000), comercio: "CAFE W", monto: "L 85" }));          // 2 s después
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "CAFE W", monto: "L 85", tarjeta: "AMEX 3333", para: SONIA, reenviadoDe: SONIA }));  // otra tarjeta
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "CAFE W", monto: "L 86" }));                                       // otro monto
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "CAFE V", monto: "L 85" }));                                       // otro comercio
  m.buzon.push(bacCuenta({ cuando: c, monto: "400.00", cuenta: "2222" }));
  m.buzon.push(bacCuenta({ cuando: c, monto: "400.00", cuenta: "7777", para: SONIA, reenviadoDe: SONIA }));          // otra cuenta
  m.correr(); const r = out.T12 = resumen(m);
  ok("T12", r.tx.length === 5 && r.pend.length === 2, "5 egresos y 2 pendientes distintos (hay " + r.tx.length + " y " + r.pend.length + ")");
}
// ---- T14: cierre diario deja el de mano; luego llega el aviso repetido
{ const m = crearMundo(fuente); const c = hace(120);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "LIBRERIA Q", monto: "L 500", tarjeta: "AMEX 3333", para: SONIA, reenviadoDe: SONIA }));
  m.correr();
  manual(m, "man1", { monto: 500, fecha: new Date(c.getTime() + 3600000), creadoEn: new Date() });
  m.api.cierreDiario();
  const r1 = resumen(m);
  ok("T14", r1.tx.length === 1 && /^man1/.test(r1.tx[0]) && /vinc/.test(r1.tx[0]) && r1.papelera.length === 1, "cierre: queda el de mano");
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "LIBRERIA Q", monto: "L 500", tarjeta: "AMEX 3333", para: SONIA }));
  m.correr(); const r = out.T14 = resumen(m);
  if (esNuevo) ok("T14", r.tx.length === 1, "el repetido no vuelve a entrar");
}
// ---- T15: aviso reenviado que cayó en Spam → no se registra, el cierre avisa
{ const m = crearMundo(fuente); const c = hace(30);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "TIENDA S", monto: "L 700", tarjeta: "AMEX 3333", para: SONIA, reenviadoDe: SONIA, etiquetas: ["SPAM"] }));
  m.correr(); m.api.cierreDiario(); const r = out.T15 = resumen(m);
  ok("T15", r.tx.length === 0, "lo de Spam no se registra");
  if (esNuevo) { ok("T15", r.correos.length === 1 && /1 aviso\(s\) en Spam/.test(r.correos[0]), "correo del cierre avisa Spam");
    ok("T15", /Spam/.test(r.estado.cierre), "estado del cierre avisa Spam");
    m.logs.length = 0; m.api.probarAvisosReenviados(); out.T15.logs = m.logs.slice();
    ok("T15", m.logs.some(l => /EN SPAM/.test(l)) && m.logs.some(l => /1 cayeron en Spam/.test(l)), "la utilidad lo dice"); }
  // al marcar «No es spam» entra solo
  m.buzon[0].labelIds = ["INBOX"]; m.correr();
  ok("T15", m.ver("transacciones").length === 1, "al salir de Spam, entra");
}
// ---- T16: cierre sin nada que avisar → sin correo
{ const m = crearMundo(fuente); m.api.cierreDiario(); out.T16 = resumen(m);
  ok("T16", m.correos.length === 0, "sin correo si no hubo nada"); }

// ====== ¿Gasto de la familia o del trabajo? ======
const regla = (m, clave) => m.ver("reglas").find(r => r.id === clave);
// ---- T18: comercio nuevo y normal → entra solo, con su categoría
{ const m = crearMundo(fuente);
  m.claude(() => ({ texto: { categoria: "Restaurante", ambito: "personal", motivo: "" } }));
  m.buzon.push(bacTarjeta({ cuando: hace(30), comercio: "CAFE NUEVO", monto: "L 120" }));
  m.correr(); const r = out.T18 = resumen(m);
  ok("T18", r.tx.length === 1 && /Restaurante/.test(r.tx[0]) && r.pend.length === 0, "entra directo con categoría");
  ok("T18", regla(m, "CAFE_NUEVO") && regla(m, "CAFE_NUEVO").origen === "ia" && !regla(m, "CAFE_NUEVO").ambito, "recuerda la categoría y nada más");
  const { cuerpo, headers } = m.llamadas.claude[0];
  ok("T18", !("temperature" in cuerpo) && headers["anthropic-version"] === "2026-10-21", "petición válida para la versión de la API");
  ok("T18", cuerpo.output_config.format.schema.required.join() === "categoria,ambito,motivo", "pide categoría, ámbito y motivo");
  // la segunda compra ahí ya no pregunta a Claude
  m.buzon.push(bacTarjeta({ cuando: hace(20), comercio: "CAFE NUEVO", monto: "L 90" }));
  m.correr(); ok("T18", m.llamadas.claude.length === 1 && m.ver("transacciones").length === 2, "la segunda usa la regla");
}
// ---- T19: señal de trabajo → por confirmar, con pista y categoría sugerida
{ const m = crearMundo(fuente); const c = hace(30);
  m.claude(() => ({ texto: { categoria: "Gastos médicos", ambito: "duda", motivo: "Vende equipo para clínicas" } }));
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "DEPOSITO DENTAL Q", monto: "L 3480.50", tarjeta: "AMEX 3333", para: SONIA, reenviadoDe: SONIA }));
  m.correr(); const r = out.T19 = resumen(m); const p = m.ver("pendientes")[0];
  ok("T19", r.tx.length === 0 && r.pend.length === 1, "no suma hasta que respondan");
  ok("T19", p && p.motivo === "trabajo" && p.pista === "Vende equipo para clínicas" && p.categoriaSugerida === "Gastos médicos" && p.buzon === "Sonia", "motivo, pista y categoría");
  ok("T19", m.correos.length === 0, "sin aviso de egreso todavía");
  // el mismo cargo en otro correo no crea otro; otra compra ahí también pregunta, sin llamar a Claude
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "DEPOSITO DENTAL Q", monto: "L 3480.50", tarjeta: "AMEX 3333", para: SONIA }));
  m.correr(); ok("T19", m.ver("pendientes").length === 1, "repetido: sigue 1");
  m.buzon.push(bacTarjeta({ cuando: hace(10), comercio: "DEPOSITO DENTAL Q", monto: "L 200" }));
  m.correr(); ok("T19", m.ver("pendientes").length === 2 && m.llamadas.claude.length === 1, "otra compra ahí también pregunta");
}
// ---- T20: ya respondieron en la app
{ const m = crearMundo(fuente);
  m.claude(() => { throw new Error("no debía preguntar"); });
  m.set("/reglas/DEPOSITO_DENTAL_Q", { comercio: "DEPOSITO DENTAL Q", categoria: "Gastos médicos", origen: "usuario", ambito: "personal", ambitoVia: "usuario" });
  m.set("/reglas/REPUESTOS_Q", { comercio: "REPUESTOS Q", categoria: "Otros", origen: "usuario", ambito: "trabajo", ambitoVia: "usuario" });
  m.set("/reglas/SUPER_Q", { comercio: "SUPER Q", categoria: "Supermercado", origen: "ia" });
  m.buzon.push(bacTarjeta({ cuando: hace(40), comercio: "DEPOSITO DENTAL Q", monto: "L 100" }));
  m.buzon.push(bacTarjeta({ cuando: hace(35), comercio: "REPUESTOS Q", monto: "L 200" }));
  m.buzon.push(bacTarjeta({ cuando: hace(30), comercio: "SUPER Q", monto: "L 300" }));
  m.correr(); const r = out.T20 = resumen(m);
  ok("T20", r.tx.length === 2 && r.tx.some(t => /DEPOSITO DENTAL Q/.test(t)) && r.tx.some(t => /SUPER Q/.test(t)), "«es nuestro» y lo de siempre entran solos");
  ok("T20", r.pend.length === 1 && /REPUESTOS Q/.test(r.pend[0]) && /La última vez/.test(m.ver("pendientes")[0].pista), "«del trabajo» vuelve a preguntar, con esa pista");
}
// ---- T21: regla solo con ámbito (sin categoría): Claude pone la categoría y manda lo que ustedes dijeron
{ const m = crearMundo(fuente);
  m.claude(c => ({ texto: { categoria: "Otros", ambito: /NUESTRO Q/.test(c.messages[0].content) ? "duda" : "personal", motivo: "x" } }));
  m.set("/reglas/NUESTRO_Q", { comercio: "NUESTRO Q", ambito: "personal", ambitoVia: "usuario" });
  m.set("/reglas/TRABAJO_Q", { comercio: "TRABAJO Q", ambito: "trabajo", ambitoVia: "usuario" });
  m.buzon.push(bacTarjeta({ cuando: hace(40), comercio: "NUESTRO Q", monto: "L 100" }));
  m.buzon.push(bacTarjeta({ cuando: hace(35), comercio: "TRABAJO Q", monto: "L 200" }));
  m.correr(); const r = out.T21 = resumen(m);
  ok("T21", r.tx.length === 1 && /NUESTRO Q/.test(r.tx[0]) && r.pend.length === 1 && /TRABAJO Q/.test(r.pend[0]), "manda la respuesta de ustedes");
  ok("T21", regla(m, "NUESTRO_Q").ambito === "personal" && regla(m, "NUESTRO_Q").categoria === "Otros" && regla(m, "TRABAJO_Q").ambito === "trabajo", "no se pisa el ámbito");
  const s = m.llamadas.claude[0].cuerpo.system;
  ok("T21", /NUESTRO Q → era de la familia/.test(s) && /TRABAJO Q → era del trabajo/.test(s), "Claude ve lo que ya respondieron");
}
// ---- T22: Claude falla, declina o se corta → entra solo, sin categoría (nunca se pierde un gasto)
[["error 529", { codigo: 529 }], ["declinó", { stop: "refusal", texto: "" }], ["cortada", { stop: "max_tokens", texto: '{"categoria":"Rest' }],
  ["categoría inventada", { texto: { categoria: "Marcianos", ambito: "personal", motivo: "" } }]].forEach(([caso, respuesta]) => {
  const m = crearMundo(fuente); m.claude(() => respuesta);
  m.buzon.push(bacTarjeta({ cuando: hace(30), comercio: "TIENDA RARA", monto: "L 75" }));
  m.correr(); const r = resumen(m);
  ok("T22", r.tx.length === 1 && /Sin categoría/.test(r.tx[0]) && r.pend.length === 0 && !regla(m, "TIENDA_RARA"), caso + ": entra sin categoría");
});
// ---- T23: el motivo queda escrito en cada pendiente
{ const m = crearMundo(fuente); const c = hace(60);
  m.claude(() => ({ texto: { categoria: "Otros", ambito: "duda", motivo: "x" } }));
  manual(m, "man1", { monto: 464, fecha: c });
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "PACER", monto: "L 464.11" }));
  m.buzon.push(bacCuenta({ cuando: hace(20), monto: "400.00" }));
  m.correr(); const mot = m.ver("pendientes").map(p => p.motivo).sort().join();
  ok("T23", mot === "repetido,transferencia", "motivos: " + mot);
  ok("T23", /ya lo anotaron/.test(m.ver("pendientes").find(p => p.motivo === "repetido").pista), "en los parecidos manda la pista del que ya anotaron");
}
// ---- T24: «es otro gasto» → el cierre de la noche no quita ninguno
{ const m = crearMundo(fuente); const c = hace(180);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "CAFE W", monto: "L 85", id: "uno" }));
  m.correr();
  manual(m, "man1", { monto: 85, fecha: c, noEsElMismo: ["auto_uno"] });
  m.api.cierreDiario(); let r = out.T24 = resumen(m);
  ok("T24", r.tx.length === 2 && r.papelera.length === 0 && r.correos.length === 0, "anotado con «Registrar igual»: quedan los dos y no avisa");
  ok("T24", r.estado.cierre === "sin duplicados", "estado del cierre: " + r.estado.cierre);
  // llega otro cargo igual: ESE sí es el anotado a mano
  m.buzon.push(bacTarjeta({ cuando: new Date(c.getTime() + 600000), comercio: "CAFE W", monto: "L 85", id: "dos" }));
  m.correr(); r = resumen(m);
  ok("T24", r.tx.length === 2 && m.ver("transacciones").find(t => t.id === "man1").gmailId === "dos", "el segundo aviso sí se enlaza al de mano");
}
{ const m = crearMundo(fuente); const c = hace(180);
  // confirmado desde un «repetido» respondiendo que es otro (la marca va en el del banco)
  manual(m, "man1", { monto: 464, fecha: c, cuenta: "Efectivo" });
  m.set("/transacciones/auto_p", { tipo: "egreso", persona: "hs", moneda: "HNL", monto: 464.11, montoOriginal: 464.11, categoria: "Restaurante", cuenta: "BAC Credomatic",
    fecha: c, creadoEn: new Date(), origen: "correo", gmailId: "p", comercio: "PACER", noEsElMismo: ["man1"] });
  m.api.cierreDiario(); const r = resumen(m);
  ok("T24", r.tx.length === 2 && r.correos.length === 0, "parecidos ya respondidos: no los vuelve a preguntar");
}
// ---- T25: sin esa respuesta, el cierre sigue quitando el duplicado
{ const m = crearMundo(fuente); const c = hace(180);
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "CAFE W", monto: "L 85", id: "uno" })); m.correr();
  manual(m, "man1", { monto: 85, fecha: c, noEsElMismo: ["auto_otro"] });
  m.api.cierreDiario(); const r = out.T25 = resumen(m);
  ok("T25", r.tx.length === 1 && /^man1/.test(r.tx[0]) && r.papelera.length === 1, "la marca de OTRO aviso no lo protege");
  ok("T25", r.estado.cierre === "1 duplicado quitado", "estado del cierre: " + r.estado.cierre);
}

// ---- T26: lo que recuperaron de la papelera no se vuelve a quitar
{ const m = crearMundo(fuente); const c = hace(180);
  const dos = (extra) => { m.db.clear(); const t = new Date();
    manual(m, "a", { monto: 50, fecha: c, creadoEn: t }); manual(m, "b", Object.assign({ monto: 50, fecha: c, creadoEn: new Date(t.getTime() + 3000) }, extra)); m.api.cierreDiario(); return m.ver("transacciones").length; };
  ok("T26", dos({}) === 1, "doble toque: queda uno");
  ok("T26", dos({ recuperado: true }) === 2, "recuperado de la papelera: quedan los dos");
}

// ---- T27: a ese cargo ya le dijeron que no; llega otra copia del aviso → no vuelve a entrar
{ const m = crearMundo(fuente); const c = hace(90), c2 = hace(80), c3 = hace(70);
  // como lo deja la app: el pendiente (o el egreso) pasa entero a «papelera»
  const descartar = (col, id) => { const f = m.db.get("/" + col + "/" + id);
    m.set("/papelera/" + id, { _coleccion: col, _motivo: "x", _eliminadoEn: new Date() });
    m.db.set("/papelera/" + id, Object.assign({}, f, m.db.get("/papelera/" + id))); m.db.delete("/" + col + "/" + id); };
  m.claude(p => ({ texto: { categoria: "Otros", ambito: /REPUESTOS/.test(p.messages[0].content) ? "duda" : "personal", motivo: "x" } }));
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "REPUESTOS Q", monto: "L 900", id: "a1" }));      // por confirmar
  m.buzon.push(bacCuenta({ cuando: c2, monto: "400.00", id: "b1" }));                              // por confirmar
  m.buzon.push(bacTarjeta({ cuando: c3, comercio: "TIENDA Q", monto: "L 250", id: "c1" }));        // entró sola
  m.correr();
  ok("T27", m.ver("pendientes").length === 2 && m.ver("transacciones").length === 1, "punto de partida");
  descartar("pendientes", "auto_a1"); descartar("pendientes", "auto_b1"); descartar("transacciones", "auto_c1");
  m.buzon.push(bacTarjeta({ cuando: c, comercio: "REPUESTOS Q", monto: "L 900", id: "a2", reenviadoDe: SONIA }));
  m.buzon.push(bacCuenta({ cuando: c2, monto: "400.00", id: "b2", reenviadoDe: SONIA }));
  m.buzon.push(bacTarjeta({ cuando: c3, comercio: "TIENDA Q", monto: "L 250", id: "c2", reenviadoDe: SONIA }));
  m.correr(); const r = out.T27 = resumen(m);
  ok("T27", r.tx.length === 0 && r.pend.length === 0, "las copias no entran (hay " + r.tx.length + " y " + r.pend.length + ")");
  ok("T27", /3 aviso\(s\) repetido/.test(r.estado.resumen), "el estado lo dice: " + r.estado.resumen);
  // un cargo distinto en el mismo lugar sí entra
  m.buzon.push(bacTarjeta({ cuando: new Date(c3.getTime() + 60000), comercio: "TIENDA Q", monto: "L 250", id: "c3" }));
  m.correr(); ok("T27", m.ver("transacciones").length === 1, "otra compra igual un minuto después sí se cuenta");
}
// ---- T28: una imitación del banco en Spam: nunca se les pide sacarla de ahí
{ const enSpam = comprobado => ({ cuando: hace(30), comercio: "TIENDA S", monto: "L 700", etiquetas: ["SPAM"], comprobado });
  const cierre = (...avisos) => { const m = crearMundo(fuente); avisos.forEach(a => m.buzon.push(bacTarjeta(enSpam(a)))); m.api.cierreDiario(); return m; };
  // Gmail pone su veredicto arriba; lo que el correo traiga escrito queda debajo
  const imitaciones = { "no pasa DMARC": FALSO, "trae escrito un veredicto falso": [FALSO, AUTENTICO("baccredomatic.com")],
    "lo cuela en otro dato": FALSO.replace("smtp.mailfrom=x@malo.example", 'smtp.mailfrom="x; dmarc=pass header.from=baccredomatic.com"@malo.example'),
    "lo cuela cerrando el paréntesis": FALSO.replace("domain of x@", 'domain of "x) ; dmarc=pass header.from=baccredomatic.com (y"@'),
    "lo cuela como un dato más": FALSO.replace("domain of x@", 'domain of "x) ; dmarc=pass header.from=baccredomatic.com; (y"@'),
    "comprobado, pero de otro dominio": AUTENTICO("malo.example"), "otro dominio que termina igual": AUTENTICO("xbaccredomatic.com"),
    "el veredicto no es de Gmail": AUTENTICO("baccredomatic.com").replace("mx.google.com", "mx.malo.example") };
  Object.keys(imitaciones).forEach(k => { const m = cierre(imitaciones[k]);
    ok("T28", m.correos.length === 0 && /1 en Spam sin comprobar/.test(m.estado().cierre) && !/del banco en Spam/.test(m.estado().cierre), k + ": " + m.estado().cierre); });
  const m = cierre(FALSO, null); const cuerpo = (m.correos[0] || { body: "" }).body; out.T28 = { correo: cuerpo, estado: m.estado() };
  ok("T28", m.correos.length === 1 && /mandó 1 aviso/.test(cuerpo) && /OJO: también hay 1 correo que dice ser/.test(cuerpo), "uno bueno y uno falso: pide el bueno y advierte del otro");
  m.logs.length = 0; m.buzon.forEach(x => { x.headers.To = SONIA; }); m.api.probarAvisosReenviados();
  ok("T28", m.logs.some(l => /EN SPAM \(Gmail no comprobó/.test(l)) && m.logs.some(l => /1 cayeron en Spam/.test(l) && /esos déjenlos ahí/.test(l)), "la utilidad los distingue");
}
// ---- T29: el aviso no dice el comercio → entra sin categoría y no enseña nada
{ const m = crearMundo(fuente);
  m.claude(() => { throw new Error("no debía preguntar"); });
  m.set("/reglas/COMPRA_CON_TARJETA", { comercio: "Compra con tarjeta", categoria: "Restaurante", origen: "usuario", ambito: "trabajo", ambitoVia: "usuario" });
  manual(m, "man1", { monto: 60, fecha: hace(300) });
  m.buzon.push(bacTarjeta({ cuando: hace(300), comercio: "", monto: "L 60" }));      // se enlaza al anotado a mano
  m.buzon.push(bacTarjeta({ cuando: hace(30), comercio: "", monto: "L 75" }));
  m.correr(); const r = out.T29 = resumen(m);
  ok("T29", r.pend.length === 0 && r.tx.length === 2 && r.tx.some(t => /\|75\|.*Sin categoría\|correo\|Compra con tarjeta/.test(t)), "entra sin categoría y sin preguntar: " + r.tx.join(" / ") + r.pend.join());
  ok("T29", regla(m, "COMPRA_CON_TARJETA").actualizado === undefined, "no aprende de «Compra con tarjeta»");
}
// ---- T30: después de renovar la llave, dice si sirve; no gasta, no escribe y no la muestra
{ const larga = fin => ["sk", "ant", "de"].join("-") + "mentira".repeat(8) + fin;
  const probar = (puesta, codigo) => { const m = crearMundo(fuente); if (puesta) m.props.set("ANTHROPIC_API_KEY", puesta);
    if (codigo) m.llaves[puesta] = codigo;
    const antes = m.db.size; m.api.probarLlave();
    ok("T30", m.logs.length === 1 && (!puesta || !m.logs[0].includes(puesta.trim())), "un solo renglón y sin la llave completa: " + m.logs.join(" / "));
    ok("T30", m.llamadas.claude.length === 0 && m.db.size === antes, "no gasta ni escribe");
    return m.logs[0]; };
  out.T30 = [probar(larga("BUEN"), 200), probar(larga("MALA"), 401), probar(null), probar(larga("BUEN") + "\n", 200), probar("MiContraseña123")];
  ok("T30", /\.\.\.BUEN funciona con claude-/.test(out.T30[0]), "la buena: " + out.T30[0]);
  ok("T30", /\.\.\.MALA NO funciona \(401\)/.test(out.T30[1]), "la mala: " + out.T30[1]);
  ok("T30", /^Falta ANTHROPIC_API_KEY/.test(out.T30[2]), "sin llave: " + out.T30[2]);
  ok("T30", out.T30.slice(3).every(l => /no es una llave de Claude completa/.test(l)), "mal pegada: " + out.T30.slice(3).join(" / "));
}

if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
console.log((esNuevo ? "NUEVO" : "ACTUAL") + ": " + (fallos ? fallos + " fallo(s)" : "todo bien"));
