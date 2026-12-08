"use strict";
// Achizițiile administrative cu preaprobare față de buget (Vali, 08.12.2026; lib/achizitii-admin.js).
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
for (const m of ["achizitii-admin"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const A = require(path.join(RAD, "lib", "achizitii-admin.js"));
const AN = 2096, C = "/achizitii-admin";
const GABI = { id: 99611, nume: "Aatest Gabi", rol: "achizitii" }, MIRELA = { id: 99612, nume: "Aatest Mirela", rol: "admin" }, VALI = { id: 99613, nume: "Aatest Vali", rol: "admin" }, ALTUL = { id: 99614, nume: "Aatest Altul", rol: "vanzari" };
let cat, cat2, pastrati = [];
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN (99611, 99612, 99613, 99614)`);
  q(`DELETE FROM achizitii_admin_cereri WHERE an IN (${AN}, ${AN + 1})`);
  q(`DELETE FROM balante_snapshot WHERE eticheta LIKE 'AATEST %'`);
  q(`DELETE FROM buget_valori WHERE an IN (${AN}, ${AN + 1})`);
  q(`DELETE FROM buget_conturi WHERE categorie_id IN (SELECT id FROM buget_categorii WHERE an IN (${AN}, ${AN + 1}))`);
  q(`DELETE FROM buget_categorii WHERE an IN (${AN}, ${AN + 1})`);
  q(`DELETE FROM utilizatori WHERE id IN (99611, 99612, 99613, 99614)`);
}
const cerere = (id) => q(`SELECT * FROM achizitii_admin_cereri WHERE id = ${id}`)[0];
const noua = async (user, body) => { const r = await cer("post", C, user, { body }); const m = unde(r).match(/achizitii-admin\/(\d+)/); return { r, id: m ? Number(m[1]) : 0 }; };
const anunt = (uid, cheie) => q(`SELECT id FROM anunturi_utilizator WHERE utilizator_id = ${uid} AND cheie = ?`, [cheie]).length;
(async () => {
  curata();
  pastrati = q("SELECT utilizator_id, nivel FROM achizitii_admin_aprobatori");
  q("DELETE FROM achizitii_admin_aprobatori");
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (99611, 'Aatest Gabi', 'aa1@test', 'x', 'x', 'achizitii', 1), (99612, 'Aatest Mirela', 'aa2@test', 'x', 'x', 'admin', 1), (99613, 'Aatest Vali', 'aa3@test', 'x', 'x', 'admin', 1), (99614, 'Aatest Altul', 'aa4@test', 'x', 'x', 'vanzari', 1)`);
  cat = Number(q(`INSERT INTO buget_categorii (an, fel, nume, ordine) VALUES (${AN}, 'cheltuiala', 'Aatest Birotică', 1) RETURNING id`)[0].id);
  cat2 = Number(q(`INSERT INTO buget_categorii (an, fel, nume, ordine) VALUES (${AN + 1}, 'cheltuiala', 'Aatest Alt an', 1) RETURNING id`)[0].id);
  q(`INSERT INTO buget_conturi (categorie_id, cont) VALUES (${cat}, '6028')`);
  for (let l = 1; l <= 12; l++) q(`INSERT INTO buget_valori (an, luna, categorie_id, cont, suma) VALUES (${AN}, ${l}, ${cat}, NULL, 5000)`);
  let r = await A.scrieAprobatori({ nivel1: [String(MIRELA.id)], nivel2: [] });
  bine("fără nimeni pe treapta a doua nu se salvează aprobatorii", r.ok === false);
  await A.scrieAprobatori({ nivel1: [String(MIRELA.id)], nivel2: [String(VALI.id)] });
  const ap = await A.aprobatori();
  egal("Mirela pe treapta 1, Vali pe treapta 2", [A.nivelulLui(ap, MIRELA), A.nivelulLui(ap, VALI), A.nivelulLui(ap, GABI)], [1, 2, 0]);

  console.log("── Cererea ──────────────────────────────────────────────────");
  let x = await noua(GABI, { ce: "", suma: "100", luna: `${AN}-03`, categorie_id: String(cat) });
  bine("fără „ce se cumpără” nu pleacă, iar ce a scris rămâne în formular", !x.id && /eroare=/.test(unde(x.r)) && /suma=100/.test(unde(x.r)), unde(x.r));
  x = await noua(GABI, { ce: "Scaune", suma: "abc", luna: `${AN}-03`, categorie_id: String(cat) });
  bine("sumă care nu e număr: refuzat", !x.id, unde(x.r));
  x = await noua(GABI, { ce: "Scaune", suma: "100", luna: `${AN}-03`, categorie_id: String(cat2) });
  bine("categoria trebuie să fie din bugetul anului în care cade luna", !x.id && /bugetul%20?\+?2096|bugetul\+2096|2096/.test(unde(x.r)), unde(x.r));
  x = await noua(GABI, { ce: "Scaune birou", fel: "produs", furnizor: "Mobila SRL", suma: "3.000,00", periodicitate: "fixa", luna: `${AN}-03`, categorie_id: String(cat), detalii: "6 scaune" });
  const c1 = x.id;
  bine("Gabi face cererea: așteaptă aprobarea, cu suma, luna și cine a cerut-o; aprobatorii sunt anunțați", c1 > 0 && cerere(c1).stare === "ceruta" && Number(cerere(c1).suma) === 3000 && Number(cerere(c1).luna_start) === 3 && cerere(c1).cerut_de === "Aatest Gabi" && anunt(MIRELA.id, `achizitie-admin-${c1}-noua`) === 1 && anunt(VALI.id, `achizitie-admin-${c1}-noua`) === 1 && anunt(GABI.id, `achizitie-admin-${c1}-noua`) === 0, JSON.stringify(cerere(c1)));
  r = await cer("post", `${C}/${c1}/aproba`, GABI);
  bine("cine nu e aprobator nu aprobă", /eroare=/.test(unde(r)) && cerere(c1).stare === "ceruta", unde(r));
  r = await cer("get", `${C}/${c1}`, MIRELA);
  bine("aprobatorul vede cum stă categoria: buget ian–mar 15.000, nimic realizat, după cerere rămân 12.000", r.cod === 200 && r.corp.includes('data-aa-buget="incape"') && r.corp.includes("15.000,00 lei") && r.corp.includes("12.000,00 lei") && r.corp.includes("data-aa-aproba") && r.corp.includes("data-aa-respinge"), r.cod);
  r = await cer("get", `${C}/${c1}`, ALTUL);
  bine("altcineva, care nici n-a cerut-o, nici n-o aprobă, nu o vede", r.cod !== 200 && unde(r) === C, r.cod);
  r = await cer("post", `${C}/${c1}/aproba`, MIRELA);
  bine("Mirela o aprobă: încape în buget, deci e aprobată direct; Gabi e anunțată", cerere(c1).stare === "aprobata" && cerere(c1).aprobat1_de === "Aatest Mirela" && !cerere(c1).aprobat2_la && anunt(GABI.id, `achizitie-admin-${c1}-aprobata`) === 1, JSON.stringify(cerere(c1)));

  console.log("── Peste buget ──────────────────────────────────────────────");
  x = await noua(GABI, { ce: "Dulap arhivă", suma: "16000", luna: `${AN}-03`, categorie_id: String(cat) });
  const c2 = x.id;
  let f = await A.fataDeBuget(cerere(c2));
  egal("bugetul până în martie e 15.000 și cererea aprobată înainte NU se scade: 16.000 trece cu 1.000", [f.s.buget, f.s.realizat, f.s.disponibil, f.peste], [15000, 0, 15000, 1000]);
  r = await cer("post", `${C}/${c2}/aproba`, MIRELA);
  bine("aprobată de Mirela, dar rămâne „peste buget”, cu suma depășită, și pleacă la treapta a doua", cerere(c2).stare === "peste_buget" && Number(cerere(c2).peste_buget_cu) === 1000 && cerere(c2).aprobat1_de === "Aatest Mirela" && anunt(VALI.id, `achizitie-admin-${c2}-peste`) === 1 && /a%20doua%20aprobare/.test(unde(r)), JSON.stringify(cerere(c2)) + unde(r));
  r = await cer("post", `${C}/${c2}/aproba`, MIRELA);
  bine("Mirela n-o poate trece singură mai departe", /eroare=/.test(unde(r)) && cerere(c2).stare === "peste_buget", unde(r));
  r = await cer("get", `${C}/${c2}`, VALI);
  bine("Vali vede depășirea și butonul „Aprob, deși e peste buget”", r.corp.includes('data-aa-buget="peste"') && r.corp.includes("Peste buget cu") && r.corp.includes("1.000,00 lei") && r.corp.includes("Aprob, deși e peste buget"), "");
  r = await cer("post", `${C}/${c2}/aproba`, VALI);
  bine("Vali o aprobă: aprobată, cu a doua semnătură", cerere(c2).stare === "aprobata" && cerere(c2).aprobat2_de === "Aatest Vali" && cerere(c2).aprobat1_de === "Aatest Mirela", JSON.stringify(cerere(c2)));

  console.log("── Sumă lunară ──────────────────────────────────────────────");
  x = await noua(GABI, { ce: "Abonament telefonie", fel: "serviciu", suma: "2000", periodicitate: "lunara", luna: `${AN}-10`, categorie_id: String(cat) });
  const c3 = x.id;
  egal("lunară din octombrie, fără număr de luni: până în decembrie, 3 × 2.000", [A.luniCerere(cerere(c3)), A.valoareAn(cerere(c3))], [[10, 11, 12], 6000]);
  await cer("post", `${C}/${c3}/aproba`, MIRELA);
  egal("încape în fiecare lună: aprobată", cerere(c3).stare, "aprobata");
  x = await noua(MIRELA, { ce: "Curățenie", fel: "serviciu", suma: "4000", periodicitate: "lunara", luna: `${AN}-11`, luni: "2", categorie_id: String(cat) });
  const c4 = x.id;
  f = await A.fataDeBuget(cerere(c4));
  egal("4.000 pe lună în noiembrie și decembrie = 8.000, față de bugetul până în decembrie (60.000): încape", [f.valoare, f.s.buget, f.peste], [8000, 60000, 0]);
  r = await cer("post", `${C}/${c4}/aproba`, MIRELA);
  bine("Mirela nu-și aprobă propria cerere", /eroare=/.test(unde(r)) && cerere(c4).stare === "ceruta", unde(r));
  r = await cer("post", `${C}/${c4}/respinge`, VALI, { body: { motiv: "" } });
  bine("respingerea cere un motiv", /eroare=/.test(unde(r)) && cerere(c4).stare === "ceruta", unde(r));
  r = await cer("post", `${C}/${c4}/respinge`, VALI, { body: { motiv: "Prea scump, cere altă ofertă" } });
  bine("respinsă cu motiv; cel care a cerut-o e anunțat", cerere(c4).stare === "respinsa" && cerere(c4).motiv_respingere === "Prea scump, cere altă ofertă" && anunt(MIRELA.id, `achizitie-admin-${c4}-respinsa`) === 1, JSON.stringify(cerere(c4)));
  x = await noua(VALI, { ce: "Laptop", suma: "34000", luna: `${AN}-06`, categorie_id: String(cat) });
  await cer("post", `${C}/${x.id}/aproba`, VALI);
  bine("treapta a doua își poate aproba și propria cerere, chiar peste buget; se ține minte depășirea", cerere(x.id).stare === "aprobata" && Number(cerere(x.id).peste_buget_cu) === 4000 && cerere(x.id).aprobat2_de === "Aatest Vali", JSON.stringify(cerere(x.id)));

  console.log("── Retragere, anulare, liste ────────────────────────────────");
  x = await noua(GABI, { ce: "Toner", suma: "300", luna: `${AN}-04`, categorie_id: String(cat) });
  r = await cer("post", `${C}/${x.id}/anuleaza`, ALTUL);
  bine("altcineva nu-i poate retrage cererea", /eroare=/.test(unde(r)) && cerere(x.id).stare === "ceruta", unde(r));
  await cer("post", `${C}/${x.id}/anuleaza`, GABI);
  egal("Gabi își retrage cererea neaprobată", cerere(x.id).stare, "anulata");
  r = await cer("post", `${C}/${c1}/anuleaza`, MIRELA);
  bine("o cerere aprobată n-o anulează treapta 1", /eroare=/.test(unde(r)) && cerere(c1).stare === "aprobata", unde(r));
  await cer("post", `${C}/${c1}/anuleaza`, VALI);
  egal("anulată de treapta 2", cerere(c1).stare, "anulata");

  console.log("── Realizatul din contabilitate și anul fără buget ──────────");
  // Balanța ianuarie–februarie: pe contul categoriei s-au cheltuit 9.000.
  q(`INSERT INTO balante_snapshot (eticheta, data_de_la, data_pana, cont, denumire, r_d, r_c) VALUES ` + [["6028", 9000], ["607", 1000], ["641", 1000], ["666", 1000], ["6123", 1000], ["707", 20000], ["704", 100]].map(([c, v]) => `('AATEST ${AN}', '${AN}-01-01', '${AN}-02-28', '${c}', 'x', ${v}, ${v})`).join(","));
  x = await noua(GABI, { ce: "Mobilier", suma: "7000", luna: `${AN}-03`, categorie_id: String(cat) });
  f = await A.fataDeBuget(cerere(x.id));
  egal("cu 9.000 realizați în contabilitate, din cei 15.000 până în martie rămân 6.000: cererea de 7.000 trece cu 1.000", [f.s.buget, f.s.realizat, f.s.disponibil, f.peste], [15000, 9000, 6000, 1000]);
  r = await cer("get", `${C}/${x.id}`, MIRELA);
  bine("pagina arată realizatul din contabilitate și până la ce lună sunt balanțe", r.corp.includes("9.000,00 lei") && r.corp.includes("balanțe până în februarie") && r.corp.includes('data-aa-buget="peste"'), "");
  await cer("post", `${C}/${x.id}/anuleaza`, GABI);
  x = await noua(GABI, { ce: "Apă", suma: "500", luna: `${AN + 1}-02`, categorie_id: String(cat2) });
  r = await cer("get", `${C}/${x.id}`, MIRELA);
  await cer("post", `${C}/${x.id}/aproba`, MIRELA);
  bine("categorie fără buget pe anul cererii: nu e cu ce compara, se aprobă pe treapta 1", r.corp.includes('data-aa-buget="fara"') && cerere(x.id).stare === "aprobata" && Number(cerere(x.id).peste_buget_cu) === 0, JSON.stringify(cerere(x.id)));
  r = await cer("get", C, GABI);
  bine("Gabi își vede doar cererile ei, fără „De aprobat” și fără setarea aprobatorilor", r.cod === 200 && r.corp.includes("Cererile mele") && r.corp.includes("Scaune birou") && !r.corp.includes("Curățenie") && !r.corp.includes("data-aa-de-aprobat") && !r.corp.includes("data-aa-aprobatori") && r.corp.includes("data-aa-noua"), r.cod);
  x = await noua(GABI, { ce: "Rafturi", suma: "100", luna: `${AN}-05`, categorie_id: String(cat) });
  r = await cer("get", C, MIRELA);
  bine("aprobatorul vede tot, cu lista „De aprobat”; administratorul are și setarea aprobatorilor", r.corp.includes("data-aa-de-aprobat") && r.corp.includes("Rafturi") && r.corp.includes("Curățenie") && r.corp.includes("data-aa-aprobatori"), r.cod);
  r = await cer("post", `${C}/aprobatori`, GABI, { body: { nivel2: String(GABI.id) } });
  egal("doar administratorul schimbă aprobatorii", r.cod, 403);

  q("DELETE FROM achizitii_admin_aprobatori");
  for (const p of pastrati) q(`INSERT INTO achizitii_admin_aprobatori (utilizator_id, nivel) VALUES (${Number(p.utilizator_id)}, ${Number(p.nivel)})`);
  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nToate verificările au trecut.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
