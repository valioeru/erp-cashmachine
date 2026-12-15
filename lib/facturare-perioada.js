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
//   3. FACTURA — o CIORNĂ făcută din comenzile zilnice ale perioadei, cu câte
//      un rând pe produs și preț. Ciorna se poate modifica (modules/facturi.js)
//      și pleacă în SmartBill abia la validarea făcută de cine are facturare.
//
// De ce factura se face din COMENZILE zilelor și nu direct din raport: marfa
// a ieșit din depozit pe comenzi, iar validarea unei facturi verifică tocmai
// asta (lib/iesit-comanda.js). O factură scrisă pe lângă comenzi ar lăsa
// cele 10 comenzi ale perioadei „nefacturate" pe vecie. Raportul și comenzile
// vin din aceleași linii, deci dau aceeași sumă; unde nu dau, pagina o spune.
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

// Se poate factura perioada acum? Din ajunul închiderii (14 pentru prima
// jumătate, penultima zi pentru a doua; cu o zi mai devreme când facturarea
// cade vineri din cauza weekendului) și până se face factura. Nu se închide
// la loc după 16: o perioadă rămasă nefacturată trebuie să poată fi facturată
// și cu întârziere.
//   p — { deLa, panaLa, facturare } din perioadeFacturare
function seFactureaza(p, azi) {
  if (!p || !eData(p.deLa) || p.deLa < START) return false;
  const ajun = [ziPlus(p.panaLa, -1), ziPlus(p.facturare || p.panaLa, -1)].sort()[0];
  return String(azi) >= ajun;
}

// ---- urma lăsată de fiecare pas --------------------------------------------
async function stare(deLa) {
  return (await db.prepare("SELECT * FROM facturare_perioade WHERE client = ? AND de_la = ?").get(CLIENT, deLa).catch(() => null)) || null;
}
async function stari() {
  const r = await db.prepare("SELECT * FROM facturare_perioade WHERE client = ?").all(CLIENT).catch(() => []);
  const m = new Map(r.map((x) => [x.de_la, x]));
  for (const x of r) x.factura = x.factura_id ? await facturaPerioadei(x) : null;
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
      `SELECT p.id, p.cod, p.denumire, p.um, p.ordine, l.pret,
              SUM(l.cantitate) AS cantitate, SUM(l.cantitate * l.pret) AS valoare
         FROM consumabile_linii l
         JOIN consumabile_zile z ON z.id = l.zi_id
         JOIN consumabile_produse p ON p.id = l.produs_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ? AND l.cantitate <> 0
        GROUP BY p.id, p.cod, p.denumire, p.um, p.ordine, l.pret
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

async function genereaza({ deLa, panaLa, user }) {
  const FC = require("./facturare-comenzi");
  const IC = require("./iesit-comanda");
  const TP = require("./termen-plata");
  const st = await rand(deLa, panaLa);
  const veche = await facturaPerioadei(st);
  // Ciorna de dinainte se reface cu ce e la zi; factura deja emisă rămâne, iar
  // cea nouă ia doar comenzile rămase.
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

  const comenzi = await comenziDeFacturat(deLa, panaLa);
  if (!comenzi.length) {
    return {
      ok: false,
      mesaj: veche && veche.status !== "ciorna" ? `Toate comenzile perioadei sunt deja pe factura ${numeFactura(veche)}.` : "Nicio comandă zilnică de facturat în perioada asta: zilele n-au comandă sau comenzile sunt deja facturate.",
      facturaId: veche && veche.status !== "ciorna" ? veche.id : null,
    };
  }
  const principala = comenzi[0];
  const grupuri = [];
  const sarite = [];
  for (const c of comenzi) {
    if (Number(c.partener_id) !== Number(principala.partener_id)) { sarite.push({ c, de: "e pe alt client" }); continue; }
    if (String(c.moneda || "RON").toUpperCase() !== "RON") { sarite.push({ c, de: "e în valută" }); continue; }
    const s = await IC.stare(c.id).catch(() => null);
    if (!s || !s.cevaFacturabil) { sarite.push({ c, de: "marfa nu e scoasă din depozit" }); continue; }
    grupuri.push({ comanda: c, stare: s, principala: true });
  }
  const alese = FC.alege(grupuri, {});
  const nume = (c) => `${FC.numeComanda(c)} (${dataRo(c.ziua)})`;
  const textSarite = sarite.length ? ` N-au intrat: ${sarite.map((x) => `${nume(x.c)} — ${x.de}`).join("; ")}.` : "";
  if (!alese.length) return { ok: false, mesaj: "N-am făcut nicio factură: nicio comandă a perioadei nu are marfă de facturat acum." + textSarite };

  const azi = new Date().toISOString().slice(0, 10);
  const prima = alese[0].comanda;
  const termen = TP.efectiv(prima, { termen_plata_zile: await TP.alPartenerului(db, prima.partener_id) });
  const r = await FC.emite({ principala: prima, alese, user, inLei: () => ({ ok: true, moneda: "RON", nota: "", pret: (p) => p }), scadenta: TP.scadenta(azi, termen) || null });
  if (!r.ok) return { ok: false, mesaj: "N-am putut face factura." };
  const randuri = await strangeLinii(r.facturaId);
  const zileA = alese.map((a) => a.comanda.ziua).sort();
  const cuRest = alese.filter((a) => a.cuRest);
  await db
    .prepare("UPDATE facturi SET observatii = ? WHERE id = ?")
    .run(`Consumabile livrate în perioada ${dataRo(zileA[0])} – ${dataRo(zileA[zileA.length - 1])}`, r.facturaId);
  await db.prepare("UPDATE facturare_perioade SET factura_id = ?, factura_la = ?, factura_de = ? WHERE id = ?").run(r.facturaId, acumRo(), (user && user.id) || null, st.id);
  await require("./anunturi").facturaDeValidat({ facturaId: r.facturaId, user }).catch(() => {});
  const tot = await db.prepare("SELECT COALESCE(SUM(cantitate * pret_unitar), 0) AS s FROM facturi_linii WHERE factura_id = ?").get(r.facturaId);
  return {
    ok: true,
    facturaId: r.facturaId,
    total: rot(tot && tot.s),
    mesaj:
      `Factură ciornă făcută din ${alese.length} comenzi zilnice (${dataRo(zileA[0])} – ${dataRo(zileA[zileA.length - 1])}): ${randuri} produse, ${lei(tot && tot.s)} lei fără TVA.` +
      (cuRest.length ? ` Facturate parțial, cât a ieșit din depozit: ${cuRest.map((a) => nume(a.comanda)).join(", ")}.` : "") +
      textSarite +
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
  return `<div data-facturare-perioada="${p.deLa}" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px">
      <a class="btn small secondary" href="${CALE}/facturare?${q}" data-raport-consum>Raport de consum</a>
      <a class="btn small secondary" href="${CALE}/facturare/email?${q}" data-trimite-raport>Trimite pe email</a>
      ${f ? "" : `<a class="btn small" href="${CALE}/facturare?${q}#factura" data-spre-factura>Generează factura</a>`}
      ${urme.length ? `<span style="font-size:12px;color:var(--text-muted);font-weight:400">${urme.join(" · ")}</span>` : ""}
    </div>`;
}

module.exports = {
  CLIENT, CALE, START, seFactureaza, stare, stari, rand, raport, xlsx, titluRaport, inDrive, adrese, propunere, noteazaEmail, cautaRaspuns,
  strangeLinii, comenziDeFacturat, genereaza, facturaPerioadei, numeFactura, celula, dataRo, lei, cant, ziPlus, acumRo,
};
