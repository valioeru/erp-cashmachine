"use strict";
// Generatorul de cutii de carton și listele de prețuri ale furnizorilor.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „un generator de cutii de carton cu branding
// sau fără, diverse modele ce se generează automat funcție de tip carton,
// grosimea acestuia etc. Funcție de asta și de […] lista de prețuri de la
// furnizor (să facem și la partener, dacă e furnizor, posibilitatea de a urca
// o listă de prețuri), iar agenții să poată genera multe tipuri de cutii
// funcție de o descriere liberă și de selectare dimensiuni interioare sau
// exterioare, cu sau fără branding; să se calculeze automat dimensiunile
// plăcii necesare, fișierul de tăiat pe cutter plotter sau pentru matriță și,
// evident, prețul plăcii de carton — vizibil la toți agenții de vânzări și,
// evident, la administratori."
//
// CE APĂRĂ:
//   • DESENUL: fiecare model iese pentru orice dimensiuni și grosimi
//     rezonabile, cu conturul închis, fără să se taie pe el însuși, cu toate
//     liniile înăuntrul plăcii anunțate.
//   • PLACA: dimensiunile ies din formule știute (verificate pe 0201).
//   • INTERIOR / EXTERIOR: aceeași cutie, din oricare s-ar porni.
//   • BRANDING: sigla apare doar la cerere, înăuntrul unui panou.
//   • FIȘIERELE: SVG în milimetri reali și DXF, cu straturile TAIERE, BIG, TIPAR.
//   • DESCRIEREA LIBERĂ: înțelege dimensiunile, modelul, cartonul, brandingul
//     și nu inventează ce nu scrie.
//   • LISTA DE PREȚURI: se urcă pe furnizor, rândurile de carton sunt aduse
//     la preț pe m²; ce nu se poate aduce (preț pe kg) rămâne necalculat.
//   • PREȚUL: din lista furnizorului (cel mai ieftin de același tip), dintr-un
//     rând ales sau scris de mână; pe placa furnizorului când are format fix.
//   • ACCESUL: agenții de vânzări văd generatorul; fișa de trimis clientului
//     nu arată prețul nostru de carton.
//   • LISTA (tot Vali, 02.12.2026: „odată ce cineva a generat un anume model,
//     rămâne în listă și poți și căuta acolo după o anume denumire; denumirile
//     sunt libere"): orice cutie generată rămâne singură în listă, o singură
//     dată; denumirea o schimbă oricine; se caută după ea.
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
for (const m of ["generator-cutii", "liste-preturi", "parteneri"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const CD = require(path.join(RAD, "lib", "cutie-desfasurata.js"));
const LP = require(path.join(RAD, "lib", "liste-preturi.js"));
const SIGLA = require(path.join(RAD, "lib", "sigla.js"));
const AUTH = require(path.join(RAD, "lib", "auth.js"));
const RUTA = "/calculator/generator-cutii";

// Se taie două segmente? (capetele comune nu se pun)
function seTaie(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}
function conturSimplu(c) {
  const n = c.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    if (seTaie(c[i], c[(i + 1) % n], c[j], c[(j + 1) % n])) return false;
  }
  return true;
}

const ADMIN = 98711, AGENT = 98712, FURN = 98721, CLIENT = 98722, FURN2 = 98723;
function curata() {
  q(`DELETE FROM liste_preturi_linii WHERE lista_id IN (SELECT id FROM liste_preturi WHERE partener_id IN (${FURN}, ${CLIENT}, ${FURN2}))`);
  q(`DELETE FROM liste_preturi WHERE partener_id IN (${FURN}, ${CLIENT}, ${FURN2})`);
  q(`DELETE FROM cutii_generate WHERE creat_de IN (${ADMIN}, ${AGENT})`);
  q(`DELETE FROM parteneri WHERE id IN (${FURN}, ${CLIENT}, ${FURN2})`);
  q(`DELETE FROM utilizatori WHERE id IN (${ADMIN}, ${AGENT})`);
}

(async () => {
  console.log("── Desenul ──────────────────────────────────────────────────");
  const greseli = [];
  let generate = 0;
  for (const m of CD.MODELE) for (const [L, W, H] of [[300, 200, 150], [120, 80, 40], [600, 400, 400], [250, 250, 60], [1200, 800, 300], [90, 60, 25], [400, 150, 500]])
    for (const t of [1.5, 3, 4.5, 7]) for (const branding of [false, true]) {
      const r = CD.genereaza({ model: m.cheie, L, W, H, grosime: t, branding, tip: "interior" });
      const eu = `${m.cheie} ${L}x${W}x${H} t=${t}`;
      if (!r.ok) { greseli.push(eu + ": " + r.eroare); continue; }
      generate++;
      for (const p of r.piese) {
        const afara = p.taieri.flat().concat(p.biguri.map((b) => [b[0], b[1]]), p.biguri.map((b) => [b[2], b[3]]))
          .filter(([x, y]) => x < -0.01 || y < -0.01 || x > p.latime + 0.06 || y > p.inaltime + 0.06);
        if (afara.length) greseli.push(eu + " " + p.nume + ": puncte în afara plăcii " + JSON.stringify(afara.slice(0, 2)) + " placa " + p.latime + "x" + p.inaltime);
        if (!conturSimplu(p.taieri[0])) greseli.push(eu + " " + p.nume + ": conturul se taie pe el însuși");
        if (Math.abs(p.arie - (p.latime * p.inaltime) / 1e6) > 0.0002) greseli.push(eu + ": aria");
        for (const l of p.tipar) if (l.x < 0 || l.y < 0 || l.x + l.latime > p.latime || l.y + l.inaltime > p.inaltime || l.inaltime < 12) greseli.push(eu + ": sigla iese din placă");
        if (!branding && p.tipar.length) greseli.push(eu + ": tipar fără branding");
      }
    }
  egal("toate modelele, pe 7 mărimi × 4 grosimi × cu/fără branding: contur închis, care nu se taie, totul înăuntrul plăcii", greseli.slice(0, 6), []);
  bine("…și chiar s-au generat (6 modele × 56)", generate === 336, generate);

  const a = CD.genereaza({ model: "0201", L: 300, W: 200, H: 150, grosime: 3, tip: "interior" });
  // 0201: clapă de lipire 30 + (L+t) + (W+t) + (L+t) + W; înălțime (H+2t) + (W+t).
  egal("0201, 300×200×150, carton de 3 mm: placa e 1039 × 359 mm", [a.piese[0].latime, a.piese[0].inaltime, a.piese[0].arie], [1039, 359, 0.373]);
  egal("…cu patru biguri verticale și opt orizontale (câte una pe fiecare clapă)", a.piese[0].biguri.length, 12);
  egal("la carton de 5 straturi clapa de lipire e de 40 mm", CD.genereaza({ model: "0201", L: 300, W: 200, H: 150, grosime: 7 }).piese[0].latime, 40 + 307 + 207 + 307 + 200);
  const f = CD.genereaza({ model: "0200", L: 300, W: 200, H: 150, grosime: 3 });
  const s = CD.genereaza({ model: "0203", L: 300, W: 200, H: 150, grosime: 3 });
  egal("0200 n-are clape sus; 0203 are clapele cât toată lățimea", [f.piese[0].inaltime, s.piese[0].inaltime], [153 + 101.5, 156 + 400]);
  const tel = CD.genereaza({ model: "telescopica", L: 300, W: 200, H: 100, grosime: 3, capac: 40, branding: true });
  egal("cutia telescopică are două plăci, fund și capac; capacul e mai mare în plan și cât i s-a cerut de înalt", [tel.piese.map((p) => p.nume), tel.piese[1].latime > tel.piese[0].latime - 2 * (100 - 40), tel.piese[1].inaltime], [["Fund", "Capac"], true, 211 + 2 * 41.5]);
  egal("…cu sigla doar pe capac", tel.piese.map((p) => p.tipar.length), [0, 1]);
  const af = CD.genereaza({ model: "0427", L: 300, W: 200, H: 80, grosime: 1.5, branding: true });
  egal("cutia autoformare: o placă, cu patru fante în fund pentru limbile pereților dubli, și sigla pe capac, răsturnată în desen", [af.piese.length, af.piese[0].taieri.length, af.piese[0].tipar.length, af.piese[0].tipar[0].rotit], [1, 5, 1, true]);

  console.log("\n── Interior și exterior ─────────────────────────────────────");
  for (const m of CD.MODELE) {
    const i1 = CD.genereaza({ model: m.cheie, L: 300, W: 200, H: 150, grosime: 4, tip: "interior" });
    const e1 = CD.genereaza({ model: m.cheie, L: i1.exterior.L, W: i1.exterior.W, H: i1.exterior.H, grosime: 4, tip: "exterior" });
    egal(m.cheie + ": pornind de la exteriorul ei, iese aceeași cutie", [e1.interior, e1.piese.map((p) => [p.latime, p.inaltime])], [i1.interior, i1.piese.map((p) => [p.latime, p.inaltime])]);
  }
  egal("0201: exteriorul e mai mare cu două grosimi pe lungime și lățime și cu patru pe înălțime", a.exterior, { L: 306, W: 206, H: 162 });
  egal("greșeli spuse pe față: fără model, fără dimensiuni, grosime aiurea, exterior din care nu rămâne nimic, cutie uriașă",
    [{}, { model: "0201", grosime: 3 }, { model: "0201", L: 300, W: 200, H: 150, grosime: 40 }, { model: "0201", L: 30, W: 30, H: 20, grosime: 7, tip: "exterior" }, { model: "0201", L: 5000, W: 200, H: 150, grosime: 3 }].map((o) => CD.genereaza(o).ok), [false, false, false, false, false]);
  bine("lățimea mai mare decât lungimea: cutia iese, cu o notă", CD.genereaza({ model: "0201", L: 200, W: 300, H: 150, grosime: 3 }).note.some((n) => /lungimea/.test(n)));

  console.log("\n── Fișierele de tăiat ───────────────────────────────────────");
  const ab = CD.genereaza({ model: "0201", L: 300, W: 200, H: 150, grosime: 3, branding: true });
  const sv = CD.svg(ab.piese[0]);
  bine("SVG-ul e în milimetri reali (lățimea plăcii + 2 mm margine de fiecare parte), cu straturile tipar, big și taiere", /width="1043mm" height="363mm"/.test(sv) && /viewBox="-2 -2 1043 363"/.test(sv) && ['id="tipar"', 'id="big"', 'id="taiere"'].every((x) => sv.includes(x)), sv.slice(0, 200));
  bine("…tăierea roșie, bigul albastru, sigla — conturul din lib/sigla.js — neagră, fără niciun text", sv.includes('stroke="#e2231a"') && sv.includes('stroke="#1f5fbf"') && sv.includes(SIGLA.SEMN) && !/<text/.test(sv));
  bine("pe pagină, același desen are și cotele scrise", /1039 mm<\/text>/.test(CD.svg(ab.piese[0], { cote: true, latimePx: 900 })));
  const dx = CD.dxf(ab.piese[0]);
  const peStrat = (n) => (dx.match(new RegExp("LINE\\r\\n8\\r\\n" + n + "\\r\\n", "g")) || []).length;
  egal("DXF: câte o linie pentru fiecare latură a conturului și pentru fiecare big, pe straturile lor", [peStrat("TAIERE"), peStrat("BIG")], [ab.piese[0].taieri[0].length, 12]);
  bine("…sigla e pe stratul TIPAR, din linii drepte; fișierul se termină cum trebuie", peStrat("TIPAR") > 200 && /\r\nEOF\r\n$/.test(dx) && dx.startsWith("0\r\nSECTION") && !/NaN|undefined|Infinity/.test(dx));
  egal("fără branding, stratul TIPAR rămâne gol", (CD.dxf(a.piese[0]).match(/LINE\r\n8\r\nTIPAR/g) || []).length, 0);
  // În DXF axa Y urcă: marginea de jos a plăcii din desen e la Y = 0.
  const ys = (dx.match(/\r\n20\r\n(-?[\d.]+)/g) || []).map((x) => Number(x.split("\r\n")[2]));
  egal("DXF-ul stă între 0 și înălțimea plăcii", [Math.min(...ys), Math.max(...ys)], [0, 359]);
  const lin = CD.conturInLinii(SIGLA.PATRAT, 8);
  bine("colțurile rotunjite ale siglei rămân rotunde (arcele nu ies din pătratul de 2…98)", lin.length === 1 && lin[0].every(([x, y]) => x >= 1.99 && x <= 98.01 && y >= 1.99 && y <= 98.01) && lin[0].length > 30, JSON.stringify(lin[0].slice(0, 6)));
  egal("câte cutii ies dintr-o placă a furnizorului: pe rânduri și coloane, în picioare sau culcat", [CD.incadrare({ latime: 1039, inaltime: 359 }, 2100, 1100).bucati, CD.incadrare({ latime: 359, inaltime: 1039 }, 2100, 1100).bucati, CD.incadrare({ latime: 1039, inaltime: 359 }, 1000, 1000).bucati], [6, 6, 0]);

  console.log("\n── Descrierea liberă ────────────────────────────────────────");
  const d1 = CD.dinDescriere("cutie autoformare 300x200x80 interior, carton E, cu brand");
  egal("„cutie autoformare 300x200x80 interior, carton E, cu brand”", [d1.L, d1.W, d1.H, d1.tip, d1.model, d1.carton, d1.branding], [300, 200, 80, "interior", "0427", "E", true]);
  const d2 = CD.dinDescriere("Cutie americană 40 x 30 x 25 cm exterior, 5 straturi, fără print");
  egal("centimetri, exterior, 5 straturi, fără print", [d2.L, d2.W, d2.H, d2.tip, d2.model, d2.carton, d2.branding], [400, 300, 250, "exterior", "0201", "BC", false]);
  const d3 = CD.dinDescriere("telescopică 500×350×120 mm, ondulă BC, grosime 6,5 mm, personalizată");
  egal("telescopică, ondulă BC, grosime scrisă, personalizată", [d3.L, d3.model, d3.carton, d3.grosime, d3.branding], [500, "telescopica", "BC", 6.5, true]);
  const d4 = CD.dinDescriere("ceva pentru un client nou");
  egal("ce nu scrie nu se inventează", [Object.keys(d4), d4.inteles], [["inteles"], []]);
  egal("codul FEFCO scris pe față bate cuvintele; „0203” și „tavă”", [CD.dinDescriere("cutie cu clape 0203 200x100x100").model, CD.dinDescriere("tava 400x300x80").model, CD.dinDescriere("cutie fara clape sus 400x300x80").model], ["0203", "tava", "0200"]);

  console.log("\n── Lista de prețuri, citită din fișier ──────────────────────");
  const tabel = [
    ["Oferta carton ondulat — decembrie 2026"],
    [],
    ["Cod", "Denumire", "Preț EUR/1000 m²", "Cantitate minimă"],
    ["K3B", "Carton ondulat CO3 tip B, kraft", "486", "500"],
    ["K5BC", "Carton ondulat 5 straturi BC", "720,50", ""],
    ["", "Total", "", ""],
    ["X1", "Bandă adezivă 48 mm", "1,2", ""],
  ];
  const c1 = LP.citeste(tabel, "EUR");
  egal("capul de tabel e găsit sub titlu; rândurile fără preț sunt sărite", [c1.ok, c1.linii.length, c1.sarite], [true, 3, 1]);
  egal("prețul pe 1000 m² din capul coloanei ajunge preț pe m², în moneda din cap", c1.linii.slice(0, 2).map((l) => [l.e_carton, l.tip_carton, l.grosime_mm, l.pret_m2, l.moneda, l.cantitate_minima]), [[1, "B", 3, 0.486, "EUR", 500], [1, "BC", 7, 0.7205, "EUR", null]]);
  egal("banda adezivă rămâne rând obișnuit, nu carton", [c1.linii[2].e_carton, c1.linii[2].pret_m2, c1.linii[2].pret], [0, null, 1.2]);
  const c2 = LP.citeste([["Denumire", "UM", "Pret", "Moneda"], ["Placa carton C 2000x1000", "buc", "4,60", "lei"], ["Carton ondulat B vrac", "kg", "3,1", "RON"], ["Carton microondul E", "mp", "2,05", "RON"]], "EUR");
  egal("preț pe placă cu format scris în denumire → pe m²; pe kg → necalculat; pe mp → cum e", c2.linii.map((l) => [l.tip_carton, l.lungime_mm, l.latime_mm, l.pret_m2, l.moneda]), [["C", 2000, 1000, 2.3, "RON"], ["B", null, null, null, "RON"], ["E", null, null, 2.05, "RON"]]);
  egal("fișier fără coloană de preț sau gol: se spune de ce", [LP.citeste([["Denumire", "Cod"], ["x", "y"]]).ok, LP.citeste([]).ok, /denumirea/.test(LP.citeste([["a", "b"], ["1", "2"]]).eroare)], [false, false, true]);
  const m1 = LP.dinFormular({ denumire: "Kraft 150 g", tip_carton: "EB", pret: "0,61", moneda: "EUR", um: "m2" });
  egal("rând scris de mână, cu tipul ales din listă", [m1.ok, m1.linie.tip_carton, m1.linie.grosime_mm, m1.linie.pret_m2, m1.linie.denumire], [true, "EB", 4.5, 0.61, "Kraft 150 g"]);

  console.log("\n── Pe site: furnizorul și lista lui ─────────────────────────");
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (${ADMIN},'Vali Test','v.gc@test.ro','x','y','admin'), (${AGENT},'Gabriela Test','g.gc@test.ro','x','y','vanzari')`);
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${FURN}, 'Gctest Carton SRL', 'RO987211', 'furnizor'), (${CLIENT}, 'Gctest Client SRL', 'RO987222', 'client'), (${FURN2}, 'Gctest Ondulat SA', 'RO987233', 'ambele')`);
  const admin = { id: ADMIN, nume: "Vali Test", rol: "admin" };
  const agent = { id: AGENT, nume: "Gabriela Test", rol: "vanzari" };

  let r = await cer("get", "/parteneri/" + FURN, agent);
  bine("fișa furnizorului are blocul „Liste de prețuri”, cu butonul de urcat", r.cod === 200 && r.corp.includes("data-liste-preturi") && r.corp.includes(`/parteneri/${FURN}/preturi`), r.cod);
  r = await cer("get", "/parteneri/" + CLIENT, agent);
  bine("fișa unui client nu-l are", r.cod === 200 && !r.corp.includes("data-liste-preturi"));

  const csvFisier = "Cod;Denumire;UM;Pret;Moneda;Lungime;Latime\nB1;Carton ondulat tip B;1000 m2;486;EUR;;\nB2;Placa carton tip B;buc;1,10;EUR;2100;1100\nBC1;Carton ondulat tip BC;m2;0,72;EUR;;\n";
  r = await cer("post", `/parteneri/${FURN}/preturi`, agent, { body: { nume: "Carton decembrie", valabil_de_la: "2026-12-01", moneda: "EUR", __files: { fisier: [{ filename: "oferta.csv", contentType: "text/csv", data: Buffer.from(csvFisier, "utf8") }] } } });
  bine("lista se urcă din CSV: trei rânduri, toate de carton", /ok=urcata&randuri=3&carton=3/.test(unde(r)), unde(r));
  const lista = Number(unul(`SELECT id FROM liste_preturi WHERE partener_id = ${FURN}`));
  egal("…scrise în bază, cu prețul pe m² (al doilea: 1,10 € pe o placă de 2,31 m²)", q(`SELECT tip_carton, pret_m2 FROM liste_preturi_linii WHERE lista_id = ${lista} ORDER BY ordine`).map((x) => [x.tip_carton, Number(x.pret_m2)]), [["B", 0.486], ["B", 0.47619], ["BC", 0.72]]);
  r = await cer("get", `/parteneri/${FURN}/preturi/${lista}/fisier`, agent);
  bine("fișierul original rămâne atașat și se descarcă întocmai", r.cod === 200 && Buffer.from(r.corp).toString("utf8") === csvFisier && /attachment/.test(r.antet["Content-Disposition"]));
  r = await cer("post", `/parteneri/${FURN}/preturi`, agent, { body: { nume: "Stricată", __files: { fisier: [{ filename: "x.csv", contentType: "text/csv", data: Buffer.from("a;b\n1;2\n") }] } } });
  bine("un fișier fără cap de tabel e refuzat cu explicație și nu lasă nimic în urmă", /eroare=/.test(unde(r)) && Number(unul(`SELECT COUNT(*) FROM liste_preturi WHERE partener_id = ${FURN}`)) === 1, unde(r));
  r = await cer("post", `/parteneri/${FURN2}/preturi`, admin, { body: { nume: "De mână" } });
  const lista2 = Number(unul(`SELECT id FROM liste_preturi WHERE partener_id = ${FURN2}`));
  bine("fără fișier se face o listă goală", lista2 > 0 && /randuri=0/.test(unde(r)));
  r = await cer("post", `/parteneri/${FURN2}/preturi/${lista2}/linie`, admin, { body: { denumire: "Kraft B, ofertă specială", tip_carton: "B", pret: "0,45", moneda: "EUR", um: "m2" } });
  await cer("post", `/parteneri/${FURN2}/preturi/${lista2}/linie`, admin, { body: { denumire: "Carton B pe kilogram", tip_carton: "B", pret: "0,1", moneda: "EUR", um: "kg" } });
  egal("…în care rândurile se adaugă de mână; cel pe kilogram rămâne fără preț pe m²", q(`SELECT id, pret_m2 FROM liste_preturi_linii WHERE lista_id = ${lista2} ORDER BY ordine`).map((x) => (x.pret_m2 === null ? null : Number(x.pret_m2))), [0.45, null]);
  r = await cer("get", `/parteneri/${FURN}/preturi`, agent);
  bine("pagina listelor arată rândurile, prețul pe m² și fișierul", r.cod === 200 && r.corp.includes("Carton ondulat tip BC") && r.corp.includes("0,486") && r.corp.includes("oferta.csv") && r.corp.includes(`data-lista="${lista}"`));
  r = await cer("get", `/parteneri/${FURN2}/preturi`, agent);
  bine("…iar la rândul pe kilogram scrie „necalculat”", r.corp.includes("necalculat"));

  console.log("\n── Pe site: generatorul ─────────────────────────────────────");
  egal("agentul de vânzări are voie pe generator, pe fișiere și pe fișă; omul din producție nu", ["", "/fisier", "/fisa"].map((x) => AUTH.poateAccesa("vanzari", RUTA + x)).concat(AUTH.poateAccesa("productie", RUTA)), [true, true, true, false]);
  r = await cer("get", RUTA, agent);
  bine("pagina goală: formularul, cu modelele și cartoanele, fără rezultat", r.cod === 200 && r.corp.includes("data-generator-cutii") && CD.MODELE.every((m) => r.corp.includes(`value="${m.cheie}"`)) && !r.corp.includes("data-rezultat") && r.corp.includes("Gctest Carton SRL"), r.cod);
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B", cantitate: "1000" } });
  bine("0201 300×200×150, carton B: placa 1.039 × 359 mm și desenul", r.corp.includes("data-rezultat") && /data-placa>1\.039 × 359 mm/.test(r.corp) && r.corp.includes('id="taiere"'), (r.corp.match(/data-placa>[^<]*/) || [])[0]);
  // Cel mai ieftin rând de carton B: 0,45 €/m² (al doilea furnizor) × 0,373 m² = 0,1679 €.
  bine("prețul e luat singur din cel mai ieftin rând de carton B, de la furnizorul lui", r.corp.includes("Gctest Ondulat SA — Kraft B, ofertă specială") && r.corp.includes("0,1679 EUR") && r.corp.includes("cel mai ieftin rând de carton B"), (r.corp.match(/data-pret [\s\S]{0,400}/) || [])[0]);
  bine("…cu totalul pentru 1000 de cutii și suprafața de carton", r.corp.includes("167,85 EUR") && r.corp.includes("373 m² de carton"));
  const idPlaca = Number(unul(`SELECT id FROM liste_preturi_linii WHERE lista_id = ${lista} AND lungime_mm = 2100`));
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B", pret: String(idPlaca) } });
  // Placa furnizorului 2100×1100 costă 1,10 €; ies 6 cutii → 0,1833 € bucata.
  bine("rând ales, cu placă de format fix: 6 bucăți din placa de 2100 × 1100, 0,1833 € bucata", r.corp.includes("ies <b>6</b> bucăți") && r.corp.includes("0,1833 EUR") && r.corp.includes("Gctest Carton SRL — Placa carton tip B"), (r.corp.match(/data-pret-piesa[\s\S]{0,300}/) || [])[0]);
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "900", W: "600", H: "500", carton: "B", pret: String(idPlaca) } });
  bine("placa prea mare pentru formatul furnizorului: se spune, iar prețul rămâne pe arie", r.corp.includes("nu încape în formatul furnizorului"));
  r = await cer("get", RUTA, agent, { query: { model: "0427", L: "300", W: "200", H: "80", carton: "E", pret: "manual", pret_m2: "2,5", moneda: "RON", branding: "1" } });
  bine("preț scris de mână, în lei, pe o cutie autoformare cu branding", r.corp.includes("preț scris de mână") && /cu branding/.test(r.corp) && r.corp.includes(SIGLA.SEMN) && r.corp.includes(" RON"));
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "C" } });
  bine("niciun rând de carton C în liste: se spune, fără preț inventat", r.corp.includes("Niciun preț pentru carton C") && !/data-pret-piesa/.test(r.corp));
  r = await cer("get", RUTA, agent, { query: { descriere: "cutie telescopica 400x300x120 exterior, carton BC, cu logo", citeste: "1", model: "0201", L: "1", W: "1", H: "1" } });
  bine("descrierea liberă trece peste câmpuri și spune ce a înțeles", r.corp.includes("data-inteles") && r.corp.includes("Am înțeles: dimensiuni 400 × 300 × 120 mm, exterioare, model telescopică, carton BC, cu branding") && r.corp.includes('data-piesa="1"') && /data-exterior>400 × 300 × 120 mm/.test(r.corp), (r.corp.match(/data-inteles[^<]*<?[^<]*/) || [])[0]);
  r = await cer("get", RUTA, agent, { query: { descriere: "ceva frumos", citeste: "1" } });
  bine("o descriere din care nu se înțelege nimic: se spune, fără rezultat", r.corp.includes("N-am înțeles nimic") && !r.corp.includes("data-rezultat"));
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "10", W: "10", H: "5" } });
  bine("dimensiuni prea mici: mesaj, nu desen", r.corp.includes("data-eroare") && !r.corp.includes("data-rezultat"));

  r = await cer("get", RUTA + "/fisier", agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B", format: "dxf" } });
  bine("DXF-ul se descarcă, cu nume care spune ce cutie e", r.cod === 200 && /attachment; filename="cutie-0201-300x200x150-3mm\.dxf"/.test(r.antet["Content-Disposition"]) && /\r\nEOF\r\n$/.test(Buffer.from(r.corp).toString()), r.antet["Content-Disposition"]);
  r = await cer("get", RUTA + "/fisier", agent, { query: { model: "telescopica", L: "300", W: "200", H: "100", carton: "B", format: "svg", piesa: "1" } });
  bine("SVG-ul capacului de la cutia telescopică, în milimetri", r.cod === 200 && /-capac\.svg"/.test(r.antet["Content-Disposition"]) && /^<\?xml[^>]*>\n<svg [^>]*width="[\d.]+mm"/.test(Buffer.from(r.corp).toString()), r.antet["Content-Disposition"]);
  r = await cer("get", RUTA + "/fisa", agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B", cantitate: "1000", descriere: "pentru <b>client</b>" } });
  bine("fișa de trimis clientului: sigla, dimensiunile, desenul — și niciun preț", r.cod === 200 && r.corp.includes(SIGLA.NUME) && r.corp.includes("1.039 × 359 mm") && r.corp.includes("pentru &lt;b&gt;client&lt;/b&gt;") && !/EUR|lei|Preț|pret/i.test(r.corp.replace(/<svg[\s\S]*?<\/svg>/g, "")), r.cod);

  console.log("\n── Lista cutiilor generate ──────────────────────────────────");
  // Tot ce s-a generat mai sus a rămas singur în listă, fără niciun „Salvează".
  const cutii = () => q(`SELECT id, nume, rezumat, cheie, creat_de, activa FROM cutii_generate WHERE creat_de IN (${ADMIN}, ${AGENT}) AND activa = 1 ORDER BY id`);
  let cc = cutii();
  egal("fiecare cutie generată a intrat singură în listă, o singură dată: 0201 de 300×200×150 din carton B, cerută de trei ori, e un singur rând", [cc.length, cc.filter((x) => /^0201\|300\|200\|150\|3\|B\|/.test(x.cheie)).length, cc.map((x) => x.cheie.split("|").slice(0, 2).join(" ") + " " + x.cheie.split("|")[5]).sort()], [5, 1, ["0201 300 B", "0201 300 C", "0201 900 B", "0427 300 E", "telescopica 370 BC"]]);
  egal("denumirea pornește de la descrierea liberă, când există, altfel de la cutie", [cc.find((x) => /^telescopica/.test(x.cheie)).nume, cc.find((x) => /^0201\|300\|200\|150\|3\|B\|0/.test(x.cheie)).nume], ["cutie telescopica 400x300x120 exterior, carton BC, cu logo", "Cutie cu clape 300×200×150, carton B"]);
  bine("prețul și cantitatea unei oferte nu intră în legătura cutiei din listă", !q(`SELECT parametri FROM cutii_generate WHERE creat_de = ${AGENT}`).some((x) => /pret|cantitate|moneda/.test(x.parametri)));
  egal("o cerere greșită sau fără dimensiuni nu lasă nimic în listă", cutii().length, 5);
  await cer("get", RUTA, admin, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B", branding: "1" } });
  egal("aceeași cutie cu branding e altă cutie; cerută de administrator, e tot în lista tuturor", [cutii().length, cutii().filter((x) => Number(x.creat_de) === ADMIN).length], [6, 1]);
  const idCutie = Number(cc.find((x) => /^0201\|300\|200\|150\|3\|B\|0/.test(x.cheie)).id);
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B" } });
  bine("pagina cutiei spune că e deja în listă și îi arată denumirea, de schimbat", r.corp.includes("Cutia era deja în lista de jos") && r.corp.includes(`action="${RUTA}/salvate/${idCutie}/nume"`) && r.corp.includes('value="Cutie cu clape 300×200×150, carton B"'));
  r = await cer("post", `${RUTA}/salvate/${idCutie}/nume`, admin, { body: { nume: "Dr.Max — cutie expediție mare", inapoi: "model=0201&L=300&W=200&H=150&carton=B" } });
  egal("denumirea e liberă și o schimbă oricine vede generatorul (aici, alt om decât cel care a generat-o)", [unul(`SELECT nume FROM cutii_generate WHERE id = ${idCutie}`), /salvat=1/.test(unde(r)), unde(r).includes("model=0201")], ["Dr.Max — cutie expediție mare", true, true]);
  r = await cer("post", `${RUTA}/salvate/${idCutie}/nume`, agent, { body: { nume: "   ", cauta: "max" } });
  egal("…dar nu o poate lăsa goală", [unul(`SELECT nume FROM cutii_generate WHERE id = ${idCutie}`), /cauta=max&salvat=0#cutii-generate$/.test(unde(r))], ["Dr.Max — cutie expediție mare", true]);
  await cer("get", RUTA, agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B", descriere: "altă descriere" } });
  egal("cutia cerută din nou își păstrează denumirea dată de om", unul(`SELECT nume FROM cutii_generate WHERE id = ${idCutie}`), "Dr.Max — cutie expediție mare");
  r = await cer("get", RUTA, admin);
  bine("lista o arată tuturor, cu denumirea, cutia (legătura o redeschide) și cine a generat-o", r.corp.includes("data-salvate") && r.corp.includes('value="Dr.Max — cutie expediție mare"') && r.corp.includes("cu clape, 300×200×150 mm interior, carton B 3 mm, fără branding") && r.corp.includes("model=0201&amp;L=300") && r.corp.includes("Gabriela Test") && r.corp.includes("data-cauta-cutii"));
  const randuri = (h) => (h.match(/data-cutie="\d+"/g) || []).length;
  r = await cer("get", RUTA, agent, { query: { cauta: "DR.MAX" } });
  egal("căutarea după denumire, fără să conteze literele mari", [randuri(r.corp), r.corp.includes("Dr.Max — cutie expediție mare")], [1, true]);
  r = await cer("get", RUTA, agent, { query: { cauta: "telescop" } });
  egal("…după un cuvânt din denumire sau după felul cutiei", randuri(r.corp), 1);
  r = await cer("get", RUTA, agent, { query: { cauta: "100%_nimic" } });
  bine("…iar când nu găsește nimic, o spune (și semnele % și _ sunt căutate ca atare)", randuri(r.corp) === 0 && r.corp.includes("data-nimic-gasit"));
  await cer("post", `${RUTA}/salvate/${idCutie}/scoate`, { id: 999999, rol: "vanzari" });
  egal("alt agent n-o poate scoate; cel care a generat-o, da", [Number(unul(`SELECT activa FROM cutii_generate WHERE id = ${idCutie}`)), (await cer("post", `${RUTA}/salvate/${idCutie}/scoate`, agent), Number(unul(`SELECT activa FROM cutii_generate WHERE id = ${idCutie}`)))], [1, 0]);

  await cer("post", `/parteneri/${FURN2}/preturi/${lista2}/scoate`, admin);
  r = await cer("get", RUTA, agent, { query: { model: "0201", L: "300", W: "200", H: "150", carton: "B" } });
  // Rămâne primul furnizor: cel mai ieftin B e placa de 2100×1100 (0,47619 €/m²).
  bine("lista scoasă din folosință nu mai dă prețuri: rămâne cel mai ieftin rând al celuilalt furnizor", !r.corp.includes("Gctest Ondulat SA") && r.corp.includes("Gctest Carton SRL — Placa carton tip B"), (r.corp.match(/Din: [^<]{0,200}/) || [])[0]);
  r = await cer("get", RUTA, null);
  bine("fără autentificare, pagina trimite la login", unde(r) === "/login");

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
