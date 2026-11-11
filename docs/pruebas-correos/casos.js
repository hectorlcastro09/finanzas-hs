// Pruebas del registro automático (docs/correos-automaticos.gs) SIN tocar datos reales:
// corren el script contra un Gmail y un Firestore de mentira (simulador.js).
//   node docs/pruebas-correos/casos.js docs/correos-automaticos.gs
// Debe terminar en «todo bien». Los correos, tarjetas y cuentas son inventados.
const fs = require("fs");
const { crearMundo, bacTarjeta, bacCuenta, daviTarjeta } = require("./simulador.js");
const fuente = fs.readFileSync(process.argv[2], "utf8");
const esNuevo = /corMismoAviso_/.test(fuente);
const SONIA = "soniag.chinchilla@gmail.com";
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

if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
console.log((esNuevo ? "NUEVO" : "ACTUAL") + ": " + (fallos ? fallos + " fallo(s)" : "todo bien"));
