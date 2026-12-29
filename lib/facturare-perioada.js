"use strict";
// Facturarea unei perioade din raportul „Comenzi consumabile la zi" (Sameday).
//
// Vali, 15.12.2026: „între 14–16 ale lunii și la final de lună dă și
// posibilitatea de facturare, cu includere toate produsele cu prețuri cu tot;
// se generează factura și se validează de operator. De asemenea generează
// raportul de consum la data facturii, pentru a fi validat." și, în aceeași
// zi: „raportul generat să fie buton lângă el și să dăm trimite email — se
// deschide fereastra de email cu raportul atașat și un text cu «Salut Dragoș,
// te rog să verifici raportul» pentru facturare. Iar când vine răspuns de la
// el generezi factura, care poate fi și modificată."
//
// Drumul, deci, are trei pași și fiecare lasă urmă în facturare_perioade:
//
//   1. RAPORTUL DE CONSUM — ce s-a livrat în perioadă, pe produse și pe zile,
//      cu prețul înghețat pe fiecare linie. Se vede în pagină și se descarcă
//      ca Excel. E socotit la zi: pe 15 dimineața are zilele până pe 14.
//   2. EMAILUL — raportul pleacă atașat, de pe adresa omului care apasă, cu
//      textul propus (se poate schimba înainte de trimitere). Nimic nu pleacă
//      fără „Trimite".
//   3. FACTURA — o CIORNĂ făcută din RAPORT: toate produsele lui, cu cantitățile
//      și prețurile lui, un rând pe produs și preț. Ciorna se poate modifica
//      (modules/facturi.js) și pleacă în SmartBill abia la validarea făcută de
//      cine are facturare.
//
// De ce din raport și nu din comenzile zilelor (cum a fost în prima zi): din
// comenzi intra doar marfa scoasă din depozit pe ele, iar ieșirile erau scrise
// doar pe o parte din zile — prima factură a ieșit 34.421 lei dintr-un raport
// de 170.150. Clientul confirmă raportul, deci raportul se facturează. Ce s-a
// facturat deja din perioadă se scade, pe produs și preț. Comenzile zilnice se
// închid pe factură, ca să nu rămână „nefacturate"; factura poartă
// din_raport_consum, iar validarea ei nu mai cere ieșirea din depozit pe
// fiecare comandă (dovada livrării e raportul confirmat).
const db = require("./db");
const XL = require("./export-xlsx");

const CLIENT = "Sameday";
const CALE = "/rapoarte/comenzi-la-zi";
// Înainte de decembrie 2026 perioadele s-au facturat de mână, în SmartBill.
const START = "2026-12-01";

const nr = (v) => Number(v || 0);
const rot = (v, z) => Math.round(nr(v) * 10 ** (z || 2)) / 10 ** (z || 2);
const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dataRo = (s) => {
  const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};
const lei = (v) => nr(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cant = (v) => nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const eData = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
function ziPlus(zi, pas) {
  const d = new Date(Date.parse(String(zi).slice(0, 10) + "T00:00:00Z") + pas * 86400000);
  return d.toISOString().slice(0, 10);
}
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);

// Se poate factura perioada acum? ORICÂND, din prima ei zi (Vali, 29.12.2026:
// „va trebui să putem factura și în altă zi decât 31.12 sau orice final de
// lună — ceva de gen facturează azi și se ia suma la zi, iar restul se
// transferă în zilele următoare"). Factura ia ce e în raport până azi; ce se
// mai adună după aceea intră pe factura următoare a perioadei, fiindcă
// genereaza() scade mereu ce s-a facturat deja (restDeFacturat). Până pe
// 29.12.2026 butoanele apăreau doar din ajunul închiderii (14, respectiv
// penultima zi). Nu se închide la loc: o perioadă rămasă nefacturată se
// facturează și cu întârziere.
//   p — { deLa, panaLa, facturare } din perioadeFacturare
function seFactureaza(p, azi) {
  if (!p || !eData(p.deLa) || p.deLa < START) return false;
  return String(azi) >= p.deLa;
}

