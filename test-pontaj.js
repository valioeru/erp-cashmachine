"use strict";
// Pontaj și concedii (lib/pontaj.js, modules/pontaj.js). Pe PostgreSQL real (prin psql).
//
// CE APARA:
//   • ziua următoare de completat sare peste weekend și sărbătorile legale;
//   • omul își scrie singur doar zilele de azi încolo și NU își poate scrie concediu;
//   • concediul trece prin cerere, îl aprobă șeful direct (nu omul, nu un coleg),
//     iar zilele aprobate intră în pontaj și ies la retragere;
//   • cine e „fără pontaj" nu apare în tabel și nu e socotit restant;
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

function curata() {
  q("DELETE FROM pontaj WHERE utilizator_id IN (SELECT id FROM utilizatori WHERE email LIKE 'pt-test-%')");
  q("DELETE FROM concedii WHERE utilizator_id IN (SELECT id FROM utilizatori WHERE email LIKE 'pt-test-%')");
  q("DELETE FROM anunturi_utilizator WHERE utilizator_id IN (SELECT id FROM utilizatori WHERE email LIKE 'pt-test-%')");
  q("DELETE FROM organigrama_pozitii WHERE nume LIKE 'PT Test %'");
  q("DELETE FROM utilizatori WHERE email LIKE 'pt-test-%'");
}
function om(nume, rol, extra) {
  q(`INSERT INTO utilizatori (nume, email, parola_hash, parola_salt, rol, activ) VALUES ('${nume}', 'pt-test-${nume.replace(/\W+/g, "").toLowerCase()}@x.test', 'x', 'x', '${rol}', 1)`);
  const u = q(`SELECT id, nume, rol FROM utilizatori WHERE nume = '${nume}' ORDER BY id DESC LIMIT 1`)[0];
  if (extra) q(`UPDATE utilizatori SET ${extra} WHERE id = ${u.id}`);
  return { id: Number(u.id), nume: u.nume, rol: u.rol };
}

