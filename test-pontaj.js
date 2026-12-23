"use strict";
// Pontaj și concedii (lib/pontaj.js, modules/pontaj.js). Pe PostgreSQL real (prin psql).
//
// CE APARA:
//   • ziua următoare de completat sare peste weekend și sărbătorile legale;
//   • o zi are MAI MULTE activități: se adaugă, se schimbă, se scot; orele nu se calcă;
//   • omul își scrie singur doar zilele de azi încolo și NU își poate scrie concediu;
//   • de la 18:00 cine e „obligatoriu" și n-are ziua cerută are ERP-ul închis, și a
//     doua zi, până scrie o activitate; „opțional" și „fără pontaj" nu se blochează;
//   • oamenii fără cont (din angajati) îi pontează cel ales sau administratorul;
//   • concediul trece prin cerere, îl aprobă șeful direct (nu omul, nu un coleg),
//     iar zilele aprobate intră în pontaj și ies la retragere;
//   • medicalul îl văd ca „medical" doar omul, șeful lui și administratorul.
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
function q(sql, p) {
  let i = 0;
  const s = String(sql).replace(/\?/g, () => lit((p || [])[i++]));
  let out;
  try { out = execFileSync("psql", ["-X", "--csv", "-c", s], { env: ENV, encoding: "utf8" }); }
  catch (e) { throw new Error("SQL a picat:\n" + s.slice(0, 300) + "\n-> " + (e.stderr || e.message)); }
  const L = csv(out).filter((x) => x.length && !(x.length === 1 && x[0] === ""));
  if (!L.length) return [];
  const h = L[0];
  return L.slice(1).map((x) => { const o = {}; h.forEach((k, j) => (o[k] = x[j] === "" ? null : x[j])); return o; });
}
const unul = (sql) => { const r = q(sql); return r[0] ? Object.values(r[0])[0] : null; };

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

const P = require(path.join(RAD, "lib", "pontaj.js"));
const mod = require(path.join(RAD, "modules", "pontaj.js"));
const rute = { get: {}, post: {} };
mod.register({ get: (p, h) => { rute.get[p] = h; }, post: (p, h) => { rute.post[p] = h; } });
const res = () => { const o = { cod: 0, antet: null, corp: "" }; o.writeHead = (c, h) => { o.cod = c; o.antet = h; return o; }; o.setHeader = () => {}; o.end = (b) => { o.corp = b || ""; }; return o; };
async function cer(user, cale, { params = {}, query = {}, body = null, metoda = "get" } = {}) {
  const h = rute[metoda][cale];
  if (!h) throw new Error("ruta lipseste: " + metoda + " " + cale);
  const r = res();
  await h({ user, params, query, body: body || {}, res: r, req: { url: cale } });
  return r;
}
const unde = (r) => decodeURIComponent((r.antet && r.antet.Location) || "");
let esecuri = 0;
function bine(d, c, x) { if (c) console.log("  ok     " + d); else { console.log("  ESEC   " + d + (x !== undefined ? "  -> " + String(x).slice(0, 260) : "")); esecuri++; } }

