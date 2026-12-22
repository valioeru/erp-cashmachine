"use strict";
// Notele contabile de banca: propunerea de conturi, validarea din Banca, potrivirea dupa CUI.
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
for (const m of ["banca"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- corpul testului: notele contabile de bancă ----
const BN = require("./lib/banca-note");
const F = 98801;
const CL = 98802, FZ = 98803, FV = 98804, FA = 98805;
const FIN = { id: 98806, nume: "Bn Stefania", rol: "financiar" };
const IBAN = "RO49AAAA1B31007593840000"; // IBAN-ul de exemplu din standard
const T = { com: 98811, inc: 98812, pla: 98813, tr: 98814, card: 98815, cui: 98816 };

function curata() {
  q(`DELETE FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id BETWEEN 98811 AND 98820`);
  q(`DELETE FROM plati WHERE factura_id IN (${FV}, ${FA})`);
  q(`DELETE FROM tranzactii_banca WHERE id BETWEEN 98811 AND 98820`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${FV}, ${FA})`);
  q(`DELETE FROM facturi WHERE id IN (${FV}, ${FA})`);
  q(`DELETE FROM conta_conturi WHERE firma_cif IN ('98801', '98899')`);
  q(`DELETE FROM banca_conturi_conta WHERE iban = '${IBAN}'`);
  q(`DELETE FROM banca_invatate WHERE firma_id = ${F}`);
  q(`DELETE FROM extrase_banca WHERE cont = '${IBAN}'`);
  q(`DELETE FROM parteneri WHERE id IN (${CL}, ${FZ})`);
  q(`DELETE FROM utilizatori WHERE id = ${FIN.id}`);
  q(`DELETE FROM firme WHERE id = ${F}`);
}

(async () => {
  curata();
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${F}, 'Bn Firma SRL', 'RO98801', 0, 1)`);
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${FIN.id}, '${FIN.nume}', 'bn${FIN.id}@test.ro', 'x', 'y', '${FIN.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${CL}, 'Bn Client SRL', 'client', 'RO98802'), (${FZ}, 'Bn Furnizor SA', 'furnizor', '98803')`);
  q(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif, adus_la) VALUES ('98801', '4111.00044', 'Bn Client SRL', 0, '98802', '2031-03-01 00:00:00'), ('98801', '401.00888', 'Bn Furnizor SA', 0, '98803', '2031-03-01 00:00:00'), ('98801', '5121.BRD', 'Cont BRD lei', 0, NULL, '2031-03-01 00:00:00'), ('98801', '5121.BCR', 'Banca Comerciala', 0, NULL, '2031-03-01 00:00:00'), ('98801', '5121', 'Conturi la banci in lei', 1, NULL, '2031-03-01 00:00:00')`);
  // Altă firmă are același simbol pentru alt cont: numele din descriere nu are voie să vină de la ea.
  q(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif, adus_la) VALUES ('98899', '5121.BRD', 'CONTUL ALTEI FIRME', 0, NULL, '2031-03-02 00:00:00'), ('98899', '4111.00044', 'CLIENTUL ALTEI FIRME', 0, '111', '2031-03-02 00:00:00')`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, firma_id, activ) VALUES (${FV}, 'BNF', 7, ${CL}, 'vanzare', '2031-04-02', 'emisa', ${F}, 1)`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FA}, 'BNZ', 9, ${FZ}, 'achizitie', '2031-04-03', 'emisa', 'BNZ 9', ${F}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FV}, 'Bn marfa', 1, 1000, 21), (${FA}, 'Bn materie', 1, 500, 21)`);
  q(`INSERT INTO extrase_banca (firma_id, titular, banca, cont, valuta, de_la, pana_la, sold_initial, sold_final, tranzactii) VALUES (${F}, 'BN FIRMA SRL', 'BRD', '${IBAN}', 'RON', '2031-04-01', '2031-04-10', 0, 0, 6)`);
  const tr = (id, data, suma, descriere, tip, nume, cui) => q(`INSERT INTO tranzactii_banca (id, data, suma, descriere, status, fisier, amprenta, cont, firma_id, tip, partener_nume, partener_cui) VALUES (${id}, '${data}', ${suma}, '${descriere}', 'nepotrivita', 'bn-test', 'bn-${id}', '${IBAN}', ${F}, ${lit(tip)}, ${lit(nume)}, ${lit(cui)})`);
  tr(T.com, "2031-04-05", -0.51, "Comision 2I-Comision Tx.Instant", "Comision", null, null);
  tr(T.inc, "2031-04-05", 1210, "IncasareInst Pay plata marfa", "IncasareInst Pay", "BN CLIENT S.R.L.", "98802");
  tr(T.pla, "2031-04-06", -605, "Pl Inst Paymnt FACT", "Pl Inst Paymnt", "Altcineva", "98803");
  tr(T.tr, "2031-04-06", -300, "Pl Inst Paymnt transfer", "Pl Inst Paymnt", "BN FIRMA SRL", "98801");
  tr(T.card, "2031-04-07", -85.5, "Card UBER TRIP", "Card", "UBER TRIP", null);
  tr(T.cui, "2031-04-07", 77, "Incasare avans", "Incasare", "Bn Client", "RO98802");
  let r;
  const una = (id) => q(`SELECT * FROM tranzactii_banca WHERE id = ${id}`).map((t) => Object.assign(t, { id: Number(t.id), suma: Number(t.suma), firma_id: Number(t.firma_id), factura_id: t.factura_id ? Number(t.factura_id) : null }))[0];
  const nota = (id) => q(`SELECT operatiune, cont_debit, cont_credit, suma, stare, firma_id, data, factura_id FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ${id}`).map((n) => [n.operatiune, n.cont_debit, n.cont_credit, Number(n.suma), n.stare, Number(n.firma_id), n.data])[0];

  console.log("\n── Ce conturi propune ──────────────────────────────────────");
  const C = await BN.context();
  egal("contul de bancă e analiticul din Conta al băncii din extras (BRD), nu 5121 simplu", BN.contBanca(una(T.com), C), "5121.BRD");
  let p = BN.propune(una(T.com), C, null);
  egal("comisionul: 627 = banca, sigur", [p.operatiune, p.debit, p.credit, p.suma, p.sigur], ["banca_comision", "627", "5121.BRD", 0.51, true]);
  p = BN.propune(una(T.inc), C, null);
  egal("încasarea de la un client recunoscut după CUI: banca = analiticul lui; cu analitic găsit e sigură și fără factură", [p.operatiune, p.debit, p.credit, p.partener_id, p.sigur], ["banca_incasare", "5121.BRD", "4111.00044", CL, true]);
  p = BN.propune(Object.assign(una(T.pla), { partener_cui: null, partener_nume: "BN FURNIZOR S.A." }), C, null);
  egal("fără CUI în extras, partenerul se ia după nume, dacă e unic", [p.debit, p.credit, p.partener_id, p.sigur], ["401.00888", "5121.BRD", FZ, true]);
  p = BN.propune(Object.assign(una(T.tr), { partener_cui: null, partener_nume: "BN FIR" }), C, null);
  egal("numele firmei scris pe scurt: tot transfer, dar nesigur", [p.debit, p.credit, p.sigur], ["581", "5121.BRD", false]);
  p = BN.propune(una(T.tr), C, null);
  egal("transferul către propria firmă merge prin 581, sigur când e CUI-ul ei", [p.operatiune, p.debit, p.credit, p.sigur], ["banca_alta", "581", "5121.BRD", true]);
  p = BN.propune(una(T.card), C, null);
  egal("plata cu cardul: se știe doar banca, cealaltă parte o scrie omul", [p.debit, p.credit, p.sigur], ["", "5121.BRD", false]);
  p = BN.propune(Object.assign(una(T.pla), { factura_id: FA }), C, await BN.facturaTranzactiei({ factura_id: FA }));
  egal("plata legată de factura furnizorului: analiticul lui = banca, sigură", [p.operatiune, p.debit, p.credit, p.sigur, /BNZ 9/.test(p.explicatie)], ["banca_plata", "401.00888", "5121.BRD", true, true]);

  p = BN.propune(Object.assign(una(T.com), { suma: -300000.01 }), C, null);
  egal("peste 300.000 lei nimic nu e „sigur”: nici un comision", [p.debit, p.credit, p.sigur], ["627", "5121.BRD", false]);

  console.log("\n── Pagina Bancă ────────────────────────────────────────────");
  // Filtrele de cont și de zi / lună / an (22.12.2026).
  {
    const nrRand = (c) => (c.match(/data-cont-tranzactie/g) || []).length;
    const luna = await cer("get", "/banca", FIN, { query: { status: "toate", luna: "2031-04" } });
    const altaLuna = await cer("get", "/banca", FIN, { query: { status: "toate", luna: "2031-05" } });
    const zi = await cer("get", "/banca", FIN, { query: { status: "toate", zi: "2031-05-17" } });
    const an = await cer("get", "/banca", FIN, { query: { status: "toate", an: "2031" } });
    bine("pagina are filtrele de cont, zi, lună și an", luna.cod === 200 && luna.corp.includes("data-filtru-cont") && luna.corp.includes('name="zi"') && luna.corp.includes('name="luna" value="2031-04"') && luna.corp.includes('name="an"'), luna.cod);
    bine("luna aleasă arată tranzacțiile ei, altă lună și altă zi nu", nrRand(luna.corp) > 0 && nrRand(altaLuna.corp) === 0 && nrRand(zi.corp) === 0 && nrRand(an.corp) === nrRand(luna.corp), [nrRand(luna.corp), nrRand(altaLuna.corp), nrRand(zi.corp), nrRand(an.corp)]);
    const peCont = await cer("get", "/banca", FIN, { query: { status: "toate", luna: "2031-04", cont: IBAN } });
    const faraCont = await cer("get", "/banca", FIN, { query: { status: "toate", luna: "2031-04", cont: "-" } });
    bine("filtrul de cont împarte lista: pe cont + fără cont = toate", nrRand(peCont.corp) + nrRand(faraCont.corp) === nrRand(luna.corp) && nrRand(peCont.corp) > 0, [nrRand(peCont.corp), nrRand(faraCont.corp), nrRand(luna.corp)]);
    const strain = await cer("get", "/banca", FIN, { query: { status: "toate", luna: "2031-04", cont: "RO00NUEXISTA" } });
    bine("un cont necunoscut nu filtrează nimic (și nu strică pagina)", strain.cod === 200 && nrRand(strain.corp) === nrRand(luna.corp));
  }
  r = await cer("get", "/banca", FIN, { query: { status: "toate", perioada: "custom", de_la: "2031-04-01", pana_la: "2031-04-30" } });
  const rand = (id) => { const i = r.corp.indexOf(`data-genereaza-nota="${id}"`); return i < 0 ? "" : r.corp.slice(Math.max(0, i - 900), i + 200); };
  if (process.env.DBG) { const i = r.corp.indexOf(`data-genereaza-nota="${T.card}"`); console.log("DBG", i, r.corp.includes("data-nota-propusa"), JSON.stringify(rand(T.com).slice(0, 1100)), /\/banca\/\d+\/ignora/.test(r.corp)); }
  bine("la tranzacția nepotrivită apare «Generează nota contabilă», nu «Ignoră», și conturile propuse", r.cod === 200 && rand(T.card).includes("Generează nota contabilă") && !/\/banca\/\d+\/ignora/.test(r.corp) && /627<\/span> = <span[^>]*>5121\.BRD/.test(rand(T.com)), r.cod);
  bine("în listă propunerea folosește partenerul din extras (clientul recunoscut după CUI își are analiticul)", /5121\.BRD<\/span> = <span[^>]*>4111\.00044/.test(rand(T.inc)), rand(T.inc).slice(-400));
  {
    const NCT = await require("./lib/nume-conturi").incarca();
    egal("lângă codul analiticului stă numele scurt al partenerului din planul firmei; la conturile de bancă și la sintetice, nimic", [NCT.scurt("4111.00044", F), NCT.scurt("401.00888", F), NCT.scurt("627", F), NCT.scurt("4111.00044", null), NCT.html("4111.00044", F).includes("data-cont-nume")], ["BN CLIENT", "BN FURNIZOR", "", "", true]);
  }
  bine("meniul Financiar e pe pagină, cu Bancă imediat după Note contabile", /Note contabile<\/a>\s*<a[^>]*href="\/banca"/.test(r.corp), "");
  const ist = r.corp.slice(r.corp.indexOf("data-extrase-istoric"));
  bine("istoricul spune câte tranzacții n-au notă pe cont și de când", ist.includes("data-note-ramase") && ist.includes("6 din 6") && ist.includes("05.04.2031"), "");

  q(`DELETE FROM extrase_banca WHERE cont = '${IBAN}'`);
  r = await cer("get", "/banca", FIN, { query: { status: "toate", perioada: "custom", de_la: "2031-04-01", pana_la: "2031-04-30" } });
  bine("când banca extrasului nu se știe și Conta are mai multe 5121, pagina întreabă o dată care e", r.corp.includes("data-cont-conta") && r.corp.includes('value="5121.BRD"') && r.corp.includes('value="5121.BCR"') && /\? = <span[^>]*>4111\.00044/.test(r.corp) && /627<\/span> = \?/.test(r.corp), "");
  r = await cer("post", "/banca/cont-conta", FIN, { body: { iban: IBAN, simbol: "4111.00044" } });
  bine("nu se poate alege altceva decât un cont de bancă", /eroare=/.test(unde(r)), unde(r));
  r = await cer("post", "/banca/cont-conta", FIN, { body: { iban: IBAN, simbol: "5121.BRD" } });
  r = await cer("get", "/banca", FIN, { query: { status: "toate", perioada: "custom", de_la: "2031-04-01", pana_la: "2031-04-30" } });
  bine("după alegere întrebarea dispare și propunerile au contul", !r.corp.includes("data-cont-conta") && /627<\/span> = <span title="Cont BRD lei">5121\.BRD/.test(r.corp), "");

  q(`DELETE FROM banca_conturi_conta WHERE iban = '${IBAN}'`);
  q(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif, adus_la) VALUES ('98801', '5124.EUR', 'RO49 AAAA 1B31 0075 9384 0000', 0, NULL, '2031-03-01 00:00:00')`);
  egal("analiticul din Conta care are IBAN-ul în denumire e ales singur, fără întrebare", BN.contBanca(una(T.com), await BN.context()), "5124.EUR");
  q(`DELETE FROM conta_conturi WHERE firma_cif = '98801' AND simbol = '5124.EUR'`);
  await BN.tineMinte(IBAN, "5121.BRD", FIN);

  console.log("\n── Potrivirea după CUI și confirmarea ──────────────────────");
  r = await cer("post", "/banca/potriveste-din-nou", FIN, {});
  egal("încasarea de 1.210 se potrivește cu factura clientului după CUI și sumă; plata cu alt nume, tot după CUI", [/potrivite=2/.test(unde(r)), una(T.inc).status, una(T.inc).factura_id, una(T.pla).status, una(T.pla).factura_id, una(T.cui).status], [true, "potrivita", FV, "potrivita", FA, "nepotrivita"]);
  bine("motivul spune că a fost CUI-ul", /CUI/.test(una(T.inc).potrivire_motiv), una(T.inc).potrivire_motiv);
  r = await cer("post", `/banca/${T.inc}/confirma`, FIN, {});
  egal("confirmarea face plata pe factură, o marchează încasată și scrie nota de bancă, validată", [una(T.inc).status, Number(unul(`SELECT COUNT(*) FROM plati WHERE factura_id = ${FV}`)), unul(`SELECT status FROM facturi WHERE id = ${FV}`), nota(T.inc)], ["confirmata", 1, "platita", ["banca_incasare", "5121.BRD", "4111.00044", 1210, "validata", F, "2031-04-05"]]);

  console.log("\n── Notele sigure, dintr-o apăsare ──────────────────────────");
  r = await cer("post", "/banca/note-sigure", FIN, {});
  egal("se fac cele sigure — comisionul, transferul firmei și încasarea de la clientul cunoscut; plata încă neconfirmată și cardul rămân", [/note=3\b/.test(unde(r)), nota(T.com), nota(T.pla) || null, nota(T.card) || null, una(T.com).status], [true, ["banca_comision", "627", "5121.BRD", 0.51, "validata", F, "2031-04-05"], null, null, "nota"]);
  r = await cer("post", `/banca/${T.pla}/confirma`, FIN, {});
  egal("plata confirmată: factura furnizorului plătită și nota 401 analitic = banca", [unul(`SELECT status FROM facturi WHERE id = ${FA}`), nota(T.pla)], ["platita", ["banca_plata", "401.00888", "5121.BRD", 605, "validata", F, "2031-04-06"]]);

  console.log("\n── Nota scrisă de om ───────────────────────────────────────");
  r = await cer("get", `/banca/${T.card}/nota`, FIN, {});
  bine("formularul arată tranzacția și propunerea, cu banca pe credit", r.cod === 200 && r.corp.includes("data-form-nota-banca") && /name="cont_credit" value="5121\.BRD"/.test(r.corp) && /name="cont_debit" value=""/.test(r.corp), r.cod);
  r = await cer("post", `/banca/${T.card}/nota`, FIN, { body: { cont_debit: "", cont_credit: "5121.BRD" } });
  bine("fără amândouă conturile nu se validează", /eroare=/.test(unde(r)) && !nota(T.card), unde(r));
  r = await cer("post", `/banca/${T.card}/nota`, FIN, { body: { cont_debit: "473", cont_credit: "5121.BRD" } });
  bine("nici cu 473", /eroare=/.test(unde(r)) && !nota(T.card), unde(r));
  r = await cer("post", `/banca/${T.card}/nota`, FIN, { body: { cont_debit: "624", cont_credit: "5121.BCR", explicatie: "Taxi delegatie" } });
  egal("cu conturile scrise de om, nota intră validată și tranzacția nu mai e de lucrat", [/note=1/.test(unde(r)), nota(T.card), una(T.card).status, unul(`SELECT modificat_de FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ${T.card}`)], [true, ["banca_plata", "624", "5121.BCR", 85.5, "validata", F, "2031-04-07"], "nota", "Bn Stefania"]);
  egal("contul de bancă scris de om e ținut minte pe IBAN și propus de aici înainte", BN.contBanca(una(T.cui), await BN.context()), "5121.BCR");
  r = await cer("post", `/banca/${T.card}/nota`, FIN, { body: { cont_debit: "625", cont_credit: "5121.BRD" } });
  egal("nota se poate corecta; rămâne una singură", [Number(unul(`SELECT COUNT(*) FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id = ${T.card}`)), nota(T.card).slice(1, 3)], [1, ["625", "5121.BRD"]]);

  // Ce a validat omul se ține minte pentru tranzacțiile la fel (lib/banca-invatate.js, 22.12.2026).
  {
    const C3 = await BN.context();
    const tc = una(T.card);
    const urm = BN.propune(Object.assign({}, tc, { id: 0, suma: -41.2, data: "2031-05-02", descriere: String(tc.descriere).replace(/\d+/g, "7") }), C3, null);
    egal("următoarea plată la fel primește conturile validate de om, cu banca ei, și e sigură", [urm.debit, urm.credit, urm.sigur, urm.invatat], ["625", "5121.BRD", true, true]);
    const alta = BN.propune(Object.assign({}, tc, { id: 0, suma: 41.2, data: "2031-05-02" }), C3, null);
    bine("o încasare de la același nume nu ia conturile plății", !alta.invatat, [alta.debit, alta.credit]);
  }

  console.log("\n── Notele ajung în Note contabile și la trimiterea în Conta ─");
  const NC = require("./lib/note-contabile");
  await NC.genereaza().catch(() => null);
  egal("regenerarea notelor din ERP nu le șterge pe cele de bancă", Number(unul(`SELECT COUNT(*) FROM note_contabile WHERE sursa_tip = 'banca' AND sursa_id BETWEEN 98811 AND 98820`)), 6);
  const CT = require("./lib/conta-trimitere");
  const dt = await CT.deTrimis({ firma: F, luna: "2031-04" });
  egal("toate cele șase note de bancă sunt la rând pentru Conta, fiecare pe documentul ei", (dt.deTrimis || []).filter((g) => /^banca_/.test(g.operatiune)).map((g) => [g.operatiune, g.cont_debit, g.cont_credit, g.suma]).sort(), [["banca_alta", "581", "5121.BRD", 300], ["banca_comision", "627", "5121.BRD", 0.51], ["banca_incasare", "5121.BRD", "4111.00044", 1210], ["banca_incasare", "5121.BRD", "4111.00044", 77], ["banca_plata", "401.00888", "5121.BRD", 605], ["banca_plata", "625", "5121.BRD", 85.5]]);
  r = await cer("get", "/banca", FIN, { query: { status: "toate", perioada: "custom", de_la: "2031-04-01", pana_la: "2031-04-30" } });
  if (process.env.DBG) { const j = r.corp.indexOf("data-nota-banca"); console.log("DBG2", j, r.corp.slice(j - 60, j + 160), r.corp.slice(r.corp.indexOf("data-extrase-istoric")).match(/\d+ din \d+/g)); }
  bine("pe pagină, tranzacțiile cu notă arată conturile și duc la notă; când toate au notă, nu mai e nimic de generat", /data-nota-banca="\d+"><b[^>]*>627<\/b> = <b title="Cont BRD lei" data-cont-descris>5121\.BRD<\/b>/.test(r.corp) && !r.corp.includes("data-genereaza-nota="), "");

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