(async () => {
  curata();
  console.log("\n1. Zilele");
  bine("Paștele ortodox 2026 și 2027", P.pasteOrtodox(2026) === "2026-04-12" && P.pasteOrtodox(2027) === "2027-05-02");
  bine("după miercuri 23.12.2026 urmează joi 24.12", P.urmatoareaLucratoare("2026-12-23") === "2026-12-24");
  bine("după joi 24.12 se sare peste Crăciun și weekend: luni 28.12", P.urmatoareaLucratoare("2026-12-24") === "2026-12-28");
  bine("după 31.12 urmează luni 04.01.2027", P.urmatoareaLucratoare("2026-12-31") === "2027-01-04");
  bine("vineri → luni", P.urmatoareaLucratoare("2026-11-13") === "2026-11-16");
  bine("orele: 08:00–16:30 = 8,5; schimbul de noapte 22:00–06:00 = 8", P.ore("08:00", "16:30") === 8.5 && P.ore("22:00", "06:00") === 8);

  const admin = om("PT Test Admin", "admin", "fara_pontaj = 1");
  const sef = om("PT Test Sef", "depozit");
  const ana = om("PT Test Ana", "vanzari", `sef_id = ${sef.id}`);
  const dan = om("PT Test Dan", "productie");
  // Dan nu are șef ales: îl ia din organigramă (sub „PT Test Sef").
  q("INSERT INTO organigrama_pozitii (nume, ordine) VALUES ('PT Test Sef', 1)");
  const pSef = unul("SELECT id FROM organigrama_pozitii WHERE nume = 'PT Test Sef'");
  q(`INSERT INTO organigrama_pozitii (nume, parinte_id, ordine) VALUES ('PT Test Dan', ${pSef}, 2)`);
  const harta = await P.sefi();
  console.log("\n2. Șeful direct");
  bine("cel ales pe om", harta[ana.id] === sef.id);
  bine("fără ales: cel de deasupra din organigramă", harta[dan.id] === sef.id, harta[dan.id]);
  bine("șeful fără șef cu cont: administratorii", harta[sef.id] === null);

  const AZI = "2026-11-10", MAINE = "2026-11-11"; // marți, miercuri
  console.log("\n3. Scrisul pontajului");
  let r = await P.scrie({ user: ana, zi: MAINE, stare: "birou", deLa: "08:00", panaLa: "16:30", harta, azi: AZI });
  bine("omul își scrie ziua următoare", r.ok && q(`SELECT stare, de_la FROM pontaj WHERE utilizator_id = ${ana.id} AND zi = '${MAINE}'`)[0].de_la === "08:00", r.eroare);
  r = await P.scrie({ user: ana, zi: MAINE, stare: "acasa", deLa: "09:00", panaLa: "17:00", harta, azi: AZI });
  bine("a doua scriere schimbă ziua, nu o dublează", r.ok && q(`SELECT stare FROM pontaj WHERE utilizator_id = ${ana.id} AND zi = '${MAINE}'`).length === 1 && unul(`SELECT stare FROM pontaj WHERE utilizator_id = ${ana.id} AND zi = '${MAINE}'`) === "acasa");
  r = await P.scrie({ user: ana, zi: MAINE, stare: "birou", deLa: "", panaLa: "", harta, azi: AZI });
  bine("fără ore nu trece", !r.ok && /orele/.test(r.eroare));
  r = await P.scrie({ user: ana, zi: MAINE, stare: "concediu", harta, azi: AZI });
  bine("concediul nu se scrie direct în pontaj", !r.ok && /se cere/.test(r.eroare), r.eroare);
  r = await P.scrie({ user: ana, zi: "2026-11-09", stare: "birou", deLa: "08:00", panaLa: "16:00", harta, azi: AZI });
  bine("zilele trecute nu le schimbă omul", !r.ok && /trecute/.test(r.eroare));
  r = await P.scrie({ user: sef, omId: ana.id, zi: "2026-11-09", stare: "birou", deLa: "08:00", panaLa: "16:00", harta, azi: AZI });
  bine("dar le scrie șeful lui direct", r.ok, r.eroare);
  r = await P.scrie({ user: dan, omId: ana.id, zi: MAINE, stare: "liber", harta, azi: AZI });
  bine("un coleg nu scrie pontajul altuia", !r.ok && /șeful/.test(r.eroare));
  r = await P.scrie({ user: dan, zi: "2026-11-12", pana: "2026-11-17", stare: "teren", deLa: "07:00", panaLa: "15:00", harta, azi: AZI });
  bine("intervalul sare peste weekend: joi, vineri, luni, marți", r.ok && r.zile.join() === "2026-11-12,2026-11-13,2026-11-16,2026-11-17", r.zile);

  console.log("\n4. Cine n-a completat");
  let s = await P.stareaLui(ana, AZI);
  bine("Ana are ziua următoare scrisă", s.zi === MAINE && s.lipsa === false);
  s = await P.stareaLui(dan, AZI);
  bine("Dan nu o are", s.lipsa === true);
  s = await P.stareaLui(admin, AZI);
  bine("cine e „fără pontaj” nu e restant", s.lipsa === false && s.scutit === true);
  const inainte = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  await P.aminteste(dan, new Date("2026-11-10T08:00:00Z")); // 10:00 la București
  const dimineata = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  await P.aminteste(dan, new Date("2026-11-10T12:30:00Z")); // 14:30
  await P.aminteste(dan, new Date("2026-11-10T13:30:00Z"));
  const dupa = Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${dan.id}`));
  bine("reamintirea: nimic dimineața, una singură după ora 13", dimineata === inainte && dupa === inainte + 1, [inainte, dimineata, dupa]);
  await P.aminteste(ana, new Date("2026-11-10T12:30:00Z"));
  bine("cine a completat nu primește nimic", Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${ana.id}`)) === 0);

  console.log("\n5. Cererea de concediu");
  r = await P.cere({ user: ana, tip: "odihna", deLa: "2026-11-27", panaLa: "2026-12-02", motiv: "munte", harta, azi: AZI });
  bine("cererea se scrie, cu zilele lucrătoare numărate (27.11, 02.12; 30.11 și 01.12 sunt sărbători)", r.ok && r.zile === 2 && r.sefId === sef.id, JSON.stringify(r));
  const cid = r.id;
  bine("până la aprobare nimic nu intră în pontaj", q(`SELECT 1 FROM pontaj WHERE concediu_id = ${cid}`).length === 0);
  r = await P.cere({ user: ana, tip: "odihna", deLa: "2026-12-02", panaLa: "2026-12-04", harta, azi: AZI });
  bine("o a doua cerere peste aceleași zile e refuzată", !r.ok && /Există deja/.test(r.eroare));
  r = await P.cere({ user: ana, tip: "odihna", deLa: "2026-11-02", panaLa: "2026-11-03", harta, azi: AZI });
  bine("concediul de odihnă nu se cere pe zile trecute", !r.ok);
  r = await P.raspunde({ user: ana, id: cid, aproba: true, harta });
  bine("omul nu-și aprobă singur cererea", !r.ok, r.eroare);
  r = await P.raspunde({ user: dan, id: cid, aproba: true, harta });
  bine("nici un coleg", !r.ok);
  r = await P.raspunde({ user: sef, id: cid, aproba: false, raspuns: "", harta });
  bine("respingerea cere motiv", !r.ok && /de ce/.test(r.eroare));
  r = await P.raspunde({ user: sef, id: cid, aproba: true, harta });
  const zc = q(`SELECT zi, stare FROM pontaj WHERE concediu_id = ${cid} ORDER BY zi`);
  bine("șeful direct aprobă, iar zilele intră în pontaj ca „concediu”", r.ok && zc.map((x) => x.zi).join() === "2026-11-27,2026-12-02" && zc.every((x) => x.stare === "concediu"), JSON.stringify(zc));
  r = await P.raspunde({ user: sef, id: cid, aproba: false, raspuns: "nu", harta });
  bine("o cerere cu răspuns nu mai primește altul", !r.ok);
  r = await P.scrie({ user: ana, zi: "2026-11-27", stare: "birou", deLa: "08:00", panaLa: "16:00", harta, azi: AZI });
  bine("peste o zi de concediu aprobat omul nu scrie", !r.ok && /concediu aprobat/.test(r.eroare), r.eroare);
  const zo = await P.zileOdihna(2026);
  bine("zilele de odihnă aprobate se numără pe an", zo[ana.id] === 2);
  r = await P.retrage({ user: ana, id: cid, harta, azi: AZI });
  bine("omul își retrage concediul care n-a început; zilele ies din pontaj", r.ok && q(`SELECT 1 FROM pontaj WHERE concediu_id = ${cid}`).length === 0 && unul(`SELECT stare FROM concedii WHERE id = ${cid}`) === "retrasa");
  r = await P.cere({ user: dan, tip: "medical", deLa: "2026-11-09", panaLa: "2026-11-11", harta, azi: AZI });
  bine("medicalul se poate anunța și după ce a început", r.ok && r.zile === 3, r.eroare);
  const mid = r.id;
  r = await P.raspunde({ user: admin, id: mid, aproba: true, harta });
  bine("administratorul poate aproba orice cerere", r.ok && unul(`SELECT stare FROM pontaj WHERE utilizator_id = ${dan.id} AND zi = '2026-11-10'`) === "medical");

  console.log("\n6. Pagina");
  let p = await cer(ana, "/pontaj", { query: { s: "2026-11-09" } });
  bine("se deschide", p.cod === 200, p.cod);
  bine("tabelul are oamenii pe pontaj, fără cel scutit", p.corp.includes(`data-om="${ana.id}"`) && p.corp.includes(`data-om="${dan.id}"`) && !p.corp.includes(`data-om="${admin.id}"`));
  bine("are formularul zilei și pe cel de concediu", /data-form-pontaj/.test(p.corp) && /data-form-concediu/.test(p.corp));
  const linieDan = (h) => (h.match(new RegExp(`<tr class="[^"]*" data-om="${dan.id}">[\\s\\S]*?</tr>`)) || [""])[0];
  bine("colegul vede medicalul altuia doar ca „Concediu”", !/Medical/.test(linieDan(p.corp)) && /Concediu/.test(linieDan(p.corp)), linieDan(p.corp).slice(0, 200));
  bine("și nu are nimic de aprobat", !/data-de-aprobat/.test(p.corp));
  p = await cer(sef, "/pontaj", { query: { s: "2026-11-09" } });
  bine("șeful îl vede ca medical", /Medical/.test(linieDan(p.corp)));
  r = await P.cere({ user: ana, tip: "fara_plata", deLa: "2026-12-10", panaLa: "2026-12-10", harta, azi: AZI });
  p = await cer(sef, "/pontaj");
  bine("șeful are cererea la „de aprobat”, cu butoanele", /data-de-aprobat="1"/.test(p.corp) && p.corp.includes(`/pontaj/concediu/${r.id}/aproba`) && p.corp.includes(`/pontaj/concediu/${r.id}/respinge`));
  p = await cer(dan, "/pontaj");
  bine("colegul nu o are", !p.corp.includes(`/pontaj/concediu/${r.id}/aproba`));
  let x = await cer(dan, "/pontaj/concediu/:id/aproba", { metoda: "post", params: { id: String(r.id) } });
  bine("și nu o poate aproba nici prin POST", /eroare=/.test(unde(x)) && unul(`SELECT stare FROM concedii WHERE id = ${r.id}`) === "ceruta");
  x = await cer(sef, "/pontaj/concediu/:id/aproba", { metoda: "post", params: { id: String(r.id) } });
  bine("șeful o aprobă din pagină, iar omul primește notificare", /ok=/.test(unde(x)) && unul(`SELECT stare FROM concedii WHERE id = ${r.id}`) === "aprobata" && Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${ana.id} AND cheie = 'concediu-raspuns-${r.id}'`)) === 1, unde(x));
  x = await cer(ana, "/pontaj/concediu", { metoda: "post", body: { tip: "odihna", de_la: "2027-02-08", pana_la: "2027-02-12" } });
  bine("cererea din pagină ajunge la șeful direct ca notificare", /ok=/.test(unde(x)) && Number(unul(`SELECT COUNT(*) FROM anunturi_utilizator WHERE utilizator_id = ${sef.id} AND cheie LIKE 'concediu-%' AND titlu LIKE '%PT Test Ana%'`)) >= 1, unde(x));
  x = await cer(ana, "/pontaj/echipa");
  bine("pagina echipei e doar a administratorului", x.cod !== 200);
  x = await cer(admin, "/pontaj/echipa");
  bine("administratorul o vede", x.cod === 200 && /data-form-echipa/.test(x.corp));
  x = await cer(sef, "/pontaj/luna", { query: { l: "2026-11" } });
  bine("pe lună: șeful își vede oamenii", x.cod === 200 && x.corp.includes(`data-om="${ana.id}"`) && x.corp.includes(`data-om="${dan.id}"`));
  x = await cer(ana, "/pontaj/luna", { query: { l: "2026-11" } });
  bine("omul își vede doar rândul lui", x.corp.includes(`data-om="${ana.id}"`) && !x.corp.includes(`data-om="${dan.id}"`));

  curata();
  console.log(esecuri ? "\n" + esecuri + " ESEC(URI)\n" : "\nToate verificările au trecut.\n");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