const PT = "(SELECT id FROM utilizatori WHERE email LIKE 'pt-test-%')";
function curata() {
  q(`DELETE FROM pontaj WHERE utilizator_id IN ${PT} OR angajat_id IN (SELECT id FROM angajati WHERE nume LIKE 'PT Test %')`);
  q(`DELETE FROM concedii WHERE utilizator_id IN ${PT}`);
  q(`DELETE FROM anunturi_utilizator WHERE utilizator_id IN ${PT}`);
  q("DELETE FROM organigrama_pozitii WHERE nume LIKE 'PT Test %'");
  q("DELETE FROM angajati WHERE nume LIKE 'PT Test %'");
  q("DELETE FROM utilizatori WHERE email LIKE 'pt-test-%'");
}
function om(nume, rol, extra) {
  q(`INSERT INTO utilizatori (nume, email, parola_hash, parola_salt, rol, activ) VALUES ('${nume}', 'pt-test-${nume.replace(/\W+/g, "").toLowerCase()}@x.test', 'x', 'x', '${rol}', 1)`);
  const u = q(`SELECT id, nume, rol FROM utilizatori WHERE nume = '${nume}' ORDER BY id DESC LIMIT 1`)[0];
  if (extra) q(`UPDATE utilizatori SET ${extra} WHERE id = ${u.id}`);
  return { id: Number(u.id), nume: u.nume, rol: u.rol };
}
const acte = (cheie, zi) => q(`SELECT id, stare, de_la, pana_la, nota FROM pontaj WHERE ${cheie[0] === "a" ? "angajat_id" : "utilizator_id"} = ${cheie.slice(1)} AND zi = '${zi}' ORDER BY COALESCE(de_la,'99'), id`);
const la = (zi, ora) => new Date(`${zi}T${String(ora - 2).padStart(2, "0")}:30:00Z`); // noiembrie: România = UTC+2

