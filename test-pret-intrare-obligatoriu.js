"use strict";
// Pretul de intrare obligatoriu la receptie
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
for (const m of ["pret-intrare"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- prețul de intrare obligatoriu la recepție; factura cu alt preț ----
const PI = require(path.join(RAD, "lib", "pret-intrare.js"));
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const ADMIN = { id: 97821, nume: "Vali", rol: "admin", email: "v.pi@test.ro" };
const ACHIZ = { id: 97822, nume: "Ana Achiziții", rol: "achizitii", email: "a.pi@test.ro" };
const AGENT = { id: 97823, nume: "Ion Agent", rol: "vanzari", email: "i.pi@test.ro", sectiuni: "/crm" };
const FZ = 97831, PA = 97841, PB = 97842;
const R1 = 97851, R2 = 97852, R3 = 97853;
const C0 = "/procurement/pret-intrare";

function curata() {
  for (const s of [
    "DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 97821 AND 97829",
    "DELETE FROM pret_intrare_diferente WHERE receptie_id BETWEEN 97851 AND 97859",
    "DELETE FROM receptii_istoric WHERE receptie_id BETWEEN 97851 AND 97859",
    "DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod LIKE 'TSTPI%')",
    "DELETE FROM ct_paleti WHERE cod LIKE 'TSTPI%'",
    "DELETE FROM miscari_stoc WHERE produs_id IN (97841, 97842)",
    "DELETE FROM receptii_linii WHERE receptie_id BETWEEN 97851 AND 97859",
    "DELETE FROM receptii WHERE id BETWEEN 97851 AND 97859",
    "DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = 97831)",
    "DELETE FROM facturi WHERE partener_id = 97831",
    "DELETE FROM produse WHERE id IN (97841, 97842)",
    "DELETE FROM parteneri WHERE id = 97831",
    "DELETE FROM utilizatori WHERE id BETWEEN 97821 AND 97829",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
const linie = (id) => q("SELECT pret_unitar, pret_din, pret_acceptat_de, pret_acceptat_la, pret_nota FROM receptii_linii WHERE id = ?", [id])[0];
function factura(doc, linii) {
  ex(`INSERT INTO facturi (serie, partener_id, directie, status, data_emiterii, sursa_import, document_extern, moneda) VALUES ('', ${FZ}, 'achizitie', 'emisa', '2098-10-06', 'smartbill', '${doc}', 'RON')`);
  const id = Number(unul("SELECT MAX(id) FROM facturi WHERE partener_id = ? AND document_extern = ?", [FZ, doc]));
  for (const [den, cant, pret] of linii) ex(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, '${den}', ${cant}, ${pret}, 21)`);
  return id;
}

(async () => {
  curata();
  console.log("\nPotrivirea rândurilor, fără bază de date:");
  const LF = [{ id: 1, denumire: "Folie stretch 23 mic", cantitate: 250, pret_unitar: 4.2 }, { id: 2, denumire: "Paleți lemn", cantitate: 10, pret_unitar: 25 }, { id: 3, produs_id: 77, denumire: "Bandă", cantitate: 36, pret_unitar: 3 }];
  egal("după produsul din nomenclator", PI.randulFacturii({ produs_id: 77, produs: "altceva", cantitate: 1 }, LF, 3).id, 3);
  egal("după același nume", PI.randulFacturii({ produs: "FOLIE STRETCH 23 MIC", cantitate: 999 }, LF, 3).id, 1);
  egal("după cantitate, când doar un rând o are", PI.randulFacturii({ produs: "Europalet", cantitate: 10 }, LF, 3).id, 2);
  egal("nimic sigur: fără potrivire", PI.randulFacturii({ produs: "Necunoscut", cantitate: 5 }, LF, 3), null);
  egal("un rând aici, un rând acolo", PI.randulFacturii({ produs: "Orice", cantitate: 5 }, [LF[0]], 1).id, 1);
  egal("rândul generic nu e un rând", PI.randulFacturii({ produs: "Orice", cantitate: 1 }, [{ id: 9, denumire: "Conform document Fact X (import SmartBill, fără detaliu pe produse)", cantitate: 1, pret_unitar: 100 }], 1), null);
  egal("diferența: sub 1% nu contează, peste da", [PI.difera(4, 4.03), PI.difera(4, 4.2), PI.difera(4, 3.6), PI.difera(0, 5)], [null, 5, -10, null]);

  console.log("\nLa finalizare:");
  ex(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (97821,'Vali','v.pi@test.ro','x','y','admin'), (97822,'Ana Achiziții','a.pi@test.ro','x','y','achizitii'), (97823,'Ion Agent','i.pi@test.ro','x','y','vanzari')`);
  ex(`INSERT INTO parteneri (id, nume, cui, tip) VALUES (${FZ}, 'FURNIZOR PI TEST SRL', 'RO97831', 'furnizor')`);
  ex(`INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (${PA}, 'TSTPIA', 'TSTPI Folie stretch', 'rola', 1), (${PB}, 'TSTPIB', 'TSTPI Bandă adezivă', 'buc', 1)`);
  ex(`INSERT INTO receptii (id, numar, sursa, stare, partener_id, document_extern, data) VALUES
      (${R1}, 'REC-PI-1', 'furnizor', 'in_lucru', ${FZ}, 'AVZ 100', '2098-10-05'),
      (${R2}, 'REC-PI-2', 'furnizor', 'in_lucru', ${FZ}, 'Fact TSTPI-77', '2098-10-05'),
      (${R3}, 'REC-PI-3', 'retur_client', 'in_lucru', NULL, NULL, '2098-10-05')`);
  ex(`INSERT INTO receptii_linii (receptie_id, produs_id, cantitate_asteptata, cantitate_primita, um, pret_unitar, stare, comanda_furnizor_linie_id) VALUES
      (${R1}, ${PA}, 250, 250, 'rola', 4, 'primita', 555001),
      (${R1}, ${PB}, 36, 36, 'buc', NULL, 'primita', NULL),
      (${R2}, ${PA}, 100, 100, 'rola', NULL, 'primita', NULL),
      (${R3}, ${PB}, 5, 5, 'buc', NULL, 'primita', NULL)`);
  const L = (rec, prod) => Number(unul("SELECT id FROM receptii_linii WHERE receptie_id = ? AND produs_id = ?", [rec, prod]));
  let r = await PI.inainteDeFinalizare(R1, ACHIZ);
  bine("rând primit fără preț: recepția nu se finalizează, cu mesaj scurt", !r.ok && /Fără preț de intrare/.test(r.eroare) && /TSTPI Bandă/.test(r.eroare) && r.eroare.length <= 220, r.eroare);
  egal("nimic nu s-a scris ca acceptat cât e refuzată", linie(L(R1, PA)).pret_acceptat_de, null);
  ex(`UPDATE receptii_linii SET pret_unitar = 3 WHERE id = ${L(R1, PB)}`);
  r = await PI.inainteDeFinalizare(R1, ACHIZ);
  egal("cu preț pe toate rândurile trece", r.ok, true);
  egal("prețul din comandă e ținut ca atare, acceptat de cine finalizează", [linie(L(R1, PA)).pret_din, linie(L(R1, PA)).pret_acceptat_de, Boolean(linie(L(R1, PA)).pret_acceptat_la)], ["comanda", "Ana Achiziții", true]);
  egal("prețul scris de om e „manual”", [linie(L(R1, PB)).pret_din, linie(L(R1, PB)).pret_acceptat_de], ["manual", "Ana Achiziții"]);
  // Marfa venită cu factură: prețul se ia de pe ea.
  const f77 = factura("Fact TSTPI-77", [["TSTPI Folie stretch", 100, 4.5]]);
  r = await PI.inainteDeFinalizare(R2, ACHIZ);
  egal("prețul vine de pe factura cu numărul de pe recepție", [r.ok, Number(linie(L(R2, PA)).pret_unitar), linie(L(R2, PA)).pret_din, linie(L(R2, PA)).pret_nota], [true, 4.5, "factura", "prețul de pe factura Fact TSTPI-77"]);
  r = await PI.inainteDeFinalizare(R3, ACHIZ);
  egal("returul de la client nu cere preț", r.ok, true);
  // Din 15.12.2026: și recepția din producție, și cea făcută singură de ERP cer preț; ERP-ul îl propune singur.
  ex(`UPDATE receptii SET sursa = 'productie' WHERE id = ${R3}`);
  r = await PI.inainteDeFinalizare(R3, ACHIZ, { cere: false });
  const lp = linie(L(R3, PB));
  bine("producție fără cost: se propune ultimul preț de intrare al produsului", r.ok && Number(lp.pret_unitar) === 3 && lp.pret_din === "calculat" && /^calculat: ultimul preț de intrare al produsului, 05\.10\.2098/.test(lp.pret_nota), JSON.stringify([r, lp.pret_unitar, lp.pret_din, lp.pret_nota]));
  ex(`UPDATE receptii_linii SET pret_unitar = NULL, pret_din = NULL, pret_nota = NULL, pret_acceptat_de = NULL, pret_acceptat_la = NULL WHERE id = ${L(R3, PB)}`);
  ex(`UPDATE receptii_linii SET pret_unitar = NULL WHERE id = ${L(R1, PB)}`);
  r = await PI.inainteDeFinalizare(R3, ACHIZ, { cere: false });
  bine("fără nicio sursă de preț, nici recepția automată nu trece; motivul rămâne pe rând", !r.ok && /ERP-ul n-a găsit cost/.test(r.eroare) && /^fără cost: /.test(String(linie(L(R3, PB)).pret_nota)), JSON.stringify([r, linie(L(R3, PB)).pret_nota]));
  ex(`UPDATE receptii_linii SET pret_unitar = 3 WHERE id = ${L(R1, PB)}`);
  ex(`UPDATE receptii_linii SET pret_nota = NULL WHERE id = ${L(R3, PB)}`);
  ex(`UPDATE receptii SET sursa = 'retur_client' WHERE id = ${R3}`);

  console.log("\nFactura cu alt preț:");
  ex(`UPDATE receptii SET stare = 'finalizata', finalizata_la = '2098-10-05 12:00:00', document_extern = 'Fact TSTPI-88' WHERE id = ${R1}`);
  ex(`UPDATE receptii SET stare = 'finalizata', finalizata_la = '2098-10-05 12:00:00' WHERE id = ${R2}`);
  ex(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, pret_sursa, receptie_id, receptie_linie_id) VALUES
      ('TSTPI-1', ${PA}, 'TSTPI Folie stretch', 125, 125, 'rola', '2098-10-05', 'L1', 4, 'prețul din recepție', ${R1}, ${L(R1, PA)}),
      ('TSTPI-2', ${PA}, 'TSTPI Folie stretch', 125, 125, 'rola', '2098-10-05', 'L2', 4.11, 'scris de mână pe palet', ${R1}, ${L(R1, PA)})`);
  const f88 = factura("Fact TSTPI-88", [["TSTPI Folie stretch", 250, 4.2], ["TSTPI Bandă adezivă", 36, 3.01]]);
  let noi = await PI.verificaFacturi();
  egal("o singură diferență: folia (+5%); banda e sub 1%", [noi, q("SELECT produs, pret_receptie, pret_factura, stare, pret_din FROM pret_intrare_diferente WHERE receptie_id = ?", [R1]).map((d) => [d.produs, Number(d.pret_receptie), Number(d.pret_factura), d.stare, d.pret_din])], [1, [["TSTPI Folie stretch", 4, 4.2, "de_ales", "comanda"]]]);
  egal("recepția cu prețul luat de pe factură nu dă diferență", Number(unul("SELECT COUNT(*) FROM pret_intrare_diferente WHERE receptie_id = ?", [R2])), 0);
  const an = q("SELECT utilizator_id, titlu, mesaj, legatura FROM anunturi_utilizator WHERE utilizator_id BETWEEN 97821 AND 97829 ORDER BY utilizator_id");
  egal("anunțul pleacă la administrator și la achiziții, nu și la agent", an.map((a) => Number(a.utilizator_id)), [97821, 97822]);
  bine("anunțul spune ce diferă și duce la pagina de ales", an[0].titlu === "Prețul de pe factură diferă de cel din comandă" && /4,00 lei din comandă/.test(an[0].mesaj) && /4,20 lei pe factura Fact TSTPI-88/.test(an[0].mesaj) && /\+5%/.test(an[0].mesaj) && an[0].legatura === C0, JSON.stringify(an[0]));
  egal("a doua verificare nu mai scrie nimic", [await PI.verificaFacturi(), Number(unul("SELECT COUNT(*) FROM pret_intrare_diferente WHERE receptie_id = ?", [R1]))], [0, 1]);

  console.log("\nPagina și alegerea:");
  const dif = Number(unul("SELECT id FROM pret_intrare_diferente WHERE receptie_id = ?", [R1]));
  let pg = await cer("get", C0, ACHIZ);
  bine("pagina arată diferența, cu cele două butoane", pg.cod === 200 && /data-de-ales>1</.test(pg.corp) && pg.corp.includes('data-alege="comanda"') && pg.corp.includes('data-alege="factura"') && pg.corp.includes("TSTPI Folie stretch") && pg.corp.includes("Fact TSTPI-88"), pg.cod);
  pg = await cer("get", C0, AGENT);
  bine("agentul nu intră", pg.cod === 302);
  let rp = await cer("post", `${C0}/${dif}/alege`, AGENT, { body: { ce: "factura" } });
  egal("și nu poate alege", unul("SELECT stare FROM pret_intrare_diferente WHERE id = ?", [dif]), "de_ales");
  rp = await cer("post", `${C0}/${dif}/alege`, ACHIZ, { body: { ce: "altceva" } });
  egal("alegere greșită: nimic", unul("SELECT stare FROM pret_intrare_diferente WHERE id = ?", [dif]), "de_ales");
  rp = await cer("post", `${C0}/${dif}/alege`, ACHIZ, { body: { ce: "factura" } });
  const d2 = q("SELECT stare, ales, ales_de, ales_la FROM pret_intrare_diferente WHERE id = ?", [dif])[0];
  egal("alegerea ține minte ce, cine și când", [d2.stare, d2.ales, d2.ales_de, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(d2.ales_la)], ["ales", "factura", "Ana Achiziții", true]);
  const l1 = linie(L(R1, PA));
  bine("rândul recepției are prețul de pe factură, cu urma lui", Number(l1.pret_unitar) === 4.2 && l1.pret_din === "factura" && l1.pret_acceptat_de === "Ana Achiziții" && /prețul de pe factura Fact TSTPI-88, ales de Ana Achiziții/.test(l1.pret_nota), JSON.stringify(l1));
  egal("paletul cu prețul recepției îl ia pe cel nou; cel scris de mână rămâne", q("SELECT cod, pret_unitar FROM ct_paleti WHERE cod LIKE 'TSTPI%' ORDER BY cod").map((p) => [p.cod, Number(p.pret_unitar)]), [["TSTPI-1", 4.2], ["TSTPI-2", 4.11]]);
  egal("schimbarea e în istoricul recepției", q("SELECT ce, vechi, nou, cine FROM receptii_istoric WHERE receptie_id = ?", [R1]).map((x) => [x.ce, x.vechi, x.nou, x.cine]), [["preț unitar", "4", "4,2", "Ana Achiziții"]]);
  bine("mesajul spune ce s-a făcut", /cel de pe factura Fact TSTPI-88: 4,2 lei, trecut și pe 1 palet/.test(decodeURIComponent(unde(rp))), decodeURIComponent(unde(rp)));
  rp = await cer("post", `${C0}/${dif}/alege`, ADMIN, { body: { ce: "comanda" } });
  bine("a doua alegere nu mai schimbă nimic", /deja ales de Ana Achiziții/.test(decodeURIComponent(unde(rp))) && Number(linie(L(R1, PA)).pret_unitar) === 4.2, decodeURIComponent(unde(rp)));
  egal("după alegere nu mai apare ca diferență nouă", await PI.verificaFacturi(), 0);
  // „Rămâne cel din comandă”.
  ex(`UPDATE receptii_linii SET pret_unitar = 2.5, pret_din = 'comanda' WHERE id = ${L(R1, PB)}`);
  await PI.verificaFacturi();
  const dif2 = Number(unul("SELECT id FROM pret_intrare_diferente WHERE receptie_linie_id = ?", [L(R1, PB)]));
  rp = await cer("post", `${C0}/${dif2}/alege`, ADMIN, { body: { ce: "comanda" } });
  egal("rămâne prețul din comandă, acceptat de cine a ales", [Number(linie(L(R1, PB)).pret_unitar), linie(L(R1, PB)).pret_acceptat_de, unul("SELECT ales FROM pret_intrare_diferente WHERE id = ?", [dif2])], [2.5, "Vali", "comanda"]);
  pg = await cer("get", C0, ADMIN);
  bine("pagina le arată la „Alese”, cu cine și când", /data-de-ales>0</.test(pg.corp) && pg.corp.includes("cel de pe factură") && pg.corp.includes("cel din comandă") && pg.corp.includes("Ana Achiziții"));

  curata();
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
