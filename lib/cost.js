"use strict";
// Costul mărfii vândute — într-un singur loc.
//
// De ce există fișierul ăsta: până acum formula era copiată în trei module
// (CRM, rapoarte, decont) și suna așa: „costul unei linii = cantitate ×
// prețul de achiziție scris pe produs". Când linia n-avea produs identificat,
// sau produsul n-avea preț de achiziție, costul ieșea ZERO — adică vânzarea
// aia intra în calcul cu marjă 100%. Cu o treime din liniile de factură în
// situația asta, marja firmei ieșea cu vreo șapte puncte mai bună decât spune
// contabilitatea (34,2% în ERP față de 27,5% în raportul „Profit pe produs").
//
// Acum costul se ia în patru trepte, în ordinea încrederii, și nu mai rămâne
// niciodată zero cât timp știm rata firmei:
//
//   1. RATA REALĂ A PRODUSULUI (`produse.cost_rata`) — cost ÷ vânzări nete,
//      luată din raportul „Profit pe produs" al contabilității. E costul
//      adevărat al mărfii, așa cum îl vede gestiunea, și se aplică pe valoarea
//      liniei. Merge și când același produs se vinde la prețuri diferite.
//   2. COSTUL DIN REȚETĂ (`produse.cost_reteta`) — pentru ce facem noi. Suma
//      componentelor, la cantitatea de pe o bucată. Nu depinde de cât s-a
//      vândut, deci există din prima zi a produsului, înainte să existe orice
//      raport de contabilitate despre el.
//   3. PREȚUL DE ACHIZIȚIE de pe produs, dacă e plauzibil. Prețul e static
//      (nu știe de scumpiri), dar e o cifră reală, scrisă de om.
//   4. RATA FIRMEI (`setari_app.cost_rata_firma`) — media pe toată firma din
//      același raport. E o estimare declarată ca atare, dar e infinit mai
//      aproape de adevăr decât zero.
//
// „Plauzibil" la treptele 2 și 3 înseamnă același prag cu verificarea „cost de
// marfă aberant" din modules/verificari.js: o linie cu cost de peste cinci ori
// mai mare decât ce s-a încasat pe ea (plus 100 de lei, ca să nu se agațe de
// fleacuri) nu e marjă proastă, e o greșeală de date — 1.720 de bucăți la 1 leu
// în loc de o rolă la 1.720 de lei. Astfel de linii cad la treapta următoare.
//
// Toate expresiile cer în interogare aliasurile `fl` (facturi_linii) și `pr`
// (produse, prin LEFT JOIN). Așa erau deja toate interogările de marjă.

const db = require("./db");
const REG = require("./regie");

// Cost scris pe produs, dar de necrezut față de ce s-a facturat.
const ABERANT = "fl.cantitate * COALESCE(pr.pret_achizitie, 0) > 5 * (fl.cantitate * fl.pret_unitar) + 100";
const ARE_PRET_BUN = `COALESCE(pr.pret_achizitie, 0) > 0 AND NOT (${ABERANT})`;
const ARE_RATA = "COALESCE(pr.cost_rata, 0) > 0";
// PREȚUL DE INTRARE DIN DEPOZIT (Vali, 14.12.2026: „Prețurile din rețete trebuie să se ia doar din intrările
// de pe facturi din depozit, recepții etc. Orice marjă și cost de producție trebuie să se calculeze plecând
// de la asta."). `produse.pret_intrare` e prețul cu care marfa a intrat de fapt în depozit (recalculeazaIntrari).
// Din el se face costul rețetei; pentru marfa cumpărată și revândută el însuși e costul. Aceeași plasă de
// siguranță ca la celelalte: un cost de peste cinci ori încasarea e o greșeală de unitate, nu marjă proastă.
const INTRARE_ABERANTA = "fl.cantitate * COALESCE(pr.pret_intrare, 0) > 5 * (fl.cantitate * fl.pret_unitar) + 100";
const ARE_INTRARE = `COALESCE(pr.pret_intrare, 0) > 0 AND NOT (${INTRARE_ABERANTA})`;
// Cost din rețetă: aceeași plasă de siguranță ca la prețul de achiziție — o
// rețetă strâmbă (unități amestecate) ar da un cost de zece ori mai mare decât
// vânzarea, iar aia nu e marjă proastă, e o greșeală de rețetă.
const RETETA_ABERANTA = "fl.cantitate * COALESCE(pr.cost_reteta, 0) > 5 * (fl.cantitate * fl.pret_unitar) + 100";
const ARE_RETETA = `COALESCE(pr.cost_reteta, 0) > 0 AND NOT (${RETETA_ABERANTA})`;

// Rata firmei se citește o dată și se ține în memorie: e o singură cifră,
// folosită în zeci de interogări pe pagină.
let _rata = null;

function uitaRata() {
  _rata = null;
}

async function rataFirma() {
  if (_rata !== null) return _rata;
  const r = await db
    .prepare("SELECT valoare FROM setari_app WHERE cheie = 'cost_rata_firma'")
    .get()
    .catch(() => null);
  const v = r ? Number(r.valoare) : 0;
  _rata = Number.isFinite(v) && v > 0 && v < 3 ? v : 0;
  return _rata;
}

