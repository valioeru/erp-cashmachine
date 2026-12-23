"use strict";
// Registrul de alocari BRD Factoring: citirea, stingerea facturilor, notele, legarea de extras. Date inventate.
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



const rute = { get: {}, post: {} };
const router = { get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; }, post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; }, put: () => {}, delete: () => {} };
for (const m of ["banca", "factoring"]) require(path.join(RAD, "modules", m + ".js")).register(router);

function res() {
  const o = { cod: 0, antet: {}, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h || {}; return o; };
  o.setHeader = (k, v) => { o.antet[k] = v; };
  o.end = (b) => { o.corp = b || ""; };
  return o;
}
async function cer(metoda, cale, user, { body, query } = {}) {
  let h = rute[metoda][cale];
  let par = {};
  if (!h) {
    for (const [tipar, fn] of Object.entries(rute[metoda])) {
      const re = new RegExp("^" + tipar.replace(/:[^/]+/g, "([^/]+)") + "$");
      const m = re.exec(cale);
      if (m) {
        const nume = (tipar.match(/:[^/]+/g) || []).map((x) => x.slice(1));
        par = Object.fromEntries(nume.map((n, i) => [n, m[i + 1]]));
        h = fn;
        break;
      }
    }
  }
  if (!h) throw new Error("nicio rută pentru " + metoda + " " + cale);
  const r = res();
  await h({ user, params: par, query: query || {}, body: body || {}, res: r, req: { url: cale, method: metoda.toUpperCase(), headers: {} } });
  return r;
}
const unde = (r) => String((r.antet && r.antet.Location) || "");

let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 500) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));

// ---- corpul testului ----
const FA = require("./lib/factoring-alocari");
const F = 98801, P1 = 98811, P2 = 98812;
const FIN = { id: 98802, nume: "Fa Stefania", rol: "financiar" };
const CUI_F = "98801001";
const IBAN = "RO49AAAA1B31007593840000";

