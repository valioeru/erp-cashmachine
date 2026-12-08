"use strict";
// Clienții mari vs. restul, lună cu lună, fără TVA.
//
// DE CE, în cuvintele lui Vali: „cât am facturat fără TVA la delivery, cargus,
// emag retail, poșta română vs toți ceilalți", de la început de an, pe luni,
// cu sumele ȘI procentele. Întrebarea asta se pune în fiecare lună, iar până
// acum se răspundea la ea cu mâna, din trei rapoarte diferite.
//
// Trei lucruri fac raportul ăsta diferit de „Vânzări":
//
//   1. FĂRĂ TVA. „Vânzări" arată totalul cu TVA — bun pentru încasări, greșit
//      pentru cotă de piață. Aici se însumează cantitate × preț unitar, atât.
//
//   2. EXCLUDERILE LUI. Negru and Negru și BCR Leasing nu sunt vânzare de
//      marfă în sensul ăsta, iar facturile mari de la Warehouse All (peste un
//      prag) sunt altă poveste — o singură factură de câteva sute de mii mută
//      procentele unei luni întregi și ascunde ce s-a întâmplat de fapt.
//      Pragul se poate schimba din adresa paginii, nu e bătut în cuie.
//
//   3. PROCENTELE SE CALCULEAZĂ DUPĂ EXCLUDERI. Altfel n-ar însemna nimic:
//      numitorul ar conține exact ce am scos.
//
// O AVERTIZARE care contează: o factură fără linii valorează zero aici,
// fiindcă suma se face din linii. Dacă sunt multe, cifrele mint în jos — de
// aia pagina numără câte sunt în intervalul ales și o spune sus, cu link către
// verificarea care le repară.
const db = require("../lib/db");
const { esc, money, layout, table } = require("../lib/render");
const { send } = require("../lib/router");

// Numele se compară strâns: fără diacritice, fără punctuație, fără spații.
// „POȘTA ROMÂNĂ S.A." și „Posta Romana SA" sunt aceeași firmă, iar un raport
// care le numără separat e mai rău decât niciun raport.
function strans(nume) {
  return String(nume || "")
    .toLowerCase()
    .replace(/[ăâ]/g, "a")
    .replace(/î/g, "i")
    .replace(/[șş]/g, "s")
    .replace(/[țţ]/g, "t")
    .replace(/[^a-z0-9]+/g, "");
}

// Grupurile urmărite. Fiecare are una sau mai multe bucăți de nume: se
// potrivește dacă numele strâns al partenerului conține oricare dintre ele.
//
// „GRUP" ÎNSEAMNĂ DOUĂ LUCRURI DIFERITE ÎN PAGINA ASTA, și merită spus o
// dată, limpede, fiindcă altfel se citește greșit:
//   – un grup de AICI e un client mare urmărit separat, cu coloana lui:
//     Delivery + Cargus, eMAG Retail, Depanero. Ăsta e și cuvântul lui Vali
//     („depanero e grup cu emag si delivery").
//   – „firmele grupului", în rândul despre facturile interne, înseamnă
//     grupul NOSTRU — Cash Machine, Warehouse All etc. Ca să nu se încurce
//     cu primul, în pagină scrie „firmele noastre", nu „firmele grupului".
//
// Cine intră și cine iese din lista de mai jos e decizia lui, nu a codului.
//
// Numele din bucăți sunt cele JURIDICE, nu cele de pe camion: eMAG Retail se
// numește Dante International în facturi, iar dacă am căuta „emag" am rata
// exact rândurile care contează.
//
// Delivery și Cargus se numără ÎMPREUNĂ, cum a cerut Vali — sunt același fel
// de client, iar separat nu spun nimic. Se pot vedea și separat, cu
// ?separat=1 sau din linkul de sub tabel; nu se pierde nimic prin însumare.
const GRUPURI_BAZA = [
  { cheie: "delivery", nume: "Delivery Solutions", bucati: ["deliverysolution"], impreuna: "curieri" },
  { cheie: "cargus", nume: "Cargus", bucati: ["cargus"], impreuna: "curieri" },
  { cheie: "emag", nume: "eMAG Retail", bucati: ["emagretail", "danteinternational"] },
  // Depanero, pus pe 24.10.2026: „depanero e grup cu emag si delivery".
  // Bucata „depanero" prinde și „DEPANERO SRL", și „Stoc Depanero" — a doua
  // e contul de marfă în custodie al aceluiași client, deci intră la fel.
  { cheie: "depanero", nume: "Depanero", bucati: ["depanero"] },
];
// POȘTA ROMÂNĂ A IEȘIT dintre grupuri în aceeași zi: „posta romana nu e grup
// [...] posta baga la altii". Nu e o ștergere de date — facturile ei se
// adună de acum la „Ceilalți", unde se văd în total, doar că nu mai au
// coloana lor. Dacă se răzgândește, rândul care o aducea înapoi e:
//   { cheie: "posta", nume: "Poșta Română", bucati: ["postaromana"] },
const NUME_IMPREUNA = { curieri: "Delivery + Cargus" };