// ---- urma lăsată de fiecare pas --------------------------------------------
async function stare(deLa) {
  return (await db.prepare("SELECT * FROM facturare_perioade WHERE client = ? AND de_la = ?").get(CLIENT, deLa).catch(() => null)) || null;
}
async function stari() {
  const r = await db.prepare("SELECT * FROM facturare_perioade WHERE client = ?").all(CLIENT).catch(() => []);
  const m = new Map(r.map((x) => [x.de_la, x]));
  const deCurand = ziPlus(new Date().toISOString().slice(0, 10), -62);
  for (const x of r) {
    x.factura = x.factura_id ? await facturaPerioadei(x) : null;
    // Perioada facturată înainte de sfârșitul ei: cât s-a mai adunat de atunci (doar la perioadele proaspete).
    if (x.factura && x.factura.status !== "ciorna" && x.pana_la >= deCurand) {
      const R = await restDeFacturat(x.de_la, x.pana_la).catch(() => null);
      if (R) { x.rest = R.total; x.facturat = R.facturat; }
    }
  }
  return m;
}
async function rand(deLa, panaLa) {
  const e = await stare(deLa);
  if (e) return e;
  await db.prepare("INSERT INTO facturare_perioade (client, de_la, pana_la) VALUES (?, ?, ?) ON CONFLICT (client, de_la) DO NOTHING").run(CLIENT, deLa, panaLa);
  return stare(deLa);
}
async function facturaPerioadei(st) {
  if (!st || !st.factura_id) return null;
  const f = await db.prepare("SELECT id, serie, numar, status, smartbill_serie, smartbill_numar, smartbill_sync_la, activ FROM facturi WHERE id = ?").get(st.factura_id).catch(() => null);
  if (!f || Number(f.activ) === 0 || f.status === "anulata") return null;
  return f;
}
const numeFactura = (f) =>
  String(f.smartbill_numar || "").trim() ? [f.smartbill_serie, f.smartbill_numar].filter(Boolean).join("") : f.numar ? `${f.serie || "FCT"}-${f.numar}` : `ciorna #${f.id}`;

// ---- 1. raportul de consum --------------------------------------------------
// Pe produse (cu prețul liniei: dacă prețul s-a schimbat în perioadă, produsul
// apare pe două rânduri, câte unul pe preț), pe zile și zi cu produs.
async function raport(deLa, panaLa) {
  const produse = await db
    .prepare(
      `SELECT p.id, p.cod, p.denumire, p.um, p.ordine, p.produs_id AS nomenclator_id, l.pret,
              SUM(l.cantitate) AS cantitate, SUM(l.cantitate * l.pret) AS valoare
         FROM consumabile_linii l
         JOIN consumabile_zile z ON z.id = l.zi_id
         JOIN consumabile_produse p ON p.id = l.produs_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ? AND l.cantitate <> 0
        GROUP BY p.id, p.cod, p.denumire, p.um, p.ordine, p.produs_id, l.pret
        ORDER BY p.ordine, p.denumire, l.pret`
    )
    .all(CLIENT, deLa, panaLa);
  const zile = await db
    .prepare(
      `SELECT z.id, z.data, z.comanda_id, c.numar AS comanda_numar, c.status AS comanda_status, c.factura_id AS comanda_factura,
              COALESCE(SUM(l.cantitate * l.pret), 0) AS valoare,
              COUNT(l.id) FILTER (WHERE l.cantitate <> 0) AS produse
         FROM consumabile_zile z
         LEFT JOIN consumabile_linii l ON l.zi_id = z.id
         LEFT JOIN comenzi c ON c.id = z.comanda_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ?
        GROUP BY z.id, z.data, z.comanda_id, c.numar, c.status, c.factura_id
        ORDER BY z.data`
    )
    .all(CLIENT, deLa, panaLa);
  const detaliu = await db
    .prepare(
      `SELECT z.data, p.cod, p.denumire, p.um, l.cantitate, l.pret, l.cantitate * l.pret AS valoare
         FROM consumabile_linii l
         JOIN consumabile_zile z ON z.id = l.zi_id
         JOIN consumabile_produse p ON p.id = l.produs_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ? AND l.cantitate <> 0
        ORDER BY z.data, p.ordine, p.denumire`
    )
    .all(CLIENT, deLa, panaLa);
  for (const x of produse) { x.cantitate = rot(x.cantitate, 4); x.valoare = rot(x.valoare); x.pret = nr(x.pret); }
  for (const x of zile) { x.valoare = rot(x.valoare); x.produse = nr(x.produse); }
  for (const x of detaliu) x.valoare = rot(x.valoare);
  const total = rot(produse.reduce((s, x) => s + x.valoare, 0));
  const cuMarfa = zile.filter((z) => z.valoare > 0 || z.produse > 0);
  return {
    deLa,
    panaLa,
    panaLaReal: cuMarfa.length ? cuMarfa[cuMarfa.length - 1].data : null,
    produse,
    zile: cuMarfa,
    detaliu,
    total,
    // Zilele care nu pot intra pe factură așa cum sunt acum.
    faraComanda: cuMarfa.filter((z) => !z.comanda_id || ["anulata", "ciorna"].includes(String(z.comanda_status || ""))),
    dejaFacturate: cuMarfa.filter((z) => z.comanda_id && z.comanda_factura),
  };
}

