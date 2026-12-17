"use strict";
// „Gata din producție — de alocat" în Depozit → Intrare marfă.
//
// CE A CERUT VALI, 09.11.2026:
//   „Produsele gata din producție trebuie să intre în depozit, iar în Intrare
//    marfă să fie lista cu produse gata, de unde le bagi automat pe rafturi
//    sau le dai direct în fulfillment sau direct la livrare."
//   „La finalizare comandă, când schimbi statusul, să se ducă în depozit,
//    unde va aștepta alocare pe depozit, fulfillment sau livrare."
//   Și, cu poza cererilor „intrată în stoc": „Astea intrate în stoc e stoc
//    CT-Park și ar trebui alocate pe rafturi; nu există alt stoc decât cel din
//    CT-Park."
//
// CE APĂRĂ:
//   • FINALIZATĂ → RECEPȚIE: comanda de producție pornită recent, fără
//     comandă de client sau cerere (Sameday, DELIVERY SOLUTIONS…), deschide
//     recepția din producție; una veche din registru (peste 90 de zile) nu.
//   • LISTA din Intrare marfă: recepțiile din producție cu marfă fără palet,
//     cererile gata din producție fără recepție și cererile vechi „intrată în
//     stoc" fără palet. Nu: cererile scoase din listă, cele cu tot pus.
//   • PE RAFT: recepția nenumărată se ia cum a anunțat-o producția, se
//     finalizează, iar Intrarea se deschide completată; ce se pune scade din
//     listă.
//   • DIRECT: paletul fără loc, legat de recepție/cerere, și ieșirea deschisă
//     cu el bifat; lista nu-l mai arată.
//   • CEREREA PUSĂ PE RAFT devine „intrată în stoc", iar comanda clientului
//     merge mai departe când stocul o acoperă.
//   • „NU MAI E DE ALOCAT" cere motiv și nu face stoc.
//   • „INTRĂ ÎN STOC" din De aprovizionat deschide Intrarea completată, fără
//     mișcare în tabela veche.
//   • CINE N-ARE INTRAREA MARFĂ nu folosește butoanele.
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
// În ordinea din server.js.
for (const m of ["gata-productie", "ct-park", "warehouse", "receptie"]) require(path.join(RAD, "modules", m + ".js")).register(router);
const GP = require(path.join(RAD, "lib", "gata-productie.js"));
const STADIU = require(path.join(RAD, "lib", "stadiu-comanda.js"));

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
const P1 = 97701, P2 = 97702, P3 = 97703;
const CLIENT = 97711, FURNIZOR = 97712;
const CMD = 97721, CMD_LIVRATA = 97722, CMD_SPLIT = 97723;
const CP_NOU = 97731, CP_VECHI = 97732, CP_SPLIT = 97733;
// Cererea gata are id-ul cel mai mare: lista o pune totuși înaintea celor vechi.
const A_GATA = 97749, A_VECHE = 97742, A_VECHE2 = 97743, A_INCHISA = 97744, A_PUSA = 97745, A_TERT = 97746, A_CU_RECEPTIE = 97748, A_LIVRATA = 97747;
const PREFIX = "TGP";

function curata() {
  const cp = [CP_NOU, CP_VECHI, CP_SPLIT].join(",");
  const aprov = [A_GATA, A_VECHE, A_VECHE2, A_INCHISA, A_PUSA, A_TERT, A_CU_RECEPTIE, A_LIVRATA].join(",");
  const rec = q(`SELECT id FROM receptii WHERE comanda_productie_id IN (${cp}) OR aprovizionare_id IN (${aprov}) OR numar LIKE 'TGP-%'`).map((x) => Number(x.id));
  const r = rec.join(",") || "0";
  const pal = q(`SELECT id FROM ct_paleti WHERE receptie_id IN (${r}) OR aprovizionare_id IN (${aprov}) OR produs_id IN (${P1}, ${P2}, ${P3})`).map((x) => Number(x.id));
  const p = pal.join(",") || "0";
  q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${p}))`);
  q(`DELETE FROM ct_iesiri WHERE palet_id IN (${p})`);
  q(`DELETE FROM ct_ocupari WHERE palet_id IN (${p})`);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${p})`);
  q(`DELETE FROM ct_paleti WHERE id IN (${p})`);
  q(`DELETE FROM miscari_stoc WHERE produs_id IN (${P1}, ${P2}, ${P3})`);
  q(`DELETE FROM stoc_locuri WHERE receptie_id IN (${r}) OR produs_id IN (${P1}, ${P2}, ${P3})`);
  q(`DELETE FROM receptii_linii_locuri WHERE linie_id IN (SELECT id FROM receptii_linii WHERE receptie_id IN (${r}))`);
  q(`DELETE FROM receptii_linii WHERE receptie_id IN (${r})`);
  q(`DELETE FROM receptii WHERE id IN (${r})`);
  q(`DELETE FROM comenzi_productie_linii WHERE comanda_id IN (${cp})`);
  q(`DELETE FROM comenzi_productie WHERE id IN (${cp})`);
  q(`DELETE FROM aprovizionari WHERE id IN (${aprov}) OR produs_id IN (${P1}, ${P2}, ${P3})`);
  q(`DELETE FROM rezervari_stoc WHERE produs_id IN (${P1}, ${P2}, ${P3})`);
  try { q(`DELETE FROM comenzi_istoric WHERE comanda_id IN (${CMD}, ${CMD_LIVRATA}, ${CMD_SPLIT})`); } catch (_) { /* tabela poate lipsi */ }
  q(`DELETE FROM comenzi_linii WHERE comanda_id IN (${CMD}, ${CMD_LIVRATA}, ${CMD_SPLIT})`);
  q(`DELETE FROM comenzi WHERE id IN (${CMD}, ${CMD_LIVRATA}, ${CMD_SPLIT})`);
  q(`DELETE FROM produse WHERE id IN (${P1}, ${P2}, ${P3})`);
  q(`DELETE FROM interactiuni WHERE partener_id IN (${CLIENT}, ${FURNIZOR})`);
  q(`DELETE FROM parteneri WHERE id IN (${CLIENT}, ${FURNIZOR})`);
}

