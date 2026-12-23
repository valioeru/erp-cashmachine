"use strict";
// Anunțurile pop-up: agentul află că factura lui a fost validată.
// PostgreSQL real (baza de test de pe 5433), prin rutele adevărate.
//
// CE A CERUT VALI, 02.12.2026: „După validare de către financiar, agentul
// primește un mesaj pop-up cu factura […] a fost validată și este gata."
//
// CE APĂRĂ:
//   • validarea lasă un anunț agentului facturii și celui care a făcut-o —
//     o singură dată fiecăruia, nu și celui care a validat;
//   • anunțul spune care factură, pentru ce client, cine a validat-o, și duce
//     la factură; poartă numărul din SmartBill când factura îl are;
//   • fiecare își vede doar anunțurile lui și doar el le poate marca văzute;
//   • un anunț văzut nu mai apare; unul nevăzut apare la fiecare pagină;
//   • pagina oricărui om autentificat aduce anunțurile; pagina de login, nu;
//   • ce scrie într-un anunț nu ajunge HTML, iar legătura nu poate duce afară;
//   • validarea nu cade dacă anunțul nu se poate scrie.
//
// „Pune tot timpul pop-up-uri după diverse aprobări etc." (Vali, tot 02.12):
//   • comanda: stadiile care sunt vești (gata de livrare, plecată, livrată…),
//     verificarea depozitului, anularea — la agentul ei și la cine a scris-o;
//   • cererea de preț: are preț / refuzată — la agentul ei, fără prețul de
//     achiziție în mesaj;
//   • aprovizionarea și materia primă: la cine a cerut (găsit după nume) și la
//     agentul comenzii;
//   • factura și proforma anulate de altcineva;
//   • peste tot: niciodată la cel care a apăsat butonul.
//
// „Și schimbările de status pe comandă să fie cu pop-up-uri, iar dacă sunt
// prea multe, agentul să dezactiveze pop-up-urile și să vadă o pagină de
// notificări cu toate una sub alta, dată, oră etc., inclusiv istoric; din
// această pagină să bifeze că vrea sau nu și pop-up-uri" (Vali, tot 02.12):
//   • orice status nou pe comandă — pus de mână, pe un produs sau de la sine —
//     ajunge la agentul ei;
//   • cu bifa scoasă, pagina nu mai primește nimic de arătat peste ea, dar
//     numărul de necitite rămâne, iar notificările se adună în pagina lor;
//   • pagina „Notificări" le arată pe toate, cu data și ora României, cele noi
//     însemnate, cu istoricul celor văzute; fiecare o vede doar pe a lui.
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
for (const m of ["facturi", "anunturi", "rfq", "warehouse", "productie", "proforme", "comenzi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

const AN = require(path.join(RAD, "lib", "anunturi.js"));
const R = require(path.join(RAD, "lib", "render.js"));
const AUTH = require(path.join(RAD, "lib", "auth.js"));

const FIN = { id: 98811, nume: "Financiar Test", rol: "financiar" };
const AGENT = { id: 98812, nume: "Gabriela Test", rol: "vanzari" };
const COLEG = { id: 98813, nume: "Coleg Test", rol: "vanzari" };
const P = 98821, K = 98831, PR = 98841;
const DEP = { id: 98814, nume: "Antest Depozit", rol: "depozit" };
const PROD = { id: 98815, nume: "Antest Productie", rol: "productie" };
function curata() {
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 98811 AND 98819`);
  q(`DELETE FROM anunturi_preferinte WHERE utilizator_id BETWEEN 98811 AND 98819`);
  q(`DELETE FROM comenzi_istoric WHERE comanda_id = ${K}`);
  q(`DELETE FROM comenzi_linii WHERE comanda_id = ${K}`);
  q(`DELETE FROM proforme WHERE partener_id = ${P}`);
  q(`DELETE FROM rfq WHERE partener_id = ${P}`);
  q(`DELETE FROM aprovizionari WHERE comanda_id = ${K} OR cerut_de = 'Antest Productie'`);
  q(`DELETE FROM cereri_materie_prima WHERE cerut_de = 'Antest Productie'`);
  q(`DELETE FROM rezervari_stoc WHERE comanda_id = ${K}`);
  q(`DELETE FROM comenzi WHERE id = ${K}`);
  q(`DELETE FROM produse WHERE id IN (${PR}, ${PR + 1})`);
  q(`DELETE FROM miscari_stoc WHERE document_ref LIKE 'Factura ANT %'`);
  q(`DELETE FROM interactiuni WHERE partener_id = ${P}`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = ${P})`);
  q(`DELETE FROM facturi WHERE partener_id = ${P}`);
  q(`DELETE FROM parteneri WHERE id = ${P}`);
  q(`DELETE FROM utilizatori WHERE id BETWEEN 98811 AND 98819`);
}
const ciorna = (agent, creata) => Number(unul(`INSERT INTO facturi (partener_id, directie, serie, status, data_emiterii, agent_id, creata_de, activ) VALUES (${P}, 'vanzare', 'ANT', 'ciorna', '2026-12-02', ${agent || "NULL"}, ${creata || "NULL"}, 1) RETURNING id`));
const anunturi = (u) => q(`SELECT id, titlu, mesaj, legatura, eticheta_legatura, cheie, de_la, vazut_la FROM anunturi_utilizator WHERE utilizator_id = ${u} ORDER BY id`);
const aleMele = async (user) => { const r = await cer("get", "/anunturi/ale-mele", user); return { cod: r.cod, lista: JSON.parse(r.corp).anunturi }; };

(async () => {
  curata();
  q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (98811,'Financiar Test','f.an@test.ro','x','y','financiar'), (98812,'Gabriela Test','g.an@test.ro','x','y','vanzari'), (98813,'Coleg Test','c.an@test.ro','x','y','vanzari'), (98814,'Antest Depozit','d.an@test.ro','x','y','depozit'), (98815,'Antest Productie','p.an@test.ro','x','y','productie'), (98816,'Antest Admin','a.an@test.ro','x','y','admin')`);
  // Oamenii testului nu sunt pe pontaj: altfel, după ora 13, reamintirea de pontaj (lib/pontaj.js) le-ar pune un anunț în plus.
  q("UPDATE utilizatori SET fara_pontaj = 1 WHERE id BETWEEN 98811 AND 98819");
  q(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${P}, 'Antest Client SRL', 'RO988211', 'client')`);

  console.log("── Validarea lasă anunțul ───────────────────────────────────");
  const f1 = ciorna(AGENT.id, AGENT.id);
  let r = await cer("post", `/facturi/${f1}/valideaza`, FIN);
  const nr1 = Number(unul(`SELECT numar FROM facturi WHERE id = ${f1}`));
  egal("factura e validată", [unul(`SELECT status FROM facturi WHERE id = ${f1}`), nr1 > 0, unde(r).startsWith(`/facturi/${f1}?mesaj=`)], ["emisa", true, true]);
  let a = anunturi(AGENT.id);
  egal("agentul ei are un anunț — unul singur, deși e și agentul, și cel care a făcut-o", a.length, 1);
  egal("…care spune care factură, pentru ce client și cine a validat-o, și duce la factură", [a[0].titlu, a[0].mesaj, a[0].legatura, a[0].eticheta_legatura, Number(a[0].de_la), a[0].vazut_la],
    [`Factura ANT ${nr1} a fost validată`, `Factura ANT ${nr1} pentru Antest Client SRL a fost validată de Financiar Test și e gata: o poți deschide, tipări sau descărca. Încă nu are număr din SmartBill; foaia din ERP poartă numărul ANT ${nr1}.`, `/facturi/${f1}`, "Deschide factura", FIN.id, null]);
  egal("cel care a validat nu primește nimic; nici un coleg fără legătură cu factura", [anunturi(FIN.id).length, anunturi(COLEG.id).length], [0, 0]);

  const f2 = ciorna(AGENT.id, COLEG.id);
  q(`UPDATE facturi SET smartbill_sync_la = '2026-12-02 08:00:00', smartbill_serie = 'CSHM', smartbill_numar = '3500' WHERE id = ${f2}`);
  await cer("post", `/facturi/${f2}/valideaza`, FIN);
  egal("factură făcută de un coleg pe clientul agentului: o află amândoi", [anunturi(AGENT.id).length, anunturi(COLEG.id).length], [2, 1]);
  egal("…cu numărul din SmartBill, când factura îl are", anunturi(COLEG.id)[0].mesaj, "Factura CSHM 3500 pentru Antest Client SRL a fost validată de Financiar Test și e gata: o poți deschide, tipări sau descărca.");
  const f3 = ciorna(FIN.id, FIN.id);
  await cer("post", `/facturi/${f3}/valideaza`, FIN);
  egal("factura făcută și validată de același om nu-i lasă anunț lui însuși", anunturi(FIN.id).length, 0);
  egal("același anunț nu se scrie de două ori", [await AN.facturaValidata({ factura: { id: f1, agent_id: AGENT.id, creata_de: AGENT.id }, validator: FIN }), anunturi(AGENT.id).length], [0, 2]);
  egal("un anunț care nu se poate scrie nu aruncă (validarea nu are voie să cadă din cauza lui)", [await AN.facturaValidata({ factura: { id: 0, agent_id: AGENT.id }, validator: FIN }), await AN.facturaValidata({ factura: null, validator: null })], [0, 0]);

  console.log("\n── Agentul îl vede și îl închide ────────────────────────────");
  let m = await aleMele(AGENT);
  egal("pagina agentului primește cele două anunțuri nevăzute, cel mai vechi întâi", [m.cod, m.lista.map((x) => x.legatura), Object.keys(m.lista[0]).sort()], [200, [`/facturi/${f1}`, `/facturi/${f2}`], ["creat_la", "eticheta_legatura", "id", "legatura", "mesaj", "titlu"]]);
  egal("colegul le vede doar pe ale lui; financiarul, niciunul; neautentificat, nimic", [(await aleMele(COLEG)).lista.length, (await aleMele(FIN)).lista.length, (await aleMele(null)).cod], [1, 0, 401]);
  const id1 = m.lista[0].id;
  await cer("post", `/anunturi/${id1}/vazut`, COLEG);
  egal("altcineva nu-i poate marca anunțul ca văzut", (await aleMele(AGENT)).lista.length, 2);
  r = await cer("post", `/anunturi/${id1}/vazut`, AGENT);
  m = await aleMele(AGENT);
  egal("„Am văzut”: anunțul nu mai apare; celălalt rămâne până e văzut și el", [JSON.parse(r.corp).ok, m.lista.map((x) => x.legatura), Boolean(anunturi(AGENT.id)[0].vazut_la)], [true, [`/facturi/${f2}`], true]);
  egal("toți cei autentificați au voie pe rutele de anunțuri, oricare le-ar fi bifele", ["vanzari", "depozit", "productie", "financiar"].map((x) => AUTH.poateAccesa(x, "/anunturi/ale-mele") && AUTH.poateAccesa({ rol: x, sectiuni: "/depozit" }, "/anunturi/5/vazut")), [true, true, true, true]);

  console.log("\n── În pagină ────────────────────────────────────────────────");
  const pag = R.layout({ user: AGENT, title: "Comenzi", active: "/comenzi", body: "<p>x</p>" });
  bine("orice pagină a omului autentificat aduce anunțurile, la încărcare și apoi la 15 secunde", pag.includes('fetch("/anunturi/ale-mele"') && pag.includes("setInterval(intreaba, 15000)") && pag.includes("Am văzut") && pag.includes("anunt-fundal"));
  bine("pagina fără om autentificat nu întreabă nimic", !R.layout({ user: null, title: "x", active: "/", body: "" }).includes("/anunturi/ale-mele"));
  const sc = AN.inPagina();
  bine("textele anunțului se pun ca text, niciodată ca HTML", !/innerHTML|insertAdjacentHTML|document\.write/.test(sc) && (sc.match(/textContent/g) || []).length >= 5);
  // Scriptul din pagină trebuie să fie JavaScript corect.
  let eJs = true; try { new Function(sc.match(/<script>([\s\S]*)<\/script>/)[1]); } catch (e) { eJs = e.message; }
  egal("scriptul din pagină e JavaScript valid", eJs, true);
  egal("legătura unui anunț duce doar înăuntrul ERP-ului", ["/facturi/12", "/comenzi/5?x=1#a", "https://rau.example", "//rau.example", "javascript:alert(1)", '/a"onclick="x', ""].map(AN.legaturaBuna), ["/facturi/12", "/comenzi/5?x=1#a", null, null, null, null, null]);
  const idRau = await AN.pune({ utilizatorId: COLEG.id, titlu: "<b>Atenție</b>", mesaj: "<script>x</script>", legatura: "https://rau.example", cheie: "proba-rau" });
  const rau = (await aleMele(COLEG)).lista.find((x) => x.id === idRau);
  egal("un anunț cu legătură spre afară ajunge la om fără ea; textul rămâne text", [rau.legatura, rau.titlu, rau.mesaj], [null, "<b>Atenție</b>", "<script>x</script>"]);
  egal("anunț fără om sau fără titlu nu se scrie", [await AN.pune({ utilizatorId: 0, titlu: "x" }), await AN.pune({ utilizatorId: COLEG.id, titlu: " " })], [0, 0]);

  console.log("\n── După alte aprobări și hotărâri ───────────────────────────");
  const STADIU = require(path.join(RAD, "lib", "stadiu-comanda.js"));
  const goleste = () => q(`DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 98811 AND 98819`);
  const titluri = (u) => anunturi(u).map((x) => x.titlu);
  goleste();
  q(`INSERT INTO produse (id, denumire) VALUES (${PR}, 'Antest Folie')`);
  q(`INSERT INTO comenzi (id, numar, partener_id, agent_id, creata_de, status, data) VALUES (${K}, 'ANT-1', ${P}, ${AGENT.id}, ${COLEG.id}, 'in_stoc_depozit', '2026-12-02')`);

  let g = await STADIU.gataDeLivrare(K, { user: DEP });
  egal("depozitul pune comanda „gata de livrare”: află agentul ei și cel care a scris-o", [g.ok, titluri(AGENT.id), titluri(COLEG.id), titluri(DEP.id)], [true, ["Comanda ANT-1: gata de livrare"], ["Comanda ANT-1: gata de livrare"], []]);
  egal("…cu clientul, cine a făcut-o și legătura spre comandă", [anunturi(AGENT.id)[0].mesaj, anunturi(AGENT.id)[0].legatura, anunturi(AGENT.id)[0].eticheta_legatura], ["Comanda ANT-1 pentru Antest Client SRL: gata de livrare (Antest Depozit).", `/comenzi/${K}`, "Deschide comanda"]);
  q(`UPDATE comenzi SET status = 'noua' WHERE id = ${K}`);
  await AN.stadiuComanda(K, "in_productie", PROD);
  await AN.stadiuComanda({ id: K }, "asteapta_marfa", PROD);
  egal("orice status nou se anunță, cu numele stării cum se vede în ERP", titluri(AGENT.id).slice(1), ["Comanda ANT-1: status schimbat în „în producție”", "Comanda ANT-1: status schimbat în „așteaptă marfă”"]);
  egal("fără comandă sau fără stare nu se anunță nimic", [await AN.stadiuComanda(0, "livrata", DEP), await AN.stadiuComanda(K, "", DEP)], [0, 0]);
  q(`UPDATE comenzi SET agent_id = ${DEP.id}, creata_de = ${DEP.id}, status = 'in_stoc_depozit' WHERE id = ${K}`);
  goleste();
  await STADIU.gataDeLivrare(K, { user: DEP });
  egal("cel care a apăsat nu-și primește singur anunțul, nici când comanda e a lui", q(`SELECT id FROM anunturi_utilizator WHERE utilizator_id BETWEEN 98811 AND 98819`).length, 0);
  q(`UPDATE comenzi SET agent_id = ${AGENT.id}, creata_de = ${AGENT.id}, status = 'noua' WHERE id = ${K}`);

  goleste();
  q(`INSERT INTO aprovizionari (comanda_id, produs_id, cantitate, um, sursa, status, cerut_de, termen_cerut) VALUES (${K}, ${PR}, 250, 'kg', 'tert', 'ceruta', 'Antest Productie', '2026-12-10')`);
  const apr = Number(unul(`SELECT id FROM aprovizionari WHERE comanda_id = ${K}`));
  await cer("post", `/depozit/aprovizionare/${apr}/anuleaza`, DEP);
  egal("cererea de aprovizionare anulată de depozit: află agentul comenzii și cine a cerut-o (găsit după nume)", [unul(`SELECT status FROM aprovizionari WHERE id = ${apr}`), titluri(AGENT.id), titluri(PROD.id), anunturi(PROD.id)[0].mesaj], ["anulata", ["Comanda ANT-1: cererea de aprovizionare a fost anulată"], ["Comanda ANT-1: cererea de aprovizionare a fost anulată"], "Comanda ANT-1 pentru Antest Client SRL: cererea de aprovizionare a fost anulată (Antest Depozit). 250 kg Antest Folie"]);
  await cer("post", `/depozit/aprovizionare/${apr}/anuleaza`, DEP);
  egal("…anulată a doua oară nu mai anunță", titluri(AGENT.id).length, 1);
  q(`UPDATE aprovizionari SET status = 'ceruta', sursa = 'productie' WHERE id = ${apr}`);
  goleste();
  await cer("post", `/productie/cereri/${apr}/refuza`, { id: PROD.id, nume: "Antest Productie", rol: "productie" });
  egal("producția refuză termenul: află agentul; cel din producție care a apăsat, nu", [titluri(AGENT.id), titluri(PROD.id)], [["Comanda ANT-1: producția a refuzat termenul cerut"], []]);

  goleste();
  q(`INSERT INTO cereri_materie_prima (produs_id, cantitate, um, status, cerut_de) VALUES (${PR}, 40, 'kg', 'ceruta', 'Antest Productie')`);
  const mat = Number(unul(`SELECT id FROM cereri_materie_prima WHERE cerut_de = 'Antest Productie'`));
  await cer("post", `/depozit/materie/${mat}/valideaza`, DEP, { body: { termen: "2026-12-09" } });
  egal("materia primă validată de depozit: află cel din producție care a cerut-o", anunturi(PROD.id).map((x) => [x.titlu, x.mesaj, x.legatura]), [["Materia primă cerută: depozitul a validat cererea, cu termen 09.12.2026", "40 kg Antest Folie: depozitul a validat cererea, cu termen 09.12.2026 (Antest Depozit).", "/productie/materie"]]);
  await cer("post", `/depozit/materie/${mat}/refuza`, DEP);
  egal("…și refuzul", titluri(PROD.id)[1], "Materia primă cerută: depozitul a refuzat cererea");
  egal("un nume pe care îl poartă doi oameni, sau niciunul, nu se ghicește", [await AN.dupaNume("Antest Productie"), await AN.dupaNume("Nimeni Asa"), await AN.dupaNume("")], [PROD.id, 0, 0]);

  goleste();
  q(`INSERT INTO rfq (partener_id, agent_id, denumire, status) VALUES (${P}, ${AGENT.id}, 'Antest pungă specială', 'noua')`);
  const rf = Number(unul(`SELECT id FROM rfq WHERE partener_id = ${P}`));
  await cer("post", `/rfq/${rf}/raspunde`, DEP, { body: { pret_achizitie: "12,345", moneda_achizitie: "EUR", furnizor_text: "Furnizor Secret SRL" } });
  a = anunturi(AGENT.id);
  egal("cererea de preț primește răspuns: află agentul ei", [a.length, a[0].titlu, a[0].legatura], [1, "Cererea de preț are preț: Antest pungă specială", `/rfq/${rf}`]);
  bine("…fără prețul de achiziție și fără furnizor în mesaj (agentul nu le vede nici pe pagină)", !/12[,.]345|Furnizor Secret|EUR/.test(a[0].titlu + a[0].mesaj), a[0].mesaj);
  await cer("post", `/rfq/${rf}/refuza`, DEP, { body: { motiv: "nu se fabrică sub 10.000 buc" } });
  egal("…și refuzul, cu motivul", anunturi(AGENT.id)[1].mesaj, "Antest pungă specială (pentru Antest Client SRL): Achiziția nu poate oferta produsul. Motivul: nu se fabrică sub 10.000 buc");
  await cer("post", `/rfq/${rf}/raspunde`, AGENT, { body: { pret_achizitie: "1" } });
  egal("agentul nu poate răspunde el la cererea lui (și deci nu se anunță singur)", anunturi(AGENT.id).length, 2);

  goleste();
  const f4 = ciorna(AGENT.id, AGENT.id);
  q(`UPDATE facturi SET status = 'emisa', numar = 77, smartbill_serie = 'CSHM', smartbill_numar = '3600' WHERE id = ${f4}`);
  await cer("post", `/facturi/${f4}/anuleaza`, FIN);
  egal("factura anulată de financiar: află agentul ei", anunturi(AGENT.id).map((x) => [x.titlu, x.mesaj, x.legatura]), [["Factura CSHM 3600 a fost anulată", "Factura CSHM 3600 pentru Antest Client SRL a fost anulată de Financiar Test.", `/facturi/${f4}`]]);
  await cer("post", `/facturi/${f4}/anuleaza`, FIN);
  egal("…o singură dată", anunturi(AGENT.id).length, 1);

  goleste();
  q(`INSERT INTO proforme (serie, numar, data, partener_id, client_nume, creat_de_id) VALUES ('PFT', 99001, '2026-12-02', ${P}, 'Antest Client SRL', ${AGENT.id})`);
  const pf = Number(unul(`SELECT id FROM proforme WHERE partener_id = ${P}`));
  await cer("post", `/proforme/${pf}/anuleaza`, FIN, { body: { motiv: "clientul a renunțat" } });
  egal("proforma anulată de financiar: află cel care a emis-o, cu motivul", [Number(unul(`SELECT anulat FROM proforme WHERE id = ${pf}`)), anunturi(AGENT.id).map((x) => x.mesaj)], [1, ["Proforma PFT 99001 pentru Antest Client SRL a fost anulată de Financiar Test. Motivul: clientul a renunțat"]]);
  q(`UPDATE proforme SET anulat = 0 WHERE id = ${pf}`);
  goleste();
  await cer("post", `/proforme/${pf}/anuleaza`, AGENT, { body: { motiv: "greșită" } });
  egal("anulată chiar de cel care a emis-o: niciun anunț", [Number(unul(`SELECT anulat FROM proforme WHERE id = ${pf}`)), anunturi(AGENT.id).length], [1, 0]);

  console.log("\n── Statusul comenzii, pus de mână ───────────────────────────");
  const ADMIN = { id: 98816, nume: "Antest Admin", rol: "admin" };
  goleste();
  q(`UPDATE comenzi SET status = 'noua', agent_id = ${AGENT.id}, creata_de = ${AGENT.id} WHERE id = ${K}`);
  r = await cer("post", `/comenzi/${K}/status`, ADMIN, { body: { status: "in_livrare" } });
  egal("administratorul schimbă statusul: agentul comenzii primește pop-up", [unul(`SELECT status FROM comenzi WHERE id = ${K}`), anunturi(AGENT.id).map((x) => [x.titlu, x.mesaj])], ["in_livrare", [["Comanda ANT-1: a plecat la client", "Comanda ANT-1 pentru Antest Client SRL: a plecat la client (Antest Admin)."]]]);
  await cer("post", `/comenzi/${K}/status`, ADMIN, { body: { status: "in_livrare" } });
  egal("același status pus încă o dată nu e o schimbare: fără al doilea mesaj", anunturi(AGENT.id).length, 1);
  await cer("post", `/comenzi/${K}/status`, AGENT, { body: { status: "livrata" } });
  egal("agentul care își mută singur comanda nu-și trimite mesaj", [unul(`SELECT status FROM comenzi WHERE id = ${K}`) === "livrata" ? anunturi(AGENT.id).length : "nemutat"].map((x) => (x === "nemutat" ? 1 : x)), [1]);
  // Statusul pe un singur produs (lib/status-linii.js).
  q(`INSERT INTO produse (id, denumire) VALUES (${PR + 1}, 'Antest Banda') ON CONFLICT DO NOTHING`);
  q(`UPDATE comenzi SET status = 'noua' WHERE id = ${K}`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K}, ${PR}, 10, 1), (${K}, ${PR + 1}, 5, 2)`);
  const liniiK = q(`SELECT id FROM comenzi_linii WHERE comanda_id = ${K} ORDER BY id`).map((x) => Number(x.id));
  goleste();
  r = await cer("post", `/comenzi/${K}/status-linii`, ADMIN, { body: { linie: String(liniiK[0]), status: "livrata" } });
  a = anunturi(AGENT.id);
  egal("un singur produs trecut pe „livrată”: agentul află care produs", [/status_linii_ok/.test(unde(r)), a.map((x) => [x.titlu, x.mesaj])], [true, [["Comanda ANT-1: un produs trecut pe „livrată”", "Comanda ANT-1 pentru Antest Client SRL: un produs trecut pe „livrată” (Antest Admin). Antest Folie"]]]);
  r = await cer("post", `/comenzi/${K}/status-linii`, ADMIN, { body: { linie: String(liniiK[1]), status: "livrata" } });
  egal("…iar când toate produsele au ajuns acolo, află că a trecut toată comanda", [unul(`SELECT status FROM comenzi WHERE id = ${K}`), anunturi(AGENT.id)[1].titlu, anunturi(AGENT.id)[1].mesaj], ["livrata", "Comanda ANT-1: livrată", "Comanda ANT-1 pentru Antest Client SRL: livrată (Antest Admin). Toate produsele au ajuns la starea asta."]);

  console.log("\n── Pagina „Notificări” și bifa de pop-up-uri ────────────────");
  goleste();
  for (const s of ["confirmata", "in_productie", "gata_livrare"]) await AN.stadiuComanda(K, s, ADMIN);
  await AN.vazut(AGENT.id, anunturi(AGENT.id)[0].id);
  q(`UPDATE anunturi_utilizator SET creat_la = '2026-12-02 09:41:10' WHERE utilizator_id = ${AGENT.id} AND titlu LIKE '%gata de livrare%'`);
  let j = JSON.parse((await cer("get", "/anunturi/ale-mele", AGENT)).corp);
  egal("cu pop-up-urile pornite (așa e la început): pagina primește cele două nevăzute și numărul lor", [j.popup, j.necitite, j.anunturi.length], [true, 2, 2]);
  r = await cer("get", "/notificari", AGENT);
  bine("pagina „Notificări”: toate trei, una sub alta, cea mai nouă sus, cu data și ora României (09:41 UTC = 11:41)", r.cod === 200 && (r.corp.match(/data-notificare="/g) || []).length === 3 && r.corp.indexOf("gata de livrare") < r.corp.indexOf("confirmat") && r.corp.includes("02.12.2026, 11:41"), (r.corp.match(/data-notificari-rezumat>[^<]*/) || [])[0]);
  bine("…cele noi sunt însemnate, cea văzută rămâne ca istoric; cu cine a făcut schimbarea și legătura spre comandă", (r.corp.match(/data-noua/g) || []).length === 2 && r.corp.includes("3 notificări, din care <b>2</b> noi") && r.corp.includes("Antest Admin") && r.corp.includes(`href="/comenzi/${K}"`) && r.corp.includes("Deschide comanda"));
  bine("…și bifa „Vreau și pop-up-uri”, pusă", r.corp.includes('data-preferinta-popup="da"') && /name="popup" value="1" checked/.test(r.corp));
  egal("deschiderea paginii nu le marchează singură ca văzute", JSON.parse((await cer("get", "/anunturi/ale-mele", AGENT)).corp).necitite, 2);
  r = await cer("post", "/notificari/popup", AGENT, { body: {} });
  j = JSON.parse((await cer("get", "/anunturi/ale-mele", AGENT)).corp);
  egal("bifa scoasă: nimic de arătat peste pagină, dar numărul de necitite rămâne", [unde(r), j.popup, j.anunturi.length, j.necitite], ["/notificari?ok=popup_nu", false, 0, 2]);
  await AN.stadiuComanda(K, "in_livrare", ADMIN);
  j = JSON.parse((await cer("get", "/anunturi/ale-mele", AGENT)).corp);
  r = await cer("get", "/notificari", AGENT);
  egal("notificările noi se adună în pagină și cu pop-up-urile oprite", [j.anunturi.length, j.necitite, (r.corp.match(/data-notificare="/g) || []).length, r.corp.includes('data-preferinta-popup="nu"'), /name="popup" value="1" checked/.test(r.corp)], [0, 3, 4, true, false]);
  egal("bifa e a fiecăruia: colegului îi sar în continuare", [await AN.vreaPopup(COLEG.id), await AN.vreaPopup(AGENT.id)], [true, false]);
  r = await cer("post", "/notificari/vazute", AGENT);
  j = JSON.parse((await cer("get", "/anunturi/ale-mele", AGENT)).corp);
  r = await cer("get", "/notificari", AGENT);
  egal("„Marchează-le pe toate ca văzute”: niciuna nouă, dar toate rămân în pagină, ca istoric", [j.necitite, (r.corp.match(/data-notificare="/g) || []).length, (r.corp.match(/data-noua/g) || []).length, r.corp.includes("toate văzute")], [0, 4, 0, true]);
  r = await cer("post", "/notificari/popup", AGENT, { body: { popup: "1" } });
  egal("bifa pusă la loc: pop-up-urile revin", [unde(r), await AN.vreaPopup(AGENT.id)], ["/notificari?ok=popup_da", true]);
  r = await cer("get", "/notificari", COLEG);
  bine("fiecare își vede doar notificările lui; cine n-are niciuna vede pagina goală, cu bifa", r.cod === 200 && !r.corp.includes("data-notificare=") && r.corp.includes("Nicio notificare încă") && r.corp.includes("data-preferinta-popup"));
  egal("pagina e deschisă oricui e autentificat; fără autentificare trimite la login", [["vanzari", "depozit", "productie"].map((x) => AUTH.poateAccesa(x, "/notificari") && AUTH.poateAccesa({ rol: x, sectiuni: "/depozit" }, "/notificari/popup")), unde(await cer("get", "/notificari", null))], [[true, true, true], "/login"]);
  const pag2 = R.layout({ user: AGENT, title: "Comenzi", active: "/comenzi", body: "" });
  bine("în capul fiecărei pagini e „Notificări”, cu locul pentru numărul de necitite, iar pop-up-ul duce la pagina lor", pag2.includes('href="/notificari"') && pag2.includes("data-notificari-cate") && pag2.includes("d.necitite") && pag2.includes("Toate notificările · oprește pop-up-urile"));
  egal("ora României, vara și iarna", [AN.oraRo("2026-12-02 09:41:10"), AN.oraRo("2026-07-01 09:41:10"), AN.oraRo("")], ["02.12.2026, 11:41", "01.07.2026, 12:41", ""]);

  bine("mai multe anunțuri adunate se pot închide toate deodată", AN.inPagina().includes("Am văzut toate"));
  let eJs2 = true; try { new Function(AN.inPagina().match(/<script>([\s\S]*)<\/script>/)[1]); } catch (e) { eJs2 = e.message; }
  egal("…iar scriptul din pagină a rămas JavaScript valid", eJs2, true);

  curata();
  console.log("\n" + (esecuri ? esecuri + " verificări au picat." : "Toate verificările au trecut."));
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.stack || e.message); try { curata(); } catch (x) {} process.exit(1); });
