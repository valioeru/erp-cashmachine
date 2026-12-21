"use strict";
// Aceeași comandă introdusă de două ori: pop-up și confirmare (Vali, 21.12.2026).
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




const CD = require(path.join(RAD, "lib", "comanda-dubla.js"));
let esecuri = 0;
const bine = (t, c, d) => { console.log(`  ${c ? "ok    " : "ESEC  "} ${t}${c ? "" : "  -> " + JSON.stringify(d)}`); if (!c) esecuri++; };
function curata() {
  q("DELETE FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE numar LIKE 'TCD-%')");
  q("DELETE FROM comenzi WHERE numar LIKE 'TCD-%'");
  q("DELETE FROM produse WHERE denumire LIKE 'TCD %'");
  q("DELETE FROM parteneri WHERE nume LIKE 'TCD %'");
  q("DELETE FROM utilizatori WHERE email = 'tcd@test.local'");
}
(async () => {
  curata();
  const U = Number(unul("INSERT INTO utilizatori (nume, email, rol, parola_hash, parola_salt) VALUES ('TCD Agent', 'tcd@test.local', 'vanzari', 'x', 'x') RETURNING id"));
  const C1 = Number(unul("INSERT INTO parteneri (nume, tip) VALUES ('TCD Client 1', 'client') RETURNING id"));
  const C2 = Number(unul("INSERT INTO parteneri (nume, tip) VALUES ('TCD Client 2', 'client') RETURNING id"));
  const P1 = Number(unul("INSERT INTO produse (denumire) VALUES ('TCD Folie') RETURNING id"));
  const P2 = Number(unul("INSERT INTO produse (denumire) VALUES ('TCD Banda') RETURNING id"));
  const K = Number(unul(`INSERT INTO comenzi (partener_id, numar, agent_id) VALUES (${C1}, 'TCD-1', ${U}) RETURNING id`));
  q(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${K}, ${P1}, 100, 5), (${K}, ${P2}, 20, 3)`);

  console.log("\n1. Amprenta");
  bine("ordinea liniilor nu contează, virgula e zecimală, liniile goale se sar", CD.amprenta([{ produs_id: "7", cantitate: "2,5" }, { produs_id: "3", cantitate: 1 }, { produs_id: "", cantitate: 4 }, { produs_id: 9, cantitate: 0 }]) === "3:1|7:2.5", CD.amprenta([{ produs_id: "7", cantitate: "2,5" }, { produs_id: "3", cantitate: 1 }]));
  bine("același produs pe două linii se adună", CD.amprenta([{ produs_id: 3, cantitate: 1 }, { produs_id: 3, cantitate: 2 }]) === "3:3");

  console.log("\n2. Căutarea");
  let d = await CD.gaseste(C1, [{ produs_id: String(P2), cantitate: "20" }, { produs_id: String(P1), cantitate: "100" }]);
  bine("aceleași produse și cantități la același client: găsită, cu cine și când", d && d.id === K && d.numar === "TCD-1" && d.de === "TCD Agent" && /^\d{4}-\d{2}-\d{2}/.test(d.data), d);
  bine("altă cantitate: nu e dublă", (await CD.gaseste(C1, [{ produs_id: P1, cantitate: 100 }, { produs_id: P2, cantitate: 21 }])) === null);
  bine("un produs în minus: nu e dublă", (await CD.gaseste(C1, [{ produs_id: P1, cantitate: 100 }])) === null);
  bine("alt client: nu e dublă", (await CD.gaseste(C2, [{ produs_id: P1, cantitate: 100 }, { produs_id: P2, cantitate: 20 }])) === null);
  q(`UPDATE comenzi SET status = 'anulata' WHERE id = ${K}`);
  bine("comanda anulată nu se pune", (await CD.gaseste(C1, [{ produs_id: P1, cantitate: 100 }, { produs_id: P2, cantitate: 20 }])) === null);
  q(`UPDATE comenzi SET status = 'noua', data = '2020-01-01 10:00:00' WHERE id = ${K}`);
  bine("una mai veche de " + CD.ZILE + " de zile nu se pune", (await CD.gaseste(C1, [{ produs_id: P1, cantitate: 100 }, { produs_id: P2, cantitate: 20 }])) === null);
  bine("fără linii: nimic", (await CD.gaseste(C1, [])) === null);

  console.log("\n3. Formularul");
  const cod = fs.readFileSync(path.join(RAD, "modules", "comenzi.js"), "utf8");
  bine("se caută înainte de salvare și se sare doar cu confirmare", /confirm_dubla \|\| ""\) !== "1"[\s\S]{0,400}comanda-dubla[\s\S]{0,300}INSERT INTO comenzi \(partener_id, numar, observatii, agent_id, data_livrare_ceruta, livrare_partiala, branding/.test(cod));
  bine("pop-up-ul are confirmare și renunțare", cod.includes("data-dubla-confirma") && cod.includes("data-dubla-renunt") && cod.includes('name="confirm_dubla"'));

  curata();
  console.log(esecuri ? `\n${esecuri} ESECURI` : "\nTOATE BUNE");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