// Expresia SQL a costului unei linii. Primește rata firmei ca număr, ca să nu
// facem o interogare în plus pentru fiecare loc din care se cheamă.
function costLinie(rata) {
  const r = Number(rata) > 0 && Number(rata) < 3 ? Number(rata) : 0;
  // Ordinea (14.12.2026): întâi ce vine din intrările reale — rețeta socotită din ele, apoi prețul de intrare
  // al produsului însuși —, și abia apoi estimările: rata din contabilitate, prețul scris pe produs, rata firmei.
  return `CASE
    WHEN ${ARE_RETETA} THEN fl.cantitate * COALESCE(pr.cost_reteta, 0)
    WHEN ${ARE_INTRARE} THEN fl.cantitate * COALESCE(pr.pret_intrare, 0)
    WHEN ${ARE_RATA} THEN fl.cantitate * fl.pret_unitar * pr.cost_rata
    WHEN ${ARE_PRET_BUN} THEN fl.cantitate * COALESCE(pr.pret_achizitie, 0)
    ELSE fl.cantitate * fl.pret_unitar * ${r}
  END`;
}

// Cât din venit are cost REAL în spate (treapta 1 sau 2) — restul e estimat cu
// rata firmei. Asta e cifra pe care o arătăm ca „acoperire", ca nimeni să nu
// citească o estimare drept măsurătoare.
const VENIT_CU_COST_REAL = `CASE WHEN ${ARE_RATA} OR (${ARE_RETETA}) OR (${ARE_INTRARE}) OR (${ARE_PRET_BUN}) THEN fl.cantitate * fl.pret_unitar ELSE 0 END`;

// Câte linii sunt estimate (ultima treaptă, rata firmei).
const LINII_ESTIMATE = `CASE WHEN ${ARE_RATA} OR (${ARE_RETETA}) OR (${ARE_INTRARE}) OR (${ARE_PRET_BUN}) THEN 0 ELSE 1 END`;

// Pe ce s-a sprijinit costul unei linii — pentru tabele care arată rând cu rând.
function temeiLinie(l) {
  const venit = Number((l && l.cantitate) || 0) * Number((l && l.pret_unitar) || 0);
  const reteta = Number((l && l.cost_reteta) || 0);
  if (reteta > 0 && Number(l.cantitate) * reteta <= 5 * venit + 100) return "cost din rețeta produsului";
  const intrare = Number((l && l.pret_intrare) || 0);
  if (intrare > 0 && Number(l.cantitate) * intrare <= 5 * venit + 100) return "preț de intrare din depozit";
  if (Number(l && l.cost_rata) > 0) return "cost real din contabilitate";
  const pret = Number((l && l.pret_achizitie) || 0);
  if (pret > 0 && Number(l.cantitate) * pret <= 5 * venit + 100) return "preț de achiziție de pe produs";
  return "estimat cu rata firmei";
}

// ---------------------------------------------------------------------------
// Recalculul ratelor din raportul „Profit pe produs".
//
// Raportul vine prin punte din SmartBill Gestiune și are, pe fiecare produs,
// vânzările nete și costul real al bunurilor vândute. Din ele iese rata: cât
// din fiecare leu vândut a fost marfă. Rata e mai bună decât un preț unitar
// fiindcă nu depinde de unitatea de măsură și nici de prețul la care s-a vândut
// unui client sau altuia.
//
// Rândurile cu vânzări zero sau cu rate imposibile (peste 3, adică ai fi vândut
// la sub o treime din cost) se sar — sunt greșeli de raport, nu marjă proastă.
async function recalculeazaRate() {
  const randuri = await db
    .prepare("SELECT produs_id, vanzari_nete, cost, perioada FROM profit_produs WHERE produs_id IS NOT NULL")
    .all()
    .catch(() => []);

  // Un produs poate apărea pe mai multe gestiuni în același raport: adunăm.
  const peProdus = new Map();
  for (const r of randuri) {
    const id = Number(r.produs_id);
    if (!id) continue;
    const g = peProdus.get(id) || { venit: 0, cost: 0, perioada: r.perioada || null };
    g.venit += Number(r.vanzari_nete) || 0;
    g.cost += Number(r.cost) || 0;
    peProdus.set(id, g);
  }

  let scrise = 0;
  for (const [id, g] of peProdus) {
    if (!(g.venit > 0) || !(g.cost > 0)) continue;
    const rata = g.cost / g.venit;
    if (!(rata > 0) || rata > 3) continue;
    await db
      .prepare("UPDATE produse SET cost_rata = ?, cost_rata_sursa = ? WHERE id = ?")
      .run(Math.round(rata * 100000) / 100000, g.perioada || null, id);
    scrise++;
  }

  // Rata firmei: din TOT raportul, inclusiv rândurile nelegate de un produs din
  // ERP. Ele n-au cui să-i dea o rată proprie, dar spun corect cât costă marfa
  // firmei în medie — exact ce ne trebuie pentru treapta 3.
  const t = await db
    .prepare("SELECT SUM(vanzari_nete) AS venit, SUM(cost) AS cost FROM profit_produs")
    .get()
    .catch(() => null);
  const venit = Number((t && t.venit) || 0);
  const cost = Number((t && t.cost) || 0);
  let rata = 0;
  if (venit > 0 && cost > 0) rata = Math.round((cost / venit) * 100000) / 100000;
  if (!(rata > 0) || rata >= 3) rata = 0;

  await scrieSetare("cost_rata_firma", rata ? String(rata) : "");
  uitaRata();
  return { produse: scrise, rata_firma: rata, venit_raport: venit, cost_raport: cost };
}

