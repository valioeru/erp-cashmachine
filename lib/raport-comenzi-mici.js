"use strict";
// Raportul „Comenzi mici pe clienți": comenzile sub 500 și sub 1.000 de lei, lună de lună.
//
// CEREREA LUI VALI, 14.12.2026: „Dă-mi te rog un raport în xls cu toate comenzile lunare pe
// clienți, sub 1000 RON și sub 500 RON comanda client etc., pe tot anul 2026."
//
// CE E O „COMANDĂ" AICI. Comenzile de client există în ERP abia din noiembrie 2026; pe tot
// anul, singurul lucru care spune ce a cumpărat un client la o dată e FACTURA de vânzare.
// De aceea o comandă = o factură de vânzare, la valoarea ei FĂRĂ TVA (valoarea mărfii).
// Nu intră: facturile anulate, ciornele, facturile dintre firmele grupului și stornările
// (facturile cu valoare zero sau negativă) — ele nu sunt comenzi mici, sunt corecții.
//
// PRAGURILE: „sub 500" = sub 500 de lei fără TVA; „sub 1.000" = sub 1.000 de lei fără TVA
// (le cuprinde și pe cele sub 500). Coloana „500–1.000" e diferența.

const db = require("./db");

const nr = (v) => Number(v) || 0;
const rot = (v) => Math.round(nr(v) * 100) / 100;
const PRAGURI = [500, 1000];
const LUNI = ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"];

function anul(q, azi) {
  const acum = /^\d{4}/.test(String(azi || "")) ? Number(String(azi).slice(0, 4)) : Number(new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 4));
  const a = parseInt(q && q.an, 10);
  return a >= 2020 && a <= 2100 ? a : acum;
}

// Facturile de vânzare ale anului, cu valoarea fără TVA și cu TVA.
async function facturi(an) {
  const r = await db
    .prepare(
      `SELECT f.id, SUBSTR(f.data_emiterii, 1, 10) AS data, f.partener_id, p.nume AS client, COALESCE(p.cui, '') AS cui, COALESCE(fi.nume, '') AS firma, COALESCE(u.nume, '') AS agent,
              COALESCE(NULLIF(TRIM(f.document_extern), ''), NULLIF(TRIM(COALESCE(f.smartbill_serie, '') || COALESCE(f.smartbill_numar, '')), ''), COALESCE(f.serie, 'FCT') || '-' || COALESCE(CAST(f.numar AS TEXT), CAST(f.id AS TEXT))) AS document,
              COALESCE(l.net, 0) AS net, COALESCE(l.total, 0) AS total
         FROM facturi f
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN firme fi ON fi.id = f.firma_id
         LEFT JOIN utilizatori u ON u.id = f.agent_id
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar) AS net, SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva, 0) / 100.0)) AS total FROM facturi_linii GROUP BY factura_id) l ON l.factura_id = f.id
        WHERE COALESCE(f.activ, 1) = 1 AND f.directie = 'vanzare' AND f.status NOT IN ('anulata', 'ciorna') AND COALESCE(f.intercompany, 0) = 0
          AND f.data_emiterii >= ? AND f.data_emiterii < ?
        ORDER BY f.data_emiterii, f.id`
    )
    .all(`${an}-01-01`, `${an + 1}-01-01`)
    .catch((e) => { console.error("[raport-comenzi-mici]", e.message); return []; });
  return r.map((x) => ({ id: Number(x.id), data: x.data, luna: Number(String(x.data).slice(5, 7)), partener_id: Number(x.partener_id), client: x.client, cui: x.cui, firma: x.firma, agent: x.agent, document: x.document, net: rot(x.net), total: rot(x.total) }));
}

const gol = () => ({ nr: 0, val: 0, s500nr: 0, s500val: 0, s1000nr: 0, s1000val: 0 });
function aduna(g, f) {
  g.nr++; g.val = rot(g.val + f.net);
  if (f.net < 500) { g.s500nr++; g.s500val = rot(g.s500val + f.net); }
  if (f.net < 1000) { g.s1000nr++; g.s1000val = rot(g.s1000val + f.net); }
  return g;
}

