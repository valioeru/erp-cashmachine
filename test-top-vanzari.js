"use strict";
// Topul de vânzări al zilei (lib/top-vanzari.js, modules/top-vanzari.js). Pe PostgreSQL real (prin psql).
//
// CE APARA:
//   • liderul e agentul cu cele mai mari vânzări FĂRĂ TVA din luna curentă; nu intră
//     anulatele, ciornele, facturile între firmele noastre și cele din alte luni;
//   • în top intră doar oamenii cu rolul de agent de vânzări;
//   • fără nicio vânzare în lună nu se arată nimic;
//   • coroana și artificiile sunt doar din ultima zi lucrătoare a lunii;
//   • fereastra apare o singură dată pe zi pentru fiecare om; sumele nu pleacă spre pagină.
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

const T = require(path.join(RAD, "lib", "top-vanzari.js"));
const mod = require(path.join(RAD, "modules", "top-vanzari.js"));
const rute = { get: {}, post: {} };
mod.register({ get: (p, h) => { rute.get[p] = h; }, post: (p, h) => { rute.post[p] = h; } });
const res = () => { const o = { cod: 0, corp: "" }; o.writeHead = (c) => { o.cod = c; return o; }; o.setHeader = () => {}; o.end = (b) => { o.corp = b || ""; }; return o; };
async function cer(user, metoda, cale, query) { const r = res(); await rute[metoda][cale]({ user, params: {}, query: query || {}, body: {}, res: r, req: { url: cale } }); return r; }
let esecuri = 0;
function bine(d, c, x) { if (c) console.log("  ok     " + d); else { console.log("  ESEC   " + d + (x !== undefined ? "  -> " + String(x).slice(0, 260) : "")); esecuri++; } }

const U = "(SELECT id FROM utilizatori WHERE email LIKE 'tv-test-%')";
function curata() {
  q(`DELETE FROM facturi_linii WHERE factura_id IN (SELECT id FROM facturi WHERE observatii = 'TV-TEST')`);
  q(`DELETE FROM facturi WHERE observatii = 'TV-TEST'`);
  q(`DELETE FROM top_vanzari_vazut WHERE utilizator_id IN ${U}`);
  q(`DELETE FROM parteneri WHERE nume = 'TV Test Client SRL'`);
  q(`DELETE FROM utilizatori WHERE email LIKE 'tv-test-%'`);
}
function om(nume, rol) {
  q(`INSERT INTO utilizatori (nume, email, parola_hash, parola_salt, rol, activ, poza) VALUES ('${nume}', 'tv-test-${nume.replace(/\W+/g, "").toLowerCase()}@x.test', 'x', 'x', '${rol}', 1, '/poze/${nume.split(" ")[0].toLowerCase()}.jpg')`);
  return Number(unul(`SELECT id FROM utilizatori WHERE nume = '${nume}' ORDER BY id DESC LIMIT 1`));
}
let nrF = 990000;
function factura(agent, zi, net, extra) {
  const e = Object.assign({ status: "emisa", directie: "vanzare", intercompany: 0 }, extra || {});
  q(`INSERT INTO facturi (serie, numar, partener_id, directie, data_emiterii, status, observatii, agent_id, intercompany) VALUES ('TVT', ${++nrF}, ${PART}, '${e.directie}', '${zi} 10:00:00', '${e.status}', 'TV-TEST', ${agent}, ${e.intercompany})`);
  const id = unul(`SELECT id FROM facturi WHERE numar = ${nrF} AND serie = 'TVT'`);
  q(`INSERT INTO facturi_linii (factura_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (${id}, 'folie', 1, ${net}, 21)`);
}
let PART;

