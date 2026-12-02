"use strict";
// Raportul „Mișcări de stoc pe produs".
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „Fă un raport cu mișcări stocuri per produs și
// cu breakdown pe comenzi la click pe stocuri. În rapoarte." · „Cu filtru pe
// perioadă etc. și afișat luna în curs standard."
//
// CE APĂRĂ:
//   • cantitatea de la intrare se reface corect din ce e acum pe palet, ce a
//     ieșit, ce s-a adăugat și ce s-a corectat — suma mișcărilor dă stocul;
//   • ieșirea cu tot paletul și cea parțială se numără o singură dată;
//   • pe perioadă: stoc la început, intrat, ieșit (pe comenzi, producție,
//     consum), corecții, stoc la sfârșit;
//   • defalcarea pe comenzi: câte o linie pe comandă, cu cât a ieșit și avizul;
//   • fără nicio alegere, pagina arată luna în curs;
//   • un palet scos fără ieșire scrisă se vede ca nepotrivire, nu se ascunde.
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
for (const m of ["rapoarte", "raport-miscari-stoc"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const MS = require(path.join(RAD, "lib", "miscari-stoc.js"));
const AUTH = require(path.join(RAD, "lib", "auth.js"));
const ADMIN = { id: 99211, nume: "Mstest Admin", rol: "admin" };
const P = 99221, FOLIE = 99241, BANDA = 99242, K1 = 99231, K2 = 99232;
const curat = (h) => String(h).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
function curata() {
  q(`DELETE FROM ct_palet_corectii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'MST-%')`);
  q(`DELETE FROM ct_palet_adaugari WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'MST-%')`);
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT i.id FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id WHERE p.cod LIKE 'MST-%')`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'MST-%')`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'MST-%')`);
  q(`DELETE FROM ct_paleti WHERE cod LIKE 'MST-%'`);
  q(`DELETE FROM comenzi WHERE id IN (${K1}, ${K2})`);
  q(`DELETE FROM produse WHERE id IN (${FOLIE}, ${BANDA})`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id = 99211`);
}