// Șterge tot ce a scris recalculul — ca să se poată da înapoi dintr-un click,
// fără să atingem nimic altceva din date.
async function stergeRate() {
  const n = await db.prepare("SELECT COUNT(*) AS n FROM produse WHERE cost_rata IS NOT NULL").get().catch(() => ({ n: 0 }));
  await db.prepare("UPDATE produse SET cost_rata = NULL, cost_rata_sursa = NULL").run();
  await scrieSetare("cost_rata_firma", "");
  uitaRata();
  return { sterse: Number((n && n.n) || 0) };
}

async function scrieSetare(cheie, valoare) {
  const acum = new Date().toISOString();
  const exista = await db.prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(cheie).catch(() => null);
  if (exista) await db.prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(valoare, acum, cheie);
  else await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(cheie, valoare, acum);
}

// Câte produse au rată reală — pentru textele care spun pe ce stă marja.
async function acoperire() {
  const r = await db
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN COALESCE(cost_rata,0) > 0 THEN 1 ELSE 0 END) AS cu_rata, SUM(CASE WHEN COALESCE(pret_achizitie,0) > 0 THEN 1 ELSE 0 END) AS cu_pret FROM produse")
    .get()
    .catch(() => null);
  return {
    total: Number((r && r.total) || 0),
    cu_rata: Number((r && r.cu_rata) || 0),
    cu_pret: Number((r && r.cu_pret) || 0),
  };
}

// ---------------------------------------------------------------------------
// Costul din rețetă.
//
// Rețeta spune, pentru o bucată de produs finit, ce componente intră și în ce
// cantitate (`retete_componente.cantitate` e pe unitatea de produs finit).
// Costul produsului e suma: cantitate × costul componentei.
//
// O componentă poate fi la rândul ei făcută de noi — atunci costul ei vine tot
// din rețeta ei, și tot așa în jos. Coborâm cel mult ADANCIME trepte și ținem
// minte pe unde am trecut, ca o rețetă scrisă circular din greșeală (A din B,
// B din A) să nu învârtă serverul la nesfârșit.
//
// Componentele fără niciun cost nu se inventează: se numără separat, iar
// produsul spune pe față „rețetă acoperită pe 4 din 6 componente". Un cost
// parțial e util — e o limită de jos — dar nu are voie să se dea drept complet.
//
// Liniile de REGIE („Salarii - Salarii", „Transport - Transport", „Energie
// electrica - Electricitate") nu intră în cost. Vin din rapoartele de
// producție ale contabilității, unde costurile firmei se repartizează pe lot;
// costul din rețetă e însă costul MĂRFII — ce material intră într-o bucată.
// Nu se numără nici la „fără cost": nu lipsește nimic din rețetă când lipsește
// salariul. Vezi lib/regie.js pentru cum se recunosc.
const ADANCIME = 6;

// Indexul produselor și al rețetelor, cu fiecare componentă marcată „regie"
// sau nu. Un singur loc, ca recalculul, pagina rețetei și necesarul de
// materie primă să vadă exact aceleași componente ca marfă.
// `preturiCategorii` (Map „produs:componentă" → { pret, sursa }): rândurile de rețetă puse pe o CATEGORIE
// (lib/materie-generica.js) iau prețul lotului care urmează pe FIFO din toată categoria.
function indexeaza(produse, randuri, preturiCategorii) {
  const indexProduse = new Map(produse.map((p) => [Number(p.id), p]));
  const indexRetete = new Map();
  for (const r of randuri) {
    const k = Number(r.produs_id);
    const cid = Number(r.componenta_id);
    if (!indexRetete.has(k)) indexRetete.set(k, []);
    const comp = indexProduse.get(cid);
    indexRetete.get(k).push({
      componenta_id: cid,
      cantitate: Number(r.cantitate) || 0,
      regie: Boolean(comp && REG.eRegie(comp.denumire)),
      categorie: (preturiCategorii && preturiCategorii.get(k + ":" + cid)) || null,
    });
  }
  return { indexProduse, indexRetete };
}

function costComponenta(id, indexProduse, indexRetete, vizitate, adancime) {
  const p = indexProduse.get(Number(id));
  if (!p) return { cost: 0, lipsa: 1 };

  // Ce cumpărăm are preț de INTRARE în depozit (din recepții, facturi) — ăla e costul, direct.
  // Prețul scris de mână pe produs („preț de achiziție") NU mai intră în rețete (Vali, 14.12.2026).
  const pret = Number(p.pret_intrare) || 0;
  const componente = indexRetete.get(Number(id)) || [];

  // Ce facem noi, și are rețetă, își ia costul din ea — chiar dacă are și un
  // preț de achiziție vechi scris pe el, fiindcă rețeta e mai proaspătă.
  if (componente.length && adancime < ADANCIME && !vizitate.has(Number(id))) {
    vizitate.add(Number(id));
    let cost = 0;
    let lipsa = 0;
    for (const c of componente) {
      if (c.regie) continue;
      const sub = c.categorie ? { cost: c.categorie.pret, lipsa: 0 } : costComponenta(c.componenta_id, indexProduse, indexRetete, vizitate, adancime + 1);
      if (sub.cost > 0) cost += Number(c.cantitate) * sub.cost;
      else lipsa++;
    }
    vizitate.delete(Number(id));
    if (cost > 0) return { cost, lipsa };
  }

  if (pret > 0) return { cost: pret, lipsa: 0 };
  return { cost: 0, lipsa: 1 };
}

