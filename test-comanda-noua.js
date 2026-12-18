"use strict";
// Test pentru comanda nouă: clientul e obligatoriu, și ce a scris omul se
// întoarce cu el când salvarea e oprită.
//
// DE CE: lista de clienți n-avea rând gol, deci PRIMUL client din alfabet era
// ales din start. Un agent care uita să aleagă nu primea nicio eroare —
// comanda pleca, corectă în toate privințele în afară de firma pe care era
// trecută. Iar fără client de tot, inserarea crăpa cu 500 (partener_id e NOT
// NULL în bază), adică omul pierdea tot ce tastase.
//
// Rulează pe PostgreSQL real, prin psql (vezi test-depozit.js pentru de ce).
const path = require("path");
const Module = require("module");
const { execFileSync } = require("child_process");

const RAD = __dirname;
const ENV = Object.assign({}, process.env, {
  PGHOST: "127.0.0.1", PGPORT: "5433", PGUSER: "postgres", PGDATABASE: "erp",
});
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
let interogari = 0;
function q(sql, p) {
  interogari++;
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  let out;
  try { out = execFileSync("psql", ["-X", "--csv", "-c", s], { env: ENV, encoding: "utf8" }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 400) + "\n→ " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}
const exec = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

process.env.DATABASE_URL = "postgres://postgres@127.0.0.1:5433/erp";
const orig = Module._load;
Module._load = function (req) {
  if (req === "pg") return { Pool: function () { return { on: () => {}, query: async () => ({ rows: [] }) }; } };
  return orig.apply(this, arguments);
};
const db = require(path.join(RAD, "lib", "db.js"));
db.prepare = (sql) => ({
  all: async (...p) => q(sql, p),
  get: async (...p) => q(sql, p)[0] || null,
  run: async (...p) => { const r = q(sql, p); return { lastInsertRowid: r[0] && r[0].id ? Number(r[0].id) : undefined }; },
});

// Emailul de anunț nu pleacă nicăieri în test.
const mail = require(path.join(RAD, "lib", "mail.js"));
mail.trimite = async () => {};
mail.trimiteDeLa = async () => {};

const mod = require(path.join(RAD, "modules", "comenzi.js"));
const rute = { get: {}, post: {} };
mod.register({
  get: (p, h) => { if (!rute.get[p]) rute.get[p] = h; },
  post: (p, h) => { if (!rute.post[p]) rute.post[p] = h; },
});

const res = () => {
  const o = { cod: 0, antet: null, corp: "" };
  o.writeHead = (c, h) => { o.cod = c; o.antet = h; return o; };
  o.setHeader = () => {};
  o.end = (b) => { o.corp = b || ""; };
  return o;
};
const GABI = { id: 3, nume: "Gabriela", rol: "vanzari" };

async function cer(cale, { user = GABI, params = {}, query = {}, body = null, metoda = "get" } = {}) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("ruta lipsește: " + metoda.toUpperCase() + " " + cale);
  const r = res();
  await h({ user, params, query, body: body || {}, res: r, req: { url: cale } });
  return r;
}
const locatie = (r) => (r.antet && (r.antet.Location || r.antet.location)) || "";

let rele = 0;
const ok = (e) => console.log("  ok       " + e);
const rau = (e, d) => { console.log("  PROBLEMĂ " + e + (d ? ": " + d : "")); rele++; };
function egal(eticheta, avut, asteptat) {
  const a = JSON.stringify(avut), b = JSON.stringify(asteptat);
  if (a !== b) rau(eticheta, "am " + a + ", așteptam " + b); else ok(eticheta + " = " + b);
}
const cateComenzi = () => Number(q("SELECT COUNT(*) AS n FROM comenzi WHERE partener_id BETWEEN 96301 AND 96399")[0].n);