// Un loc liber din CT-Park, altul decât cele deja folosite în test.
function locLiber(afara) {
  return q(`SELECT l.id, l.rand_id, l.adresa FROM ct_locuri l JOIN ct_randuri rr ON rr.id = l.rand_id AND rr.activ = 1
             WHERE COALESCE(l.blocat, 0) = 0
               AND NOT EXISTS (SELECT 1 FROM ct_ocupari o JOIN ct_paleti p ON p.id = o.palet_id AND p.data_iesire IS NULL WHERE o.loc_id = l.id)
               AND l.id NOT IN (${(afara || []).join(",") || 0})
             ORDER BY l.id LIMIT 1`)[0];
}
const azi = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
const ziPlus = (n) => new Date(Date.parse(azi() + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

(async () => {
  curata();
  const idUser = Number(unul("SELECT id FROM utilizatori ORDER BY id LIMIT 1"));
  const DEP = { id: idUser, nume: "Om Depozit", rol: "depozit", sectiuni: "" };
  const MIHAI = { id: idUser, nume: "Mihai Productie", rol: "productie", sectiuni: "" };
  const AGENT = { id: idUser, nume: "Agent", rol: "vanzari", sectiuni: "/crm" };

  q(`INSERT INTO parteneri (id, tip, nume) VALUES (${CLIENT}, 'client', '${PREFIX} Client SRL'), (${FURNIZOR}, 'furnizor', '${PREFIX} Furnizor SRL')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${P1}, 'TGP-1', '${PREFIX} Folie manuala 12my', 'buc'), (${P2}, 'TGP-2', '${PREFIX} Pungă curier', 'buc'), (${P3}, 'TGP-3', '${PREFIX} Bandă', 'buc')`);
  // Prețul e obligatoriu la intrarea în depozit (11.11.2026; test-pret-intrare.js):
  // produsele de probă au un cost, ca paleții lor să intre.
  // Din 15.12.2026 recepția din producție nu se finalizează fără cost: rețeta trebuie să stea în picioare față de prețul de vânzare.
  q(`UPDATE produse SET cost_reteta = 1.5, cost_reteta_lipsa = 0, pret_vanzare = 2 WHERE id IN (${P1}, ${P2}, ${P3})`);
  q(`INSERT INTO comenzi (id, partener_id, numar, data, status) VALUES (${CMD}, ${CLIENT}, '${PREFIX}-1', '${azi()}', 'productie_finalizata')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${CMD}, ${P2}, 20, 1)`);
  q(`INSERT INTO comenzi (id, partener_id, numar, data, status) VALUES (${CMD_LIVRATA}, ${CLIENT}, '${PREFIX}-2', '2026-10-01', 'livrata')`);
  q(`INSERT INTO comenzi (id, partener_id, numar, data, status) VALUES (${CMD_SPLIT}, ${CLIENT}, '${PREFIX}-3', '${azi()}', 'in_productie')`);
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${CMD_SPLIT}, ${P1}, 30, 1)`);
  q(`INSERT INTO comenzi_productie (id, numar, produs_id, tip_produs, cantitate, um, status, data_initiere, client_text) VALUES
       (${CP_SPLIT}, '${PREFIX}-CP-3', ${P1}, '${PREFIX} Folie manuala 12my', '100', 'buc', 'in_productie', '${ziPlus(-2)}', 'TGP Client SRL')`);
  // O recepție din producție numărată, a unei comenzi deja livrate: marfa a plecat.
  const rLivrata = Number(unul(`INSERT INTO receptii (numar, sursa, comanda_id, data, stare) VALUES ('TGP-REC-LIVRATA', 'productie', ${CMD_LIVRATA}, '${azi()}', 'finalizata') RETURNING id`));
  q(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, stare, conditie) VALUES (${rLivrata}, ${P3}, 7, 7, 'buc', 'primita', 'bun')`);
  // Producție scrisă direct în registru, fără comandă de client: una nouă și
  // una veche (din registrul adus din Excel).
  q(`INSERT INTO comenzi_productie (id, numar, produs_id, tip_produs, cantitate, um, status, data_initiere, client_text) VALUES
       (${CP_NOU}, '${PREFIX}-CP-1', ${P1}, '${PREFIX} Folie manuala 12my', '50', 'buc', 'in_productie', '${ziPlus(-5)}', 'SAMEDAY COURIER'),
       (${CP_VECHI}, '${PREFIX}-CP-2', ${P1}, '${PREFIX} Folie manuala 12my', '70', 'buc', 'in_productie', '2026-01-10', 'SAMEDAY COURIER')`);
  // Cererile depozitului.
  q(`INSERT INTO aprovizionari (id, comanda_id, produs_id, cantitate, sursa, status, creata_la) VALUES
       (${A_GATA}, ${CMD}, ${P2}, 20, 'productie', 'gata', '2026-11-08'),
       (${A_VECHE}, NULL, ${P3}, 30, 'productie', 'primita', '2026-10-20'),
       (${A_VECHE2}, NULL, ${P3}, 12, 'productie', 'primita', '2026-10-21'),
       (${A_INCHISA}, NULL, ${P3}, 5, 'productie', 'primita', '2026-10-22'),
       (${A_PUSA}, NULL, ${P3}, 8, 'productie', 'primita', '2026-10-23'),
       (${A_CU_RECEPTIE}, NULL, ${P3}, 9, 'productie', 'gata', '2026-11-07'),
       (${A_LIVRATA}, ${CMD_LIVRATA}, ${P3}, 14, 'productie', 'primita', '2026-10-02')`);
  // Cererea cu recepția ei deschisă se alocă din recepție, nu de două ori.
  q(`INSERT INTO receptii (numar, sursa, aprovizionare_id, data, stare) VALUES ('TGP-REC-CERERE', 'productie', ${A_CU_RECEPTIE}, '${azi()}', 'asteptata')`);
  q(`INSERT INTO aprovizionari (id, comanda_id, produs_id, cantitate, sursa, status, furnizor_id, creata_la) VALUES (${A_TERT}, NULL, ${P3}, 40, 'tert', 'confirmata', ${FURNIZOR}, '2026-11-01')`);
  q(`UPDATE aprovizionari SET ct_inchis_la = '2026-11-01 10:00:00', ct_motiv = 'era deja pe raft' WHERE id = ${A_INCHISA}`);
  q(`INSERT INTO ct_paleti (cod, produs_id, cantitate, um, aprovizionare_id, data_intrare) VALUES ('TGP-PUS-1', ${P3}, 8, 'buc', ${A_PUSA}, '${azi()}')`);
  // O recepție din producție deja numărată, cu un rând bun și unul stricat:
  // de alocat e doar cel bun.
  const rStricat = Number(unul(`INSERT INTO receptii (numar, sursa, data, stare) VALUES ('TGP-REC-NUMARATA', 'productie', '${azi()}', 'finalizata') RETURNING id`));
  q(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, stare, conditie) VALUES
       (${rStricat}, ${P3}, 6, 6, 'buc', 'primita', 'deteriorata'), (${rStricat}, ${P2}, 4, 4, 'buc', 'primita', 'bun')`);

  // ------------------------------------------------------------------------
  console.log("1. „Finalizată” trimite marfa în depozit");
  await STADIU.laSchimbareaProductiei(CP_NOU, "in_productie", "finalizata", { user: MIHAI });
  const rNou = Number(unul(`SELECT receptie_id FROM comenzi_productie WHERE id = ${CP_NOU}`));
  bine("producția nouă, fără comandă de client: recepție din producție", rNou > 0 && unul(`SELECT sursa FROM receptii WHERE id = ${rNou}`) === "productie", rNou);
  egal("…cu produsul și cantitatea anunțate", q(`SELECT produs_id, cantitate_asteptata FROM receptii_linii WHERE receptie_id = ${rNou}`).map((x) => [Number(x.produs_id), Number(x.cantitate_asteptata)]), [[P1, 50]]);
  await STADIU.laSchimbareaProductiei(CP_VECHI, "in_productie", "finalizata", { user: MIHAI });
  egal("producția veche din registru (peste 90 de zile): fără recepție", unul(`SELECT receptie_id FROM comenzi_productie WHERE id = ${CP_VECHI}`), null);
  bine("pornitaRecent: fără dată = nouă; 10.01.2026 = veche; 05.11.2026 (zz.ll.aaaa) = nouă",
    STADIU.pornitaRecent({}, "2026-11-09") && !STADIU.pornitaRecent({ data_initiere: "2026-01-10" }, "2026-11-09") && STADIU.pornitaRecent({ data_initiere: "05.11.2026" }, "2026-11-09"));
  egal("rândul adus din registrul Excel fără dată e istorie, chiar dacă importul e recent; cu dată recentă, nu",
    [STADIU.pornitaRecent({ sursa: "import_registru" }, "2026-11-09"), STADIU.pornitaRecent({ sursa: "import_excel", creat_la: "2026-11-01 10:00:00" }, "2026-11-09"),
     STADIU.pornitaRecent({ sursa: "import_excel", data_initiere: "2026-11-01" }, "2026-11-09"), STADIU.pornitaRecent({ sursa: "manual", creat_la: "2026-11-01 10:00:00" }, "2026-11-09")],
    [false, false, true, true]);

  // ------------------------------------------------------------------------
  console.log("\n2. Lista din Intrare marfă");
  let lista = await GP.lista();
  const chei = lista.map((x) => x.fel + ":" + (x.fel === "receptie" ? "r" + x.receptie_id : x.id));
  const lid = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${rNou}`));
  egal("recepția nouă, cererea gata, apoi cererile vechi (fără cea scoasă, cea pusă și cea a unei comenzi livrate)",
    chei.filter((k) => k === "receptie:r" + rNou || [A_GATA, A_VECHE, A_VECHE2, A_INCHISA, A_PUSA, A_TERT, A_CU_RECEPTIE, A_LIVRATA].some((a) => k === "cerere:" + a)),
    ["receptie:r" + rNou, "cerere:" + A_GATA, "cerere:" + A_VECHE, "cerere:" + A_VECHE2]);
  egal("recepția numărată: doar rândul bun e de alocat", lista.filter((x) => x.fel === "receptie" && x.receptie_id === rStricat).map((x) => [x.produs_id, x.ramas, x.stare]), [[P2, 4, "numărată, de alocat"]]);
  const xr = lista.find((x) => x.fel === "receptie" && x.receptie_id === rNou) || {};
  egal("rândul recepției: 50 buc, gata în producție, producția TGP-CP-1, pentru Sameday", [xr.ramas, xr.stare, xr.productie_numar, xr.client], [50, "gata în producție", "TGP-CP-1", "SAMEDAY COURIER"]);
  let pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  // Din 13.11.2026 lista se numește „De alocat pe raft" și ține și marfa de la furnizori.
  bine("pagina Intrare marfă are secțiunea, cu numărul de rânduri", /id="gata-productie"/.test(pag.corp) && /De alocat pe raft — din producție și de la furnizori <span class="badge galben">\d+<\/span>/.test(pag.corp), pag.cod);
  bine("…cu butoanele rândului de recepție", pag.corp.includes(`action="/stocuri/ct-park/gata/receptie/${lid}/raft"`) && pag.corp.includes(`action="/stocuri/ct-park/gata/receptie/${lid}/aloca"`));
  bine("…„Nu mai e de alocat” doar la cererile vechi", pag.corp.includes(`action="/stocuri/ct-park/gata/cerere/${A_VECHE}/inchide"`) && !pag.corp.includes(`action="/stocuri/ct-park/gata/cerere/${A_GATA}/inchide"`));
  const formG = (() => { const i = pag.corp.indexOf(`action="/stocuri/ct-park/gata/cerere/${A_GATA}/aloca"`); return i < 0 ? "" : pag.corp.slice(i, pag.corp.indexOf("</form>", i)); })();
  bine("…iar la cererea legată de comandă, comanda clientului e deja aleasă", formG.includes(`<option value="${CMD}" selected>`), formG.slice(0, 200));

  // ------------------------------------------------------------------------
  console.log("\n3. Pune pe raft, din recepția din producție");
  let r = await cer("post", `/stocuri/ct-park/gata/receptie/${lid}/raft`, AGENT);
  egal("fără Intrare marfă: înapoi, fără nimic făcut", [unde(r), unul(`SELECT stare FROM receptii WHERE id = ${rNou}`)], ["/stocuri/ct-park", "asteptata"]);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lid}/raft`, DEP);
  egal("deschide Intrarea cu rândul recepției", unde(r), `/stocuri/ct-park/intrare?receptie_linie=${lid}`);
  egal("recepția e luată cum a anunțat-o producția și finalizată",
    [unul(`SELECT stare FROM receptii WHERE id = ${rNou}`), unul(`SELECT stare FROM receptii_linii WHERE id = ${lid}`), Number(unul(`SELECT cantitate_primita FROM receptii_linii WHERE id = ${lid}`)), unul(`SELECT conditie FROM receptii_linii WHERE id = ${lid}`)],
    ["finalizata", "primita", 50, "bun"]);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { receptie_linie: String(lid) } });
  bine("Intrarea vine completată: 50 buc de pus, produs finit", /de pus acum: <strong>50 buc<\/strong>/.test(pag.corp) && pag.corp.includes('<option value="produse finite" selected>'), pag.cod);
  bine("…și fără lista de alocat deasupra (ești deja pe un rând)", !/id="gata-productie"/.test(pag.corp));
  const loc1 = locLiber();
  r = await cer("post", "/stocuri/ct-park/intrare", DEP, {
    body: { produs_id: String(P1), um: "buc", categorie: "produse finite", receptie_id: String(rNou), receptie_linie_id: String(lid),
      "loc_ids[]": String(loc1.id), "loc_rand[]": String(loc1.rand_id), "loc_latime[]": "1", "loc_paleti[]": "1", "loc_cantitate[]": "30" },
  });
  bine("paletul se pune și duce la etichete", /\/stocuri\/ct-park\/etichete\?paleti=\d+/.test(unde(r)), unde(r));
  lista = await GP.lista();
  const xr2 = lista.find((x) => x.fel === "receptie" && x.id === lid) || {};
  egal("în listă rămân 20, cu „alocat deja 30”, numărată", [xr2.ramas, xr2.pus, xr2.stare], [20, 30, "numărată, de alocat"]);

  // ------------------------------------------------------------------------
  console.log("\n4. Restul, direct în fulfillment");
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lid}/livrare`, DEP, { body: {} });
  bine("fără destinație: mesaj, nimic făcut", /gata_eroare=/.test(unde(r)) && /Alege unde pleacă/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lid}/livrare`, DEP, { body: { destinatie: "comanda" } });
  bine("la comandă fără comandă aleasă: mesaj", /Alege comanda clientului/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lid}/livrare`, DEP, { body: { destinatie: "fulfillment" } });
  const pr = parametri(r);
  const pal2 = q(`SELECT id, cantitate FROM ct_paleti WHERE receptie_linie_id = ${lid} ORDER BY id`)[1] || {};
  egal("paletul cu restul de 20, fără loc", [Number(pal2.cantitate), Number(unul(`SELECT COUNT(*) FROM ct_ocupari WHERE palet_id = ${pal2.id || 0}`))], [20, 0]);
  bine("se deschide ieșirea cu el bifat, spre fulfillment", unde(r).startsWith("/stocuri/ct-park/iesire?") && pr.palet === String(pal2.id) && pr.destinatie === "fulfillment", unde(r));
  bine("rândul nu mai e în listă", !(await GP.lista()).some((x) => x.fel === "receptie" && x.id === lid));

  // ------------------------------------------------------------------------
  console.log("\n5. Cererea gata din producție, pe raft");
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_GATA}/raft`, DEP);
  egal("deschide Intrarea cu cererea", unde(r), `/stocuri/ct-park/intrare?aprovizionare=${A_GATA}`);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { aprovizionare: String(A_GATA) } });
  bine("spune din ce cerere și cât e de pus", pag.corp.includes(`Din cererea #${A_GATA} (gata din producție)`) && /de pus acum: <strong>20 buc<\/strong>/.test(pag.corp), pag.cod);
  bine("produsul cererii e ales, produs finit, cantitatea pe primul palet",
    pag.corp.includes(`name="produs_id" value="${P2}" checked`) && pag.corp.includes('<option value="produse finite" selected>') && pag.corp.includes('name="loc_cantitate[]" value="20"'));
  bine("legătura cu cererea pleacă în formular", pag.corp.includes(`name="aprovizionare_id" value="${A_GATA}"`));
  const loc2 = locLiber([loc1.id]);
  r = await cer("post", "/stocuri/ct-park/intrare", DEP, {
    body: { produs_id: String(P2), um: "buc", categorie: "produse finite", aprovizionare_id: String(A_GATA),
      "loc_ids[]": String(loc2.id), "loc_rand[]": String(loc2.rand_id), "loc_latime[]": "1", "loc_paleti[]": "1", "loc_cantitate[]": "20" },
  });
  bine("paletul se pune", /\/stocuri\/ct-park\/etichete\?paleti=\d+/.test(unde(r)), unde(r));
  egal("paletul e legat de cerere", q(`SELECT cantitate FROM ct_paleti WHERE aprovizionare_id = ${A_GATA}`).map((x) => Number(x.cantitate)), [20]);
  egal("cererea e „intrată în stoc”", unul(`SELECT status FROM aprovizionari WHERE id = ${A_GATA}`), "primita");
  egal("comanda clientului: marfa o acoperă, e în stoc depozit", unul(`SELECT status FROM comenzi WHERE id = ${CMD}`), "in_stoc_depozit");
  bine("cererea nu mai e în listă", !(await GP.lista()).some((x) => x.fel === "cerere" && x.id === A_GATA));

  // ------------------------------------------------------------------------
  console.log("\n6. Cererea veche „intrată în stoc”, direct la livrare pe comandă");
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_VECHE}/livrare`, DEP, { body: { destinatie: "comanda", comanda_id: String(CMD) } });
  const pv = parametri(r);
  const palV = q(`SELECT id, cantitate FROM ct_paleti WHERE aprovizionare_id = ${A_VECHE}`)[0] || {};
  egal("paletul de 30, fără loc, legat de cerere", [Number(palV.cantitate), Number(unul(`SELECT COUNT(*) FROM ct_ocupari WHERE palet_id = ${palV.id || 0}`))], [30, 0]);
  egal("ieșirea: paletul, comanda, motivul", [pv.palet, pv.destinatie, pv.comanda_id, pv.motiv], [String(palV.id), "comanda", String(CMD), `livrare directă din cererea #${A_VECHE}`]);
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_VECHE}/livrare`, DEP, { body: { destinatie: "fulfillment" } });
  bine("a doua oară nu se mai poate: totul are palet", /are deja palet/.test(parametri(r).gata_eroare || ""), unde(r));

  // ------------------------------------------------------------------------
  console.log("\n7. „Nu mai e de alocat”");
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_VECHE2}/inchide`, DEP, { body: { motiv: " " } });
  bine("fără motiv: refuzat", /Scrie de ce/.test(parametri(r).gata_eroare || "") && unul(`SELECT ct_inchis_la FROM aprovizionari WHERE id = ${A_VECHE2}`) === null, unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_VECHE2}/inchide`, DEP, { body: { motiv: "e deja pe raft, pusă de mână" } });
  bine("cu motiv: iese din listă, cu mesaj", /a ieșit din listă/.test(parametri(r).gata_ok || ""), unde(r));
  egal("motivul și cine, scrise; niciun palet", [unul(`SELECT ct_motiv FROM aprovizionari WHERE id = ${A_VECHE2}`), unul(`SELECT ct_inchis_de FROM aprovizionari WHERE id = ${A_VECHE2}`), Number(unul(`SELECT COUNT(*) FROM ct_paleti WHERE aprovizionare_id = ${A_VECHE2}`))], ["e deja pe raft, pusă de mână", "Om Depozit", 0]);
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_VECHE2}/inchide`, DEP, { body: { motiv: "din nou" } });
  bine("a doua oară: deja scoasă", /deja scoasă/.test(parametri(r).gata_eroare || ""), unde(r));
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { gata_ok: "Cererea a ieșit din listă." } });
  bine("mesajul apare pe Intrare marfă", pag.corp.includes("Cererea a ieșit din listă."));

  // ------------------------------------------------------------------------
  console.log("\n8. „Intră în stoc” din De aprovizionat");
  const inainte = Number(unul(`SELECT COUNT(*) FROM miscari_stoc WHERE produs_id = ${P3}`));
  r = await cer("post", "/depozit/aprovizionare/:id/primita".replace(":id", String(A_TERT)), DEP, { body: {} });
  egal("deschide Intrarea completată cu cererea", unde(r), `/stocuri/ct-park/intrare?aprovizionare=${A_TERT}`);
  egal("…fără mișcare în tabela veche și fără să schimbe cererea", [Number(unul(`SELECT COUNT(*) FROM miscari_stoc WHERE produs_id = ${P3}`)), unul(`SELECT status FROM aprovizionari WHERE id = ${A_TERT}`)], [inainte, "confirmata"]);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { aprovizionare: String(A_TERT) } });
  bine("marfa de la terț: furnizorul cererii e ales, categoria n-o impunem",
    pag.corp.includes(`<option value="${FURNIZOR}" selected>`) && pag.corp.includes(`Din cererea #${A_TERT} (de la furnizor)`) && !pag.corp.includes('<option value="produse finite" selected>'), pag.cod);

  // ------------------------------------------------------------------------
  console.log("\n9. Marfa comenzii livrate și rândul scos din listă nu mai sunt de pus");
  const W = require(path.join(RAD, "modules", "warehouse.js"));
  lista = await GP.lista();
  bine("recepția comenzii livrate nu e în listă", !lista.some((x) => x.fel === "receptie" && x.receptie_id === rLivrata));
  const stocP3 = async () => (await W.stocPeProduse()).get(P3) || 0;
  const stocP2 = async () => (await W.stocPeProduse()).get(P2) || 0;
  egal("…și nici în stocul CT-Park (cei 7 buc au plecat cu comanda)", await stocP3(), 30 + 8);
  const SP = require(path.join(RAD, "lib", "stoc-produse.js"));
  const stocSP = async (pid) => ((await SP.citeste({ vedeTot: true })).find((x) => Number(x.produs_id) === pid) || {}).stoc;
  egal("…nici în „Stoc la zi”", await stocSP(P3), 38);
  const lBun = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${rStricat} AND produs_id = ${P2}`));
  const inaintePuse = await stocP2();
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  bine("rândul numărat are „Nu mai e de alocat”", pag.corp.includes(`action="/stocuri/ct-park/gata/receptie/${lBun}/inchide"`));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lBun}/inchide`, DEP, { body: { motiv: "x" } });
  bine("fără motiv: refuzat", /Scrie de ce/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lBun}/inchide`, DEP, { body: { motiv: "e pe raft, pus de mână" } });
  bine("cu motiv: iese din listă", /a ieșit din listă/.test(parametri(r).gata_ok || "") && !(await GP.lista()).some((x) => x.fel === "receptie" && x.id === lBun), unde(r));
  egal("…și cei 4 buc nu mai sunt „de pus” în stoc", inaintePuse - (await stocP2()), 4);
  egal("…nici în „Stoc la zi”", await stocSP(P2), await stocP2());
  const pagR = await cer("get", "/depozit/receptie/:id".replace(":id", String(rStricat)), DEP);
  bine("recepția arată că rândul a fost scos, fără butoane", /scos din listă de Om Depozit: e pe raft, pus de mână/.test(pagR.corp) && !pagR.corp.includes(`receptie_linie=${lBun}"`), pagR.cod);

  // ------------------------------------------------------------------------
  console.log("\n10. Alocare pe cantități: o parte la client, o parte în fulfillment, o parte pe raft");
  await STADIU.laSchimbareaProductiei(CP_SPLIT, "in_productie", "finalizata", { user: MIHAI });
  const rSplit = Number(unul(`SELECT receptie_id FROM comenzi_productie WHERE id = ${CP_SPLIT}`));
  const lS = Number(unul(`SELECT id FROM receptii_linii WHERE receptie_id = ${rSplit}`));
  const ramasS = async () => ((await GP.lista()).find((x) => x.fel === "receptie" && x.id === lS) || {}).ramas;
  egal("în listă: 100 buc", await ramasS(), 100);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  const formA = (() => { const i = pag.corp.indexOf(`action="/stocuri/ct-park/gata/receptie/${lS}/aloca"`); return i < 0 ? "" : pag.corp.slice(i, pag.corp.indexOf("</form>", i)); })();
  bine("rândul are „Alocă pe cantități”, cu client (și comanda), fulfillment și raft", ["name=\"q_client\"", "name=\"comanda_id\"", "name=\"q_fulfillment\"", "name=\"q_raft\"", "Din 100 buc de alocat"].every((t) => formA.includes(t)), formA.slice(0, 300));
  const aloca = (body) => cer("post", `/stocuri/ct-park/gata/receptie/${lS}/aloca`, DEP, { body });
  r = await aloca({});
  bine("fără nicio cantitate: mesaj", /Scrie cât pleacă/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await aloca({ q_client: "10" });
  bine("la client fără comandă: mesaj", /Alege comanda clientului/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await aloca({ q_client: "60", comanda_id: String(CMD_SPLIT), q_fulfillment: "50" });
  bine("mai mult decât e: mesaj, nimic făcut", /Ai împărțit 110 buc, dar sunt de alocat doar 100 buc/.test(parametri(r).gata_eroare || "") && Number(unul(`SELECT COUNT(*) FROM ct_paleti WHERE receptie_linie_id = ${lS}`)) === 0, unde(r));
  r = await aloca({ q_client: "-3" });
  bine("cantitate negativă: mesaj", /de la zero în sus/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await aloca({ q_client: "30", comanda_id: String(CMD_SPLIT), q_fulfillment: "25,5", q_raft: "20" });
  egal("partea de raft deschide Intrarea cu cantitatea ei", unde(r), `/stocuri/ct-park/intrare?receptie_linie=${lS}&cantitate=20`);
  egal("paleții pentru ieșire: 30 la client (comanda), 25,5 în fulfillment, fără loc",
    q(`SELECT cantitate, iesire_plan, iesire_comanda_id, (SELECT COUNT(*) FROM ct_ocupari o WHERE o.palet_id = p.id) AS locuri FROM ct_paleti p WHERE receptie_linie_id = ${lS} ORDER BY id`)
      .map((x) => [Number(x.cantitate), x.iesire_plan, x.iesire_comanda_id == null ? null : Number(x.iesire_comanda_id), Number(x.locuri)]),
    [[30, "comanda", CMD_SPLIT, 0], [25.5, "fulfillment", null, 0]]);
  egal("în listă rămân 44,5 (partea de raft încă nepusă)", await ramasS(), 44.5);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { receptie_linie: String(lS), cantitate: "20" } });
  bine("Intrarea pune pe primul palet doar partea de raft și o spune", pag.corp.includes('name="loc_cantitate[]" value="20"') && /Pe raft pui acum <strong>20 buc<\/strong>; restul rămâne în „Gata din producție”/.test(pag.corp));
  const loc3 = locLiber([loc1.id, loc2.id]);
  r = await cer("post", "/stocuri/ct-park/intrare", DEP, {
    body: { produs_id: String(P1), um: "buc", receptie_id: String(rSplit), receptie_linie_id: String(lS),
      "loc_ids[]": String(loc3.id), "loc_rand[]": String(loc3.rand_id), "loc_latime[]": "1", "loc_paleti[]": "1", "loc_cantitate[]": "20" },
  });
  egal("după raft: rămân 24,5 de alocat", await ramasS(), 24.5);
  const gata = await GP.pregatite();
  bine("în „Pregătite” sunt doar paleții cu ieșirea aleasă (nu și cei fără loc, de alt fel)",
    gata.length > 0 && gata.every((g) => ["comanda", "fulfillment", "productie"].includes(g.destinatie)) && !gata.some((g) => g.cod === "TGP-PUS-1"), JSON.stringify(gata.map((g) => [g.cod, g.destinatie])));
  const gC = gata.find((g) => g.destinatie === "comanda" && g.comanda_id === CMD_SPLIT && g.cantitate === 30) || {};
  const gF = gata.find((g) => g.destinatie === "fulfillment" && g.cantitate === 25.5) || {};
  const qC = Object.fromEntries(new URL(gC.iesire || "/", "http://erp.test").searchParams);
  bine("„Pregătite pentru ieșire”: la client, cu ieșirea completată", qC.palet === String(gC.id) && qC.destinatie === "comanda" && qC.comanda_id === String(CMD_SPLIT) && /livrare directă din recepția/.test(qC.motiv || ""), gC.iesire);
  bine("…și cel pentru fulfillment", /destinatie=fulfillment/.test(gF.iesire || ""), gF.iesire);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  bine("pe pagină: secțiunea cu butoanele de ieșire și „Renunță”", pag.corp.includes('id="pregatite"') && pag.corp.includes("Scoate la client →") && pag.corp.includes("Scoate în fulfillment →") && pag.corp.includes(`action="/stocuri/ct-park/gata/palet/${gF.id}/renunta"`));
  bine("„Pregătite”: fiecare are „Pune pe raft”, care duce la scaner", pag.corp.includes(`href="/stocuri/ct-park/scaner/intrare/palet/${gC.id}"`) && /data-pregatit-pe-raft/.test(pag.corp));
  {
    // Pus pe raft, paletul rămâne rezervat pentru ieșire, cu adresa locului.
    const locR = locLiber([loc1.id, loc2.id, loc3.id]);
    // Pus înapoi pe raft prin scaner, paletul nu mai e pregătit (testat în test-ct-scaner).
    // Aici: un palet pregătit care stă totuși pe raft apare cu locul lui.
    q(`INSERT INTO ct_ocupari (palet_id, loc_id) VALUES (${gC.id}, ${locR.id})`);
    const dupa = (await GP.pregatite()).find((g) => g.id === gC.id) || {};
    egal("pregătit și pe raft: în listă cu locul scris", [dupa.destinatie, dupa.comanda_id, dupa.adrese], ["comanda", CMD_SPLIT, locR.adresa]);
    const pagR = await cer("get", "/stocuri/ct-park/intrare", DEP);
    bine("…iar pe pagină scrie „pe <loc>” și butonul devine „Mută pe alt loc”, fără „Renunță” la el", pagR.corp.includes(`pe <strong>${locR.adresa}</strong>`) && pagR.corp.includes("Mută pe alt loc") && !pagR.corp.includes(`/stocuri/ct-park/gata/palet/${gC.id}/renunta`));
    q(`DELETE FROM ct_ocupari WHERE palet_id = ${gC.id}`);
  }
  r = await cer("post", `/stocuri/ct-park/gata/palet/${gF.id}/renunta`, DEP);
  bine("„Renunță” desface paletul de fulfillment", /s-a desfăcut/.test(parametri(r).gata_ok || "") && !unul(`SELECT id FROM ct_paleti WHERE id = ${gF.id}`), unde(r));
  egal("…iar cantitatea lui e din nou de alocat", await ramasS(), 50);
  const palRaft = Number(unul(`SELECT id FROM ct_paleti WHERE receptie_linie_id = ${lS} AND iesire_plan IS NULL`));
  r = await cer("post", `/stocuri/ct-park/gata/palet/${palRaft}/pe-stoc`, DEP);
  bine("paletul care nu e pregătit pentru ieșire nu are ce întoarce pe stoc", /nu e unul pregătit/.test(parametri(r).gata_eroare || ""), unde(r));
  {
    // „Întoarce pe stoc" (Vali, 14.12.2026): paletul rămâne, doar nu mai pleacă.
    const inainte = await ramasS();
    await aloca({ q_fulfillment: "4" });
    const pF = (await GP.pregatite()).find((g) => g.destinatie === "fulfillment" && g.cantitate === 4) || {};
    bine("pe pagină, paletul pregătit are și „Întoarce pe stoc”", (await cer("get", "/stocuri/ct-park/intrare", DEP)).corp.includes(`action="/stocuri/ct-park/gata/palet/${pF.id}/pe-stoc"`));
    r = await cer("post", `/stocuri/ct-park/gata/palet/${pF.id}/pe-stoc`, DEP);
    const dupa = q(`SELECT iesire_plan, iesire_comanda_id, cantitate, data_iesire FROM ct_paleti WHERE id = ${pF.id}`)[0] || {};
    egal("„Întoarce pe stoc”: paletul rămâne întreg, fără ieșire aleasă", [/rămâne pe stoc/.test(parametri(r).gata_ok || ""), dupa.iesire_plan, dupa.iesire_comanda_id, Number(dupa.cantitate), dupa.data_iesire], [true, null, null, 4, null]);
    bine("…nu mai e la „Pregătite”, ci la paleții fără loc pe raft", !(await GP.pregatite()).some((g) => g.id === pF.id) && (await require("./lib/ct-scaner").faraLoc("toate")).some((x) => Number(x.id) === pF.id));
    egal("…iar cantitatea lui NU se întoarce în lista de alocat (marfa e pe palet)", await ramasS(), inainte - 4);
    q(`DELETE FROM ct_palet_linii WHERE palet_id = ${pF.id}`); q(`DELETE FROM ct_paleti WHERE id = ${pF.id}`);
    egal("curat: cantitatea e iar de alocat", await ramasS(), inainte);
  }
  r = await cer("post", `/stocuri/ct-park/gata/palet/${palRaft}/renunta`, DEP);
  bine("paletul pus pe raft nu se desface de aici", /nu e unul pregătit/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await aloca({ q_fulfillment: "50" });
  bine("o singură ieșire: se deschide direct ieșirea", unde(r).startsWith("/stocuri/ct-park/iesire?") && /destinatie=fulfillment/.test(unde(r)), unde(r));
  egal("totul alocat: rândul iese din listă", await ramasS(), undefined);

  // ------------------------------------------------------------------------
  console.log("\n11. Alocare pe cantități dintr-o cerere");
  q(`INSERT INTO aprovizionari (id, comanda_id, produs_id, cantitate, sursa, status, creata_la) VALUES (97750, ${CMD_SPLIT}, ${P2}, 40, 'productie', 'gata', '${azi()}')`);
  r = await cer("post", "/stocuri/ct-park/gata/cerere/97750/aloca", DEP, { body: { q_client: "15", comanda_id: String(CMD_SPLIT), q_fulfillment: "5" } });
  bine("două ieșiri: înapoi la listă, cu mesaj", /Pregătit: 15 buc la client, 5 buc în fulfillment/.test(parametri(r).gata_ok || "") && /#pregatite$/.test(unde(r)), unde(r));
  egal("paleții legați de cerere", q(`SELECT cantitate, iesire_plan FROM ct_paleti WHERE aprovizionare_id = 97750 ORDER BY id`).map((x) => [Number(x.cantitate), x.iesire_plan]), [[15, "comanda"], [5, "fulfillment"]]);
  egal("în listă rămân 20 din cerere", ((await GP.lista()).find((x) => x.fel === "cerere" && x.id === 97750) || {}).ramas, 20);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE aprovizionare_id = 97750)`);
  q(`DELETE FROM ct_paleti WHERE aprovizionare_id = 97750`);
  q(`DELETE FROM aprovizionari WHERE id = 97750`);

  // ------------------------------------------------------------------------
  // Vali, 10.11.2026: „Cantitatea recepționată poate fi mai mare decât cea din
  // comandă și se salvează cantitatea din recepție."
  console.log("\n12. A venit mai mult decât era de alocat: cu bifa, se salvează cantitatea scrisă");
  const RECM = require(path.join(RAD, "modules", "receptie.js"));
  const rPeste = Number(unul(`INSERT INTO receptii (numar, sursa, data, stare) VALUES ('TGP-PESTE', 'productie', '${azi()}', 'asteptata') RETURNING id`));
  const lP = Number(unul(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, um, stare) VALUES (${rPeste}, ${P2}, 100, 'buc', 'de_primit') RETURNING id`));
  const alocaP = (body) => cer("post", `/stocuri/ct-park/gata/receptie/${lP}/aloca`, DEP, { body });
  const paletiP = (lid) => q(`SELECT cantitate, iesire_plan FROM ct_paleti WHERE receptie_linie_id = ${lid} ORDER BY id`).map((x) => [Number(x.cantitate), x.iesire_plan]);
  const primitP = (lid) => Number(unul(`SELECT cantitate_primita FROM receptii_linii WHERE id = ${lid}`));
  const ramasP = async (lid) => ((await GP.lista()).find((x) => x.fel === "receptie" && x.id === lid) || {}).ramas;
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  const formP = (() => { const i = pag.corp.indexOf(`action="/stocuri/ct-park/gata/receptie/${lP}/aloca"`); return i < 0 ? "" : pag.corp.slice(i, pag.corp.indexOf("</form>", i)); })();
  bine("formularul de alocare are bifa „a venit mai mult”", /<input type="checkbox" name="peste" value="1"/.test(formP) && /a venit mai mult decât scrie aici — se salvează cantitatea pe care o scriu/.test(formP), formP.slice(-420));
  r = await alocaP({ q_client: "70", comanda_id: String(CMD_SPLIT), q_fulfillment: "50" });
  bine("120 din 100, fără bifă: mesajul spune ce să faci, nimic făcut", /Ai împărțit 120 buc, dar sunt de alocat doar 100 buc\. Dacă a venit mai mult, bifează „a venit mai mult” și trimite din nou: se salvează cantitatea scrisă de tine\./.test(parametri(r).gata_eroare || "") && paletiP(lP).length === 0, unde(r));
  r = await alocaP({ q_client: "70", comanda_id: String(CMD_SPLIT), q_fulfillment: "50", peste: "0" });
  bine("o bifă cu altă valoare decât „1” nu e bifă", /sunt de alocat doar 100 buc/.test(parametri(r).gata_eroare || "") && paletiP(lP).length === 0, unde(r));
  r = await alocaP({ q_client: "70", comanda_id: String(CMD_SPLIT), q_fulfillment: "50", peste: "1" });
  egal("cu bifa: 70 la client și 50 în fulfillment", paletiP(lP), [[70, "comanda"], [50, "fulfillment"]]);
  egal("…recepția ia cantitatea de pe paleți (120 din 100 anunțate), iar rândul iese din listă", [primitP(lP), await ramasP(lP)], [120, undefined]);
  // Livrarea directă, chemată ca funcție: peste rest doar cu „peste” și cu o cantitate.
  let ld = await RECM.livrareDirecta(DEP, rPeste, lP, "fulfillment", "", "5");
  bine("când totul e pus, livrarea directă e refuzată", /deja pus în CT-Park sau plecat/.test(ld.eroare || "") && paletiP(lP).length === 2, JSON.stringify(ld));
  ld = await RECM.livrareDirecta(DEP, rPeste, lP, "fulfillment", "", null, { peste: true });
  bine("…și cu „peste”, dar fără cantitate: tot refuzată, n-are ce pleca", /deja pus în CT-Park sau plecat/.test(ld.eroare || "") && paletiP(lP).length === 2, JSON.stringify(ld));
  ld = await RECM.livrareDirecta(DEP, rPeste, lP, "fulfillment", "", "5", { peste: true });
  egal("…cu „peste” și cu o cantitate: pleacă, iar recepția urcă la 125", [ld.ok, ld.cantitate, paletiP(lP).length, primitP(lP)], [true, 5, 3, 125]);
  // Partea de raft: Intrarea se deschide cu cantitatea scrisă, nu cu restul.
  const rPeste2 = Number(unul(`INSERT INTO receptii (numar, sursa, data, stare) VALUES ('TGP-PESTE2', 'productie', '${azi()}', 'asteptata') RETURNING id`));
  const lP2 = Number(unul(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, um, stare) VALUES (${rPeste2}, ${P2}, 40, 'buc', 'de_primit') RETURNING id`));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lP2}/aloca`, DEP, { body: { q_raft: "55" } });
  bine("55 pe raft din 40, fără bifă: mesaj", /Ai împărțit 55 buc, dar sunt de alocat doar 40 buc/.test(parametri(r).gata_eroare || ""), unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lP2}/aloca`, DEP, { body: { q_raft: "55", peste: "1" } });
  egal("cu bifa: se deschide Intrarea, cu cantitatea scrisă și cu semnul că e peste", unde(r), `/stocuri/ct-park/intrare?receptie_linie=${lP2}&cantitate=55&peste=1`);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: parametri(r) });
  bine("…completată cu 55, nu cu 40", /name="loc_cantitate\[\]" value="55"/.test(pag.corp), (pag.corp.match(/name="loc_cantitate\[\]"[^>]*/) || [])[0]);
  bine("…și spune că e mai mult decât a rămas din rând", /Pe raft pui acum <strong>55 buc<\/strong>, mai mult decât a rămas din rând: recepția ia cantitatea de pe paleți\./.test(pag.corp));
  // Livrarea directă, chemată fără „peste": cantitatea cerută nu trece de ce a rămas.
  ld = await RECM.livrareDirecta(DEP, rPeste2, lP2, "fulfillment", "", "41");
  bine("livrarea directă fără „peste”: 41 din 40 e refuzat, fără palet", /Mai sunt doar 40 buc de alocat pe rândul ăsta/.test(ld.eroare || "") && paletiP(lP2).length === 0, JSON.stringify(ld));
  ld = await RECM.livrareDirecta(DEP, rPeste2, lP2, "fulfillment", "", "41", { peste: false });
  bine("…la fel cu „peste” stins", /Mai sunt doar 40 buc/.test(ld.eroare || "") && paletiP(lP2).length === 0, JSON.stringify(ld));
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { receptie_linie: String(lP2), cantitate: "55" } });
  bine("fără semn, cantitatea venită din alocare rămâne cel mult restul", /name="loc_cantitate\[\]" value="40"/.test(pag.corp) && !/mai mult decât a rămas din rând/.test(pag.corp), (pag.corp.match(/name="loc_cantitate\[\]"[^>]*/) || [])[0]);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP, { query: { receptie_linie: String(lP2), cantitate: "25", peste: "1" } });
  bine("sub rest, semnul nu schimbă nimic: 25, cu restul rămas în listă", /name="loc_cantitate\[\]" value="25"/.test(pag.corp) && /Pe raft pui acum <strong>25 buc<\/strong>; restul rămâne/.test(pag.corp) && !/mai mult decât a rămas din rând/.test(pag.corp));

  // ------------------------------------------------------------------------
  console.log("\n13. Direct în producție, pe o comandă de producție");
  // Vali, 17.12.2026: „Aici să poți da și direct în producție, sper să nu strice ceva; recepția se va face în
  // Procurement și acolo să am datele pentru notele contabile neapărat."
  const rFz = Number(unul(`INSERT INTO receptii (numar, sursa, partener_id, document_extern, data, stare, finalizata_la) VALUES ('TGP-FURN-DP', 'furnizor', ${FURNIZOR}, 'FACT 77', '${azi()}', 'finalizata', '${azi()} 08:00:00') RETURNING id`));
  const lFz = Number(unul(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, stare, conditie, pret_unitar, lot) VALUES (${rFz}, ${P3}, 100, 100, 'buc', 'primita', 'bun', 3.2, 'LOT-DP') RETURNING id`));
  const lFara = Number(unul(`INSERT INTO receptii_linii (receptie_id, produs_text, cantitate_asteptata, cantitate_primita, um, stare, conditie) VALUES (${rFz}, 'TGP granulă fără preț', 50, 50, 'kg', 'primita', 'bun') RETURNING id`));
  const paletiL = (lid) => q(`SELECT id, cantitate, iesire_plan, iesire_productie_id, pret_unitar, lot, receptie_id, data_iesire FROM ct_paleti WHERE receptie_linie_id = ${lid} ORDER BY id`);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  const formDP = (() => { const i = pag.corp.indexOf(`action="/stocuri/ct-park/gata/receptie/${lFz}/aloca"`); return i < 0 ? "" : pag.corp.slice(i, pag.corp.indexOf("</form>", i)); })();
  bine("formularul de alocare are „Direct în producție”, cu comenzile de producție în lucru", formDP.includes('name="q_productie"') && formDP.includes('name="comanda_productie_id"') && formDP.includes(`<option value="${CP_SPLIT}">TGP-CP-3`), formDP.slice(0, 300));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFz}/aloca`, DEP, { body: { q_productie: "30" } });
  bine("fără comanda de producție: mesaj, niciun palet", /Alege comanda de producție/.test(parametri(r).gata_eroare || "") && paletiL(lFz).length === 0, unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFz}/aloca`, DEP, { body: { q_productie: "30", comanda_productie_id: "999999" } });
  bine("o comandă de producție care nu e în lucru: mesaj, niciun palet", /nu mai e în lucru/.test(parametri(r).gata_eroare || "") && paletiL(lFz).length === 0, unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFz}/aloca`, AGENT, { body: { q_productie: "30", comanda_productie_id: String(CP_SPLIT) } });
  bine("cine n-are Intrare marfă nu dă nimic în producție", unde(r) === "/stocuri/ct-park" && paletiL(lFz).length === 0);
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFara}/aloca`, DEP, { body: { q_productie: "10", comanda_productie_id: String(CP_SPLIT) } });
  bine("materia fără preț de intrare nu pleacă în producție: mesaj, niciun palet", /n-are preț de intrare/.test(parametri(r).gata_eroare || "") && paletiL(lFara).length === 0, unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFara}/aloca`, DEP, { body: { q_fulfillment: "10" } });
  bine("…dar spre fulfillment pleacă și fără preț, ca până acum", /\/stocuri\/ct-park\/iesire/.test(unde(r)) && paletiL(lFara).length === 1, unde(r));
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFz}/aloca`, DEP, { body: { q_productie: "30", comanda_productie_id: String(CP_SPLIT) } });
  let pDP = paletiL(lFz);
  egal("30 buc direct în producție: un palet fără loc, legat de recepție, cu prețul și lotul ei, pentru comanda aleasă",
    pDP.map((x) => [Number(x.cantitate), x.iesire_plan, Number(x.iesire_productie_id), Number(x.pret_unitar), x.lot, Number(x.receptie_id), x.data_iesire]), [[30, "productie", CP_SPLIT, 3.2, "LOT-DP", rFz, null]]);
  egal("…și se deschide ieșirea cu paletul bifat, spre producție, pe comanda aleasă", [unde(r).split("?")[0], parametri(r).palet, parametri(r).destinatie, parametri(r).comanda_productie_id], ["/stocuri/ct-park/iesire", String(pDP[0].id), "productie", String(CP_SPLIT)]);
  egal("din rând rămân 70 de alocat", (await GP.randReceptie(lFz)).ramas, 70);
  let preg = (await GP.pregatite()).find((x) => x.id === Number(pDP[0].id));
  egal("până pleacă, stă la „Pregătite pentru ieșire”, cu comanda de producție", [preg && preg.destinatie, preg && preg.productie_id, preg && preg.productie_numar, preg && /comanda_productie_id=97733/.test(preg.iesire)], ["productie", CP_SPLIT, "TGP-CP-3", true]);
  pag = await cer("get", "/stocuri/ct-park/intrare", DEP);
  bine("…cu butonul „Dă în producție” și numărul comenzii", pag.corp.includes("Dă în producție →") && /în producție: (<a [^>]*>)?TGP-CP-3/.test(pag.corp));
  r = await cer("post", "/stocuri/ct-park/iesire", DEP, { body: { paleti: [String(pDP[0].id)], destinatie: "productie", comanda_productie_id: String(CP_SPLIT) } });
  const iesDP = q(`SELECT destinatie, comanda_productie_id FROM ct_iesiri WHERE palet_id = ${pDP[0].id}`)[0];
  egal("ieșirea rămâne scrisă pe comanda de producție", [iesDP && iesDP.destinatie, iesDP && Number(iesDP.comanda_productie_id), paletiL(lFz)[0].data_iesire !== null], ["productie", CP_SPLIT, true]);
  const costDP = await require(path.join(RAD, "lib", "cost-loturi.js")).productie(CP_SPLIT);
  egal("costul comenzii de producție ia materia la prețul recepției: 30 × 3,20 = 96 lei, lotul recepției", [costDP.materie, costDP.loturi.map((l) => [l.lot, l.pret, l.cantitate])], [96, [["LOT-DP", 3.2, 30]]]);
  const valRec = q(`SELECT SUM(COALESCE(p.cantitate_intrare, p.cantitate) * COALESCE(p.pret_unitar, 0)) AS v FROM ct_paleti p WHERE p.receptie_id = ${rFz} AND p.receptie_linie_id = ${lFz}`)[0];
  egal("paletul rămâne al recepției, cu valoarea lui: nota recepției are din ce se face (96 lei)", Math.round(Number(valRec.v) * 100) / 100, 96);
  // Împreună cu celelalte: producție + raft din aceeași trimitere.
  r = await cer("post", `/stocuri/ct-park/gata/receptie/${lFz}/aloca`, DEP, { body: { q_productie: "20", comanda_productie_id: String(CP_SPLIT), q_raft: "50" } });
  egal("20 în producție și 50 pe raft: paletul de producție se face, apoi se deschide Intrarea cu 50", [unde(r), paletiL(lFz).filter((x) => x.iesire_plan === "productie" && !x.data_iesire).map((x) => Number(x.cantitate))], [`/stocuri/ct-park/intrare?receptie_linie=${lFz}&cantitate=50`, [20]]);
  // Renunțarea: cantitatea se întoarce în lista de alocat.
  const p20 = paletiL(lFz).find((x) => x.iesire_plan === "productie" && !x.data_iesire);
  r = await cer("post", `/stocuri/ct-park/gata/palet/${p20.id}/renunta`, DEP);
  egal("„Renunță” desface paletul pregătit pentru producție: iar 70 de alocat", [/gata_ok=/.test(unde(r)), (await GP.randReceptie(lFz)).ramas], [true, 70]);
  // Din cerere (fără recepție): la fel, cu prețul obligatoriu.
  r = await cer("post", `/stocuri/ct-park/gata/cerere/${A_VECHE2}/aloca`, DEP, { body: { q_productie: "5", comanda_productie_id: String(CP_SPLIT) } });
  const pCer = q(`SELECT cantitate, iesire_plan, iesire_productie_id FROM ct_paleti WHERE aprovizionare_id = ${A_VECHE2} AND iesire_plan = 'productie'`);
  egal("și dintr-o cerere a depozitului: palet pentru producție, pe comanda aleasă", [pCer.map((x) => [Number(x.cantitate), Number(x.iesire_productie_id)]), parametri(r).destinatie, parametri(r).comanda_productie_id], [[[5, CP_SPLIT]], "productie", String(CP_SPLIT)]);

  curata();
  console.log(esecuri ? `\n${esecuri} EȘECURI` : "\nTOATE BUNE");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => {
  console.error(e);
  try { curata(); } catch (_) {}
  process.exit(1);
});