// Costul pe bucată al fiecărui produs cu rețetă, scris în `produse.cost_reteta`.
// Se cheamă după orice schimbare de rețetă și după fiecare import de costuri.
// ---------------------------------------------------------------------------
// Prețul de intrare al fiecărui produs, din paleții intrați în depozit.
//
// Se iau doar intrările cu preț REAL: scris la intrare, venit din recepție (din comanda la furnizor, de pe
// factură) ori costul real al lotului produs. Nu se iau prețurile puse ca estimare („estimat: …", „costul din
// rețetă", „preț de achiziție de pe produs", „costul de producție de pe produs") — altfel rețeta s-ar hrăni
// din ea însăși. Nu se iau nici paleții neconformi, nici cei ținuți în altă unitate decât a produsului.
//   • dacă produsul e pe stoc: FIFO — prețul celui mai vechi palet de pe stoc (lotul care iese primul);
//   • altfel: prețul ultimei intrări.
// Scrie `produse.pret_intrare` (+ când și de unde). Întoarce { cu_pret, fara_pret }.
const UM_LA_FEL = { bucati: "buc", bucata: "buc", pcs: "buc", role: "rola", kilograme: "kg", kilogram: "kg", saci: "sac", cutii: "cutie", seturi: "set" };
const umNorm = (v) => { const u = String(v == null ? "" : v).trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\.$/, ""); return UM_LA_FEL[u] || u; };
async function recalculeazaIntrari() {
  const linii = await db
    .prepare(
      `SELECT pl.produs_id, pl.cantitate, pl.um, pl.pret_unitar, p.cod, p.data_intrare, p.data_iesire, COALESCE(p.cantitate_intrare, p.cantitate) AS intrat, pr.unitate_masura
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id JOIN produse pr ON pr.id = pl.produs_id
        WHERE pl.pret_unitar > 0 AND COALESCE(p.neconform, 0) = 0
          AND COALESCE(pl.pret_sursa, '') NOT LIKE 'estimat:%' AND COALESCE(pl.pret_sursa, '') NOT LIKE 'costul din rețetă%'
          AND COALESCE(pl.pret_sursa, '') NOT LIKE 'preț de achiziție de pe produs%' AND COALESCE(pl.pret_sursa, '') NOT LIKE 'costul de producție de pe produs%'
        ORDER BY p.data_intrare DESC, p.id DESC, pl.id DESC`
    )
    .all()
    .catch((e) => { console.error("[cost] intrările:", e.message); return null; });
  if (!linii) return { cu_pret: 0, fara_pret: 0, eroare: true };
  const h = new Map();
  for (const l of linii) {
    if (umNorm(l.um) && umNorm(l.unitate_masura) && umNorm(l.um) !== umNorm(l.unitate_masura)) continue;
    const id = Number(l.produs_id);
    const g = h.get(id) || { val: 0, cant: 0, paleti: 0, ultima: null };
    if (!g.ultima) g.ultima = l; // prima din listă = cea mai nouă intrare
    // Lista vine de la cel mai nou la cel mai vechi: ultimul palet de pe stoc văzut e cel mai vechi = următorul pe FIFO.
    if (!l.data_iesire && Number(l.cantitate) > 0) { g.val += Number(l.cantitate) * Number(l.pret_unitar); g.cant += Number(l.cantitate); g.paleti++; g.fifo = l; }
    h.set(id, g);
  }
  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  const ro = (z) => String(z || "").slice(0, 10).split("-").reverse().join(".");
  // Vali, 15.12.2026: „ca regulă, dacă nu avem produs pe stoc, ia prețul din comanda la furnizor pe produsul
  // respectiv, iar dacă nu e nimic comandat, de pe ultima intrare pe acel produs". Comandat = comandă cu marfă
  // încă de venit: trimisă, confirmată, primită parțial și — tot Vali, aceeași zi: „1 da" — ciorna, dar numai
  // când produsul n-are o comandă plecată deja. Prețul se trece în lei la cursul comenzii (sau BNR din ziua ei).
  // Ultima variantă, când nu e nici stoc, nici comandă, nici intrare („2 ok"): prețul de achiziție de pe fișă.
  const comandate = await db
    .prepare(
      `SELECT DISTINCT ON (l.produs_id) l.produs_id, l.pret_unitar, l.um, c.id AS comanda_id, c.numar, c.data, c.status, UPPER(COALESCE(NULLIF(TRIM(c.moneda), ''), 'RON')) AS moneda,
              COALESCE(c.curs, (SELECT b.valoare FROM cursuri_bnr b WHERE b.moneda = UPPER(c.moneda) AND b.data <= COALESCE(NULLIF(c.data, ''), '9999-12-31') ORDER BY b.data DESC LIMIT 1)) AS curs,
              pr.unitate_masura
         FROM comenzi_furnizor_linii l JOIN comenzi_furnizor c ON c.id = l.comanda_id JOIN produse pr ON pr.id = l.produs_id
        WHERE l.produs_id IS NOT NULL AND l.pret_unitar > 0 AND c.status IN ('ciorna', 'trimisa', 'confirmata', 'partial')
          AND l.cantitate > COALESCE(l.cantitate_primita, 0)
        ORDER BY l.produs_id, (CASE WHEN c.status = 'ciorna' THEN 1 ELSE 0 END), c.data DESC, l.id DESC`
    )
    .all()
    .catch((e) => { console.error("[cost] prețurile din comenzile la furnizori:", e.message); return []; });
  const dinComanda = new Map();
  for (const x of comandate) {
    if (umNorm(x.um) && umNorm(x.unitate_masura) && umNorm(x.um) !== umNorm(x.unitate_masura)) continue;
    const curs = x.moneda === "RON" ? 1 : Number(x.curs);
    if (!(curs > 0)) continue;
    dinComanda.set(Number(x.produs_id), { pret: Number(x.pret_unitar) * curs, sursa: `comanda la furnizor ${x.numar || "#" + x.comanda_id}, ${ro(x.data)}${x.status === "ciorna" ? ", ciornă" : ""} (marfa nu e pe stoc)` });
  }
  // Produsele comandate care n-au nicio intrare în depozit intră și ele în listă.
  for (const id of dinComanda.keys()) if (!h.has(id)) h.set(id, { val: 0, cant: 0, paleti: 0, ultima: null });
  for (const [id, g] of h) {
    const cmd = g.cant > 0 ? null : dinComanda.get(id);
    // PE STOC: FIFO (Vali, 17.12.2026: costul rețetei „calculat automat după FIFO") — prețul lotului care iese
    // primul din depozit, adică al celui mai vechi palet de pe stoc. Până pe 17.12.2026 era media stocului.
    const pret = g.cant > 0 ? Number(g.fifo.pret_unitar) : cmd ? cmd.pret : Number(g.ultima.pret_unitar);
    const sursa = g.cant > 0 ? `FIFO: lotul care urmează din depozit — paletul ${g.fifo.cod}, intrat ${ro(g.fifo.data_intrare)}${g.paleti > 1 ? ` (${g.paleti} paleți pe stoc)` : ""}` : cmd ? cmd.sursa : `ultima intrare în depozit: paletul ${g.ultima.cod}, ${ro(g.ultima.data_intrare)}`;
    await db.prepare("UPDATE produse SET pret_intrare = ?, pret_intrare_la = ?, pret_intrare_sursa = ? WHERE id = ? AND (COALESCE(pret_intrare, 0) <> ? OR COALESCE(pret_intrare_sursa, '') <> ?)").run(Math.round(pret * 1e6) / 1e6, acum, sursa, id, Math.round(pret * 1e6) / 1e6, sursa).catch(() => null);
  }
  // MATERIA GENERICĂ (Vali, 17.12.2026; lib/materie-generica.js): n-are intrări sub numele ei. Până iese marfa
  // din depozit — atunci se fixează prețul, de pe lotul scos —, costul din rețetă ia prețul lotului care urmează
  // la rând pe FIFO dintre produsele care îi țin locul; fără stoc, ultima intrare a oricăruia dintre ele.
  const MG = require("./materie-generica");
  for (const [gid, membriIds] of await MG.harta().catch(() => new Map())) {
    const lot = MG.urmatorulLot(membriIds, linii.filter((l) => !(umNorm(l.um) && umNorm(l.unitate_masura) && umNorm(l.um) !== umNorm(l.unitate_masura))));
    if (!lot) continue;
    const pret = Math.round(lot.pret * 1e6) / 1e6;
    const sursa = lot.peStoc ? `materie generică: lotul care urmează pe FIFO — paletul ${lot.cod}, intrat ${ro(lot.data_intrare)}` : `materie generică, fără stoc: ultima intrare — paletul ${lot.cod}, ${ro(lot.data_intrare)}`;
    h.set(Number(gid), { generic: true });
    await db.prepare("UPDATE produse SET pret_intrare = ?, pret_intrare_la = ?, pret_intrare_sursa = ? WHERE id = ? AND (COALESCE(pret_intrare, 0) <> ? OR COALESCE(pret_intrare_sursa, '') <> ?)").run(pret, acum, sursa, Number(gid), pret, sursa).catch(() => null);
  }
  // Fără stoc, fără comandă și fără nicio intrare: prețul de achiziție scris pe fișa produsului.
  const dePeFisa = await db.prepare("SELECT id, pret_achizitie FROM produse WHERE COALESCE(pret_achizitie, 0) > 0").all().catch(() => []);
  const SURSA_FISA = "prețul de achiziție de pe fișa produsului (fără stoc, comandă sau intrare)";
  for (const p of dePeFisa) {
    const id = Number(p.id);
    if (h.has(id)) continue;
    const pret = Math.round(Number(p.pret_achizitie) * 1e6) / 1e6;
    h.set(id, { fisa: true });
    await db.prepare("UPDATE produse SET pret_intrare = ?, pret_intrare_la = ?, pret_intrare_sursa = ? WHERE id = ? AND (COALESCE(pret_intrare, 0) <> ? OR COALESCE(pret_intrare_sursa, '') <> ?)").run(pret, acum, SURSA_FISA, id, pret, SURSA_FISA).catch(() => null);
  }
  // Produsul care nu mai are nicio intrare cu preț real nu rămâne cu unul vechi.
  const cu = [...h.keys()];
  if (cu.length) await db.prepare(`UPDATE produse SET pret_intrare = NULL, pret_intrare_la = NULL, pret_intrare_sursa = NULL WHERE pret_intrare IS NOT NULL AND id NOT IN (${cu.map(() => "?").join(",")})`).run(...cu).catch(() => null);
  else await db.prepare("UPDATE produse SET pret_intrare = NULL, pret_intrare_la = NULL, pret_intrare_sursa = NULL WHERE pret_intrare IS NOT NULL").run().catch(() => null);
  return { cu_pret: cu.length };
}