(async () => {
  console.log("── Socoteala ────────────────────────────────────────────────");
  // Un palet intrat cu 100; s-au adăugat 20, au ieșit 30 pe o comandă, iar o
  // corecție a scăzut 5. Acum are 85 pe el. Alt palet, de 40, a ieșit întreg.
  const d = {
    linii: [{ id: 1, produs_id: 7, cantitate: 85, um: "buc", palet: "A", data_intrare: "2026-11-10" }, { id: 2, produs_id: 7, cantitate: 40, um: "bucati", palet: "B", data_intrare: "2026-11-12", data_iesire: "2026-12-01" }],
    iesiriLinii: [{ palet_linie_id: 1, produs_id: 7, cantitate: 30, um: "buc", data: "2026-12-02", destinatie: "comanda", comanda_id: 5, comanda_numar: "CM-5", client: "Client SRL", aviz_id: 9, palet: "A" }],
    iesiriIntregi: [{ produs_id: 7, cantitate: 40, um: "buc", data: "2026-12-01", destinatie: "productie", palet: "B" }],
    adaugari: [{ palet_linie_id: 1, produs_id: 7, cantitate: 20, um: "buc", data: "2026-11-20", palet: "A" }],
    corectii: [{ palet_linie_id: 1, produs_id: 7, um: "buc", cantitate_veche: 90, cantitate_noua: 85, creat_la: "2026-12-03 09:00:00", motiv: "numărat din nou", palet: "A" }],
  };
  const m = MS.miscari(d);
  egal("intrarea se reface: 85 acum + 30 ieșite − 20 adăugate + 5 corectate = 100; paletul ieșit întreg a intrat cu 40", m.filter((x) => x.fel === "intrare").map((x) => [x.palet, x.cantitate, x.data]), [["A", 100, "2026-11-10"], ["B", 40, "2026-11-12"]]);
  egal("mișcările, în ordinea zilelor, cu semn", m.map((x) => [x.data, x.fel, x.cantitate]), [["2026-11-10", "intrare", 100], ["2026-11-12", "intrare", 40], ["2026-11-20", "adaugare", 20], ["2026-12-01", "iesire", -40], ["2026-12-02", "iesire", -30], ["2026-12-03", "corectie", -5]]);
  egal("suma mișcărilor dă exact ce e pe paletul rămas în depozit", [m.reduce((s, x) => s + x.cantitate, 0), [...MS.stocReal(d.linii, [])]], [85, [["7|buc", 85]]]);
  const pr = new Map([[7, { denumire: "Folie", cod: "F1" }]]);
  let r = MS.rezumat(m, "2026-12-01", "2026-12-31", pr, MS.stocReal(d.linii, []))[0];
  egal("decembrie: 160 la început, nimic intrat, 70 ieșite (30 pe comenzi, 40 în producție), corecție −5, 85 la sfârșit și acum", [r.inceput, r.intrat, r.iesit, r.peComenzi, r.productie, r.corectii, r.sfarsit, r.acum, r.nrComenzi, r.miscari, r.nepotrivire], [160, 0, 70, 30, 40, -5, 85, 85, 1, 3, 0]);
  r = MS.rezumat(m, "2026-11-01", "2026-11-30", pr)[0];
  egal("noiembrie: de la zero, 160 intrate (cu adăugarea), nimic ieșit, 160 la sfârșit", [r.inceput, r.intrat, r.iesit, r.sfarsit], [0, 160, 0, 160]);
  egal("defalcarea pe comenzi: o linie pe comandă, cu avizul", MS.peComenzi(m, "2026-12-01", "2026-12-31").map((c) => [c.comanda_numar, c.client, c.cantitate, c.iesiri, c.avize]), [["CM-5", "Client SRL", 30, 1, [9]]]);
  egal("…și nimic în afara perioadei", MS.peComenzi(m, "2026-11-01", "2026-11-30"), []);
  // Palet scos din depozit fără ieșire scrisă: mișcările spun 50, pe raft nu mai e nimic.
  const vechi = { linii: [{ id: 3, produs_id: 8, cantitate: 50, um: "kg", palet: "C", data_intrare: "2026-10-01", data_iesire: "2026-10-20" }] };
  r = MS.rezumat(MS.miscari(vechi), "2026-10-01", "2026-12-31", new Map(), MS.stocReal(vechi.linii, []))[0];
  egal("palet scos fără ieșire scrisă: stocul de acum e cel de pe raft (0), iar nepotrivirea se spune", [r.acum, r.nepotrivire], [0, 50]);
  egal("unitățile scrise diferit sunt aceeași unitate", ["Buc", "bucati", "BUC.", "rola", "Role", "kg"].map(MS.umCurat), ["buc", "buc", "buc", "role", "role", "kg"]);

  console.log("\n── Pe site ──────────────────────────────────────────────────");
  curata();
  const luna = new Date().toISOString().slice(0, 7);
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (99211,'Mstest Admin','a.ms@test.ro','x','y','admin')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Mstest Client SRL', 'RO992211', 'client')`);
  q(`INSERT INTO produse (id, denumire, cod, unitate_masura) VALUES (${FOLIE}, 'Mstest Folie', 'MSF-1', 'buc'), (${BANDA}, 'Mstest Banda', 'MSB-1', 'buc')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, status, data) VALUES (${K1}, 'MST-CMD-1', ${P}, 'gata_livrare', '${luna}-01'), (${K2}, 'MST-CMD-2', ${P}, 'gata_livrare', '${luna}-01')`);
  const pal = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare, creat_de) VALUES ('MST-PAL-1', ${FOLIE}, 60, 'buc', 'marfa', '2026-01-15', 'Gabi') RETURNING id`));
  const lin = Number(unul(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${pal}, ${FOLIE}, 60, 'buc') RETURNING id`));
  const pal2 = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, categorie, data_intrare) VALUES ('MST-PAL-2', ${BANDA}, 10, 'buc', 'marfa', '2026-01-15') RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, cantitate, um) VALUES (${pal2}, ${BANDA}, 10, 'buc')`);
  const iese = (k, numar, cantitate, ziua, dest) => {
    const id = Number(unul(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, comanda_numar, client, data, partiala, creat_de) VALUES (${pal}, '${dest || "comanda"}', ${k || "NULL"}, ${numar ? "'" + numar + "'" : "NULL"}, ${k ? "'Mstest Client SRL'" : "NULL"}, '${ziua}', 1, 'Gabi') RETURNING id`));
    q(`INSERT INTO ct_iesiri_linii (iesire_id, palet_linie_id, produs_id, cantitate, um) VALUES (${id}, ${lin}, ${FOLIE}, ${cantitate}, 'buc')`);
  };
  iese(K1, "MST-CMD-1", 25, `${luna}-02`); iese(K1, "MST-CMD-1", 5, `${luna}-03`); iese(K2, "MST-CMD-2", 8, `${luna}-03`); iese(null, null, 2, `${luna}-04`, "consum");

  let pg = await cer("get", "/rapoarte/miscari-stoc", ADMIN);
  bine("pagina se deschide și, fără nicio alegere, arată luna în curs", pg.cod === 200 && new RegExp(`data-perioada>Perioada: <b>01\\.${luna.slice(5)}\\.${luna.slice(0, 4)} – \\d{2}\\.${luna.slice(5)}\\.${luna.slice(0, 4)}</b> \\(luna curentă\\)`).test(pg.corp), (pg.corp.match(/data-perioada>[^<]*<b>[^<]*/) || [])[0]);
  const randFolie = (pg.corp.match(new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*data-produs="${FOLIE}"[\\s\\S]*?</tr>`)) || [""])[0];
  bine("folia: 100 la început (60 rămase + 40 ieșite), 40 ieșite, din care 38 pe 2 comenzi și 2 consum intern, 60 acum", /100 buc/.test(curat(randFolie)) && /−40/.test(randFolie) && /38\s*2 comenzi/.test(curat(randFolie)) && /<b>60<\/b> buc/.test(randFolie), curat(randFolie).slice(0, 300));
  bine("produsul și stocul lui duc la pagina lui, cu perioada păstrată", randFolie.includes(`href="/rapoarte/miscari-stoc/${FOLIE}?perioada=luna_curenta&amp;um=buc"`) && randFolie.includes("#comenzi"));
  bine("banda, care n-a avut mișcări luna asta, nu apare implicit; apare la „toate produsele”", !pg.corp.includes(`data-produs="${BANDA}"`) && (await cer("get", "/rapoarte/miscari-stoc", ADMIN, { query: { arata: "toate", q: "mstest" } })).corp.includes(`data-produs="${BANDA}"`));
  pg = await cer("get", "/rapoarte/miscari-stoc", ADMIN, { query: { q: "MSF-1" } });
  egal("căutarea după cod", (pg.corp.match(/data-produs="/g) || []).length, 1);
  pg = await cer("get", "/rapoarte/miscari-stoc", ADMIN, { query: { perioada: "custom", de_la: "2026-01-01", pana_la: "2026-01-31", q: "mstest" } });
  bine("filtrul pe perioadă: în ianuarie se văd intrările (+100 folie, +10 bandă), fără ieșiri", pg.corp.includes("+100") && pg.corp.includes("+10") && !/−40/.test(pg.corp) && pg.corp.includes("01.01.2026 – 31.01.2026"), curat(pg.corp).slice(400, 700));
  bine("pagina are filtrele: butoanele de perioadă, de la / până la, produs, ce se arată", pg.corp.includes("data-filtre-miscari") && pg.corp.includes('name="de_la" value="2026-01-01"') && pg.corp.includes('value="luna_trecuta"') && pg.corp.includes('name="arata"'));

  pg = await cer("get", `/rapoarte/miscari-stoc/${FOLIE}`, ADMIN, { query: { um: "buc" } });
  bine("pagina produsului: numele, codul și cartonașul cu stocul", pg.cod === 200 && /data-produs-titlu>Mstest Folie</.test(pg.corp) && pg.corp.includes("MSF-1") && /Stoc acum<\/div><div class="value">60/.test(pg.corp), pg.cod);
  const sectiune = (pg.corp.match(/<h2 id="comenzi">[\s\S]*?<h2 id="miscari"/) || [""])[0];
  bine("defalcarea pe comenzi: 2 comenzi — MST-CMD-1 cu 30 în 2 ieșiri, MST-CMD-2 cu 8 — cu clientul și legătura spre comandă", /Pe comenzi — 2 comenzi/.test(sectiune) && new RegExp(`href="/comenzi/${K1}"[^>]*><b>MST-CMD-1</b>`).test(sectiune) && /<b>30<\/b> buc/.test(sectiune) && /<b>8<\/b> buc/.test(sectiune) && sectiune.includes("Mstest Client SRL") && !sectiune.includes("consum"), curat(sectiune).slice(0, 400));
  const toateM = (pg.corp.match(/<h2 id="miscari"[\s\S]*/) || [""])[0];
  bine("toate mișcările lunii: 4 ieșiri, cea mai nouă sus, cu consumul intern marcat și cine a scos", /Toate mișcările — 4/.test(toateM) && toateM.indexOf("consum intern") < toateM.indexOf("pe comandă") && (toateM.match(/−\d/g) || []).length === 4 && toateM.includes("Gabi") && toateM.includes("MST-PAL-1"), curat(toateM).slice(0, 300));
  pg = await cer("get", `/rapoarte/miscari-stoc/${FOLIE}`, ADMIN, { query: { perioada: "tot" } });
  bine("pe tot istoricul apare și intrarea de 100, din ianuarie", /Toate mișcările — 5/.test(pg.corp) && /\+100/.test(pg.corp) && pg.corp.includes("15.01.2026"));
  pg = await cer("get", `/rapoarte/miscari-stoc/${BANDA}`, ADMIN);
  bine("produs fără mișcări în perioadă: se spune, fără tabele goale", pg.corp.includes("data-fara-comenzi") && pg.corp.includes("data-fara-miscari") && /Stoc acum<\/div><div class="value">10/.test(pg.corp));
  q(`UPDATE ct_paleti SET data_iesire = '${luna}-05' WHERE id = ${pal2}`);
  pg = await cer("get", "/rapoarte/miscari-stoc", ADMIN, { query: { arata: "toate", q: "mstest banda" } });
  bine("paletul scos fără ieșire scrisă: stoc acum 0 și semnul de nepotrivire", pg.corp.includes("data-nepotrivire") && pg.corp.includes("data-nepotriviri") && /mișcările dau 10/.test(pg.corp));
  egal("raportul e în lista de rapoarte și îl deschid și depozitul, și producția; fără autentificare trimite la login", [(await cer("get", "/rapoarte", ADMIN)).corp.includes('href="/rapoarte/miscari-stoc"'), AUTH.poateAccesa("depozit", "/rapoarte/miscari-stoc"), AUTH.poateAccesa("productie", `/rapoarte/miscari-stoc/${FOLIE}`), unde(await cer("get", "/rapoarte/miscari-stoc", null))], [true, true, true, "/login"]);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
