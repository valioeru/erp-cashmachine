"use strict";
// Facturarea ia cantitatea de pe aviz și când marfa a ieșit sub alt cod (10.12.2026; lib/iesit-comanda.js).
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
for (const m of ["comenzi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const IC = require(path.join(RAD, "lib", "iesit-comanda.js"));
const FC = require(path.join(RAD, "lib", "facturare-comenzi.js"));
const ADMIN = { id: 99901, nume: "Ia Admin", rol: "admin" };
const PCL = 99911, K1 = 99931, K2 = 99932;
const P = { pungaNou: 99921, pungaVechi: 99922, folieNou: 99923, folieVechi: 99924, bule: 99925, banda: 99926, transport: 99927, hartie: 99928 };
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'IAT-%'`).map((x) => Number(x.id));
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM avize_linii WHERE aviz_id IN (SELECT id FROM avize WHERE comanda_id IN (${K1},${K2}))`);
  q(`DELETE FROM avize WHERE comanda_id IN (${K1},${K2})`);
  q(`DELETE FROM produse_asocieri WHERE vechi_id IN (${Object.values(P).join(",")}) OR nou_id IN (${Object.values(P).join(",")})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${PCL}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${K1},${K2})`);
  q(`DELETE FROM comenzi WHERE id IN (${K1},${K2})`);
  q(`DELETE FROM produse WHERE id IN (${Object.values(P).join(",")})`);
  q(`DELETE FROM parteneri WHERE id = ${PCL}`);
  q(`DELETE FROM utilizatori WHERE id = ${ADMIN.id}`);
}
// Un palet ieșit întreg pe comandă.
const iesit = (cod, produs, cant, um, k) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, data_iesire, lot, pret_unitar) VALUES ('${cod}', ${produs}, 'x', ${cant}, ${cant}, '${um}', '2026-11-01', '2026-12-09', 'L', 1) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${produs}, 'x', ${cant}, '${um}', 'L', 1)`);
  q(`INSERT INTO ct_iesiri (palet_id, destinatie, comanda_id, data, partiala) VALUES (${id}, 'comanda', ${k}, '2026-12-09', 0)`);
  return id;
};
const linia = (s, pid) => s.linii.find((l) => Number(l.produs_id) === pid);

(async () => {
  console.log("\n── Potrivirea, fără bază ───────────────────────────────────");
  const L = [
    { produs_id: 1, denumire: "Punga curier LDPE 50 my SAMEDAY 290x400+40 mm reciclat CM", cod: "CM290" },
    { produs_id: 2, denumire: "Punga curier LDPE 50 my SAMEDAY 500x500+40 mm reciclat CM (Punga Mare CM)", cod: "" },
    { produs_id: 3, denumire: "Folie Prestretch Virgin Manuală Transparent 10 microni 400 m SuperPower 1.836 kg", cod: "FPVMT100400SP1836" },
    { produs_id: 4, denumire: "Folie cu bule natur 40 my 100 m 100 m MOLDPLAST", cod: "FBN040100100M01" },
    { produs_id: 5, denumire: "Banda adeziva acryl Noisy Transparent 48 mm 60 m", cod: "BAANT4806040CM" },
  ];
  const info = new Map([[12, { denumire: "Punga curier LDPE 50 my SAMEDAY 500x500+40 mm reciclat CM", cod: "Punga Mare CM" }], [13, { denumire: "Folie Prestretch Transparent 10 microni 1.4 kg 400m CM", cod: "FPVMT10STD14CM" }], [99, { denumire: "Capac carton 1200x800", cod: "CAP1" }], [14, { denumire: "Marfă veche", cod: "MV" }]]);
  let r = IC.potriveste(L, [{ produs_id: 12, cantitate: 200000, um: "buc" }, { produs_id: 13, cantitate: 5184, um: "buc" }, { produs_id: 5, cantitate: 5256, um: "buc" }, { produs_id: 99, cantitate: 7, um: "buc" }], { info, asocieri: new Set() });
  egal("fratele „Denumire (COD)” → linia lui; înlocuitorul → linia care seamănă; produsul liniei rămâne; ce nu seamănă cu nimic rămâne nelegat", r.intrari.map((i) => i.produs_id), [2, 3, 5, 99]);
  bine("se ține minte sub ce nume a plecat", /Punga Mare CM/.test(r.iesitCa.get(2)) && /FPVMT10STD14CM/.test(r.iesitCa.get(3)));
  r = IC.potriveste(L, [{ produs_id: 14, cantitate: 10, um: "buc" }], { info, asocieri: new Set(["14:4"]) });
  egal("asocierea făcută în Unificare coduri bate asemănarea", r.intrari[0].produs_id, 4);
  r = IC.potriveste(L, [{ produs_id: 12, cantitate: 10, um: "buc" }, { produs_id: 2, cantitate: 5, um: "buc" }], { info, asocieri: new Set() });
  egal("fratele cu aceeași denumire merge pe linia lui și când ea are și ieșirea ei", r.intrari.map((i) => i.produs_id), [2, 2]);
  r = IC.potriveste(L, [{ produs_id: 13, cantitate: 10, um: "buc" }, { produs_id: 3, cantitate: 5, um: "buc" }], { info, asocieri: new Set() });
  egal("înlocuitorul ghicit după asemănare nu se pune pe o linie care are ieșirea ei", r.intrari.map((i) => i.produs_id), [13, 3]);

  console.log("\n── Socoteala ───────────────────────────────────────────────");
  const baza = { comanda: { id: 1 }, inStoc: new Set([5]) };
  let s = IC.socoteste({ ...baza, linii: [{ id: 1, produs_id: 5, denumire: "Banda", cantitate: 9000, um: "buc" }, { id: 2, produs_id: 4, denumire: "Folie cu bule", cantitate: 300, um: "buc" }, { id: 3, produs_id: 7, denumire: "Transport marfă", cantitate: 1, um: "buc" }, { id: 4, produs_id: 8, denumire: "Hârtie copiator", cantitate: 450, um: "top" }],
    iesiri: [{ produs_id: 5, cantitate: 5256, um: "buc" }], avizate: [{ produs_id: 8, cantitate: 200 }] });
  egal("marfa de depozit: cât a ieșit; marfa fără aviz: 0, dar se poate scrie până la tot; transportul: tot; marfa de pe avizul de mână: cât e pe aviz", s.linii.map((l) => [l.facturabil, l.maxim]), [[5256, 5256], [0, 300], [1, 1], [200, 450]]);
  s = IC.socoteste({ ...baza, linii: [{ id: 2, produs_id: 4, denumire: "Folie cu bule", cantitate: 300, um: "buc" }], iesiri: [], avizate: [] });
  egal("comanda de pe care n-a plecat nimic și n-are marfă de depozit rămâne ca înainte: toată cantitatea", [s.linii[0].facturabil, s.cevaFacturabil], [300, true]);

  console.log("\n── Pe bază: comanda cu marfă ieșită sub alt cod ────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${ADMIN.id}, '${ADMIN.nume}', 'ia@test.ro', 'x', 'y', 'admin', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${PCL}, 'Ia Client SRL', 'client', 'RO99911')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES
     (${P.pungaNou}, NULL, 'Ia punga curier 500x500+40 mm reciclat CM (IA Punga Mare)', 'buc'),
     (${P.pungaVechi}, 'IA Punga Mare', 'Ia punga curier 500x500+40 mm reciclat CM', 'buc'),
     (${P.folieNou}, 'IAFPV1836', 'Ia folie prestretch virgin manuală transparent 10 microni 400 m SuperPower 1.836 kg', 'buc'),
     (${P.folieVechi}, 'IAFPV14', 'Ia folie prestretch transparent 10 microni 1.4 kg 400 m', 'buc'),
     (${P.bule}, 'IABULE', 'Ia folie cu bule natur 40 my 100 m', 'buc'),
     (${P.banda}, 'IABANDA', 'Ia banda adeziva acryl 48 mm 60 m', 'buc'),
     (${P.transport}, 'IATR', 'Ia transport marfă', 'buc'),
     (${P.hartie}, 'IAHARTIE', 'Ia hârtie copiator A4', 'top')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, status) VALUES (${K1}, ${PCL}, 'IA-K1', 'in_stoc_depozit'), (${K2}, ${PCL}, 'IA-K2', 'in_stoc_depozit')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K1}, ${P.pungaNou}, 500000, 0.2), (${K1}, ${P.folieNou}, 9504, 10), (${K1}, ${P.bule}, 300, 69), (${K1}, ${P.banda}, 9000, 2), (${K1}, ${P.transport}, 1, 500), (${K1}, ${P.hartie}, 450, 20),
     (${K2}, ${P.bule}, 3, 69)`);
  iesit("IAT-1", P.pungaVechi, 80000, "buc", K1); iesit("IAT-2", P.pungaVechi, 120000, "buc", K1);
  iesit("IAT-3", P.folieVechi, 5184, "buc", K1); iesit("IAT-4", P.banda, 5256, "buc", K1);
  // Hârtia: aviz făcut de mână pe comandă, fără ieșire din depozit.
  const AVZ = Number(unul(`INSERT INTO avize (serie, numar, data, partener_id, comanda_id, client_nume, sursa) VALUES ('IAT', 990001, '2026-12-09', ${PCL}, ${K1}, 'Ia Client SRL', 'manual') RETURNING id`));
  q(`INSERT INTO avize_linii (aviz_id, produs_id, denumire, um, cantitate) VALUES (${AVZ}, ${P.hartie}, 'Ia hârtie copiator A4', 'top', 200)`);
  s = await IC.stare(K1);
  egal("punga: 200.000 din 500.000 (plecată sub codul vechi)", [linia(s, P.pungaNou).iesit, linia(s, P.pungaNou).facturabil, /IA Punga Mare/.test(linia(s, P.pungaNou).iesitCa)], [200000, 200000, true]);
  egal("folia: 5.184 din 9.504 (a plecat înlocuitorul)", [linia(s, P.folieNou).iesit, linia(s, P.folieNou).facturabil], [5184, 5184]);
  egal("banda, pe codul ei: 5.256 din 9.000", linia(s, P.banda).facturabil, 5256);
  egal("folia cu bule, pe niciun aviz: propus 0, se poate scrie până la 300", [linia(s, P.bule).facturabil, linia(s, P.bule).maxim], [0, 300]);
  egal("hârtia, pe avizul făcut de mână: 200 din 450", [linia(s, P.hartie).avizat, linia(s, P.hartie).facturabil, linia(s, P.hartie).maxim], [200, 200, 450]);
  egal("transportul: întreg", linia(s, P.transport).facturabil, 1);
  egal("comanda nu se poate factura toată, doar parțial", [s.totFacturabil, s.cevaFacturabil], [false, true]);
  egal("comanda fără nicio ieșire și fără marfă de depozit: ca înainte", (await IC.stare(K2)).linii[0].facturabil, 3);

  console.log("\n── Pagina de facturare și factura ──────────────────────────");
  r = await cer("get", `/comenzi/${K1}/facturare`, ADMIN, { query: {} });
  const camp = (lid) => (r.corp.match(new RegExp(`name="q_${lid}" value="([^"]*)"`)) || [])[1];
  const LID = Object.fromEntries(q(`SELECT id, produs_id FROM comenzi_linii WHERE comanda_id = ${K1}`).map((x) => [Number(x.produs_id), Number(x.id)]));
  egal("câmpurile vin gata completate cu ce a plecat: 200.000, 5.184, 0, 5.256, 1, 200", [P.pungaNou, P.folieNou, P.bule, P.banda, P.transport, P.hartie].map((p) => camp(LID[p])), ["200000", "5184", "0", "5256", "1", "200"]);
  bine("se vede „a ieșit ca” și avertismentul la marfa fără aviz", r.corp.includes("data-iesit-ca") && r.corp.includes("IA Punga Mare") && r.corp.includes("data-fara-aviz"), r.cod);
  r = await cer("post", `/comenzi/${K1}/facturare`, ADMIN, { body: { paleti_mod: "fara" } });
  const fid = Number(unul(`SELECT factura_id FROM facturi_comenzi WHERE comanda_id = ${K1} ORDER BY factura_id DESC LIMIT 1`));
  egal("factura făcută fără să schimbi nimic are cantitățile de pe avize; folia cu bule nu e pe ea", q(`SELECT produs_id, cantitate FROM facturi_linii WHERE factura_id = ${fid} ORDER BY produs_id`).map((x) => [Number(x.produs_id), Number(x.cantitate)]), [[P.pungaNou, 200000], [P.folieNou, 5184], [P.banda, 5256], [P.transport, 1], [P.hartie, 200]]);
  q(`DELETE FROM facturi_linii WHERE factura_id = ${fid}`); q(`DELETE FROM facturi_comenzi WHERE factura_id = ${fid}`); q(`DELETE FROM anunturi_utilizator WHERE legatura LIKE '/facturi/${fid}%'`); q(`DELETE FROM facturi WHERE id = ${fid}`);

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
