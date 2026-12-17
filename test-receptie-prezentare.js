"use strict";
// Prezentarea mărfii la recepție și drumul ei până la raft.
//
// CE A CERUT VALI, 13.11.2026:
//   „La recepție marfă să se scrie și prezentarea mărfii, nr. de paleți și buc.
//    pe paleți, iar apoi marfa să aștepte alocarea pe rafturi în depozit ca și
//    marfa venită din producție, în aceeași listă."
//
// CE APĂRĂ:
//   • PREZENTAREA (lib/prezentare.js): N paleți a câte Q, ultimul poate fi mai
//     gol; nu trece dacă nu încape sau dacă un palet ar rămâne gol.
//   • RECEPȚIA DIN PROCUREMENT: fără prezentare (sau cu una greșită) nu se
//     salvează nimic, nici pe comandă. Cu ea, cantitatea se scrie pe comandă
//     și ce a venit acum intră în depozit: o recepție legată de comandă,
//     finalizată, cu prețul în lei și cu prezentarea; stocul crește o dată.
//     A doua recepție trimite doar ce e în plus; o scădere nu trimite nimic.
//   • LISTA „DE ALOCAT PE RAFT": rândul de la furnizor e acolo, cu „a venit:
//     3 paleți…", cu comanda la furnizor și cu căsuța „Fă paleții și
//     etichetele" completată din prezentare.
//   • „FĂ PALEȚII ȘI ETICHETELE": toți paleții odată, fără loc, cu prețul din
//     recepție; rândul iese din listă, paleții apar „fără loc pe raft".
//     Fără preț cere prețul; textul greșit e refuzat.
//   • „TRIMITE ÎN DEPOZIT": comenzile primite înainte, cât n-a intrat încă,
//     cu paleții intrați de mână care seamănă; nu trimite mai mult decât a
//     rămas, nici fără prezentare, nici de două ori. Nu apare la comenzile
//     recepționate înainte de 13.11.2026.
//   • RECEPȚIA DIN DEPOZIT: prezentarea e obligatorie la marfa bună de la
//     furnizor, nu și la producție; se vede pe pagină și propune paleții.
//   • Cine n-are dreptul nu recepționează și nu trimite nimic.
//
// Pe PostgreSQL real (port 5433), prin psql.
const path = require("path");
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
  if (/(^|\/)mail$/.test(req)) return { configUtilizator: () => null, trimite: async () => { throw new Error("test: fără email"); }, trimiteDeLa: async () => { throw new Error("test: fără email"); } };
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

// Coloanele noi (lib/db.js, ALTERARI), ca testul să meargă și pe o bază
// pornită înaintea lor.
q(`ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS paleti_nr INTEGER;
   ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS paleti_pe DOUBLE PRECISION;
   ALTER TABLE receptii ADD COLUMN IF NOT EXISTS comanda_furnizor_id INTEGER;
   ALTER TABLE receptii_linii ADD COLUMN IF NOT EXISTS comanda_furnizor_linie_id INTEGER;`);

const rute = { get: {}, post: {} };
const router = { get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; }, post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; }, put: () => {}, delete: () => {} };
// În ordinea din server.js.
for (const m of ["gata-productie", "ct-scaner", "ct-park", "warehouse", "receptie", "comenzi-furnizor"]) require(path.join(RAD, "modules", m + ".js")).register(router);
const PZ = require(path.join(RAD, "lib", "prezentare.js"));
const SC = require(path.join(RAD, "lib", "ct-scaner.js"));
const GPM = require(path.join(RAD, "modules", "gata-productie.js"));
const REC = require(path.join(RAD, "modules", "receptie.js"));
const CFM = require(path.join(RAD, "modules", "comenzi-furnizor.js"));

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
const parametri = (r) => Object.fromEntries(new URL(unde(r), "http://erp.test").searchParams);

let esecuri = 0;
function bine(descriere, conditie, detaliu) {
  if (conditie) console.log("  ok     " + descriere);
  else { console.log("  ESEC   " + descriere + (detaliu !== undefined ? "  -> " + String(detaliu).slice(0, 400) : "")); esecuri++; }
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));

// ---- datele de test ------------------------------------------------------
const P1 = 96201, P2 = 96202, P3 = 96203, P4 = 96204;
const FURNIZOR = 96211;
const PREFIX = "TRP";
const PRODUSE = [P1, P2, P3, P4];

