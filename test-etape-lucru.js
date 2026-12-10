"use strict";
// Lucrul pe etape, pe monitorul halei (Vali, 07.12.2026; lib/etape-lucru.js, modules/etape-lucru.js).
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
for (const m of ["etape-lucru", "productie", "utilaje"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const EL = require(path.join(RAD, "lib", "etape-lucru.js"));
const P1 = { id: 99811, nume: "productie1", rol: "productie" };
const AGENT = { id: 99812, nume: "Eltest Agent", rol: "vanzari" };
const CP = 99831, F1 = 99841, U1 = 99851, U2 = 99852, OM1 = 99861, OM2 = 99862, OM3 = 99863, PROD = 99871, MAT = 99872;
function curata() {
  // Loturile de deșeu făcute la închiderea etapelor (lib/deseu-lot.js).
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE lot LIKE 'D%-${CP}-%')`);
  q(`DELETE FROM ct_paleti WHERE lot LIKE 'D%-${CP}-%'`);
  q(`DELETE FROM etichete_tiparite WHERE lot_id IN (SELECT id FROM etichete_loturi WHERE comanda_productie_id = ${CP})`);
  q(`DELETE FROM etichete_loturi WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM productie_etape_lucru WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM productie_cutii_scanate WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (SELECT id FROM receptii WHERE comanda_productie_id = ${CP})`);
  q(`DELETE FROM receptii WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie_pasi WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie_materii WHERE comanda_productie_id = ${CP}`);
  q(`DELETE FROM comenzi_productie_linii WHERE comanda_id = ${CP}`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP}`);
  q(`DELETE FROM fluxuri_pasi WHERE flux_id = ${F1}`);
  q(`DELETE FROM fluxuri WHERE id = ${F1}`);
  q(`DELETE FROM utilaje WHERE id IN (${U1}, ${U2})`);
  q(`DELETE FROM resurse WHERE id IN (${OM1}, ${OM2}, ${OM3})`);
  q(`DELETE FROM produse WHERE id IN (${PROD}, ${MAT})`);
}
const ture = () => q(`SELECT * FROM productie_etape_lucru WHERE comanda_productie_id = ${CP} ORDER BY id`);
const cp = () => q(`SELECT * FROM comenzi_productie WHERE id = ${CP}`)[0];
const stari = async () => (await EL.citeste(CP)).etape.map((e) => e.stare);
const eOra = (t) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(t || ""));
(async () => {
  curata();
  q(`INSERT INTO produse (id, cod, denumire) VALUES (${PROD}, 'ELT-PF', 'Eltest folie'), (${MAT}, 'ELT-MP', 'Eltest granulă')`);
  q(`INSERT INTO utilaje (id, cod, denumire, activ) VALUES (${U1}, 'ELT-EX', 'Eltest Extruder', 1), (${U2}, 'ELT-SL', 'Eltest Slitter', 1)`);
  q(`INSERT INTO resurse (id, nume, activ) VALUES (${OM1}, 'Eltest Ion', 1), (${OM2}, 'Eltest Maria', 1), (${OM3}, 'Eltest Plecat', 0)`);
  q(`INSERT INTO fluxuri (id, cod, denumire, activ) VALUES (${F1}, 'F-ELTEST', 'Eltest folie debitată', 1)`);
  q(`INSERT INTO fluxuri_pasi (flux_id, pas_nr, utilaj_cod, operatie, tip_pas) VALUES (${F1}, 1, 'ELT-EX', 'Extrudare', 'OBLIGATORIU'), (${F1}, 2, NULL, 'Tratare corona', 'OPTIONAL'), (${F1}, 3, 'ELT-SL', 'Debitare și ambalare', 'OBLIGATORIU')`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, status, produs_id) VALUES (${CP}, 'ELT-CP', 'Eltest folie', '1000', 'buc', 'noua', ${PROD})`);

  console.log("── Trimite în producție ─────────────────────────────────────");
  let r = await cer("get", `/productie/${CP}`, P1);
  bine("fără flux: butonul e oprit și spune ce lipsește", r.cod === 200 && r.corp.includes('data-etape-lucru="netrimisa"') && r.corp.includes("data-trimite-oprit") && r.corp.includes("fluxul de producție") && !r.corp.includes("data-trimite>"), r.cod);
  r = await cer("post", `/productie/${CP}/trimite-in-productie`, P1);
  bine("nu pleacă fără flux", /eroare_etape=/.test(unde(r)) && !cp().trimisa_productie_la, unde(r));
  q(`UPDATE comenzi_productie SET flux_id = ${F1} WHERE id = ${CP}`);
  let lipsa = await EL.ceLipseste(await EL.citeste(CP));
  bine("cu flux: lipsesc utilajele etapelor obligatorii (nu și al celei opționale) și materia primă", lipsa.length === 2 && /etapa 1/.test(lipsa[0]) && /etapa 3/.test(lipsa[0]) && !/etapa 2/.test(lipsa[0]) && /materia/.test(lipsa[1]), JSON.stringify(lipsa));
  q(`INSERT INTO comenzi_productie_pasi (comanda_productie_id, pas_nr, utilaj_id) VALUES (${CP}, 1, ${U1}), (${CP}, 3, ${U2})`);
  q(`UPDATE comenzi_productie SET materie_produs_id = ${MAT} WHERE id = ${CP}`);
  q(`INSERT INTO comenzi_productie_materii (comanda_productie_id, text) VALUES (${CP}, 'Eltest colorant')`);
  egal("cu toate alese nu mai lipsește nimic", await EL.ceLipseste(await EL.citeste(CP)), []);
  r = await cer("get", `/productie/${CP}`, P1);
  bine("butonul „Trimite în producție” e activ", r.corp.includes("data-trimite>") && !r.corp.includes("data-trimite-oprit"), "");
  r = await cer("post", `/productie/${CP}/trimite-in-productie`, AGENT);
  bine("agentul nu poate trimite", /eroare_etape=/.test(unde(r)) && !cp().trimisa_productie_la, unde(r));
  bine("înainte de trimitere, etapa nu se poate prelua", (await EL.preia(CP, 1, [OM1], P1)).ok === false);
  r = await cer("post", `/productie/${CP}/trimite-in-productie`, P1);
  bine("producția o trimite: se ține minte ora și cine, comanda trece „în producție”", /ok_etape=/.test(unde(r)) && eOra(cp().trimisa_productie_la) && cp().trimisa_productie_de === "productie1" && cp().status === "in_productie" && Boolean(cp().start_productie), JSON.stringify(cp()));
  egal("etapele: prima așteaptă, la celelalte nu s-a ajuns", await stari(), ["asteapta", "neajunsa", "neajunsa"]);
  r = await cer("get", `/productie/${CP}`, P1);
  bine("pagina comenzii arată banda de etape", r.corp.includes('data-etape-lucru="trimisa"') && r.corp.includes(`data-et-banda="${CP}"`), "");

  console.log("── Monitorul ────────────────────────────────────────────────");
  r = await cer("get", "/productie/etape", P1);
  bine("comanda apare pe monitor, cu trei etape colorate și legenda", r.cod === 200 && r.corp.includes(`data-et-comanda="${CP}"`) && (r.corp.split(`data-et-comanda="${CP}"`)[1].split("data-et-comanda=")[0].match(/data-et-pas="/g) || []).length === 3 && r.corp.includes("data-et-legenda") && r.corp.includes("et-albastru et-acum"), r.cod);
  r = await cer("get", `/productie/etape/${CP}/3`, P1);
  bine("etapa 3: încă nu s-a ajuns la ea, fără buton de preluare", r.corp.includes('data-et-stare="neajunsa"') && r.corp.includes("Extrudare") && !r.corp.includes("data-et-preia"), "");
  r = await cer("post", `/productie/etape/${CP}/3/preia`, P1, { body: { operator: String(OM1) } });
  bine("etapa 3 nu se poate prelua înaintea primei", /eroare=/.test(unde(r)) && ture().length === 0, unde(r));
  r = await cer("get", `/productie/etape/${CP}/1`, P1);
  bine("etapa 1: numele lucrătorilor activi, de atins; cel inactiv lipsește", r.corp.includes("data-et-preia") && r.corp.includes("Eltest Ion") && r.corp.includes("Eltest Maria") && !r.corp.includes("Eltest Plecat") && !r.corp.includes("data-et-sare"), "");
  r = await cer("post", `/productie/etape/${CP}/1/preia`, P1, { body: {} });
  bine("fără nume ales nu se preia", /eroare=/.test(unde(r)) && ture().length === 0, unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/preia`, AGENT, { body: { operator: String(OM1) } });
  bine("un agent nu preia etape", /eroare=/.test(unde(r)) && ture().length === 0, unde(r));

  console.log("── Preluare, închidere parțială, schimbul doi ───────────────");
  r = await cer("post", `/productie/etape/${CP}/1/preia`, P1, { body: { operator: [String(OM1), String(OM2), String(OM3)] } });
  let t = ture();
  bine("doi lucrători preiau etapa 1: se țin minte numele și ora preluării", /ok=/.test(unde(r)) && t.length === 1 && t[0].operatori === "Eltest Ion, Eltest Maria" && eOra(t[0].preluat_la) && !t[0].inchis_la && Number(t[0].utilaj_id) === U1 && t[0].preluat_cont === "productie1", JSON.stringify(t[0]));
  egal("etapa 1 e în lucru", await stari(), ["in_lucru", "neajunsa", "neajunsa"]);
  bine("a doua preluare a aceleiași etape e refuzată", (await EL.preia(CP, 1, [OM2], P1)).ok === false && ture().length === 1);
  r = await cer("get", `/productie/etape/${CP}/1`, P1);
  bine("pagina etapei în lucru are formularul de închidere: normal / cu evenimente, total / parțial, materiile comenzii", r.corp.includes("data-et-inchide") && r.corp.includes('value="evenimente"') && r.corp.includes('value="schimb_tura"') && r.corp.includes('value="lipsa_materie"') && r.corp.includes("Eltest granulă") && r.corp.includes("Eltest colorant") && !r.corp.includes('name="cutii"'), "");
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "normal", cantitate: "abc", inchidere: "totala" } });
  bine("cantitate care nu e număr: refuzat", /eroare=/.test(unde(r)) && !ture()[0].inchis_la, unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "normal", cantitate: "400", inchidere: "partiala" } });
  bine("parțial fără motiv: refuzat", /eroare=/.test(unde(r)) && !ture()[0].inchis_la, unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "normal", cantitate: "400", inchidere: "partiala", motiv_partial: "lipsa_materie" } });
  bine("lipsă materie fără materia aleasă: refuzat", /eroare=/.test(unde(r)) && !ture()[0].inchis_la, unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "normal", cantitate: "400,5", inchidere: "partiala", motiv_partial: "schimb_tura" } });
  t = ture();
  bine("închisă parțial la schimbul de tură: cantitatea, motivul și ora închiderii", unde(r).startsWith("/productie/etape#c") && eOra(t[0].inchis_la) && Number(t[0].cantitate_rezultata) === 400.5 && t[0].inchidere === "partiala" && t[0].motiv_partial === "schimb_tura" && t[0].fel === "normal", JSON.stringify(t[0]));
  egal("etapa 1 e parțială, a doua tot nu se poate prelua", await stari(), ["partiala", "neajunsa", "neajunsa"]);
  bine("etapa 2 nu se poate prelua cât prima e doar parțială", (await EL.preia(CP, 2, [OM1], P1)).ok === false);
  r = await cer("get", `/productie/etape/${CP}/1`, P1);
  bine("pagina spune că e închisă parțial și o poate prelua altcineva", r.corp.includes("închisă parțial") && r.corp.includes("schimb de tură") && r.corp.includes("data-et-preia") && r.corp.includes("data-et-istoric"), "");
  r = await cer("post", `/productie/etape/${CP}/1/preia`, P1, { body: { operator: String(OM2) } });
  bine("schimbul doi o preia: tură nouă", ture().length === 2 && ture()[1].operatori === "Eltest Maria", unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "normal", cantitate: "100", inchidere: "partiala", motiv_partial: "lipsa_materie", materie_lipsa: "p" } });
  bine("închisă parțial cu lipsă de materie: se ține minte care (din materiile comenzii)", ture()[1].motiv_partial === "lipsa_materie" && ture()[1].materie_lipsa === "Eltest granulă", JSON.stringify(ture()[1]));
  r = await cer("get", "/productie/etape", P1);
  bine("monitorul arată etapa galbenă, cu materia care lipsește", r.corp.includes("et-galben") && r.corp.includes("lipsă materie primă: Eltest granulă"), "");
  await EL.preia(CP, 1, [OM1], P1);
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "evenimente", cantitate_intrata: "600", cantitate_rezultata: "480", cantitate_deseu: "20", inchidere: "totala" } });
  bine("deșeu fără motiv: refuzat", /eroare=/.test(unde(r)) && !ture()[2].inchis_la, unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "evenimente", cantitate_intrata: "600", cantitate_rezultata: "480", cantitate_deseu: "20", motiv_deseu: "ruptură de folie la pornire", inchidere: "totala" } });
  bine("deșeu fără preț: refuzat", /eroare=/.test(unde(r)) && /pre%C8%9Bul%20de%C8%99eului/i.test(unde(r)) && !ture()[2].inchis_la, unde(r));
  r = await cer("post", `/productie/etape/${CP}/1/inchide`, P1, { body: { fel: "evenimente", cantitate_intrata: "600", cantitate_rezultata: "480", cantitate_deseu: "20", motiv_deseu: "ruptură de folie la pornire", deseu_pret: "1,5", deseu_um: "kg", inchidere: "totala" } });
  t = ture()[2];
  {
    const dl = q(`SELECT p.cod, p.lot, p.cantitate, p.um, p.pret_unitar, p.categorie, p.data_iesire, t.deseu_pret FROM productie_etape_lucru t JOIN ct_paleti p ON p.id = t.deseu_palet_id WHERE t.id = ${t.id}`)[0];
    bine("deșeul a intrat în depozit ca lot: 20 kg la 1,5 lei, materie primă, cu lot D…-comanda-etapa-tura și cod de palet", dl && Number(dl.cantitate) === 20 && dl.um === "kg" && Number(dl.pret_unitar) === 1.5 && dl.categorie === "materie primă" && new RegExp(`^D\\d{6}-${CP}-1-${t.id}$`).test(dl.lot) && /^CT\d{6}-\d+$/.test(dl.cod) && dl.data_iesire === null, JSON.stringify(dl || null));
    const dv = await require(path.join(RAD, "lib", "deseu-lot.js")).valoare(CP);
    egal("valoarea deșeului recuperat pe comandă: 30 lei", dv.total, 30);
  }
  bine("închisă total, cu evenimente: intrat, rezultat, deșeu și motivul lui", t.inchidere === "totala" && Number(t.cantitate_intrata) === 600 && Number(t.cantitate_rezultata) === 480 && Number(t.cantitate_deseu) === 20 && t.motiv_deseu === "ruptură de folie la pornire" && t.fel === "evenimente", JSON.stringify(t));
  let s = await EL.citeste(CP);
  bine("etapa 1 e finalizată: totalul făcut adună turele (400,5 + 100 + 480), deșeul 20", s.etape[0].stare === "finalizata" && s.etape[0].rezultat === 980.5 && s.etape[0].deseu === 20, JSON.stringify([s.etape[0].rezultat, s.etape[0].deseu]));
  egal("acum așteaptă etapa 2", await stari(), ["finalizata", "asteapta", "neajunsa"]);
  bine("etapa finalizată nu se mai preia", (await EL.preia(CP, 1, [OM1], P1)).ok === false);
  bine("fluxul nu se mai schimbă după ce s-a lucrat", (await require(path.join(RAD, "lib", "flux-etape.js")).seteazaFlux(CP, F1 + 1, P1)).ok === false);

  console.log("── Etapa opțională, ultima etapă, etichete ──────────────────");
  r = await cer("get", `/productie/etape/${CP}/2`, P1);
  bine("etapa opțională are și „sari peste ea”", r.corp.includes("data-et-sare") && r.corp.includes("data-et-preia"), "");
  bine("o etapă obligatorie nu se poate sări", (await EL.sare(CP, 3, P1)).ok === false);
  r = await cer("post", `/productie/etape/${CP}/2/sare`, P1);
  egal("sărită: se poate prelua ultima", await stari(), ["finalizata", "sarita", "asteapta"]);
  bine("comanda încă nu e finalizată", !cp().finalizata_etape_la);
  await cer("post", `/productie/etape/${CP}/3/preia`, P1, { body: { operator: String(OM1) } });
  r = await cer("get", `/productie/etape/${CP}/3`, P1);
  bine("la ultima etapă se cere și numărul de cutii", r.corp.includes('name="cutii"'), "");
  r = await cer("post", `/productie/etape/${CP}/3/inchide`, P1, { body: { fel: "normal", cantitate: "960", inchidere: "totala", cutii: "2,5" } });
  bine("cutii care nu sunt număr întreg: refuzat", /eroare=/.test(unde(r)) && !cp().finalizata_etape_la, unde(r));
  r = await cer("post", `/productie/etape/${CP}/3/inchide`, P1, { body: { fel: "normal", cantitate: "960", inchidere: "totala", cutii: "12" } });
  bine("ultima etapă închisă: se ține minte ora de finalizare a comenzii și cutiile; rămâne pe pagină, la etichete", /#etichete$/.test(unde(r)) && /Comanda%20e%20finalizat/.test(unde(r)) && eOra(cp().finalizata_etape_la) && Number(cp().cutii_rezultate) === 12, unde(r) + " " + JSON.stringify(cp().finalizata_etape_la));
  bine("starea comenzii nu e schimbată singură în „finalizată” (asta rămâne la om, cu trimiterea în depozit)", cp().status === "in_productie", cp().status);
  r = await cer("get", `/productie/etape/${CP}/3`, P1);
  bine("fără lot de etichete: buton către eticheta comenzii, cu 12 bucăți", r.corp.includes("data-et-etichete") && r.corp.includes(`/productie/etichete/noua?productie=${CP}&amp;cate=12`), "");
  q(`INSERT INTO etichete_loturi (lot, produs_id, comanda_productie_id, format, campuri, continut, tiparite, creat_de, creat_la) VALUES ('ELT-LOT-1', ${PROD}, ${CP}, '100x150', '[]', '{}', 5, 'test', '2026-12-07 10:00:00')`);
  const lot = unul(`SELECT id FROM etichete_loturi WHERE comanda_productie_id = ${CP}`);
  r = await cer("get", `/productie/etape/${CP}/3`, P1);
  bine("cu 5 etichete deja tipărite: un buton tipărește restul de 7, plus „retipărește”", r.corp.includes('data-et-tipar="rest"') && r.corp.includes(`action="/productie/etichete/${lot}/tipareste"`) && r.corp.includes('name="cate" value="7"') && r.corp.includes("cutiile 6–12") && r.corp.includes("data-et-retipar"), "");
  q(`UPDATE etichete_loturi SET tiparite = 12 WHERE id = ${lot}`);
  r = await cer("get", `/productie/etape/${CP}/3`, P1);
  bine("toate tipărite: fără buton de rest, dar se poate reveni la retipărit", !r.corp.includes('data-et-tipar="rest"') && r.corp.includes("etichete tipărite") && r.corp.includes(`href="/productie/etichete/${lot}"`), "");
  r = await cer("post", `/productie/etape/${CP}/cutii`, P1, { body: { cutii: "14" } });
  bine("numărul de cutii se poate corecta după închidere", Number(cp().cutii_rezultate) === 14 && /#etichete$/.test(unde(r)), unde(r));
  r = await cer("get", "/productie/etape", P1);
  bine("monitorul arată comanda finalizată, toată verde, cu legătura la etichete", r.corp.includes(`data-et-comanda="${CP}"`) && r.corp.includes("comanda finalizată") && r.corp.includes(`/productie/etape/${CP}/3#etichete`), "");
  r = await cer("get", `/productie/${CP}`, P1);
  bine("pagina comenzii arată istoricul: cine, când a preluat, când a închis", r.corp.includes("data-et-istoric") && r.corp.includes("toate etapele finalizate") && r.corp.includes("Eltest Maria") && r.corp.includes("ruptură de folie la pornire"), "");

  console.log("── Spre depozit, cutie cu cutie ─────────────────────────────");
  r = await cer("get", `/productie/etape/${CP}/3`, P1);
  bine("de la etichete se ajunge la „Scoate spre depozit”", r.corp.includes(`href="/productie/etape/${CP}/depozit"`), "");
  r = await cer("get", `/productie/etape/${CP}/depozit`, P1);
  bine("pagina de scanare: câmpul de scanat, zero cutii, fără buton de trimis", r.cod === 200 && r.corp.includes("data-et-scaneaza") && r.corp.includes('data-et-numar="0"') && !r.corp.includes("data-et-trimite"), r.cod);
  r = await cer("post", `/productie/etape/${CP}/depozit/scaneaza`, P1, { body: { cod: "ALT-COD-123" } });
  bine("un cod care nu e pe etichetele comenzii e refuzat", /eroare=/.test(unde(r)) && q(`SELECT id FROM productie_cutii_scanate WHERE comanda_productie_id = ${CP}`).length === 0, unde(r));
  await cer("post", `/productie/etape/${CP}/depozit/scaneaza`, P1, { body: { cod: "elt-pf" } });
  await cer("post", `/productie/etape/${CP}/depozit/scaneaza`, P1, { body: { cod: "ELT-LOT-1" } });
  r = await cer("post", `/productie/etape/${CP}/depozit/scaneaza`, P1, { body: { cod: "ELT-PF\r" } });
  const sc = () => q(`SELECT * FROM productie_cutii_scanate WHERE comanda_productie_id = ${CP} ORDER BY id`);
  bine("codul produsului și codul lotului numără câte o cutie, cu ora scanării", sc().length === 3 && sc().every((x) => eOra(x.scanat_la) && !x.receptie_id) && !/eroare=/.test(unde(r)), JSON.stringify(sc().map((x) => x.cod)));
  r = await cer("post", `/productie/etape/${CP}/depozit/sterge`, P1);
  bine("„Șterge ultima scanare” scoate una", sc().length === 2, unde(r));
  r = await cer("get", `/productie/etape/${CP}/depozit`, P1);
  bine("pagina arată 2 cutii de trimis și cere câte bucăți sunt într-o cutie", r.corp.includes('data-et-numar="2"') && r.corp.includes("data-et-trimite") && r.corp.includes('name="pe_cutie_0"'), "");
  r = await cer("post", `/productie/etape/${CP}/depozit/trimite`, P1, { body: {} });
  bine("fără „câte într-o cutie” nu pleacă", /eroare=/.test(unde(r)) && sc().every((x) => !x.receptie_id), unde(r));
  r = await cer("post", `/productie/etape/${CP}/depozit/trimite`, P1, { body: { pe_cutie_0: "80" } });
  const rec = q(`SELECT r.id, r.sursa, r.partiala, l.cantitate_asteptata AS cantitate, l.lot FROM receptii r JOIN receptii_linii l ON l.receptie_id = r.id WHERE r.comanda_productie_id = ${CP}`);
  bine("cele 2 cutii pleacă pe o recepție din producție, cu 2 × 80 = 160; scanările rămân legate de ea", /ok=/.test(unde(r)) && rec.length === 1 && rec[0].sursa === "productie" && Number(rec[0].cantitate) === 160 && sc().every((x) => Number(x.receptie_id) === Number(rec[0].id) && eOra(x.trimis_la)), unde(r) + " " + JSON.stringify(rec));
  r = await cer("get", `/productie/etape/${CP}/depozit`, P1);
  bine("după trimitere: zero de trimis, 2 plecate deja", r.corp.includes('data-et-numar="0"') && r.corp.includes("Plecate deja în depozit: <strong>2</strong>"), "");
  r = await cer("post", `/productie/etape/${CP}/depozit/scaneaza`, AGENT, { body: { cod: "ELT-PF" } });
  bine("un agent nu scanează cutii", /eroare=/.test(unde(r)) && sc().length === 2, unde(r));

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nToate verificările au trecut.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); try { curata(); } catch (_) {} process.exit(1); });