(async () => {
  for (const s of [
    "DELETE FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id BETWEEN 96301 AND 96399)",
    "DELETE FROM comenzi WHERE partener_id BETWEEN 96301 AND 96399",
    "DELETE FROM produse WHERE id BETWEEN 96401 AND 96499",
    "DELETE FROM parteneri WHERE id BETWEEN 96301 AND 96399",
    "INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (3,'Gabriela','gabi@test.ro','x','y','vanzari') ON CONFLICT (id) DO NOTHING",
    // Doi clienți: „AAA" ar fi fost ales din start de lista fără rând gol.
    `INSERT INTO parteneri (id, nume, cui, tip) VALUES
       (96301,'AAA PRIMUL DIN ALFABET SRL','RO-CN-1','client'),
       (96302,'ZZZ CLIENTUL ADEVARAT SRL','RO-CN-2','client')`,
    // Datele fără de care comanda nu se salvează (lib/comanda-date-client.js, 09.12.2026).
    "UPDATE parteneri SET reg_com = 'J40/7/2020', adresa = 'Str. Test 7, București', persoana_contact = 'Om Test', telefon = '0722 000 777' WHERE id IN (96301, 96302)",
    "INSERT INTO produse (id, cod, denumire, unitate_masura, pret_vanzare) VALUES (96401,'CN-1','Folie stretch de test','buc',10)",
  ]) exec(s);

  // --- formularul nu pornește cu niciun client ales --------------------------
  //
  // Clientul se caută acum, nu se derulează: lista nativă cu ~1.900 de firme
  // căuta doar după prima literă, deci un client din mijlocul alfabetului nu se
  // putea găsi. Bugul păzit aici — primul client din alfabet ales din start —
  // nu mai e posibil din construcție: căsuța de căutare pornește goală, iar
  // `partener_id` e gol până se alege din listă. Asta verificăm.
  let r = await cer("/comenzi/nou");
  if (!r.corp.includes('class="cauta-client"')) rau("clientul nu se caută — s-a întors lista derulantă");
  else ok("clientul se caută, pe nume sau CUI");
  if (/<select[^>]*name="partener_id"/.test(r.corp)) rau("a reapărut lista derulantă de clienți");
  else ok("nu mai există listă derulantă de clienți");
  if (!/<input type="hidden" name="partener_id" value="">/.test(r.corp))
    rau("formularul pornește cu un client deja ales", "partener_id ar trebui gol");
  else ok("niciun client nu e ales din start");
  if (!r.corp.includes("client-obligatoriu")) rau("formularul poate pleca fără client ales");
  else ok("nu pleacă până nu se alege un client din listă");
  // Ambii clienți sunt căutabili, nu doar cel de la începutul alfabetului.
  if (!(r.corp.includes("AAA PRIMUL DIN ALFABET SRL") && r.corp.includes("ZZZ CLIENTUL ADEVARAT SRL")))
    rau("nu toți clienții din bază sunt căutabili");
  else ok("toți clienții din bază sunt căutabili");

  // --- fără client nu se salvează --------------------------------------------
  r = await cer("/comenzi", {
    metoda: "post",
    body: { partener_id: "", numar: "CMD-1", observatii: "livrare la poartă",
            "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": ["12"] },
  });
  egal("fără client nu se salvează nimic", cateComenzi(), 0);
  if (!r.corp.includes("Alege clientul")) rau("nu spune de ce n-a mers", String(r.cod));
  else ok("spune limpede că trebuie ales clientul");
  if (/NaN|undefined</.test(r.corp.replace(/<script[\s\S]*?<\/script>/g, ""))) rau("NaN/undefined în pagină");

  // ce a scris omul se întoarce cu el
  for (const bucata of ["CMD-1", "livrare la poartă", 'value="5"', 'value="12"']) {
    if (!r.corp.includes(bucata)) rau("s-a pierdut ce tastase omul", bucata);
  }
  ok("numărul, observațiile și liniile se întorc cu formularul");

  // --- un client care nu există ----------------------------------------------
  r = await cer("/comenzi", {
    metoda: "post",
    body: { partener_id: "999999", "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": ["12"] },
  });
  egal("un client inexistent nu trece", cateComenzi(), 0);
  if (!r.corp.includes("nu mai există")) rau("nu spune că firma aleasă nu există");
  else ok("un client șters între timp e prins înainte de salvare");

  // --- fără nicio linie cu cantitate ------------------------------------------
  r = await cer("/comenzi", {
    metoda: "post",
    body: { partener_id: "96302", "produs_id[]": ["96401"], "cantitate[]": ["0"], "pret_unitar[]": ["12"] },
  });
  egal("o comandă goală nu se salvează", cateComenzi(), 0);
  if (!r.corp.includes("cel puțin o linie")) rau("nu spune că lipsesc liniile");
  else ok("o comandă fără nicio cantitate e oprită");

  // --- fără răspuns la livrarea parțială --------------------------------------
  //
  // Întrebarea se pune agentului la plasare, nu depozitului peste trei zile.
  // Radio-urile au `required`, dar asta e doar HTML: un POST venit din altă
  // parte trebuie oprit tot aici, altfel depozitul rămâne iar cu întrebarea
  // în brațe și comanda stă.
  if (!/name="livrare_partiala"/.test((await cer("/comenzi/nou")).corp))
    rau("formularul nu întreabă despre livrarea parțială");
  else ok("formularul întreabă despre livrarea parțială");

  r = await cer("/comenzi", {
    metoda: "post",
    body: { partener_id: "96302", numar: "CMD-FP",
            "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": ["12"] },
  });
  egal("fără răspuns la livrarea parțială nu se salvează", cateComenzi(), 0);
  if (!r.corp.includes("livrare parțială")) rau("nu spune că lipsește răspunsul despre livrarea parțială");
  else ok("spune limpede că lipsește răspunsul despre livrarea parțială");

  r = await cer("/comenzi", {
    metoda: "post",
    body: { partener_id: "96302", numar: "CMD-FP2", livrare_partiala: "poate", branding: "cash_machine",
            "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": ["12"] },
  });
  egal("un răspuns inventat nu trece drept „da”", cateComenzi(), 0);

  // Brandingul (Vali, 09.11.2026): „cu branding Cash Machine sau nepersonalizate",
  // obligatoriu, ca livrarea parțială.
  const formNou = (await cer("/comenzi/nou")).corp;
  if (!/name="branding" value="cash_machine" required/.test(formNou) || !/name="branding" value="nepersonalizat" required/.test(formNou))
    rau("formularul nu întreabă de branding");
  else ok("formularul întreabă de branding, obligatoriu");
  for (const br of [undefined, "", "altceva"]) {
    r = await cer("/comenzi", {
      metoda: "post",
      body: { partener_id: "96302", numar: "CMD-BR", livrare_partiala: "nu", livrare_mod: "intern", branding: br,
              "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": ["12"] },
    });
    egal(`fără branding ales (${JSON.stringify(br)}) nu se salvează`, cateComenzi(), 0);
  }
  if (!r.corp.includes("branding Cash Machine sau nepersonalizate")) rau("nu spune că lipsește brandingul");
  else ok("spune limpede că lipsește brandingul");
  if (!/name="branding" value="nepersonalizat" required>/.test(r.corp) || !/name="livrare_partiala" value="nu" required checked/.test(r.corp))
    rau("formularul întors nu păstrează ce era ales");
  else ok("formularul întors păstrează livrarea aleasă, cu brandingul de ales");

  // --- fără preț nu se salvează (Vali, 18.12.2026) -------------------------------
  // „Să nu se mai poată băga comenzi fără preț." Câmpul gol trecea drept 0.
  const complet = { partener_id: "96302", livrare_partiala: "nu", livrare_mod: "intern", branding: "cash_machine" };
  for (const [ce, pret] of [["gol", ""], ["zero", "0"], ["zero cu virgulă", "0,00"]]) {
    r = await cer("/comenzi", { metoda: "post", body: { ...complet, numar: "CMD-FARA", "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": [pret] } });
    egal(`cu prețul ${ce} nu se salvează`, cateComenzi(), 0);
  }
  if (!/Linia 1 nu are preț/.test(r.corp)) rau("nu spune care linie n-are preț", (r.corp.match(/class="flash[^>]*>[^<]{0,160}/) || [""])[0]);
  else ok("spune care linie n-are preț");
  if (!/name="cantitate\[\]"[^>]*value="5"/.test(r.corp)) rau("formularul întors nu păstrează ce a scris omul");
  else ok("formularul întors păstrează cantitatea scrisă");
  r = await cer("/comenzi", { metoda: "post", body: { ...complet, numar: "CMD-FARA2", "produs_id[]": ["96401", "96401"], "cantitate[]": ["5", "3"], "pret_unitar[]": ["12", ""] } });
  egal("o singură linie fără preț oprește toată comanda", cateComenzi(), 0);
  if (!/Linia 2 nu are preț/.test(r.corp)) rau("nu arată linia a doua");
  else ok("arată linia a doua, cea fără preț");
  // Linia fără cantitate nu e o linie: nu i se cere preț.
  r = await cer("/comenzi", { metoda: "post", body: { ...complet, numar: "CMD-FARA3", mostre_camp: "1", mostre: "1", "produs_id[]": ["96401"], "cantitate[]": ["2"], "pret_unitar[]": [""] } });
  egal("comanda de mostre se salvează și fără preț", cateComenzi(), 1);
  execFileSync("psql", ["-X", "-q", "-c", "DELETE FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 96302); DELETE FROM comenzi_istoric WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 96302); DELETE FROM interactiuni WHERE partener_id = 96302; DELETE FROM comenzi WHERE partener_id = 96302"], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

  // --- comanda bună trece ------------------------------------------------------
  r = await cer("/comenzi", {
    metoda: "post",
    body: { partener_id: "96302", numar: "CMD-2", livrare_partiala: "nu", livrare_mod: "intern", branding: "Cash_Machine",
            "produs_id[]": ["96401"], "cantitate[]": ["5"], "pret_unitar[]": ["12"] },
  });
  egal("comanda bună se salvează", cateComenzi(), 1);
  egal("brandingul se scrie în bază",
    q("SELECT branding FROM comenzi WHERE partener_id = 96302").map((x) => x.branding), ["cash_machine"]);
  egal("răspunsul despre livrarea parțială se scrie în bază",
    q("SELECT livrare_partiala FROM comenzi WHERE partener_id = 96302").map((x) => x.livrare_partiala),
    ["nu"]);
  egal("pe clientul ales, nu pe primul din alfabet",
    q("SELECT p.nume FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.partener_id BETWEEN 96301 AND 96399").map((x) => x.nume),
    ["ZZZ CLIENTUL ADEVARAT SRL"]);
  // „?ok=plasata" e confirmarea de salvare adăugată pe 27.10.2026.
  if (!/^\/comenzi\/\d+(\?|$)/.test(locatie(r))) rau("nu duce la comanda salvată", locatie(r));
  else ok("duce la comanda salvată — " + locatie(r));
  egal("linia cu cantitate a intrat",
    q("SELECT cantitate FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 96302)").map((x) => Number(x.cantitate)),
    [5]);

  // --- curățenie după noi --------------------------------------------------
  for (const s of [
    "DELETE FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id BETWEEN 96301 AND 96399)",
    "DELETE FROM interactiuni WHERE partener_id BETWEEN 96301 AND 96399",
    "DELETE FROM emailuri WHERE partener_id BETWEEN 96301 AND 96399",
    "DELETE FROM comenzi WHERE partener_id BETWEEN 96301 AND 96399",
    "DELETE FROM produse WHERE id BETWEEN 96401 AND 96499",
    "DELETE FROM parteneri WHERE id BETWEEN 96301 AND 96399",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });

  console.log("\n" + interogari + " interogări SQL reale.");
  console.log(rele ? rele + " probleme." : "Totul curat.");
  process.exit(rele ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e.message); process.exit(1); });