function curata() {
  const pr = PRODUSE.join(",");
  q(`DELETE FROM cursuri_bnr WHERE luat_la = '${PREFIX}-test'`);
  const cf = q(`SELECT id FROM comenzi_furnizor WHERE numar LIKE '${PREFIX}-%' OR furnizor_id = ${FURNIZOR}`).map((x) => Number(x.id));
  const c = cf.join(",") || "0";
  const rec = q(`SELECT id FROM receptii WHERE numar LIKE '${PREFIX}-%' OR comanda_furnizor_id IN (${c}) OR partener_id = ${FURNIZOR}`).map((x) => Number(x.id));
  const r = rec.join(",") || "0";
  const pal = q(`SELECT id FROM ct_paleti WHERE receptie_id IN (${r}) OR produs_id IN (${pr}) OR produs_text LIKE '${PREFIX} %'`).map((x) => Number(x.id));
  const p = pal.join(",") || "0";
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${p}))`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (${p})`);
  q(`DELETE FROM ct_ocupari WHERE palet_id IN (${p})`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${p})`);
  q(`DELETE FROM ct_paleti WHERE id IN (${p})`);
  q(`DELETE FROM miscari_stoc WHERE produs_id IN (${pr})`);
  q(`DELETE FROM stoc_locuri WHERE receptie_id IN (${r}) OR produs_id IN (${pr})`);
  q(`DELETE FROM receptii_linii_locuri WHERE linie_id IN (SELECT id FROM receptii_linii WHERE receptie_id IN (${r}))`);
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (${r})`);
  q(`DELETE FROM receptii WHERE id IN (${r})`);
  q(`DELETE FROM comenzi_furnizor_istoric WHERE comanda_id IN (${c})`);
  q(`DELETE FROM comenzi_furnizor_linii WHERE comanda_id IN (${c})`);
  q(`DELETE FROM comenzi_furnizor WHERE id IN (${c})`);
  q(`DELETE FROM produse WHERE id IN (${pr})`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${FURNIZOR}`);
  q(`DELETE FROM parteneri WHERE id = ${FURNIZOR}`);
}
const azi = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
function comanda(numar, { moneda = "RON", curs = null, status = "trimisa", data = "2026-11-10", dataReceptie = null } = {}) {
  return Number(unul(`INSERT INTO comenzi_furnizor (numar, furnizor_id, data, data_receptie, status, moneda, curs)
     VALUES ('${PREFIX}-${numar}', ${FURNIZOR}, '${data}', ${dataReceptie ? "'" + dataReceptie + "'" : "NULL"}, '${status}', '${moneda}', ${curs == null ? "NULL" : curs}) RETURNING id`));
}
function linieCf(cid, produs, denumire, cant, um, pret, primit) {
  return Number(unul(`INSERT INTO comenzi_furnizor_linii (comanda_id, produs_id, denumire, cantitate, um, pret_unitar, cantitate_primita)
     VALUES (${cid}, ${produs || "NULL"}, '${denumire}', ${cant}, '${um}', ${pret == null ? "NULL" : pret}, ${primit || 0}) RETURNING id`));
}
const receptiiCf = (cid) => q(`SELECT * FROM receptii WHERE comanda_furnizor_id = ${cid} ORDER BY id`);
const liniiRec = (rid) => q(`SELECT * FROM receptii_linii WHERE receptie_id = ${rid} ORDER BY id`);
const sectiunea = (html) => { const i = html.indexOf('id="gata-productie"'); return i < 0 ? "" : html.slice(i, html.indexOf("</section>", i)); };
const randul = (html, lid) => { const i = html.indexOf(`/gata/receptie/${lid}/raft`); if (i < 0) return ""; const a = html.lastIndexOf("<tr>", i); return html.slice(a, html.indexOf("</tr>", i)); };
const bucata = (html, id, pana) => { const i = html.indexOf(`id="${id}"`); if (i < 0) return ""; const j = pana ? html.indexOf(pana, i) : -1; return html.slice(i, j > i ? j : html.length); };

(async () => {
  curata();
  const idUser = Number(unul("SELECT id FROM utilizatori ORDER BY id LIMIT 1"));
  const DEP = { id: idUser, nume: "Om Depozit", rol: "depozit", sectiuni: "" };
  const AGENT = { id: idUser, nume: "Agent", rol: "vanzari", sectiuni: "/crm" };

  q(`INSERT INTO parteneri (id, tip, nume) VALUES (${FURNIZOR}, 'furnizor', '${PREFIX} Furnizor Folie SRL')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES
       (${P1}, 'TRP-1', '${PREFIX} Jumbo Virgin Transparent', 'kg'), (${P2}, 'TRP-2', '${PREFIX} Banda Fragil', 'buc'), (${P3}, 'TRP-3', '${PREFIX} Granula', 'kg'),
       (${P4}, 'TRP-4', '${PREFIX} Folie din productie', 'buc')`);

  // ------------------------------------------------------------------------
  console.log("1. Prezentarea");
  egal("1.000 pe 3 paleți de 400: 400 + 400 + 200", PZ.citeste("3", "400", 1000).cantitati, [400, 400, 200]);
  egal("…sau toți plini", PZ.citeste("3", "400", 1200).cantitati, [400, 400, 400]);
  egal("un singur palet, mai gol", PZ.citeste("1", "500", 200).cantitati, [200]);
  egal("virgula e zecimală", PZ.citeste("2", "12,5", 20).cantitati, [12.5, 7.5]);
  bine("nu încape → spune cât încape", /încap 1\.200, dar s-au primit 1\.300/.test(PZ.citeste("3", "400", 1300).eroare || ""), PZ.citeste("3", "400", 1300).eroare);
  bine("un palet ar rămâne gol → spune", /al 3-lea palet ar rămâne gol/.test(PZ.citeste("3", "400", 800).eroare || ""), PZ.citeste("3", "400", 800).eroare);
  bine("doar unul din două scris → cere amândouă", /amândouă/.test(PZ.citeste("2", "", 5).eroare || ""));
  bine("paleți cu zecimale, zero pe palet, prea mulți paleți: refuzate", PZ.citeste("2,5", "400", 900).eroare && PZ.citeste("1", "0", 5).eroare && PZ.citeste(String(PZ.MAX_PALETI + 1), "1", PZ.MAX_PALETI + 1).eroare);
  egal("…zero pe palet, spus pe nume", PZ.citeste("1", "0", 5).eroare, "Cât e pe un palet trebuie să fie mai mult ca zero.");
  egal("nimic scris = gol, nu eroare", PZ.citeste("", " ", 5), { gol: true });
  bine("…dar la zero primit nu se scrie prezentare", /doar pentru marfa primită/.test(PZ.citeste("1", "5", 0).eroare || ""));
  egal("prezentarea salvată care nu se mai potrivește cu cantitatea nu se folosește", [PZ.dinRand({ paleti_nr: 3, paleti_pe: 400 }, 700), PZ.dinRand({ paleti_nr: 3, paleti_pe: 400 }, 1000).cantitati], [null, [400, 400, 200]]);
  egal("textul pe pagină", [PZ.text(PZ.citeste("3", "400", 1000), "buc"), PZ.text(PZ.citeste("3", "400", 1200), "buc"), PZ.text(PZ.citeste("1", "500", 200), "kg")],
    ["3 paleți: 2 × 400 + 200 buc", "3 paleți × 400 buc", "un palet cu 200 kg"]);
  egal("căsuța „Fă paleții”", [PZ.pentruFormular(PZ.citeste("3", "400", 1000)), PZ.pentruFormular(PZ.citeste("3", "400", 1200)), PZ.pentruFormular(PZ.citeste("2", "400", 700)), PZ.pentruFormular(PZ.citeste("1", "500", 200))],
    ["2 x 400 + 200", "3 x 400", "400 + 300", "200"]);
  egal("…peste câți se fac odată: întâi atâția, plini", PZ.pentruFormular(PZ.citeste("80", "20", 1590)), `${PZ.MAX_ODATA} x 20`);
  egal("restul, la fel de plin ca la recepție", [PZ.pentruFormular(PZ.pentruRest(400, 800)), PZ.pentruFormular(PZ.pentruRest(400, 700)), PZ.pentruRest(null, 700)], ["2 x 400", "400 + 300", null]);
  egal("scanerul citește ce scrie căsuța", ["2 x 400 + 200", "400 + 300", "3 x 400", "1 x 12,5 + 7,5"].map((t) => SC.cantitatiDinText(t)), [[400, 400, 200], [400, 300], [400, 400, 400], [12.5, 7.5]]);
  bine("…și refuză ce nu e număr", SC.cantitatiDinText("2 x 400 + abc").some((x) => Number.isNaN(x)));

  // ------------------------------------------------------------------------
  console.log("\n2. Recepția din Procurement: prezentarea e obligatorie");
  const O1 = comanda("CF-1", { moneda: "EUR", curs: 5 });
  const LA = linieCf(O1, P1, `${PREFIX} Jumbo Virgin Transparent`, 1000, "kg", 2, 0);
  const LB = linieCf(O1, null, `${PREFIX} Cutii de carton`, 300, "buc", null, 0);
  const corp = (primit, nrP, peP, extra) => Object.assign({ "linie_id[]": [String(LA), String(LB)], "primit[]": primit, "paleti_nr[]": nrP, "paleti_pe[]": peP, document_furnizor: "FACT TEST 1", data_receptie: "2026-11-13" }, extra || {});
  let r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["1000", ""], ["", ""], ["", ""]) });
  bine("fără prezentare: înapoi cu eroarea, pe rândul care o cere", /scrie câți paleți au venit acum \(1\.000 kg\)/.test(parametri(r).eroare_receptie || "") && (parametri(r).eroare_receptie || "").includes(`${PREFIX} Jumbo Virgin Transparent`), unde(r));
  egal("…și nu s-a salvat nimic: nici pe comandă, nici în depozit", [Number(unul(`SELECT cantitate_primita FROM comenzi_furnizor_linii WHERE id = ${LA}`)), unul(`SELECT status FROM comenzi_furnizor WHERE id = ${O1}`), receptiiCf(O1).length], [0, "trimisa", 0]);
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["1000", ""], ["2", ""], ["400", ""]) });
  bine("prezentare care nu încape: spune de ce, nu salvează", /încap 800, dar s-au primit 1\.000/.test(parametri(r).eroare_receptie || "") && Number(unul(`SELECT cantitate_primita FROM comenzi_furnizor_linii WHERE id = ${LA}`)) === 0 && !receptiiCf(O1).length, parametri(r).eroare_receptie);
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, AGENT, { body: corp(["1000", ""], ["3", ""], ["400", ""]) });
  bine("agentul de vânzări nu recepționează", unde(r) === `/procurement/comenzi/${O1}` && !receptiiCf(O1).length && Number(unul(`SELECT cantitate_primita FROM comenzi_furnizor_linii WHERE id = ${LA}`)) === 0, unde(r));

  console.log("\n3. …cu prezentarea, marfa intră în depozit");
  // Vali, 17.12.2026: „recepția se va face în Procurement și acolo să am datele pentru notele contabile neapărat" —
  // factura sau avizul furnizorului e obligatoriu pentru marfa care vine acum și rămâne documentul recepției.
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["1000", ""], ["3", ""], ["400", ""], { document_furnizor: "  " }) });
  bine("fără factura sau avizul furnizorului: înapoi cu eroarea, nimic salvat", /numărul facturii sau al avizului/.test(parametri(r).eroare_receptie || "") && Number(unul(`SELECT cantitate_primita FROM comenzi_furnizor_linii WHERE id = ${LA}`)) === 0 && !receptiiCf(O1).length, unde(r));
  const stocInainte = Number(unul(`SELECT COALESCE(SUM(cantitate), 0) FROM miscari_stoc WHERE produs_id = ${P1}`));
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["1000", ""], ["3", ""], ["400", ""]) });
  const rec1 = receptiiCf(O1);
  egal("cantitatea e pe comandă, comanda e parțială", [Number(unul(`SELECT cantitate_primita FROM comenzi_furnizor_linii WHERE id = ${LA}`)), unul(`SELECT status FROM comenzi_furnizor WHERE id = ${O1}`)], [1000, "partial"]);
  egal("o recepție în depozit, de la furnizor, legată de comandă, finalizată", rec1.map((x) => [x.sursa, Number(x.partener_id), x.document_extern, x.stare, x.data]), [["furnizor", FURNIZOR, "FACT TEST 1", "finalizata", "2026-11-13"]]);
  const l1 = rec1.length ? liniiRec(rec1[0].id) : [];
  egal("…doar cu ce a venit: produsul, 1.000 kg, prezentarea, prețul în lei (2 EUR × 5)", l1.map((x) => [Number(x.produs_id), Number(x.cantitate_primita), x.um, x.stare, x.conditie, Number(x.paleti_nr), Number(x.paleti_pe), Number(x.pret_unitar), Number(x.comanda_furnizor_linie_id)]),
    [[P1, 1000, "kg", "primita", "bun", 3, 400, 10, LA]]);
  // Vali, 17.11.2026: cursul plasat rămâne în istoric — rândul ține minte din ce s-au făcut leii.
  egal("…și rândul ține minte din ce s-au făcut leii: prețul comenzii și cursul ei", q(`SELECT id, pret_nota FROM receptii_linii WHERE receptie_id = ${rec1.length ? rec1[0].id : 0}`).map((x) => x.pret_nota), [`2 EUR × 5,0000 (cursul comenzii ${PREFIX}-CF-1)`]);
  egal("stocul crește o dată, cu 1.000", Number(unul(`SELECT COALESCE(SUM(cantitate), 0) FROM miscari_stoc WHERE produs_id = ${P1}`)) - stocInainte, 1000);
  bine("pagina spune unde e marfa acum, cu recepția", (parametri(r).ok_receptie || "").includes(`recepția ${rec1[0] && rec1[0].numar}`) && /„De alocat pe raft”/.test(parametri(r).ok_receptie || "") && parametri(r).rec === String(rec1[0] && rec1[0].id), unde(r));
  const ist = q(`SELECT ce, nou FROM comenzi_furnizor_istoric WHERE comanda_id = ${O1} ORDER BY id`);
  bine("istoricul comenzii: primit, stare, data și intrarea în depozit, cu prezentarea", ist.map((x) => x.ce).join("|") === `Primit · ${PREFIX} Jumbo Virgin Transparent|Stare|Data recepției|Intrată în depozit` && /3 paleți: 2 × 400 \+ 200/.test(ist[ist.length - 1].nou || ""), JSON.stringify(ist));
  let pag = await cer("get", `/procurement/comenzi/${O1}`, DEP, { query: { ok_receptie: "Gata.", rec: String(rec1[0].id) } });
  bine("pagina comenzii arată mesajul, cu recepția și lista", pag.corp.includes('id="receptie-ok"') && pag.corp.includes(`href="/depozit/receptie/${rec1[0].id}"`) && pag.corp.includes('href="/stocuri/ct-park/intrare#gata-productie"'));
  bine("…și câmpul pentru factura sau avizul furnizorului", pag.corp.includes('name="document_furnizor"') && pag.corp.includes("data-document-furnizor"));
  bine("…formularul de recepție are prezentarea pe fiecare rând și verificarea pe pagină", (pag.corp.match(/name="paleti_nr\[\]"/g) || []).length === 2 && (pag.corp.match(/name="paleti_pe\[\]"/g) || []).length === 2 && pag.corp.includes("data-prez-form") && pag.corp.includes('data-inainte="1000"') && pag.corp.includes("function verifica(tr, form)"));
  bine("…și nimic de „Trimite în depozit”: a intrat tot ce s-a primit", !pag.corp.includes('id="in-depozit"'));

  console.log("\n4. În Intrare marfă, în aceeași listă cu producția");
  let x1 = (await GPM.deAlocat()).find((x) => x.id === Number(l1[0].id));
  egal("rândul e de alocat: 1.000 kg, cu prezentarea și căsuța completată", x1 && [x1.ramas, x1.prezentare_text, x1.paleti_propusi, x1.comanda_furnizor_numar], [1000, "3 paleți: 2 × 400 + 200 kg", "2 x 400 + 200", `${PREFIX}-CF-1`]);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  let sec = sectiunea(pag.corp);
  let rd = randul(sec, l1[0].id);
  bine("pe pagină: „a venit: 3 paleți…”, legătura spre comanda la furnizor", rd.includes("a venit: <strong>3 paleți: 2 × 400 + 200 kg</strong>") && rd.includes(`href="/procurement/comenzi/${O1}"`) && rd.includes(`${PREFIX} Furnizor Folie SRL`), rd.slice(0, 600));
  bine("…„Fă paleții și etichetele” completat, fără căsuță de preț (prețul e știut)", rd.includes(`action="/stocuri/ct-park/gata/receptie/${l1[0].id}/paleti"`) && rd.includes('name="paleti" value="2 x 400 + 200"') && !rd.includes('name="pret"'), (rd.match(/<form[^>]*\/paleti"[\s\S]{0,500}/) || ["lipsește"])[0]);

  console.log("\n5. A doua recepție trimite doar ce e în plus; scăderea nu trimite nimic");
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["", "300"], ["", "1"], ["", "300"]) });
  let rec2 = receptiiCf(O1);
  egal("a doua recepție, doar cu cutiile", rec2.length, 2);
  const l2 = rec2.length > 1 ? liniiRec(rec2[1].id) : [];
  egal("…scrise liber, fără preț (comanda n-are)", l2.map((x) => [x.produs_id, x.produs_text, Number(x.cantitate_primita), x.um, x.pret_unitar, Number(x.paleti_nr), Number(x.paleti_pe)]), [[null, `${PREFIX} Cutii de carton`, 300, "buc", null, 1, 300]]);
  egal("comanda e primită", unul(`SELECT status FROM comenzi_furnizor WHERE id = ${O1}`), "primita");
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["900", ""], ["", ""], ["", ""]) });
  egal("scăderea la 900: nicio recepție nouă, comanda ia 900", [receptiiCf(O1).length, Number(unul(`SELECT cantitate_primita FROM comenzi_furnizor_linii WHERE id = ${LA}`))], [2, 900]);
  bine("…și spune că depozitul nu se schimbă singur", /Ai scăzut cantitatea primită la .*Ce intrase deja în depozit nu se schimbă singur/.test(parametri(r).ok_receptie || ""), parametri(r).ok_receptie);
  r = await cer("post", `/procurement/comenzi/${O1}/receptie`, DEP, { body: corp(["1000", ""], ["1", ""], ["100", ""]) });
  egal("înapoi la 1.000: trimite doar cele 100 în plus", receptiiCf(O1).length === 3 ? liniiRec(receptiiCf(O1)[2].id).map((x) => [Number(x.cantitate_primita), Number(x.paleti_nr), Number(x.paleti_pe)]) : receptiiCf(O1).length, [[100, 1, 100]]);

  console.log("\n6. „Fă paleții și etichetele”");
  const lidA = Number(l1[0].id);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidA}/paleti`, DEP, { body: { paleti: "două paleți" } });
  bine("text care nu e cantitate: refuzat, cu exemplu", /nu e o listă de cantități.*3 x 400/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidA}/paleti`, AGENT, { body: { paleti: "2 x 400 + 200" } });
  egal("cine n-are Intrarea nu face paleți", [unde(r), Number(unul(`SELECT count(*) FROM ct_paleti WHERE receptie_linie_id = ${lidA}`))], ["/stocuri/ct-park", 0]);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidA}/paleti`, DEP, { body: { paleti: "400" } });
  const primul = String(unde(r).match(/paleti=(\d+)/) ? unde(r).match(/paleti=(\d+)/)[1] : "");
  x1 = (await GPM.deAlocat()).find((x) => x.id === lidA);
  egal("un palet de 400 făcut întâi: rămân 600, propuse la fel de pline: 400 + 200", x1 && [x1.ramas, x1.paleti_propusi, x1.prezentare_text], [600, "400 + 200", "3 paleți: 2 × 400 + 200 kg"]);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidA}/paleti`, DEP, { body: { paleti: "400 + 200" } });
  const pal = q(`SELECT id, cantitate, um, pret_unitar, receptie_id FROM ct_paleti WHERE receptie_linie_id = ${lidA} ORDER BY id`);
  egal("trei paleți: 400, 400, 200 kg, cu prețul recepției", pal.map((p) => [Number(p.cantitate), p.um, Number(p.pret_unitar), Number(p.receptie_id)]), [[400, "kg", 10, Number(rec1[0].id)], [400, "kg", 10, Number(rec1[0].id)], [200, "kg", 10, Number(rec1[0].id)]]);
  egal("…iar pe paleți scrie de unde e prețul: din recepție, cu euro și cursul comenzii", q(`SELECT id, pret_sursa FROM ct_paleti WHERE receptie_linie_id = ${lidA} ORDER BY id`).map((p) => p.pret_sursa), Array(3).fill(`prețul din recepție: 2 EUR × 5,0000 (cursul comenzii ${PREFIX}-CF-1)`));
  egal("…fără loc, iar pagina deschide etichetele lor, cu drumul înapoi la Intrare", [Number(unul(`SELECT count(*) FROM ct_ocupari WHERE palet_id IN (${pal.map((p) => p.id).join(",") || 0})`)), primul, unde(r)], [0, String(pal[0] && pal[0].id), `/stocuri/ct-park/etichete?paleti=${pal.slice(1).map((p) => p.id).join(",")}&de_la=intrare`]);
  const et = await cer("get", "/stocuri/ct-park/etichete", DEP, { query: { paleti: pal.map((p) => p.id).join(","), de_la: "intrare" } });
  bine("pagina etichetelor duce înapoi la paleții fără loc", et.corp.includes('href="/stocuri/ct-park/intrare#fara-loc"'));
  bine("rândul a ieșit din listă (are palet)", !(await GPM.deAlocat()).some((x) => x.id === lidA));
  sec = sectiunea((await cer("get", "/stocuri/ct-park/intrare", DEP)).corp);
  const fl = bucata(sec, "fara-loc", 'id="pregatite"');
  bine("…iar paleții stau la „fără loc pe raft”, cu „Pune pe raft”", pal.every((p) => fl.includes(`/stocuri/ct-park/scaner/intrare/palet/${p.id}"`)), fl.slice(0, 300));

  const lidB = Number(l2[0].id);
  // Din 15.12.2026 și recepția făcută de Procurement cere preț: fără el rămâne deschisă, iar prețul se scrie pe rândul ei.
  const recB = Number(rec2[1].id);
  bine("recepția din Procurement fără preț nu se finalizează singură", unul(`SELECT stare FROM receptii WHERE id = ${recB}`) !== "finalizata", unul(`SELECT stare FROM receptii WHERE id = ${recB}`));
  r = await cer("post", `/depozit/receptie/${recB}/finalizeaza`, DEP);
  bine("…nici de mână, cât n-are preț", /Fără preț de intrare/.test(parametri(r).eroare || "") && unul(`SELECT stare FROM receptii WHERE id = ${recB}`) !== "finalizata", unde(r));
  r = await cer("post", `/depozit/receptie/${recB}/linie/${lidB}`, DEP, { body: { cantitate_primita: "300", conditie: "bun", paleti_nr: "1", paleti_pe: "300", pret_unitar: "1,5" } });
  r = await cer("post", `/depozit/receptie/${recB}/finalizeaza`, DEP);
  egal("…cu prețul scris pe rând, se finalizează", unul(`SELECT stare FROM receptii WHERE id = ${recB}`), "finalizata");
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidB}/paleti`, DEP, { body: { paleti: "300" } });
  egal("…și paletul se face cu prețul recepției", q(`SELECT cantitate, pret_unitar, produs_text FROM ct_paleti WHERE receptie_linie_id = ${lidB}`).map((p) => [Number(p.cantitate), Number(p.pret_unitar), p.produs_text]), [[300, 1.5, `${PREFIX} Cutii de carton`]]);
  const lidC = Number(liniiRec(receptiiCf(O1)[2].id)[0].id);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidC}/paleti`, DEP, { body: { paleti: "2 x 100" } });
  bine("mai mult decât a rămas: întreabă, nu face", /mai erau de pus 100 kg.*bifează „a venit mai mult”/.test(parametri(r).gata_eroare || "") && Number(unul(`SELECT count(*) FROM ct_paleti WHERE receptie_linie_id = ${lidC}`)) === 0, parametri(r).gata_eroare);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lidC}/paleti`, DEP, { body: { paleti: "2 x 100", peste: "1" } });
  egal("…cu bifa „a venit mai mult”, îi face", q(`SELECT cantitate FROM ct_paleti WHERE receptie_linie_id = ${lidC} ORDER BY id`).map((p) => Number(p.cantitate)), [100, 100]);

  // ------------------------------------------------------------------------
  console.log("\n7. Paleții care „poate sunt deja pe raft”: ce seamănă și ce nu");
  // Denumirile de pe live, 13.11.2026: comenzile CF-2026-0017, -0012, -0002 și paleții puși de mână.
  const { seamana, trasaturi } = CFM.__test;
  const L17 = "FJVAT1550T · Jumbo Virgin Automată Transparent 15 microni 50 kg Teraplast";
  const L12 = "FJVAN2350T · Jumbo Virgin Automată Negru 23 microni 50 kg Teraplast";
  const L2 = "Folie stretch Super Power 17my 50kg TR";
  const SP17 = "Jumbo Virgin Automată SuperPower Transparent 17 microni 50 kg Teraplast";
  egal("grosimea, greutatea rolei și culoarea se citesc din denumire („17my”, „50kg”, „TR”)", [trasaturi(L2).gros, trasaturi(L2).kg, trasaturi(L2).culoare, trasaturi(SP17).gros, trasaturi(SP17).kg, trasaturi(SP17).fel], [17, 50, "transparent", 17, 50, "virgin"]);
  bine("SuperPower de 17 microni seamănă cu „Super Power 17my 50kg” (aceeași grosime și rolă)", seamana(L2, SP17));
  bine("…și cu „Folie stretch jumbo 17my Super Power 50kg”", seamana(L2, "Folie stretch jumbo 17my Super Power 50kg ROT"));
  bine("dar nu cu jumbo-ul de 15 microni: altă grosime, oricâte cuvinte ar avea în comun", !seamana(L17, SP17));
  bine("negru nu e transparent, chiar dacă restul e la fel", !seamana(L12, "Jumbo Virgin Automată Transparent 23 microni 50 kg Teraplast"));
  bine("virgin nu e reciclat", !seamana(L12, "Jumbo Reciclat Automată Negru 23 microni 50 kg"));
  bine("rola de 16 kg nu e rola de 50 kg", !seamana(L12, "Jumbo Virgin Automată Negru 23 microni 16 kg"));
  bine("același jumbo, scris altfel, seamănă", seamana(L12, "Jumbo Virgin Negru 23my 50kg"));
  bine("un singur cuvânt comun nu ajunge", !seamana("Bandă adezivă Fragil 48x60", "Bandă adezivă transparentă"));
  // Potrivirea largă, doar pentru comenzile de dinainte de 13.11: numără și numerele.
  const { seamanaLarg } = CFM.__test;
  egal("potrivirea largă: denumirea făcută din numere își găsește marfa scrisă altfel; cea strânsă nu",
    [seamanaLarg("TUB SP 470 50/62 350 gr", "SP 470 50/63 350 gr 7441399"), seamana("TUB SP 470 50/62 350 gr", "SP 470 50/63 350 gr 7441399")], [true, false]);
  egal("…dar altă măsură scrisă cu „x” e altă marfă, oricâte cuvinte ar avea în comun (48x60 nu e 50x60)",
    [seamanaLarg("Fragil Optim · BANDA ADEZIVA FRAGIL 48X60M", "BANDA ADEZIVA FRAGIL 50X60 (Fragil)"), seamanaLarg("Fragil Optim · BANDA ADEZIVA FRAGIL 48X60M", "BANDA ADEZIVA FRAGIL 48X60M (Fragil Optim)"), seamanaLarg("Banda 48mm x 60m alba", "Banda 48 x 66 alba")], [false, true, false]);
  egal("…aceeași măsură scrisă mai scurt sau în altă ordine rămâne aceeași marfă („520 X 50/57” și „50 x 57 x 520”); una care nu încape în cealaltă, nu",
    [seamanaLarg("TUB SP 520 X 50/57 200 gr", "TUB 50 x 57 x 520 mm 200 gr 1111111"), seamanaLarg("Cutie 300x200 carton", "Cutie carton 200 x 300 x 100"), seamanaLarg("Cutie 300x200x100 carton", "Cutie carton 300x200x150")], [true, true, false]);
  egal("…doar numere comune puține, sau niciun număr comun, nu ajung; grosimea, culoarea și felul contrazise rămân altă marfă",
    [seamanaLarg("TUB SP 470 50/62 350 gr", "TUB 50 x 57 x 520 mm 200 gr 1111111"), seamanaLarg("TRP Banda Fragil 48x60", "TRP Bandă transparentă"), seamanaLarg("Jumbo 17my 50kg 1600", "Jumbo 23my 50kg 1600"), seamanaLarg("Folie neagra 500 1000 45", "Folie transparenta 500 1000 45"), seamanaLarg("Granula reciclat 25 1000", "Granula virgin 25 1000")],
    [false, false, false, false, false]);

  // ------------------------------------------------------------------------
  console.log("\n8. „Trimite în depozit”, la comenzile primite înainte");
  const O2 = comanda("CF-2", { status: "primita", data: "2026-11-09", dataReceptie: "2026-11-13" });
  const LC = linieCf(O2, P2, `${PREFIX} Banda Fragil 48x60`, 500, "buc", 3, 500);
  const O3 = comanda("CF-3", { status: "primita", data: "2026-11-01", dataReceptie: "2026-11-10" });
  const LG = linieCf(O3, P3, `${PREFIX} Granula`, 700, "kg", 4, 700);
  const LF3 = linieCf(O3, P2, `${PREFIX} Banda Fragil 48x60`, 60, "buc", 3, 60);
  // Un rând făcut din numere (Vali, 17.11.2026: „TUB SP 470 50/62 350 gr” intrase de
  // mână drept „SP 470 50/63 350 gr”, iar pagina spunea că nu e nimic asemănător).
  const LT = linieCf(O3, null, `${PREFIX} TUB SP 470 50/62 350 gr`, 3028, "buc", 1, 3028);
  q(`INSERT INTO ct_paleti (cod, produs_text, cantitate, cantitate_intrare, um, data_intrare, furnizor_id) VALUES
       ('${PREFIX}-PAL-TUB1', '${PREFIX} SP 470 50/63 350 gr', 1514, 1514, 'buc', '2026-11-10', ${FURNIZOR}),
       ('${PREFIX}-PAL-TUB2', '${PREFIX} SP 470 50/63 350 gr', 1514, 1514, 'buc', '2026-11-10', ${FURNIZOR})`);
  // …un palet cu altă marfă, intrat în ajunul recepției: e în listă, dar jos, sub cele de văzut.
  q(`INSERT INTO ct_paleti (cod, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-AJUN', '${PREFIX} Altceva din ajun', 7, 7, 'buc', '2026-11-09')`);
  // …unul intrat în ultima zi numărată (recepția + 3 zile): e încă în listă.
  q(`INSERT INTO ct_paleti (cod, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-ULTIMA', '${PREFIX} Marfa din ultima zi', 3, 3, 'buc', '2026-11-13')`);
  // …și un palet cu tuburi de altă măsură, intrat la cinci zile după recepție: nici asemănător, nici în zilele ei.
  q(`INSERT INTO ct_paleti (cod, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-TUBALT', '${PREFIX} TUB 50 x 57 x 520 mm 200 gr', 10, 10, 'buc', '2026-11-15')`);
  // Un palet pus de mână pe 12.11, cu aceeași bandă: poate e chiar ea.
  const palMana = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-MANA', ${P2}, 120, 120, 'buc', '2026-11-12') RETURNING id`));
  // …și unul vechi, de dinainte: nu. Nici cel de cu două zile înaintea recepției.
  q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-VECHI', ${P2}, 50, 50, 'buc', '2026-11-02')`);
  q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-ALALTAIERI', ${P2}, 30, 30, 'buc', '2026-11-11')`);
  // …și una cu alt produs, care are în comun doar „bandă": nu.
  q(`INSERT INTO ct_paleti (cod, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-ALTA', '${PREFIX} Bandă transparentă', 40, 40, 'buc', '2026-11-12')`);
  pag = await cer("get", `/procurement/comenzi/${O2}`, DEP);
  const sd = bucata(pag.corp, "in-depozit", "Istoric — cine a modificat");
  bine("comanda primită pe 13.11 are „Trimite în depozit”, cu ce a rămas: 500", sd.includes(`action="/procurement/comenzi/${O2}/in-depozit"`) && sd.includes(`value="${LC}"`) && sd.includes('name="cant[]" data-cant inputmode="decimal" autocomplete="off" value="500"'), sd.slice(0, 500));
  bine("…cu paletul pus de mână după comandă, nu și cu cel vechi sau cu alta marfă", sd.includes("Poate e deja pe raft") && sd.includes(`/stocuri/ct-park/palet/${palMana}`) && sd.includes(`${PREFIX}-PAL-MANA`) && !sd.includes(`${PREFIX}-PAL-VECHI`) && !sd.includes(`${PREFIX}-PAL-ALALTAIERI`) && !sd.includes(`${PREFIX}-PAL-ALTA`), (sd.match(/Poate e deja pe raft[\s\S]{0,400}/) || ["lipsește"])[0]);
  bine("…și întrebarea înainte de trimitere", sd.includes('data-confirma="Marfa intră în depozit și pe stoc. Ai verificat că nu e deja pe raft?"'));
  // Vali, 17.11.2026: banda de pe o comandă recepționată pe 10.11 nu era în
  // stoc. Comenzile de dinainte de 13.11 au și ele „Trimite în depozit", dar
  // închis și fără nimic propus: marfa lor poate a intrat de mână.
  const CASETA_VECHE = '<details id="in-depozit" data-in-depozit="veche" style="margin-top:28px;max-width:980px"';
  pag = await cer("get", `/procurement/comenzi/${O3}`, DEP);
  const sv = bucata(pag.corp, "in-depozit", "Istoric — cine a modificat");
  bine("comanda recepționată înainte de 13.11 îl are și ea, într-o casetă închisă, nu ca alarmă", pag.cod === 200 && pag.corp.includes(CASETA_VECHE + ">") && !pag.corp.includes('<h2 style="margin-top:28px" id="in-depozit">'), (pag.corp.match(/<details id="in-depozit"[^>]*>/) || ["lipsește"])[0]);
  bine("…care spune de ce: recepționată pe 10.11.2026, înainte de 13.11.2026, când marfa intra doar de mână", /recepționată pe 10\.11\.2026, înainte de 13\.11\.2026\./.test(sv.replace(/\s+/g, " ")) && /scrie cantitatea și prezentarea doar la rândurile care lipsesc din depozit/.test(sv.replace(/\s+/g, " ")), sv.replace(/\s+/g, " ").slice(0, 400));
  bine("…fără nimic propus: cantitățile sunt goale, cu „cel mult” în câmp", sv.includes(`value="${LG}"`) && sv.includes(`value="${LF3}"`) && sv.includes('name="cant[]" data-cant inputmode="decimal" autocomplete="off" value="" placeholder="cel mult 700"') && sv.includes('value="" placeholder="cel mult 60"') && !/name="cant\[\]"[^>]*value="[^"]/.test(sv), (sv.match(/name="cant\[\]"[^>]*>/g) || []).join(" "));
  bine("…sub granulă: n-a găsit nimic asemănător, și o spune fără să jure că marfa lipsește", sv.includes("<strong>N-am găsit în CT-Park marfă cu denumire asemănătoare</strong>, nici printre paleții intrați de la recepție încoace. Marfa băgată de mână poate fi scrisă altfel: vezi mai jos tot ce a intrat în zilele recepției."), (sv.match(/N-am găsit[\s\S]{0,260}/) || ["lipsește"])[0]);
  bine("…sub bandă: cât e acum în CT-Park din ea, pe câți paleți și de când", sv.includes(`<strong>În CT-Park acum</strong>, cu marfă asemănătoare: 200 buc · ${PREFIX} Banda Fragil (TRP-2), pe 3 paleți, ultima intrare 12.11.2026. Dacă marfa rândului e în ele, n-o mai trimite.`), (sv.match(/În CT-Park acum[\s\S]{0,260}/) || ["lipsește"])[0]);
  bine("…și paleții intrați de la recepție încoace (din 09.11), nu și cel de dinainte", /Poate e deja pe raft<\/strong> — intrați în CT-Park din 09\.11\.2026/.test(sv) && sv.includes(`${PREFIX}-PAL-MANA`) && sv.includes(`${PREFIX}-PAL-ALALTAIERI`) && !sv.includes(`${PREFIX}-PAL-VECHI`), (sv.match(/Poate e deja pe raft[\s\S]{0,300}/) || ["lipsește"])[0]);
  // rândul făcut din numere: marfa lui e pe raft sub alt nume
  const randTub = sv.slice(sv.indexOf(`value="${LT}"`));
  bine("rândul făcut din numere își găsește marfa băgată de mână sub alt nume: stocul de acum…", randTub.includes(`<strong>În CT-Park acum</strong>, cu marfă asemănătoare: 3.028 buc · ${PREFIX} SP 470 50/63 350 gr, pe 2 paleți, ultima intrare 10.11.2026.`), (randTub.match(/În CT-Park[\s\S]{0,240}/) || ["lipsește"])[0]);
  bine("…și paleții intrați de la recepție încoace, nu și tuburile de altă măsură", /Poate e deja pe raft/.test(randTub) && randTub.includes(`${PREFIX}-PAL-TUB1`) && randTub.includes(`${PREFIX}-PAL-TUB2`) && !sv.includes(`${PREFIX}-PAL-TUBALT`), (randTub.match(/Poate e deja pe raft[\s\S]{0,300}/) || ["lipsește"])[0]);
  // tot ce a intrat în zilele recepției, oricum s-ar numi
  const intrate = (sv.match(/<details data-intrate[\s\S]*?<\/details>/) || [""])[0];
  const randuriIntrate = (intrate.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).slice(1).map((t) => [/data-de-vazut/.test(t), ...[...t.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim())]);
  bine("dedesubt: tot ce a intrat în CT-Park între 09.11 și 13.11 pe alte drumuri, cu lista deschisă când are ceva de văzut", /<details data-intrate style="margin-top:12px" open>/.test(intrate) && intrate.includes("Tot ce a intrat în CT-Park între 09.11.2026 și 13.11.2026, pe alte drumuri decât comanda asta (7 paleți)"), intrate.slice(0, 300));
  egal("…strâns pe marfă și zi: sus ce seamănă cu un rând sau vine de la furnizorul comenzii; apoi restul, pe zile",
    randuriIntrate,
    [
      [true, `${PREFIX} SP 470 50/63 350 gr`, "2 × 1.514", "3.028 buc", "10.11.2026", `${PREFIX} Furnizor Folie SRL`, `seamănă cu „${PREFIX} TUB SP 470 50/62 350 gr”; același furnizor`],
      [true, `${PREFIX} Banda Fragil (TRP-2)`, "1", "30 buc", "11.11.2026", "—", `seamănă cu „${PREFIX} Banda Fragil 48x60”`],
      [true, `${PREFIX} Banda Fragil (TRP-2)`, "1", "120 buc", "12.11.2026", "—", `seamănă cu „${PREFIX} Banda Fragil 48x60”`],
      [false, `${PREFIX} Altceva din ajun`, "1", "7 buc", "09.11.2026", "—", ""],
      [false, `${PREFIX} Bandă transparentă`, "1", "40 buc", "12.11.2026", "—", ""],
      [false, `${PREFIX} Marfa din ultima zi`, "1", "3 buc", "13.11.2026", "—", ""],
    ]);
  pag = await cer("get", `/procurement/comenzi/${O2}`, AGENT);
  bine("agentul nu-l vede", !pag.corp.includes('id="in-depozit"'));

  const trimite = (cant, nrP, peP, user) => cer("post", `/procurement/comenzi/${O2}/in-depozit`, user || DEP, { body: { "linie_id[]": [String(LC)], "cant[]": [cant], "paleti_nr[]": [nrP], "paleti_pe[]": [peP] } });
  r = await trimite("300", "", "");
  bine("fără prezentare: nu trimite", /scrie câți paleți și cât e pe un palet plin/.test(parametri(r).eroare_receptie || "") && !receptiiCf(O2).length, unde(r));
  r = await trimite("600", "2", "300");
  bine("mai mult decât s-a primit: nu", /au rămas de trimis doar 500 buc/.test(parametri(r).eroare_receptie || "") && !receptiiCf(O2).length, parametri(r).eroare_receptie);
  r = await trimite("300", "1", "300", AGENT);
  bine("agentul nu trimite", unde(r) === `/procurement/comenzi/${O2}` && !receptiiCf(O2).length, unde(r));
  r = await trimite("300", "2", "150");
  const rc2 = receptiiCf(O2);
  egal("trimise 300: recepția în depozit, finalizată, cu prețul (3 lei) și prezentarea", rc2.map((x) => [x.stare, x.data, liniiRec(x.id).map((l) => [Number(l.produs_id), Number(l.cantitate_primita), Number(l.pret_unitar), Number(l.paleti_nr), Number(l.paleti_pe), Number(l.comanda_furnizor_linie_id)])]),
    [["finalizata", "2026-11-13", [[P2, 300, 3, 2, 150, LC]]]]);
  egal("…comanda în lei nu lasă nicio notă de curs pe rând", q(`SELECT id, pret_nota FROM receptii_linii WHERE receptie_id = ${rc2.length ? rc2[0].id : 0}`).map((x) => x.pret_nota), [null]);
  bine("…spus pe pagină și în istoric", /Marfa a intrat în depozit pe recepția/.test(parametri(r).ok_receptie || "") && unul(`SELECT ce FROM comenzi_furnizor_istoric WHERE comanda_id = ${O2} ORDER BY id DESC LIMIT 1`) === "Trimisă în depozit", unde(r));
  pag = await cer("get", `/procurement/comenzi/${O2}`, DEP);
  bine("au rămas 200 de trimis, iar 300 sunt deja în depozit", bucata(pag.corp, "in-depozit", "Istoric").includes('value="200"') && bucata(pag.corp, "in-depozit", "Istoric").includes("300 buc"));
  r = await trimite("200", "1", "200");
  pag = await cer("get", `/procurement/comenzi/${O2}`, DEP);
  egal("tot: două recepții, 500 în depozit, iar caseta dispare", [receptiiCf(O2).length, Number(unul(`SELECT SUM(rl.cantitate_primita) FROM receptii_linii rl JOIN receptii r ON r.id = rl.receptie_id WHERE r.comanda_furnizor_id = ${O2}`)), pag.corp.includes('id="in-depozit"')], [2, 500, false]);
  r = await trimite("200", "1", "200");
  bine("a doua oară nu mai trimite nimic", /a intrat deja în depozit/.test(parametri(r).eroare_receptie || "") && receptiiCf(O2).length === 2, parametri(r).eroare_receptie);

  console.log("\n8b. Comanda recepționată înainte de 13.11: se trimite doar ce lipsește din depozit");
  const SPm = require(path.join(RAD, "lib", "stoc-produse.js"));
  const trimiteVeche = (cant, nrP, peP, user) => cer("post", `/procurement/comenzi/${O3}/in-depozit`, user || DEP, { body: { "linie_id[]": [String(LG), String(LF3)], "cant[]": cant, "paleti_nr[]": nrP, "paleti_pe[]": peP } });
  r = await trimiteVeche(["", ""], ["", ""], ["", ""]);
  bine("nimic scris: nu se trimite nimic, și spune ce e de făcut", /^Nu s-a trimis nimic în depozit\. Scrie cantitatea și prezentarea la rândurile care lipsesc din depozit\.$/.test(parametri(r).eroare_receptie || "") && !receptiiCf(O3).length, unde(r));
  pag = await cer("get", `/procurement/comenzi/${O3}`, DEP, { query: parametri(r) });
  bine("…iar pagina se întoarce cu caseta deschisă", pag.corp.includes(CASETA_VECHE + " open>"), (pag.corp.match(/<details id="in-depozit"[^>]*>/) || ["lipsește"])[0]);
  r = await trimiteVeche(["700", ""], ["1", ""], ["700", ""], AGENT);
  bine("agentul nu trimite nici de aici", unde(r) === `/procurement/comenzi/${O3}` && !receptiiCf(O3).length, unde(r));
  r = await trimiteVeche(["700", ""], ["2", ""], ["350", ""]);
  const rc3 = receptiiCf(O3);
  egal("doar granula, care lipsea: o recepție în depozit pe ziua recepției comenzii, cu rândul, prețul și prezentarea ei", rc3.map((x) => [x.stare, x.data, liniiRec(x.id).map((l) => [Number(l.produs_id), Number(l.cantitate_primita), Number(l.pret_unitar), Number(l.paleti_nr), Number(l.paleti_pe), Number(l.comanda_furnizor_linie_id)])]),
    [["finalizata", "2026-11-10", [[P3, 700, 4, 2, 350, LG]]]]);
  egal("…iar marfa apare în „Stoc la zi”, încă de pus pe raft", (await SPm.citeste({ vedeTot: true })).filter((x) => Number(x.produs_id) === P3).map((x) => [x.stoc, x.dePus, x.um]), [[700, 700, "kg"]]);
  pag = await cer("get", `/procurement/comenzi/${O3}`, DEP);
  const sv2 = bucata(pag.corp, "in-depozit", "Istoric — cine a modificat");
  bine("banda rămâne în caseta închisă, tot fără nimic propus; granula nu mai e de trimis", pag.corp.includes(CASETA_VECHE + ">") && sv2.includes(`value="${LF3}"`) && !sv2.includes(`value="${LG}"`) && sv2.includes('value="" placeholder="cel mult 60"') && !/name="cant\[\]"[^>]*value="[^"]/.test(sv2), (sv2.match(/name="cant\[\]"[^>]*>/g) || []).join(" "));
  r = await trimiteVeche(["700", "61"], ["2", "1"], ["350", "61"]);
  bine("granula a doua oară și banda peste ce s-a primit: nu", /au rămas de trimis doar 60 buc/.test(parametri(r).eroare_receptie || "") && receptiiCf(O3).length === 1, parametri(r).eroare_receptie);
  pag = await cer("get", `/procurement/comenzi/${O3}`, AGENT);
  bine("agentul nu vede caseta nici aici", !pag.corp.includes('id="in-depozit"'));
  // Ce e acum în CT-Park se caută după produs, iar la rândul scris liber după denumire.
  const O5 = comanda("CF-5", { status: "primita", data: "2026-11-05", dataReceptie: "2026-11-11" });
  linieCf(O5, P3, `${PREFIX} Marfa scrisa cu alt nume`, 10, "kg", 4, 10);
  linieCf(O5, null, `${PREFIX} Banda Fragil 48x60`, 5, "buc", 3, 5);
  pag = await cer("get", `/procurement/comenzi/${O5}`, DEP);
  const sv5 = bucata(pag.corp, "in-depozit", "Istoric — cine a modificat");
  bine("rândul legat de produs își găsește marfa după produs, oricum ar fi scris — granula trimisă adineauri, încă de pus pe raft, fără paleți", new RegExp(`<strong>În CT-Park acum</strong>, cu marfă asemănătoare: 700 kg · ${PREFIX} Granula \\(TRP-3\\), din care 700 încă de pus pe raft, ultima intrare \\d\\d\\.\\d\\d\\.\\d{4}\\.`).test(sv5), (sv5.match(/În CT-Park[\s\S]{0,260}/) || ["lipsește"])[0]);
  q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-GRAN', ${P3}, 25, 25, 'kg', '2026-11-12')`);
  const lista5 = (((await cer("get", `/procurement/comenzi/${O5}`, DEP)).corp.match(/<details data-intrate[\s\S]*?<\/details>/) || [""])[0].match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []).slice(1).map((t) => [/data-de-vazut/.test(t), ...[...t.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim())]);
  egal("în lista zilelor recepției, paletul cu produsul rândului e de văzut chiar dacă rândul e scris cu alt nume",
    lista5.filter((x) => x[1].startsWith(`${PREFIX} Granula`)), [[true, `${PREFIX} Granula (TRP-3)`, "1", "25 kg", "12.11.2026", "—", `seamănă cu „${PREFIX} Marfa scrisa cu alt nume”`]]);
  q(`DELETE FROM ct_paleti WHERE cod = '${PREFIX}-PAL-GRAN'`);
  bine("rândul scris liber o găsește după denumire: banda de pe paleți și cea încă de pus pe raft", new RegExp(`700 buc · ${PREFIX} Banda Fragil \\(TRP-2\\), pe 3 paleți, din care 500 încă de pus pe raft, ultima intrare \\d\\d\\.\\d\\d\\.\\d{4}\\.`).test(sv5), (sv5.match(/În CT-Park acum[\s\S]{0,300}/g) || ["lipsește"]).join(" || "));
  pag = await cer("get", `/procurement/comenzi/${O3}`, DEP, { query: { depozit: "1" } });
  bine("o legătură cu ?depozit=1 deschide caseta", pag.corp.includes(CASETA_VECHE + " open>"));
  const O4 = comanda("CF-4", { status: "primita", data: "2026-11-12", dataReceptie: "2026-11-14" });
  const LD = linieCf(O4, P3, `${PREFIX} Granula`, 90, "kg", 4, 90);
  // Un rând făcut din numere și un palet cu marfa lui sub alt nume, intrat în ziua recepției:
  // la comanda nouă potrivirea rămâne cea strânsă (marfa ei sigur n-a intrat de mână).
  linieCf(O4, null, `${PREFIX} TUB SP 470 50/62 350 gr`, 50, "buc", 1, 50);
  q(`INSERT INTO ct_paleti (cod, produs_text, cantitate, cantitate_intrare, um, data_intrare) VALUES ('${PREFIX}-PAL-TUB3', '${PREFIX} SP 470 50/63 350 gr', 50, 50, 'buc', '2026-11-14')`);
  pag = await cer("get", `/procurement/comenzi/${O4}`, DEP);
  bine("la comanda de după 13.11 potrivirea rămâne cea strânsă: paletul scris altfel nu apare ca „poate deja pe raft”", !bucata(pag.corp, "in-depozit", "Istoric").includes(`${PREFIX}-PAL-TUB3`) && !bucata(pag.corp, "in-depozit", "Istoric").includes("Poate e deja pe raft"), (bucata(pag.corp, "in-depozit", "Istoric").match(/Poate e deja pe raft[\s\S]{0,200}/) || [""])[0]);
  bine("comanda recepționată de pe 13.11 încoace rămâne cum era: caseta de atenționare, cu restul propus și fără „ce e acum în CT-Park”", pag.corp.includes('<h2 style="margin-top:28px" id="in-depozit">Trimite în depozit</h2>') && !pag.corp.includes('data-in-depozit="veche"') && bucata(pag.corp, "in-depozit", "Istoric").includes(`value="${LD}"`) && bucata(pag.corp, "in-depozit", "Istoric").includes('autocomplete="off" value="90" style="width:110px"') && !bucata(pag.corp, "in-depozit", "Istoric").includes("În CT-Park") && !pag.corp.includes("data-intrate"), (bucata(pag.corp, "in-depozit", "Istoric").match(/name="cant\[\]"[^>]*>/g) || ["lipsește"]).join(" "));

  // ------------------------------------------------------------------------
  console.log("\n9. Recepția din depozit");
  const RF = Number(await REC.creeaza({ sursa: "furnizor", partener_id: FURNIZOR, numar: `${PREFIX}-REC-F`, document_extern: "AVIZ 7" }, [{ produs_id: P2, cantitate: 100, um: "buc" }, { produs_id: P2, cantitate: 10, um: "buc" }]));
  const [lf, lf0] = liniiRec(RF).map((x) => Number(x.id));
  pag = await cer("get", `/depozit/receptie/${RF}`, DEP);
  bine("pe pagină, sub „Primit”: paleți × pe palet, cu explicația", pag.corp.includes(`<input form="lin-${lf}" name="paleti_nr"`) && pag.corp.includes(`<input form="lin-${lf}" name="paleti_pe"`) && /La marfa de la furnizor e obligatorie/.test(pag.corp));
  r = await cer("post", `/depozit/receptie/${RF}/linie/${lf}`, DEP, { body: { cantitate_primita: "100", conditie: "bun" } });
  bine("marfa bună de la furnizor fără prezentare: nu trece", /Scrie și prezentarea/.test(parametri(r).eroare || "") && unul(`SELECT stare FROM receptii_linii WHERE id = ${lf}`) === "de_primit", unde(r));
  r = await cer("post", `/depozit/receptie/${RF}/linie/${lf}`, DEP, { body: { cantitate_primita: "100", conditie: "bun", paleti_nr: "1", paleti_pe: "60" } });
  bine("…nici cu una care nu încape", /^Prezentarea: Pe un palet a câte 60 încap 60/.test(parametri(r).eroare || "") && unul(`SELECT stare FROM receptii_linii WHERE id = ${lf}`) === "de_primit", parametri(r).eroare);
  r = await cer("post", `/depozit/receptie/${RF}/linie/${lf}`, DEP, { body: { cantitate_primita: "100", conditie: "bun", paleti_nr: "2", paleti_pe: "60" } });
  egal("cu ea, rândul se salvează cu prezentarea", q(`SELECT stare, cantitate_primita, paleti_nr, paleti_pe FROM receptii_linii WHERE id = ${lf}`).map((x) => [x.stare, Number(x.cantitate_primita), Number(x.paleti_nr), Number(x.paleti_pe)]), [["primita", 100, 2, 60]]);
  r = await cer("post", `/depozit/receptie/${RF}/linie/${lf0}`, DEP, { body: { cantitate_primita: "0", motiv: "n-a venit" } });
  egal("ce n-a venit (0) n-are nevoie de prezentare", [unul(`SELECT stare FROM receptii_linii WHERE id = ${lf0}`), unul(`SELECT paleti_nr FROM receptii_linii WHERE id = ${lf0}`)], ["respinsa", null]);
  // Prețul de intrare e obligatoriu la recepția de la furnizor (Vali, 15.12.2026; lib/pret-intrare.js).
  pag = await cer("get", `/depozit/receptie/${RF}`, DEP);
  bine("rândul are căsuța de preț", pag.corp.includes(`<input form="lin-${lf}" name="pret_unitar"`));
  r = await cer("post", `/depozit/receptie/${RF}/linie/${lf}`, DEP, { body: { cantitate_primita: "100", conditie: "bun", paleti_nr: "2", paleti_pe: "60", pret_unitar: "1,25" } });
  egal("prețul scris pe rând se ține minte, cu cine l-a scris", q(`SELECT pret_unitar, pret_din, pret_acceptat_de FROM receptii_linii WHERE id = ${lf}`).map((x) => [Number(x.pret_unitar), x.pret_din, x.pret_acceptat_de]), [[1.25, "manual", DEP.nume]]);
  r = await cer("post", `/depozit/receptie/${RF}/finalizeaza`, DEP);
  pag = await cer("get", `/depozit/receptie/${RF}`, DEP);
  bine("după finalizare se vede „2 paleți: 1 × 60 + 40 buc”, sub „Primit”…", pag.corp.includes('<strong>100</strong><div class="mic">2 paleți: 1 × 60 + 40 buc</div>'), (pag.corp.match(/<strong>100<\/strong>[^\n]{0,80}/) || ["lipsește"])[0]);
  bine("…și la „A venit”, în CT-Park", pag.corp.includes('100 buc<div class="mic">2 paleți: 1 × 60 + 40 buc</div>'), (pag.corp.match(/100 buc<div[^\n]{0,80}/) || ["lipsește"])[0]);
  bine("…iar „Paleți și etichete” vine completat din ea", pag.corp.includes(`name="paleti_${lf}" value="60 + 40"`), (pag.corp.match(new RegExp(`name="paleti_${lf}"[^>]*`)) || ["lipsește"])[0]);
  const RP = Number(await REC.creeaza({ sursa: "productie", numar: `${PREFIX}-REC-P` }, [{ produs_id: P1, cantitate: 50, um: "kg" }]));
  const lp = Number(liniiRec(RP)[0].id);
  r = await cer("post", `/depozit/receptie/${RP}/linie/${lp}`, DEP, { body: { cantitate_primita: "50" } });
  egal("la producție nu e obligatorie", unul(`SELECT stare FROM receptii_linii WHERE id = ${lp}`), "primita");
  r = await cer("post", `/depozit/receptie/${RP}/linie/${lp}`, DEP, { body: { cantitate_primita: "50", paleti_nr: "2", paleti_pe: "25" } });
  egal("…dar se poate scrie, și atunci propune paleții în listă", [Number(unul(`SELECT paleti_nr FROM receptii_linii WHERE id = ${lp}`)), ((await GPM.deAlocat()).find((x) => x.id === lp) || {}).paleti_propusi], [2, "2 x 25"]);
  const RP2 = Number(await REC.creeaza({ sursa: "productie", numar: `${PREFIX}-REC-P2` }, [{ produs_id: P4, cantitate: 30, um: "buc" }]));
  const lp2 = Number(liniiRec(RP2)[0].id);
  sec = sectiunea((await cer("get", "/stocuri/ct-park/intrare", DEP)).corp);
  bine("marfa din producție fără preț nu primește căsuța de preț (intră și fără)", randul(sec, lp2).includes(`/gata/receptie/${lp2}/paleti`) && !randul(sec, lp2).includes('name="pret"'), randul(sec, lp2).slice(0, 300));

  // ------------------------------------------------------------------------
  console.log("\nComanda în valută fără curs pus de noi: BNR-ul zilei ei, scris pe rând");
  // O zi veche, cu un singur curs în tabel: cel pus aici.
  q(`INSERT INTO cursuri_bnr (data, moneda, valoare, luat_la) VALUES ('1999-02-01', 'USD', 2.75, '${PREFIX}-test')`);
  const O9 = comanda("CF-9", { moneda: "USD", data: "1999-02-03" });
  const LX = linieCf(O9, P3, `${PREFIX} Granula`, 100, "kg", 3, 0);
  r = await cer("post", `/procurement/comenzi/${O9}/receptie`, DEP, { body: { "linie_id[]": [String(LX)], "primit[]": ["100"], "paleti_nr[]": ["1"], "paleti_pe[]": ["100"], document_furnizor: "FACT TEST 1", data_receptie: "2026-11-13" } });
  const rec9 = receptiiCf(O9);
  egal("prețul intră în lei la BNR-ul din ziua comenzii (3 USD × 2,75), iar rândul spune de unde e cursul", q(`SELECT id, pret_unitar, pret_nota FROM receptii_linii WHERE receptie_id = ${rec9.length ? rec9[0].id : 0}`).map((x) => [Number(x.pret_unitar), x.pret_nota]), [[8.25, `3 USD × 2,7500 (BNR din ziua comenzii ${PREFIX}-CF-9)`]]);

  // ------------------------------------------------------------------------
  console.log("\nCăutarea din „Stoc la zi” și din lista de paleți: semnele din jurul cuvintelor nu contează");
  egal("cuvintele unei căutări: fără paranteze, ghilimele și punctuație în jur; „0,5”, „50/62”, „100%”, „tip_a” rămân întregi",
    [SPm.cuvinte("BANDA ADEZIVA FRAGIL 48X60M (Fragil Optim)"), SPm.cuvinte("Folie 0,5 m · 50/62, CF-2026-0015. „Țeavă” 100% tip_a [x] — !")],
    [["banda", "adeziva", "fragil", "48x60m", "fragil", "optim"], ["folie", "0,5", "m", "50/62", "cf-2026-0015", "teava", "100%", "tip_a", "x"]]);
  const randStoc = { denumire: "BANDA ADEZIVA FRAGIL 48X60M", cod: "Fragil Optim", familie: "", categorie: "", tip: "", loturi: [], furnizori: [], rezervari: [], promisPe: [], intrari: [] };
  egal("numele lipit din nomenclator, cu paranteze, găsește produsul scris cu codul separat; altă măsură nu; fără cuvinte se potrivește orice",
    [SPm.sePotriveste(randStoc, "BANDA ADEZIVA FRAGIL 48X60M (Fragil Optim)"), SPm.sePotriveste(randStoc, "fragil 50x60"), SPm.sePotriveste(randStoc, ""), SPm.sePotriveste(randStoc, " ( ) . ")], [true, false, true, true]);
  pag = await cer("get", "/stocuri/ct-park/stoc", DEP, { query: { q: `${PREFIX} Banda Fragil (TRP-2)` } });
  bine("„Stoc la zi”: „TRP Banda Fragil (TRP-2)”, cu codul în paranteze, găsește banda", pag.cod === 200 && pag.corp.includes(`${PREFIX} Banda Fragil`) && !pag.corp.includes("Nimic nu se potrivește cu ce ai ales."), (pag.corp.match(/Nimic nu se potrivește cu[^<]*/) || [""])[0]);
  pag = await cer("get", "/stocuri/ct-park/stoc", DEP, { query: { q: `${PREFIX} Banda Fragil (TRP-3)` } });
  bine("…dar cu alt cod în paranteze, nu", pag.cod === 200 && pag.corp.includes("Nimic nu se potrivește cu ce ai ales."));
  pag = await cer("get", "/stocuri/ct-park/paleti", DEP, { query: { q: `(Fragil) „${PREFIX}”` } });
  bine("lista de paleți: „(Fragil) „TRP”” găsește paleții de bandă", pag.cod === 200 && pag.corp.includes(`${PREFIX}-PAL-MANA`) && pag.corp.includes(`${PREFIX}-PAL-VECHI`) && !pag.corp.includes(`${PREFIX}-PAL-ALTA`), (pag.corp.match(/Niciun palet[^<]*/) || [""])[0]);

  curata();
  console.log(esecuri ? `\n${esecuri} ESEC(URI)` : "\nToate verificările au trecut.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => {
  console.error(e);
  try { curata(); } catch (_) { /* */ }
  process.exit(2);
});
