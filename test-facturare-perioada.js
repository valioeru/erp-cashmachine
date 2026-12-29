"use strict";
// Facturarea perioadei Sameday din raportul de consum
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
for (const m of ["comenzi-zi","facturi"]) require(path.join(RAD, "modules", m + ".js")).register(router);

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

// ---- facturarea perioadei Sameday: raport de consum, email, factură ciornă ----
const FP = require(path.join(RAD, "lib", "facturare-perioada.js"));
const CZ = require(path.join(RAD, "modules", "comenzi-zi.js"));
const C0 = "/rapoarte/comenzi-la-zi";
const ex = (s) => execFileSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
const ADMIN = { id: 97421, nume: "Vali", rol: "admin", email: "v.fp@test.ro" };
const GABI = { id: 97422, nume: "Gabriela Tecuceanu", rol: "vanzari", email: "g.fp@test.ro", sectiuni: "/rapoarte/comenzi-la-zi" };
const FARA = { id: 97424, nume: "Ion", rol: "vanzari", email: "i.fp@test.ro", sectiuni: "/crm" };
const PART = 97431, P1 = 97441, P2 = 97442;

function curata() {
  for (const s of [
    "UPDATE consumabile_zile SET comanda_id = NULL WHERE data LIKE '2098-%'",
    "DELETE FROM facturare_perioade WHERE de_la LIKE '2098-%'",
    "DELETE FROM anunturi_utilizator WHERE utilizator_id BETWEEN 97421 AND 97429",
    "DELETE FROM facturi_comenzi WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = 97431)",
    "DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE partener_id = 97431)",
    "UPDATE comenzi SET factura_id = NULL WHERE partener_id = 97431",
    "DELETE FROM facturi WHERE partener_id = 97431",
    "DELETE FROM comenzi_istoric WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 97431)",
    "DELETE FROM rezervari_stoc WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 97431)",
    "DELETE FROM comenzi_linii WHERE comanda_id IN (SELECT id FROM comenzi WHERE partener_id = 97431)",
    "DELETE FROM comenzi WHERE partener_id = 97431",
    "DELETE FROM consumabile_linii WHERE zi_id IN (SELECT id FROM consumabile_zile WHERE data LIKE '2098-%')",
    "DELETE FROM consumabile_zile WHERE data LIKE '2098-%'",
    "DELETE FROM consumabile_produse WHERE cod LIKE 'TSTFP%'",
    "DELETE FROM email_mesaje WHERE gmail_id LIKE 'tstfp%'",
    "DELETE FROM email_conturi WHERE adresa = 'g.fp@test.ro'",
    "DELETE FROM mk_contacte WHERE partener_id = 97431",
    "DELETE FROM interactiuni WHERE partener_id = 97431",
    "DELETE FROM produse WHERE id IN (97441, 97442)",
    "DELETE FROM parteneri WHERE id = 97431",
    "DELETE FROM setari_app WHERE cheie = 'sameday_partener_id'",
    "DELETE FROM utilizatori WHERE id BETWEEN 97421 AND 97429",
  ]) execFileSync("psql", ["-X", "-q", "-c", s], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
}
function puneZi(data, linii, cuComanda) {
  ex(`INSERT INTO consumabile_zile (client, data, sursa) VALUES ('Sameday', '${data}', 'comenzi aprobate')`);
  const z = q("SELECT id FROM consumabile_zile WHERE client = 'Sameday' AND data = ?", [data])[0];
  for (const [cod, cant, pret] of linii) ex(`INSERT INTO consumabile_linii (zi_id, produs_id, cantitate, pret) SELECT ${z.id}, id, ${cant}, ${pret} FROM consumabile_produse WHERE cod = '${cod}'`);
  if (!cuComanda) return null;
  ex(`INSERT INTO comenzi (partener_id, numar, data, status, agent_id) VALUES (${PART}, 'FP-${data}', '${data}', 'livrata', 97422)`);
  const c = Number(unul("SELECT id FROM comenzi WHERE partener_id = ? AND numar = ?", [PART, "FP-" + data]));
  const prod = { TSTFP1: P1, TSTFP2: P2 };
  for (const [cod, cant, pret] of linii) ex(`INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar) VALUES (${c}, ${prod[cod]}, ${cant}, ${pret})`);
  ex(`UPDATE consumabile_zile SET comanda_id = ${c} WHERE id = ${z.id}`);
  return c;
}

(async () => {
  curata();
  for (const s of [
    `INSERT INTO utilizatori (id, nume, email, parola_hash, parola_salt, rol) VALUES (97421,'Vali','v.fp@test.ro','x','y','admin'), (97422,'Gabriela Tecuceanu','g.fp@test.ro','x','y','vanzari')`,
    `INSERT INTO parteneri (id, nume, cui, tip) VALUES (${PART}, 'DELIVERY SOLUTIONS FP TEST SA', 'RO97431', 'client')`,
    `INSERT INTO setari_app (cheie, valoare) VALUES ('sameday_partener_id', '${PART}')`,
    `INSERT INTO produse (id, cod, denumire, unitate_masura, activ, cota_tva) VALUES (${P1}, 'TSTFPP1', 'TSTFP Plic C5', 'buc', 1, 21), (${P2}, 'TSTFPP2', 'TSTFP Cutie medie', 'buc', 1, 21)`,
    `INSERT INTO consumabile_produse (cod, denumire, um, pret, produs_id, ordine) VALUES ('TSTFP1', 'Plic C5 (raport)', 'buc', 0.1, ${P1}, 1), ('TSTFP2', 'Cutie medie (raport)', 'buc', 3, ${P2}, 2)`,
    `INSERT INTO mk_contacte (partener_id, nume, functie, email, activ) VALUES (${PART}, 'Maria Achizitii', 'achiziții', 'maria@sd-test.ro', 1), (${PART}, 'Dragoș Ionescu', 'operațiuni', 'dragos@sd-test.ro', 1)`,
  ]) ex(s);
  // 02 și 03 iunie au comandă; 04 iunie nu. Cutia își schimbă prețul pe 03.
  const c1 = puneZi("2098-06-02", [["TSTFP1", 1000, 0.1], ["TSTFP2", 10, 3]], true);
  const c2 = puneZi("2098-06-03", [["TSTFP1", 500, 0.1], ["TSTFP2", 20, 3.5]], true);
  puneZi("2098-06-04", [["TSTFP1", 100, 0.1]], false);

  console.log("\nCând se poate factura:");
  const P = { deLa: "2098-06-01", panaLa: "2098-06-15", facturare: "2098-06-13" }; // 15.06.2098 e duminică → vineri 13
  // Vali, 29.12.2026: se facturează în orice zi a perioadei, cu suma la zi; înainte doar din ajunul închiderii.
  egal("înainte să înceapă perioada nu", FP.seFactureaza(P, "2098-05-31"), false);
  egal("din prima zi a perioadei da", FP.seFactureaza(P, "2098-06-01"), true);
  egal("la mijlocul ei da", FP.seFactureaza(P, "2098-06-05"), true);
  egal("în ajunul facturării da", FP.seFactureaza(P, "2098-06-12"), true);
  egal("și cu întârziere", FP.seFactureaza(P, "2098-07-20"), true);
  egal("perioadele de dinainte de decembrie 2026 nu", FP.seFactureaza({ deLa: "2026-11-16", panaLa: "2026-11-30", facturare: "2026-11-30" }, "2026-12-15"), false);
  egal("14 decembrie 2026 da", FP.seFactureaza({ deLa: "2026-12-01", panaLa: "2026-12-15", facturare: "2026-12-15" }, "2026-12-14"), true);
  egal("3 decembrie 2026 da", FP.seFactureaza({ deLa: "2026-12-01", panaLa: "2026-12-15", facturare: "2026-12-15" }, "2026-12-03"), true);

  console.log("\nRaportul de consum:");
  const r = await FP.raport("2098-06-01", "2098-06-15");
  egal("total fără TVA", r.total, 1000 * 0.1 + 30 + 50 + 70 + 10);
  egal("un rând pe produs și preț", r.produse.map((x) => [x.cod, x.cantitate, x.pret, x.valoare]), [["TSTFP1", 1600, 0.1, 160], ["TSTFP2", 10, 3, 30], ["TSTFP2", 20, 3.5, 70]]);
  egal("la zi până pe", r.panaLaReal, "2098-06-04");
  egal("ziua fără comandă e spusă", r.faraComanda.map((z) => z.data), ["2098-06-04"]);
  const x = FP.xlsx(r);
  bine("Excelul e un zip cu nume curat", x.buf.slice(0, 2).toString() === "PK" && x.nume === "Raport_consum_Sameday_01.06.2098_-_04.06.2098.xlsx", x.nume);

  console.log("\nÎn raportul Sameday:");
  CZ.__test.azi = "2098-06-10";
  let pg = (await cer("get", C0, GABI, { query: { luna: "2098-06" } })).corp;
  bine("la mijlocul perioadei: butoanele sunt deja, cu „Facturează azi, cu suma la zi”", pg.includes('data-facturare-perioada="2098-06-01"') && /Facturează azi, cu suma la zi/.test(pg) && /sau oricând, cu suma la zi/.test(pg));
  CZ.__test.azi = "2098-05-30";
  bine("înainte să înceapă perioada: fără butoane", !(await cer("get", C0, GABI, { query: { luna: "2098-06" } })).corp.includes("data-facturare-perioada"));
  CZ.__test.azi = "2098-06-10";
  CZ.__test.azi = "2098-06-13";
  pg = (await cer("get", C0, GABI, { query: { luna: "2098-06" } })).corp;
  bine("în fereastră: Raport de consum, Trimite pe email, Generează factura", pg.includes('data-facturare-perioada="2098-06-01"') && pg.includes("data-raport-consum") && pg.includes("data-trimite-raport") && pg.includes("data-spre-factura"), pg.slice(pg.indexOf("De facturat"), pg.indexOf("De facturat") + 300));
  pg = (await cer("get", C0, FARA, { query: { luna: "2098-06" } })).corp || "";
  bine("cine n-are raportul nu le vede", !pg.includes("data-facturare-perioada"));

  console.log("\nPagina perioadei și Excelul:");
  let rp = await cer("get", C0 + "/facturare", GABI, { query: { de_la: "2098-06-01" } });
  bine("raportul se vede, cu total și ziua fără comandă", rp.cod === 200 && /data-total-raport>\s*260,00/.test(rp.corp) && rp.corp.includes("Zile fără comanda zilei") && rp.corp.includes("04.06.2098") && rp.corp.includes("data-genereaza-factura"), rp.cod);
  rp = await cer("get", C0 + "/facturare", GABI, { query: { de_la: "2026-11-16" } });
  bine("perioadă veche: trimis înapoi la raport", rp.cod === 302 && unde(rp).startsWith(C0 + "?mesaj="), unde(rp));
  rp = await cer("get", C0 + "/facturare", FARA, { query: { de_la: "2098-06-01" } });
  bine("fără drept: trimis înapoi", rp.cod === 302 && unde(rp) === C0);
  rp = await cer("get", C0 + "/facturare/raport.xlsx", GABI, { query: { de_la: "2098-06-01" } });
  bine("Excelul se descarcă", rp.cod === 200 && /Raport_consum_Sameday_01\.06\.2098_-_04\.06\.2098\.xlsx"/.test(String(rp.antet["Content-Disposition"])) && Buffer.isBuffer(rp.corp), rp.antet["Content-Disposition"]);
  bine("se ține minte că s-a scos raportul", Boolean(unul("SELECT raport_la FROM facturare_perioade WHERE de_la = '2098-06-01'")));

  console.log("\nEmailul:");
  rp = await cer("get", C0 + "/facturare/email", GABI, { query: { de_la: "2098-06-01" } });
  bine("fereastra de email: Salut Dragoș, perioada, totalul, atașamentul", rp.cod === 200 && rp.corp.includes("Salut Dragoș,") && rp.corp.includes("01.06.2098 – 04.06.2098") && rp.corp.includes("260,00 lei") && rp.corp.includes("data-atasament") && rp.corp.includes("în vederea facturării"), rp.cod);
  bine("Dragoș e bifat, celălalt contact nu", /value="dragos@sd-test\.ro" style="width:auto" checked/.test(rp.corp) && /value="maria@sd-test\.ro" style="width:auto">/.test(rp.corp));
  ex(`INSERT INTO mk_contacte (partener_id, nume, email, activ) VALUES (${PART}, 'No Reply', 'no-reply@facturi-test.ro', 1)`);
  ex(`UPDATE mk_contacte SET activ = 0 WHERE partener_id = ${PART} AND email = 'dragos@sd-test.ro'`);
  rp = await cer("get", C0 + "/facturare/email", GABI, { query: { de_la: "2098-06-01" } });
  bine("fără Dragoș pe fișă: nimic bifat, se spune; adresa no-reply nu se propune", rp.corp.includes("data-fara-dragos") && !/style="width:auto" checked/.test(rp.corp) && !rp.corp.includes("no-reply@facturi-test.ro") && rp.corp.includes("maria@sd-test.ro"));
  ex(`UPDATE mk_contacte SET activ = 1 WHERE partener_id = ${PART} AND email = 'dragos@sd-test.ro'`);
  let plecat = null;
  FP.__mail = { trimiteDeLa: async (om, m) => { plecat = { om, m }; return { prin: "test", expeditor: "g.fp@test.ro" }; } };
  rp = await cer("post", C0 + "/facturare/email", GABI, { body: { de_la: "2098-06-01", subiect: "S", corp: "C" } });
  bine("fără destinatar nu pleacă", rp.cod === 302 && /eroare=/.test(unde(rp)) && plecat === null, unde(rp));
  const subiect = FP.propunere({ r, om: GABI }).subiect;
  rp = await cer("post", C0 + "/facturare/email", GABI, { body: { de_la: "2098-06-01", "catre[]": "dragos@sd-test.ro", subiect, corp: "Salut Dragoș,\nte rog să verifici." } });
  bine("pleacă cu raportul atașat", rp.cod === 302 && plecat && plecat.m.catre.join() === "dragos@sd-test.ro" && plecat.m.atasamente.length === 1 && /\.xlsx$/.test(plecat.m.atasamente[0].nume) && plecat.m.atasamente[0].continut.slice(0, 2).toString() === "PK", unde(rp));
  let st = q("SELECT * FROM facturare_perioade WHERE de_la = '2098-06-01'")[0];
  bine("trimiterea e notată, cu totalul", st.email_catre === "dragos@sd-test.ro" && Number(st.raport_total) === 260 && Boolean(st.email_la), JSON.stringify(st));
  egal("și pe fișa clientului", Number(unul("SELECT COUNT(*) FROM interactiuni WHERE partener_id = ? AND tip = 'email'", [PART])), 1);
  rp = await cer("get", C0 + "/facturare", GABI, { query: { de_la: "2098-06-01" } });
  bine("pagina spune că n-a răspuns încă", rp.corp.includes("data-fara-raspuns") && !rp.corp.includes("data-raspuns "));
  // Răspunsul lui, adus de sincronizarea de email.
  ex(`INSERT INTO email_conturi (adresa, eticheta) VALUES ('g.fp@test.ro', 'test')`);
  const cont = Number(unul("SELECT id FROM email_conturi WHERE adresa = 'g.fp@test.ro'"));
  ex(`INSERT INTO email_mesaje (cont_id, gmail_id, data, de_la, de_la_nume, subiect, snippet, directie) VALUES (${cont}, 'tstfp-alt', '2098-06-13 10:00:00', 'altcineva@sd-test.ro', 'Alt Om', 'Re: ${subiect}', 'nu eu', 'primit')`);
  rp = await cer("get", C0 + "/facturare", GABI, { query: { de_la: "2098-06-01" } });
  bine("mesajul altcuiva nu e luat drept răspuns", rp.corp.includes("data-fara-raspuns"));
  ex(`INSERT INTO email_mesaje (cont_id, gmail_id, data, de_la, de_la_nume, subiect, snippet, directie) VALUES (${cont}, 'tstfp-1', '2098-06-13 11:00:00', 'dragos@sd-test.ro', 'Dragoș Ionescu', 'RE: ${subiect}', 'Salut, e în regulă, puteți factura.', 'primit')`);
  rp = await cer("get", C0 + "/facturare", GABI, { query: { de_la: "2098-06-01" } });
  bine("răspunsul lui Dragoș se vede, cu textul", rp.corp.includes("A răspuns Dragoș Ionescu") && rp.corp.includes("e în regulă, puteți factura") && !rp.corp.includes("data-fara-raspuns"));
  pg = (await cer("get", C0, GABI, { query: { luna: "2098-06" } })).corp;
  bine("și pe rândul din raport", pg.includes("raport trimis 13.") || pg.includes("raport trimis"), "") ;
  bine("rândul spune că a răspuns", pg.includes("a răspuns Dragoș Ionescu"));

  console.log("\nFactura ciornă:");
  rp = await cer("post", C0 + "/facturare/factura", FARA, { body: { de_la: "2098-06-01" } });
  bine("fără drept nu se face", unde(rp) === C0 && Number(unul("SELECT COUNT(*) FROM facturi WHERE partener_id = ?", [PART])) === 0);
  rp = await cer("post", C0 + "/facturare/factura", GABI, { body: { de_la: "2098-06-01" } });
  const fid = Number(unul("SELECT id FROM facturi WHERE partener_id = ?", [PART]));
  bine("se face și duce la ea", rp.cod === 302 && unde(rp).startsWith(`/facturi/${fid}?mesaj=`), unde(rp));
  const f = q("SELECT * FROM facturi WHERE id = ?", [fid])[0];
  egal("e ciornă, pe client, cu perioada în observații", [f.status, Number(f.partener_id), f.observatii, f.numar], ["ciorna", PART, "Consumabile livrate în perioada 01.06.2098 – 04.06.2098", null]);
  const linii = () => q("SELECT produs_id, denumire, cantitate, pret_unitar, cota_tva, cantitate_comenzi, comanda_linie_id FROM facturi_linii WHERE factura_id = ? ORDER BY produs_id, pret_unitar", [fid]);
  egal("toate produsele din raport, și ziua fără comandă: un rând pe produs și preț (din comenzi vin 1500 din 1600)", linii().map((l) => [Number(l.produs_id), Number(l.cantitate), Number(l.pret_unitar), Number(l.cota_tva), Number(l.cantitate_comenzi)]), [[P1, 1600, 0.1, 21, 1500], [P2, 10, 3, 21, 10], [P2, 20, 3.5, 21, 20]]);
  egal("factura e cât raportul și știe din ce raport vine", [Number(unul("SELECT SUM(cantitate * pret_unitar) FROM facturi_linii WHERE factura_id = ?", [fid])), unul("SELECT din_raport_consum FROM facturi WHERE id = ?", [fid])], [260, "2098-06-01"]);
  egal("ambele comenzi sunt pe factură și facturate", q("SELECT id, factura_id, status FROM comenzi WHERE partener_id = ? ORDER BY id", [PART]).map((c) => [Number(c.id), Number(c.factura_id), c.status]), [[c1, fid, "livrata"], [c2, fid, "livrata"]]);
  egal("legătura cu comenzile", q("SELECT comanda_id FROM facturi_comenzi WHERE factura_id = ? ORDER BY comanda_id", [fid]).map((x) => Number(x.comanda_id)), [c1, c2]);
  bine("mesajul spune ce a intrat", /2 comenzi zilnice/.test(decodeURIComponent(unde(rp))) && /260,00 lei fără TVA, cât raportul/.test(decodeURIComponent(unde(rp))), decodeURIComponent(unde(rp)));
  egal("perioada ține minte factura", Number(unul("SELECT factura_id FROM facturare_perioade WHERE de_la = '2098-06-01'")), fid);
  pg = (await cer("get", C0, GABI, { query: { luna: "2098-06" } })).corp;
  bine("rândul din raport duce la factură și nu mai cere alta", pg.includes(`href="/facturi/${fid}"`) && !pg.includes("data-spre-factura"));

  console.log("\nCiorna se modifică:");
  const pf = (await cer("get", `/facturi/${fid}`, GABI)).corp;
  bine("pagina facturii are „Modifică liniile ciornei”", pf.includes("data-modifica-linii") && pf.includes(`action="/facturi/${fid}/linii"`), pf.length);
  const ids = q("SELECT id, produs_id, pret_unitar FROM facturi_linii WHERE factura_id = ? ORDER BY produs_id, pret_unitar", [fid]).map((l) => Number(l.id));
  rp = await cer("post", `/facturi/${fid}/linii`, FARA, { body: { ["cant_" + ids[0]]: "1" } });
  egal("altcineva nu poate", Number(unul("SELECT cantitate FROM facturi_linii WHERE id = ?", [ids[0]])), 1600);
  rp = await cer("post", `/facturi/${fid}/linii`, GABI, { body: { ["cant_" + ids[0]]: "abc" } });
  bine("cantitate greșită: nimic salvat", /nu e un num/.test(decodeURIComponent(unde(rp))) && Number(unul("SELECT cantitate FROM facturi_linii WHERE id = ?", [ids[0]])) === 1600, unde(rp));
  rp = await cer("post", `/facturi/${fid}/linii`, GABI, { body: { ["cant_" + ids[0]]: "1450", ["pret_" + ids[0]]: "0,11", ["cant_" + ids[1]]: "0", nou_den: "Transport", nou_cant: "1", nou_pret: "50", nou_tva: "21" } });
  egal("cantitate și preț schimbate, rând scos, rând nou", linii().map((l) => [l.produs_id ? Number(l.produs_id) : null, l.denumire, Number(l.cantitate), Number(l.pret_unitar), Number(l.cantitate_comenzi)]).sort((a, b) => a[2] - b[2]), [[null, "Transport", 1, 50, 0], [P2, "TSTFP Cutie medie", 20, 3.5, 20], [P1, "TSTFP Plic C5", 1450, 0.11, 1500]]);
  egal("rândul scos a dat înapoi comenzii cele 10 cutii", Number(unul("SELECT COALESCE(cantitate_livrata, 0) FROM comenzi_linii WHERE comanda_id = ? AND produs_id = ?", [c1, P2])), 0);
  bine("mesajul dă totalul nou", /279,50/.test(decodeURIComponent(unde(rp))), decodeURIComponent(unde(rp)));

  console.log("\nRefacerea ciornei:");
  rp = await cer("post", C0 + "/facturare/factura", GABI, { body: { de_la: "2098-06-01" } });
  const fid2 = Number(unul("SELECT id FROM facturi WHERE partener_id = ?", [PART]));
  egal("o singură factură, alta decât prima", [Number(unul("SELECT COUNT(*) FROM facturi WHERE partener_id = ?", [PART])), fid2 !== fid], [1, true]);
  egal("din nou cu tot raportul", q("SELECT produs_id, cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ? ORDER BY produs_id, pret_unitar", [fid2]).map((l) => [Number(l.produs_id), Number(l.cantitate), Number(l.pret_unitar)]), [[P1, 1600, 0.1], [P2, 10, 3], [P2, 20, 3.5]]);
  egal("comenzile nu s-au dublat la facturat", q("SELECT cantitate, COALESCE(cantitate_livrata, 0) AS f FROM comenzi_linii WHERE comanda_id IN (?, ?) ORDER BY id", [c1, c2]).map((l) => Number(l.cantitate) === Number(l.f)), [true, true, true, true]);
  // Factura emisă nu se mai reface; fără comenzi rămase, se spune.
  ex(`UPDATE facturi SET status = 'emisa', numar = 990001 WHERE id = ${fid2}`);
  rp = await cer("post", C0 + "/facturare/factura", GABI, { body: { de_la: "2098-06-01" } });
  bine("după emitere, cu tot raportul facturat, nu se mai face alta", unde(rp).startsWith(C0 + "/facturare?de_la=2098-06-01&mesaj=") && /e deja facturat/.test(decodeURIComponent(unde(rp))) && Number(unul("SELECT COUNT(*) FROM facturi WHERE partener_id = ?", [PART])) === 1, decodeURIComponent(unde(rp)));
  // Prima factură a ieșit doar cu o parte (cum a fost CSHM3533): restul din raport se facturează separat.
  ex(`UPDATE facturi_linii SET cantitate = 600 WHERE factura_id = ${fid2} AND produs_id = ${P1}`);
  ex(`DELETE FROM facturi_linii WHERE factura_id = ${fid2} AND produs_id = ${P2} AND pret_unitar = 3.5`);
  puneZi("2098-06-05", [["TSTFP2", 5, 3.5]], false);
  const rest = await FP.restDeFacturat("2098-06-01", "2098-06-15");
  egal("restul: raportul minus ce e pe factura emisă, pe produs și preț", [rest.linii.map((l) => [l.produs_id, l.cantitate, l.pret, l.valoare]), rest.total, rest.facturat], [[[P1, 1000, 0.1, 100], [P2, 25, 3.5, 87.5]], 187.5, 90]);
  // Marfa plecată pe alt cod din depozit (alt produs, același preț) nu se facturează a doua oară.
  ex(`UPDATE facturi_linii SET produs_id = NULL, denumire = 'Alt cod' WHERE factura_id = ${fid2} AND pret_unitar = 3`);
  const rest2 = await FP.restDeFacturat("2098-06-01", "2098-06-15");
  egal("alt cod pe factura veche: se scade după preț", [rest2.total, rest2.nepotrivit], [187.5, 0]);
  ex(`UPDATE facturi_linii SET pret_unitar = 9 WHERE factura_id = ${fid2} AND denumire = 'Alt cod'`);
  const rest3 = await FP.restDeFacturat("2098-06-01", "2098-06-15");
  egal("alt preț decât în raport: rămâne de facturat și se semnalează", [rest3.total, rest3.nepotrivit], [217.5, 90]);
  ex(`UPDATE facturi_linii SET pret_unitar = 3, produs_id = ${P2}, denumire = 'TSTFP Cutie medie' WHERE factura_id = ${fid2} AND denumire = 'Alt cod'`);
  rp = await cer("get", C0 + "/facturare", GABI, { query: { de_la: "2098-06-01" } });
  bine("pagina spune cât s-a facturat și are butonul pentru rest", rp.corp.includes("data-factura-rest") && /187,50 lei/.test(rp.corp) && /s-au facturat 90,00 lei/.test(rp.corp), rp.cod);
  pg = (await cer("get", C0, GABI, { query: { luna: "2098-06" } })).corp;
  bine("rândul perioadei din raport: după o factură emisă, „Facturează restul” cu suma adunată de atunci", pg.includes("data-spre-factura-rest") && /Facturează restul \(187,50 lei\)/.test(pg) && /facturat până acum 90,00 lei/.test(pg), (pg.match(/data-facturare-perioada[\s\S]{0,900}/) || [""])[0].replace(/\s+/g, " ").slice(0, 400));
  rp = await cer("post", C0 + "/facturare/factura", GABI, { body: { de_la: "2098-06-01" } });
  const fid3 = Number(unul("SELECT MAX(id) FROM facturi WHERE partener_id = ?", [PART]));
  egal("factura pentru rest: doar diferența, ciornă, cu trimitere la prima", [fid3 !== fid2, unul("SELECT status FROM facturi WHERE id = ?", [fid3]), q("SELECT produs_id, cantitate, pret_unitar FROM facturi_linii WHERE factura_id = ? ORDER BY produs_id", [fid3]).map((l) => [Number(l.produs_id), Number(l.cantitate), Number(l.pret_unitar)]), /fără ce e deja pe factura FCT-990001/.test(unul("SELECT observatii FROM facturi WHERE id = ?", [fid3]))], [true, "ciorna", [[P1, 1000, 0.1], [P2, 25, 3.5]], true]);
  egal("după ea nu mai rămâne nimic de facturat", (await FP.restDeFacturat("2098-06-01", "2098-06-15")).total, 0);
  // Validarea facturii din raport nu cere ieșirea din depozit pe comenzile zilnice.
  bine("factura din raport poartă perioada ei", unul("SELECT din_raport_consum FROM facturi WHERE id = ?", [fid3]) === "2098-06-01");
  // Rândul fără produs (consumabil nelegat la facturare) își ia produsul după ce consumabilul e legat.
  ex(`UPDATE facturi_linii SET produs_id = NULL, denumire = (SELECT denumire FROM consumabile_produse WHERE produs_id = ${P1} LIMIT 1) WHERE factura_id = ${fid3} AND produs_id = ${P1}`);
  egal("rândul fără produs se leagă înainte de SmartBill", [await FP.leagaLiniile(fid3), Number(unul("SELECT COUNT(*) FROM facturi_linii WHERE factura_id = ? AND produs_id = ?", [fid3, P1])), unul("SELECT denumire FROM facturi_linii WHERE factura_id = ? AND produs_id = ?", [fid3, P1])], [1, 1, "TSTFP Plic C5"]);
  rp = await cer("post", `/facturi/${fid2}/linii`, ADMIN, { body: { nou_den: "X", nou_cant: "1", nou_pret: "1" } });
  egal("factura emisă nu se mai modifică", Number(unul("SELECT COUNT(*) FROM facturi_linii WHERE factura_id = ?", [fid2])), 2);

  CZ.__test.azi = null;
  FP.__mail = null;
  curata();
  console.log(esecuri ? `\n${esecuri} verificări au picat.` : "\nTot bine.");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); try { curata(); } catch (x) {} process.exit(1); });