(async () => {
  curata();
  q("INSERT INTO parteneri (nume, tip) VALUES ('TV Test Client SRL', 'client')");
  PART = Number(unul("SELECT id FROM parteneri WHERE nume = 'TV Test Client SRL'"));
  const ana = om("Ana TV Test", "vanzari"), bogdan = om("Bogdan TV Test", "vanzari"), cora = om("Cora TV Test", "vanzari"), dep = om("Dorel TV Test", "depozit");
  const LUNA = "2031-05";

  console.log("\n1. Clasamentul");
  bine("fără nicio vânzare în lună nu se arată nimic", (await T.alZilei(new Date("2031-05-12T08:00:00Z"))) === null);
  factura(ana, "2031-05-05", 1000);
  factura(bogdan, "2031-05-06", 700); factura(bogdan, "2031-05-07", 500);
  factura(cora, "2031-05-08", 5000, { status: "anulata" });
  factura(cora, "2031-05-08", 9000, { status: "ciorna" });
  factura(cora, "2031-05-08", 9000, { intercompany: 1 });
  factura(cora, "2031-04-30", 9000);
  factura(cora, "2031-05-09", 300);
  factura(dep, "2031-05-09", 99999);
  factura(ana, "2031-05-10", -200); // factură cu minus
  let c = (await T.clasament(LUNA)).filter((x) => [ana, bogdan, cora, dep].includes(x.id));
  bine("ordinea după vânzările fără TVA ale lunii: Bogdan 1200, Ana 800, Cora 300", c.map((x) => x.id + ":" + x.net).join() === `${bogdan}:1200,${ana}:800,${cora}:300`, JSON.stringify(c));
  bine("cine nu e agent de vânzări nu intră în top, oricât ar avea pe facturi", !c.some((x) => x.id === dep));

  console.log("\n2. Ce se arată");
  let d = await T.alZilei(new Date("2031-05-12T08:00:00Z"));
  bine("într-o zi obișnuită: liderul, felicitarea, o vorbă cu prenumele lui, fără coroană", d && d.nume === "Bogdan TV Test" && d.final === false && /Felicitări, Bogdan/.test(d.felicitare) && /Bogdan/.test(d.mesaj) && /Locul 1 la vânzări în mai/.test(d.titlu) && d.poza === "/poze/bogdan.jpg", JSON.stringify(d));
  bine("sumele nu pleacă spre pagină", !/1200|800|net/.test(JSON.stringify(d)));
  const d2 = await T.alZilei(new Date("2031-05-13T08:00:00Z"));
  bine("a doua zi vorba e alta", d2.mesaj !== d.mesaj);
  bine("ultima zi lucrătoare din mai 2031 e vineri 30 (31 e sâmbătă)", T.ultimaZiLucratoare("2031-05") === "2031-05-30");
  d = await T.alZilei(new Date("2031-05-29T08:00:00Z"));
  bine("cu o zi înainte: încă fără coroană", d.final === false);
  d = await T.alZilei(new Date("2031-05-30T08:00:00Z"));
  bine("în ultima zi lucrătoare: vânzătorul lunii, cu coroană", d.final === true && /Vânzătorul lunii mai/.test(d.titlu) && /Bogdan/.test(d.mesaj), JSON.stringify(d));
  bine("și sâmbătă 31, cât mai ține luna", (await T.alZilei(new Date("2031-05-31T08:00:00Z"))).final === true);
  bine("vorbele nu au forme de gen pe numele omului („lui {p}”)", T.VORBE_ZI.concat(T.VORBE_FINAL).every((v) => !/\blui \{p\}/.test(v) && /\{p\}/.test(v)));

  console.log("\n3. O dată pe zi, pentru fiecare om");
  bine("nevăzut: nu e notat", (await T.aVazut(dep, "2031-05-12")) === false);
  await T.vazut(dep, "2031-05-12"); await T.vazut(dep, "2031-05-12");
  bine("după „am văzut” e notat (o singură dată)", (await T.aVazut(dep, "2031-05-12")) === true && unul(`SELECT COUNT(*) FROM top_vanzari_vazut WHERE utilizator_id = ${dep}`) === "1");
  bine("a doua zi se arată din nou; altui om, la fel", (await T.aVazut(dep, "2031-05-13")) === false && (await T.aVazut(ana, "2031-05-12")) === false);
  let r = await cer(null, "get", "/top-vanzari/azi.json");
  bine("fără om autentificat ruta nu spune nimic", r.cod === 401);
  r = await cer({ id: dep, nume: "Dorel", rol: "depozit" }, "get", "/top-vanzari/azi.json", { proba: "final" });
  const j = JSON.parse(r.corp);
  bine("ruta răspunde JSON și nu cade când luna curentă n-are vânzări", r.cod === 200 && typeof j.arata === "boolean", r.corp);
  const pag = require(path.join(RAD, "lib", "render.js")).layout({ user: { id: 1, nume: "X", rol: "admin" }, title: "t", active: "/", body: "" });
  bine("orice pagină a omului autentificat aduce fereastra", pag.includes("/top-vanzari/azi.json") && pag.includes("topv-coroana"));
  bine("pagina fără om autentificat nu", !require(path.join(RAD, "lib", "render.js")).layout({ user: null, title: "t", active: "/", body: "" }).includes("/top-vanzari/azi.json"));

  curata();
  console.log(esecuri ? "\n" + esecuri + " ESEC(URI)\n" : "\nToate verificările au trecut.\n");
  process.exit(esecuri ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
