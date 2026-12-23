"use strict";
// Marfa vândută dar nescoasă din depozit: rezervarea fermă pe comanda ei.
// PostgreSQL real (baza de test de pe 5433).
//
// CE A CERUT VALI, 23.12.2026, după comanda 248 (Maia Food), unde o factură a
// plecat cu 3 role nescoase din depozit:
//   „Să pot să facturez și fără marfa scoasă, dar marfa să rămână rezervată
//    ferm, să nu o mai poată scoate cineva, să apară peste tot vândută, dar să
//    pot face aviz după. Să se poată scoate doar pentru comanda pentru care a
//    fost deja vândută."
//
// CE APĂRĂ:
//   • cât se rezervă: facturat − ieșit, pe liniile care cer ieșire din depozit;
//   • rezervarea fermă NU are dată de expirare și nu cade la trecerea timpului;
//   • blochează marfa pentru ORICE altă comandă, dar nu pentru comanda ei;
//   • nu se desface din butonul obișnuit de eliberare din depozit;
//   • se desface la anularea comenzii;
//   • se stinge pe măsură ce marfa iese pe comanda ei (recalculare, nu dublare);
//   • facturarea cu „fără ieșire" face linia facturabilă; fără ea, regula din
//     04.12.2026 rămâne zid.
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
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 300) + "\n-> " + (e.stderr || e.message)); }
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

const VR = require(path.join(RAD, "lib", "vandut-rezervat.js"));
const IC = require(path.join(RAD, "lib", "iesit-comanda.js"));
const WH = require(path.join(RAD, "modules", "warehouse.js"));

let picate = 0;
function bine(descriere, conditie, detaliu) {
  console.log(`  ${conditie ? "ok    " : "ESEC  "} ${descriere}${detaliu !== undefined ? " = " + detaliu : ""}`);
  if (!conditie) picate++;
}
const egal = (d, a, b) => bine(d + " = " + JSON.stringify(b), JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));

// --- date de test ---------------------------------------------------------
const P = 98801;              // produsul
const CA = 98810, CB = 98811; // comanda vândută și o comandă străină
const CLIENT = 98820;

function curata() {
  q("DELETE FROM rezervari_stoc WHERE comanda_id IN (?, ?)", [CA, CB]);
  q("DELETE FROM comenzi_linii WHERE comanda_id IN (?, ?)", [CA, CB]);
  q("DELETE FROM comenzi WHERE id IN (?, ?)", [CA, CB]);
  q("DELETE FROM ct_paleti WHERE produs_id = ?", [P]);
  q("DELETE FROM miscari_stoc WHERE produs_id = ?", [P]);
  q("DELETE FROM produse WHERE id = ?", [P]);
  q("DELETE FROM parteneri WHERE id = ?", [CLIENT]);
}

function pregateste() {
  curata();
  q("INSERT INTO parteneri (id, tip, nume) VALUES (?, 'client', 'VR Client SRL')", [CLIENT]);
  q("INSERT INTO produse (id, cod, denumire, unitate_masura, activ) VALUES (?, 'VR-1', 'VR Folie cu bule', 'rola', 1)", [P]);
  q("INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate) VALUES (?, (SELECT MIN(id) FROM depozite), 'intrare', 100)", [P]);
  // Marfa stă pe un palet în CT-Park: altfel produsul nu e „de depozit" și linia
  // nu cere ieșire, deci n-ar avea ce să blocheze (lib/iesit-comanda.produseDinStoc).
  q("INSERT INTO ct_paleti (cod, produs_id, cantitate, um, data_intrare) VALUES ('VR-PAL-1', ?, 100, 'rola', '2026-12-01')", [P]);
  for (const [id, nume] of [[CA, "VR-A"], [CB, "VR-B"]]) {
    q("INSERT INTO comenzi (id, numar, partener_id, status, data) VALUES (?, ?, ?, 'noua', '2026-12-23')", [id, nume, CLIENT]);
  }
  // Comanda A: 30 bucăți, toate facturate, niciuna ieșită din depozit.
  q("INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, cantitate_livrata, pret_unitar, um) VALUES (?, ?, 30, 30, 10, 'rola')", [CA, P]);
  // Comanda B: altcineva vrea din același produs.
  q("INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, cantitate_livrata, pret_unitar, um) VALUES (?, ?, 80, 0, 10, 'rola')", [CB, P]);
}