const titluRaport = (r) => `Raport consum ${CLIENT} ${dataRo(r.deLa)} - ${dataRo(r.panaLaReal || r.panaLa)}`;

function xlsx(r) {
  const foi = [
    {
      nume: "Consum pe produse",
      coloane: [
        { titlu: "Cod", cheie: "cod", latime: 16 },
        { titlu: "Produs", cheie: "denumire", latime: 46 },
        { titlu: "UM", cheie: "um", latime: 8 },
        { titlu: "Cantitate", cheie: "cantitate", tip: "zecimal", latime: 14 },
        { titlu: "Preț fără TVA (lei)", cheie: "pret", tip: "zecimal", latime: 18 },
        { titlu: "Valoare fără TVA (lei)", cheie: "valoare", tip: "bani", latime: 22 },
      ],
      randuri: r.produse.concat([{ denumire: `TOTAL ${dataRo(r.deLa)} - ${dataRo(r.panaLaReal || r.panaLa)}`, valoare: r.total }]),
    },
    {
      nume: "Pe zile",
      coloane: [
        { titlu: "Ziua", cheie: "data", tip: "data", latime: 14 },
        { titlu: "Produse", cheie: "produse", tip: "numar", latime: 10 },
        { titlu: "Valoare fără TVA (lei)", cheie: "valoare", tip: "bani", latime: 22 },
      ],
      randuri: r.zile.map((z) => ({ data: z.data, produse: z.produse, valoare: z.valoare })),
    },
    {
      nume: "Zi cu produs",
      coloane: [
        { titlu: "Ziua", cheie: "data", tip: "data", latime: 14 },
        { titlu: "Cod", cheie: "cod", latime: 16 },
        { titlu: "Produs", cheie: "denumire", latime: 46 },
        { titlu: "UM", cheie: "um", latime: 8 },
        { titlu: "Cantitate", cheie: "cantitate", tip: "zecimal", latime: 14 },
        { titlu: "Preț fără TVA (lei)", cheie: "pret", tip: "zecimal", latime: 18 },
        { titlu: "Valoare fără TVA (lei)", cheie: "valoare", tip: "bani", latime: 22 },
      ],
      randuri: r.detaliu,
    },
  ];
  return { baza: titluRaport(r), nume: XL.numeFisier(titluRaport(r)), buf: XL.carte(foi) };
}