// Prețul FIFO al fiecărui rând de rețetă pus pe o categorie: cel mai vechi palet de pe stoc, cu preț real, din
// oricare produs al categoriei. Fără stoc în categorie, rândul rămâne pe prețul produsului scris pe el.
async function preturiCategorii() {
  const randuri = await db.prepare("SELECT produs_id, componenta_id, categorie FROM retete_componente WHERE TRIM(COALESCE(categorie, '')) <> ''").all().catch(() => []);
  const out = new Map();
  if (!randuri.length) return out;
  const loturi = await db
    .prepare(
      `SELECT DISTINCT ON (LOWER(TRIM(pr.categorie_materie))) LOWER(TRIM(pr.categorie_materie)) AS k, pl.pret_unitar, p.cod, p.data_intrare, pr.denumire
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id JOIN produse pr ON pr.id = pl.produs_id
        WHERE pl.pret_unitar > 0 AND pl.cantitate > 0 AND p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0
          AND COALESCE(pr.activ, 1) = 1 AND pr.fuzionat_in IS NULL AND TRIM(COALESCE(pr.categorie_materie, '')) <> ''
          AND COALESCE(pl.pret_sursa, '') NOT LIKE 'estimat:%' AND COALESCE(pl.pret_sursa, '') NOT LIKE 'costul din rețetă%'
          AND COALESCE(pl.pret_sursa, '') NOT LIKE 'preț de achiziție de pe produs%' AND COALESCE(pl.pret_sursa, '') NOT LIKE 'costul de producție de pe produs%'
        ORDER BY LOWER(TRIM(pr.categorie_materie)), p.data_intrare, p.id, pl.id`
    )
    .all()
    .catch((e) => { console.error("[cost] FIFO pe categorii:", e.message); return []; });
  const peCat = new Map(loturi.map((l) => [l.k, l]));
  const ro = (z) => String(z || "").slice(0, 10).split("-").reverse().join(".");
  for (const r of randuri) {
    const l = peCat.get(String(r.categorie).replace(/\s+/g, " ").trim().toLowerCase());
    if (l) out.set(Number(r.produs_id) + ":" + Number(r.componenta_id), { pret: Number(l.pret_unitar), sursa: `categoria „${r.categorie}”, FIFO: paletul ${l.cod} (${l.denumire}), intrat ${ro(l.data_intrare)}` });
  }
  return out;
}

