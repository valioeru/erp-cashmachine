"use strict";
// Un rând mutat de pe o factură emisă pe altă factură a clientului, după SmartBill (Vali, 21.12.2026, eMAG CSHM3482 / CSHM3492).
const path = require("path");
const fs = require("fs");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, { PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp" });
const lit = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
function csv(t) {
  const R = []; let c = "", r = [], q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { r.push(c); c = ""; }
    else if (ch === "\n") { r.push(c); R.push(r); r = []; c = ""; }
    else if (ch !== "\r") c += ch;
  }
  if (c !== "" || r.length) { r.push(c); R.push(r); }
  return R;
}
function q(sql, p) {
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  let out;
  try { out = execFileSync("psql", ["-X", "-q", "--csv", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 400) + "\n-> " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}
const unul = (sql, p) => { const r = q(sql, p); return r[0] ? Object.values(r[0])[0] : null; };

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  if (/(^|\/)mail$/.test(req)) return { configUtilizator: () => null, trimite: async () => { throw new Error("test: fără email"); } };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p),
  get: async (...p) => q(sql, p)[0] || null,
  run: async (...p) => {
    const s = String(sql);
    if (/^\s*(UPDATE|DELETE)/i.test(s) && !/RETURNING/i.test(s)) {
      let i = 0;
      const t = s.replace(/\?/g, () => lit(p[i++]));
      const out = execFileSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", "-c", t], { env: ENV, encoding: "utf8" });
      const m = out.match(/(?:UPDATE|DELETE) (\d+)/);
      return { changes: m ? Number(m[1]) : 0 };
    }
    const r = q(sql, p);
    return { lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined, changes: r.length };
  },
});