// Raportul trimis se pune și în Drive, ca orice document scos din ERP
// (Vali, 15.12.2026). Dacă Drive nu merge, emailul pleacă oricum.
async function inDrive(st, fisier, drive) {
  try {
    const radacina = process.env.GOOGLE_DRIVE_FOLDER;
    if (!radacina) return null;
    const d = drive || require("./drive");
    const parinte = await d.cale(["Rapoarte consum", CLIENT, String(st.de_la).slice(0, 4)], radacina);
    const urcat = await d.urca({ nume: fisier.nume, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", continut: fisier.buf, parinte });
    await db.prepare("UPDATE facturare_perioade SET raport_drive = ? WHERE id = ?").run(urcat.link, st.id);
    return urcat.link;
  } catch (e) {
    return null;
  }
}

// ---- 2. emailul ---------------------------------------------------------------
// Cui i se scrie: contactele clientului, cu Dragoș bifat din oficiu.
async function adrese(partener) {
  if (!partener) return [];
  const p = await db.prepare("SELECT email FROM parteneri WHERE id = ?").get(partener.id).catch(() => null);
  const contacte = await db
    .prepare("SELECT nume, functie, email FROM mk_contacte WHERE partener_id = ? AND activ = 1 AND COALESCE(email, '') <> '' ORDER BY id")
    .all(partener.id)
    .catch(() => []);
  // Adresele „no-reply" de pe fișă (cele de pe care vin facturile altora) nu
  // sunt ale unui om: nu se propun. Fără Dragoș pe fișă nu se bifează nimic,
  // ca raportul să nu plece din greșeală la altcineva.
  const out = require("./factura-email")
    .adrese({ email: p && p.email }, contacte)
    .filter((a) => !/(^|[._-])(no|do)[._-]?(not[._-]?)?reply/i.test(a.adresa) && !/no\s*reply/i.test(String(a.cine || "")));
  const eDragos = (a) => /drago[sș]/i.test(String(a.cine || "") + " " + a.adresa);
  return out.map((a) => Object.assign(a, { bifat: eDragos(a) }));
}

function propunere({ r, om }) {
  const per = `${dataRo(r.deLa)} – ${dataRo(r.panaLaReal || r.panaLa)}`;
  return {
    subiect: `Raport consum ${CLIENT} ${dataRo(r.deLa)} - ${dataRo(r.panaLaReal || r.panaLa)} - de verificat pentru facturare`,
    corp: [
      "Salut Dragoș,",
      "",
      `Te rog să verifici raportul de consum atașat, pentru perioada ${per}, în vederea facturării.`,
      `Total fără TVA: ${lei(r.total)} lei, pe ${r.zile.length} ${r.zile.length === 1 ? "zi" : "zile"} de livrări. În fișier ai consumul pe produse, pe zile și fiecare zi cu produsele ei.`,
      "",
      "Dacă totul e în regulă, te rog să-mi confirmi printr-un răspuns la acest email și emitem factura. Dacă vezi diferențe, scrie-mi ce e de corectat.",
      "",
      "Mulțumesc,",
      String((om && om.nume) || "").trim(),
    ].join("\n"),
  };
}

async function noteazaEmail(st, { catre, subiect, user, total, panaLaReal }) {
  const ultim = await db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM email_mesaje").get().catch(() => ({ m: 0 }));
  await db
    .prepare(
      `UPDATE facturare_perioade
          SET email_la = ?, email_catre = ?, email_subiect = ?, email_de = ?, email_mesaj_max = ?, raport_total = ?, raport_zi = ?,
              raspuns_la = NULL, raspuns_de = NULL, raspuns_text = NULL
        WHERE id = ?`
    )
    .run(acumRo(), catre.join(", ").slice(0, 400), String(subiect).slice(0, 200), (user && user.id) || null, nr(ultim && ultim.m), nr(total), panaLaReal || null, st.id);
}

// A răspuns? Se caută în corespondența adusă în ERP (email_mesaje) un mesaj
// primit după trimitere, de la unul din destinatari, cu perioada în subiect.
// Dacă se găsește, se ține minte. Căsuța omului care a trimis trebuie să fie
// printre cele citite de ERP; altfel răspunsul nu se vede aici și factura se
// generează din buton, după ce omul îl citește în Gmail.
async function cautaRaspuns(st) {
  if (!st || !st.email_la || st.raspuns_la) return st;
  const adr = String(st.email_catre || "").split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!adr.length) return st;
  const m = await db
    .prepare(
      `SELECT id, data, de_la, de_la_nume, snippet FROM email_mesaje
        WHERE id > ? AND directie = 'primit' AND subiect ILIKE ? AND subiect ILIKE '%raport%'
          AND (${adr.map(() => "position(? in lower(COALESCE(de_la, ''))) > 0").join(" OR ")})
        ORDER BY id LIMIT 1`
    )
    .get(nr(st.email_mesaj_max), `%${dataRo(st.de_la)}%`, ...adr)
    .catch(() => null);
  if (!m) return st;
  await db
    .prepare("UPDATE facturare_perioade SET raspuns_la = ?, raspuns_de = ?, raspuns_text = ? WHERE id = ?")
    .run(String(m.data || acumRo()).slice(0, 19), String(m.de_la_nume || m.de_la || "").slice(0, 120), String(m.snippet || "").slice(0, 400), st.id);
  return stare(st.de_la);
}

// ---- 3. factura ciornă --------------------------------------------------------
// Rândurile aceluiași produs, cu același preț, se strâng într-unul: factura
// perioadei are un rând pe produs, nu unul pe zi și produs. cantitate_comenzi
// ține minte cât din rând vine din comenzi, ca desfacerea ciornei să dea
// înapoi exact atât, orice ar fi scris omul între timp în cantitate.
async function strangeLinii(facturaId) {
  const linii = await db.prepare("SELECT * FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(facturaId);
  const grupe = new Map();
  for (const l of linii) {
    const k = [l.produs_id || "", nr(l.pret_unitar).toFixed(4), nr(l.cota_tva), l.produs_id ? "" : l.denumire].join("|");
    if (!grupe.has(k)) grupe.set(k, { prima: l, cantitate: 0, altele: [] });
    const g = grupe.get(k);
    g.cantitate += nr(l.cantitate);
    if (g.prima !== l) g.altele.push(l.id);
  }
  for (const g of grupe.values()) {
    const q = rot(g.cantitate, 4);
    await db.prepare("UPDATE facturi_linii SET cantitate = ?, cantitate_comenzi = ?, comanda_linie_id = NULL WHERE id = ?").run(q, q, g.prima.id);
    for (const id of g.altele) await db.prepare("DELETE FROM facturi_linii WHERE id = ?").run(id);
  }
  return grupe.size;
}

// Comenzile zilnice ale perioadei care mai au ceva de facturat.
async function comenziDeFacturat(deLa, panaLa) {
  return db
    .prepare(
      `SELECT z.data AS ziua, c.* FROM consumabile_zile z JOIN comenzi c ON c.id = z.comanda_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ? AND c.status NOT IN ('anulata', 'ciorna') AND c.factura_id IS NULL
        ORDER BY z.data`
    )
    .all(CLIENT, deLa, panaLa);
}

// Ce s-a facturat deja din perioada asta: rândurile cu produs ale facturilor
// legate de comenzile zilnice ale perioadei (active, neanulate), pe produs și preț.
async function facturatPePerioada(deLa, panaLa) {
  const r = await db
    .prepare(
      `SELECT fl.produs_id, fl.pret_unitar, SUM(fl.cantitate) AS cantitate, SUM(fl.cantitate * fl.pret_unitar) AS valoare
         FROM facturi_linii fl JOIN facturi f ON f.id = fl.factura_id
        WHERE f.activ = 1 AND f.directie = 'vanzare' AND f.status <> 'anulata'
          AND (f.din_raport_consum = ?
               OR f.id IN (SELECT fc.factura_id FROM facturi_comenzi fc JOIN consumabile_zile z ON z.comanda_id = fc.comanda_id WHERE z.client = ? AND z.data >= ? AND z.data <= ?)
               OR f.id IN (SELECT c.factura_id FROM comenzi c JOIN consumabile_zile z ON z.comanda_id = c.id WHERE z.client = ? AND z.data >= ? AND z.data <= ? AND c.factura_id IS NOT NULL))
        GROUP BY fl.produs_id, fl.pret_unitar`
    )
    .all(deLa, CLIENT, deLa, panaLa, CLIENT, deLa, panaLa)
    .catch((e) => { console.error("[facturare-perioada] facturatul:", e.message); return []; });
  return r.map((x) => ({ produs_id: x.produs_id ? Number(x.produs_id) : null, pret: nr(x.pret_unitar), cantitate: nr(x.cantitate), valoare: rot(x.valoare) }));
}

// CE MAI E DE FACTURAT: raportul de consum minus ce s-a facturat deja.
//
// Vali, 15.12.2026, după prima factură făcută de aici (CSHM3533: 34.421 lei
// dintr-un raport de 170.150): „raportul e ok, dar în factură nu apar toate
// produsele — de ce? Și hai să corectăm asta." Factura se făcea din comenzile
// zilnice și lua doar marfa scoasă din depozit pe ele; cum ieșirile erau
// scrise doar pe două zile, restul n-a intrat. Clientul confirmă RAPORTUL,
// deci factura perioadei e raportul: toate produsele, cu cantitățile și
// prețurile lui. Ce s-a facturat deja se scade, pe produs și preț.
async function restDeFacturat(deLa, panaLa) {
  const r = await raport(deLa, panaLa);
  const facturat = await facturatPePerioada(deLa, panaLa);
  const ramas = new Map();
  for (const f of facturat) if (f.produs_id) ramas.set(`${f.produs_id}|${f.pret.toFixed(4)}`, (ramas.get(`${f.produs_id}|${f.pret.toFixed(4)}`) || 0) + f.cantitate);
  const linii = [];
  for (const x of r.produse) {
    let q = nr(x.cantitate);
    const k = x.nomenclator_id ? `${x.nomenclator_id}|${nr(x.pret).toFixed(4)}` : null;
    if (k && ramas.get(k) > 0) {
      const scad = Math.min(q, ramas.get(k));
      q = rot(q - scad, 4);
      ramas.set(k, rot(ramas.get(k) - scad, 4));
    }
    if (q > 0.00005) linii.push({ cod: x.cod, denumire: x.denumire, um: x.um, produs_id: x.nomenclator_id ? Number(x.nomenclator_id) : null, cantitate: q, pret: nr(x.pret), valoare: rot(q * nr(x.pret)) });
  }
  // Pe factura veche marfa a putut pleca pe ALT COD din depozit (plic Kraft în
  // loc de alb, altă bandă Fragil): produsul diferă, prețul e al raportului. Ce
  // a rămas nepotrivit pe produs se scade de la rândul din raport cu același
  // preț; altfel aceeași marfă s-ar factura a doua oară.
  const farăProdus = new Map();
  for (const f of facturat) if (!f.produs_id) farăProdus.set(f.pret.toFixed(4), (farăProdus.get(f.pret.toFixed(4)) || 0) + f.cantitate);
  const pePret = new Map();
  for (const [k, q] of ramas) if (q > 0.00005) { const p = k.split("|")[1]; pePret.set(p, (pePret.get(p) || 0) + q); }
  for (const [p, q] of farăProdus) pePret.set(p, (pePret.get(p) || 0) + q);
  for (const l of linii) {
    const p = l.pret.toFixed(4);
    const are = pePret.get(p) || 0;
    if (are <= 0.00005) continue;
    const scad = Math.min(l.cantitate, are);
    l.cantitate = rot(l.cantitate - scad, 4);
    l.valoare = rot(l.cantitate * l.pret);
    pePret.set(p, rot(are - scad, 4));
  }
  const liniiRamase = linii.filter((l) => l.cantitate > 0.00005);
  // Ce s-a facturat și nu se regăsește deloc în raport (alt preț, alt produs).
  let nepotrivit = 0;
  for (const [p, q] of pePret) if (q > 0.00005) nepotrivit += q * Number(p);
  const totalFacturat = rot(facturat.reduce((s, f) => s + f.valoare, 0));
  return { raport: r, linii: liniiRamase, total: rot(liniiRamase.reduce((s, l) => s + l.valoare, 0)), facturat: totalFacturat, nepotrivit: rot(nepotrivit) };
}

// Comenzile zilnice ale perioadei (neanulate), cu ce a rămas nefacturat pe ele.
async function comenzilePerioadei(deLa, panaLa) {
  return db
    .prepare(
      `SELECT z.data AS ziua, c.* FROM consumabile_zile z JOIN comenzi c ON c.id = z.comanda_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ? AND c.status NOT IN ('anulata', 'ciorna') ORDER BY z.data`
    )
    .all(CLIENT, deLa, panaLa)
    .catch(() => []);
}

// Rândul din raport al cărui consumabil nu era legat la nomenclator ajunge pe
// factură fără produs, deci fără cod, iar SmartBill o refuză: „Produsul Top
// hârtie A4 nu are codul specificat" (15.12.2026, factura perioadei 01–14.12).
// După ce consumabilul e legat (Comenzi la zi → legarea la nomenclator), rândul
// facturii își ia produsul și denumirea lui. Doar pe facturile din raport care
// n-au plecat încă în SmartBill.
async function leagaLiniile(facturaId) {
  const f = await db.prepare("SELECT id, din_raport_consum, smartbill_numar FROM facturi WHERE id = ?").get(facturaId).catch(() => null);
  if (!f || !f.din_raport_consum || String(f.smartbill_numar || "").trim()) return 0;
  const linii = await db.prepare("SELECT id, denumire FROM facturi_linii WHERE factura_id = ? AND produs_id IS NULL").all(facturaId).catch(() => []);
  let legate = 0;
  for (const l of linii) {
    const c = await db
      .prepare(
        `SELECT p.id, p.denumire FROM consumabile_produse cp JOIN produse p ON p.id = cp.produs_id
          WHERE cp.produs_id IS NOT NULL AND LOWER(TRIM(cp.denumire)) = LOWER(TRIM(?)) LIMIT 1`
      )
      .get(l.denumire)
      .catch(() => null);
    if (!c) continue;
    await db.prepare("UPDATE facturi_linii SET produs_id = ?, denumire = ? WHERE id = ?").run(c.id, String(c.denumire || l.denumire).slice(0, 300), l.id);
    legate++;
  }
  return legate;
}

// Produsele din raport fără legătură la nomenclator: factura lor n-ar pleca în SmartBill.
function nelegate(r) {
  return (r.produse || []).filter((x) => !x.nomenclator_id && nr(x.cantitate) > 0).map((x) => x.denumire);
}

async function genereaza({ deLa, panaLa, user, partener }) {
  const FC = require("./facturare-comenzi");
  const TP = require("./termen-plata");
  const st = await rand(deLa, panaLa);
  const veche = await facturaPerioadei(st);
  // Ciorna de dinainte se reface cu ce e la zi; factura deja emisă rămâne, iar
  // cea nouă ia doar ce n-a intrat pe ea.
  if (veche && veche.status === "ciorna") {
    if (String(veche.smartbill_numar || "").trim() || veche.smartbill_sync_la) {
      return { ok: false, mesaj: `Ciorna perioadei (${numeFactura(veche)}) a plecat deja în SmartBill; se validează sau se anulează de pe pagina ei.`, facturaId: veche.id };
    }
    await FC.desfa(veche.id);
    await db.prepare("DELETE FROM facturi_linii WHERE factura_id = ?").run(veche.id);
    await db.prepare("DELETE FROM anunturi_utilizator WHERE cheie LIKE ?").run(`factura-de-validat-${veche.id}%`).catch(() => {});
    await db.prepare("DELETE FROM facturi WHERE id = ?").run(veche.id);
    await db.prepare("UPDATE facturare_perioade SET factura_id = NULL WHERE id = ?").run(st.id);
  }
  const emisa = veche && veche.status !== "ciorna" ? veche : null;

  const R = await restDeFacturat(deLa, panaLa);
  if (!R.raport.produse.length) return { ok: false, mesaj: "Perioada n-are nicio zi cu marfă: n-am ce factura." };
  if (!(R.total > 0.005)) {
    return { ok: false, mesaj: `Tot raportul de consum (${lei(R.raport.total)} lei) e deja facturat${emisa ? ` — factura ${numeFactura(emisa)}` : ""}.`, facturaId: emisa ? emisa.id : null };
  }
  const comenzi = await comenzilePerioadei(deLa, panaLa);
  const prima = comenzi[0] || null;
  const partenerId = (prima && prima.partener_id) || (partener && partener.id) || null;
  if (!partenerId) return { ok: false, mesaj: "Nu știu pe ce client să fac factura: perioada n-are nicio comandă zilnică și clientul Sameday nu e ales în raport." };

  const azi = new Date().toISOString().slice(0, 10);
  const termen = prima ? TP.efectiv(prima, { termen_plata_zile: await TP.alPartenerului(db, partenerId) }) : await TP.alPartenerului(db, partenerId);
  const per = `${dataRo(deLa)} – ${dataRo(R.raport.panaLaReal || panaLa)}`;
  const info = await db
    .prepare(
      `INSERT INTO facturi (partener_id, comanda_id, directie, status, creata_de, agent_id, data_emiterii, observatii, data_scadenta, din_raport_consum)
       VALUES (?, ?, 'vanzare', 'ciorna', ?, ?, ?, ?, ?, ?) RETURNING id`
    )
    .run(partenerId, prima ? prima.id : null, (user && user.id) || null, (prima && prima.agent_id) || (partener && partener.agent_id) || (user && user.id) || null, azi,
      `Consumabile livrate în perioada ${per}${emisa ? `, fără ce e deja pe factura ${numeFactura(emisa)}` : ""}`, TP.scadenta(azi, termen) || null, deLa);
  const facturaId = info.lastInsertRowid;
  for (const l of R.linii) {
    const p = l.produs_id ? await db.prepare("SELECT denumire, cota_tva FROM produse WHERE id = ?").get(l.produs_id).catch(() => null) : null;
    await db
      .prepare("INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva, cantitate_comenzi) VALUES (?, ?, ?, ?, ?, ?, 0)")
      .run(facturaId, p ? l.produs_id : null, String((p && p.denumire) || l.denumire || "produs").slice(0, 300), l.cantitate, l.pret, p && p.cota_tva != null ? nr(p.cota_tva) : 21);
  }
  // Comenzile zilnice ale perioadei se închid pe factura asta: tot ce mai era nefacturat pe ele e acum facturat.
  // cantitate_comenzi ține minte cât a venit din comenzi pe fiecare produs, ca ștergerea ciornei să le redeschidă exact.
  const luat = new Map();
  let inchise = 0;
  for (const c of comenzi) {
    const linii = await db.prepare("SELECT id, produs_id, cantitate, COALESCE(cantitate_livrata, 0) AS facturat FROM comenzi_linii WHERE comanda_id = ?").all(c.id).catch(() => []);
    let ceva = false;
    for (const l of linii) {
      const d = rot(nr(l.cantitate) - nr(l.facturat), 4);
      if (!(d > 0.00005)) continue;
      await db.prepare("UPDATE comenzi_linii SET cantitate_livrata = cantitate WHERE id = ?").run(l.id);
      if (l.produs_id) luat.set(Number(l.produs_id), rot((luat.get(Number(l.produs_id)) || 0) + d, 4));
      ceva = true;
    }
    if (!ceva && c.factura_id) continue;
    await db.prepare("INSERT INTO facturi_comenzi (factura_id, comanda_id, status_inainte) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(facturaId, c.id, c.status || null);
    await db.prepare("UPDATE rezervari_stoc SET stare = 'consumata' WHERE comanda_id = ? AND stare = 'activa'").run(c.id).catch(() => {});
    if (!c.factura_id) await db.prepare("UPDATE comenzi SET factura_id = ? WHERE id = ?").run(facturaId, c.id);
    await db.prepare("UPDATE comenzi SET status = 'facturata' WHERE id = ? AND status NOT IN ('in_livrare', 'livrata', 'livrata_partial', 'facturata')").run(c.id);
    inchise++;
  }
  for (const fl of await db.prepare("SELECT id, produs_id, cantitate FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(facturaId)) {
    const are = fl.produs_id ? luat.get(Number(fl.produs_id)) || 0 : 0;
    if (!(are > 0)) continue;
    const ia = Math.min(are, nr(fl.cantitate));
    await db.prepare("UPDATE facturi_linii SET cantitate_comenzi = ? WHERE id = ?").run(ia, fl.id);
    luat.set(Number(fl.produs_id), rot(are - ia, 4));
  }
  await db.prepare("UPDATE facturare_perioade SET factura_id = ?, factura_la = ?, factura_de = ? WHERE id = ?").run(facturaId, acumRo(), (user && user.id) || null, st.id);
  await require("./anunturi").facturaDeValidat({ facturaId, user }).catch(() => {});
  const faraZi = R.raport.faraComanda.length;
  return {
    ok: true,
    facturaId,
    total: R.total,
    mesaj:
      `Factură ciornă făcută din raportul de consum ${per}: ${R.linii.length} produse, ${lei(R.total)} lei fără TVA` +
      (emisa ? ` — diferența dintre raport (${lei(R.raport.total)} lei) și ce s-a facturat deja (${lei(R.facturat)} lei, ${numeFactura(emisa)}).` : `, cât raportul.`) +
      (inchise ? ` ${inchise} comenzi zilnice au trecut pe ea.` : "") +
      (faraZi ? ` ${faraZi} ${faraZi === 1 ? "zi n-are" : "zile n-au"} comandă zilnică, dar marfa lor e pe factură, ca în raport.` : "") +
      " Se poate modifica mai jos; pleacă în SmartBill abia la validare.",
  };
}

// ---- ce se vede pe rândul perioadei, în raport --------------------------------
//   p    — perioada ({ deLa, panaLa, facturare, inchisa })
//   st   — rândul din facturare_perioade (cu .factura) sau null
//   opt  — { poate, azi }
function celula(p, st, opt) {
  const o = opt || {};
  if (!o.poate || !seFactureaza(p, o.azi)) return "";
  const q = `de_la=${p.deLa}`;
  const f = st && st.factura;
  const urme = [];
  if (st && st.email_la) urme.push(`raport trimis ${esc(dataRo(st.email_la))} la ${esc(st.email_catre || "")}`);
  if (st && st.raspuns_la) urme.push(`<strong style="color:var(--ok, #2e7d32)">a răspuns ${esc(st.raspuns_de || "")}</strong>`);
  if (f) urme.push(`factura <a href="/facturi/${f.id}">${esc(numeFactura(f))}</a>${f.status === "ciorna" ? " — de validat" : ""}`);
  // Facturată înainte de sfârșitul perioadei: ce s-a adunat de atunci se facturează separat.
  const rest = f && f.status !== "ciorna" ? nr(st.rest) : 0;
  if (rest > 0.005) urme.push(`facturat până acum ${lei(st.facturat)} lei · <strong>de atunci s-au mai adunat ${lei(rest)} lei</strong>`);
  const inCurs = !p.inchisa;
  return `<div data-facturare-perioada="${p.deLa}" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px">
      <a class="btn small secondary" href="${CALE}/facturare?${q}" data-raport-consum>Raport de consum</a>
      <a class="btn small secondary" href="${CALE}/facturare/email?${q}" data-trimite-raport>Trimite pe email</a>
      ${f
        ? rest > 0.005 ? `<a class="btn small" href="${CALE}/facturare?${q}#factura" data-spre-factura-rest>Facturează restul (${lei(rest)} lei)</a>` : ""
        : `<a class="btn small" href="${CALE}/facturare?${q}#factura" data-spre-factura>${inCurs ? "Facturează azi, cu suma la zi" : "Generează factura"}</a>`}
      ${urme.length ? `<span style="font-size:12px;color:var(--text-muted);font-weight:400">${urme.join(" · ")}</span>` : ""}
    </div>`;
}

module.exports = {
  CLIENT, CALE, START, seFactureaza, stare, stari, rand, raport, xlsx, titluRaport, inDrive, adrese, propunere, noteazaEmail, cautaRaspuns,
  strangeLinii, comenziDeFacturat, genereaza, leagaLiniile, nelegate, restDeFacturat, facturatPePerioada, facturaPerioadei, numeFactura, celula, dataRo, lei, cant, ziPlus, acumRo,
};