async function recalculeazaRetete() {
  // Întâi prețurile de intrare la zi: rețetele se socotesc din ele.
  await recalculeazaIntrari().catch((e) => console.error("[cost] prețurile de intrare:", e.message));
  const produse = await db.prepare("SELECT id, denumire, pret_intrare, cost_reteta, cost_reteta_lipsa FROM produse").all().catch(() => []);
  const randuri = await db.prepare("SELECT produs_id, componenta_id, cantitate FROM retete_componente").all().catch(() => []);

  const { indexProduse, indexRetete } = indexeaza(produse, randuri, await preturiCategorii());

  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  let scrise = 0, complete = 0, partiale = 0, fara = 0, cuRegie = 0, schimbate = 0;

  for (const [id, componente] of indexRetete) {
    if (!indexProduse.has(id)) continue;
    let cost = 0;
    let lipsa = 0;
    let regie = 0;
    for (const c of componente) {
      if (c.regie) {
        regie++;
        continue;
      }
      const sub = c.categorie ? { cost: c.categorie.pret, lipsa: 0 } : costComponenta(c.componenta_id, indexProduse, indexRetete, new Set([id]), 1);
      if (sub.cost > 0) cost += c.cantitate * sub.cost;
      else lipsa++;
    }
    if (regie) cuRegie++;
    // Se scrie doar ce s-a schimbat: recalcularea rulează des (cere(), mai jos), iar `cost_reteta_la` rămâne
    // data la care costul chiar s-a mișcat.
    const inainte = indexProduse.get(id) || {};
    const rotund = Math.round(cost * 1000000) / 1000000;
    if (cost > 0) {
      // cost_reteta e REAL în bază (7 cifre): se compară cu toleranță relativă, altfel aceleași costuri s-ar rescrie la fiecare rulare.
      if (Math.abs(Number(inainte.cost_reteta || 0) - rotund) > Math.max(1e-9, Math.abs(rotund) * 5e-6) || Number(inainte.cost_reteta_lipsa || 0) !== lipsa) {
        await db
          .prepare("UPDATE produse SET cost_reteta = ?, cost_reteta_lipsa = ?, cost_reteta_la = ? WHERE id = ?")
          .run(rotund, lipsa, acum, id);
        schimbate++;
      }
      scrise++;
      if (lipsa === 0) complete++;
      else partiale++;
    } else {
      // Fără cost: toate componentele de marfă au rămas fără preț. Regia nu
      // se numără — o rețetă cu doar salarii și curent n-are marfă lipsă, n-are
      // marfă deloc.
      if (inainte.cost_reteta != null || Number(inainte.cost_reteta_lipsa || 0) !== lipsa) {
        await db
          .prepare("UPDATE produse SET cost_reteta = NULL, cost_reteta_lipsa = ?, cost_reteta_la = ? WHERE id = ?")
          .run(lipsa, acum, id);
        schimbate++;
      }
      fara++;
    }
  }

  // Produsele care n-au (mai) au rețetă nu trebuie să rămână cu un cost vechi.
  const cuReteta = [...indexRetete.keys()];
  if (cuReteta.length) {
    await db
      .prepare(`UPDATE produse SET cost_reteta = NULL, cost_reteta_lipsa = NULL WHERE cost_reteta IS NOT NULL AND id NOT IN (${cuReteta.map(() => "?").join(",")})`)
      .run(...cuReteta)
      .catch(() => null);
  } else {
    await db.prepare("UPDATE produse SET cost_reteta = NULL, cost_reteta_lipsa = NULL").run().catch(() => null);
  }

  return { produse_cu_reteta: indexRetete.size, cu_cost: scrise, complete, partiale, fara_cost: fara, cu_regie: cuRegie, schimbate };
}