function grupuri(separat) {
  if (separat) return GRUPURI_BAZA.map((g) => ({ cheie: g.cheie, nume: g.nume, bucati: g.bucati.slice() }));
  const out = [];
  const vazut = new Map();
  for (const g of GRUPURI_BAZA) {
    if (!g.impreuna) {
      out.push({ cheie: g.cheie, nume: g.nume, bucati: g.bucati.slice() });
      continue;
    }
    if (!vazut.has(g.impreuna)) {
      const nou = { cheie: g.impreuna, nume: NUME_IMPREUNA[g.impreuna] || g.nume, bucati: g.bucati.slice() };
      vazut.set(g.impreuna, nou);
      out.push(nou);
    } else {
      vazut.get(g.impreuna).bucati.push(...g.bucati);
    }
  }
  return out;
}

// Scoase din calcul cu totul, la cererea lui.
const EXCLUSE = [
  { nume: "Negru and Negru", bucati: ["negruandnegru", "negrusinegru"] },
  { nume: "BCR Leasing", bucati: ["bcrleasing"] },
];

const WAREHOUSE = "warehouseall";
// Pragul de la care o factură Warehouse All iese din calcul. Era 200.000;
// Vali l-a coborât la 100.000 — o factură de peste atât mută procentele unei
// luni întregi și ascunde ce s-a întâmplat de fapt cu clienții obișnuiți.
const PRAG_IMPLICIT = 100000;

function potrivit(lista, numeStrans) {
  for (const g of lista) for (const b of g.bucati) if (numeStrans.includes(b)) return g;
  return null;
}

// Interval: de la 1 ianuarie al anului curent până azi, dacă nu se cere altfel.
function interval(query) {
  const azi = new Date().toISOString().slice(0, 10);
  const data = (v, implicit) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : implicit);
  const deLa = data(query && query.de_la, azi.slice(0, 4) + "-01-01");
  const panaLa = data(query && query.pana_la, azi);
  return { deLa, panaLa };
}