const MR = require(path.join(RAD, "lib", "factura-muta-rand.js"));
let esecuri = 0;
const bine = (t, c, d) => { console.log(`  ${c ? "ok    " : "ESEC  "} ${t}${c ? "" : "  -> " + JSON.stringify(d)}`); if (!c) esecuri++; };
const ADMIN = { id: 1, nume: "TMR Admin", rol: "admin" };
function curata() {
  q("DELETE FROM facturi_corectii WHERE factura_id IN (SELECT id FROM facturi WHERE serie IN ('TMRF', 'TMRS'))");
  q("DELETE FROM miscari_stoc WHERE document_ref LIKE 'Factura TMR%'");
  q("DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE serie IN ('TMRF', 'TMRS'))");
  q("DELETE FROM facturi WHERE serie IN ('TMRF', 'TMRS')");
  q("DELETE FROM produse WHERE denumire LIKE 'TMR %'");
  q("DELETE FROM parteneri WHERE nume LIKE 'TMR %'");
}
const linii = (id) => q(`SELECT denumire, cantitate, pret_unitar, COALESCE(produs_id, 0) AS p FROM facturi_linii WHERE factura_id = ${id} ORDER BY id`).map((l) => `${l.denumire}|${Number(l.cantitate)}|${Number(l.pret_unitar)}|${Number(l.p) ? "p" : "-"}`).join(" ; ");
const net = (id) => Number(unul(`SELECT COALESCE(SUM(cantitate * pret_unitar), 0) FROM facturi_linii WHERE factura_id = ${id}`));
(async () => {
  curata();
  const DEP = Number(unul("SELECT id FROM depozite ORDER BY id LIMIT 1"));
  const C = Number(unul("INSERT INTO parteneri (nume, tip) VALUES ('TMR Client', 'client') RETURNING id"));
  const C2 = Number(unul("INSERT INTO parteneri (nume, tip) VALUES ('TMR Alt client', 'client') RETURNING id"));
  const P5 = Number(unul("INSERT INTO produse (denumire) VALUES ('TMR Sac 5 buc') RETURNING id"));
  const P10 = Number(unul("INSERT INTO produse (denumire) VALUES ('TMR Sac 10 buc') RETURNING id"));
  const fa = (serie, numar, client, status, data, doc) => Number(unul(`INSERT INTO facturi (serie, numar, partener_id, directie, status, data_emiterii, document_extern) VALUES ('${serie}', ${numar}, ${client}, 'vanzare', '${status}', '${data}', ${doc ? "'" + doc + "'" : "NULL"}) RETURNING id`));
  const S = fa("TMRF", 56, C, "emisa", "2098-12-07", "TMRS3492");
  const L5 = Number(unul(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${S}, ${P5}, 'TMR Sac 5 buc', 35000, 0.57, 21) RETURNING id`));
  const L10 = Number(unul(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${S}, ${P10}, 'TMR Sac 10 buc', 60000, 0.57, 21) RETURNING id`));
  q(`INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, data) VALUES (${P5}, ${DEP}, 'iesire', 35000, 0.57, 'Factura TMRF 56', '2098-12-07'), (${P10}, ${DEP}, 'iesire', 60000, 0.57, 'Factura TMRF 56', '2098-12-07')`);
  const T = fa("TMRS", 3482, C, "emisa", "2098-12-03", "TMRS3482");
  q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${T}, 'Conform document TMRS3482 (punte SmartBill, fără detaliu pe produse)', 1, 19950, 21)`);
  const T2 = fa("TMRS", 3483, C, "emisa", "2098-12-04", "TMRS3483");
  q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${T2}, 'Conform document TMRS3483 (punte SmartBill, fără detaliu pe produse)', 1, 500, 21)`);
  const ALT = fa("TMRS", 3484, C2, "emisa", "2098-12-04", "TMRS3484");
  const CIORNA = fa("TMRS", 3485, C, "ciorna", "2098-12-04", null);
  const VECHE = fa("TMRS", 3400, C, "emisa", "2098-09-01", "TMRS3400");

  console.log("\n1. Pe ce facturi se poate muta");
  const t = (await MR.tinte({ id: S, partener_id: C, firma_id: null, data_emiterii: "2098-12-07" })).map((x) => x.nume).sort();
  bine("doar facturile emise ale aceluiași client, apropiate ca dată", JSON.stringify(t) === '["TMRS3482","TMRS3483"]', t);

  console.log("\n2. Ce se refuză");
  let r = await MR.muta({ facturaId: S, linieId: L5, tintaId: T, motiv: "x", user: { id: 2, nume: "Agent", rol: "vanzari" } });
  bine("doar administratorul", !r.ok && net(S) === 54150, r);
  r = await MR.muta({ facturaId: S, linieId: L5, tintaId: T, motiv: " ", user: ADMIN });
  bine("fără motiv", !r.ok && /de ce/.test(r.eroare), r);
  r = await MR.muta({ facturaId: S, linieId: L5, tintaId: ALT, motiv: "x", user: ADMIN });
  bine("pe factura altui client", !r.ok && /aceluiași client/.test(r.eroare), r);
  r = await MR.muta({ facturaId: S, linieId: L5, tintaId: CIORNA, motiv: "x", user: ADMIN });
  bine("pe o ciornă", !r.ok, r);
  r = await MR.muta({ facturaId: S, linieId: L5, tintaId: T2, motiv: "x", user: ADMIN });
  bine("când valoarea fără detaliu de pe cealaltă factură nu e cea a rândului: nimic mutat", !r.ok && /n-ar mai ieși ca în SmartBill/.test(r.eroare) && net(S) === 54150 && net(T2) === 500, r);
  r = await MR.muta({ facturaId: T, linieId: Number(unul(`SELECT id FROM facturi_linii WHERE factura_id = ${T}`)), tintaId: S, motiv: "x", user: ADMIN });
  bine("singurul rând al unei facturi nu pleacă", !r.ok && /fără niciun rând/.test(r.eroare), r);

  console.log("\n3. Mutarea");
  r = await MR.muta({ facturaId: S, linieId: L5, tintaId: T, motiv: "în SmartBill rândul e pe TMRS3482", user: ADMIN });
  bine("rândul trece cu produs, cantitate și preț; rândul fără detaliu dispare", r.ok && linii(S) === "TMR Sac 10 buc|60000|0.57|p" && linii(T) === "TMR Sac 5 buc|35000|0.57|p", [r, linii(S), linii(T)]);
  bine("sumele ies ca în SmartBill: 34.200 și 19.950 fără TVA", Math.abs(net(S) - 34200) < 0.01 && Math.abs(net(T) - 19950) < 0.01, [net(S), net(T)]);
  const mv = q(`SELECT produs_id, cantitate, document_ref FROM miscari_stoc WHERE document_ref LIKE 'Factura TMR%' ORDER BY id`).map((m) => `${Number(m.produs_id) === P5 ? "5" : "10"}:${Number(m.cantitate)}:${m.document_ref}`).join(" ; ");
  bine("stocul: aceeași ieșire, pe documentul celeilalte facturi; nimic în plus", mv === "5:35000:Factura TMRS 3482 ; 10:60000:Factura TMRF 56", mv);
  const ist = await MR.istoric(S);
  bine("istoricul e pe ambele facturi, cu cine și de ce", ist.length === 1 && ist[0].de === "TMR Admin" && /mutat de pe TMRS3492 pe TMRS3482/.test(ist[0].ce) && (await MR.istoric(T)).length === 1, ist);
  r = await MR.muta({ facturaId: S, linieId: L5, tintaId: T, motiv: "iar", user: ADMIN });
  bine("a doua oară rândul nu mai e pe factura veche", !r.ok && linii(T) === "TMR Sac 5 buc|35000|0.57|p", r);

  console.log("\n3b. Clientul schimbat după SmartBill");
  q(`UPDATE parteneri SET cui = 'RO 99000111' WHERE id = ${C2}`);
  const netInainte = net(S), liniiInainte = linii(S);
  r = await MR.schimbaClientul({ facturaId: S, client: "RO99000111", motiv: "x", user: { id: 2, nume: "Agent", rol: "vanzari" } });
  bine("doar administratorul", !r.ok && Number(unul(`SELECT partener_id FROM facturi WHERE id = ${S}`)) === C, r);
  r = await MR.schimbaClientul({ facturaId: S, client: "Nu Exista SRL", motiv: "x", user: ADMIN });
  bine("un nume care nu e în ERP e refuzat", !r.ok && /Nu găsesc/.test(r.eroare), r);
  r = await MR.schimbaClientul({ facturaId: S, client: "TMR Client", motiv: "x", user: ADMIN });
  bine("același client e refuzat", !r.ok && /deja/.test(r.eroare), r);
  r = await MR.schimbaClientul({ facturaId: S, client: "ro99000111", motiv: "în SmartBill e pe alt client", user: ADMIN });
  bine("după CUI: clientul se schimbă, restul rămâne la fel", r.ok && r.nou === "TMR Alt client" && Number(unul(`SELECT partener_id FROM facturi WHERE id = ${S}`)) === C2 && net(S) === netInainte && linii(S) === liniiInainte, r);
  r = await MR.schimbaClientul({ facturaId: S, client: "tmr client", motiv: "înapoi", user: ADMIN });
  bine("după numele întreg, fără să conteze literele mari", r.ok && Number(unul(`SELECT partener_id FROM facturi WHERE id = ${S}`)) === C, r);
  bine("fiecare schimbare e în istoric", (await MR.istoric(S)).filter((h) => /clientul schimbat/.test(h.ce)).length === 2);

  console.log("\n3c. Prețul și scadența aliniate după SmartBill");
  const L0 = Number(unul(`SELECT id FROM facturi_linii WHERE factura_id = ${S} ORDER BY id LIMIT 1`));
  const cant0 = Number(unul(`SELECT cantitate FROM facturi_linii WHERE id = ${L0}`));
  r = await MR.corecteazaPret({ facturaId: S, linieId: L0, pret: "0,169", motiv: "x", user: { id: 2, nume: "Agent", rol: "vanzari" } });
  bine("doar administratorul schimbă prețul", !r.ok, r);
  r = await MR.corecteazaPret({ facturaId: S, linieId: L0, pret: "abc", motiv: "x", user: ADMIN });
  bine("un preț care nu e număr e refuzat", !r.ok, r);
  r = await MR.corecteazaPret({ facturaId: S, linieId: L0, pret: "0,169", scadenta: "2027-02-12", motiv: "modificată în SmartBill", user: ADMIN });
  bine("prețul și scadența se schimbă, cantitatea rămâne", r.ok && Number(unul(`SELECT pret_unitar FROM facturi_linii WHERE id = ${L0}`)).toFixed(3) === "0.169" && Number(unul(`SELECT cantitate FROM facturi_linii WHERE id = ${L0}`)) === cant0 && String(unul(`SELECT data_scadenta FROM facturi WHERE id = ${S}`)).slice(0, 10) === "2027-02-12", r);
  r = await MR.corecteazaPret({ facturaId: S, linieId: L0, pret: "0.169", scadenta: "2027-02-12", motiv: "iar", user: ADMIN });
  bine("a doua oară nu mai e nimic de schimbat", !r.ok, r);
  bine("schimbarea e în istoric", (await MR.istoric(S)).some((h) => /preț unitar/.test(h.ce) && /scadența/.test(h.ce)));
  // Prețul merge și pe linia comenzii din care vine rândul, dacă avea prețul vechi.
  {
    const lf = unul(`SELECT produs_id || '|' || pret_unitar FROM facturi_linii WHERE id = ${L0}`).split("|");
    const KX = Number(unul(`INSERT INTO comenzi (partener_id, status) VALUES (${C}, 'facturata') RETURNING id`));
    const CLX = Number(unul(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${KX}, ${lf[0]}, 5, ${lf[1]}) RETURNING id`));
    q(`UPDATE facturi_linii SET comanda_linie_id = ${CLX} WHERE id = ${L0}`);
    r = await MR.corecteazaPret({ facturaId: S, linieId: L0, pret: "0,2", motiv: "cu comanda", user: ADMIN });
    bine("linia comenzii ia același preț și comanda are schimbarea în istoricul ei", r.ok && /linia comenzii/.test(r.ce) && Number(unul(`SELECT pret_unitar FROM comenzi_linii WHERE id = ${CLX}`)) === 0.2 && Number(unul(`SELECT COUNT(*) FROM comenzi_istoric WHERE comanda_id = ${KX}`)) === 1, r);
    q(`UPDATE comenzi_linii SET pret_unitar = 9 WHERE id = ${CLX}`);
    r = await MR.corecteazaPret({ facturaId: S, linieId: L0, pret: "0,3", motiv: "alt pret pe comanda", user: ADMIN });
    bine("o linie de comandă cu alt preț decât factura nu e atinsă", r.ok && !/linia comenzii/.test(r.ce) && Number(unul(`SELECT pret_unitar FROM comenzi_linii WHERE id = ${CLX}`)) === 9, r);
    q(`UPDATE facturi_linii SET comanda_linie_id = NULL WHERE id = ${L0}`);
    q(`DELETE FROM comenzi_istoric WHERE comanda_id = ${KX}`); q(`DELETE FROM comenzi_linii WHERE comanda_id = ${KX}`); q(`DELETE FROM comenzi WHERE id = ${KX}`);
  }

  console.log("\n3d. Rândul împărțit între două facturi și returul parțial");
  {
    const A = fa("TMRF", 78, C, "emisa", "2098-12-11", "TMRS3521");
    const LA = Number(unul(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${A}, ${P10}, 'TMR Sac 10 buc', 10080, 18.67, 21) RETURNING id`));
    const B = fa("TMRS", 3472, C, "emisa", "2098-12-02", "TMRS3472");
    q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${B}, 'Conform document TMRS3472 (punte SmartBill, fără detaliu pe produse)', 1, 60426, 21)`);
    const KA = Number(unul(`INSERT INTO comenzi (partener_id, status) VALUES (${C}, 'livrata') RETURNING id`));
    const CLA = Number(unul(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, cantitate_livrata) VALUES (${KA}, ${P10}, 10080, 18.67, 10080) RETURNING id`));
    q(`UPDATE facturi SET comanda_id = ${KA} WHERE id = ${A}`); q(`UPDATE facturi_linii SET comanda_linie_id = ${CLA} WHERE id = ${LA}`);
    r = await MR.imparte({ facturaId: A, linieId: LA, tintaId: B, cantitate: "3240", pret: "18,67", motiv: "x", user: ADMIN });
    bine("partea mutată trebuie să dea exact valoarea din SmartBill a celeilalte facturi", !r.ok && linii(A) === "TMR Sac 10 buc|10080|18.67|p", r);
    r = await MR.imparte({ facturaId: A, linieId: LA, tintaId: B, cantitate: "3240", pret: "18,65", motiv: "3240 sunt pe TMRS3472", user: ADMIN });
    bine("3.240 trec pe cealaltă factură la prețul ei, 6.840 rămân", r.ok && linii(A) === "TMR Sac 10 buc|6840|18.67|p" && linii(B) === "TMR Sac 10 buc|3240|18.65|p" && net(B) === 60426, [r, linii(A), linii(B)]);
    bine("cealaltă factură închide aceeași comandă, iar comanda rămâne cu tot facturat", Number(unul(`SELECT COUNT(*) FROM facturi_comenzi WHERE factura_id = ${B} AND comanda_id = ${KA}`)) === 1 && Number(unul(`SELECT cantitate_livrata FROM comenzi_linii WHERE id = ${CLA}`)) === 10080 && Number(unul(`SELECT comanda_linie_id FROM facturi_linii WHERE factura_id = ${B}`)) === CLA);
    r = await MR.returPartial({ facturaId: A, linieId: LA, cantitate: "9000", motiv: "x", user: ADMIN });
    bine("returul nu poate mări cantitatea", !r.ok, r);
    r = await MR.returPartial({ facturaId: A, linieId: LA, cantitate: "6800", motiv: "retur 40", user: ADMIN });
    const rl = q(`SELECT rl.cantitate_primita, rl.stare, rl.conditie, r.sursa, r.stare AS rs, r.comanda_id FROM receptii_linii rl JOIN receptii r ON r.id = rl.receptie_id WHERE r.id = ${r.receptie}`)[0];
    bine("factura scade la 6.800, iar cele 40 intră în stoc printr-o recepție de retur gata primită, de pus pe raft", r.ok && linii(A) === "TMR Sac 10 buc|6800|18.67|p" && Number(rl.cantitate_primita) === 40 && rl.stare === "primita" && rl.conditie === "bun" && rl.sursa === "retur_tert" && rl.rs === "finalizata" && rl.comanda_id === null, [r, rl]);
    bine("linia comenzii scade la fel, comandat și facturat", unul(`SELECT cantitate || '|' || cantitate_livrata FROM comenzi_linii WHERE id = ${CLA}`) === "10040|10040");
    q(`DELETE FROM receptii WHERE id = ${r.receptie}`); q(`DELETE FROM facturi_comenzi WHERE comanda_id = ${KA}`); q(`UPDATE facturi SET comanda_id = NULL WHERE id = ${A}`); q(`UPDATE facturi_linii SET comanda_linie_id = NULL WHERE factura_id IN (${A}, ${B})`);
    q(`DELETE FROM comenzi_istoric WHERE comanda_id = ${KA}`); q(`DELETE FROM comenzi_linii WHERE comanda_id = ${KA}`); q(`DELETE FROM comenzi WHERE id = ${KA}`);
  }

  console.log("\n4. Pagina");
  const cod = fs.readFileSync(path.join(RAD, "modules", "facturi.js"), "utf8");
  bine("formularul și ruta există, doar pentru administrator", cod.includes("data-muta-rand-buton") && cod.includes('router.post("/facturi/:id/muta-rand"') && /function eVanzareDeCorectat[\s\S]{0,200}user\.rol === "admin"/.test(cod));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