// RECALCULAREA SINGURĂ (Vali, 17.12.2026: costul rețetei nu se actualiza). Până acum rețetele se recalculau doar
// când cineva umbla la o rețetă; marfa intrată sau ieșită din depozit schimba prețul FIFO, dar costul rețetei —
// și prețul de listă făcut din el — rămâneau cele vechi. `cere()` se cheamă după orice modificare făcută în ERP
// (server.js) și pornește o singură recalculare, la câteva secunde după ultima cerere; `porneste()` o mai face și
// la pornire și din 15 în 15 minute, pentru ce intră pe alte căi (sincronizări, sarcini de noapte).
const AMANARE_MS = 20 * 1000;
let ceas = null, ruleaza = false, iarasi = false;
async function ruleazaAcum(dece) {
  if (ruleaza) { iarasi = true; return; }
  ruleaza = true;
  try {
    const r = await recalculeazaRetete();
    if (r && r.schimbate) console.log(`[cost] recalculare automată (${dece}): ${r.schimbate} costuri de rețetă schimbate`);
  } catch (e) {
    console.error("[cost] recalcularea automată a căzut:", e.message);
  } finally {
    ruleaza = false;
    if (iarasi) { iarasi = false; cere(); }
  }
}
function cere() {
  if (ceas) clearTimeout(ceas);
  ceas = setTimeout(() => { ceas = null; ruleazaAcum("după o modificare"); }, AMANARE_MS);
  if (ceas.unref) ceas.unref();
}
function porneste() {
  setTimeout(() => ruleazaAcum("la pornire"), 45 * 1000).unref();
  setInterval(() => ruleazaAcum("periodic"), 15 * 60 * 1000).unref();
}

// Costul unei rețete, calculat pe loc pentru un singur produs — pentru pagina
// de editare, unde vrem și detaliul pe componentă, nu doar totalul.
//
//   linii  — DOAR marfa: ce intră în cost și ce se scoate din depozit.
//   regie  — liniile de regie, cu costul lor, ca să se vadă ce s-a lăsat
//            deoparte; nu se adună la total.
async function detaliuReteta(produsId) {
  const produse = await db.prepare("SELECT id, denumire, unitate_masura, pret_intrare, pret_intrare_sursa, cost_rata FROM produse").all().catch(() => []);
  const randuri = await db.prepare("SELECT produs_id, componenta_id, cantitate FROM retete_componente").all().catch(() => []);
  const { indexProduse, indexRetete } = indexeaza(produse, randuri, await preturiCategorii());
  const ale = indexRetete.get(Number(produsId)) || [];
  const toate = ale.map((c) => {
    const sub = c.categorie ? { cost: c.categorie.pret, lipsa: 0 } : costComponenta(c.componenta_id, indexProduse, indexRetete, new Set([Number(produsId)]), 1);
    const p = indexProduse.get(c.componenta_id) || {};
    const areReteta = (indexRetete.get(c.componenta_id) || []).length > 0;
    return {
      componenta_id: c.componenta_id,
      denumire: p.denumire || "necunoscut",
      um: p.unitate_masura || "",
      cantitate: c.cantitate,
      cost_unitar: sub.cost,
      temei: c.regie
        ? "cost al firmei, nu marfă"
        : c.categorie ? c.categorie.sursa
        : sub.cost > 0 ? (areReteta && sub.lipsa >= 0 && Number(p.pret_intrare) !== sub.cost ? "din rețeta ei" : "preț de intrare din depozit" + (p.pret_intrare_sursa ? " — " + p.pret_intrare_sursa : "")) : "fără cost: nicio intrare cu preț în depozit",
      cost: c.cantitate * sub.cost,
      regie: c.regie,
    };
  });
  const linii = toate.filter((l) => !l.regie);
  const regie = toate.filter((l) => l.regie);
  const total = linii.reduce((s2, l) => s2 + l.cost, 0);
  const lipsa = linii.filter((l) => !(l.cost_unitar > 0)).length;
  const totalRegie = regie.reduce((s2, l) => s2 + l.cost, 0);
  return { linii, total, lipsa, regie, totalRegie };
}

// ---------------------------------------------------------------------------
// E plauzibil costul din rețetă?
//
// Un cost de rețetă e „de verificat" dacă e departe de prețul cu care se vinde
// produsul. Sub 5% din preț înseamnă că rețeta e incompletă; peste trei ori
// prețul înseamnă aproape sigur o rețetă scrisă pe lot, nu pe bucată (o rețetă
// pe 1.000 de plicuri, citită ca pe un plic). Nu corectăm nimic singuri —
// n-avem de unde ști câte bucăți avea lotul — dar spunem că cifra nu se poate
// folosi ca atare, și nu o adunăm în totaluri.
function verdictReteta(costReteta, pretReper) {
  const c = Number(costReteta) || 0;
  const p = Number(pretReper) || 0;
  if (!(c > 0)) return { cheie: "fara", text: "fără cost", clasa: "gri" };
  if (!(p > 0)) return { cheie: "necunoscut", text: "n-avem cu ce compara", clasa: "gri" };
  if (c > 3 * p) return { cheie: "prea_mare", text: "de verificat — pare pe lot, nu pe bucată", clasa: "rosu" };
  if (c < 0.05 * p) return { cheie: "prea_mic", text: "de verificat — pare incompletă", clasa: "galben" };
  return { cheie: "ok", text: "plauzibil", clasa: "verde" };
}