function curata() {
  q(`DELETE FROM note_contabile WHERE document LIKE 'Factoring BRD FAREF%'`);
  q(`DELETE FROM factoring_alocari WHERE ref LIKE 'FAREF%'`);
  q(`DELETE FROM plati WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id IN (${P1}, ${P2}))`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id IN (${P1}, ${P2}))`);
  q(`DELETE FROM facturi WHERE partener_id IN (${P1}, ${P2})`);
  q(`DELETE FROM tranzactii_banca WHERE fisier = 'fa-test.pdf'`);
  q(`DELETE FROM conta_conturi WHERE firma_cif = '${CUI_F}'`);
  q(`DELETE FROM conta_luni WHERE firma_id = ${F}`);
  q(`DELETE FROM parteneri WHERE id IN (${P1}, ${P2})`);
  q(`DELETE FROM utilizatori WHERE id = ${FIN.id}`);
  q(`DELETE FROM firme WHERE id = ${F}`);
}
const CAP = ["DataOperare", "Debitor", "NrDeb", "NrContDeb", "Item", "NrFact", "ValoareFactura", "SoldFactura", "TipDocAlocat", "Ref. DocAlocat", "DataDocAlocat", "ValoareAlocata"];
const foaie = (cont, randuri, firma) => [["", "", "Registru alocari de la data 16/12/2031 pana la data 16/12/2031"], [`0009999 / ${cont} / RON / ${firma || "CASH MACHINE SRL"}`], CAP, ...randuri];
function factura(id, partener, numar, net, sb) {
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, firma_id, smartbill_serie, smartbill_numar) VALUES (${id}, 'FCT', ${numar}, ${partener}, 'vanzare', '2031-11-10 10:00:00', 'emisa', ${F}, ${sb ? "'CSHM'" : "NULL"}, ${sb ? "'" + sb + "'" : "NULL"})`);
  q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, 'Fa produs', 1, ${net}, 21)`);
}

(async () => {
  curata();
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${F}, 'Cash Machine SRL', 'RO${CUI_F}', 0, 1)`);
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${FIN.id}, '${FIN.nume}', 'fa${FIN.id}@test.ro', 'x', 'y', 'financiar', 1)`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P1}, 'FADEBITOR SOLUTIONS SA', 'RO98811001', 'client'), (${P2}, 'FAFOODS SRL', '98812001', 'client')`);
  q(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, partener_cif) VALUES ('${CUI_F}', '4111.90001', 'FADEBITOR', '98811001'), ('${CUI_F}', '4111.90002', 'FAFOODS', '98812001'), ('${CUI_F}', '461.90002', 'FAFOODS', '98812001')`);
  factura(988101, P1, 5001, 1000, "9307");   // 1.210,00 — numărul din SmartBill e cel din registru
  factura(988102, P1, 5002, 2000, "9498");   // 2.420,00
  factura(988103, P2, 5003, 500, "0086");    // 605,00 — fără regres
  factura(988104, P1, 5004, 300, "9499");    // 363,00 — plătită deja
  q(`INSERT INTO plati (factura_id, suma, data, metoda) VALUES (988104, 363, '2031-12-01 10:00:00', 'transfer bancar')`);
  const firmaTest = await db.prepare("SELECT id FROM firme WHERE upper(nume) LIKE '%CASH MACHINE%' ORDER BY id LIMIT 1").get();

  console.log("\n── Citirea registrului ─────────────────────────────────────");
  const reg = FA.citeste(foaie("001", [
    ["2031-12-16", "FADEBITOR SOLUTIONS SA", "0000330", "001", "0000330", "9307", 1210, 0, "Incasare", "FAREF4100", "2031-12-16", -1210],
    ["2031-12-16", "FADEBITOR SOLUTIONS SA", "0000359", "001", "0000359", "9498", 2420, 0, "Incasare", "FAREF4100", "2031-12-16", -2420],
    ["2031-12-16", "FADEBITOR SOLUTIONS SA", "0000360", "001", "0000360", "9499", 363, 0, "Incasare", "FAREF4101", "2031-12-16", -363],
    ["2031-12-16", "FADEBITOR SOLUTIONS SA", "0000361", "001", "0000361", "7777", 100, 0, "Incasare", "FAREF4102", "2031-12-16", -100],
    ["2031-12-16", "FADEBITOR SOLUTIONS SA", "0000362", "001", "0000362", "9307", 1210, 0, "Nota de credit", "FAREF4103", "2031-12-16", -50],
  ]), "fa-registru.xls");
  egal("antetul: contul de factoring, valuta, firma", [reg.cont, reg.valuta, reg.titular, reg.randuri.length], ["001", "RON", "CASH MACHINE SRL", 5]);
  egal("un rând: ziua, numărul facturii, suma cu semnul ei", [reg.randuri[0].data_doc, reg.randuri[0].nr_fact, reg.randuri[0].suma, reg.randuri[0].ref], ["2031-12-16", "9307", -1210, "FAREF4100"]);
  let err = "";
  try { FA.citeste([["altceva"], ["a", "b"]], "x.xls"); } catch (e) { err = e.message; }
  bine("alt fișier decât registrul e refuzat cu vorbe", /nu e un „Registru alocari”/.test(err), err);
  egal("suma din descrierea rândului de extras, în toate scrierile băncii", ["INCASARE DELIVERY 402081.11LEI Aquarius — BRD DIRECTIA FACTORING (CUI 361579) [OMVAQ/0328609/1]", "INCASAREBEKO ROMANIA SA8,960.29R ON Aquarius", "INCASARE DELIVERY SOLUTIONSSA-26, 453.03 Aquarius", "INCASARI DEBITORI FACTORINGAquarius — BRD [OMVAQ/0329086/1]"].map(FA.sumaDinDescriere), [402081.11, 8960.29, 26453.03, null]);

  if (Number(firmaTest.id) !== F) { console.log("  (altă firmă „Cash Machine” e înaintea celei de test în bază: partea cu note se verifică pe firma " + firmaTest.id + ")"); q(`UPDATE conta_conturi SET firma_cif = (SELECT regexp_replace(cui, '\\D', '', 'g') FROM firme WHERE id = ${firmaTest.id}) WHERE firma_cif = '${CUI_F}'`); }

  console.log("\n── Proba, apoi aplicarea ───────────────────────────────────");
  let r = await FA.aplica(reg, { user: FIN, uscat: true });
  egal("proba nu scrie nimic", [r.aplicate, r.de_verificat, q("SELECT id FROM factoring_alocari WHERE ref LIKE 'FAREF%'").length, q("SELECT id FROM plati WHERE metoda = 'factoring BRD' AND factura_id BETWEEN 988101 AND 988104").length], [3, 2, 0, 0]);
  r = await FA.aplica(reg, { user: FIN });
  egal("trei rânduri aplicate, două de verificat; două plăți (a treia factură era stinsă); trei note", [r.aplicate, r.de_verificat, r.plati, r.note], [3, 2, 2, 3]);
  egal("facturile sunt stinse, cu plata pe ziua încasării", q("SELECT f.id, f.status, (SELECT string_agg(p.metoda || ' ' || substr(p.data, 1, 10) || ' ' || p.suma, ';' ORDER BY p.id) FROM plati p WHERE p.factura_id = f.id) AS pl FROM facturi f WHERE f.id IN (988101, 988102, 988104) ORDER BY f.id").map((x) => [x.status, x.pl]), [["platita", "factoring BRD 2031-12-16 1210"], ["platita", "factoring BRD 2031-12-16 2420"], ["emisa", "transfer bancar 2031-12-01 363"]]);
  egal("nota încasării cu regres: 5191.BRD cu regres = analiticul clientului, propusă, pe factura ei", q("SELECT cont_debit, cont_credit, suma, stare, factura_id, sursa_tip FROM note_contabile WHERE document = 'Factoring BRD FAREF4100' ORDER BY suma").map((n) => [n.cont_debit, n.cont_credit, Number(n.suma), n.stare, Number(n.factura_id), n.sursa_tip]), [["5191.BRD cu regres", "4111.90001", 1210, "propusa", 988101, "manual"], ["5191.BRD cu regres", "4111.90001", 2420, "propusa", 988102, "manual"]]);
  egal("ce nu e sigur rămâne de verificat, cu motivul", q("SELECT nr_fact, stare, motiv FROM factoring_alocari WHERE ref IN ('FAREF4102', 'FAREF4103') ORDER BY ref").map((a) => [a.stare, /nicio factură emisă cu numărul 7777|alt fel de document/.test(a.motiv)]), [["de_verificat", true], ["de_verificat", true]]);
  bine("factura deja stinsă: fără a doua plată, spus pe rând", /deja stinsă/.test(unul("SELECT motiv FROM factoring_alocari WHERE ref = 'FAREF4101'") || ""));
  r = await FA.aplica(reg, { user: FIN });
  egal("același registru urcat din nou nu mai scrie nimic", [r.deja, r.plati, r.note, q("SELECT id FROM plati WHERE metoda = 'factoring BRD' AND factura_id BETWEEN 988101 AND 988104").length], [3, 0, 0, 2]);

  console.log("\n── Fără regres, altă firmă, lună închisă ───────────────────");
  r = await FA.aplica(FA.citeste(foaie("002", [["2031-12-18", "FAFOODS SRL", "0000004", "001", "0000004", "86", 605, 0, "Incasare", "FAREF  2617", "2031-12-18", -605]]), "fa-002.xls"), { user: FIN });
  const n2 = q("SELECT cont_debit, cont_credit, explicatie FROM note_contabile WHERE document = 'Factoring BRD FAREF 2617'")[0] || {};
  bine("fără regres: factura se stinge, iar nota rămâne „de verificat” pe 461.client = 4111.client", r.plati === 1 && n2.cont_debit === "461.90002" && n2.cont_credit === "4111.90002" && /^de verificat/.test(n2.explicatie), JSON.stringify([r, n2]).slice(0, 300));
  err = "";
  try { await FA.aplica(FA.citeste(foaie("001", [["2031-12-16", "X", "1", "001", "1", "9307", 1210, 0, "Incasare", "FAREF9", "2031-12-16", -1210]], "WAREHOUSE ALL SRL"), "fa-wa.xls"), { user: FIN }); } catch (e) { err = e.message; }
  bine("registrul altei firme nu se aplică", /nu al Cash Machine/.test(err), err);

  console.log("\n── Legarea de extrasul BRD ─────────────────────────────────");
  egal("fără extras urcat, încasarea așteaptă", (await FA.leagaExtras()).legate, 0);
  q(`INSERT INTO tranzactii_banca (data, suma, descriere, referinta, status, fisier, amprenta, cont, partener_nume) VALUES ('2031-12-16', 2900.5, 'TransCr-IncIntra INCASARE FADEBITOR 3630.00LEI Aquarius — BRD DIRECTIA FACTORING (CUI 361579) [FAX/1]', 'FAX/1', 'nepotrivita', 'fa-test.pdf', 'fa-a1', '${IBAN}', 'BRD DIRECTIA FACTORING'), ('2031-12-16', 500, 'TransCr-IncIntra FINANTARE FACTURI FACTORINGAquarius — BRD DIRECTIA FACTORING [FAX/2]', 'FAX/2', 'nepotrivita', 'fa-test.pdf', 'fa-a2', '${IBAN}', 'BRD DIRECTIA FACTORING'), ('2031-12-18', 601.5, 'TransCr-IncIntra INCASARI DEBITORI FACTORINGAquarius — BRD DIRECTIA FACTORING [FAX/3]', 'FAX/3', 'nepotrivita', 'fa-test.pdf', 'fa-a3', '${IBAN}', 'BRD DIRECTIA FACTORING')`);
  const lg = await FA.leagaExtras();
  const tr1 = unul("SELECT id FROM tranzactii_banca WHERE amprenta = 'fa-a1'"), tr3 = unul("SELECT id FROM tranzactii_banca WHERE amprenta = 'fa-a3'");
  egal("cele două facturi din aceeași încasare se leagă de rândul cu suma ei; a treia (altă referință, aceeași zi și debitor) intră în aceeași sumă a zilei doar dacă se potrivește", [q(`SELECT nr_fact FROM factoring_alocari WHERE tranzactie_id = ${tr1} ORDER BY nr_fact`).map((a) => a.nr_fact), q(`SELECT nr_fact FROM factoring_alocari WHERE tranzactie_id = ${tr3}`).map((a) => a.nr_fact)], [[], ["86"]]);
  bine("rândul din extras spune ce stinge încasarea și cât a oprit banca", /stinge CSHM0086/.test(unul("SELECT potrivire_motiv FROM tranzactii_banca WHERE amprenta = 'fa-a3'") || "") && /a oprit 3\.50/.test(unul("SELECT potrivire_motiv FROM tranzactii_banca WHERE amprenta = 'fa-a3'") || ""), unul("SELECT potrivire_motiv FROM tranzactii_banca WHERE amprenta = 'fa-a3'"));
  bine("rândul de finanțare nu e luat drept încasare", !unul("SELECT id FROM factoring_alocari WHERE tranzactie_id = (SELECT id FROM tranzactii_banca WHERE amprenta = 'fa-a2')"));
  // Suma zilei pe debitor e 1210 + 2420 + 363 = 3993, nu 3630: rândul cu 3630 nu se leagă pe ghicite.
  q("UPDATE tranzactii_banca SET descriere = replace(descriere, '3630.00LEI', '3993.00LEI') WHERE amprenta = 'fa-a1'");
  await FA.leagaExtras();
  egal("cu suma zilei scrisă la ban în extras, toate facturile zilei se leagă", q(`SELECT nr_fact FROM factoring_alocari WHERE tranzactie_id = ${tr1} ORDER BY nr_fact`).map((a) => a.nr_fact), ["9307", "9498", "9499"]);

  console.log("\n── Pagina ──────────────────────────────────────────────────");
  r = await cer("get", "/financiar/factoring/alocari", FIN);
  bine("pagina arată alocările, starea și rândul din extras", r.cod === 200 && r.corp.includes("data-form-alocari") && r.corp.includes("FAREF4100") && r.corp.includes("de verificat") && r.corp.includes("5191.BRD cu regres"), r.cod);
  r = await cer("get", "/financiar/factoring/alocari.json", FIN);
  const j = JSON.parse(r.corp);
  bine("starea pentru agent: ce e de verificat și ce așteaptă extrasul", j.de_verificat.some((x) => x.nr_fact === "7777") && Array.isArray(j.fara_extras), r.corp.slice(0, 200));
  r = await cer("get", "/financiar/factoring/alocari", { id: 1, nume: "Agent", rol: "vanzari" });
  bine("cine nu e din financiar nu vede pagina", r.cod === 302, r.cod);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