async function culege({ deLa, panaLa, prag, separat }) {
  const GRUPURI = grupuri(separat);
  // CLIENȚII RECURENȚI (Vali, 07.12.2026: „dă-mi și clienții recurenți de la
  // o lună la alta"). Recurent într-o lună = client facturat și în luna
  // calendaristică de dinainte. Ca prima lună din interval să aibă cu ce se
  // compara, se citește și luna dinaintea ei — doar pentru comparație, banii
  // ei nu intră nicăieri.
  const lunaInainte = (l) => {
    const [a, m] = String(l).split("-").map(Number);
    return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
  };
  const deLaExtins = lunaInainte(deLa.slice(0, 7)) + "-01";
  const inainteToti = new Map(); // luna → Set(clienți), doar pentru zilele dinaintea intervalului
  const inainteAgent = new Map(); // agent → luna → Set
  const randuri = await db
    .prepare(
      `SELECT SUBSTR(f.data_emiterii, 1, 7) AS luna,
              SUBSTR(f.data_emiterii, 1, 10) AS zi,
              p.id AS partener_id,
              p.nume AS partener,
              COALESCE(fi.nume, '') AS firma,
              COALESCE(f.agent_id, p.agent_id) AS agent_id,
              ag.nume AS agent,
              COALESCE(l.net, 0) AS net,
              CASE WHEN l.net IS NULL THEN 1 ELSE 0 END AS fara_linii
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN firme fi ON fi.id = f.firma_id
         LEFT JOIN utilizatori ag ON ag.id = COALESCE(f.agent_id, p.agent_id)
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar) AS net
                      FROM facturi_linii GROUP BY factura_id) l ON l.factura_id = f.id
        WHERE f.directie = 'vanzare'
          AND f.status NOT IN ('anulata','ciorna')
          AND COALESCE(f.intercompany, 0) = 0
          AND SUBSTR(f.data_emiterii, 1, 10) >= ?
          AND SUBSTR(f.data_emiterii, 1, 10) <= ?`
    )
    .all(deLaExtins, panaLa);

  const luni = new Map();
  const cheile = GRUPURI.map((g) => g.cheie);
  // `clienti` e un Set, nu un număr, fiindcă întrebarea e „câți clienți
  // DISTINCȚI am facturat luna asta", nu „câte facturi". Un client cu zece
  // facturi într-o lună e tot un client.
  //
  // Ce se pune în Set e ID-ul partenerului, nu numele. Am încercat întâi cu
  // numele strâns și e greșit în ambele sensuri: „Posta Romana SA" și
  // „COMPANIA NATIONALA POSTA ROMANA S.A." dau chei diferite (potrivirea pe
  // grupuri merge pe `includes`, nu pe egalitate), deci n-ar fi unit nimic;
  // iar dacă aș fi unit după grup, Delivery și Cargus — două firme diferite,
  // adunate doar la bani — ar fi ajuns un singur client, ceea ce e fals.
  //
  // ID-ul răspunde exact la întrebarea pusă: câte fișe de client distincte
  // au primit factură. Dacă aceeași firmă are două fișe în baza noastră,
  // numără ca doi — dar asta e o problemă de curățenie în parteneri, care se
  // rezolvă la sursă, nu ascunsă aici într-o coloană.
  const lunaGoala = () => {
    const o = { total: 0, altii: 0, nr: 0, faraLinii: 0, clienti: new Set() };
    for (const c of cheile) o[c] = 0;
    return o;
  };

  const scoase = { excluse: 0, sumaExcluse: 0, warehouse: 0, sumaWarehouse: 0 };
  const numeGasite = new Map(); // ce firme au intrat în fiecare grup
  // Clienții distincți pe toată perioada. NU e suma celor lunari: un client
  // care cumpără în fiecare lună apare o dată aici și de douăsprezece ori în
  // coloana lunară. De-aia rândul TOTAL se umple din Set-ul ăsta, nu prin
  // adunare ca restul coloanelor.
  const totiClientii = new Set();
  let faraLinii = 0;
  // PE AGENȚI (Vali, 07.12.2026: „fă și sumele defalcate pe agenți, și
  // clienți activi etc., tot"). Agentul unei facturi e cel scris pe ea; dacă
  // nu e niciunul, agentul clientului; altfel „fără agent". Aceleași facturi,
  // aceleași excluderi ca mai sus — suma agenților dă exact totalul paginii.
  const agenti = new Map();
  const numeClienti = new Map(); // id partener → nume, pentru listele din biroul agentului
  const agentGol = (nume) => Object.assign(lunaGoala(), { nume, luni: new Map(), peClient: new Map() });

  for (const r of randuri) {
    const luna = String(r.luna || "").slice(0, 7);
    if (!luna) continue;
    const nume = strans(r.partener);
    const net = Number(r.net || 0);

    const exclus = potrivit(EXCLUSE, nume);
    if (exclus) {
      scoase.excluse++;
      scoase.sumaExcluse += net;
      continue;
    }
    // Facturile mari de la Warehouse All ies. Pragul se aplică pe suma fără
    // TVA, fiindcă tot fără TVA e și raportul.
    if (strans(r.firma).includes(WAREHOUSE) && net > prag) {
      scoase.warehouse++;
      scoase.sumaWarehouse += net;
      continue;
    }

    if (String(r.zi || "") < deLa) {
      // Dinaintea intervalului: ține minte doar cine a fost facturat.
      if (!inainteToti.has(luna)) inainteToti.set(luna, new Set());
      inainteToti.get(luna).add(r.partener_id);
      const ia = Number(r.agent_id) || 0;
      numeClienti.set(r.partener_id, r.partener);
      if (!inainteAgent.has(ia)) inainteAgent.set(ia, new Map());
      if (!inainteAgent.get(ia).has(luna)) inainteAgent.get(ia).set(luna, new Set());
      inainteAgent.get(ia).get(luna).add(r.partener_id);
      continue;
    }
    if (!luni.has(luna)) luni.set(luna, lunaGoala());
    const L = luni.get(luna);
    L.total += net;
    L.nr++;
    L.clienti.add(r.partener_id);
    totiClientii.add(r.partener_id);
    if (Number(r.fara_linii)) {
      L.faraLinii++;
      faraLinii++;
    }
    const grup = potrivit(GRUPURI, nume);
    const idAgent = Number(r.agent_id) || 0;
    numeClienti.set(r.partener_id, r.partener);
    if (!agenti.has(idAgent)) agenti.set(idAgent, agentGol(idAgent ? r.agent || "agent #" + idAgent : "fără agent"));
    const A = agenti.get(idAgent);
    A.total += net;
    A.nr++;
    A.clienti.add(r.partener_id);
    if (grup) A[grup.cheie] += net; else A.altii += net;
    if (!A.luni.has(luna)) A.luni.set(luna, { total: 0, nr: 0, clienti: new Set() });
    const AL = A.luni.get(luna);
    AL.total += net;
    AL.nr++;
    AL.clienti.add(r.partener_id);
    // Rulajul fiecărui client al agentului, pe luni (matricea din biroul lui).
    if (!A.peClient.has(r.partener_id)) A.peClient.set(r.partener_id, new Map());
    A.peClient.get(r.partener_id).set(luna, (A.peClient.get(r.partener_id).get(luna) || 0) + net);
    if (grup) {
      L[grup.cheie] += net;
      if (!numeGasite.has(grup.cheie)) numeGasite.set(grup.cheie, new Set());
      numeGasite.get(grup.cheie).add(r.partener);
    } else {
      L.altii += net;
    }
  }

  // Cea mai recenta luna sus. Cheia e „YYYY-MM", deci sortarea pe text da
  // ordinea cronologica — o intoarcem.
  //
  // De ce: tabelul porneste de acum un an, iar luna care intereseaza pe
  // oricine deschide pagina e ultima. Cu cea mai veche sus, trebuia derulat
  // pana jos de fiecare data ca sa vezi unde esti acum. Totalul de dedesubt
  // nu se schimba — se aduna la fel, indiferent de ordine.
  const ordonate = [...luni.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  const total = lunaGoala();
  for (const [, L] of ordonate) {
    total.total += L.total;
    total.altii += L.altii;
    total.nr += L.nr;
    total.faraLinii += L.faraLinii;
    for (const c of cheile) total[c] += L[c];
  }
  // Aici NU se adună: clienții distincți pe toată perioada sunt cei din
  // Set-ul global, nu suma celor lunari (vezi comentariul de la declarare).
  total.clienti = totiClientii;
  // Recurenți / noi / pierduți față de luna calendaristică de dinainte.
  // Dacă prima lună din interval începe la mijlocul ei, zilele ei de dinainte
  // se pun la un loc cu luna întreagă de dinainte — tot „înainte" sunt.
  const fataDe = (acum, inainte) => {
    let rec = 0;
    for (const c of acum) if (inainte.has(c)) rec++;
    return { recurenti: rec, noi: acum.size - rec, pierduti: inainte.size - rec, inainte: inainte.size };
  };
  const reuniune = (...s) => { const o = new Set(); for (const x of s) if (x) for (const c of x) o.add(c); return o; };
  for (const [luna, L] of luni) {
    const pr = lunaInainte(luna);
    Object.assign(L, fataDe(L.clienti, reuniune(luni.has(pr) ? luni.get(pr).clienti : null, inainteToti.get(pr))));
  }
  for (const [id, A] of agenti) {
    const ia = inainteAgent.get(id) || new Map();
    // Și lunile din interval în care agentul n-a facturat nimic: clienții lunii
    // dinainte sunt atunci toți „pierduți", iar biroul lui trebuie să-i arate.
    for (const luna of luni.keys()) if (!A.luni.has(luna)) A.luni.set(luna, { total: 0, nr: 0, clienti: new Set() });
    for (const [luna, x] of A.luni) {
      const pr = lunaInainte(luna);
      const inainte = reuniune(A.luni.has(pr) ? A.luni.get(pr).clienti : null, ia.get(pr));
      Object.assign(x, fataDe(x.clienti, inainte));
      x.noiId = [...x.clienti].filter((c) => !inainte.has(c));
      x.pierdutiId = [...inainte].filter((c) => !x.clienti.has(c));
    }
  }

  // Agenții, de la cel cu cea mai mare sumă în jos; „fără agent" mereu ultimul.
  const agentiOrdonati = [...agenti.entries()]
    .map(([id, a]) => Object.assign(a, { id }))
    .sort((a, b) => (a.id === 0) - (b.id === 0) || b.total - a.total || String(a.nume).localeCompare(String(b.nume), "ro"));
  return { luni: ordonate, total, scoase, numeGasite, faraLinii, grupuri: GRUPURI, agenti: agentiOrdonati, numeClienti };
}

const LUNI_RO = ["ian", "feb", "mar", "apr", "mai", "iun", "iul", "aug", "sep", "oct", "nov", "dec"];
const numeLuna = (l) => {
  const [a, m] = String(l).split("-");
  return `${LUNI_RO[Number(m) - 1] || m} ${a}`;
};
const proc = (parte, tot) => (Number(tot) ? (Number(parte) / Number(tot)) * 100 : 0);
const pct = (parte, tot) =>
  `<span style="color:var(--text-muted);font-size:12px">${proc(parte, tot).toFixed(1).replace(".", ",")}%</span>`;

// Biroul agentului: același raport, doar pe facturile LUI, lună cu lună, de la
// 1 ianuarie până azi (Vali, 08.12.2026: „Fiecare agent să vadă acest raport
// pe luni în biroul lui, pentru clienții lui"). Fără cota din totalul firmei:
// agentul își vede cifrele lui, nu pe ale celorlalți.
async function blocAgent(agentId, numeAgent) {
  const { deLa, panaLa } = interval({});
  const d = await culege({ deLa, panaLa, prag: PRAG_IMPLICIT, separat: false });
  const a = d.agenti.find((x) => Number(x.id) === Number(agentId));
  const nume = (ids) => ids.map((id) => d.numeClienti.get(id) || "#" + id).sort((x, y) => String(x).localeCompare(String(y), "ro"));
  const lista = (ids, eticheta) => (ids.length ? `<details style="font-size:12px"><summary style="cursor:pointer">${ids.length} ${eticheta}</summary><div style="color:var(--text-muted);line-height:1.5;max-width:320px;white-space:normal">${nume(ids).map(esc).join("<br>")}</div></details>` : "0");
  const luniA = a ? d.luni.map(([luna]) => [luna, a.luni.get(luna)]).filter(([, x]) => x && (x.nr || x.pierdutiId.length)) : [];
  if (!luniA.length) {
    return `<h2 id="pe-luni">Clienții mei, lună cu lună</h2><p data-birou-luni="gol" style="color:var(--text-muted)">Nicio factură pe ${esc(numeAgent || "agent")} de la 1 ianuarie.</p>`;
  }
  const randuri = luniA.map(([luna, x]) => [
    `<strong>${esc(numeLuna(luna))}</strong>`,
    `<strong>${money(x.total)}</strong>`,
    String(x.nr),
    `<strong>${x.clienti.size}</strong>`,
    `${x.recurenti}${x.clienti.size ? ` <span style="color:var(--text-muted);font-size:12px">(${proc(x.recurenti, x.clienti.size).toFixed(0)}%)</span>` : ""}`,
    lista(x.noiId, x.noiId.length === 1 ? "nou" : "noi"),
    lista(x.pierdutiId, x.pierdutiId.length === 1 ? "pierdut" : "pierduți"),
  ]);
  randuri.push(["<strong>TOTAL</strong>", `<strong>${money(a.total)}</strong>`, `<strong>${a.nr}</strong>`, `<strong>${a.clienti.size}</strong><br><span style="color:var(--text-muted);font-size:11px">distincți</span>`, "", "", ""]);
  return `<h2 id="pe-luni">Clienții mei, lună cu lună</h2>
    <p style="margin:0 0 8px;color:var(--text-muted);font-size:13px;max-width:900px">
      Ce a facturat ${esc(numeAgent || "agentul")} de la 1 ianuarie, <strong>fără TVA</strong>, pe facturile lui (agentul de pe factură; dacă factura n-are, agentul clientului).
      <strong>Recurenți</strong> = clienți facturați și în luna dinainte. <strong>Noi</strong> = facturați luna asta, dar nu și luna dinainte. <strong>Pierduți</strong> = facturați luna dinainte, dar nu și luna asta — de sunat.
      La luna în curs, „pierduți” înseamnă doar „încă nefacturați”.
    </p>
    <div class="tabel-scroll" data-birou-luni="${Number(agentId)}">${table(["Luna", "Facturat fără TVA", "Facturi", "Clienți activi", "Recurenți", "Noi", "Pierduți"], randuri)}</div>
    ${await matriceClienti(agentId, a, d)}`;
}

// Toți clienții agentului, pe linii, cu rulajul fiecărei luni pe coloane (Vali,
// 08.12.2026: „să poată vedea ce client a comandat și ce nu, iar la clic pe
// client să vadă ultimele 10 comenzi"). Intră și clienții alocați lui care n-au
// nicio factură anul ăsta: sunt exact cei care n-au comandat.
async function matriceClienti(agentId, a, d) {
  const luni = d.luni.map(([l]) => l).sort(); // de la ianuarie spre azi
  const { ALOC } = require("./alocari");
  const alocati = await db
    .prepare(`SELECT p.id, p.nume FROM parteneri p WHERE p.tip IN ('client','ambele') AND EXISTS (SELECT 1 FROM ${ALOC} al WHERE al.partener_id = p.id AND al.utilizator_id = ? AND al.procent > 0) ORDER BY p.nume`)
    .all(Number(agentId))
    .catch(() => []);
  const randuri = new Map();
  for (const [pid, pe] of a.peClient) randuri.set(String(pid), { id: pid, nume: d.numeClienti.get(pid) || "#" + pid, pe, total: [...pe.values()].reduce((x, y) => x + y, 0) });
  const fara = alocati.filter((p) => !randuri.has(String(p.id)));
  const ordonate = [...randuri.values()].sort((x, y) => y.total - x.total);
  const ultima = luni[luni.length - 1], penultima = luni[luni.length - 2];
  const tot = luni.map((l) => ordonate.reduce((s2, r) => s2 + (r.pe.get(l) || 0), 0));
  const fmt = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 0 });
  const linie = (r) => {
    // Roșu: a cumpărat luna dinainte și luna asta nu (sau invers pe penultima) — de sunat.
    const tace = penultima && (r.pe.get(penultima) || 0) > 0 && !((r.pe.get(ultima) || 0) > 0);
    return `<tr data-client="${Number(r.id)}"><td style="position:sticky;left:0;background:var(--bg-card,#fff);white-space:normal;min-width:220px"><a href="#" data-comenzi-client="${Number(r.id)}" style="font-weight:600;text-decoration:none">${esc(r.nume)}</a>${tace ? ' <span class="badge rosu" title="A cumpărat luna dinainte, luna asta încă nu">n-a comandat luna asta</span>' : ""}</td>
      ${luni.map((l) => { const v = r.pe.get(l) || 0; return `<td style="text-align:right;${v > 0 ? "" : "color:var(--text-muted);background:#fbf3f3"}">${v > 0 ? fmt(v) : "—"}</td>`; }).join("")}
      <td style="text-align:right"><strong>${fmt(r.total)}</strong></td></tr>`;
  };
  return `<h2 id="clienti-luni" style="margin-top:22px">Ce a cumpărat fiecare client, pe luni</h2>
    <p style="margin:0 0 8px;color:var(--text-muted);font-size:13px;max-width:900px">Rulaj facturat fără TVA, în lei, de la 1 ianuarie. O căsuță goală = luna aceea n-a cumpărat nimic. Clic pe client: ultimele lui 10 comenzi.</p>
    <div class="tabel-scroll" data-birou-matrice="${ordonate.length}"><table style="border-collapse:collapse;font-size:13px;width:100%">
      <thead><tr style="color:var(--text-muted);font-size:12px"><th style="text-align:left;position:sticky;left:0;background:var(--bg-card,#fff)">Client</th>${luni.map((l) => `<th style="text-align:right;padding:4px 8px">${esc(numeLuna(l))}</th>`).join("")}<th style="text-align:right">Total</th></tr></thead>
      <tbody>${ordonate.map(linie).join("").replace(/<td style="/g, '<td style="padding:5px 8px;border-bottom:1px solid var(--border);')}
        <tr style="font-weight:700;background:var(--bg-subtle,#f6f7f9)"><td style="padding:5px 8px;position:sticky;left:0;background:var(--bg-subtle,#f6f7f9)">TOTAL</td>${tot.map((v) => `<td style="padding:5px 8px;text-align:right">${fmt(v)}</td>`).join("")}<td style="padding:5px 8px;text-align:right">${fmt(a.total)}</td></tr>
      </tbody></table></div>
    ${
      fara.length
        ? `<details style="margin-top:10px" data-birou-fara="${fara.length}"><summary style="cursor:pointer;font-weight:600">${fara.length} ${fara.length === 1 ? "client alocat" : "clienți alocați"} fără nicio factură anul ăsta</summary>
            <div style="columns:3 240px;font-size:13px;line-height:1.7;margin-top:6px">${fara.map((p) => `<div><a href="#" data-comenzi-client="${Number(p.id)}" style="text-decoration:none">${esc(p.nume)}</a></div>`).join("")}</div></details>`
        : ""
    }
    <div id="comenzi-client" data-comenzi-loc style="margin-top:12px"></div>
    <script>
      (function () {
        var loc = document.getElementById("comenzi-client");
        document.addEventListener("click", function (e) {
          var a = e.target.closest ? e.target.closest("[data-comenzi-client]") : null;
          if (!a) return;
          e.preventDefault();
          loc.innerHTML = '<p style="color:var(--text-muted)">Se încarcă…</p>';
          fetch("/crm/birou/client/" + a.getAttribute("data-comenzi-client") + "/comenzi", { credentials: "same-origin" })
            .then(function (r) { return r.text(); })
            .then(function (h) { loc.innerHTML = h; loc.scrollIntoView({ behavior: "smooth", block: "nearest" }); })
            .catch(function () { loc.innerHTML = '<p style="color:var(--danger)">Nu s-au putut încărca comenzile.</p>'; });
        });
      })();
    </script>`;
}

// Ultimele 10 comenzi ale unui client, ca bucată de pagină (o cere biroul la clic).
// O vede administratorul, agentul căruia îi e alocat clientul și agentul care i-a facturat.
async function ultimeleComenzi(partenerId, user) {
  const id = Number(partenerId) || 0;
  const p = id ? await db.prepare("SELECT id, nume FROM parteneri WHERE id = ?").get(id).catch(() => null) : null;
  if (!p || !user) return null;
  if (user.rol !== "admin") {
    const { ALOC } = require("./alocari");
    const alLui = await db
      .prepare(`SELECT 1 AS da WHERE EXISTS (SELECT 1 FROM ${ALOC} al WHERE al.partener_id = ? AND al.utilizator_id = ?) OR EXISTS (SELECT 1 FROM facturi f WHERE f.partener_id = ? AND f.agent_id = ?) OR EXISTS (SELECT 1 FROM comenzi c WHERE c.partener_id = ? AND c.agent_id = ?)`)
      .get(id, user.id, id, user.id, id, user.id)
      .catch(() => null);
    if (!alLui) return null;
  }
  const comenzi = await db
    .prepare(
      `SELECT c.id, c.numar, c.data, c.status, c.moneda,
              (SELECT COALESCE(SUM(l.cantitate * l.pret_unitar), 0) FROM comenzi_linii l WHERE l.comanda_id = c.id) AS valoare,
              (SELECT COUNT(*) FROM comenzi_linii l WHERE l.comanda_id = c.id) AS linii
         FROM comenzi c WHERE c.partener_id = ? ORDER BY c.data DESC, c.id DESC LIMIT 10`
    )
    .all(id)
    .catch(() => []);
  const STARI = require("../lib/comenzi-stari");
  const zi = (t) => { const m = String(t || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };
  return `<div class="detail-box" data-comenzile-clientului="${id}">
    <h3 style="margin:0 0 6px">${esc(p.nume)} — ultimele ${comenzi.length === 10 ? "10 comenzi" : comenzi.length === 1 ? "comandă" : comenzi.length + " comenzi"}</h3>
    ${
      comenzi.length
        ? table(["Comanda", "Data", "Stare", "Produse", "Valoare fără TVA"], comenzi.map((c) => [
            `<a href="/comenzi/${c.id}"><strong>${esc(c.numar || "#" + c.id)}</strong></a>`,
            zi(c.data),
            typeof STARI.eticheta === "function" ? STARI.eticheta(c.status) : esc(c.status || ""),
            String(c.linii),
            `${Number(c.valoare).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${esc(c.moneda || "lei")}`,
          ]))
        : '<p style="color:var(--text-muted);margin:0">Clientul n-are nicio comandă în ERP.</p>'
    }
    <p style="margin:8px 0 0;font-size:13px"><a href="/parteneri/${id}">Fișa clientului →</a></p>
  </div>`;
}

function register(router) {
  router.get("/crm/birou/client/:id/comenzi", async (ctx) => {
    if (!ctx.user) return send(ctx.res, 401, "");
    const h = await ultimeleComenzi(ctx.params.id, ctx.user);
    send(ctx.res, h ? 200 : 403, h || '<p style="color:var(--text-muted)">Clientul nu e în portofoliul tău.</p>');
  });
  router.get("/rapoarte/clienti-cheie", async (ctx) => {
    const { deLa, panaLa } = interval(ctx.query);
    const prag = Math.max(0, Number(String((ctx.query && ctx.query.prag) || "").replace(/[^\d]/g, "")) || PRAG_IMPLICIT);
    const separat = String((ctx.query && ctx.query.separat) || "") === "1";
    const d = await culege({ deLa, panaLa, prag, separat });
    const GRUPURI = d.grupuri;
    const adresa = (extra) =>
      "/rapoarte/clienti-cheie?de_la=" + encodeURIComponent(deLa) + "&pana_la=" + encodeURIComponent(panaLa) +
      "&prag=" + prag + (extra || "");

    const capete = ["Luna", ...GRUPURI.map((g) => g.nume), "Ceilalți", "Total lună", "Facturi", "Clienți activi", "Recurenți", "Noi", "Pierduți"];
    const mic = (t) => `<br><span style="color:var(--text-muted);font-size:12px">${t}</span>`;
    const randuri = d.luni.map(([luna, L]) => [
      `<strong>${esc(numeLuna(luna))}</strong>`,
      ...GRUPURI.map((g) => `${money(L[g.cheie])}<br>${pct(L[g.cheie], L.total)}`),
      `${money(L.altii)}<br>${pct(L.altii, L.total)}`,
      `<strong>${money(L.total)}</strong>`,
      String(L.nr) + (L.faraLinii ? ` <span style="color:var(--danger)" title="fără linii, valorează 0">(${L.faraLinii})</span>` : ""),
      `<strong>${L.clienti.size}</strong>`,
      `<strong data-recurenti="${esc(luna)}">${L.recurenti}</strong>${mic(proc(L.recurenti, L.clienti.size).toFixed(0) + "% din activi")}`,
      String(L.noi),
      `${L.pierduti}${mic("din " + L.inainte + " luna dinainte")}`,
    ]);
    randuri.push([
      "<strong>TOTAL</strong>",
      ...GRUPURI.map((g) => `<strong>${money(d.total[g.cheie])}</strong><br>${pct(d.total[g.cheie], d.total.total)}`),
      `<strong>${money(d.total.altii)}</strong><br>${pct(d.total.altii, d.total.total)}`,
      `<strong>${money(d.total.total)}</strong>`,
      `<strong>${d.total.nr}</strong>`,
      // Nu e suma coloanei de deasupra, și e bine să se vadă de ce.
      `<strong>${d.total.clienti.size}</strong><br><span style="color:var(--text-muted);font-size:11px" title="Un client care cumpără în mai multe luni e numărat o singură dată aici, deși apare în fiecare lună mai sus.">distincți, nu suma</span>`,
      "", "", "",
    ]);

    // Pe agenți, toată perioada: aceleași coloane ca tabelul lunar, plus cota
    // agentului din total.
    const capeteAgenti = ["Agent", ...GRUPURI.map((g) => g.nume), "Ceilalți", "Total agent", "Din total", "Facturi", "Clienți activi"];
    const randuriAgenti = d.agenti.map((a) => [
      `<strong data-agent="${a.id}">${esc(a.nume)}</strong>`,
      ...GRUPURI.map((g) => `${money(a[g.cheie])}<br>${pct(a[g.cheie], a.total)}`),
      `${money(a.altii)}<br>${pct(a.altii, a.total)}`,
      `<strong>${money(a.total)}</strong>`,
      `${proc(a.total, d.total.total).toFixed(1).replace(".", ",")}%`,
      String(a.nr),
      `<strong>${a.clienti.size}</strong>`,
    ]);
    randuriAgenti.push([
      "<strong>TOTAL</strong>",
      ...GRUPURI.map((g) => `<strong>${money(d.total[g.cheie])}</strong>`),
      `<strong>${money(d.total.altii)}</strong>`,
      `<strong>${money(d.total.total)}</strong>`,
      "100,0%",
      `<strong>${d.total.nr}</strong>`,
      `<strong>${d.total.clienti.size}</strong><br><span style="color:var(--text-muted);font-size:11px" title="Un client facturat de doi agenți e numărat la fiecare dintre ei, dar o singură dată aici.">distincți, nu suma</span>`,
    ]);
    // Agenții lună cu lună: suma, cota din lună și câți clienți a facturat.
    const capeteAgentiLuni = ["Luna", ...d.agenti.map((a) => esc(a.nume)), "Total lună"];
    const randuriAgentiLuni = d.luni.map(([luna, L]) => [
      `<strong>${esc(numeLuna(luna))}</strong>`,
      ...d.agenti.map((a) => {
        const x = a.luni.get(luna);
        if (!x || !x.nr) return '<span style="color:var(--text-muted)">—</span>';
        return `${money(x.total)}<br>${pct(x.total, L.total)} <span style="color:var(--text-muted);font-size:12px">· ${x.clienti.size} ${x.clienti.size === 1 ? "client" : "clienți"}, ${x.recurenti} ${x.recurenti === 1 ? "recurent" : "recurenți"} · ${x.nr} fact.</span>`;
      }),
      `<strong>${money(L.total)}</strong><br><span style="color:var(--text-muted);font-size:12px">${L.clienti.size} clienți · ${L.nr} fact.</span>`,
    ]);

    const ceAIntrat = GRUPURI.map((g) => {
      const s = d.numeGasite.get(g.cheie);
      return `<li><strong>${esc(g.nume)}</strong>: ${s && s.size ? esc([...s].join(", ")) : '<span style="color:var(--danger)">nicio firmă potrivită</span>'}</li>`;
    }).join("");

    const body = `
      <p style="margin:0 0 14px;color:var(--text-muted);font-size:13px;max-width:900px">
        Facturat <strong>fără TVA</strong> (cantitate × preț unitar), doar vânzări, fără facturile
        dintre firmele noastre. Procentele se calculează <em>după</em> excluderi — altfel n-ar însemna nimic.
      </p>

      <form class="filtre" method="get" action="/rapoarte/clienti-cheie" style="margin-bottom:6px">
        <label>De la <input type="date" name="de_la" value="${esc(deLa)}"></label>
        <label>Până la <input type="date" name="pana_la" value="${esc(panaLa)}"></label>
        <label>Prag Warehouse All <input type="number" name="prag" step="1000" value="${prag}" style="width:130px"></label>
        <label style="display:flex;align-items:center;gap:6px">
          <input type="checkbox" name="separat" value="1"${separat ? " checked" : ""}>
          Delivery și Cargus separat
        </label>
        <button class="btn secondary small" type="submit">Arată</button>
      </form>
      <p style="margin:0 0 14px;font-size:12px;color:var(--text-muted)">
        ${
          separat
            ? `Delivery și Cargus sunt pe coloane separate. <a href="${esc(adresa())}">Numără-i împreună →</a>`
            : `Delivery și Cargus sunt numărați împreună. <a href="${esc(adresa("&separat=1"))}">Vezi-i separat →</a>`
        }
      </p>

      <div class="cards">
        <div class="card"><div class="label">Total fără TVA</div><div class="value">${money(d.total.total)}</div>
          <div style="font-size:12px;color:var(--text-muted)">${d.total.nr} facturi · ${d.total.clienti.size} clienți</div></div>
        ${GRUPURI.map(
          (g) => `<div class="card"><div class="label">${esc(g.nume)}</div>
            <div class="value">${proc(d.total[g.cheie], d.total.total).toFixed(1).replace(".", ",")}%</div>
            <div style="font-size:12px;color:var(--text-muted)">${money(d.total[g.cheie])}</div></div>`
        ).join("")}
        <div class="card"><div class="label">Ceilalți</div>
          <div class="value">${proc(d.total.altii, d.total.total).toFixed(1).replace(".", ",")}%</div>
          <div style="font-size:12px;color:var(--text-muted)">${money(d.total.altii)}</div></div>
      </div>

      ${
        d.faraLinii
          ? `<p style="margin:14px 0 0;color:var(--danger);font-size:13px;max-width:900px">
               <strong>${d.faraLinii} facturi din interval n-au nicio linie</strong>, deci valorează zero aici —
               cifrele de mai jos sunt mai mici decât realitatea.
               <a href="/admin/date">Vezi verificarea</a> și completează-le din SmartBill.
             </p>`
          : ""
      }

      <h2>Lună cu lună</h2>
      <p style="margin:0 0 8px;color:var(--text-muted);font-size:13px;max-width:900px">
        <strong>Recurenți</strong> = clienți facturați și în luna dinainte. <strong>Noi</strong> = facturați luna asta, dar nu și luna dinainte
        (pot fi clienți vechi care au sărit o lună). <strong>Pierduți</strong> = facturați luna dinainte, dar nu și luna asta.
        Luna în curs e incompletă, deci la ea „pierduți” înseamnă doar „încă nefacturați”.
      </p>
      ${d.luni.length ? table(capete, randuri) : "<p>Nicio factură în intervalul ales.</p>"}

      ${
        d.luni.length
          ? `<h2 id="agenti">Pe agenți</h2>
             <p style="margin:0 0 8px;color:var(--text-muted);font-size:13px;max-width:900px">
               Aceleași facturi și aceleași excluderi ca mai sus, împărțite după agentul scris pe factură
               (dacă factura n-are, agentul clientului). Suma agenților dă exact totalul. „Clienți activi” =
               clienți diferiți cărora agentul le-a facturat în interval.
             </p>
             <div data-pe-agenti>${table(capeteAgenti, randuriAgenti)}</div>
             <h2>Agenții, lună cu lună</h2>
             <p style="margin:0 0 8px;color:var(--text-muted);font-size:13px">Sub fiecare sumă: cât e din luna respectivă, câți clienți activi, câți dintre ei recurenți (facturați de același agent și luna dinainte) și câte facturi.</p>
             <div data-agenti-luni>${table(capeteAgentiLuni, randuriAgentiLuni)}</div>`
          : ""
      }

      <h2>Ce s-a scos din calcul</h2>
      <ul style="font-size:13px;line-height:1.7">
        <li>${EXCLUSE.map((e) => esc(e.nume)).join(" și ")}: <strong>${d.scoase.excluse}</strong> facturi, ${money(d.scoase.sumaExcluse)}</li>
        <li>Facturi Warehouse All peste ${money(prag)} fără TVA: <strong>${d.scoase.warehouse}</strong> facturi, ${money(d.scoase.sumaWarehouse)}</li>
        <li style="color:var(--text-muted)">Facturile dintre firmele noastre (Cash Machine, Warehouse All etc.)
          nu intră niciodată în raport.</li>
      </ul>

      <h2>Ce firme au intrat în fiecare grup</h2>
      <p style="font-size:12px;color:var(--text-muted);margin:0 0 6px">
        Potrivirea se face pe nume, fără diacritice și fără punctuație. Dacă vezi aici o firmă care n-ar trebui,
        sau lipsește una, spune-mi și schimb bucata de nume.
      </p>
      <p style="font-size:12px;color:var(--text-muted);margin:0 0 6px">
        <strong>Poșta Română</strong> nu mai are coloana ei din 24.10.2026 — facturile ei se adună la
        <strong>Ceilalți</strong>, deci nu s-a pierdut nimic din total. <strong>Depanero</strong> a luat locul ei
        printre grupuri.
      </p>
      <ul style="font-size:13px;line-height:1.7">${ceAIntrat}</ul>`;

    send(ctx.res, 200, layout({ user: ctx.user, title: "Clienți cheie vs. restul", active: "/rapoarte", body }));
  });
}

module.exports = { register, culege, blocAgent, ultimeleComenzi, strans, potrivit, grupuri, GRUPURI_BAZA, EXCLUSE, PRAG_IMPLICIT, interval };