// Prețul de referință cu care judecăm costul: întâi cât s-a facturat efectiv
// pe produsul ăsta (media), fiindcă e ce a plătit clientul; dacă nu s-a vândut
// niciodată, prețul de vânzare din catalog (îl adaugă cine cheamă). Cu un
// produsId, doar pentru produsul ăla — pagina unei comenzi n-are nevoie de
// media pe tot catalogul.
async function preturiReper(produsId) {
  const unul = Number(produsId) > 0;
  const randuri = await db
    .prepare(
      `SELECT fl.produs_id AS id, AVG(fl.pret_unitar) AS mediu, COUNT(*) AS linii
         FROM facturi_linii fl
         JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = fl.factura_id
        WHERE f.directie = 'vanzare' AND fl.produs_id IS NOT NULL AND fl.pret_unitar > 0${unul ? " AND fl.produs_id = ?" : ""}
        GROUP BY fl.produs_id`
    )
    .all(...(unul ? [Number(produsId)] : []))
    .catch(() => []);
  const m = new Map();
  for (const r of randuri) m.set(Number(r.id), { mediu: Number(r.mediu) || 0, linii: Number(r.linii) || 0 });
  return m;
}

// Prețul de referință al unui produs: media facturată, apoi prețul de catalog,
// apoi — doar pentru o comandă — cât valorează comanda pe bucată.
function pretReperProdus(reper, produsId, pretVanzare, pretComanda) {
  const r = reper && reper.get(Number(produsId));
  if (r && r.mediu > 0) return { pret: r.mediu, sursa: "media facturată" };
  if (Number(pretVanzare) > 0) return { pret: Number(pretVanzare), sursa: "preț de catalog" };
  if (Number(pretComanda) > 0) return { pret: Number(pretComanda), sursa: "valoarea comenzii" };
  return { pret: 0, sursa: "" };
}

// Cantitatea unei comenzi de producție, scrisă ca text („700000", „1 200 buc",
// „12,5"). Aceeași citire pe card și pe pagina comenzii, ca cele două cifre
// să nu se contrazică.
//
// Citirea e cea comună (lib/cantitate-text.js). Înainte, „700,000" ieșea 700,
// iar „4000 (3300)" ieșea 40.003.300: costul comenzii era greșit de o mie de
// ori în jos sau de zece mii de ori în sus.
function cantitateComanda(text, um) {
  return require("./cantitate-text").citesteCantitate(text, um);
}

// Costul marfă al comenzilor de producție deschise — cardul din /productie.
//
// Fiecare comandă trece prin aceeași judecată ca rețeta ei: dacă pagina
// rețetei spune „de verificat — pare pe lot, nu pe bucată", comanda NU se
// adună la total. Altfel o singură rețetă scrisă pe 1.000 de plicuri, citită
// ca pe un plic și înmulțită cu 700.000 de plicuri, făcea 23,6 milioane de
// lei dintr-un total de 23,75 — și cifra de pe card nu mai spunea nimic.
//
// Comenzile lăsate deoparte se întorc separat, cu cât ar fi adunat, ca să se
// vadă ce rețete trebuie reparate, nu doar că ceva lipsește.
//
// Primește rânduri cu: id, numar, cantitate, valoare_estimata, produs_id,
// produs (denumirea), cost_reteta, pret_vanzare.
function costMarfaComenzi(comenzi, reper) {
  const r = { deschise: 0, cuCost: 0, cost: 0, deVerificat: [], costDeVerificat: 0 };
  for (const c of comenzi || []) {
    r.deschise++;
    const costBuc = Number(c.cost_reteta) || 0;
    if (!(costBuc > 0)) continue;
    const cant = cantitateComanda(c.cantitate, c.um);
    const pretComanda = Number(c.valoare_estimata) > 0 && cant > 0 ? Number(c.valoare_estimata) / cant : 0;
    const ref = pretReperProdus(reper, c.produs_id, c.pret_vanzare, pretComanda);
    const v = verdictReteta(costBuc, ref.pret);
    const total = costBuc * cant;
    if (v.cheie === "prea_mare") {
      r.deVerificat.push({
        id: c.id,
        numar: c.numar,
        produs_id: c.produs_id,
        produs: c.produs,
        cantitate: cant,
        costBuc,
        pretReper: ref.pret,
        sursaReper: ref.sursa,
        ori: costBuc / ref.pret,
        total,
      });
      r.costDeVerificat += total;
      continue;
    }
    r.cuCost++;
    r.cost += total;
  }
  r.deVerificat.sort((a, b) => b.total - a.total);
  return r;
}

module.exports = {
  cere,
  porneste,
  preturiCategorii,
  recalculeazaIntrari,
  ARE_INTRARE,
  costLinie,
  recalculeazaRetete,
  detaliuReteta,
  verdictReteta,
  preturiReper,
  pretReperProdus,
  cantitateComanda,
  costMarfaComenzi,
  rataFirma,
  uitaRata,
  recalculeazaRate,
  stergeRate,
  acoperire,
  temeiLinie,
  VENIT_CU_COST_REAL,
  LINII_ESTIMATE,
  ABERANT,
};