(async function () {
  pregateste();
  const user = { id: 1, nume: "Test" };

  console.log("\n1. Cât se rezervă");
  const linii = [
    { id: 1, produs_id: P, denumire: "VR Folie cu bule", um: "rola", comandat: 30, facturat: 30, iesit: 0, cere: true },
    { id: 2, produs_id: P + 1, denumire: "Serviciu", um: "buc", comandat: 1, facturat: 1, iesit: 0, cere: false },
    { id: 3, produs_id: P + 2, denumire: "Deja ieșită", um: "buc", comandat: 5, facturat: 5, iesit: 5, cere: true },
    { id: 4, produs_id: P + 3, denumire: "Pe jumătate", um: "buc", comandat: 10, facturat: 10, iesit: 4, cere: true },
  ];
  egal("doar ce e facturat, nescos și stă în depozit", VR.socoteste(linii).map((x) => [x.denumire, x.cantitate]),
    [["VR Folie cu bule", 30], ["Pe jumătate", 6]]);
  egal("ieșirea în altă unitate nu se rezervă (nu se pot compara cantitățile)",
    VR.socoteste([{ id: 9, produs_id: P, comandat: 7, facturat: 7, iesit: 7, cere: true, altaUnitate: true }]).length, 0);

  console.log("\n2. Se pune pe comandă");
  const stareA = await IC.stare(CA);
  await VR.pune(CA, stareA.linii, user);
  const r = q("SELECT cantitate, stare, expira_la FROM rezervari_stoc WHERE comanda_id = ? AND stare = 'vanduta'", [CA]);
  egal("o rezervare fermă, pe toată cantitatea facturată și nescoasă", r.map((x) => [Number(x.cantitate), x.stare]), [[30, "vanduta"]]);
  bine("fără dată de expirare — marfa e vândută, nu pusă deoparte", r[0] && r[0].expira_la === null, r[0] && r[0].expira_la);

  console.log("\n3. Blochează pentru alții, nu pentru comanda ei");
  const pB = await WH.potrivire(CB);
  const linB = pB.linii ? pB.linii[0] : (pB.rezultat || pB)[0];
  bine("comanda străină vede doar 70 din 100 libere", Number(linB.disponibil) === 70, JSON.stringify(Number(linB.disponibil)));
  const pA = await WH.potrivire(CA);
  const linA = pA.linii ? pA.linii[0] : (pA.rezultat || pA)[0];
  bine("comanda ei nu se blochează singură", Number(linA.disponibil) === 100, JSON.stringify(Number(linA.disponibil)));

  console.log("\n4. Nu cade singură și nu se desface din buton");
  await WH.elibereazaExpirate();
  egal("trecerea timpului n-o atinge", Number(unul("SELECT COUNT(*) FROM rezervari_stoc WHERE comanda_id = ? AND stare = 'vanduta'", [CA])), 1);
  q("UPDATE rezervari_stoc SET stare = 'eliberata' WHERE comanda_id = ? AND stare = 'activa'", [CA]);
  egal("butonul obișnuit de eliberare (doar 'activa') n-o atinge",
    Number(unul("SELECT COUNT(*) FROM rezervari_stoc WHERE comanda_id = ? AND stare = 'vanduta'", [CA])), 1);

  console.log("\n5. Se stinge pe măsură ce marfa iese pe comanda ei");
  q("UPDATE comenzi_linii SET cantitate_livrata = 30 WHERE comanda_id = ?", [CA]);
  await VR.dupaIesire(CA, [{ id: 1, produs_id: P, denumire: "VR Folie cu bule", um: "rola", comandat: 30, facturat: 30, iesit: 18, cere: true }], user);
  egal("după ce ies 18 din 30, rămân ferm rezervate 12, nu 42",
    q("SELECT cantitate FROM rezervari_stoc WHERE comanda_id = ? AND stare = 'vanduta'", [CA]).map((x) => Number(x.cantitate)), [12]);
  await VR.dupaIesire(CA, [{ id: 1, produs_id: P, denumire: "VR Folie cu bule", um: "rola", comandat: 30, facturat: 30, iesit: 30, cere: true }], user);
  egal("ieșită toată, nu mai rămâne nicio rezervare fermă",
    Number(unul("SELECT COUNT(*) FROM rezervari_stoc WHERE comanda_id = ? AND stare = 'vanduta'", [CA])), 0);

  console.log("\n6. Anularea comenzii o desface");
  await VR.pune(CA, [{ id: 1, produs_id: P, denumire: "VR Folie cu bule", um: "rola", comandat: 30, facturat: 30, iesit: 0, cere: true }], user);
  q("UPDATE comenzi SET status = 'anulata' WHERE id = ?", [CA]);
  await WH.elibereazaExpirate();
  egal("comanda anulată dă marfa înapoi",
    Number(unul("SELECT COUNT(*) FROM rezervari_stoc WHERE comanda_id = ? AND stare = 'vanduta'", [CA])), 0);
  q("UPDATE comenzi SET status = 'noua' WHERE id = ?", [CA]);

  console.log("\n7. Facturarea fără ieșire din depozit");
  q("UPDATE comenzi_linii SET cantitate_livrata = 0 WHERE comanda_id = ?", [CA]);
  const fara = await IC.stare(CA, { faraIesire: false });
  egal("implicit, marfa nescoasă NU e facturabilă (regula din 04.12.2026)", fara.cevaFacturabil, false);
  const cu = await IC.stare(CA, { faraIesire: true });
  egal("cu alegerea explicită, se poate factura toată cantitatea comandată", cu.linii.map((l) => l.facturabil), [30]);

  curata();
  console.log(picate ? `\n${picate} verificări au picat.` : "\nToate verificările trec.");
  process.exit(picate ? 1 : 0);
})().catch((e) => { console.error("A crăpat:", e); process.exit(1); });