(async () => {
  curata();
  console.log("\n1. Zilele");
  bine("Paștele ortodox 2026 și 2027", P.pasteOrtodox(2026) === "2026-04-12" && P.pasteOrtodox(2027) === "2027-05-02");
  bine("după miercuri 23.12.2026 urmează joi 24.12", P.urmatoareaLucratoare("2026-12-23") === "2026-12-24");
  bine("după joi 24.12 se sare peste Crăciun și weekend: luni 28.12", P.urmatoareaLucratoare("2026-12-24") === "2026-12-28");
  bine("după 31.12 urmează luni 04.01.2027", P.urmatoareaLucratoare("2026-12-31") === "2027-01-04");
  bine("orele: 08:00–16:30 = 8,5; schimbul de noapte 22:00–06:00 = 8", P.ore("08:00", "16:30") === 8.5 && P.ore("22:00", "06:00") === 8);
  let z = P.zileCerute(la("2026-11-10", 17));
  bine("marți la 17:30: se cere ziua de azi, se scrie cea de mâine", z.ziCeruta === "2026-11-10" && z.ziUrmatoare === "2026-11-11", JSON.stringify(z));
  z = P.zileCerute(la("2026-11-10", 18));
  bine("marți la 18:30: termenul a trecut, se cere miercuri", z.ziCeruta === "2026-11-11");
  z = P.zileCerute(la("2026-11-14", 11));
  bine("sâmbătă: se cere luni", z.ziCeruta === "2026-11-16");
  bine("același om scris pe dos e același; un prenume singur nu ajunge", P.acelasiNume("Radu Isabela", "Isabela Radu") && !P.acelasiNume("Mirella", "Popa Mirella") && !P.acelasiNume("Mihai Moinescu", "Mihai Mosneanu"));

  const admin = om("PT Test Admin", "admin", "fara_pontaj = 2");
  const sef = om("PT Test Sef", "depozit");
  const ana = om("PT Test Ana", "vanzari", `sef_id = ${sef.id}`);
  const dan = om("PT Test Dan", "productie");
  const comun = om("PT Test Scaner", "depozit", "fara_pontaj = 1");
  // Dan nu are șef ales: îl ia din organigramă (sub „PT Test Sef").
  q("INSERT INTO organigrama_pozitii (nume, ordine) VALUES ('PT Test Sef', 1)");
  const pSef = unul("SELECT id FROM organigrama_pozitii WHERE nume = 'PT Test Sef'");
  q(`INSERT INTO organigrama_pozitii (nume, parinte_id, ordine) VALUES ('PT Test Dan', ${pSef}, 2)`);
  // Oameni fără cont: Gica (pontat de șef), Ilie (de administratori), Ana (are cont, nu se dublează).
  q(`INSERT INTO angajati (nume, functie, pontat_de) VALUES ('PT Test Gica', 'operator extruder', ${sef.id}), ('PT Test Ilie', 'manipulant', NULL), ('Ana PT Test', 'agent', NULL)`);
  const lista = async () => P.oameni();
  let L = await lista();
  const O = (nume) => L.find((u) => u.nume === nume);
  console.log("\n2. Oamenii și șefii");
  bine("șeful ales pe om", O("PT Test Ana").sefId === sef.id);
  bine("fără ales: cel de deasupra din organigramă", O("PT Test Dan").sefId === sef.id, O("PT Test Dan").sefId);
  bine("șeful fără șef cu cont: administratorii", O("PT Test Sef").sefId === null);
  bine("modurile: obligatoriu, opțional, fără", O("PT Test Ana").mod === "obligatoriu" && O("PT Test Admin").mod === "optional" && O("PT Test Scaner").mod === "fara");
  bine("angajatul fără cont apare, cu cine îl pontează", O("PT Test Gica") && O("PT Test Gica").tip === "a" && O("PT Test Gica").sefId === sef.id && O("PT Test Gica").mod === "optional");
  bine("angajatul care are cont (același nume, pe dos) nu apare a doua oară", !L.some((u) => u.nume === "Ana PT Test"));
  const gica = O("PT Test Gica"), ilie = O("PT Test Ilie"), oAna = O("PT Test Ana"), oDan = O("PT Test Dan"), oAdmin = O("PT Test Admin");

  const AZI = "2026-11-10", MAINE = "2026-11-11"; // marți, miercuri
  console.log("\n3. Activitățile zilei");
  let r = await P.scrie({ user: ana, om: oAna, zi: MAINE, stare: "birou", deLa: "08:00", panaLa: "12:00", nota: "ofertare", azi: AZI });
  bine("omul își scrie o activitate pe ziua următoare", r.ok && acte(oAna.cheie, MAINE).length === 1, r.eroare);
  r = await P.scrie({ user: ana, om: oAna, zi: MAINE, stare: "teren", deLa: "12:00", panaLa: "16:30", nota: "vizita client", azi: AZI });
  let a = acte(oAna.cheie, MAINE);
  bine("a doua activitate în aceeași zi se ADAUGĂ lângă prima", r.ok && a.length === 2 && a[0].stare === "birou" && a[1].stare === "teren", JSON.stringify(a));
  r = await P.scrie({ user: ana, om: oAna, zi: MAINE, stare: "acasa", deLa: "11:00", panaLa: "13:00", azi: AZI });
  bine("o activitate care se calcă pe ore cu alta e refuzată", !r.ok && /suprapune/.test(r.eroare) && acte(oAna.cheie, MAINE).length === 2, r.eroare);
  r = await P.scrie({ user: ana, om: oAna, id: Number(a[1].id), zi: MAINE, stare: "acasa", deLa: "13:00", panaLa: "17:00", nota: "rapoarte", azi: AZI });
  a = acte(oAna.cheie, MAINE);
  bine("o activitate se poate schimba (loc, ore, text), fără să apară una în plus", r.ok && a.length === 2 && a[1].stare === "acasa" && a[1].de_la === "13:00" && a[1].nota === "rapoarte", JSON.stringify(a));
  r = await P.scrie({ user: ana, om: oAna, id: Number(a[1].id), zi: MAINE, stare: "acasa", deLa: "11:00", panaLa: "17:00", azi: AZI });
  bine("schimbarea nu poate călca pe cealaltă activitate", !r.ok && /suprapune/.test(r.eroare));
  r = await P.scoate({ user: dan, id: Number(a[1].id), azi: AZI });
  bine("un coleg nu poate scoate activitatea altuia", !r.ok && acte(oAna.cheie, MAINE).length === 2);
  r = await P.scoate({ user: ana, id: Number(a[1].id), azi: AZI });
  bine("omul își scoate o activitate; cealaltă rămâne", r.ok && acte(oAna.cheie, MAINE).length === 1 && acte(oAna.cheie, MAINE)[0].nota === "ofertare");
  r = await P.scrie({ user: ana, om: oAna, zi: MAINE, stare: "birou", deLa: "", panaLa: "", azi: AZI });
  bine("fără ore nu trece", !r.ok && /orele/.test(r.eroare));
  r = await P.scrie({ user: ana, om: oAna, zi: MAINE, stare: "concediu", azi: AZI });
  bine("concediul nu se scrie direct în pontaj", !r.ok && /se cere/.test(r.eroare), r.eroare);
  r = await P.scrie({ user: ana, om: oAna, zi: "2026-11-09", stare: "birou", deLa: "08:00", panaLa: "16:00", azi: AZI });
  bine("zilele trecute nu le schimbă omul", !r.ok && /trecute/.test(r.eroare));
  r = await P.scrie({ user: sef, om: oAna, zi: "2026-11-09", stare: "birou", deLa: "08:00", panaLa: "16:00", azi: AZI });
  bine("dar le scrie șeful lui direct", r.ok, r.eroare);
  const trecuta = acte(oAna.cheie, "2026-11-09")[0];
  r = await P.scoate({ user: ana, id: Number(trecuta.id), azi: AZI });
  bine("și nici nu le scoate omul", !r.ok && /trecute/.test(r.eroare));
  r = await P.scrie({ user: dan, om: oAna, zi: MAINE, stare: "liber", azi: AZI });
  bine("un coleg nu scrie pontajul altuia", !r.ok && /șeful/.test(r.eroare));
  r = await P.scrie({ user: dan, om: oDan, zi: "2026-11-12", pana: "2026-11-17", stare: "teren", deLa: "07:00", panaLa: "15:00", nota: "montaj", azi: AZI });
  bine("aceeași activitate pe mai multe zile sare peste weekend: joi, vineri, luni, marți", r.ok && r.zile.join() === "2026-11-12,2026-11-13,2026-11-16,2026-11-17", r.zile);
  r = await P.scrie({ user: dan, om: oDan, zi: "2026-11-12", pana: "2026-11-13", stare: "birou", deLa: "15:00", panaLa: "17:00", azi: AZI });
  bine("și peste ea se mai adaugă una, pe aceleași zile", r.ok && acte(oDan.cheie, "2026-11-13").length === 2);

  console.log("\n4. Oamenii fără cont");
  r = await P.scrie({ user: sef, om: gica, zi: MAINE, stare: "birou", deLa: "06:00", panaLa: "14:00", nota: "extruder 2", azi: AZI });
  bine("îi pontează cel ales la „pontat de”", r.ok && acte(gica.cheie, MAINE).length === 1 && unul(`SELECT COUNT(*) FROM pontaj WHERE angajat_id = ${gica.id} AND utilizator_id IS NULL`) === "1", r.eroare);
  r = await P.scrie({ user: sef, om: gica, zi: "2026-11-12", stare: "concediu", azi: AZI });
  bine("și le trece direct concediul", r.ok && acte(gica.cheie, "2026-11-12")[0].stare === "concediu", r.eroare);
  r = await P.scrie({ user: sef, om: ilie, zi: MAINE, stare: "birou", deLa: "06:00", panaLa: "14:00", azi: AZI });
  bine("pe cel al administratorilor nu-l pontează altcineva", !r.ok);
  r = await P.scrie({ user: admin, om: ilie, zi: MAINE, stare: "birou", deLa: "06:00", panaLa: "14:00", azi: AZI });
  bine("administratorul da", r.ok);
  r = await P.scrie({ user: ana, om: gica, zi: MAINE, stare: "liber", azi: AZI });
  bine("un om oarecare nu", !r.ok);
  r = await P.cere({ user: sef, om: gica, tip: "odihna", deLa: "2026-11-20", panaLa: "2026-11-20", azi: AZI });
  bine("cererea de concediu e doar pentru cei cu cont", !r.ok);

  console.log("\n5. Obligația și blocarea");
  let s = await P.obligatia(ana, la(AZI, 17), "2026-01-01");
  bine("Ana are mâine scris, dar azi nu: la 17:30 e blocată pe azi (termenul de ieri)", s.blocat === true && s.lipsa === false && s.ziCeruta === AZI, JSON.stringify(s));
  await P.scrie({ user: ana, om: oAna, zi: AZI, stare: "birou", deLa: "08:00", panaLa: "16:30", azi: AZI });
  s = await P.obligatia(ana, la(AZI, 17), "2026-01-01");
  bine("o activitate pe ziua cerută o deblochează", s.blocat === false && s.avertizare === false);
  s = await P.obligatia(ana, la(AZI, 18), "2026-01-01");
  bine("la 18:30, cu ziua următoare scrisă, rămâne liberă", s.blocat === false && s.ziCeruta === MAINE);
  q(`DELETE FROM pontaj WHERE utilizator_id = ${dan.id} AND zi IN ('${AZI}', '${MAINE}')`);
  await P.scrie({ user: dan, om: oDan, zi: AZI, stare: "birou", deLa: "08:00", panaLa: "16:00", azi: AZI });
  s = await P.obligatia(dan, la(AZI, 16), "2026-01-01");
  bine("Dan, la 16:30, fără mâine: semn roșu, încă neblocat, fără avertizare", s.lipsa && !s.blocat && !s.avertizare, JSON.stringify(s));
  s = await P.obligatia(dan, la(AZI, 17), "2026-01-01");
  bine("la 17:30: avertizare, încă neblocat", s.lipsa && s.avertizare && !s.blocat);
  s = await P.obligatia(dan, la(AZI, 18), "2026-01-01");
  bine("la 18:30: blocat", s.blocat === true && s.ziCeruta === MAINE);
  s = await P.obligatia(dan, la(MAINE, 9), "2026-01-01");
  bine("a doua zi dimineață tot blocat, până completează", s.blocat === true && s.ziCeruta === MAINE);
  bine("zilele dinaintea pornirii regulii (24.12.2026) nu blochează pe nimeni", (await P.obligatia(dan, la(MAINE, 9))).blocat === false);
  bine("poarta serverului îl ține închis", Boolean(await P.eBlocat(dan, la(MAINE, 9), "2026-01-01")) === true);
  await P.scrie({ user: dan, om: oDan, zi: MAINE, stare: "birou", deLa: "08:00", panaLa: "16:00", azi: MAINE });
  P.uita(dan.id);
  bine("după ce completează, poarta se deschide", (await P.eBlocat(dan, la(MAINE, 9), "2026-01-01")) === false);
  s = await P.obligatia(admin, la(AZI, 19), "2026-01-01");
  bine("cine e „opțional” nu e blocat și nu are semn roșu", s.blocat === false && s.lipsa === false && s.mod === "optional");
  bine("nici contul comun „fără pontaj”", (await P.eBlocat(comun, la(AZI, 19), "2026-01-01")) === false);
  q(`DELETE FROM pontaj WHERE utilizator_id = ${dan.id} AND zi = '2026-11-12'`);
  const inainte = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  await P.aminteste(dan, la(MAINE, 10));
  const dim = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  await P.aminteste(dan, la(MAINE, 14)); await P.aminteste(dan, la(MAINE, 15));
  const pranz = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  await P.aminteste(dan, la(MAINE, 17));
  const seara = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  bine("reamintiri: nimic dimineața, una după 13, încă una la 17 cu termenul", dim === inainte && pranz === inainte + 1 && seara === inainte + 2, [inainte, dim, pranz, seara]);
  await P.scrie({ user: dan, om: oDan, zi: "2026-11-12", stare: "teren", deLa: "07:00", panaLa: "15:00", azi: MAINE });

  console.log("\n6. Cererea de concediu");
  r = await P.cere({ user: ana, om: oAna, tip: "odihna", deLa: "2026-11-27", panaLa: "2026-12-02", motiv: "munte", azi: AZI });
  bine("cererea se scrie, cu zilele lucrătoare numărate (27.11, 02.12; 30.11 și 01.12 sunt sărbători)", r.ok && r.zile === 2 && r.sefId === sef.id, JSON.stringify(r));
  const cid = r.id;
  bine("până la aprobare nimic nu intră în pontaj", q(`SELECT 1 FROM pontaj WHERE concediu_id = ${cid}`).length === 0);
  r = await P.cere({ user: ana, om: oAna, tip: "odihna", deLa: "2026-12-02", panaLa: "2026-12-04", azi: AZI });
  bine("o a doua cerere peste aceleași zile e refuzată", !r.ok && /Există deja/.test(r.eroare));
  r = await P.cere({ user: ana, om: oAna, tip: "odihna", deLa: "2026-11-02", panaLa: "2026-11-03", azi: AZI });
  bine("concediul de odihnă nu se cere pe zile trecute", !r.ok);
  r = await P.raspunde({ user: ana, id: cid, aproba: true });
  bine("omul nu-și aprobă singur cererea", !r.ok, r.eroare);
  r = await P.raspunde({ user: dan, id: cid, aproba: true });
  bine("nici un coleg", !r.ok);
  r = await P.raspunde({ user: sef, id: cid, aproba: false, raspuns: "" });
  bine("respingerea cere motiv", !r.ok && /de ce/.test(r.eroare));
  await P.scrie({ user: ana, om: oAna, zi: "2026-11-27", stare: "birou", deLa: "08:00", panaLa: "16:00", azi: AZI });
  r = await P.raspunde({ user: sef, id: cid, aproba: true });
  const zc = q(`SELECT zi, stare FROM pontaj WHERE utilizator_id = ${ana.id} AND zi IN ('2026-11-27','2026-12-02') ORDER BY zi`);
  bine("șeful direct aprobă; zilele devin „concediu”, iar ce era scris pe ele iese", r.ok && zc.map((x) => x.zi + x.stare).join() === "2026-11-27concediu,2026-12-02concediu", JSON.stringify(zc));
  r = await P.raspunde({ user: sef, id: cid, aproba: false, raspuns: "nu" });
  bine("o cerere cu răspuns nu mai primește altul", !r.ok);
  r = await P.scrie({ user: ana, om: oAna, zi: "2026-11-27", stare: "birou", deLa: "08:00", panaLa: "16:00", azi: AZI });
  bine("peste o zi de concediu aprobat omul nu scrie", !r.ok && /concediu aprobat/.test(r.eroare), r.eroare);
  r = await P.scoate({ user: ana, id: Number(unul(`SELECT id FROM pontaj WHERE concediu_id = ${cid} LIMIT 1`)), azi: AZI });
  bine("și nici nu scoate ziua de concediu din pontaj", !r.ok && /retrăgând/.test(r.eroare));
  const zo = await P.zileOdihna(2026);
  bine("zilele de odihnă aprobate se numără pe an", zo[ana.id] === 2);
  r = await P.retrage({ user: ana, id: cid, azi: AZI });
  bine("omul își retrage concediul care n-a început; zilele ies din pontaj", r.ok && q(`SELECT 1 FROM pontaj WHERE concediu_id = ${cid}`).length === 0 && unul(`SELECT stare FROM concedii WHERE id = ${cid}`) === "retrasa");
  r = await P.cere({ user: dan, om: oDan, tip: "medical", deLa: "2026-11-18", panaLa: "2026-11-19", azi: "2026-11-19" });
  bine("medicalul se poate anunța și după ce a început", r.ok && r.zile === 2, r.eroare);
  const mid = r.id;
  r = await P.raspunde({ user: admin, id: mid, aproba: true });
  bine("administratorul poate aproba orice cerere", r.ok && unul(`SELECT stare FROM pontaj WHERE utilizator_id = ${dan.id} AND zi = '2026-11-18'`) === "medical");

  console.log("\n7. Pagina");
  let p = await cer(ana, "/pontaj", { query: { s: "2026-11-16", zi: "2030-03-05" } });
  bine("se deschide", p.cod === 200, p.cod);
  bine("tabelul are oamenii pe pontaj, și pe cel opțional, și pe cei fără cont; contul comun nu", [oAna, oDan, oAdmin, gica, ilie].every((u) => p.corp.includes(`data-om="${u.cheie}"`)) && !p.corp.includes(`data-om="u${comun.id}"`));
  bine("are formularul de activitate și pe cel de concediu", /data-form-pontaj/.test(p.corp) && /data-form-concediu/.test(p.corp) && /Adaugă/.test(p.corp));
  const linia = (h, u) => (h.match(new RegExp(`<tr class="[^"]*" data-om="${u.cheie}">[\\s\\S]*?</tr>`)) || [""])[0];
  bine("colegul vede medicalul altuia doar ca „Concediu”", !/Medical/.test(linia(p.corp, oDan)) && /Concediu/.test(linia(p.corp, oDan)), linia(p.corp, oDan).slice(0, 200));
  bine("și nu are nimic de aprobat", !/data-de-aprobat/.test(p.corp));
  p = await cer(sef, "/pontaj", { query: { s: "2026-11-16" } });
  bine("șeful îl vede ca medical", /Medical/.test(linia(p.corp, oDan)));
  let x = await cer(dan, "/pontaj/scrie", { metoda: "post", body: { om: oDan.cheie, zi: "2030-03-04", stare: "birou", de_la: "08:00", pana_la: "10:00", nota: "a" } });
  x = await cer(dan, "/pontaj/scrie", { metoda: "post", body: { om: oDan.cheie, zi: "2030-03-04", stare: "teren", de_la: "10:00", pana_la: "12:00", nota: "b" } });
  bine("din pagină: două activități pe aceeași zi", /ok=/.test(unde(x)) && acte(oDan.cheie, "2030-03-04").length === 2, unde(x));
  p = await cer(dan, "/pontaj", { query: { zi: "2030-03-04" } });
  const idActe = acte(oDan.cheie, "2030-03-04").map((x) => x.id);
  bine("ziua cu două activități le arată pe amândouă, fiecare cu „Schimbă” și „Scoate”", /data-activitati="2"/.test(p.corp) && idActe.every((id) => p.corp.includes(`act=${id}`) && p.corp.includes(`/pontaj/activitate/${id}/scoate`)));
  p = await cer(dan, "/pontaj", { query: { zi: "2030-03-04", act: idActe[0] } });
  bine("„Schimbă” deschide formularul cu activitatea aceea", p.corp.includes(`name="id" value="${idActe[0]}"`) && /Salvează schimbarea/.test(p.corp));
  x = await cer(dan, "/pontaj/activitate/:id/scoate", { metoda: "post", params: { id: String(acte(oDan.cheie, "2030-03-04")[0].id) } });
  bine("din pagină: scoaterea uneia", /ok=/.test(unde(x)) && acte(oDan.cheie, "2030-03-04").length === 1 && acte(oDan.cheie, "2030-03-04")[0].nota === "b", unde(x));
  x = await cer(ana, "/pontaj/activitate/:id/scoate", { metoda: "post", params: { id: String(acte(oDan.cheie, "2030-03-04")[0].id) } });
  bine("din pagină: colegul nu o poate scoate", /eroare=/.test(unde(x)) && acte(oDan.cheie, "2030-03-04").length === 1);
  r = await P.cere({ user: ana, om: oAna, tip: "fara_plata", deLa: "2026-12-10", panaLa: "2026-12-10", azi: AZI });
  p = await cer(sef, "/pontaj");
  bine("șeful are cererea la „de aprobat”, cu butoanele", /data-de-aprobat="1"/.test(p.corp) && p.corp.includes(`/pontaj/concediu/${r.id}/aproba`) && p.corp.includes(`/pontaj/concediu/${r.id}/respinge`));
  bine("și îl poate alege pe omul fără cont pe care îl pontează", p.corp.includes(`<option value="${gica.cheie}"`) && !p.corp.includes(`<option value="${ilie.cheie}"`));
  p = await cer(dan, "/pontaj");
  bine("colegul nu are cererea", !p.corp.includes(`/pontaj/concediu/${r.id}/aproba`));
  x = await cer(dan, "/pontaj/concediu/:id/aproba", { metoda: "post", params: { id: String(r.id) } });
  bine("și nu o poate aproba nici prin POST", /eroare=/.test(unde(x)) && unul(`SELECT stare FROM concedii WHERE id = ${r.id}`) === "ceruta");
  x = await cer(sef, "/pontaj/concediu/:id/aproba", { metoda: "post", params: { id: String(r.id) } });
  bine("șeful o aprobă din pagină, iar omul primește notificare", /ok=/.test(unde(x)) && unul(`SELECT stare FROM concedii WHERE id = ${r.id}`) === "aprobata" && Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${ana.id} AND cheie = 'concediu-raspuns-${r.id}'`)) === 1, unde(x));
  x = await cer(ana, "/pontaj/concediu", { metoda: "post", body: { tip: "odihna", de_la: "2027-02-08", pana_la: "2027-02-12" } });
  bine("cererea din pagină ajunge la șeful direct ca notificare", /ok=/.test(unde(x)) && Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${sef.id} AND cheie LIKE 'concediu-%' AND titlu LIKE '%PT Test Ana%'`)) >= 1, unde(x));
  x = await cer(ana, "/pontaj/echipa");
  bine("pagina echipei e doar a administratorului", x.cod !== 200);
  x = await cer(admin, "/pontaj/echipa");
  bine("administratorul o vede, cu cei cu cont și cei fără", x.cod === 200 && /data-form-echipa/.test(x.corp) && x.corp.includes(`name="mod_${ana.id}"`) && x.corp.includes(`name="pontatde_${gica.id}"`));
  x = await cer(admin, "/pontaj/echipa", { metoda: "post", body: { ["mod_" + dan.id]: "2", ["sef_" + dan.id]: String(ana.id), ["pontatde_" + ilie.id]: String(sef.id), ["afara_" + ilie.id]: "1" } });
  L = await lista();
  bine("salvarea schimbă doar oamenii trimiși în formular", O("PT Test Dan").mod === "optional" && O("PT Test Dan").sefId === ana.id && O("PT Test Ilie").mod === "fara" && O("PT Test Ana").mod === "obligatoriu" && O("PT Test Ana").sefId === sef.id && O("PT Test Gica").sefId === sef.id);
  x = await cer(sef, "/pontaj/luna", { query: { l: "2026-11" } });
  bine("pe lună: șeful își vede oamenii, și pe cel fără cont", x.cod === 200 && x.corp.includes(`data-om="${oAna.cheie}"`) && x.corp.includes(`data-om="${gica.cheie}"`));
  x = await cer(ana, "/pontaj/luna", { query: { l: "2026-11" } });
  bine("omul își vede rândul lui (și pe al celui căruia îi e șef)", x.corp.includes(`data-om="${oAna.cheie}"`) && !x.corp.includes(`data-om="${gica.cheie}"`));

  curata();
  console.log(esecuri ? "\n" + esecuri + " ESEC(URI)\n" : "\nToate verificările au trecut.\n");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
