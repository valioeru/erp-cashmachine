"use strict";
// Trimiterea notelor contabile in SmartBill Conta: totaluri pe produs, lot, coada, procent, „Update in Conta” (Vali, 14.12.2026).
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
for (const m of ["note-contabile"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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
const CT = require(path.join(RAD, "lib", "conta-trimitere.js"));
const FIN = { id: 98701, nume: "Ct Stefania", rol: "financiar" };
const AGENT = { id: 98702, nume: "Ct Agent", rol: "vanzari" };
const F = 98711, LUNA = "2031-03";
function curata() {
  const loturi = q(`SELECT id FROM conta_loturi WHERE firma_id = ${F}`).map((x) => Number(x.id));
  if (loturi.length) q(`DELETE FROM conta_lot_note WHERE lot_id IN (${loturi.join(",")})`);
  q(`DELETE FROM conta_loturi WHERE firma_id = ${F}`);
  q(`DELETE FROM conta_luni WHERE firma_id = ${F}`);
  q(`DELETE FROM conta_grupe_trimise WHERE firma_id = ${F}`);
  q(`DELETE FROM note_contabile WHERE firma_id = ${F}`);
  q(`DELETE FROM firme WHERE id = ${F}`);
}
let nrSursa = 0;
const nota = (doc, data, op, d, c, suma, stare, tip, produs) => Number(unul(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, stare, produs) VALUES (${F}, '${data}', '${op}', '${tip || "manual"}', ${tip ? 987000 + ++nrSursa : 0}, '${tip ? doc : ""}', '${doc}', '${d}', '${c}', ${suma}, 'Producție în curs: ${produs || "Ct"}, 3.024 rola, palet ${doc}', '${stare}', ${produs ? "'" + produs + "'" : "NULL"}) RETURNING id`));
const corp = (r) => JSON.parse(String(r.corp || "{}"));
const scurt = (p) => p.deTrimis.map((g) => [g.actiune, g.data, g.cont_debit, g.cont_credit, g.suma, g.note]);

(async () => {
  curata();
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${F}, 'Ct Firma SRL', 'RO98711', 0, 1)`);
  // Patru paleți din același produs, în două zile, pe aceleași conturi: în Conta trebuie să ajungă O notă pe lună.
  // Alt produs = altă notă. Recepția (fără produs) pleacă singură.
  const A1 = nota("CT-P1", "2031-03-05", "productie_in_curs", "331", "711", 100, "validata", "iesire", "Ct folie");
  const A2 = nota("CT-P2", "2031-03-05", "productie_in_curs", "331", "711", 100, "validata", "iesire", "Ct folie");
  const A3 = nota("CT-P3", "2031-03-05", "productie_in_curs", "331", "711", 50.5, "validata", "iesire", "Ct folie");
  const B1 = nota("CT-P4", "2031-03-06", "productie_in_curs", "331", "711", 70, "validata", "iesire", "Ct folie");
  nota("CT-P6", "2031-03-05", "productie_in_curs", "331", "711", 33, "validata", "iesire", "Ct jumbo");
  nota("CT-R1", "2031-03-07", "receptie_fara_factura", "301", "408", 900, "validata", "receptie");
  const M1 = nota("CT-M1", "2031-03-09", "manual", "6811", "2813", 250, "validata");
  const M2 = nota("CT-M2", "2031-03-09", "manual", "6811", "2813", 250, "validata");
  nota("CT-Z", "2031-03-10", "consum_intern", "601", "301", 0, "validata", "iesire");
  const N4 = nota("CT-N", "2031-03-11", "consum_productie", "473", "301", 80, "modificata", "iesire");
  nota("CT-F", "2031-03-12", "factura_emisa", "4111.1", "707", 1000, "validata", "factura");
  const N6 = nota("CT-A", "2031-04-02", "manual", "628", "401", 40, "validata");
  let r, p;

  console.log("\n── Ce pleacă: totaluri, nu paleți ──────────────────────────");
  p = await CT.deTrimis({ firma: F, luna: LUNA });
  const dupaSuma = (x) => scurt(x).sort((a, b) => a[4] - b[4]);
  egal("același produs, pe toată luna, pe aceleași conturi = O notă cu suma paleților și data ultimei mișcări; alt produs, recepția și notele scrise de mână, separat", dupaSuma(p), [["noua", "2031-03-05", "331", "711", 33, 1], ["noua", "2031-03-09", "6811", "2813", 250, 1], ["noua", "2031-03-09", "6811", "2813", 250, 1], ["noua", "2031-03-06", "331", "711", 320.5, 4], ["noua", "2031-03-07", "301", "408", 900, 1], ["noua", "2031-03-12", "4111.1", "707", 1000, 1]]);
  const gFolie = p.deTrimis.find((g) => g.note === 4);
  egal("nota strânsă spune produsul, câte mișcări are și luna", [gFolie.explicatie, gFolie.document], ["Producție în curs: Ct folie, 4 mișcări în 03.2031", "ERP 03.2031"]);
  egal("rămân de rezolvat: cea fără valoare și cea cu cont de lămurit (473); factura pleacă și ea", p.sarite, { fara_valoare: 1, de_lamurit: 1, operatiune_nebifata: 0, trimise_neschimbate: 0, suma_mare: 0, fara_pret: 0 });
  const gFact = p.deTrimis.find((g) => g.operatiune === "factura_emisa");
  egal("factura pleacă singură, pe documentul ei, nu strânsă cu altele", [gFact.note, gFact.document, gFact.cheie.split("|")[0]], [1, "CT-F", "nota"]);
  // Factura a fost verificată; restul testului urmărește lotul celorlalte cinci note.
  q(`DELETE FROM note_contabile WHERE firma_id = ${F} AND document = 'CT-F'`);
  q(`UPDATE note_contabile SET stare = 'propusa' WHERE id = ${M2}`);
  bine("nota nu trebuie validată de om ca să plece: și o propunere în regulă se trimite", (await CT.deTrimis({ firma: F, luna: LUNA })).deTrimis.some((g) => g.randuri.some((x) => Number(x.id) === M2)));
  q(`UPDATE note_contabile SET stare = 'validata' WHERE id = ${M2}`);
  bine("fără firmă sau cu o lună dinainte de decembrie 2026 nu se face nimic", Boolean((await CT.deTrimis({ firma: 0, luna: LUNA })).eroare) && Boolean((await CT.deTrimis({ firma: F, luna: "2026-10" })).eroare));
  egal("lunile din care se alege: din decembrie 2026 până în luna curentă, cea mai nouă întâi", CT.luni("2027-01-15"), ["2027-01", "2026-12"]);
  bine("noiembrie 2026 nu se trimite niciodată, nici dacă s-ar redeschide în Conta", Boolean((await CT.deTrimis({ firma: F, luna: "2026-11" })).eroare) && CT.LUNA_START === "2026-12");
  egal("facturile emise și cele de la furnizori se trimit din oficiu, cu TVA-ul lor", CT.operatiuniDinOficiu().filter((o) => /^factura_/.test(o)).sort(), ["factura_emisa", "factura_emisa_tva", "factura_furnizor", "factura_furnizor_tva"]);

  console.log("\n── Pagina și pornirea ──────────────────────────────────────");
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: "2031-03-01", la: "2031-03-31" } });
  bine("pagina are „Trimite în SmartBill Conta”, cu luna de ales și câte note pleacă", r.cod === 200 && r.corp.includes("data-trimite-conta") && r.corp.includes("Trimite în Conta") && r.corp.includes('name="conta_luna"') && r.corp.includes("o singură notă pentru toți paleții"), r.cod);
  r = await cer("post", "/financiar/note-contabile/conta/porneste", AGENT, { body: { firma: String(F), luna: LUNA } });
  egal("un agent nu pornește trimiterea", Number(unul(`SELECT COUNT(*) FROM conta_loturi WHERE firma_id = ${F}`)), 0);
  bine("înainte de prima trimitere butonul e „Trimite”, nu „Update”", !(await CT.aFostTrimis(F, LUNA)));
  await CT.scrieLuna(F, LUNA, false, FIN);
  r = await cer("post", "/financiar/note-contabile/conta/porneste", FIN, { body: { firma: String(F), luna: LUNA } });
  bine("luna închisă în Conta: nu pornește nimic și spune de ce", /eroare=/.test(unde(r)) && /%C3%AEnchis/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM conta_loturi WHERE firma_id = ${F}`)) === 0, unde(r).slice(0, 200));
  await CT.scrieLuna(F, LUNA, true, FIN);
  r = await cer("post", "/financiar/note-contabile/conta/porneste", FIN, { body: { firma: String(F), luna: LUNA } });
  const LOT = Number(unul(`SELECT MAX(id) FROM conta_loturi WHERE firma_id = ${F}`));
  egal("cu luna deschisă: lotul pornește, cu 5 note de scris (din 8 ale ERP-ului)", [/ok=/.test(unde(r)), (await CT.stare(LOT)).total, (await CT.stare(LOT)).stare, (await CT.stare(LOT)).procent], [true, 5, "in_asteptare", 0]);
  r = await cer("post", "/financiar/note-contabile/conta/porneste", FIN, { body: { firma: String(F), luna: LUNA } });
  bine("al doilea lot pe aceeași lună nu pornește cât primul e în lucru", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM conta_loturi WHERE firma_id = ${F}`)) === 1);

  console.log("\n── Scrierea, notă cu notă, și procentul ────────────────────");
  r = await cer("get", "/financiar/note-contabile/conta/coada.json", FIN, { query: {} });
  const c = corp(r).loturi.find((x) => x.lot === LOT);
  const rFolie = c.note.find((n) => n.note_nr === 4), rJumbo = c.note.find((n) => n.suma === 33), rRec = c.note.find((n) => n.suma === 900), rMan = c.note.filter((n) => n.suma === 250);
  bine("rândul din coadă își spune operațiunea și sursa, ca să se știe ce fel de document e în Conta", rFolie.operatiune === "productie_in_curs" && /^iesire#/.test(rFolie.sursa) && rFolie.note_ids === undefined, JSON.stringify([rFolie.operatiune, rFolie.sursa]));
  egal("coada dă notele de scris, cu tot ce trebuie pentru formularul din Conta", [c.luna, c.note.length, [rFolie.actiune, rFolie.data, rFolie.document, rFolie.cont_debit, rFolie.cont_credit, rFolie.suma, rFolie.note_nr]], [LUNA, 5, ["noua", "2031-03-06", "ERP 03.2031", "331", "711", 320.5, 4]]);
  bine("agentul nu vede coada", (await cer("get", "/financiar/note-contabile/conta/coada.json", AGENT, { query: {} })).cod === 403);
  r = await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT), rand: String(rFolie.rand), ok: "1", ref: "NC 501" } });
  egal("prima notă scrisă: 20%, lotul rulează", [corp(r).stare.procent, corp(r).stare.stare, corp(r).stare.facute], [20, "ruleaza", 1]);
  r = await cer("get", "/financiar/note-contabile/conta/stare.json", FIN, { query: { lot: String(LOT) } });
  egal("starea pentru bara de progres", [corp(r).procent, corp(r).total], [20, 5]);
  r = await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT), rand: String(rFolie.rand), ok: "1", ref: "NC 501" } });
  bine("același rând nu se raportează de două ori", r.cod === 400);
  await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT), rand: String(rJumbo.rand), ok: "1", ref: "NC 502" } });
  await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT), rand: String(rRec.rand), ok: "1", ref: "NC 504" } });
  const randM1 = Number(unul(`SELECT id FROM conta_lot_note WHERE lot_id = ${LOT} AND cheie = 'manual|${M1}'`)), randM2 = rMan.map((n) => Number(n.rand)).find((x) => x !== randM1);
  await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT), rand: String(randM1), ok: "1", ref: "NC 503" } });
  r = await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT), rand: String(randM2), ok: "0", mesaj: "contul 2813 nu există în plan" } });
  egal("ultima a dat eroare: lotul se închide la 100%, cu o eroare spusă", [corp(r).stare.procent, corp(r).stare.stare, corp(r).stare.facute, corp(r).stare.erori, /rămân de trimis/.test(corp(r).stare.mesaj)], [100, "gata", 4, 1, true]);

    {
    const sc = await CT.noteScrise();
    bine("notele scrise în Conta se știu pe id, cu documentul lor de acolo", sc.size >= 1 && [...sc.values()].every((x) => typeof x === "string"), String(sc.size));
    const pg = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: "2031-03-01", la: "2031-03-31", vedere: "paleti" } });
    bine("în listă: scrisă în Conta e verde, validată e albastru deschis, iar nota fără valoare sau pe 473 e „de verificat”, roșu", pg.cod === 200 && pg.corp.includes('badge verde" data-stare-nota="scrisa"') && pg.corp.includes('badge albastru">validată') && pg.corp.includes('badge rosu" data-stare-nota="de-verificat"'), pg.cod);
  }
  console.log("\n── După prima apăsare: „Update în Conta” ───────────────────");
  bine("butonul devine „Update în Conta”", await CT.aFostTrimis(F, LUNA));
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: "2031-03-01", la: "2031-03-31" } });
  bine("…și pe pagină", r.corp.includes("Update în Conta") && r.corp.includes("data-lot-conta"));
  p = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("ce s-a scris și nu s-a schimbat nu mai pleacă; nota cu eroare e încă de trimis, ca nouă", [scurt(p), p.sarite.trimise_neschimbate], [[["noua", "2031-03-09", "6811", "2813", 250, 1]], 7]);
  // Încă un palet din același produs, pe 20.03: nota produsului din Conta e de corectat, cu totalul nou.
  nota("CT-P5", "2031-03-20", "productie_in_curs", "331", "711", 10, "validata", "iesire", "Ct folie");
  q(`UPDATE note_contabile SET suma = 75 WHERE id = ${B1}`);
  p = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("un palet în plus și o sumă schimbată pe același produs: o singură notă de corectat, cu numărul ei din Conta și totalul nou", p.deTrimis.filter((g) => g.actiune === "corecteaza").map((g) => [g.data, g.suma, g.note, g.conta_ref]), [["2031-03-20", 335.5, 5, "NC 501"]]);
  // Nota scrisă de mână M1, trimisă, își schimbă luna: din martie trebuie scoasă.
  q(`UPDATE note_contabile SET data = '2031-04-09' WHERE id = ${M1}`);
  p = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("nota trimisă care nu mai e în luna asta: de scos din Conta", p.deTrimis.filter((g) => g.actiune === "scoate").map((g) => [g.conta_ref, g.suma]), [["NC 503", 0]]);
  r = await cer("post", "/financiar/note-contabile/conta/porneste", FIN, { body: { firma: String(F), luna: LUNA } });
  const LOT2 = Number(unul(`SELECT MAX(id) FROM conta_loturi WHERE firma_id = ${F}`));
  egal("al doilea lot ia doar ce s-a schimbat", [(await CT.stare(LOT2)).total, (await CT.coada(LOT2))[0].note.map((n) => n.actiune).sort()], [3, ["corecteaza", "noua", "scoate"]]);
  await CT.scrieLuna(F, LUNA, false, FIN);
  egal("luna închisă între timp oprește lotul: nu se mai scrie nimic", [(await CT.stare(LOT2)).stare, /închisă/.test((await CT.stare(LOT2)).mesaj)], ["oprit", true]);
  r = await cer("post", "/financiar/note-contabile/conta/raport", FIN, { body: { lot: String(LOT2), rand: String((await CT.noteleLotului(LOT2))[0].id), ok: "1", ref: "NC 777" } });
  bine("un lot oprit nu mai primește rezultate", r.cod === 400);

  console.log("\n── Orice problemă se spune ─────────────────────────────────");
  r = await cer("post", "/financiar/note-contabile/conta/porneste", FIN, { body: { firma: String(F), luna: "2031-07" } });
  bine("nimic de trimis: butonul nu tace, spune de ce", /eroare=/.test(unde(r)) && /Nu%20e%20nimic%20de%20trimis/.test(unde(r)) && /conta=1/.test(unde(r)), unde(r).slice(0, 200));
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: "2031-07-01", la: "2031-07-31", conta: "1", eroare: "Nu e nimic de trimis: test" } });
  bine("mesajul apare chiar în caseta de trimitere, iar butonul nu e niciodată stins", r.corp.includes("data-mesaj-conta") && r.corp.includes("Nu e nimic de trimis: test") && !/data-trimite-conta-buton[^>]*disabled/.test(r.corp));

  console.log("\n── Oprirea de către om și validarea lunii ──────────────────");
  await CT.scrieLuna(F, LUNA, true, FIN);
  r = await cer("post", "/financiar/note-contabile/conta/porneste", FIN, { body: { firma: String(F), luna: LUNA } });
  const LOT3 = Number(unul(`SELECT MAX(id) FROM conta_loturi WHERE firma_id = ${F}`));
  r = await cer("post", "/financiar/note-contabile/conta/opreste", FIN, { body: { lot: String(LOT3) } });
  egal("„Oprește trimiterea” închide lotul; notele rămân de trimis", [(await CT.stare(LOT3)).stare, (await CT.deTrimis({ firma: F, luna: LUNA })).deTrimis.length], ["oprit", 3]);
  q(`UPDATE note_contabile SET cont_debit = '601' WHERE id = ${N4}`);
  egal("după ce i se pune contul, nota „de lămurit” pleacă și ea; cea fără valoare rămâne pe loc", [(await CT.deTrimis({ firma: F, luna: LUNA })).deTrimis.length, (await CT.deTrimis({ firma: F, luna: LUNA })).sarite.de_lamurit, (await CT.deTrimis({ firma: F, luna: LUNA })).sarite.fara_valoare], [4, 0, 1]);
  bine("nota din altă lună nu intră niciodată în luna aleasă", !(await CT.deTrimis({ firma: F, luna: LUNA })).deTrimis.some((g) => g.randuri.some((x) => Number(x.id) === N6)));
  bine("A1–A3 există și stau în aceeași grupă", [A1, A2, A3].every(Boolean) && CT.cheieGrupa({ sursa_tip: "iesire", data: "2031-03-05", operatiune: "productie_in_curs", cont_debit: "331", cont_credit: "711", produs: "Ct folie" }) === "produs|productie_in_curs|331|711|Ct folie" && CT.cheieGrupa({ id: 7, sursa_tip: "receptie", operatiune: "receptie" }) === "nota|7" && Boolean(M2));

  console.log("\n── O singură notă: validată, trimisă, scrisă sau nu ─────────");
  q(`UPDATE note_contabile SET stare = 'propusa' WHERE id = ${N4}`);
  let u = await CT.trimiteUna(N4, FIN);
  bine("nota nevalidată nu pleacă: întâi se validează", !u.ok && /valideaz/.test(u.eroare), JSON.stringify(u));
  r = await cer("post", `/financiar/note-contabile/${N4}/valideaza`, FIN, { body: { inapoi: "firma=" + F } });
  egal("„Validează” de pe rând o trece pe validată", [unul(`SELECT stare FROM note_contabile WHERE id = ${N4}`), /ok=/.test(unde(r))], ["validata", true]);
  r = await cer("post", `/financiar/note-contabile/${N4}/trimite`, FIN, { body: { inapoi: "firma=" + F } });
  const LOT4 = Number(unul(`SELECT MAX(id) FROM conta_loturi WHERE firma_id = ${F}`));
  const rand4 = () => q(`SELECT id, stare FROM conta_lot_note WHERE lot_id = ${Number(unul(`SELECT MAX(id) FROM conta_loturi WHERE firma_id = ${F}`))}`);
  egal("„Trimite în Conta” pune la rând doar nota aceea; nu e încă „scrisă”", [/ok=/.test(unde(r)), (await CT.stare(LOT4)).total, rand4().map((x) => x.stare), (await CT.noteInLucru()).get(N4), (await CT.noteScrise()).has(N4)], [true, 1, ["la_rand"], { stare: "la_rand", mesaj: "" }, false]);
  r = await cer("post", `/financiar/note-contabile/${N4}/trimite`, FIN, { body: {} });
  egal("a doua apăsare nu o pune de două ori", [Number(unul(`SELECT COUNT(*) FROM conta_lot_note WHERE lot_id = ${LOT4}`)), /deja%20la%20r/.test(unde(r))], [1, true]);
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: `${LUNA}-01`, la: `${LUNA}-31`, vedere: "paleti" } });
  bine("în listă nota apare „la rând pentru Conta”, iar scrisele sunt ultimele", r.corp.includes('data-stare-nota="la-rand"') && (r.corp.indexOf('data-stare-nota="scrisa"') < 0 || r.corp.lastIndexOf('data-stare-nota="la-rand"') < r.corp.indexOf('data-stare-nota="scrisa"')), "");
  await CT.raporteaza({ lot: LOT4, rand: rand4()[0].id, ok: false, mesaj: "Contul 601.X nu există în Conta", user: FIN });
  egal("dacă nu s-a putut scrie, nota rămâne validată și ține motivul", [unul(`SELECT stare FROM note_contabile WHERE id = ${N4}`), (await CT.noteInLucru()).get(N4), (await CT.noteScrise()).has(N4)], ["validata", { stare: "eroare", mesaj: "Contul 601.X nu există în Conta" }, false]);
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: `${LUNA}-01`, la: `${LUNA}-31`, vedere: "paleti" } });
  bine("motivul se vede sub stare, iar nota are iar butonul de trimitere", r.corp.includes("data-nescrisa") && r.corp.includes("Contul 601.X nu există în Conta") && r.corp.includes(`data-trimite-rand="${N4}"`), "");
  u = await CT.trimiteUna(N4, FIN);
  await CT.raporteaza({ lot: u.lot, rand: rand4()[0].id, ok: true, ref: "NC 901", user: FIN });
  egal("abia după ce chiar e scrisă devine „scrisă în Conta”", [(await CT.noteScrise()).get(N4), (await CT.noteInLucru()).has(N4)], ["NC 901", false]);
  u = await CT.trimiteUna(N4, FIN);
  bine("o notă scrisă și neschimbată nu se mai trimite", !u.ok && /deja scrisă/.test(u.eroare), JSON.stringify(u));
  u = await CT.nuMaiEInConta(N4, FIN);
  egal("nota ștearsă din Conta nu mai apare ca scrisă și se poate trimite din nou", [u.ok, (await CT.noteScrise()).has(N4), (await CT.trimiteUna(N4, FIN)).ok], [true, false, true]);

  console.log("\n── Modificarea unei grupe strânse pe produs ────────────────");
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: `${LUNA}-01`, la: `${LUNA}-31` } });
  bine("rândul cu mai multe mișcări are „Modifică”, nu doar „paleții”", new RegExp(`data-modifica-grup="\\d+"`).test(r.corp), "");
  r = await cer("get", `/financiar/note-contabile/${A1}`, FIN, { query: { grup: `${A1}.${A2}.${A3}` } });
  bine("pagina spune că se modifică toată grupa", r.cod === 200 && r.corp.includes("data-modificare-de-grup") && r.corp.includes("3 mișcări"), r.cod);
  const inainte = q(`SELECT id, suma FROM note_contabile WHERE id IN (${A1}, ${A2}, ${A3}) ORDER BY id`).map((x) => Number(x.suma));
  r = await cer("post", `/financiar/note-contabile/${A1}`, FIN, { body: { cont_debit: "331.01", cont_credit: "711.01", suma: String(inainte[0]), grup: `${A1}.${A2}.${A3}.${N4}`, valideaza: "1" } });
  egal("conturile trec pe toate mișcările produsului, sumele rămân ale lor, iar o notă străină strecurată în listă nu e atinsă", [/ok=/.test(unde(r)), q(`SELECT cont_debit, cont_credit, stare FROM note_contabile WHERE id IN (${A1}, ${A2}, ${A3}) ORDER BY id`).map((x) => [x.cont_debit, x.cont_credit, x.stare]), q(`SELECT suma FROM note_contabile WHERE id IN (${A1}, ${A2}, ${A3}) ORDER BY id`).map((x) => Number(x.suma)), unul(`SELECT cont_debit FROM note_contabile WHERE id = ${N4}`) !== "331.01"], [true, [["331.01", "711.01", "validata"], ["331.01", "711.01", "validata"], ["331.01", "711.01", "validata"]], inainte, true]);

  console.log("\n── Sumele peste 300.000 lei stau la verificat ──────────────");
  await CT.opreste((await CT.ultimulLot(F, LUNA)).lot, "test", FIN).catch(() => null);
  q(`UPDATE note_contabile SET suma = 450000, stare = 'validata', mare_verificata_de = NULL WHERE id = ${N4}`);
  let dm = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("nota mare, chiar validată, nu e de trimis și e numărată la sume mari", [dm.deTrimis.some((g) => g.randuri.some((x) => Number(x.id) === N4)), dm.sarite.suma_mare], [false, 1]);
  u = await CT.trimiteUna(N4, FIN);
  bine("nici „Trimite în Conta” de pe rând n-o ia: spune că trebuie verificată", !u.ok && /300\.000/.test(u.eroare), JSON.stringify(u));
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: `${LUNA}-01`, la: `${LUNA}-31`, vedere: "paleti" } });
  bine("în listă apare „de verificat — sumă mare”, cu butonul de verificare", r.corp.includes("data-suma-mare") && r.corp.includes(`data-valideaza-mare="${N4}"`), "");
  r = await cer("post", `/financiar/note-contabile/${N4}/valideaza`, FIN, { body: { mare: "1", inapoi: "firma=" + F } });
  dm = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("după „Am verificat, validează” pleacă și ea, iar ERP-ul ține minte cine a verificat", [/ok=/.test(unde(r)), unul(`SELECT mare_verificata_de FROM note_contabile WHERE id = ${N4}`), dm.deTrimis.some((g) => g.randuri.some((x) => Number(x.id) === N4)), dm.sarite.suma_mare], [true, "Ct Stefania", true, 0]);

  console.log("\n── Produsele finite pe o recepție fără preț nu pleacă ──────");
  const RFP = 98795;
  q(`DELETE FROM receptii_linii WHERE receptie_id = ${RFP}`); q(`DELETE FROM receptii WHERE id = ${RFP}`);
  q(`INSERT INTO receptii (id, numar, sursa, stare, data) VALUES (${RFP}, 'CT-REC-FP', 'productie', 'finalizata', '${LUNA}-09')`);
  q(`INSERT INTO receptii_linii (receptie_id, produs_text, cantitate_asteptata, cantitate_primita, um, pret_unitar, stare) VALUES (${RFP}, 'Ct pungă fără preț', 1000, 1000, 'buc', NULL, 'primita')`);
  q(`UPDATE note_contabile SET suma = 5000, sursa_tip = 'receptie', sursa_id = ${RFP}, operatiune = 'produse_finite', cont_debit = '345', cont_credit = '711', mare_verificata_de = NULL WHERE id = ${N4}`);
  dm = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("nota de produse finite pe recepția fără preț nu e de trimis", [dm.deTrimis.some((g) => g.randuri.some((x) => Number(x.id) === N4)), dm.sarite.fara_pret], [false, 1]);
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: `${LUNA}-01`, la: `${LUNA}-31`, vedere: "paleti" } });
  bine("…și în listă scrie de ce", r.corp.includes("data-fara-pret"), "");
  q(`UPDATE receptii_linii SET pret_unitar = 5 WHERE receptie_id = ${RFP}`);
  dm = await CT.deTrimis({ firma: F, luna: LUNA });
  egal("cu preț pe recepție, nota pleacă", [dm.deTrimis.some((g) => g.randuri.some((x) => Number(x.id) === N4)), dm.sarite.fara_pret], [true, 0]);
  q(`UPDATE note_contabile SET sursa_tip = 'manual', sursa_id = 0, operatiune = 'manual' WHERE id = ${N4}`);
  q(`DELETE FROM receptii_linii WHERE receptie_id = ${RFP}`); q(`DELETE FROM receptii WHERE id = ${RFP}`);

  // „Trimite în Conta tot ce e validat" (Vali, 15.12.2026): pleacă doar grupele cu toate mișcările validate.
  console.log("\nDoar ce e validat:");
  const tot = await CT.deTrimis({ firma: F, luna: LUNA });
  const dv = await CT.deTrimis({ firma: F, luna: LUNA, doarValidate: true });
  const stari = (g) => g.randuri.map((x) => x.stare);
  bine("fiecare grupă știe dacă e toată validată", tot.deTrimis.filter((g) => g.actiune !== "scoate").every((g) => g.toateValidate === stari(g).every((x) => x === "validata")), JSON.stringify(tot.deTrimis.map((g) => [g.toateValidate, stari(g)])));
  bine("cu doarValidate rămân doar grupele validate, fără scoateri", dv.deTrimis.every((g) => g.actiune !== "scoate" && stari(g).every((x) => x === "validata")), JSON.stringify(dv.deTrimis.map(stari)));
  egal("numărul lor e al celor validate din trimiterea obișnuită", dv.deTrimis.length, tot.deTrimis.filter((g) => g.toateValidate && g.actiune !== "scoate").length);
  egal("cele nevalidate sunt numărate ca sărite", dv.sarite.nevalidate, tot.deTrimis.filter((g) => g.actiune !== "scoate" && !g.toateValidate).reduce((t, g) => t + g.note, 0));
  q(`UPDATE note_contabile SET stare = 'propusa' WHERE firma_id = ${F} AND data LIKE '${LUNA}%'`);
  const gol = await CT.porneste({ firma: F, luna: LUNA, doarValidate: true, user: { nume: "Test" } });
  bine("fără nimic validat nu pornește niciun lot", !gol.ok && /validat/.test(gol.eroare), JSON.stringify(gol));

  console.log("\n── Luna închisă din ERP ─────────────────────────────────────");
  {
    const NID = Number(unul(`SELECT MIN(id) FROM note_contabile WHERE firma_id = ${F} AND data LIKE '${LUNA}%'`));
    q(`UPDATE note_contabile SET stare = 'validata' WHERE firma_id = ${F} AND data LIKE '${LUNA}%'`);
    let x = await cer("post", "/financiar/note-contabile/conta/inchide-luna", AGENT, { body: { firma: String(F), luna: LUNA } });
    bine("un agent nu închide luna", Number(unul(`SELECT COALESCE(MAX(blocata), 0) FROM conta_luni WHERE firma_id = ${F} AND luna = '${LUNA}'`)) === 0);
    x = await cer("post", "/financiar/note-contabile/conta/inchide-luna", FIN, { body: { firma: String(F), luna: LUNA } });
    const st = await CT.lunaInConta(F, LUNA);
    bine("financiarul închide luna: e ținută ca închisă, cu cine și când", Number(st.blocata) === 1 && Number(st.deschisa) === 0 && st.blocata_de === FIN.nume && /ok=/.test(unde(x)), [st, unde(x).slice(0, 80)]);
    const pp = await CT.porneste({ firma: F, luna: LUNA, doarValidate: true, user: FIN });
    bine("în luna închisă nu mai pornește nicio trimitere în Conta", !pp.ok && /închis/.test(pp.eroare), pp);
    await CT.scrieLuna(F, LUNA, true, FIN);
    bine("ce se vede în SmartBill Conta („deschisă”) nu redeschide luna închisă din ERP", Number((await CT.lunaInConta(F, LUNA)).deschisa) === 0);
    x = await cer("post", `/financiar/note-contabile/${NID}/propunere`, FIN, { body: {} });
    bine("nota din luna închisă nu se mai întoarce la propunere și nu se mai modifică", /eroare=/.test(unde(x)) && unul(`SELECT stare FROM note_contabile WHERE id = ${NID}`) === "validata", unde(x).slice(0, 90));
    x = await cer("post", `/financiar/note-contabile/${NID}`, FIN, { body: { data: `${LUNA}-05`, firma_id: String(F), cont_debit: "628", cont_credit: "401", suma: "1" } });
    bine("…nici prin formularul ei", /eroare=/.test(unde(x)), unde(x).slice(0, 60));
    bine("nota din altă lună nu e oprită", (await CT.blocajNota(0, F, "2031-04-02")) === "" && /închisă/.test(await CT.blocajNota(0, F, `${LUNA}-02`)));
    x = await cer("post", "/financiar/note-contabile/conta/inchide-luna", FIN, { body: { firma: String(F), luna: LUNA, redeschide: "1" } });
    bine("financiarul nu o poate redeschide: doar proprietarul", /eroare=/.test(unde(x)) && Number((await CT.lunaInConta(F, LUNA)).blocata) === 1 && !CT.eProprietar(FIN) && !CT.eProprietar({ nume: "Admin", rol: "admin", email: "altcineva@example.com" }), unde(x).slice(0, 80));
    const pg = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F), de: `${LUNA}-01`, la: `${LUNA}-31`, conta: "1", conta_luna: LUNA } });
    bine("pagina spune că luna e închisă din ERP și nu arată butonul de redeschidere altcuiva", pg.corp.includes("data-luna-blocata") && !/name="redeschide"/.test(pg.corp), pg.cod);
    q(`UPDATE conta_luni SET blocata = 0 WHERE firma_id = ${F}`);
  }

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