// Lunile alese: de la una până la alta (1–12). Fără nimic ales, tot anul. Inversate, se îndreaptă.
function lunile(q) {
  const l = (v) => { const n = parseInt(v, 10); return n >= 1 && n <= 12 ? n : 0; };
  let de = l(q && q.luna_de) || 1, la = l(q && q.luna_la) || 12;
  if (de > la) [de, la] = [la, de];
  return { de, la, toate: de === 1 && la === 12 };
}

// Raportul întreg: { an, clienti, luni, clientLuna, mici, total, scoase }.
async function raport({ an, firma, q, lunaDe, lunaLa } = {}) {
  const toate = await facturi(an);
  const cauta = String(q || "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  let lista = toate.filter((f) => f.net > 0.004);
  const scoase = toate.length - lista.length; // stornări și facturi fără valoare
  const firme = [...new Set(lista.map((f) => f.firma).filter(Boolean))].sort();
  if (String(firma || "").trim()) lista = lista.filter((f) => f.firma === String(firma).trim());
  // Filtrul pe luni (Vali, 14.12.2026: „fă și filtru pe luni").
  const lDe = nr(lunaDe) >= 1 && nr(lunaDe) <= 12 ? nr(lunaDe) : 1, lLa = nr(lunaLa) >= 1 && nr(lunaLa) <= 12 ? nr(lunaLa) : 12;
  if (lDe > 1 || lLa < 12) lista = lista.filter((f) => f.luna >= lDe && f.luna <= lLa);
  if (cauta) lista = lista.filter((f) => (f.client + " " + f.cui).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").includes(cauta));

  const total = gol();
  const luni = Array.from({ length: 12 }, (_, i) => Object.assign({ luna: i + 1, nume: LUNI[i], clientiMici: new Set() }, gol()));
  const hc = new Map(), hcl = new Map();
  for (const f of lista) {
    aduna(total, f);
    aduna(luni[f.luna - 1], f);
    if (f.net < 1000) luni[f.luna - 1].clientiMici.add(f.partener_id);
    const c = hc.get(f.partener_id) || Object.assign({ partener_id: f.partener_id, client: f.client, cui: f.cui, agenti: new Set(), peLuna: Array.from({ length: 12 }, () => ({ nr: 0, s500: 0, s1000: 0 })) }, gol());
    aduna(c, f); if (f.agent) c.agenti.add(f.agent);
    c.peLuna[f.luna - 1].nr++; if (f.net < 500) c.peLuna[f.luna - 1].s500++; if (f.net < 1000) c.peLuna[f.luna - 1].s1000++;
    hc.set(f.partener_id, c);
    const k = `${f.partener_id}|${f.luna}`;
    const cl = hcl.get(k) || Object.assign({ partener_id: f.partener_id, client: f.client, luna: f.luna }, gol());
    aduna(cl, f);
    hcl.set(k, cl);
  }
  const clienti = [...hc.values()].map((c) => Object.assign(c, { agent: [...c.agenti].join(", "), s5001000nr: c.s1000nr - c.s500nr, s5001000val: rot(c.s1000val - c.s500val), procent: c.nr ? Math.round((c.s1000nr / c.nr) * 1000) / 10 : 0 }))
    .sort((a, b) => b.s1000nr - a.s1000nr || b.nr - a.nr || a.client.localeCompare(b.client));
  for (const l of luni) { l.clienti = l.clientiMici.size; delete l.clientiMici; }
  const clientLuna = [...hcl.values()].sort((a, b) => a.client.localeCompare(b.client) || a.luna - b.luna);
  const mici = lista.filter((f) => f.net < 1000).map((f) => Object.assign({}, f, { prag: f.net < 500 ? "sub 500" : "500–1.000" }));
  return { an, lunaDe: lDe, lunaLa: lLa, firme, clienti, luni: luni.filter((l) => l.luna >= lDe && l.luna <= lLa), clientLuna, mici, total: Object.assign(total, { clienti: clienti.length, clientiCuMici: clienti.filter((c) => c.s1000nr > 0).length }), scoase };
}

// Cartea de Excel: pe clienți, pe luni, client × lună, facturile sub 1.000, filtrul.
function foi(r, { firma, q, cine } = {}) {
  const lunaCol = (i) => ({ titlu: LUNI[i].slice(0, 3) + " <1000", cheie: "l" + (i + 1), tip: "numar", latime: 10 });
  return [
    {
      nume: "Pe clienti",
      coloane: [
        { titlu: "Client", cheie: "client", latime: 42 }, { titlu: "CUI", cheie: "cui", latime: 14 }, { titlu: "Agent", cheie: "agent", latime: 22 },
        { titlu: "Comenzi în an", cheie: "nr", tip: "numar", latime: 12 }, { titlu: "Valoare în an (fără TVA)", cheie: "val", tip: "bani", latime: 20 },
        { titlu: "Sub 500: comenzi", cheie: "s500nr", tip: "numar", latime: 14 }, { titlu: "Sub 500: valoare", cheie: "s500val", tip: "bani", latime: 16 },
        { titlu: "500–1.000: comenzi", cheie: "s5001000nr", tip: "numar", latime: 16 }, { titlu: "500–1.000: valoare", cheie: "s5001000val", tip: "bani", latime: 16 },
        { titlu: "Sub 1.000: comenzi", cheie: "s1000nr", tip: "numar", latime: 16 }, { titlu: "Sub 1.000: valoare", cheie: "s1000val", tip: "bani", latime: 16 },
        { titlu: "% comenzi sub 1.000", cheie: "procent", tip: "zecimal", latime: 16 },
      ].concat(LUNI.map((_, i) => i).filter((i) => i + 1 >= r.lunaDe && i + 1 <= r.lunaLa).map((i) => lunaCol(i))),
      randuri: r.clienti.map((c) => Object.assign({ client: c.client, cui: c.cui, agent: c.agent, nr: c.nr, val: c.val, s500nr: c.s500nr, s500val: c.s500val, s5001000nr: c.s5001000nr, s5001000val: c.s5001000val, s1000nr: c.s1000nr, s1000val: c.s1000val, procent: c.procent }, Object.fromEntries(c.peLuna.map((l, i) => ["l" + (i + 1), l.s1000 || ""])))),
    },
    {
      nume: "Pe luni",
      coloane: [
        { titlu: "Luna", cheie: "nume", latime: 14 }, { titlu: "Comenzi", cheie: "nr", tip: "numar", latime: 10 }, { titlu: "Valoare (fără TVA)", cheie: "val", tip: "bani", latime: 18 },
        { titlu: "Sub 500: comenzi", cheie: "s500nr", tip: "numar", latime: 14 }, { titlu: "Sub 500: valoare", cheie: "s500val", tip: "bani", latime: 16 },
        { titlu: "Sub 1.000: comenzi", cheie: "s1000nr", tip: "numar", latime: 16 }, { titlu: "Sub 1.000: valoare", cheie: "s1000val", tip: "bani", latime: 16 },
        { titlu: "Clienți cu comenzi sub 1.000", cheie: "clienti", tip: "numar", latime: 22 },
      ],
      randuri: r.luni.map((l) => ({ nume: `${l.nume} ${r.an}`, nr: l.nr, val: l.val, s500nr: l.s500nr, s500val: l.s500val, s1000nr: l.s1000nr, s1000val: l.s1000val, clienti: l.clienti }))
        .concat([{ nume: (r.lunaDe === 1 && r.lunaLa === 12 ? "TOTAL " : "TOTAL luni alese ") + r.an, nr: r.total.nr, val: r.total.val, s500nr: r.total.s500nr, s500val: r.total.s500val, s1000nr: r.total.s1000nr, s1000val: r.total.s1000val, clienti: r.total.clientiCuMici }]),
    },
    {
      nume: "Client pe luni",
      coloane: [
        { titlu: "Client", cheie: "client", latime: 42 }, { titlu: "Luna", cheie: "luna", latime: 14 }, { titlu: "Comenzi", cheie: "nr", tip: "numar", latime: 10 }, { titlu: "Valoare (fără TVA)", cheie: "val", tip: "bani", latime: 18 },
        { titlu: "Sub 500: comenzi", cheie: "s500nr", tip: "numar", latime: 14 }, { titlu: "Sub 500: valoare", cheie: "s500val", tip: "bani", latime: 16 },
        { titlu: "Sub 1.000: comenzi", cheie: "s1000nr", tip: "numar", latime: 16 }, { titlu: "Sub 1.000: valoare", cheie: "s1000val", tip: "bani", latime: 16 },
      ],
      randuri: r.clientLuna.map((x) => ({ client: x.client, luna: `${String(x.luna).padStart(2, "0")}.${r.an} ${LUNI[x.luna - 1]}`, nr: x.nr, val: x.val, s500nr: x.s500nr, s500val: x.s500val, s1000nr: x.s1000nr, s1000val: x.s1000val })),
    },
    {
      nume: "Comenzile sub 1000",
      coloane: [
        { titlu: "Data", cheie: "data", tip: "data", latime: 12 }, { titlu: "Factura", cheie: "document", latime: 18 }, { titlu: "Client", cheie: "client", latime: 42 }, { titlu: "Firma", cheie: "firma", latime: 20 },
        { titlu: "Valoare fără TVA", cheie: "net", tip: "bani", latime: 16 }, { titlu: "Valoare cu TVA", cheie: "total", tip: "bani", latime: 16 }, { titlu: "Prag", cheie: "prag", latime: 12 }, { titlu: "Agent", cheie: "agent", latime: 22 },
      ],
      randuri: r.mici.map((f) => ({ data: f.data, document: f.document, client: f.client, firma: f.firma, net: f.net, total: f.total, prag: f.prag, agent: f.agent })),
    },
    {
      nume: "Filtru",
      coloane: [{ titlu: "Ce", cheie: "ce", latime: 30 }, { titlu: "Valoare", cheie: "val", latime: 90 }],
      randuri: [
        { ce: "Scos din", val: "ERP Cash Machine, Rapoarte → Comenzi mici pe clienți" },
        { ce: "Data și ora", val: new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16) },
        { ce: "Scos de", val: cine || "" },
        { ce: "Anul", val: String(r.an) }, { ce: "Lunile", val: r.lunaDe === 1 && r.lunaLa === 12 ? "tot anul" : r.lunaDe === r.lunaLa ? LUNI[r.lunaDe - 1] : `${LUNI[r.lunaDe - 1]} – ${LUNI[r.lunaLa - 1]}` }, { ce: "Firma", val: firma || "toate firmele" }, { ce: "Căutare client", val: q || "(fără)" },
        { ce: "Ce e o comandă", val: "o factură de vânzare, la valoarea fără TVA (comenzile de client există în ERP abia din noiembrie 2026)" },
        { ce: "Sub 500 / sub 1.000", val: "valoarea facturii fără TVA sub 500 de lei, respectiv sub 1.000 de lei (le cuprinde și pe cele sub 500)" },
        { ce: "Nu sunt incluse", val: `facturile anulate, ciornele, facturile dintre firmele grupului și ${r.scoase} stornări sau facturi fără valoare` },
        { ce: "Comenzi în fișier", val: `${r.total.nr} comenzi, ${r.total.clienti} clienți; sub 1.000: ${r.total.s1000nr} comenzi la ${r.total.clientiCuMici} clienți; sub 500: ${r.total.s500nr}` },
      ],
    },
  ];
}

module.exports = { PRAGURI, LUNI, anul, lunile, raport, foi };
