"use strict";
// Note contabile pentru stoc și producție, filtrul de firmă și perioada din Financiar (Vali, 14.12.2026).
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
for (const m of ["note-contabile", "ct-park"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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


const NC = require(path.join(RAD, "lib", "note-contabile.js"));
const FF = require(path.join(RAD, "lib", "filtru-financiar.js"));
const FIN = { id: 98601, nume: "Nc Stefania", rol: "financiar" };
const DEP = { id: 98602, nume: "Nc Depozit", rol: "depozit" };
const AGENT = { id: 98603, nume: "Nc Agent", rol: "vanzari" };
const FZ = 98611, MP = 98621, PF = 98622, CP = 98631, R1 = 98641, R2 = 98642, R3 = 98643, FACT = 98651, F1 = 98661, F2 = 98662;
const firmeVechi = q("SELECT id FROM firme WHERE implicita = 1").map((x) => Number(x.id));
function curata() {
  const ids = q(`SELECT id FROM ct_paleti WHERE cod LIKE 'NCT-%' OR cod LIKE 'RT-NCT-%'`).map((x) => Number(x.id));
  q(`DELETE FROM note_contabile WHERE (sursa_tip = 'receptie' AND sursa_id IN (${R1},${R2},${R3})) OR explicatie LIKE '%Nc %' OR document LIKE 'NC-TEST%'`);
  if (ids.length) {
    const L = ids.join(",");
    q(`DELETE FROM note_contabile WHERE sursa_tip = 'iesire' AND sursa_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri_linii WHERE iesire_id IN (SELECT id FROM ct_iesiri WHERE palet_id IN (${L}))`);
    q(`DELETE FROM ct_iesiri WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_ocupari WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (${L})`);
    q(`DELETE FROM ct_paleti WHERE id IN (${L})`);
  }
  q(`DELETE FROM note_reguli WHERE modificat_de = 'Nc Stefania'`);
  q(`DELETE FROM conta_model WHERE firma_cif IN ('98661','98662')`);
  q(`DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id IN (98651,98652,98653,98654,98655,98656,98657,98658)`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (98651,98652,98653,98654,98655,98656,98657,98658)`);
  q(`DELETE FROM facturi WHERE id IN (98652,98653,98654,98655,98656,98657,98658)`);
  q(`DELETE FROM retete_componente WHERE produs_id = 98622`);
  q(`DELETE FROM parteneri WHERE id = 98612`);
  q(`DELETE FROM conta_conturi WHERE firma_cif IN ('98661','98662')`);
  q(`DELETE FROM note_contabile WHERE firma_id IN (${F1},${F2})`);
  q(`DELETE FROM facturi WHERE id = ${FACT}`);
  q(`DELETE FROM receptii WHERE id IN (${R1},${R2},${R3})`);
  q(`DELETE FROM comenzi_productie WHERE id = ${CP}`);
  q(`DELETE FROM produse WHERE id IN (${MP},${PF})`);
  q(`DELETE FROM parteneri WHERE id = ${FZ}`);
  q(`DELETE FROM firme WHERE id IN (${F1},${F2})`);
  q(`DELETE FROM utilizatori WHERE id IN (${FIN.id},${DEP.id},${AGENT.id})`);
  if (firmeVechi.length) q(`UPDATE firme SET implicita = 1 WHERE id IN (${firmeVechi.join(",")})`);
}
const pal = (cod, produs, c, pret, cat, rec, um) => {
  const id = Number(unul(`INSERT INTO ct_paleti (cod, produs_id, produs_text, cantitate, cantitate_intrare, um, data_intrare, lot, pret_unitar, categorie, receptie_id, furnizor_id) VALUES ('${cod}', ${produs}, 'Nc marfă', ${c}, ${c}, '${um || "kg"}', '2031-03-05', 'LOT-${cod}', ${pret == null ? "NULL" : pret}, '${cat}', ${rec || "NULL"}, ${FZ}) RETURNING id`));
  q(`INSERT INTO ct_palet_linii (palet_id, produs_id, produs_text, cantitate, um, lot, pret_unitar) VALUES (${id}, ${produs}, 'Nc marfă', ${c}, '${um || "kg"}', 'LOT-${cod}', ${pret == null ? "NULL" : pret})`);
  return id;
};
const nota = (tip, id, rol) => q(`SELECT cont_debit, cont_credit, suma, stare, operatiune, firma_id, data FROM note_contabile WHERE sursa_tip = '${tip}' AND sursa_id = ${id} AND rol = '${rol}'`)[0];
const scurt = (n) => n && [n.cont_debit, n.cont_credit, Number(n.suma), n.stare];

(async () => {
  curata();
  q("UPDATE firme SET implicita = 0");
  q(`INSERT INTO firme (id, nume, cui, implicita, in_grup) VALUES (${F1}, 'Nc Cash Machine SRL', 'RO98661', 1, 1), (${F2}, 'Nc Warehouse All SRL', 'RO98662', 0, 1)`);
  for (const u of [FIN, DEP, AGENT]) q(`INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol, activ) VALUES (${u.id}, '${u.nume}', 'nc${u.id}@test.ro', 'x', 'y', '${u.rol}', 1)`);
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${FZ}, 'Nc Furnizor SA', 'furnizor', 'RO98611')`);
  q(`INSERT INTO produse (id, cod, denumire, unitate_masura) VALUES (${MP}, 'NC-MP', 'Nc jumbo', 'kg'), (${PF}, 'NC-PF', 'Nc folie finită', 'rola')`);
  q(`INSERT INTO receptii (id, numar, sursa, stare, partiala, partener_id, document_extern, data, finalizata_la) VALUES (${R1}, 'REC-NC-1', 'furnizor', 'finalizata', 0, ${FZ}, 'FZ 1001', '2031-03-05', '2031-03-05 10:00:00'), (${R2}, 'REC-NC-2', 'furnizor', 'finalizata', 0, ${FZ}, 'AVZ 77', '2031-03-06', '2031-03-06 10:00:00')`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FACT}, 'FZ', 1001, ${FZ}, 'achizitie', '2031-03-05', 'emisa', 'FZ 1001', ${F2}, 1)`);
  q(`INSERT INTO comenzi_productie (id, numar, tip_produs, cantitate, um, status, trimisa_productie_la, materie_produs_id) VALUES (${CP}, 'NC-CP', 'Nc folie', '100', 'rola', 'in_productie', '2031-03-07 08:00:00', ${MP})`);
  const A = pal("NCT-A", MP, 1000, 5, "materie primă", R1);
  pal("NCT-B", MP, 200, 6, "consumabile", R1);
  pal("NCT-C", MP, 300, 5, "materie primă", R2);
  pal("NCT-M", MP, 10, 20, "produse finite", R2);
  let r, n;

  console.log("\n── Recepțiile ──────────────────────────────────────────────");
  await NC.genereaza();
  egal("recepție cu factura furnizorului legată: 301 = 401, la valoarea paleților, pe firma facturii", [scurt(nota("receptie", R1, "stoc:materie")), Number(nota("receptie", R1, "stoc:materie").firma_id), nota("receptie", R1, "stoc:materie").data], [["301", "401", 5000, "propusa"], F2, "2031-03-05"]);
  egal("consumabilele aceleiași recepții au nota lor: 3028 = 401", scurt(nota("receptie", R1, "stoc:consumabile")), ["3028", "401", 1200, "propusa"]);
  egal("recepție fără factură găsită: 301 = 408, pe firma implicită", [scurt(nota("receptie", R2, "stoc:materie")), nota("receptie", R2, "stoc:materie").operatiune, Number(nota("receptie", R2, "stoc:materie").firma_id)], [["301", "408", 1500, "propusa"], "receptie_fara_factura", F1]);
  egal("marfa cumpărată („produse finite” venite de la furnizor) e MARFĂ: 371 = 408, pe rolul ei", [scurt(nota("receptie", R2, "stoc:marfuri")), nota("receptie", R2, "stoc:finite")], [["371", "408", 200, "propusa"], undefined]);
  egal("produse finite și mărfuri, despărțite după de unde vine marfa", [NC.felMarfa("produse finite", { sursa: "productie" }), NC.felMarfa("produse finite", { sursa: "furnizor" }), NC.felMarfa("produse finite", { facut: 1 }), NC.felMarfa("produse finite", {}), NC.felMarfa("materie primă", { sursa: "furnizor" })], ["finite", "marfuri", "finite", "marfuri", "materie"]);
  egal("regulile le țin separat: 345 pentru produse finite, 371 pentru mărfuri", [NC.REGULI["produse_finite:finite"][0], NC.REGULI["receptie:marfuri"][0], NC.REGULI["consum_intern:finite"], NC.REGULI["consum_intern:marfuri"], NC.FELURI.finite, NC.FELURI.marfuri], ["345", "371", ["711", "345"], ["607", "371"], "produse finite", "mărfuri"]);
  egal("semifabricatele sunt pe 341 peste tot", [NC.REGULI["produse_finite:intermediare"], NC.REGULI["consum_intern:intermediare"]], [["341", "711"], ["711", "341"]]);
  egal("la recepția de la furnizor nu există produse finite, nici semifabricate: doar mărfuri, materii prime, consumabile", Object.keys(NC.REGULI).filter((k) => /^receptie/.test(k)).map((k) => k.split(":")[1]).sort().join(","), "consumabile,consumabile,marfuri,marfuri,materie,materie");
  r = await NC.genereaza();
  egal("a doua generare nu dublează și nu schimbă nimic", [r.noi, r.actualizate], [0, 0]);

  console.log("\n── Analiticul furnizorului din SmartBill Conta ─────────────");
  q(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif, adus_la) VALUES ('98662', '401.00777', 'Nc Furnizor SA', 0, '98611', '2031-03-01 00:00:00'), ('98662', '401', 'Furnizori', 1, NULL, '2031-03-01 00:00:00')`);
  r = await NC.genereaza();
  egal("recepția ia analiticul furnizorului din planul firmei ei (după CUI): 301 = 401.00777", [scurt(nota("receptie", R1, "stoc:materie")), scurt(nota("receptie", R1, "stoc:consumabile"))[1]], [["301", "401.00777", 5000, "propusa"], "401.00777"]);
  {
    const rr = await cer("get", `/financiar/note-contabile/${Number(unul(`SELECT MIN(id) FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R2}`))}`, FIN, { query: {} });
    bine("la o notă de recepție, lângă formular stă recepția cu ce a intrat", rr.cod === 200 && rr.corp.includes("data-doc-receptie") && rr.corp.includes("Ce a intrat"), rr.cod + " doc:" + rr.corp.includes("data-doc-receptie") + " panou:" + rr.corp.includes("data-panou-document") + " " + rr.corp.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300));
  }
  const fara = q(`SELECT cont_credit, explicatie FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R2} AND rol = 'stoc:materie'`)[0];
  bine("pe firma unde furnizorul n-are analitic rămâne sinteticul, iar nota o spune — ERP-ul nu inventează analitice", fara.cont_credit === "408" && /n-are analitic/.test(fara.explicatie), JSON.stringify(fara));

  console.log("\n── Materia dată în producție și restul întors ──────────────");
  await cer("post", "/stocuri/ct-park/iesire", DEP, { body: { paleti: [String(A)], destinatie: "productie", comanda_productie_id: String(CP) } });
  const ies = Number(unul(`SELECT id FROM ct_iesiri WHERE palet_id = ${A}`));
  await NC.genereaza();
  egal("consumul: 601 = 301, 5.000 lei; producția în curs: 331 = 711, aceeași sumă", [scurt(nota("iesire", ies, "consum")), scurt(nota("iesire", ies, "in_curs"))], [["601", "301", 5000, "propusa"], ["331", "711", 5000, "propusa"]]);
  await require(path.join(RAD, "lib", "neconform.js")).dinProductie({ iesireId: ies, cantitate: "400", user: DEP, bun: true });
  r = await NC.genereaza();
  egal("400 kg întoarse: ambele note scad la 3.000 lei", [Number(nota("iesire", ies, "consum").suma), Number(nota("iesire", ies, "in_curs").suma), r.actualizate], [3000, 3000, 2]);

  console.log("\n── Produsele finite din producție ──────────────────────────");
  q(`INSERT INTO receptii (id, numar, sursa, stare, partiala, comanda_productie_id, data, finalizata_la) VALUES (${R3}, 'REC-NC-3', 'productie', 'finalizata', 0, ${CP}, '2031-03-09', '2031-03-09 15:00:00')`);
  pal("NCT-F", PF, 100, 31.5, "produse finite", R3, "rola");
  await NC.genereaza();
  egal("produsele obținute: 345 = 711 la costul lotului; producția în curs se închide: 711 = 331", [scurt(nota("receptie", R3, "finite:finite")), scurt(nota("receptie", R3, "inchidere:finite"))], [["345", "711", 3150, "propusa"], ["711", "331", 3150, "propusa"]]);

  console.log("\n── Consumul intern ─────────────────────────────────────────");
  const B = Number(unul(`SELECT id FROM ct_paleti WHERE cod = 'NCT-B'`));
  await cer("post", "/stocuri/ct-park/iesire", DEP, { body: { paleti: [String(B)], destinatie: "consum", consum_motiv: "Nc ambalare depozit", consum_solicitant: "Nc Depozit" } });
  const ies2 = Number(unul(`SELECT COALESCE(MAX(id), 0) FROM ct_iesiri WHERE palet_id = ${B}`));
  await NC.genereaza();
  egal("consum intern din consumabile: 6028 = 3028", ies2 ? scurt(nota("iesire", ies2, "consum_intern")) : "ieșirea n-a avut loc", ["6028", "3028", 1200, "propusa"]);

  console.log("\n── Regulile de conturi ─────────────────────────────────────");
  r = await cer("post", "/financiar/note-contabile/reguli", AGENT, { body: { cheie: "consum_productie:materie", cont_debit: "6021", cont_credit: "301" } });
  bine("un agent nu schimbă reguli", scurt(nota("iesire", ies, "consum"))[0] === "601");
  r = await cer("post", "/financiar/note-contabile/reguli", FIN, { body: { cheie: "consum_productie:materie", cont_debit: "abc", cont_credit: "301" } });
  bine("un cont care nu e cont e refuzat", /eroare=/.test(unde(r)));
  r = await cer("post", "/financiar/note-contabile/reguli", FIN, { body: { cheie: "consum_productie:materie", cont_debit: "601.01", cont_credit: "301.02" } });
  await NC.genereaza();
  egal("regula schimbată de financiar, cu analitice: nota propusă o urmează", scurt(nota("iesire", ies, "consum")), ["601.01", "301.02", 3000, "propusa"]);

  console.log("\n── Reguli adăugate și șterse ───────────────────────────────");
  const cateInCurs = () => Number(unul(`SELECT COUNT(*) FROM note_contabile WHERE sursa_tip = 'iesire' AND sursa_id = ${ies} AND rol = 'in_curs'`));
  r = await cer("post", "/financiar/note-contabile/reguli/scoate", AGENT, { body: { cheie: "productie_in_curs:materie" } });
  egal("un agent nu șterge reguli", [(await NC.reguli()).some((x) => x.cheie === "productie_in_curs:materie"), cateInCurs()], [true, 1]);
  r = await cer("post", "/financiar/note-contabile/reguli/scoate", FIN, { body: { cheie: "productie_in_curs:materie" } });
  egal("regula ștearsă iese din tabel, trece la „șterse”, iar nota ei propusă dispare pe loc", [/ok=/.test(unde(r)), (await NC.reguli()).some((x) => x.cheie === "productie_in_curs:materie"), (await NC.reguliSterse()).map((x) => x.cheie), cateInCurs()], [true, false, ["productie_in_curs:materie"], 0]);
  bine("ruta de ștergere a regulilor nu e una pe care serverul o ține doar pentru administrator (POST pe „/sterge”)", !/\/(sterge|curata-tot)(\/|$)/.test("/financiar/note-contabile/reguli/scoate") && !fs.readFileSync(path.join(RAD, "modules", "note-contabile.js"), "utf8").includes('reguli/sterge'));
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { reguli: "1" } });
  bine("pagina are „Șterge” pe fiecare regulă, formularul „+ Regulă nouă” și lista celor șterse, cu „pune înapoi”", r.corp.includes('data-sterge-regula="consum_intern:marfuri"') && r.corp.includes("data-adauga-regula") && r.corp.includes("data-reguli-sterse") && r.corp.includes("pune înapoi"));
  r = await cer("post", "/financiar/note-contabile/reguli/adauga", FIN, { body: { operatiune: "consum_intern", fel: "materie", cont_debit: "601", cont_credit: "301" } });
  bine("o regulă care există deja nu se adaugă a doua oară", /eroare=/.test(unde(r)) && /exist/.test(decodeURIComponent(unde(r))), unde(r));
  r = await cer("post", "/financiar/note-contabile/reguli/adauga", FIN, { body: { operatiune: "productie_in_curs", fel: "materie", cont_debit: "332", cont_credit: "711" } });
  egal("regula ștearsă, adăugată din nou cu alte conturi: nota reapare pe conturile noi", [/ok=/.test(unde(r)), scurt(nota("iesire", ies, "in_curs")).slice(0, 2), (await NC.reguliSterse()).length], [true, ["332", "711"], 0]);
  await cer("post", "/financiar/note-contabile/reguli", FIN, { body: { cheie: "productie_in_curs:materie", cont_debit: "331", cont_credit: "711" } });
  await NC.genereaza();
  egal("…și înapoi pe conturile din oficiu", scurt(nota("iesire", ies, "in_curs")).slice(0, 2), ["331", "711"]);
  pal("NCT-S", MP, 4, 25, "produse intermediare", R2);
  await NC.genereaza();
  egal("din oficiu, semifabricatele cumpărate intră la recepție ca materie primă", [Number(nota("receptie", R2, "stoc:materie").suma), nota("receptie", R2, "stoc:intermediare")], [1600, undefined]);
  r = await cer("post", "/financiar/note-contabile/reguli/adauga", FIN, { body: { operatiune: "receptie_fara_factura", fel: "intermediare", cont_debit: "341", cont_credit: "408" } });
  egal("regulă NOUĂ (recepție, factura nesosită / semifabricate): își face nota ei, 341 = 408", [(await NC.reguli()).find((x) => x.cheie === "receptie_fara_factura:intermediare").adaugata, scurt(nota("receptie", R2, "stoc:intermediare")), Number(nota("receptie", R2, "stoc:materie").suma)], [true, ["341", "408", 100, "propusa"], 1500]);
  r = await cer("post", "/financiar/note-contabile/reguli/scoate", FIN, { body: { cheie: "receptie_fara_factura:intermediare" } });
  egal("regula adăugată, ștearsă: dispare de tot, iar semifabricatele se întorc la materie primă", [(await NC.reguli()).some((x) => x.cheie === "receptie_fara_factura:intermediare"), (await NC.reguliSterse()).length, nota("receptie", R2, "stoc:intermediare"), Number(nota("receptie", R2, "stoc:materie").suma)], [false, 0, undefined, 1600]);
  r = await cer("post", "/financiar/note-contabile/reguli/scoate", FIN, { body: { cheie: "inchidere_in_curs:finite" } });
  r = await cer("post", "/financiar/note-contabile/reguli/repune", FIN, { body: { cheie: "inchidere_in_curs:finite" } });
  egal("„pune înapoi” readuce regula din oficiu și nota ei", [(await NC.reguli()).find((x) => x.cheie === "inchidere_in_curs:finite").debit, scurt(nota("receptie", R3, "inchidere:finite")).slice(0, 2)], ["711", ["711", "331"]]);
  q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE cod = 'NCT-S')`); q(`DELETE FROM ct_paleti WHERE cod = 'NCT-S'`);
  await NC.genereaza();

  console.log("\n── Modificarea de către om ─────────────────────────────────");
  n = Number(unul(`SELECT id FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R2} AND rol = 'stoc:materie'`));
  r = await cer("post", `/financiar/note-contabile/${n}`, AGENT, { body: { cont_debit: "371", cont_credit: "401", suma: "1" } });
  bine("un agent nu modifică note", scurt(nota("receptie", R2, "stoc:materie"))[0] === "301");
  r = await cer("post", `/financiar/note-contabile/${n}`, FIN, { body: { cont_debit: "301", cont_credit: "401.00012", suma: "1.480,50", explicatie: "Nc corectat după factură", firma_id: String(F2), data: "2031-03-06" } });
  egal("financiarul schimbă contul (cu analitic), suma și firma; nota devine „modificată”", [scurt(nota("receptie", R2, "stoc:materie")), Number(nota("receptie", R2, "stoc:materie").firma_id)], [["301", "401.00012", 1480.5, "modificata"], F2]);
  q(`UPDATE ct_paleti SET pret_unitar = 9 WHERE cod = 'NCT-C'`);
  r = await NC.genereaza();
  egal("ERP-ul nu mai recalculează nota modificată de om", [Number(nota("receptie", R2, "stoc:materie").suma), r.neatinse >= 1], [1480.5, true]);
  await cer("post", `/financiar/note-contabile/${n}`, FIN, { body: { cont_debit: "301", cont_credit: "401.00012", suma: "1480,50", valideaza: "1" } });
  egal("validarea", nota("receptie", R2, "stoc:materie").stare, "validata");
  await cer("post", `/financiar/note-contabile/${n}/propunere`, FIN, { body: {} });
  await NC.genereaza();
  egal("întoarsă la propunere: se recalculează (300 × 9 = 2.700, 301 = 408)", scurt(nota("receptie", R2, "stoc:materie")), ["301", "408", 2700, "propusa"]);

  console.log("\n── Facturile emise și cele de la furnizori ─────────────────");
  const CL = 98612, FV = 98652, FS = 98653, FA = 98654, FVECHE = 98655;
  q(`INSERT INTO parteneri (id, nume, tip, cui) VALUES (${CL}, 'Nc Client SRL', 'client', 'RO98612')`);
  q(`INSERT INTO retete_componente (produs_id, componenta_id, cantitate) VALUES (${PF}, ${MP}, 1.05)`);
  q(`INSERT INTO conta_conturi (firma_cif, simbol, denumire, sintetic, partener_cif, adus_la) VALUES ('98661', '4111.00044', 'Nc Client SRL', 0, '98612', '2031-03-01 00:00:00'), ('98661', '401.00888', 'Nc Furnizor SA', 0, '98611', '2031-03-01 00:00:00')`);
  q(`INSERT INTO conta_model (firma_cif, fel, cheie, cont, n, suma, invatat_la) VALUES ('98661', 'venit_produs', 'nc-mp', '707', 9, 100, '2031-03-01'), ('98661', 'venit_produs', 'nc-mp', '708', 2, 10, '2031-03-01'), ('98661', 'cheltuiala_furnizor', '401.00888', '3028', 5, 100, '2031-03-01'), ('98661', 'cheltuiala_furnizor', '401.00888', '628', 1, 10, '2031-03-01')`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, firma_id, activ) VALUES (${FV}, 'NCF', 1, ${CL}, 'vanzare', '2031-04-02', 'emisa', ${F1}, 1), (${FS}, 'NCF', 2, ${CL}, 'vanzare', '2031-04-03', 'emisa', ${F1}, 1), (${FVECHE}, 'NCF', 3, ${CL}, 'vanzare', '2026-10-31', 'emisa', ${F1}, 1)`);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FA}, 'X', 9, ${FZ}, 'achizitie', '2031-04-04', 'emisa', 'FZ 2002', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FV}, ${PF}, 'Nc folie finită', 10, 100, 21), (${FV}, ${MP}, 'Nc jumbo', 5, 20, 21), (${FS}, ${PF}, 'storno', -2, 100, 21), (${FVECHE}, ${PF}, 'veche', 1, 100, 21), (${FA}, NULL, 'Total factură', 1, 500, 21), (${FACT}, NULL, 'Total factură', 1, 6200, 21)`);
  await NC.genereaza();
  const nf = (id, rol) => { const x = q(`SELECT cont_debit, cont_credit, suma FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${id} AND rol = '${rol}'`)[0]; return x ? [x.cont_debit, x.cont_credit, Number(x.suma)] : null; };
  egal("factură emisă: produsul făcut aici pe 7015, cel învățat din Conta pe 707 (contul cel mai folosit), clientul pe analiticul lui", [nf(FV, "venit:7015"), nf(FV, "venit:707")], [["4111.00044", "7015", 1000], ["4111.00044", "707", 100]]);
  egal("TVA-ul facturii: 4111 = 4427", nf(FV, "tva"), ["4111.00044", "4427", 231]);
  egal("stornarea iese cu minus, pe aceleași conturi", [nf(FS, "venit:7015"), nf(FS, "tva")], [["4111.00044", "7015", -200], ["4111.00044", "4427", -42]]);
  {
    // Conturile facturilor se schimbă din pagină (cererea contabilei, 17.12.2026).
    const STEFA = { id: 98699, nume: "Nc Stefania", rol: "financiar" };
    let rr = await cer("get", "/financiar/note-contabile", STEFA, { query: { reguli: "1" } });
    bine("pagina are tabelul „Conturile facturilor”, cu contul de venit, de discount și de TVA", rr.corp.includes('id="conturi-facturi"') && /data-cont-factura="venit_produs"/.test(rr.corp) && /data-cont-factura="discount"/.test(rr.corp) && /data-cont-factura="tva_colectata"/.test(rr.corp));
    rr = await cer("post", "/financiar/note-contabile/conturi-facturi", STEFA, { body: { cheie: "venit_produs", cont: "abc" } });
    bine("un cont scris greșit e refuzat", /eroare=/.test(unde(rr)));
    q(`UPDATE note_contabile SET stare = 'validata' WHERE sursa_tip = 'factura' AND sursa_id = ${FS} AND rol = 'venit:7015'`);
    rr = await cer("post", "/financiar/note-contabile/conturi-facturi", STEFA, { body: { cheie: "venit_produs", cont: "7017" } });
    egal("contul de venit schimbat de financiar trece pe nota propusă", [nf(FV, "venit:7015"), nf(FV, "venit:7017")], [null, ["4111.00044", "7017", 1000]]);
    egal("…dar factura cu venitul deja validat rămâne cum e, fără o a doua notă de venit", [nf(FS, "venit:7015"), nf(FS, "venit:7017")], [["4111.00044", "7015", -200], null]);
    await cer("post", "/financiar/note-contabile/conturi-facturi", STEFA, { body: { cheie: "venit_marfa", cont: "708" } });
    egal("contul scris de om trece înaintea celui învățat din Conta", nf(FV, "venit:708"), ["4111.00044", "708", 100]);
    const FDISC = 98656;
    q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, firma_id, activ, fara_stoc, fara_stoc_fel, fara_stoc_motiv) VALUES (${FDISC}, 'NCF', 4, ${CL}, 'vanzare', '2031-04-05', 'emisa', ${F1}, 1, 1, 'discount', 'discount de volum')`);
    q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FDISC}, ${PF}, 'Discount Nc folie', -1, 50, 21)`);
    await NC.genereaza();
    egal("factura de discount fără descărcare de stoc: 4111 = 709 cu minus, TVA cu minus", [nf(FDISC, "venit:709"), nf(FDISC, "tva")], [["4111.00044", "709", -50], ["4111.00044", "4427", -10.5]]);
    q(`DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FDISC}`);
    q(`DELETE FROM facturi_linii WHERE factura_id = ${FDISC}`);
    q(`DELETE FROM facturi WHERE id = ${FDISC}`);
    await cer("post", "/financiar/note-contabile/conturi-facturi", STEFA, { body: { cheie: "venit_produs", cont: "7015" } });
    await cer("post", "/financiar/note-contabile/conturi-facturi", STEFA, { body: { cheie: "venit_marfa", cont: "707" } });
    q(`UPDATE note_contabile SET stare = 'propusa' WHERE sursa_tip = 'factura' AND sursa_id = ${FS} AND rol = 'venit:7015'`);
    await NC.genereaza();
    egal("puse înapoi conturile din oficiu: nimic rămas în tabelul de reguli, notele ca la început", [q(`SELECT COUNT(*) AS n FROM note_reguli WHERE cheie LIKE 'factura:%'`)[0].n, nf(FV, "venit:7015"), nf(FV, "venit:707")], ["0", ["4111.00044", "7015", 1000], ["4111.00044", "707", 100]]);
  }
  egal("factura dinainte de 01.11.2026 nu primește note", q(`SELECT COUNT(*) AS n FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FVECHE}`)[0].n, "0");
  egal("factură de furnizor: contul învățat din Conta pentru furnizorul ăsta (3028), pe analiticul lui; TVA pe 4426", [nf(FA, "cost"), nf(FA, "tva")], [["3028", "401.00888", 500], ["4426", "401.00888", 105]]);
  egal("factura legată de o recepție: stocul e în nota recepției, aici rămâne doar TVA-ul", [nf(FACT, "cost"), nf(FACT, "tva")], [null, ["4426", "401.00777", 1302]]);
  q(`DELETE FROM conta_model WHERE firma_cif = '98661' AND fel = 'cheltuiala_furnizor'`);
  await NC.genereaza();
  egal("fără nimic învățat despre furnizor, cheltuiala stă pe 473, de lămurit", nf(FA, "cost"), ["473", "401.00888", 500]);
  const rz = await NC.rezumat({ firma: F1, de: "2031-04-01", la: "2031-04-30" });
  egal("rezumatul adună în bază și strânge analiticele pe sintetic", [rz.note, rz.suma, rz.centralizator.find((x) => x.credit === "4427").debit], [7, 1694, "4111.*"]);

  console.log("\n── Nota legată de o factură ────────────────────────────────");
  const FB = 98656;
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FB}, 'X', 10, ${FZ}, 'achizitie', '2031-04-05', 'emisa', 'FZ 3003', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FB}, NULL, 'Total factură', 1, 5000, 21)`);
  await NC.genereaza();
  const idNota = (tip, id, rol) => Number(unul(`SELECT id FROM note_contabile WHERE sursa_tip = '${tip}' AND sursa_id = ${id} AND rol = '${rol}'`));
  const N1 = idNota("iesire", ies, "consum"), N2 = idNota("iesire", ies2, "consum_intern"), N3 = idNota("iesire", ies, "in_curs");
  egal("factura nelegată de nimic: tot netul e de asociat (notele făcute din ea nu se scad)", [(await NC.facturaCuRest(FB)).net, (await NC.facturaCuRest(FB)).rest], [5000, 5000]);
  r = await cer("get", `/financiar/note-contabile/${N1}`, FIN, { query: {} });
  bine("pagina notei are câmpul „Factura asociată”, cu facturile de ales și cât a rămas din fiecare", r.cod === 200 && r.corp.includes("data-camp-factura") && r.corp.includes(`#${FB} · FZ 3003 · Nc Furnizor SA`) && r.corp.includes("data-cauta-factura"));
  {
    const nf = idNota("factura", FB, "cost") || Number(unul(`SELECT MIN(id) FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FB}`));
    const rp = await cer("get", `/financiar/note-contabile/${nf}`, FIN, { query: {} });
    const pan = rp.corp.slice(rp.corp.indexOf("data-panou-document"));
    bine("la „Modifică”, lângă formular stă documentul: factura cu partenerul, data, totalurile și liniile ei, plus celelalte note", rp.cod === 200 && rp.corp.includes("data-nota-cu-document") && pan.includes("data-doc-factura") && pan.includes("FZ 3003") && pan.includes("Nc Furnizor SA") && pan.includes("05.04.2031") && pan.includes("Total factură") && /5\.000,00/.test(pan) && /1\.050,00/.test(pan) && pan.includes("Celelalte note ale documentului") && rp.corp.includes("data-valideaza-nota"), rp.cod + " nota " + nf);
  }
  const corp = (factura) => ({ cont_debit: "601.01", cont_credit: "301.02", suma: "3000", factura });
  r = await cer("post", `/financiar/note-contabile/${N1}`, FIN, { body: corp(`#${FB} · FZ 3003 · orice text din listă`) });
  egal("prima notă legată: din 5.000 rămân 2.000", [/ok=/.test(unde(r)), (await NC.facturaCuRest(FB)).asociat, (await NC.facturaCuRest(FB)).rest], [true, 3000, 2000]);
  await cer("post", `/financiar/note-contabile/${N2}`, FIN, { body: { cont_debit: "6028", cont_credit: "3028", suma: "1200", factura: String(FB) } });
  egal("a doua notă pe aceeași factură: rămân 800", (await NC.facturaCuRest(FB)).rest, 800);
  r = await cer("post", `/financiar/note-contabile/${N3}`, FIN, { body: { cont_debit: "331", cont_credit: "711", suma: "3000", factura: `#${FB}` } });
  bine("a treia depășește valoarea facturii: se salvează, dar mesajul o spune", /dep%C4%83%C8%99esc/.test(unde(r)) && (await NC.facturaCuRest(FB)).rest === -2200, unde(r));
  await cer("post", `/financiar/note-contabile/${N3}`, FIN, { body: { cont_debit: "331", cont_credit: "711", suma: "3000", factura: "" } });
  egal("câmpul golit desface legătura; suma se întoarce în factură", [(await NC.facturaCuRest(FB)).rest, unul(`SELECT factura_id FROM note_contabile WHERE id = ${N3}`)], [800, null]);
  await cer("post", `/financiar/note-contabile/${N1}`, FIN, { body: { cont_debit: "601.01", cont_credit: "301.02", suma: "2500" } });
  egal("o salvare fără câmpul facturii păstrează legătura, iar suma nouă se scade din factură", [Number(unul(`SELECT factura_id FROM note_contabile WHERE id = ${N1}`)), (await NC.facturaCuRest(FB)).rest], [FB, 1300]);
  r = await cer("post", `/financiar/note-contabile/${N1}`, FIN, { body: corp("text fără număr") });
  bine("un text care nu e o factură din listă e refuzat", /eroare=/.test(unde(r)) && Number(unul(`SELECT factura_id FROM note_contabile WHERE id = ${N1}`)) === FB);
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F1), de: "2026-11-01", la: "2031-12-31", vedere: "paleti" } });
  bine("în listă, sub document, apare factura legată", r.corp.includes("data-factura-asociata") && r.corp.includes("factura FZ 3003"));
  egal("căutarea găsește factura după număr, chiar scris legat", (await NC.facturiDeAsociat({ cauta: "FZ3003" })).some((x) => Number(x.id) === FB) || (await NC.facturiDeAsociat({ cauta: "3003" })).some((x) => Number(x.id) === FB), true);

  console.log("\n── Legarea de factură schimbă nota ─────────────────────────");
  const stareaNotei = (id) => { const x = q(`SELECT operatiune, cont_debit, cont_credit, partener_id, firma_id, stare, factura_id, explicatie FROM note_contabile WHERE id = ${id}`)[0]; return x; };
  egal("consum intern legat de o factură de FURNIZOR rămâne consum intern", stareaNotei(N2).operatiune, "consum_intern");
  r = await cer("post", `/financiar/note-contabile/${N2}`, FIN, { body: { cont_debit: "6028", cont_credit: "3028", suma: "1200", factura: String(FV) } });
  let sn = stareaNotei(N2);
  egal("consum intern legat de o factură EMISĂ devine descărcare de gestiune la vânzare: 607 = 3028, pe clientul facturii", [sn.operatiune, sn.cont_debit, sn.cont_credit, Number(sn.partener_id), Number(sn.firma_id), Number(sn.factura_id)], ["descarcare_vanzare", "607", "3028", CL, F1, FV]);
  bine("mesajul spune că nota s-a schimbat, iar explicația numește factura și clientul", /schimbat/.test(decodeURIComponent(unde(r))) && /Descărcare de gestiune la vânzare, factura NCF/.test(sn.explicatie), unde(r) + " | " + sn.explicatie);
  await NC.genereaza();
  egal("generarea nu o întoarce la consum intern cât timp e legată", stareaNotei(N2).operatiune, "descarcare_vanzare");
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F1), de: "2031-01-01", la: "2031-12-31", operatiune: "descarcare_vanzare" } });
  bine("filtrul de operațiune o găsește la „Descărcare de gestiune la vânzare”", r.cod === 200 && r.corp.includes("Descărcare de gestiune la vânzare"));
  await cer("post", `/financiar/note-contabile/${N2}`, FIN, { body: { cont_debit: "607", cont_credit: "3028", suma: "1200", factura: "" } });
  egal("legătura desfăcută: nota redevine propunere", [stareaNotei(N2).stare, stareaNotei(N2).factura_id], ["propusa", null]);
  await NC.genereaza();
  sn = stareaNotei(N2);
  egal("…și la următoarea generare e iar consum intern, 6028 = 3028", [sn.operatiune, sn.cont_debit, sn.cont_credit], ["consum_intern", "6028", "3028"]);
  const NR = idNota("receptie", R2, "stoc:materie");
  r = await cer("post", `/financiar/note-contabile/${NR}`, FIN, { body: { cont_debit: "301", cont_credit: "408", suma: "1500", factura: String(FB) } });
  sn = stareaNotei(NR);
  bine("recepția „factura nesosită” legată de factura furnizorului trece de pe 408 pe 401", sn.operatiune === "receptie" && sn.cont_debit === "301" && /^401/.test(sn.cont_credit) && Number(sn.partener_id) === FZ, JSON.stringify(sn));
  await cer("post", `/financiar/note-contabile/${NR}/propunere`, FIN, { body: {} });
  await NC.genereaza();
  sn = stareaNotei(NR);
  egal("„Înapoi la propunere” desface și factura; nota e iar pe 408", [sn.operatiune, sn.cont_credit.slice(0, 3), sn.factura_id], ["receptie_fara_factura", "408", null]);

  console.log("\n── Filtrul de firmă și perioada ────────────────────────────");
  const f0 = await FF.citeste({}, "2031-06-15");
  egal("din oficiu: cumulat, anul curent întreg", [f0.firma, f0.de, f0.la, f0.implicit], [0, "2031-01-01", "2031-12-31", true]);
  egal("la Note contabile, din oficiu e luna în curs (și februarie are 28 de zile)", [(await FF.citeste({}, "2031-06-15", { implicit: "luna" })).de, (await FF.citeste({}, "2031-06-15", { implicit: "luna" })).la, (await FF.citeste({}, "2031-02-03", { implicit: "luna" })).la, (await FF.citeste({ de: "2031-01-01", la: "2031-12-31" }, "2031-06-15", { implicit: "luna" })).de], ["2031-06-01", "2031-06-30", "2031-02-28", "2031-01-01"]);
  egal("o firmă care nu există cade pe cumulat; perioada inversată se îndreaptă", [(await FF.citeste({ firma: "123456", de: "2031-05-01", la: "2031-02-01" })).firma, (await FF.citeste({ de: "2031-05-01", la: "2031-02-01" })).de], [0, "2031-02-01"]);
  const toate = await NC.lista({ de: "2031-01-01", la: "2031-12-31" });
  const peF2 = await NC.lista({ firma: F2, de: "2031-01-01", la: "2031-12-31" });
  const peF1 = await NC.lista({ firma: F1, de: "2031-01-01", la: "2031-12-31" });
  bine("cumulat = firma 1 + firma 2, iar fiecare firmă își vede doar notele ei", toate.length === peF1.length + peF2.length && peF2.length >= 2 && peF2.every((x) => Number(x.firma_id) === F2) && peF1.length >= 2 && peF1.every((x) => Number(x.firma_id) === F1));
  egal("în afara perioadei nu apare nimic din test", (await NC.lista({ firma: F2, de: "2032-01-01", la: "2032-12-31" })).length, 0);
  const AZI = new Date().toISOString().slice(0, 10);
  const aleIesirii = (await NC.lista({ firma: F1, de: AZI, la: AZI })).filter((x) => x.sursa_tip === "iesire" && Number(x.sursa_id) === ies);
  const c = NC.centralizator(aleIesirii).find((x) => x.debit === "331" && x.credit === "711");
  egal("centralizatorul adună pe perechea de conturi (331 = 711: 3.000)", c && c.suma, 3000);

  console.log("\n── Pagina ──────────────────────────────────────────────────");
  r = await cer("get", "/financiar/note-contabile", AGENT, { query: {} });
  bine("agentul nu vede notele contabile", r.cod === 302);
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F1), de: "2031-01-01", la: "2031-12-31" } });
  const stranse = await NC.peProdus({ firma: F1, de: "2026-11-01", la: "2031-12-31" });
  bine("din oficiu notele se văd strânse pe produs: o linie pe operațiune, produs și conturi, cu legătura spre „pe paleți”", r.cod === 200 && r.corp.includes("data-vedere") && r.corp.includes("strânse pe produs") && r.corp.includes("vedere=paleti") && r.corp.includes('data-filtre="note-contabile-produs"') && !r.corp.includes('data-filtre="note-contabile"'), r.cod);
  bine("nota ieșirii spre producție își știe produsul; cea de recepție de la furnizor rămâne singură, pe documentul ei", stranse.some((g) => g.operatiune === "productie_in_curs" && g.produs && g.note >= 1) && stranse.filter((g) => g.operatiune === "receptie" || g.operatiune === "receptie_fara_factura").every((g) => g.produs === "" && g.note === 1), JSON.stringify(stranse.slice(0, 4)));
  egal("suma liniilor strânse e suma notelor", Math.round(stranse.reduce((t, g) => t + g.suma, 0) * 100) / 100, (await NC.rezumat({ firma: F1, de: "2026-11-01", la: "2031-12-31" })).suma);
  r = await cer("get", "/financiar/note-contabile", FIN, { query: { firma: String(F2), de: "2031-01-01", la: "2031-12-31", vedere: "paleti" } });
  bine("pagina are filtrul de firmă și perioadă, centralizatorul, notele firmei și regulile", r.cod === 200 && r.corp.includes("data-filtru-financiar") && r.corp.includes("Nc Warehouse All SRL") && r.corp.includes("Centralizator pe conturi") && r.corp.includes("data-modifica-nota") && r.corp.includes("data-reguli-note") && r.corp.includes("REC-NC-1"), r.cod);
  bine("întâi notele, apoi centralizatorul pe conturi, apoi regulile", r.corp.indexOf("data-modifica-nota") > 0 && r.corp.indexOf("data-modifica-nota") < r.corp.indexOf("data-centralizator-dupa-note") && r.corp.indexOf("data-centralizator-dupa-note") < r.corp.indexOf("data-reguli-note"));
  bine("notele celeilalte firme nu apar acolo", !r.corp.includes("REC-NC-3"));
  r = await cer("get", "/financiar/note-contabile/export.csv", FIN, { query: { firma: String(F1), de: "2031-01-01", la: "2031-12-31" } });
  bine("exportul CSV dă aceleași note, cu conturile", r.cod === 200 && String(r.corp).includes("Cont debit;Cont credit") && String(r.corp).includes(";345;711;3150,00;"), String(r.corp).slice(0, 200));
  r = await cer("get", "/financiar/note-contabile/export.xlsx", FIN, { query: { firma: String(F1), de: "2031-01-01", la: "2031-12-31" } });
  bine("exportul Excel e un .xlsx adevărat (ZIP), cu antet de descărcare", r.cod === 200 && Buffer.isBuffer(r.corp) && r.corp.slice(0, 2).toString() === "PK" && r.corp.length > 2000 && /note-contabile-2031-01-01-2031-12-31/.test(JSON.stringify(r.antet)), r.cod + " " + JSON.stringify(r.antet).slice(0, 200));
  bine("agentul nu-l poate descărca", (await cer("get", "/financiar/note-contabile/export.xlsx", AGENT, { query: {} })).cod === 302);
  r = await cer("post", "/financiar/note-contabile/noua", FIN, { body: { data: "2031-03-31", firma_id: String(F1), document: "NC-TEST 1", cont_debit: "6811", cont_credit: "2813", suma: "250", explicatie: "Nc amortizare" } });
  egal("nota scrisă de mână intră ca atare și nu e atinsă de generare", [/ok=/.test(unde(r)), (await NC.genereaza(), q(`SELECT cont_debit, cont_credit, suma, stare, sursa_tip FROM note_contabile WHERE document = 'NC-TEST 1'`).map((x) => [x.cont_debit, x.cont_credit, Number(x.suma), x.stare, x.sursa_tip]))], [true, [["6811", "2813", 250, "modificata", "manual"]]]);

  console.log("\n── Recepția își caută factura după furnizor și valoare ─────");
  const R7 = 98677, R8 = 98678, FV7 = 98681, FW1 = 98682, FW2 = 98683;
  const stergeV = () => {
    q(`DELETE FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id IN (${R7}, ${R8})`);
    q(`DELETE FROM ct_palet_linii WHERE palet_id IN (SELECT id FROM ct_paleti WHERE receptie_id IN (${R7}, ${R8}))`);
    q(`DELETE FROM ct_paleti WHERE receptie_id IN (${R7}, ${R8})`);
    q(`DELETE FROM receptii WHERE id IN (${R7}, ${R8})`);
    q(`DELETE FROM facturi_linii WHERE factura_id IN (${FV7}, ${FW1}, ${FW2})`);
    q(`DELETE FROM facturi WHERE id IN (${FV7}, ${FW1}, ${FW2})`);
  };
  stergeV();
  q(`INSERT INTO receptii (id, numar, sursa, stare, partiala, partener_id, document_extern, data, finalizata_la) VALUES (${R7}, 'REC-NC-7', 'furnizor', 'finalizata', 0, ${FZ}, 'AVZ 900', '2031-05-10', '2031-05-10 10:00:00'), (${R8}, 'REC-NC-8', 'furnizor', 'finalizata', 0, ${FZ}, 'AVZ 901', '2031-06-10', '2031-06-10 10:00:00')`);
  pal("NCT-V7", MP, 100, 43.21, "materie primă", R7);
  pal("NCT-V8", MP, 100, 70, "materie primă", R8);
  // O singură factură a furnizorului cu aceeași valoare (4.330 față de 4.321, sub 1%), la trei zile după recepție.
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FV7}, 'FV', 7, ${FZ}, 'achizitie', '2031-05-13', 'emisa', 'FV 0007', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FV7}, NULL, 'Total factură', 1, 4330, 21)`);
  // Două facturi cu aceeași valoare pentru cealaltă recepție: nu se ghicește.
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FW1}, 'FW', 1, ${FZ}, 'achizitie', '2031-06-11', 'emisa', 'FW 0001', ${F1}, 1), (${FW2}, 'FW', 2, ${FZ}, 'achizitie', '2031-06-12', 'emisa', 'FW 0002', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FW1}, NULL, 'Total factură', 1, 7000, 21), (${FW2}, NULL, 'Total factură', 1, 7000, 21)`);
  await NC.genereaza();
  const n7 = q(`SELECT operatiune, cont_debit, cont_credit, factura_id, explicatie FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R7}`)[0];
  bine("numărul de pe recepție e al avizului, dar factura furnizorului cu aceeași valoare se leagă singură: 301 = 401", n7.operatiune === "receptie" && n7.cont_debit === "301" && /^401/.test(n7.cont_credit) && /FV 0007/.test(n7.explicatie), JSON.stringify(n7));
  const n8 = q(`SELECT operatiune, cont_credit, factura_id FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R8}`)[0];
  bine("două facturi la fel de potrivite: ERP-ul nu ghicește, recepția rămâne pe 408, de legat de om", n8.operatiune === "receptie_fara_factura" && /^408/.test(n8.cont_credit) && !n8.factura_id, JSON.stringify(n8));
  stergeV();

  console.log("\n── Factura sosită după închiderea lunii ────────────────────");
  // Aceeași recepție și aceeași factură ca mai sus; luna recepției (05.2031) e închisă în Conta.
  q(`INSERT INTO receptii (id, numar, sursa, stare, partiala, partener_id, document_extern, data, finalizata_la) VALUES (${R7}, 'REC-NC-7', 'furnizor', 'finalizata', 0, ${FZ}, 'AVZ 900', '2031-05-10', '2031-05-10 10:00:00')`);
  pal("NCT-V7", MP, 100, 43.21, "materie primă", R7);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FV7}, 'FV', 7, ${FZ}, 'achizitie', '2031-06-03', 'emisa', 'FV 0007', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FV7}, NULL, 'Total factură', 1, 4330, 21)`);
  q(`DELETE FROM conta_luni WHERE firma_id = ${F1} AND luna = '2031-05'`);
  q(`INSERT INTO conta_luni (firma_id, luna, deschisa, vazuta_la, vazuta_de) VALUES (${F1}, '2031-05', 0, '2031-06-05 10:00:00', 'test')`);
  await NC.genereaza();
  const m7 = q(`SELECT operatiune, cont_debit, cont_credit, explicatie FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R7}`)[0];
  bine("luna recepției e închisă: nota recepției NU se schimbă, rămâne pe 408 și spune de ce", m7.operatiune === "receptie_fara_factura" && /^408/.test(m7.cont_credit) && /după închiderea lunii/.test(m7.explicatie), JSON.stringify(m7));
  const c7 = q(`SELECT cont_debit, cont_credit, suma, data FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FV7} AND rol = 'cost'`)[0];
  bine("factura, în luna ei, stinge 408-ul: 408 = 401, la valoarea facturii, fără să mai încarce stocul", c7 && /^408/.test(c7.cont_debit) && /^401/.test(c7.cont_credit) && Number(c7.suma) === 4330 && c7.data === "2031-06-03", JSON.stringify(c7));
  q(`DELETE FROM conta_luni WHERE firma_id = ${F1} AND luna = '2031-05'`);
  await NC.genereaza();
  const d7 = q(`SELECT operatiune, cont_credit FROM note_contabile WHERE sursa_tip = 'receptie' AND sursa_id = ${R7}`)[0];
  const e7 = q(`SELECT cont_debit FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FV7} AND rol = 'cost'`)[0];
  bine("luna deschisă: nota recepției trece direct pe furnizor (401), iar factura rămâne doar cu TVA-ul", d7.operatiune === "receptie" && /^401/.test(d7.cont_credit) && !e7, JSON.stringify([d7, e7]));
  q(`DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FV7}`);
  stergeV();

  console.log("\n── Factura de leasing: fiecare contract pe analiticul lui ───");
  // Vali, 18.12.2026: „leasing-urile nu le vreau pe toate în același cont, vreau fiecare contract pe analiticul lui".
  egal("felul liniei se citește din denumire", ["Rata - principal - Ctr 188117", "Rata - dobanda - Ctr 188117", "Diferente de curs rata - principal - Ctr 188122", "Diferente de curs rata - dobanda - Ctr 188122", "Diferente de curs valutar - plata - Ctr 188121", "Rată - principal - Ctr. nr. 185261", "Rata asigurare CASCO", "Servicii transport", "Rata - principal"].map((d) => { const x = NC.linieLeasing(d); return x ? x.fel + (x.contract ? ":" + x.contract : "") : null; }),
    ["principal:188117", "dobanda", "curs", "curs", "curs", "principal:185261", null, null, "principal"]);
  const FL = 98657, FL2 = 98658;
  const notele = (f) => q(`SELECT rol, cont_debit, cont_credit, suma, stare, operatiune FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${f} ORDER BY rol`).map((x) => [x.rol, x.cont_debit, x.cont_credit, Number(x.suma), x.stare]);
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FL}, 'BCR', 4824768, ${FZ}, 'achizitie', '2031-07-04', 'emisa', 'BCR L.4824768', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES
       (${FL}, NULL, 'Rata - principal - Ctr 188119', 1, 296.02, 21), (${FL}, NULL, 'Rata - principal - Ctr 188117', 1, 6136.84, 21),
       (${FL}, NULL, 'Diferente de curs rata - principal - Ctr 188117', 1, 99.46, 21), (${FL}, NULL, 'Diferente de curs rata - principal - Ctr 188119', 1, 4.80, 21),
       (${FL}, NULL, 'Rata - dobanda - Ctr 188119', 1, 69.84, 21), (${FL}, NULL, 'Rata - dobanda - Ctr 188117', 1, 1447.42, 21),
       (${FL}, NULL, 'Diferente de curs rata - dobanda - Ctr 188117', 1, 23.46, 21), (${FL}, NULL, 'Diferente de curs valutar - plata - Ctr 188117', 1, 7.07, 21),
       (${FL}, NULL, 'Rata - principal - Ctr 188117', 1, 10, 21)`);
  await NC.genereaza();
  const fz401 = notele(FL).length ? notele(FL)[0][2] : "";
  egal("rata fiecărui contract pe 167.<contract>, dobânda pe 666, diferențele de curs pe 668, TVA-ul pe 4426", notele(FL), [
    ["cost:167.188117", "167.188117", fz401, 6146.84, "propusa"], ["cost:167.188119", "167.188119", fz401, 296.02, "propusa"],
    ["cost:666", "666", fz401, 1517.26, "propusa"], ["cost:668", "668", fz401, 134.79, "propusa"], ["tva", "4426", fz401, 1699.93, "propusa"]]);
  bine("toate rândurile sunt pe furnizor (401)", /^401/.test(fz401), fz401);
  bine("nu mai e nicio notă cu tot costul într-un singur cont", !notele(FL).some((x) => x[0] === "cost"));
  egal("suma rândurilor de cost e valoarea fără TVA a facturii", Math.round(notele(FL).filter((x) => /^cost:/.test(x[0])).reduce((s2, x) => s2 + x[3], 0) * 100) / 100, 8094.91);
  // O rată fără număr de contract n-are analitic: nu se scrie pe „167." gol, rămâne pe contul furnizorului / de lămurit.
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FL}, NULL, 'Rata - principal', 1, 77, 21)`);
  await NC.genereaza();
  bine("rata fără număr de contract nu ajunge pe un 167 fără analitic", !notele(FL).some((x) => /^167\.?$/.test(x[1])) && notele(FL).some((x) => x[3] === 77 && !/^167/.test(x[1])), JSON.stringify(notele(FL)));
  q(`DELETE FROM facturi_linii WHERE factura_id = ${FL} AND denumire = 'Rata - principal'`);
  // O notă veche, încă PROPUSĂ, cu tot costul într-un cont, nu ține locul: e înlocuită de rândurile pe contracte.
  q(`DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id = ${FL}`);
  q(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, stare, generat_la) VALUES (${F1}, '2031-07-04', 'factura_furnizor', 'factura', ${FL}, 'cost', 'BCR L.4824768', '668', '401', 8094.91, 'Nc leasing propus', ${FZ}, 'propusa', '2031-07-04 10:00:00')`);
  await NC.genereaza();
  bine("nota propusă cu tot costul pe 668 dispare și vin rândurile pe contracte", !notele(FL).some((x) => x[0] === "cost") && notele(FL).some((x) => x[0] === "cost:167.188117"), JSON.stringify(notele(FL)));
  // Conturile se schimbă din „Conturile facturilor", ca la celelalte.
  r = await NC.schimbaContFactura("leasing_dobanda", "6661", FIN);
  bine("contul dobânzii se poate schimba din pagină", r.ok === true, JSON.stringify(r));
  await NC.genereaza();
  bine("…și nota propusă îl urmează", notele(FL).some((x) => x[0] === "cost:6661" && x[3] === 1517.26) && !notele(FL).some((x) => x[0] === "cost:666"), JSON.stringify(notele(FL)));
  await NC.schimbaContFactura("leasing_dobanda", "666", FIN);
  await NC.genereaza();
  egal("pus înapoi pe 666", notele(FL).filter((x) => /^cost:66/.test(x[0])).map((x) => x[0]), ["cost:666", "cost:668"]);
  // O linie care nu e nici rată, nici dobândă, nici diferență de curs merge pe contul obișnuit al furnizorului (aici de lămurit).
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FL}, NULL, 'Taxa administrare contract', 1, 50, 21)`);
  await NC.genereaza();
  bine("linia de alt fel rămâne pe rândul ei, cu contul furnizorului sau de lămurit", notele(FL).some((x) => x[3] === 50 && /^cost:/.test(x[0]) && !/^cost:(167|666|668)/.test(x[0])), JSON.stringify(notele(FL)));
  // Factura care are deja costul într-o singură notă ținută de om (cele din decembrie, scrise pe 668) rămâne cu ea.
  q(`INSERT INTO facturi (id, serie, numar, partener_id, directie, data_emiterii, status, document_extern, firma_id, activ) VALUES (${FL2}, 'BCR', 4826234, ${FZ}, 'achizitie', '2031-07-04', 'emisa', 'BCR L.4826234', ${F1}, 1)`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FL2}, NULL, 'Rata - principal - Ctr 185781', 1, 1773.58, 21), (${FL2}, NULL, 'Rata - dobanda - Ctr 185781', 1, 391.19, 21)`);
  q(`INSERT INTO note_contabile (firma_id, data, operatiune, sursa_tip, sursa_id, rol, document, cont_debit, cont_credit, suma, explicatie, partener_id, stare, generat_la) VALUES (${F1}, '2031-07-04', 'factura_furnizor', 'factura', ${FL2}, 'cost', 'BCR L.4826234', '668', '401', 2164.77, 'Nc leasing vechi', ${FZ}, 'validata', '2031-07-04 10:00:00')`);
  await NC.genereaza();
  egal("factura cu costul deja validat într-o notă nu primește și rândurile pe contracte", notele(FL2).filter((x) => /^cost/.test(x[0])).map((x) => [x[0], x[1], x[3], x[4]]), [["cost", "668", 2164.77, "validata"]]);
  // O factură obișnuită, cu o linie care doar începe cu „Rata", nu e de leasing.
  q(`DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id IN (${FL},${FL2})`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${FL},${FL2})`);
  q(`INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${FL}, NULL, 'Rata asigurare CASCO', 1, 300, 21), (${FL}, NULL, 'Diferente de curs', 1, 5, 21)`);
  await NC.genereaza();
  egal("factură cu „Rata asigurare” și o diferență de curs: nu e de leasing, rămâne cu o singură notă de cost", notele(FL).filter((x) => /^cost/.test(x[0])).map((x) => [x[0], x[3]]), [["cost", 305]]);
  q(`DELETE FROM note_contabile WHERE sursa_tip = 'factura' AND sursa_id IN (${FL},${FL2})`);
  q(`DELETE FROM facturi_linii WHERE factura_id IN (${FL},${FL2})`);
  q(`DELETE FROM facturi WHERE id IN (${FL},${FL2})`);

  curata();
  console.log(esecuri ? `\n${esecuri} eșecuri.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (_) {} process.exit(1); });
