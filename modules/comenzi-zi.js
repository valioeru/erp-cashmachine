"use strict";
// Raport „Comenzi consumabile la zi" — comenzile zilnice ale clienților de
// curierat (azi: Sameday), cu venitul, costul și marja pe zi și pe produs.
//
// De unde vine: un Excel ținut în OneDrive, un rând pe zi lucrătoare, 15
// coloane de produs și un rând de prețuri sus. Aici e același model, cu două
// diferențe care contează:
//
//   1. PREȚUL E ÎNGHEȚAT PE LINIE. În Excel exista un singur rând de prețuri,
//      aplicat la tot. Când prețurile au crescut, pe 03.06.2026, rândurile
//      vechi au rămas valori fixe, iar cele noi au devenit formule — adică
//      jumătate de istoric înghețat și jumătate viu. A doua creștere ar fi
//      rescris retroactiv 2026 și ar fi lăsat 2025 pe loc. Aici fiecare linie
//      își ține prețul zilei ei, deci o schimbare de mâine nu atinge trecutul.
//
//   2. EXISTĂ ȘI COST, deci și marjă. Costul se completează de mână, pe
//      produs, și se îngheață pe linie la fel ca prețul. Unde costul lipsește,
//      marja NU se afișează ca zero — se afișează ca necunoscută, și raportul
//      spune cât din venit n-are cost în spate. Un zero fals e mai rău decât
//      un gol declarat.
//
// Istoricul (182 de zile, 04.11.2025 → 08.10.2026) se importă o singură dată,
// din date/sameday-istoric.json, la prima pornire în care tabelul e gol.
const fs = require("fs");
const path = require("path");
const db = require("../lib/db");
const { esc, money, layout, table, pretLei } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const rapoarte = require("./rapoarte");
const cc = require("../lib/clienti-curierat");
const FP = require("../lib/facturare-perioada");
const XLSF = require("../lib/export-xlsx");
const { parseFisier, normalizeHeader } = require("../lib/import-utils");

const CLIENT = "Sameday";
const CALE = "/rapoarte/comenzi-la-zi";

// Cine poate urca o zi (comenzile aprobate sau AWB-urile): administratorul și
// oricine are acces la raportul ăsta. Vali, 05.11.2026: Gabi Tecuceanu are doar
// raportul Sameday, ca să urce ea comenzile zilnice — fără restul rapoartelor.
// Legăturile la nomenclator rămân ale administratorului. Prețurile, aliasurile
// și costurile scrise de mână le poate salva oricine are raportul (09.11.2026 —
// vezi formularCosturi).
function poateUrca(user) {
  if (!user) return false;
  if (user.rol === "admin") return true;
  try {
    return require("../lib/auth").poateAccesa(user, CALE);
  } catch (e) {
    return false;
  }
}

const nr = (v) => Number(v || 0);

// Ziua de azi la București, nu în UTC: între miezul nopții și 3 dimineața
// UTC-ul e încă „ieri", iar filtrul „azi" ar arăta ziua greșită.
function azi() {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
}

function ziPlus(zi, pas) {
  const t = Date.parse(String(zi).slice(0, 10) + "T00:00:00Z");
  return new Date(t + pas * 86400000).toISOString().slice(0, 10);
}

const eData = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

// Perioada raportului, din query: azi, ieri, o lună sau un interval ales.
// Implicit, luna curentă — așa arăta raportul și înainte de filtre.
function perioadaDin(q, pre) {
  const x = pre || "";
  const g = (k) => String((q && q[x + k]) || "");
  const z = azi();
  const fel = g("perioada");
  if (fel === "azi") return { fel, deLa: z, panaLa: z, eticheta: `azi, ${dataRo(z)}`, qs: `${x}perioada=azi` };
  if (fel === "ieri") {
    const i = ziPlus(z, -1);
    return { fel, deLa: i, panaLa: i, eticheta: `ieri, ${dataRo(i)}`, qs: `${x}perioada=ieri` };
  }
  if (fel === "custom" && eData(g("de")) && eData(g("pana"))) {
    const [a, b] = g("de") <= g("pana") ? [g("de"), g("pana")] : [g("pana"), g("de")];
    return {
      fel, deLa: a, panaLa: b,
      eticheta: a === b ? dataRo(a) : `${dataRo(a)} – ${dataRo(b)}`,
      qs: `${x}perioada=custom&${x}de=${a}&${x}pana=${b}`,
    };
  }
  // Fără nimic ales, un filtru cu prefix nu are perioadă proprie: întoarce
  // null, iar apelantul folosește perioada filtrului de sus.
  if (x && !/^\d{4}-\d{2}$/.test(g("luna"))) return null;
  const luna = /^\d{4}-\d{2}$/.test(g("luna")) ? g("luna") : z.slice(0, 7);
  return { fel: "luna", luna, deLa: `${luna}-01`, panaLa: ultimaZiDinLuna(luna), eticheta: etichetaLuna(luna), qs: `${x}luna=${luna}` };
}

// Lunile se calculează pe șiruri, nu pe Date: un `new Date("2026-03-31")` plus
// o lună dă 1 mai, nu 30 aprilie, iar fusul orar mai mută o zi pe deasupra.
function lunaPlus(luna, pas) {
  let an = parseInt(String(luna).slice(0, 4), 10);
  let l = parseInt(String(luna).slice(5, 7), 10) + pas;
  while (l > 12) { l -= 12; an += 1; }
  while (l < 1) { l += 12; an -= 1; }
  return `${an}-${String(l).padStart(2, "0")}`;
}

function ultimaZiDinLuna(luna) {
  const an = parseInt(luna.slice(0, 4), 10);
  const l = parseInt(luna.slice(5, 7), 10);
  const z = new Date(Date.UTC(an, l, 0)).getUTCDate();
  return `${luna}-${String(z).padStart(2, "0")}`;
}

const LUNI = ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"];
function etichetaLuna(luna) {
  const l = parseInt(String(luna).slice(5, 7), 10);
  return `${LUNI[l - 1] || luna} ${String(luna).slice(0, 4)}`;
}

function dataRo(iso) {
  const s = String(iso || "");
  return s.length >= 10 ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : s;
}

function procent(parte, intreg) {
  return nr(intreg) > 0 ? (nr(parte) / nr(intreg)) * 100 : 0;
}

// ---- recunoașterea produsului de pe AWB -------------------------------------
//
// Numele produsului scris pe eticheta AWB NU e numele din Excel. Două din
// cincisprezece diferă, iar diferența n-are nicio regulă:
//
//   Excel: „Bandă adezivă, acrilic, Fragil"      AWB: „Banda adeziva FRAGIL"
//   Excel: „Cutie mare, dimensiuni 460x410x373"  AWB: „Cutie mare SD1 (460 x 410 x 373)"
//
// Dacă recunoașterea merge doar pe nume identic, cele două produse ajung
// „nerecunoscute" în fiecare noapte, iar jobul refuză ziua. Dacă merge pe
// asemănare vagă, „Plic format A4" și „Top hârtie A4" se confundă — și atunci
// 15.100 de bucăți de plic se adună la hârtie. Niciuna din variante nu e bună.
//
// Deci recunoașterea are trei trepte, în ordinea încrederii, și se oprește la
// prima care dă EXACT un produs:
//
//   1. Nume identic, normalizat (fără diacritice, fără punctuație).
//   2. Un alias scris de mână pe produs (coloana `aliasuri`, un rând per
//      scriere alternativă). Aici intră cele două excepții de mai sus, și aici
//      intră orice nume nou pe care Sameday îl inventează — fără deploy.
//   3. Semnătura: FELUL produsului (plic / cutie / bandă / folie / top) plus
//      CODUL lui (sd1, d14, c5, a3, hv15, 460410373…). Felul e cel care
//      desparte „Plic format A4" de „Top hârtie A4" — fără el, codul „a4" ar
//      fi ambiguu. O semnătură care nimerește două produse nu leagă nimic.
//
// Ce nu se potrivește nu se ghicește: iese pe listă, cu numele exact de pe
// etichetă, și ziua nu se scrie. Un plic pierdut în tăcere costă mai mult
// decât o zi întârziată.

function cheieText(s) {
  let t = cc.reparaMojibake(String(s || ""));
  t = t
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[șşŞȘ]/g, "s")
    .replace(/[țţŢȚ]/g, "t")
    .toLowerCase();
  return t.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

// Felul produsului. „top" se caută primul: „Top hârtie A4" conține și „hartie",
// dar nu e plic și nu e cutie.
function felProdus(k) {
  if (/\btop\b/.test(k)) return "top";
  if (/\bplic/.test(k)) return "plic";
  if (/\bcuti/.test(k)) return "cutie";
  if (/\bband/.test(k)) return "banda";
  if (/\bfolie|stretch/.test(k)) return "folie";
  if (/\bhartie\b/.test(k)) return "top";
  return "";
}

// Codul produsului, în ordinea de la cel mai specific la cel mai general.
// „fragil" trece înaintea lui „acril" fiindcă banda Fragil E o bandă acrilică:
// pe nume complet apar amândouă, iar cea care o identifică e Fragil.
function codProdus(k) {
  const triplet = k.match(/\b(\d{2,4})\s*x?\s*(\d{2,4})\s*x\s*(\d{2,4})\b/);
  if (triplet) return triplet[1] + triplet[2] + triplet[3];
  const pereche = k.match(/\b(\d{3,4})\s*x\s*(\d{3,4})\b/);
  if (pereche) return pereche[1] + pereche[2];
  if (/\bfragil\b/.test(k)) return "fragil";
  const sd = k.match(/\bsd\s*([123])\b/);
  if (sd) return "sd" + sd[1];
  const litera = k.match(/\b([dgh])\s*(14|17|18)\b/);
  if (litera) return litera[1] + litera[2];
  if (/\bc\s*5\b/.test(k)) return "c5";
  if (/\bhv\s*15\b/.test(k)) return "hv15";
  if (/\bstandard\b.*\b23\b|\b23\b.*\bmicron/.test(k)) return "std23";
  if (/\bacril/.test(k)) return "acril";
  if (/\bsolvent\b/.test(k)) return "solvent";
  const a = k.match(/\ba\s*([34])\b/);
  if (a) return "a" + a[1];
  return "";
}

function semnatura(nume) {
  const k = cheieText(nume);
  const fel = felProdus(k);
  const cod = codProdus(k);
  return fel && cod ? fel + ":" + cod : "";
}

// Indexul se construiește o dată pe import, nu pe fiecare linie.
function indexeazaProduse(produse) {
  const dupaNume = new Map();
  const dupaSemnatura = new Map();
  const ambigue = new Set();
  const adaugaNume = (text, p) => {
    const k = cheieText(text);
    if (k && !dupaNume.has(k)) dupaNume.set(k, p);
  };
  for (const p of produse) {
    adaugaNume(p.denumire, p);
    for (const al of String(p.aliasuri || "").split(/[\r\n|]+/)) if (al.trim()) adaugaNume(al, p);
  }
  // Semnăturile se calculează DUPĂ nume, și numai din denumirea oficială plus
  // aliasuri: dacă două produse dau aceeași semnătură, semnătura aia nu mai
  // identifică nimic și se scoate din joc.
  for (const p of produse) {
    const texte = [p.denumire, ...String(p.aliasuri || "").split(/[\r\n|]+/)];
    for (const t of texte) {
      const s = semnatura(t);
      if (!s) continue;
      const vechi = dupaSemnatura.get(s);
      if (vechi && Number(vechi.id) !== Number(p.id)) ambigue.add(s);
      else dupaSemnatura.set(s, p);
    }
  }
  for (const s of ambigue) dupaSemnatura.delete(s);
  return { dupaNume, dupaSemnatura, ambigue };
}

function potrivesteProdus(nume, index) {
  const k = cheieText(nume);
  if (!k) return null;
  const exact = index.dupaNume.get(k);
  if (exact) return exact;
  const s = semnatura(nume);
  return (s && index.dupaSemnatura.get(s)) || null;
}

// ---- importul istoricului ---------------------------------------------------
//
// Rulează o singură dată: dacă există deja o zi în bază, nu mai face nimic.
// Nu suprascrie nimic și nu șterge nimic — dacă cineva a pus deja date de
// mână, importul se oprește și le lasă în pace.
async function seed() {
  let fisier;
  try {
    fisier = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "sameday-istoric.json"), "utf8"));
  } catch (e) {
    return { produse: 0, zile: 0, motiv: "fără fișier de istoric" };
  }

  let produseNoi = 0;
  for (const p of fisier.produse || []) {
    const r = await db
      .prepare(
        `INSERT INTO consumabile_produse (cod, denumire, pret, ordine)
         VALUES (?,?,?,?) ON CONFLICT (cod) DO NOTHING`
      )
      .run(p.cod, p.denumire, nr(p.pret), nr(p.ordine));
    produseNoi += nr(r.changes);
  }

  // Cele două nume care diferă între Excel și etichetă. Se pun o singură dată,
  // numai dacă n-are deja aliasuri — ca să nu ștergem ce-a adăugat un om.
  // Verificate pe 419 etichete reale din 07–09.10.2026: cu ele, toate cele 14
  // scrieri de produs care apar pe etichete se recunosc; fără ele, două rămân
  // nerecunoscute și jobul de noapte refuză ziua, corect dar inutil.
  for (const [cod, alias] of [
    ["banda-fragil", "Banda adeziva FRAGIL"],
    ["cutie-mare", "Cutie mare SD1 (460 x 410 x 373)"],
  ]) {
    await db
      .prepare("UPDATE consumabile_produse SET aliasuri = ? WHERE cod = ? AND COALESCE(aliasuri, '') = ''")
      .run(alias, cod)
      .catch(() => null);
  }

  // Costurile se recalculează la FIECARE pornire, nu doar la primul import:
  // o scumpire la furnizor sau o rețetă schimbată trebuie să se vadă singură,
  // că asta a fost cerința — „nu vreau ceva manual, ci automat".
  const costuri = await recalculeazaCosturi().catch((e) => ({ produse: 0, eroare: e.message }));
  if (nr(costuri.produse)) {
    console.log(`[comenzi-zi] costuri din nomenclator: ${nr(costuri.cu_cost)} cu cost, ${nr(costuri.fara_cost)} fara`);
    await umpleCosturiLipsa().catch(() => null);
  }

  const cateZile = nr((await db.prepare("SELECT COUNT(*) AS n FROM consumabile_zile WHERE client = ?").get(CLIENT)).n);
  if (cateZile > 0) return { produse: produseNoi, zile: 0, costuri, motiv: "istoricul era deja importat" };

  const produse = await db.prepare("SELECT id, cod, ordine FROM consumabile_produse ORDER BY ordine").all();
  const dupaCod = new Map(produse.map((p) => [p.cod, p.id]));
  const coduri = (fisier.produse || []).map((p) => p.cod);
  const preturi = fisier.preturi || [];

  let zileNoi = 0;
  for (const z of fisier.zile || []) {
    const ins = await db
      .prepare("INSERT INTO consumabile_zile (client, data, sursa) VALUES (?,?,?) RETURNING id")
      .run(CLIENT, z.d, "import Excel");
    const ziId = Number(ins.lastInsertRowid);
    const pret = preturi[z.p] || [];
    for (let i = 0; i < coduri.length; i++) {
      const cant = nr((z.q || [])[i]);
      if (!cant) continue;
      const produsId = dupaCod.get(coduri[i]);
      if (!produsId) continue;
      await db
        .prepare("INSERT INTO consumabile_linii (zi_id, produs_id, cantitate, pret) VALUES (?,?,?,?)")
        .run(ziId, produsId, cant, nr(pret[i]));
    }
    zileNoi++;
  }
  await umpleCosturiLipsa().catch(() => null);
  console.log(`[comenzi-zi] istoric importat: ${zileNoi} zile, ${produseNoi} produse noi`);
  return { produse: produseNoi, zile: zileNoi, costuri };
}

// ---- costul, luat singur din nomenclator ------------------------------------
//
// Cerința lui Vali, 10.10.2026: „costurile ia-le din ERP per acel produs —
// intrări dacă e marfă și din cost producție dacă e produs de noi. Nu vreau
// ceva manual, ci automat."
//
// Deci costul vine în trei trepte, în ordinea asta:
//
//   1. COSTUL DIN REȚETĂ (`produse.cost_reteta`) — ce facem noi. E suma
//      componentelor pe o bucată, calculată de lib/cost.js la fiecare
//      schimbare de rețetă. Asta e „cost producție".
//   2. ULTIMA INTRARE DE MARFĂ — prețul unitar de pe cea mai recentă mișcare
//      de stoc de tip „intrare" cu preț. Asta e „intrări": o cifră de pe un
//      document real, nu un câmp scris cândva pe produs.
//   3. PREȚUL DE ACHIZIȚIE de pe produs — câmpul static. Nu știe de scumpiri,
//      dar e scris de om și e mai bun decât nimic.
//
// Ce NU folosim aici, deși e treapta 1 în lib/cost.js: `produse.cost_rata`,
// rata reală din contabilitate. Motivul e tehnic, nu de gust — rata e cost
// împărțit la vânzări, deci aplicată pe venit ea dă cost = venit × rată, iar
// marja iese identică la toate produsele, prin construcție. Pe un raport de
// cantități × preț unitar, asta nu e o măsurătoare, e o tautologie. Rata o
// arătăm separat, ca verificare, nu ca sursă.
//
// Dacă nicio treaptă nu dă un cost, costul rămâne NULL. Niciodată zero: un
// zero ar arăta marjă 100% și ar minți mai convingător decât un gol.
//
// PLASA DE SIGURANȚĂ: un cost de peste cinci ori prețul de vânzare nu e marjă
// proastă, e legătură greșită în nomenclator — o rolă de 1.720 lei pusă în
// locul unui plic de 26 de bani. Așa ceva cade la treapta următoare și, dacă
// nu mai e nicio treaptă, rămâne NULL și se vede pe pagină.
const COST_ABERANT = 5;

function costPlauzibil(cost, pret) {
  const c = Number(cost);
  if (!Number.isFinite(c) || c <= 0) return false;
  const p = Number(pret) || 0;
  if (p <= 0) return true; // produs fără preț de vânzare — n-avem cu ce compara
  return c <= COST_ABERANT * p;
}

// Costul SCRIS DE MÂNĂ are întâietate față de cel din nomenclator.
//
// Până pe 11.11.2026 era invers: cum legai un produs, costul lui se lua din
// nomenclator și cel pus de mână dispărea — iar dacă nomenclatorul n-avea un
// cost plauzibil, produsul rămânea FĂRĂ cost și nici nu mai aveai unde să-l
// scrii. De-aia nu s-a legat niciun produs o lună întreagă, iar fără legături
// comanda zilei nu se putea face („niciun produs al zilei nu e legat la
// nomenclator”, 11.11.2026). Acum legătura spune doar CE produs intră pe
// comandă; costul rămâne cel scris de om până când omul golește caseta.
//
// „De mână” = orice cost care nu poartă una din sursele scrise de recalcul.
// Așa intră aici și costurile vechi, salvate înainte ca sursa să fie notată.
const SURSA_AUTOMATA = /^(cost producție|intrare de marfă|preț de achiziție|nomenclatorul n-are|produsul legat nu mai există)/;
const eCostManual = (p) => !!p && p.cost != null && !SURSA_AUTOMATA.test(String(p.cost_sursa || ""));

async function recalculeazaCosturi() {
  const produse = await db
    .prepare("SELECT id, cod, denumire, pret, produs_id, cost, cost_sursa FROM consumabile_produse WHERE produs_id IS NOT NULL")
    .all()
    .catch(() => []);
  if (!produse.length) return { produse: 0, cu_cost: 0, fara_cost: 0, motiv: "niciun produs legat la nomenclator" };

  const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
  let cuCost = 0;
  let faraCost = 0;
  const detalii = [];

  for (const p of produse) {
    if (eCostManual(p)) {
      cuCost++;
      detalii.push({ cod: p.cod, denumire: p.denumire, cost: Number(p.cost), sursa: p.cost_sursa || "scris de mână", manual: true });
      continue;
    }
    const n = await db
      .prepare("SELECT id, denumire, pret_achizitie, cost_reteta, cost_reteta_lipsa, cost_rata FROM produse WHERE id = ?")
      .get(p.produs_id)
      .catch(() => null);

    let cost = null;
    let sursa = null;

    if (n && costPlauzibil(n.cost_reteta, p.pret)) {
      cost = Number(n.cost_reteta);
      sursa = "cost producție (rețeta produsului" + (nr(n.cost_reteta_lipsa) > 0 ? `, ${nr(n.cost_reteta_lipsa)} componente fără cost` : "") + ")";
    }

    if (cost == null && n) {
      const intrare = await db
        .prepare(
          `SELECT pret_unitar, data FROM miscari_stoc
            WHERE produs_id = ? AND tip = 'intrare' AND COALESCE(pret_unitar, 0) > 0
            ORDER BY data DESC, id DESC LIMIT 1`
        )
        .get(p.produs_id)
        .catch(() => null);
      if (intrare && costPlauzibil(intrare.pret_unitar, p.pret)) {
        cost = Number(intrare.pret_unitar);
        sursa = `intrare de marfă din ${dataRo(String(intrare.data || "").slice(0, 10))}`;
      }
    }

    if (cost == null && n && costPlauzibil(n.pret_achizitie, p.pret)) {
      cost = Number(n.pret_achizitie);
      sursa = "preț de achiziție de pe produs";
    }

    if (cost == null) {
      faraCost++;
      sursa = n ? "nomenclatorul n-are niciun cost plauzibil pentru produsul legat" : "produsul legat nu mai există";
    } else cuCost++;

    await db
      .prepare("UPDATE consumabile_produse SET cost = ?, cost_sursa = ?, nota_cost = ?, cost_la = ? WHERE id = ?")
      .run(cost, sursa, sursa, acum, p.id);
    detalii.push({ cod: p.cod, denumire: p.denumire, cost, sursa, rata: n ? n.cost_rata : null });
  }

  return { produse: produse.length, cu_cost: cuCost, fara_cost: faraCost, detalii };
}

// Zilele deja scrise au costul înghețat pe linie. După ce costurile vin din
// nomenclator, liniile care n-au avut cost trebuie să-l primească o dată —
// altfel 182 de zile de istoric rămân cu marja necunoscută pe veci.
//
// Se umplu DOAR liniile cu cost NULL. O linie care are deja un cost înghețat
// rămâne cum e: ăla era costul la data lui, iar scopul întregului modul e să nu
// rescrie trecutul.
async function umpleCosturiLipsa() {
  const r = await db
    .prepare(
      `UPDATE consumabile_linii l SET cost = p.cost
         FROM consumabile_produse p
        WHERE p.id = l.produs_id AND l.cost IS NULL AND p.cost IS NOT NULL`
    )
    .run()
    .catch(() => ({ changes: 0 }));
  const a = await db
    .prepare(
      `UPDATE consumabile_awb_linii l SET cost = p.cost
         FROM consumabile_produse p
        WHERE p.id = l.produs_id AND l.cost IS NULL AND p.cost IS NOT NULL`
    )
    .run()
    .catch(() => ({ changes: 0 }));
  return { linii: nr(r.changes), linii_awb: nr(a.changes) };
}

// ---- importul AWB-urilor ----------------------------------------------------
//
// Intrarea e lista de etichete a unei zile, așa cum ies din PDF-urile venite pe
// mail: { awb, data (de pe etichetă), kg, destinatar, adresa, oras, judet,
// agentie, articole: [{ cantitate, produs }] }.
//
// DATA DE RAPORT NU E DATA DE PE ETICHETĂ. Eticheta tipărită pe 09.10 duce
// comanda zilei de 08.10. Diferența s-a văzut comparând ziua parsată cu rândul
// din Excel: 08.10 nu dădea, 07.10 dădea exact. De-aia scăderea e explicită
// aici, nu ascunsă în parser, și de-aia ambele date se scriu în bază.
//
// REGULA DE REFUZ, convenită înainte de a scrie o linie: dacă MĂCAR UN articol
// nu se recunoaște, ziua nu se scrie. Nici parțial. Un import pe jumătate
// arată ca o zi slabă de vânzări, și nimeni nu se uită după ea.
function ziuaDeRaport(dataEtichetei) {
  const t = Date.parse(String(dataEtichetei).slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(t)) return null;
  return new Date(t - 86400000).toISOString().slice(0, 10);
}

// ULTIMELE TREI CIFRE ALE AWB-ULUI SUNT NUMĂRUL COLETULUI.
//
// Asta e capcana care ar fi umflat tot raportul. O comandă mare pleacă pe mai
// multe colete, fiecare colet are AWB-ul lui — și eticheta fiecăruia repetă
// comanda ÎNTREAGĂ, nu partea din el. NOVATECH PRO a primit într-o zi 60 de
// etichete cu „300 Top hârtie A4" pe fiecare. Comanda e 300 de topuri pe 60 de
// colete, nu 18.000 de topuri.
//
// Numărate pe etichetă, cele trei zile verificate dădeau 384.503 lei în loc de
// 22.417 — de șaptesprezece ori mai mult, și nimeni nu s-ar fi uitat a doua
// oară la un raport care arată bine. Deci se numără o dată pe EXPEDIȚIE:
// AWB-ul fără ultimele trei cifre.
//
// Verificat pe 419 etichete / 197 expediții din 07–09.10.2026: toate AWB-urile
// au 18 caractere, sufixele merg 001..N fără goluri, iar în niciun grup nu
// diferă nici articolele, nici destinatarul. Grupate așa, cele trei zile dau
// exact cifrele din Excel: 22.417,76 / 301,68 / 13.066,44.
//
// Kilogramele, în schimb, SE ADUNĂ: alea sunt pe colet, nu pe comandă.
const CIFRE_COLET = 3;

function cheieExpeditie(awb) {
  const s = String(awb || "").trim();
  return s.length > CIFRE_COLET ? s.slice(0, -CIFRE_COLET) : s;
}

function grupeazaColete(etichete) {
  const grupe = new Map();
  for (const e of etichete || []) {
    const k = cheieExpeditie(e.awb);
    if (!k) continue;
    const g = grupe.get(k);
    if (!g) {
      grupe.set(k, { ...e, awb: k, colete: 1, kg: nr(e.kg), colet_min: String(e.awb).slice(-CIFRE_COLET) });
      continue;
    }
    g.colete += 1;
    g.kg += nr(e.kg);
    // Datele descriptive se iau de pe primul colet care le are. La cele 197 de
    // expediții verificate n-a existat nicio nepotrivire, dar dacă apare una,
    // primul colet decide — nu ultimul, ca rezultatul să nu depindă de ordinea
    // în care au venit fișierele.
    for (const c of ["destinatar", "adresa", "oras", "judet", "agentie", "data"]) if (!g[c] && e[c]) g[c] = e[c];
    if (!g.articole || !g.articole.length) g.articole = e.articole;
  }
  return [...grupe.values()];
}

// O EXPEDIȚIE SE SCRIE O SINGURĂ DATĂ, ÎNTR-O SINGURĂ ZI.
//
// Vali, 20.12.2026: „Pe 18 vs 17 cred că AWB-urile sunt dublate... dacă cineva
// le-a urcat chiar și în altă zi, atunci nu mai lăsa și vino cu mesaj de
// eroare, ceva pop-up." Ziua de 18.12 arăta 58.023,56 lei: cei 11.340,35 ai ei
// plus cei 46.683,21 ai zilei de 17.12, urcați încă o dată pe 18. Până aici
// baza MUTA în tăcere expediția pe ziua nouă (ON CONFLICT ... zi_id), iar ziua
// veche rămânea cu totalul vechi — aceeași marfă, numărată în două zile.
//
// Acum: dacă o expediție (AWB sau comandă aprobată CMD-…) există deja în ALTĂ
// zi, importul se refuză întreg și spune care sunt și unde sunt. Aceeași zi
// urcată din nou rămâne permisă — aia e punere la zi, nu dublare.
async function dejaInAltaZi(chei, zi) {
  const toate = [...new Set((chei || []).map((k) => String(k || "")).filter(Boolean))];
  const gasite = [];
  for (let i = 0; i < toate.length; i += 400) {
    const bucata = toate.slice(i, i + 400);
    const r = await db
      .prepare(
        `SELECT a.awb, z.data AS zi
           FROM consumabile_awb a JOIN consumabile_zile z ON z.id = a.zi_id
          WHERE z.client = ? AND z.data <> ? AND a.awb IN (${bucata.map(() => "?").join(",")})
          ORDER BY z.data, a.awb`
      )
      .all(CLIENT, zi, ...bucata);
    for (const x of r || []) gasite.push({ awb: String(x.awb), zi: String(x.zi).slice(0, 10), zi_noua: zi });
  }
  return gasite;
}

function motivDublate(dublate) {
  const zile = [...new Set(dublate.map((d) => d.zi))].sort().map(dataRo).join(", ");
  return `${dublate.length} ${dublate.length === 1 ? "expediție e deja urcată" : "expediții sunt deja urcate"} în altă zi (${zile}) — nu am scris nimic, ca să nu se numere de două ori`;
}

// Fereastra de eroare, peste pagină. Fără ea refuzul era un rând galben pe care
// îl sari cu ochii; asta trebuie închisă cu mâna.
function popupDublate(dublate) {
  if (!dublate || !dublate.length) return "";
  const randuri = dublate
    .slice(0, 15)
    .map((d) => `<li><code>${esc(d.awb)}</code> — e deja în ziua <strong>${dataRo(d.zi)}</strong>, nu poate intra și în ${dataRo(d.zi_noua)}</li>`)
    .join("");
  return `
    <div id="popup-dublate" role="alertdialog" aria-modal="true" style="position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;z-index:6000;padding:16px">
      <div style="background:#fff;color:#111;border-radius:12px;max-width:520px;width:100%;max-height:85vh;overflow:auto;padding:22px;border-top:6px solid #c0392b;box-shadow:0 20px 60px rgba(0,0,0,.35)">
        <h2 style="margin:0 0 8px;color:#c0392b">Nu am urcat nimic — sunt deja urcate</h2>
        <p style="margin:0 0 10px">${esc(motivDublate(dublate))}.</p>
        <ul style="margin:0 0 10px;padding-left:18px;font-size:13px">${randuri}</ul>
        ${dublate.length > 15 ? `<p style="font-size:13px;margin:0 0 10px">…și încă ${dublate.length - 15}.</p>` : ""}
        <p style="font-size:13px;color:#555;margin:0 0 14px">Verifică fișierul și ziua aleasă. Dacă ziua veche e cea greșită, șterge-o întâi pe aceea.</p>
        <button type="button" class="btn" onclick="document.getElementById('popup-dublate').remove()">Am înțeles</button>
      </div>
    </div>`;
}

async function importaAwb(etichete, opt) {
  const o = opt || {};
  const uscat = !!o.uscat; // dry-run: calculează și raportează, nu scrie nimic
  const produse = await db.prepare("SELECT * FROM consumabile_produse WHERE activ = 1 ORDER BY ordine").all();
  const index = indexeazaProduse(produse);

  const peZiua = new Map();
  const necunoscute = new Map();
  let faraData = 0;

  // Întâi coletele se adună în expediții. Dacă nu se face asta ÎNAINTE de orice
  // altceva, o comandă pe 60 de colete intră de 60 de ori.
  const expeditii = grupeazaColete(etichete);

  for (const e of expeditii) {
    const zi = ziuaDeRaport(e.data);
    if (!zi || !e.awb) { faraData++; continue; }
    if (!peZiua.has(zi)) peZiua.set(zi, []);
    const articole = [];
    for (const a of e.articole || []) {
      const p = potrivesteProdus(a.produs, index);
      if (!p) {
        const k = cheieText(a.produs);
        necunoscute.set(k, { nume: String(a.produs), awb: e.awb, cantitate: nr(a.cantitate) });
        continue;
      }
      articole.push({ produs: p, cantitate: nr(a.cantitate) });
    }
    peZiua.get(zi).push({ ...e, zi, articole });
  }

  const raport = {
    zile: [...peZiua.keys()].sort(),
    etichete: (etichete || []).length,
    awb_uri: [...peZiua.values()].reduce((s, v) => s + v.length, 0),
    colete: [...peZiua.values()].reduce((s, v) => s + v.reduce((t, e) => t + nr(e.colete), 0), 0),
    necunoscute: [...necunoscute.values()],
    fara_data: faraData,
    scris: false,
    detaliu: [],
  };

  if (raport.necunoscute.length) {
    raport.motiv = `${raport.necunoscute.length} articole nerecunoscute — ziua nu se scrie până nu primesc un alias`;
    return raport;
  }
  raport.dublate = [];
  for (const [zi, lista] of peZiua) raport.dublate.push(...(await dejaInAltaZi(lista.map((e) => e.awb), zi)));
  if (raport.dublate.length) {
    raport.motiv = motivDublate(raport.dublate);
    return raport;
  }
  if (uscat) {
    raport.motiv = "probă uscată — n-am scris nimic";
    for (const [zi, lista] of peZiua) raport.detaliu.push(await previzualizeazaZi(zi, lista, produse));
    return raport;
  }

  for (const [zi, lista] of peZiua) raport.detaliu.push(await scrieZiDinAwb(zi, lista, o));
  raport.scris = true;
  // Fiecare zi scrisă își face (sau își pune la zi) comanda — vezi comandaZilei.
  if (!o.faraComanda) {
    raport.comenzi = [];
    for (const zi of raport.zile) raport.comenzi.push(await comandaZilei(zi, o.user || o.userId, "AWB-urile"));
  }
  return raport;
}

// Totalul zilei, calculat din AWB-uri, fără să atingă baza.
async function previzualizeazaZi(zi, lista, produse) {
  const sume = new Map();
  for (const e of lista) for (const a of e.articole) sume.set(a.produs.id, (sume.get(a.produs.id) || 0) + a.cantitate);
  const dupaId = new Map(produse.map((p) => [Number(p.id), p]));
  let venit = 0;
  const linii = [];
  for (const [pid, cant] of sume) {
    const p = dupaId.get(Number(pid));
    const v = cant * nr(p && p.pret);
    venit += v;
    linii.push({ cod: p && p.cod, denumire: p && p.denumire, cantitate: cant, pret: nr(p && p.pret), valoare: v });
  }
  const existenta = await db.prepare("SELECT id, sursa FROM consumabile_zile WHERE client = ? AND data = ?").get(CLIENT, zi).catch(() => null);
  return {
    zi,
    awb_uri: lista.length,
    colete: lista.reduce((s2, e) => s2 + nr(e.colete), 0),
    venit,
    linii: linii.sort((a, b) => b.valoare - a.valoare),
    exista_deja: !!existenta,
    sursa_existenta: existenta ? existenta.sursa : null,
  };
}

async function scrieZiDinAwb(zi, lista, o) {
  const produse = await db.prepare("SELECT * FROM consumabile_produse WHERE activ = 1").all();
  const dupaId = new Map(produse.map((p) => [Number(p.id), p]));

  const sursa = o.sursa || "AWB";
  let ziRand = await db.prepare("SELECT id, sursa FROM consumabile_zile WHERE client = ? AND data = ?").get(CLIENT, zi);
  if (!ziRand) {
    const ins = await db
      .prepare("INSERT INTO consumabile_zile (client, data, sursa, creat_de) VALUES (?,?,?,?) RETURNING id")
      .run(CLIENT, zi, sursa, o.userId || null);
    ziRand = { id: Number(ins.lastInsertRowid), sursa };
  }
  const ziId = Number(ziRand.id);

  // Etichetele AWB sunt ce a plecat efectiv, comenzile aprobate sunt ce s-a
  // cerut. Când vin etichetele unei zile, ele iau locul comenzilor aprobate
  // pentru aceeași zi — altfel aceeași comandă s-ar număra de două ori.
  if (sursa === "AWB") {
    await db.prepare(`DELETE FROM consumabile_awb WHERE zi_id = ? AND awb LIKE '${PREFIX_COMANDA}%'`).run(ziId);
  }

  // Clienții. Adresa, orașul și agenția se completează dacă lipsesc, dar nu se
  // rescriu: un client care s-a mutat o dată n-are nevoie să fie rescris de
  // fiecare AWB, iar prima adresă cunoscută e la fel de bună ca a zecea.
  const clientiAwb = new Map();
  for (const e of lista) {
    const nume = cc.curataNume(e.destinatar);
    const cheie = cc.cheieClient(nume);
    if (!cheie) continue;
    if (!clientiAwb.has(cheie)) clientiAwb.set(cheie, { nume, cheie, trunchiat: cc.esteTrunchiat(e.destinatar) ? 1 : 0, oras: e.oras || null, judet: e.judet || null, adresa: e.adresa || null, agentie: e.agentie || null });
  }
  const idClient = new Map();
  for (const [cheie, c] of clientiAwb) {
    let r = await db.prepare("SELECT id FROM consumabile_clienti WHERE cheie = ?").get(cheie);
    if (!r) {
      const ins = await db
        .prepare(
          `INSERT INTO consumabile_clienti (nume, cheie, oras, judet, adresa, agentie, prima_comanda, ultima_comanda, trunchiat)
           VALUES (?,?,?,?,?,?,?,?,?) RETURNING id`
        )
        .run(c.nume, cheie, c.oras, c.judet, c.adresa, c.agentie, zi, zi, c.trunchiat);
      r = { id: Number(ins.lastInsertRowid) };
    } else {
      await db
        .prepare(
          `UPDATE consumabile_clienti
              SET oras = COALESCE(oras, ?), judet = COALESCE(judet, ?), adresa = COALESCE(adresa, ?),
                  agentie = COALESCE(agentie, ?),
                  prima_comanda = LEAST(COALESCE(prima_comanda, ?), ?),
                  ultima_comanda = GREATEST(COALESCE(ultima_comanda, ?), ?),
                  nume = CASE WHEN trunchiat = 1 AND ? = 0 THEN ? ELSE nume END,
                  trunchiat = CASE WHEN ? = 0 THEN 0 ELSE trunchiat END
            WHERE id = ?`
        )
        .run(c.oras, c.judet, c.adresa, c.agentie, zi, zi, zi, zi, c.trunchiat, c.nume, c.trunchiat, r.id);
    }
    idClient.set(cheie, Number(r.id));
  }

  // AWB-urile și liniile lor.
  let awbNoi = 0;
  for (const e of lista) {
    const cheie = cc.cheieClient(cc.curataNume(e.destinatar));
    const ins = await db
      .prepare(
        `INSERT INTO consumabile_awb (awb, zi_id, client_id, data_awb, kg, colete, agentie, fisier)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT (awb) DO UPDATE SET zi_id = EXCLUDED.zi_id, client_id = EXCLUDED.client_id,
               data_awb = EXCLUDED.data_awb, agentie = EXCLUDED.agentie,
               -- Coletele si kilogramele pot veni in mai multe mailuri. GREATEST,
               -- nu adunare: un reimport al aceluiasi mail n-are voie sa dubleze,
               -- dar un colet venit mai tarziu trebuie sa urce numarul.
               kg = GREATEST(COALESCE(consumabile_awb.kg, 0), EXCLUDED.kg),
               colete = GREATEST(consumabile_awb.colete, EXCLUDED.colete)
         RETURNING id`
      )
      .run(String(e.awb), ziId, idClient.get(cheie) || null, String(e.data).slice(0, 10), nr(e.kg) || null, nr(e.colete) || 1, e.agentie || null, e.fisier || null);
    const awbId = Number(ins.lastInsertRowid);
    awbNoi++;
    for (const a of e.articole) {
      const p = dupaId.get(Number(a.produs.id)) || a.produs;
      await db
        .prepare(
          `INSERT INTO consumabile_awb_linii (awb_id, produs_id, cantitate, pret, cost)
           VALUES (?,?,?,?,?)
           ON CONFLICT (awb_id, produs_id) DO UPDATE SET cantitate = EXCLUDED.cantitate`
        )
        .run(awbId, p.id, a.cantitate, nr(p.pret), p.cost == null ? null : nr(p.cost));
    }
  }

  // Totalul zilei, recalculat din AWB-uri. Aici se rescrie `consumabile_linii`
  // pentru ziua asta: e cifra care trebuie să dea egal cu factura, iar sursa ei
  // de adevăr sunt AWB-urile, nu ce-a fost scris înainte.
  const sume = await db
    .prepare(
      `SELECT l.produs_id, SUM(l.cantitate) AS cantitate
         FROM consumabile_awb_linii l JOIN consumabile_awb a ON a.id = l.awb_id
        WHERE a.zi_id = ? GROUP BY l.produs_id`
    )
    .all(ziId);
  const ids = sume.map((s) => Number(s.produs_id));
  for (const s of sume) {
    const p = dupaId.get(Number(s.produs_id));
    await db
      .prepare(
        `INSERT INTO consumabile_linii (zi_id, produs_id, cantitate, pret, cost)
         VALUES (?,?,?,?,?)
         ON CONFLICT (zi_id, produs_id) DO UPDATE SET cantitate = EXCLUDED.cantitate`
      )
      .run(ziId, s.produs_id, nr(s.cantitate), nr(p && p.pret), p && p.cost != null ? nr(p.cost) : null);
  }
  // Un produs care nu mai apare pe AWB-urile zilei nu mai are ce căuta în total.
  if (ids.length) {
    await db
      .prepare(`DELETE FROM consumabile_linii WHERE zi_id = ? AND produs_id NOT IN (${ids.map(() => "?").join(",")})`)
      .run(ziId, ...ids);
  }
  await db.prepare("UPDATE consumabile_zile SET sursa = ? WHERE id = ?").run(sursa, ziId);

  const t = await totalPerioada(zi, zi);
  return {
    zi,
    awb_uri: awbNoi,
    colete: lista.reduce((s2, e) => s2 + nr(e.colete), 0),
    clienti: idClient.size,
    produse: sume.length,
    venit: nr(t.venit),
  };
}

// ---- importul comenzilor aprobate de Sameday --------------------------------
//
// Sameday trimite pe mail, în ziua aprobării, un Excel cu comenzile de
// consumabile ale clienților lui: un rând pe produs, cu ID-ul comenzii,
// clientul, punctul de ridicare și adresa. E aceeași comandă pe care o vor
// duce mâine etichetele AWB, dar vine cu o zi mai devreme și cu adresa întreagă.
//
// Fiecare comandă se scrie ca o „expediție" cu cheia CMD-<ID>, în aceleași
// tabele ca AWB-urile — așa topul de clienți, fișa clientului și excluderea
// din sugestiile agenților merg la fel, fără cod nou. Când sosesc etichetele
// AWB ale aceleiași zile, ele iau locul comenzilor (vezi scrieZiDinAwb).
//
// Aceeași regulă de refuz ca la AWB: un produs nerecunoscut oprește toată ziua.
const PREFIX_COMANDA = "CMD-";

// Antetul Excelului, normalizat. Coloanele cu „(punct de ridicare)" în coadă se
// caută după început, ca o mică schimbare de formulare să nu rupă importul.
const COL_COMANDA = {
  id: ["id", "idcomanda"],
  produs: ["tipconsumabil", "consumabil", "produs"],
  cantitate: ["cantitate"],
  client: ["client"],
  punct: ["punctderidicare"],
  judet: ["judet"],
  oras: ["localitate", "oras"],
  adresa: ["adresa"],
  status: ["status"],
};
// Statusurile care spun că o comandă NU se mai livrează.
const STATUS_ANULAT = /anulat|respins|refuzat|sters|stearsa/i;

function citesteComenzi(randuri) {
  const iAntet = (randuri || []).findIndex((r) => {
    const n = (r || []).map(normalizeHeader);
    return n.includes("cantitate") && n.some((x) => x.startsWith("tipconsumabil") || x === "produs");
  });
  if (iAntet < 0) throw new Error("nu găsesc antetul (coloanele „Tip Consumabil” și „Cantitate”)");
  const antet = randuri[iAntet].map(normalizeHeader);
  const col = {};
  for (const [k, chei] of Object.entries(COL_COMANDA)) col[k] = antet.findIndex((h) => chei.some((c) => h === c || h.startsWith(c)));
  for (const k of ["id", "produs", "cantitate", "client"]) if (col[k] < 0) throw new Error(`lipsește coloana „${k}”`);

  const comenzi = new Map();
  let anulate = 0;
  for (const r of randuri.slice(iAntet + 1)) {
    const v = (k) => (col[k] >= 0 && r[col[k]] != null ? String(r[col[k]]).trim() : "");
    const id = v("id");
    if (!id || !v("produs")) continue;
    if (STATUS_ANULAT.test(v("status"))) { anulate++; continue; }
    const cant = Number(v("cantitate").replace(",", "."));
    if (!(cant > 0)) continue;
    let c = comenzi.get(id);
    if (!c) {
      c = { awb: PREFIX_COMANDA + id, destinatar: v("client"), punct: v("punct"), judet: v("judet") || null, oras: v("oras") || null, adresa: v("adresa") || null, colete: 1, kg: null, articole: [] };
      comenzi.set(id, c);
    }
    const a = c.articole.find((x) => cheieText(x.produs) === cheieText(v("produs")));
    if (a) a.cantitate += cant;
    else c.articole.push({ produs: v("produs"), cantitate: cant });
  }
  return { comenzi: [...comenzi.values()], anulate };
}

async function importaComenziAprobate(randuri, opt) {
  const o = opt || {};
  const zi = o.zi;
  const { comenzi, anulate } = citesteComenzi(randuri);
  const produse = await db.prepare("SELECT * FROM consumabile_produse WHERE activ = 1 ORDER BY ordine").all();
  const index = indexeazaProduse(produse);

  const necunoscute = new Map();
  const lista = [];
  for (const c of comenzi) {
    const articole = [];
    for (const a of c.articole) {
      const p = potrivesteProdus(a.produs, index);
      if (!p) { necunoscute.set(cheieText(a.produs), { nume: a.produs, awb: c.awb, cantitate: a.cantitate }); continue; }
      articole.push({ produs: p, cantitate: a.cantitate });
    }
    // Punctul de ridicare ține locul agenției de pe etichetă: e locul de unde
    // ridică Sameday, iar în fișa clientului spune la fel de mult.
    lista.push({ ...c, data: zi, agentie: c.punct || null, fisier: o.fisier || null, articole });
  }

  const raport = { zi, comenzi: comenzi.length, anulate, clienti: new Set(comenzi.map((c) => cc.cheieClient(cc.curataNume(c.destinatar)))).size, necunoscute: [...necunoscute.values()], scris: false, detaliu: null };
  if (raport.necunoscute.length) {
    raport.motiv = `${raport.necunoscute.length} produse nerecunoscute — ziua nu se scrie până nu primesc un alias`;
    return raport;
  }
  const ziRand = await db.prepare("SELECT id FROM consumabile_zile WHERE client = ? AND data = ?").get(CLIENT, zi);
  if (ziRand) {
    const reale = await db
      .prepare(`SELECT COUNT(*) AS n FROM consumabile_awb WHERE zi_id = ? AND awb NOT LIKE '${PREFIX_COMANDA}%'`)
      .get(ziRand.id);
    if (nr(reale && reale.n) > 0) {
      raport.motiv = `ziua ${dataRo(zi)} are deja AWB-uri (ce a plecat efectiv) — nu o rescriu cu comenzile aprobate`;
      return raport;
    }
  }
  raport.dublate = await dejaInAltaZi(lista.map((c) => c.awb), zi);
  if (raport.dublate.length) {
    raport.motiv = motivDublate(raport.dublate);
    return raport;
  }
  if (o.uscat) {
    raport.motiv = "probă uscată — n-am scris nimic";
    raport.detaliu = await previzualizeazaZi(zi, lista, produse);
    return raport;
  }
  raport.detaliu = await scrieZiDinAwb(zi, lista, { userId: o.userId, sursa: "comenzi aprobate" });
  raport.scris = true;
  if (!o.faraComanda) raport.comanda = await comandaZilei(zi, o.user || o.userId, "comenzile aprobate");
  return raport;
}

// ---------------------------------------------------------------------------
// COMANDA ZILEI, FĂCUTĂ DE ERP
//
// Cererea lui Vali, 05.11.2026: „După ce se urcă acel raport, generează o
// comandă nouă, cum face Gabi oricum zilnic, cu produsele zilnice" · „Dacă
// urcă și Gabi o zi și tu preiei singur, nu da două comenzi pe aceeași zi."
//
// Ziua din raport devine comanda clientului Sameday (DELIVERY SOLUTIONS S.A.),
// cu produsele legate la nomenclator și prețul înghețat pe linia zilei. O zi
// are o singură comandă: legătura stă pe consumabile_zile.comanda_id, iar
// indexul unic din bază o păzește și când două urcări vin în aceeași secundă.
//
//   • ziua urcată prima dată → comandă nouă, ca a lui Gabi, cu anunțul pe
//     email ca la orice comandă;
//   • ziua urcată din nou (Gabi, apoi jobul de noapte cu AWB-urile, care iau
//     locul comenzilor aprobate) → aceeași comandă, cu liniile puse la zi —
//     dar numai cât timp e „nouă". Una confirmată deja n-o mai rescrie un
//     import: se spune, și atât;
//   • comanda scrisă de mână chiar pentru ziua aia (cum făcea Gabi până pe
//     11.11.2026: scrisă în ziua raportului, cu valoarea zilei) e adoptată, nu
//     dublată, și nu se rescrie — vezi eComandaZilei;
//   • un produs al raportului fără legătură la nomenclator nu poate intra pe
//     o comandă — se spune pe nume, cu valoarea care lipsește.
const PARTENER_SAMEDAY = "DELIVERY SOLUTIONS%";

async function partenerSameday() {
  const setat = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = 'sameday_partener_id'").get().catch(() => null);
  const ales = parseInt(setat && setat.valoare, 10);
  if (ales) {
    const p = await db.prepare("SELECT id, nume, agent_id FROM parteneri WHERE id = ?").get(ales);
    if (p) return p;
  }
  // Dacă sunt mai multe rânduri cu numele ăsta (dubluri din importuri), cel
  // adevărat e cel cu cele mai multe comenzi și facturi.
  return db
    .prepare(
      `SELECT p.id, p.nume, p.agent_id FROM parteneri p
        WHERE p.nume ILIKE ?
        ORDER BY (SELECT COUNT(*) FROM comenzi c WHERE c.partener_id = p.id) DESC,
                 (SELECT COUNT(*) FROM facturi f WHERE f.partener_id = p.id) DESC, p.id
        LIMIT 1`
    )
    .get(PARTENER_SAMEDAY);
}

// Ce trebuie făcut cu comanda unei zile. Fără bază de date, ca să poată fi
// verificat: aici se hotărăște dacă se face o comandă a doua.
//
// o.linii     — liniile zilei: { produs_id (din nomenclator sau null), denumire, cantitate, pret, um }
// o.existenta — comanda deja legată de zi: { id, status, sursa, linii } sau null
function planComandaZi(o) {
  const linii = Array.isArray(o && o.linii) ? o.linii : [];
  const bani = (x) => Math.round(Number(x) * 100) / 100;
  // Două produse ale raportului legate la același produs din nomenclator, la
  // același preț, fac o singură linie pe comandă (cantitățile se adună).
  const deScris = [];
  for (const l of linii) {
    if (!(Number(l.produs_id) > 0 && nr(l.cantitate) > 0)) continue;
    const rand = { produs_id: Number(l.produs_id), denumire: l.denumire || "", cantitate: nr(l.cantitate), pret_unitar: nr(l.pret), um: l.um || null };
    const acelasi = deScris.find((x) => x.produs_id === rand.produs_id && x.pret_unitar === rand.pret_unitar && x.um === rand.um);
    if (acelasi) acelasi.cantitate = Math.round((acelasi.cantitate + rand.cantitate) * 1000) / 1000;
    else deScris.push(rand);
  }
  const nelegate = linii
    .filter((l) => !(Number(l.produs_id) > 0) && nr(l.cantitate) > 0)
    .map((l) => ({ denumire: l.denumire || "", cantitate: nr(l.cantitate), valoare: bani(nr(l.cantitate) * nr(l.pret)) }));
  const e = (o && o.existenta) || null;
  const plan = (actiune, motiv) => ({ actiune, motiv: motiv || "", linii: deScris, nelegate });

  if (e) {
    if (e.status === "anulata") return plan("lasa", "comanda zilei a fost anulată — n-o refac");
    if (e.sursa !== "sameday") return plan("lasa", "comanda zilei a fost scrisă de mână — n-o rescriu");
    if (e.status !== "noua") return plan("lasa", "comanda zilei e deja confirmată — un import n-o mai rescrie");
    if (!deScris.length) return plan("lasa", "ziua nu mai are niciun produs legat la nomenclator — comanda rămâne cum e");
    const cheie = (l) => `${Number(l.produs_id)}|${Math.round(nr(l.cantitate) * 1000)}|${Math.round(nr(l.pret_unitar !== undefined ? l.pret_unitar : l.pret) * 10000)}`;
    const a = (e.linii || []).map(cheie).sort().join(";");
    const b = deScris.map(cheie).sort().join(";");
    if (a === b) return plan("lasa", "comanda zilei e deja la zi");
    return plan("actualizeaza");
  }
  if (!deScris.length) return plan("nimic", "niciun produs al zilei nu e legat la nomenclator");
  return plan("creeaza");
}

// E comanda asta, scrisă de mână, chiar comanda zilei?
//
// Până pe 12.11.2026 ajungea ca o comandă a clientului să aibă livrarea cerută
// în ziua raportului (sau să fie scrisă în ziua aia) ca ERP-ul s-o ia drept
// comanda zilei și să nu mai facă alta. Pe 12.11 ziua a „adoptat” așa comanda
// #40 — o folie stretch scrisă pe 03.11, cu livrare pe 12.11 — și comanda
// zilei n-a mai ieșit deloc, fără ca cineva să fi scris alta: Gabi nu le mai
// scrie de mână din 11.11. Clientul are și alte comenzi, mari, cu termene
// oarecare; data livrării nu spune nimic despre ele.
//
// Comanda zilei scrisă de mână se recunoaște după două lucruri pe care le
// aveau toate ale lui Gabi: e scrisă în ziua raportului (sau a doua zi
// dimineață) și are valoarea zilei — la ban sau aproape (#82: 13.630,65 lei,
// cât ziua de 10.11; #44: 62.527,02, cât ziua de 03.11). Altfel nu e a zilei
// și ERP-ul o face pe a lui: o comandă în plus se vede și se anulează, una
// care lipsește nu se vede până nu pleacă marfa.
const TOLERANTA_ADOPTARE = 0.02;
function eComandaZilei(totalComanda, totalZi) {
  const z = Number(totalZi) || 0;
  const c = Number(totalComanda) || 0;
  if (!(z > 0) || !(c > 0)) return false;
  return Math.abs(c - z) <= Math.max(1, TOLERANTA_ADOPTARE * z);
}

// Comanda zilei: o face, o pune la zi sau spune de ce n-o atinge.
// Nu aruncă niciodată: raportul s-a scris deja, iar o comandă care nu iese nu
// are voie să strice urcarea zilei. Ce n-a mers se întoarce cu motivul.
// opt.nuAdopta — comanda scrisă de mână despre care omul a spus că NU e a
// zilei (butonul „nu e a zilei”): nu se mai ia înapoi, orice valoare ar avea.
async function comandaZilei(zi, userSauId, deUnde, opt) {
  try {
    const nuAdopta = Number(opt && opt.nuAdopta) || 0;
    let user = userSauId && typeof userSauId === "object" ? userSauId : null;
    if (!user && userSauId) user = await db.prepare("SELECT id, nume, email FROM utilizatori WHERE id = ?").get(userSauId).catch(() => null);
    const ziRand = await db.prepare("SELECT id, comanda_id FROM consumabile_zile WHERE client = ? AND data = ?").get(CLIENT, zi);
    if (!ziRand) return { zi, actiune: "nimic", motiv: "ziua nu e în raport" };
    const partener = await partenerSameday();
    if (!partener) return { zi, actiune: "nimic", motiv: "nu găsesc clientul DELIVERY SOLUTIONS S.A. în parteneri" };

    const linii = await db
      .prepare(
        `SELECT l.cantitate, l.pret, cp.produs_id, COALESCE(p.denumire, cp.denumire) AS denumire,
                COALESCE(NULLIF(cp.um, ''), p.unitate_masura) AS um
           FROM consumabile_linii l
           JOIN consumabile_produse cp ON cp.id = l.produs_id
           LEFT JOIN produse p ON p.id = cp.produs_id
          WHERE l.zi_id = ? AND l.cantitate > 0
          ORDER BY cp.ordine, cp.id`
      )
      .all(ziRand.id);

    // Comanda deja legată de zi — sau cea scrisă de mână chiar pentru ziua
    // asta (vezi eComandaZilei), încă nelegată de altă zi: aia se adoptă.
    let existenta = null;
    if (ziRand.comanda_id) {
      existenta = await db.prepare("SELECT id, status, sursa FROM comenzi WHERE id = ?").get(ziRand.comanda_id);
    }
    if (!existenta) {
      // Valoarea zilei: toate rândurile ei, și cele nelegate la nomenclator —
      // comanda scrisă de mână le avea pe toate.
      const totalZi = linii.reduce((t, l) => t + nr(l.cantitate) * nr(l.pret), 0);
      const scrise = await db
        .prepare(
          `SELECT c.id, c.status, c.sursa,
                  (SELECT COALESCE(SUM(cl.cantitate * cl.pret_unitar), 0) FROM comenzi_linii cl WHERE cl.comanda_id = c.id) AS total
             FROM comenzi c
            WHERE c.partener_id = ? AND c.status <> 'anulata' AND COALESCE(c.sursa, '') <> 'sameday'
              AND SUBSTR(COALESCE(c.data, ''), 1, 10) IN (?, ?)
              AND c.id NOT IN (SELECT comanda_id FROM consumabile_zile WHERE comanda_id IS NOT NULL)
            ORDER BY c.id`
        )
        .all(partener.id, zi, ziPlus(zi, 1));
      const deMana = scrise.find((c) => Number(c.id) !== nuAdopta && eComandaZilei(c.total, totalZi));
      if (deMana) {
        const leg = await db
          .prepare("UPDATE consumabile_zile SET comanda_id = ? WHERE id = ? AND comanda_id IS NULL RETURNING id")
          .run(deMana.id, ziRand.id)
          .catch(() => ({ changes: 0 }));
        if (leg.changes) return { zi, actiune: "adoptata", comanda_id: Number(deMana.id), motiv: "există deja comanda scrisă de mână pentru ziua asta — n-am făcut alta" };
      }
    }
    if (existenta) {
      existenta.linii = await db.prepare("SELECT produs_id, cantitate, pret_unitar FROM comenzi_linii WHERE comanda_id = ?").all(existenta.id);
    }

    const plan = planComandaZi({ linii, existenta });
    const rezultat = { zi, actiune: plan.actiune, motiv: plan.motiv, nelegate: plan.nelegate, comanda_id: existenta ? Number(existenta.id) : null };
    const C = require("./comenzi");
    const total = plan.linii.reduce((s, l) => s + l.cantitate * l.pret_unitar, 0);
    const despre = `ziua ${dataRo(zi)} din raportul Sameday (${deUnde || "import"}), ${plan.linii.length} produse, ${total.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei${user && user.nume ? ", urcată de " + user.nume : ""}`;

    if (plan.actiune === "actualizeaza") {
      rezultat.schimbari = await C.inlocuiesteLiniile(existenta.id, plan.linii, user, despre);
      return rezultat;
    }
    if (plan.actiune !== "creeaza") return rezultat;

    // Agentul comenzii: cel de pe ultima comandă a clientului (Gabi, cea care
    // le scria până acum), altfel cel de pe fișa clientului, altfel cine a urcat ziua.
    const ultima = await db
      .prepare("SELECT agent_id, livrare_partiala FROM comenzi WHERE partener_id = ? AND status <> 'anulata' AND agent_id IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get(partener.id)
      .catch(() => null);
    const id = await C.creeazaComandaAutomata(
      {
        partener_id: partener.id,
        numar: "Sameday " + dataRo(zi),
        observatii: `Comanda zilnică de consumabile Sameday pentru ${dataRo(zi)}, făcută de ERP din raportul de comenzi. Dacă ziua se urcă din nou, se pune la zi singură cât timp e „nouă”.`,
        agent_id: (ultima && ultima.agent_id) || partener.agent_id || (user && user.id) || null,
        data_livrare_ceruta: ziuaLivrarii(zi),
        livrare_partiala: (ultima && ultima.livrare_partiala) || "da",
        sursa: "sameday",
        linii: plan.linii,
      },
      user,
      despre
    );
    // Legătura e scrisă abia acum, și doar dacă ziua n-a primit între timp
    // altă comandă. Cine pierde cursa își șterge comanda înainte să anunțe.
    const leg = await db
      .prepare("UPDATE consumabile_zile SET comanda_id = ? WHERE id = ? AND comanda_id IS NULL RETURNING id")
      .run(id, ziRand.id)
      .catch(() => ({ changes: 0 }));
    if (!leg.changes) {
      await C.stergeComandaAutomata(id);
      const castigatoare = await db.prepare("SELECT comanda_id FROM consumabile_zile WHERE id = ?").get(ziRand.id);
      return { zi, actiune: "lasa", motiv: "ziua a primit comanda din altă urcare, în aceeași clipă", comanda_id: castigatoare ? Number(castigatoare.comanda_id) : null, nelegate: plan.nelegate };
    }
    try {
      await C.anuntaComandaNoua(id, user);
    } catch (e) {
      console.error("[comenzi-zi] anunț comandă Sameday:", e.message);
    }
    rezultat.comanda_id = id;
    return rezultat;
  } catch (e) {
    console.error("[comenzi-zi] comanda zilei", zi, e.message);
    return { zi, actiune: "eroare", motiv: String(e.message || e).slice(0, 200) };
  }
}

// Rândul de pe pagina de după urcare: ce s-a întâmplat cu comanda zilei.
function textComandaZi(c) {
  if (!c) return "";
  const link = c.comanda_id ? ` <a href="/comenzi/${c.comanda_id}">comanda #${c.comanda_id} →</a>` : "";
  const spune = {
    creeaza: `Am făcut comanda zilei ${dataRo(c.zi)}.`,
    actualizeaza: `Am pus la zi comanda zilei ${dataRo(c.zi)}${c.schimbari ? ` (${c.schimbari} ${c.schimbari === 1 ? "schimbare" : "schimbări"}, scrise în istoricul ei)` : ""}.`,
    adoptata: `Comanda zilei ${dataRo(c.zi)}: ${c.motiv}.`,
    lasa: `Comanda zilei ${dataRo(c.zi)}: ${c.motiv}.`,
    nimic: `Comanda zilei ${dataRo(c.zi)} nu s-a făcut: ${c.motiv}.`,
    eroare: `Comanda zilei ${dataRo(c.zi)} nu s-a putut face: ${c.motiv}.`,
  }[c.actiune] || "";
  const nelegate = (c.nelegate || []).length
    ? `<br><span style="color:var(--warn)">Nu au intrat pe comandă, fiindcă nu sunt legate la nomenclator: ${c.nelegate
        .map((n) => `${esc(n.denumire)} (${nr(n.cantitate).toLocaleString("ro-RO")} buc, ${money(n.valoare)})`)
        .join(", ")}. Leagă-le din <a href="${CALE}?legare=1">legăturile la nomenclator</a>, apoi apasă „Fă comanda” pe rândul zilei, în raport — fișierul nu mai trebuie urcat a doua oară.</span>`
    : "";
  return `<div class="flash" style="margin:10px 0">${esc(spune)}${link}${nelegate}</div>`;
}

// ---- interogările raportului ------------------------------------------------

async function peProdus(deLa, panaLa) {
  return db
    .prepare(
      `SELECT p.id, p.cod, p.denumire, p.um, p.ordine, p.cost AS cost_curent,
              SUM(l.cantitate) AS cantitate,
              SUM(l.cantitate * l.pret) AS venit,
              SUM(CASE WHEN l.cost IS NULL THEN 0 ELSE l.cantitate * l.cost END) AS cost,
              SUM(CASE WHEN l.cost IS NULL THEN l.cantitate * l.pret ELSE 0 END) AS venit_fara_cost
         FROM consumabile_linii l
         JOIN consumabile_zile z ON z.id = l.zi_id
         JOIN consumabile_produse p ON p.id = l.produs_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ?
        GROUP BY p.id, p.cod, p.denumire, p.um, p.ordine, p.cost
        ORDER BY venit DESC, p.ordine`
    )
    .all(CLIENT, deLa, panaLa);
}

async function peZi(deLa, panaLa) {
  return db
    .prepare(
      `SELECT z.data, z.sursa, z.comanda_id, c.status AS comanda_status, c.sursa AS comanda_sursa,
              (SELECT COALESCE(SUM(cl.cantitate * cl.pret_unitar), 0) FROM comenzi_linii cl WHERE cl.comanda_id = z.comanda_id) AS comanda_total,
              SUM(l.cantitate * l.pret) AS venit,
              SUM(CASE WHEN l.cost IS NULL THEN 0 ELSE l.cantitate * l.cost END) AS cost,
              SUM(CASE WHEN l.cost IS NULL THEN l.cantitate * l.pret ELSE 0 END) AS venit_fara_cost,
              COUNT(*) AS linii
         FROM consumabile_zile z
         JOIN consumabile_linii l ON l.zi_id = z.id
         LEFT JOIN comenzi c ON c.id = z.comanda_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ?
        GROUP BY z.id, z.data, z.sursa, z.comanda_id, c.status, c.sursa
        ORDER BY z.data DESC`
    )
    .all(CLIENT, deLa, panaLa);
}

async function totalPerioada(deLa, panaLa) {
  const r = await db
    .prepare(
      `SELECT COALESCE(SUM(l.cantitate * l.pret), 0) AS venit,
              COALESCE(SUM(CASE WHEN l.cost IS NULL THEN 0 ELSE l.cantitate * l.cost END), 0) AS cost,
              COALESCE(SUM(CASE WHEN l.cost IS NULL THEN l.cantitate * l.pret ELSE 0 END), 0) AS venit_fara_cost,
              COUNT(DISTINCT z.data) AS zile
         FROM consumabile_zile z
         JOIN consumabile_linii l ON l.zi_id = z.id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ?`
    )
    .get(CLIENT, deLa, panaLa);
  return r || { venit: 0, cost: 0, venit_fara_cost: 0, zile: 0 };
}

// ---- clienții de pe AWB -----------------------------------------------------
//
// Toate interogările de aici merg pe `consumabile_awb_linii`, nu pe totalul
// zilei: numai AWB-ul știe CINE a comandat. Dacă o zi a intrat de mână, fără
// AWB-uri, ea apare în totalul lunii dar nu în topul clienților — și pagina
// spune cât venit e în situația asta, ca nimeni să nu creadă că topul acoperă
// tot.

async function topClienti(deLa, panaLa, limita) {
  return db
    .prepare(
      `SELECT c.id, c.nume, c.oras, c.judet, c.agentie, c.trunchiat,
              COUNT(DISTINCT a.id) AS awb_uri,
              -- Coletele vin din subinterogare: pe join s-ar inmulti cu numarul
              -- de produse de pe expeditie.
              COALESCE((SELECT SUM(a3.colete) FROM consumabile_awb a3
                          JOIN consumabile_zile z3 ON z3.id = a3.zi_id
                         WHERE a3.client_id = c.id AND z3.data >= ? AND z3.data <= ?), 0) AS colete,
              SUM(l.cantitate * l.pret) AS venit,
              SUM(CASE WHEN l.cost IS NULL THEN 0 ELSE l.cantitate * l.cost END) AS cost,
              SUM(CASE WHEN l.cost IS NULL THEN l.cantitate * l.pret ELSE 0 END) AS venit_fara_cost,
              SUM(l.cantitate) AS bucati,
              MAX(a.data_awb) AS ultimul_awb,
              -- Kilogramele NU se pot aduna din join: un AWB cu trei produse ar
              -- intra de trei ori. Se iau din subinterogare, pe AWB-uri.
              COALESCE((SELECT SUM(a2.kg) FROM consumabile_awb a2
                          JOIN consumabile_zile z2 ON z2.id = a2.zi_id
                         WHERE a2.client_id = c.id AND z2.data >= ? AND z2.data <= ?), 0) AS kg
         FROM consumabile_awb_linii l
         JOIN consumabile_awb a ON a.id = l.awb_id
         JOIN consumabile_zile z ON z.id = a.zi_id
         JOIN consumabile_clienti c ON c.id = a.client_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ?
        GROUP BY c.id, c.nume, c.oras, c.judet, c.agentie, c.trunchiat
        ORDER BY venit DESC
        LIMIT ${Number(limita) > 0 ? Number(limita) : 20}`
    )
    // Ordinea argumentelor urmează ordinea textuală a semnelor „?": mai întâi
    // subinterogarea de colete, apoi cea de kilograme, apoi clauza WHERE.
    .all(deLa, panaLa, deLa, panaLa, CLIENT, deLa, panaLa)
    .catch(() => []);
}

// Cât din venitul perioadei are AWB în spate — adică pe cât din el putem spune
// cine a comandat.
async function acoperireAwb(deLa, panaLa) {
  const r = await db
    .prepare(
      `SELECT COALESCE(SUM(l.cantitate * l.pret), 0) AS venit_awb,
              COUNT(DISTINCT a.id) AS awb_uri,
              COUNT(DISTINCT a.client_id) AS clienti
         FROM consumabile_awb_linii l
         JOIN consumabile_awb a ON a.id = l.awb_id
         JOIN consumabile_zile z ON z.id = a.zi_id
        WHERE z.client = ? AND z.data >= ? AND z.data <= ?`
    )
    .get(CLIENT, deLa, panaLa)
    .catch(() => null);
  return r || { venit_awb: 0, awb_uri: 0, clienti: 0 };
}

async function produsePerClient(clientId, deLa, panaLa) {
  return db
    .prepare(
      `SELECT p.cod, p.denumire, p.um,
              SUM(l.cantitate) AS cantitate,
              SUM(l.cantitate * l.pret) AS venit,
              SUM(CASE WHEN l.cost IS NULL THEN 0 ELSE l.cantitate * l.cost END) AS cost,
              SUM(CASE WHEN l.cost IS NULL THEN l.cantitate * l.pret ELSE 0 END) AS venit_fara_cost
         FROM consumabile_awb_linii l
         JOIN consumabile_awb a ON a.id = l.awb_id
         JOIN consumabile_zile z ON z.id = a.zi_id
         JOIN consumabile_produse p ON p.id = l.produs_id
        WHERE a.client_id = ? AND z.data >= ? AND z.data <= ?
        GROUP BY p.cod, p.denumire, p.um, p.ordine
        ORDER BY venit DESC`
    )
    .all(clientId, deLa, panaLa)
    .catch(() => []);
}

// Topul produselor pe fiecare client din top — într-o singură interogare, nu
// una pe client. Cu douăzeci de clienți pe pagină, douăzeci de interogări
// separate se simt.
async function produseTopClienti(ids, deLa, panaLa, cateFiecare) {
  if (!ids || !ids.length) return new Map();
  const semne = ids.map(() => "?").join(",");
  const randuri = await db
    .prepare(
      `SELECT a.client_id, p.denumire, p.um,
              SUM(l.cantitate) AS cantitate,
              SUM(l.cantitate * l.pret) AS venit
         FROM consumabile_awb_linii l
         JOIN consumabile_awb a ON a.id = l.awb_id
         JOIN consumabile_zile z ON z.id = a.zi_id
         JOIN consumabile_produse p ON p.id = l.produs_id
        WHERE a.client_id IN (${semne}) AND z.data >= ? AND z.data <= ?
        GROUP BY a.client_id, p.denumire, p.um
        ORDER BY a.client_id, venit DESC`
    )
    .all(...ids, deLa, panaLa)
    .catch(() => []);
  const peClient = new Map();
  for (const r of randuri) {
    const k = Number(r.client_id);
    if (!peClient.has(k)) peClient.set(k, []);
    const lista = peClient.get(k);
    if (lista.length < (Number(cateFiecare) || 3)) lista.push(r);
  }
  return peClient;
}

async function clientulCu(id) {
  return db.prepare("SELECT * FROM consumabile_clienti WHERE id = ?").get(id).catch(() => null);
}

async function awbClient(clientId, limita) {
  return db
    .prepare(
      `SELECT a.awb, a.data_awb, a.kg, a.colete, a.agentie, z.data AS zi,
              COALESCE(SUM(l.cantitate * l.pret), 0) AS venit,
              COUNT(l.id) AS produse
         FROM consumabile_awb a
         JOIN consumabile_zile z ON z.id = a.zi_id
         LEFT JOIN consumabile_awb_linii l ON l.awb_id = a.id
        WHERE a.client_id = ?
        GROUP BY a.awb, a.data_awb, a.kg, a.colete, a.agentie, z.data
        ORDER BY a.data_awb DESC, a.awb
        LIMIT ${Number(limita) > 0 ? Number(limita) : 60}`
    )
    .all(clientId)
    .catch(() => []);
}

// ---- bucăți de pagină -------------------------------------------------------

// ---- perioadele de facturare ------------------------------------------------
// Vali, 29.10.2026: facturăm de două ori pe lună, pe 15 și la sfârșitul lunii;
// dacă ziua aceea cade sâmbătă sau duminică, factura se face vineri.
//
// Sumele zilnice din raport sunt FĂRĂ TVA (confirmat de Vali, 29.10.2026), deci
// suma de facturat e suma simplă a zilelor — nu se împarte nimic la 1,21. TVA-ul
// se adaugă pe factură, peste bază.
//
// Toată aritmetica e pe șiruri „YYYY-MM-DD", prin ziPlus/ultimaZiDinLuna. Nu se
// atinge ceasul: singura funcție care știe ce zi e azi rămâne azi(), care e pe
// ora Bucureștiului. Un Date.now() local aici ar putea cădea cu o zi alături.
function ziuaSaptamanii(zi) {
  return new Date(Date.parse(String(zi).slice(0, 10) + "T00:00:00Z")).getUTCDay();
}

function vineriDacaWeekend(zi) {
  const z = ziuaSaptamanii(zi);
  if (z === 6) return ziPlus(zi, -1); // sâmbătă
  if (z === 0) return ziPlus(zi, -2); // duminică
  return zi;
}

// Marfa unei zile pleacă în următoarea zi lucrătoare: eticheta tipărită pe
// 09.10 duce comanda zilei de 08.10, iar Gabi scria pe comenzile ei tot ziua
// următoare (vinerea — luni). Asta e data cerută pe comanda zilei. Sărbătorile
// legale nu le știe; data se schimbă din comandă.
function ziuaLivrarii(zi) {
  let z = ziPlus(zi, 1);
  while (ziuaSaptamanii(z) === 6 || ziuaSaptamanii(z) === 0) z = ziPlus(z, 1);
  return z;
}

// Cele două perioade ale unei luni, fiecare cu data ei de facturare.
function perioadeFacturare(luna) {
  const ultima = ultimaZiDinLuna(luna);
  return [
    { deLa: `${luna}-01`, panaLa: `${luna}-15`, facturare: vineriDacaWeekend(`${luna}-15`) },
    { deLa: `${luna}-16`, panaLa: ultima, facturare: vineriDacaWeekend(ultima) },
  ];
}

// Perioada de facturare în care cade o zi, și dacă e închisă la data de azi.
// Închisă = azi a trecut de data de facturare. În ziua facturării perioada e
// încă deschisă: factura se face din ce există atunci.
function perioadaFacturarii(zi, aziZi) {
  const luna = String(zi).slice(0, 7);
  const p = perioadeFacturare(luna);
  const sel = Number(String(zi).slice(8, 10)) <= 15 ? p[0] : p[1];
  return { ...sel, luna, inchisa: String(aziZi) > sel.facturare };
}

function cardulLunii(titlu, t) {
  const venit = nr(t.venit);
  const cuCost = venit - nr(t.venit_fara_cost);
  const marja = cuCost - nr(t.cost);
  const pct = procent(marja, cuCost);
  return `<div class="card">
    <div class="label">${esc(titlu)}</div>
    <div class="value">${money(venit)}</div>
    <div style="font-size:12px;color:var(--text-muted);margin-top:4px">
      ${cuCost > 0 ? `marjă ${money(marja)} · ${pct.toFixed(1)}%` : "marjă necunoscută (fără cost)"}
      ${nr(t.zile) ? ` · ${nr(t.zile)} zile` : ""}
    </div>
  </div>`;
}

function tabelProduse(produse, totalMarja) {
  if (!produse.length) return '<p style="color:var(--text-muted)">Nicio comandă în perioada aleasă.</p>';
  const randuri = produse.map((p) => {
    const venit = nr(p.venit);
    const cuCost = venit - nr(p.venit_fara_cost);
    const marja = cuCost - nr(p.cost);
    const areCost = cuCost > 0;
    const sub = areCost && marja < 0;
    return [
      esc(p.denumire) + (sub ? ' <span class="badge rosu">sub cost</span>' : ""),
      nr(p.cantitate).toLocaleString("ro-RO") + " " + esc(p.um || "buc"),
      money(venit),
      areCost ? money(p.cost) : "—",
      areCost ? money(marja) : "—",
      areCost ? procent(marja, cuCost).toFixed(1) + "%" : "—",
      areCost && totalMarja > 0 ? procent(marja, totalMarja).toFixed(1) + "%" : "—",
    ];
  });
  // Rândul de total, cerut de Vali pe 29.10.2026: „sub acest table fa si total
  // pe fiecare coloana".
  //
  // Două lucruri se calculează altfel decât prin însumarea coloanei:
  //
  //   MARJA % se ia DIN TOTALURI, nu ca medie a procentelor de pe rânduri.
  //   Media tratează un produs de 600 lei la fel ca unul de 6.200 și dă alt
  //   număr — pe produsele unei zile obișnuite, diferența e de câteva puncte.
  //
  //   CANTITATEA nu se adună când unitățile diferă: plicuri la bucată plus
  //   folie la rolă dau un număr fără sens. Se adună doar dacă toate rândurile
  //   au aceeași unitate; altfel rândul spune câte produse sunt.
  const venitTot = produse.reduce((x, p) => x + nr(p.venit), 0);
  const cuCostTot = produse.reduce((x, p) => x + (nr(p.venit) - nr(p.venit_fara_cost)), 0);
  const costTot = produse.reduce((x, p) => x + nr(p.cost), 0);
  const marjaTot = cuCostTot - costTot;
  const um = new Set(produse.map((p) => String(p.um || "buc")));
  const cantCelula =
    um.size === 1
      ? produse.reduce((x, p) => x + nr(p.cantitate), 0).toLocaleString("ro-RO") + " " + esc([...um][0])
      : `${produse.length} produse`;

  return table(
    ["Produs", "Cantitate", "Venit", "Cost", "Marjă", "Marjă %", "Din marja perioadei"],
    randuri,
    {
      total: [
        "<strong>Total</strong>",
        `<strong>${cantCelula}</strong>`,
        `<strong>${money(venitTot)}</strong>`,
        cuCostTot > 0 ? `<strong>${money(costTot)}</strong>` : "—",
        cuCostTot > 0 ? `<strong>${money(marjaTot)}</strong>` : "—",
        cuCostTot > 0 ? `<strong>${procent(marjaTot, cuCostTot).toFixed(1)}%</strong>` : "—",
        cuCostTot > 0 ? "<strong>100%</strong>" : "—",
      ],
    }
  );
}

// Venit, cost și marjă pentru o listă de zile — la rândul de total al
// tabelului pe zi și la fiecare lună din tabelul pe luni.
function sumaZile(zile) {
  const t = { venit: 0, cost: 0, venit_fara_cost: 0, linii: 0, zile: zile.length };
  for (const z of zile) {
    t.venit += nr(z.venit);
    t.cost += nr(z.cost);
    t.venit_fara_cost += nr(z.venit_fara_cost);
    t.linii += nr(z.linii);
  }
  return t;
}

// Venit, cost, marjă și marjă % — aceleași patru coloane pe zi, pe total și pe lună.
function coloaneBani(t) {
  const venit = nr(t.venit);
  const cuCost = venit - nr(t.venit_fara_cost);
  const marja = cuCost - nr(t.cost);
  return [
    money(venit),
    cuCost > 0 ? money(t.cost) : "—",
    cuCost > 0 ? money(marja) : "—",
    cuCost > 0 ? procent(marja, cuCost).toFixed(1) + "%" : "—",
  ];
}

// Rândul de facturare dintre zile: suma perioadei, fără TVA.
// O perioadă trecută de data facturării e „De facturat"; una încă deschisă e
// „De facturat la zi", cu ziua până la care s-a numărat scrisă în etichetă —
// altfel nu se vede dacă suma e de ieri sau de azi.
function randFacturare(zileleP, p, opt) {
  const t = sumaZile(zileleP);
  const panaLaReal = zileleP[0].data; // zilele vin descrescător: prima e cea mai nouă
  const et = p.inchisa
    ? `De facturat ${dataRo(p.deLa)} – ${dataRo(p.panaLa)}`
    : `De facturat la zi ${dataRo(p.deLa)} – ${dataRo(panaLaReal)}`;
  const badge = p.inchisa
    ? '<span class="badge">închisă</span>'
    : `<span class="badge rosu">în curs, se facturează ${dataRo(p.facturare)} sau oricând, cu suma la zi</span>`;
  return [
    `<strong>${esc(et)}</strong> ${badge}${opt && opt.stari ? FP.celula(p, opt.stari.get(p.deLa), { poate: opt.poateFace, azi: opt.azi }) : ""}`,
    ...coloaneBani(t).map((c) => `<strong>${c}</strong>`),
    `${t.zile} zile`,
    "",
    "",
  ];
}

// Comanda zilei se mai poate cere doar pentru zilele proaspete. O zi mai veche
// a plecat demult pe comanda scrisă atunci de mână; un buton apăsat din greșeală
// pe ea ar face a doua comandă pentru aceeași marfă.
const ZILE_COMANDA = 7;
const ziDeComanda = (zi, az) => eData(zi) && zi >= ziPlus(az || azi(), -ZILE_COMANDA) && zi <= ziPlus(az || azi(), 1);
// „Nu e a zilei” se poate apăsa doar pe zilele de-abia urcate: azi și ultimele
// trei zile (cât să treacă un weekend). Pe o zi mai veche, comanda pusă greșit
// lângă ea a fost de regulă înlocuită de una scrisă de mână, iar marfa a plecat
// deja; o comandă făcută acum din raport ar dubla-o. Pe 13.11.2026 butonul
// apărea și lângă 06.11 și 09.11, legate cu regula veche de comenzi altor zile.
const ZILE_DESFACERE = 3;
const ziDeDesfacut = (zi, az) => eData(zi) && zi >= ziPlus(az || azi(), -ZILE_DESFACERE) && zi <= ziPlus(az || azi(), 1);
// Azi, pentru butonul comenzii. Testele îl fixează (lucrează pe zile din 2097).
const aziComanda = () => (module.exports.__test && module.exports.__test.azi) || azi();

// Ce comandă are ziua. Fără ea, cine poate urca ziua primește butonul care o
// face — după ce produsele s-au legat la nomenclator nu mai trebuie urcat
// fișierul a doua oară.
function celulaComanda(z, az, opt) {
  if (z.comanda_id) {
    const aErp = z.comanda_sursa === "sameday";
    const fel = aErp ? "făcută de ERP" : "scrisă de mână";
    const legatura = `<a class="comanda-zilei" href="/comenzi/${Number(z.comanda_id)}">#${Number(z.comanda_id)}</a> <span style="font-size:12px;color:var(--text-muted)">${fel}${
      z.comanda_status === "anulata" ? ", anulată" : ""
    }</span>`;
    // Comanda scrisă de mână, luată drept a zilei, poate să nu fie a zilei.
    // Cine poate urca ziua o dezleagă de aici, iar ERP-ul face comanda din
    // raport. Doar pe zilele proaspete, ca la „Fă comanda”.
    // Doar unde comanda chiar nu pare a zilei: altă valoare decât ziua (vezi
    // eComandaZilei). Lângă comanda cu valoarea zilei — cum erau ale lui Gabi —
    // butonul ar fi doar o cale de a face a doua comandă pentru aceeași marfă.
    if (aErp || !(opt && opt.poateFace) || !ziDeDesfacut(z.data, az) || eComandaZilei(z.comanda_total, z.venit)) return legatura;
    return `${legatura}
    <form method="post" action="${CALE}/comanda-zilei/desfa" style="display:inline;margin:0 0 0 6px" onsubmit="return confirm('Comanda #${Number(z.comanda_id)} nu e comanda zilei ${dataRo(z.data)}? O dezleg de zi — comanda rămâne neatinsă — și fac comanda zilei din raport.')">
      <input type="hidden" name="zi" value="${esc(z.data)}"><input type="hidden" name="comanda" value="${Number(z.comanda_id)}">
      <button class="btn secondary nu-e-a-zilei" type="submit" style="padding:2px 8px;font-size:12px">nu e a zilei</button>
    </form>`;
  }
  if (!(opt && opt.poateFace) || !ziDeComanda(z.data, az)) return '<span style="color:var(--text-muted)">—</span>';
  return `<form method="post" action="${CALE}/comanda-zilei" style="margin:0" onsubmit="return confirm('Fac comanda pentru DELIVERY SOLUTIONS pe ziua ${dataRo(z.data)}, cu produsele din raport?')">
    <input type="hidden" name="zi" value="${esc(z.data)}">
    <button class="btn secondary fa-comanda" type="submit" style="padding:2px 10px;font-size:12px">Fă comanda</button>
  </form>`;
}

function tabelZile(zile, eticheta, aziZi, opt) {
  if (!zile.length) return '<p style="color:var(--text-muted)">Nicio zi cu comenzi în perioada aleasă.</p>';
  const t = sumaZile(zile);
  const az = aziZi || azi();

  // Zilele vin descrescător. Subtotalul unei perioade se pune SUB blocul ei,
  // adică imediat după ultima zi (cea mai veche) din perioada respectivă.
  const randuri = [];
  let grup = [];
  for (let i = 0; i < zile.length; i++) {
    const z = zile[i];
    randuri.push([`<strong>${dataRo(z.data)}</strong>`, ...coloaneBani(z), nr(z.linii), esc(z.sursa || ""), celulaComanda(z, az, opt)]);
    grup.push(z);
    const p = perioadaFacturarii(z.data, az);
    const urm = zile[i + 1];
    const altaPerioada = !urm || perioadaFacturarii(urm.data, az).deLa !== p.deLa;
    if (altaPerioada) {
      randuri.push(randFacturare(grup, p, Object.assign({ azi: az }, opt)));
      grup = [];
    }
  }

  return table(
    ["Ziua", "Venit", "Cost", "Marjă", "Marjă %", "Produse", "Sursa", "Comanda zilei"],
    randuri,
    {
      total: [
        `<strong>Total${eticheta ? " " + esc(eticheta) : ""}</strong>`,
        ...coloaneBani(t).map((c) => `<strong>${c}</strong>`),
        `${t.zile} zile`,
        "",
        "",
      ],
    }
  );
}

// Tabelul pe luni: o linie pe lună, cu totalul ei; săgeata deschide zilele
// lunii, cu totalul lunii dedesubt. <details> face deschiderea fără JavaScript.
function tabelLuni(zile) {
  if (!zile.length) return "";
  const peLuna = new Map();
  for (const z of zile) {
    const l = String(z.data).slice(0, 7);
    if (!peLuna.has(l)) peLuna.set(l, []);
    peLuna.get(l).push(z);
  }
  const luni = [...peLuna.keys()].sort().reverse();
  const grila = "display:grid;grid-template-columns:minmax(150px,1.4fr) repeat(4,minmax(90px,1fr)) minmax(60px,.6fr);gap:8px;align-items:center";
  const rand = (eticheta, t, extra) =>
    `<div style="${grila}${extra || ""}"><span>${eticheta}</span>${coloaneBani(t)
      .map((c) => `<span style="text-align:right">${c}</span>`)
      .join("")}<span style="text-align:right">${t.zile}</span></div>`;
  const total = sumaZile(zile);
  return `<style>
    .luni-zi details > summary { list-style: none; cursor: pointer; padding: 8px 6px; border-bottom: 1px solid var(--border, #e5e5e5); }
    .luni-zi details > summary::-webkit-details-marker { display: none; }
    .luni-zi .sageata { display: inline-block; width: 1em; font-size: 11px; transition: transform .15s; }
    .luni-zi details[open] .sageata { transform: rotate(90deg); }
    .luni-zi details > div { padding: 6px 0 14px 18px; }
  </style>
  <div class="luni-zi" style="overflow-x:auto">
    <div style="${grila};padding:6px;font-size:12px;color:var(--text-muted)">
      <span>Luna</span>${["Venit", "Cost", "Marjă", "Marjă %", "Zile"].map((h) => `<span style="text-align:right">${h}</span>`).join("")}
    </div>
    ${luni
      .map((l) => {
        const zl = peLuna.get(l);
        return `<details>
          <summary>${rand(`<span class="sageata">▸</span> <strong>${esc(etichetaLuna(l))}</strong>`, sumaZile(zl))}</summary>
          <div>${tabelZile(zl, etichetaLuna(l))}</div>
        </details>`;
      })
      .join("")}
    ${rand("<strong>Total general</strong>", total, ";padding:10px 6px;font-weight:600")}
  </div>`;
}

function formularZi(produse, zi, cantitati) {
  const campuri = produse
    .map(
      (p) => `<label style="flex:1 1 170px;min-width:150px">
        <span style="display:block;font-size:12px;color:var(--text-muted);line-height:1.25;min-height:30px">${esc(p.denumire)}</span>
        <input name="c_${p.id}" type="number" step="any" min="0" value="${cantitati[p.id] != null ? cantitati[p.id] : ""}" placeholder="0">
      </label>`
    )
    .join("");
  return `<form method="post" action="${CALE}/zi" class="form">
    <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px">
      <label style="flex:0 1 190px">Ziua <input name="data" type="date" value="${esc(zi)}" required></label>
      <button class="btn" type="submit">Salvează ziua</button>
      <span style="font-size:12px;color:var(--text-muted)">Prețul se ia din lista de mai jos și rămâne înghețat pe liniile zilei.</span>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">${campuri}</div>
  </form>`;
}

// Cine schimbă ce, în „Prețuri, aliasuri și costuri manuale": oricine are
// raportul Sameday — prețul de vânzare, costul scris de mână, nota lui și
// aliasurile.
//   Vali, 09.11.2026: „nu salvează costurile noi la anumite produse" — Gabi
//   (Achiziții, cu raportul Sameday) a completat costurile la cutii și la
//   plicurile antișoc, iar salvarea era doar a administratorului și se
//   întorcea pe pagină fără niciun cuvânt. Apoi, întrebat de prețuri: „da, să
//   poată schimba, după regula de acum: se modifică doar de la ziua salvării
//   înainte." Regula de acum: zilele deja scrise își păstrează prețul și
//   costul înghețate pe rânduri (vezi POST /costuri).
//   Legarea la nomenclator rămâne a administratorului (POST /legare).
function formularCosturi(produse) {
  const randuri = produse.map((p) => {
    const legat = !!p.produs_id;
    return [
      esc(p.denumire),
      `<input name="p_${p.id}" type="number" step="any" min="0" value="${nr(p.pret) || ""}" style="width:110px">`,
      `<input name="k_${p.id}" type="number" step="any" min="0" value="${p.cost == null ? "" : nr(p.cost)}" style="width:110px" placeholder="necunoscut">`,
      legat
        ? `<span class="sursa-cost" style="font-size:12px;color:var(--text-muted)">${
            eCostManual(p)
              ? esc(p.cost_sursa || "scris de mână") + " — rămâne al tău; golește caseta ca să revină costul din nomenclator"
              : "automat, din nomenclator: " + esc(p.cost_sursa || "încă necalculat") + " — scrie alt cost dacă nu e cel bun"
          }</span>`
        : `<input name="n_${p.id}" value="${esc(p.nota_cost || "")}" placeholder="de unde vine costul" style="width:100%">`,
      `<input name="a_${p.id}" value="${esc(p.aliasuri || "")}" placeholder="alt nume de pe etichetă" style="width:100%">`,
    ];
  });
  return `<form method="post" action="${CALE}/costuri" class="form">
    ${table(["Produs", "Preț vânzare (lei)", "Cost (lei)", "De unde vine costul", "Alias pe eticheta AWB"], randuri)}
    <p style="font-size:12px;color:var(--text-muted);margin:8px 0 0">
      La produsele legate la nomenclator costul se ia singur, din rețetă sau din ultima intrare de marfă.
      Dacă scrii tu un cost, rămâne al tău și are întâietate — până golești caseta, când revine cel din nomenclator.
    </p>
    <button class="btn" type="submit" style="margin-top:10px">Salvează prețurile, costurile manuale și aliasurile</button>
  </form>`;
}

// Un număr scris de om: „2,5", „2.5", „ 2 ". Gol → null; altceva → NaN.
function numarScris(v) {
  const s = String(v == null ? "" : v).trim();
  if (s === "") return null;
  return Number(s.replace(",", "."));
}

const egaleBani = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(Number(a) - Number(b)) < 1e-9);
const textBani = (v) => (v == null ? "gol" : Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 4 }) + " lei");

// ---- legarea la nomenclator -------------------------------------------------
//
// Costul vine automat, dar LEGĂTURA se face o dată, cu ochii. Motivul se vede
// în nomenclator: pentru plicul AWB C5 există „Plicuri autoadezive AWB C5",
// „Plicuri autoadezive AWB C5 CM" și „PLIC AWB C5 235X175", iar pentru banda
// transparentă există și „SOLVENT MARO" și „SOLVENT TR". O potrivire pe
// asemănare de nume ar alege una la întâmplare, iar costul greșit nu dă eroare
// — dă o marjă liniștită și falsă. Deci: sugestii ordonate, alegerea omului,
// apoi costul curge singur la fiecare recalcul.

function scorPotrivire(cheieConsumabil, cheieNomenclator) {
  const a = cheieConsumabil.split(" ").filter((t) => t.length > 1);
  const b = new Set(cheieNomenclator.split(" ").filter((t) => t.length > 1));
  if (!a.length || !b.size) return 0;
  let comune = 0;
  for (const t of a) if (b.has(t)) comune++;
  // Jaccard, ca un nume stufos din nomenclator („PLICURI AUTOADEZIVE AWB C5 CM
  // 235X175 ALB") să nu bată unul exact doar fiindcă are mai multe cuvinte.
  const uniune = new Set([...a, ...b]).size;
  let s = comune / uniune;
  // Codul distinctiv valorează mai mult decât un cuvânt oarecare.
  const cod = codProdus(cheieConsumabil);
  if (cod && cheieNomenclator.replace(/\s+/g, "").includes(cod)) s += 0.35;
  const fel = felProdus(cheieConsumabil);
  if (fel && felProdus(cheieNomenclator) === fel) s += 0.15;
  return s;
}

async function sugestiiLegare(consumabile) {
  const nomenclator = await db
    .prepare(
      `SELECT id, COALESCE(NULLIF(TRIM(cod), ''), NULLIF(TRIM(cod_generat), '')) AS cod, denumire, unitate_masura, pret_achizitie, cost_reteta, cost_rata,
              cod_familie_id, COALESCE(cod_vechi_exceptat, 0) AS cod_vechi_exceptat
         FROM produse WHERE COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL ORDER BY denumire`
    )
    .all()
    .catch(() => []);
  // Vali, 26.11.2026: „Când imporți comenzi Sameday corelează produsele din
  // comandă doar cu produse cu coduri noi din ERP." Se propun și se pot alege
  // doar produsele cu cod nou (din configurator sau trecute „E bun așa" —
  // lib/cod-vechi.js). `nomenclator` rămâne întreg doar ca să putem spune pe
  // nume produsul legat ACUM, când acela e unul cu cod vechi.
  const noi = nomenclator.filter(eCodNou);
  const pregatit = noi.map((p) => ({ ...p, k: cheieText(p.denumire) }));
  const sugestii = new Map();
  for (const c of consumabile) {
    const k = cheieText(c.denumire);
    sugestii.set(
      Number(c.id),
      pregatit
        .map((p) => ({ p, s: scorPotrivire(k, p.k) }))
        .filter((x) => x.s > 0.12)
        .sort((x, y) => y.s - x.s)
        .slice(0, 8)
    );
  }
  return { nomenclator, noi, sugestii };
}

// Produs cu cod nou: făcut din configurator sau trecut de om ca „E bun așa".
const eCodNou = (p) => require("../lib/cod-vechi").eBun(p);
const ETICHETA_COD_VECHI = "COD VECHI — alege produsul cu cod nou";

const CALE_CONFIG = "/configurari/produse-sameday";
// Cât e acum în depozit din fiecare produs (paleți neieșiți, fără marfa neconformă); paletul mixt se numără pe rândurile lui.
async function stocPeProdus() {
  const r = await db
    .prepare(
      `SELECT pid, SUM(c) AS cantitate FROM (
         SELECT l.produs_id AS pid, l.cantitate AS c FROM ct_palet_linii l JOIN ct_paleti p ON p.id = l.palet_id
          WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0
         UNION ALL
         SELECT p.produs_id, p.cantitate FROM ct_paleti p
          WHERE p.data_iesire IS NULL AND COALESCE(p.neconform, 0) = 0 AND NOT EXISTS (SELECT 1 FROM ct_palet_linii l WHERE l.palet_id = p.id)
       ) x WHERE pid IS NOT NULL GROUP BY pid`
    )
    .all()
    .catch((e) => { console.error("[comenzi-zi] stocul pe produs:", e.message); return []; });
  return new Map(r.map((x) => [Number(x.pid), nr(x.cantitate)]));
}

function formularLegare(consumabile, date) {
  const dupaId = new Map((date.nomenclator || []).map((p) => [Number(p.id), p]));
  const numeProdus = (p) => `${esc(p.denumire)}${p.cod ? ` [${esc(p.cod)}]` : ""}`;
  const randuri = consumabile.map((c) => {
    const sug = date.sugestii.get(Number(c.id)) || [];
    // Produsul legat se spune pe nume și când nu e între cele opt sugestii —
    // până pe 11.11.2026 apărea doar ca „#3449”, de neverificat cu ochii.
    const legat = c.produs_id ? dupaId.get(Number(c.produs_id)) : null;
    const legatNesugerat =
      c.produs_id && !sug.some((x) => Number(x.p.id) === Number(c.produs_id))
        ? `<option value="${c.produs_id}" selected>${
            legat ? numeProdus(legat) + " — legat acum" + (eCodNou(legat) ? "" : " · " + ETICHETA_COD_VECHI) : `produsul #${Number(c.produs_id)}, legat acum — nu mai e activ în nomenclator`
          }</option>`
        : "";
    // Starea legăturii, la vedere: cod nou, cod vechi (de mutat) sau nelegat.
    const stareCod = !c.produs_id
      ? '<span class="badge" data-legatura="nelegat">nelegat</span>'
      : legat && eCodNou(legat)
        ? '<span class="badge verde" data-legatura="nou">cod nou</span>'
        : '<span class="badge rosu" data-legatura="vechi">cod vechi — de mutat pe codul nou</span>';
    const opt = sug
      .map(
        (x) =>
          `<option value="${x.p.id}"${Number(c.produs_id) === Number(x.p.id) ? " selected" : ""}>${esc(x.p.denumire)}${
            x.p.cod ? ` [${esc(x.p.cod)}]` : ""
          } — ${
            nr(x.p.cost_reteta) > 0
              ? "rețetă " + pretLei(x.p.cost_reteta)
              : nr(x.p.pret_achizitie) > 0
                ? "achiziție " + pretLei(x.p.pret_achizitie)
                : "fără cost"
          }</option>`
      )
      .join("");
    return [
      esc(c.denumire),
      pretLei(c.pret),
      `<select name="l_${c.id}" style="max-width:420px"><option value="">— nelegat —</option>${legatNesugerat}${opt}</select>
       <input name="alt_${c.id}" list="lista-nomenclator" autocomplete="off" placeholder="alt produs cu cod nou: scrie numele sau codul și alege-l" style="display:block;width:100%;max-width:420px;margin-top:4px;font-size:12px">
       <div style="margin-top:4px">${stareCod}</div>`,
      // Un cost mai mare decât prețul de vânzare trece de plasa de 5× dar e
      // aproape sigur o legătură greșită: plicul AWB C5 se vinde la 9 bani, iar
      // un cost de 19 bani ar da marjă negativă fără să pară o eroare. Se vede.
      c.cost == null
        ? '<span style="color:var(--text-muted)">—</span>'
        : pretLei(c.cost) + (nr(c.cost) > nr(c.pret) ? ' <span class="badge rosu">peste preț</span>' : ""),
      `<span style="font-size:12px;color:var(--text-muted)">${esc(c.cost_sursa || "")}</span>`,
    ];
  });
  const peVechi = consumabile.filter((c) => c.produs_id && !(dupaId.get(Number(c.produs_id)) && eCodNou(dupaId.get(Number(c.produs_id))))).length;
  return `<form method="post" action="${CALE}/legare" class="form">
    ${
      peVechi
        ? `<div class="flash flash-rosu" role="alert" data-legaturi-vechi>${peVechi === 1 ? "Un produs din comandă e legat" : peVechi + " produse din comandă sunt legate"} de un cod vechi din nomenclator. Comanda zilei se face în continuare cu el, dar mută legătura pe produsul cu cod nou: alege-l din listă și apasă „Leagă”.</div>`
        : ""
    }
    <datalist id="lista-nomenclator">${(date.noi || date.nomenclator || []).map((p) => `<option value="#${Number(p.id)} · ${numeProdus(p)}">`).join("")}</datalist>
    ${table(["Produs din comandă", "Preț vânzare", "Produsul din nomenclator", "Cost rezultat", "Temei"], randuri)}
    <div style="display:flex;gap:10px;align-items:center;margin-top:10px;flex-wrap:wrap">
      <button class="btn" type="submit">Leagă și recalculează costurile</button>
      <label style="font-size:13px;display:flex;gap:6px;align-items:center">
        <input type="checkbox" name="umple" value="1" checked> umple și zilele vechi care n-au cost
      </label>
    </div>
    <p style="font-size:12px;color:var(--text-muted);margin-top:8px">
      Se pot alege doar produse cu <strong>cod nou</strong> (făcute din configurator sau trecute „E bun așa” în
      <a href="/configurari/unificare-coduri">Unificare coduri</a>). Lista arată întâi produsele care seamănă la nume.
      Dacă cel potrivit nu e între ele, scrie-i numele sau codul în caseta de dedesubt și alege-l din lista care
      apare — caseta are întâietate față de listă. Dacă produsul cu cod nou nu există încă, fă-l din Unificare coduri
      („Fă codul nou…”); dacă marfa stă încă pe codul vechi, unifică-l acolo, ca stocul să treacă pe codul nou.
    </p>
  </form>`;
}

// ---- clienții în pagină -----------------------------------------------------

function tabelTopClienti(clienti, produse, venitPerioada) {
  if (!clienti.length)
    return `<p style="color:var(--text-muted)">Nicio zi cu AWB-uri în perioada asta. Topul clienților se face din etichetele AWB — zilele introduse de mână intră în totaluri, dar nu spun cine a comandat.</p>`;
  const randuri = clienti.map((c) => {
    const venit = nr(c.venit);
    const cuCost = venit - nr(c.venit_fara_cost);
    const marja = cuCost - nr(c.cost);
    const top = (produse.get(Number(c.id)) || [])
      .map((p) => `${esc(p.denumire)} <span style="color:var(--text-muted)">${nr(p.cantitate).toLocaleString("ro-RO")} ${esc(p.um || "buc")}</span>`)
      .join("<br>");
    return [
      `<a href="${CALE}/client/${c.id}">${esc(c.nume)}</a>${
        nr(c.trunchiat) ? ' <span class="badge galben" title="numele e tăiat de lățimea etichetei AWB">nume tăiat</span>' : ""
      }`,
      esc([c.oras, c.judet].filter(Boolean).join(", ") || "—"),
      nr(c.awb_uri).toLocaleString("ro-RO"),
      nr(c.colete).toLocaleString("ro-RO"),
      nr(c.kg) ? nr(c.kg).toLocaleString("ro-RO", { maximumFractionDigits: 1 }) + " kg" : "—",
      money(venit),
      venitPerioada > 0 ? procent(venit, venitPerioada).toFixed(1) + "%" : "—",
      cuCost > 0 ? money(marja) : "—",
      top || "—",
    ];
  });
  return table(["Client (al Sameday)", "Oraș", "Expediții", "Colete", "Greutate", "Venit", "Din perioadă", "Marjă", "Ce cumpără"], randuri);
}

// Avertismentul care stă deasupra topului. Nu e decor: lista de mai jos arată
// exact ca o listă de prospecți, și fără rândul ăsta cineva o va folosi așa.
const AVERTISMENT_CLIENTI = `<div class="flash" style="background:#eef2fb;border-color:#c8d4ee;color:var(--text)">
  <strong>Firmele de mai jos sunt clienții Sameday, nu ai noștri.</strong>
  Primesc de la noi prin curier, pe AWB-urile lui. Nu intră în sugestiile agenților și nu li se ofertează
  consumabilele pe care le cumpără prin Sameday — decizia e din 10.10.2026. Dacă un agent încearcă să
  introducă una din ele ca lead, ERP-ul îi spune de ce nu merge.
</div>`;

// Filtrul de perioadă: azi, ieri, o lună sau un interval ales de mână.
// Raportul are două, independente: unul sus (totaluri, produse, zile) și unul
// la top clienți, cu parametrii prefixați „c". Fiecare filtru păstrează în
// linkuri și formulare ce e ales la celălalt, ca să nu-l reseteze.
function filtruPerioada(per, luni, opt) {
  const o = opt || {};
  const x = o.pre || "";
  const alte = String(o.pastreaza || "");
  const ancora = o.ancora ? `#${o.ancora}` : "";
  const cu = (qs) => [alte, qs].filter(Boolean).join("&");
  const ascunse = alte
    .split("&")
    .filter(Boolean)
    .map((kv) => {
      const [k, v] = kv.split("=");
      return `<input type="hidden" name="${esc(k)}" value="${esc(decodeURIComponent(v || ""))}">`;
    })
    .join("");
  const buton = (fel, text) =>
    `<a class="btn${per.fel === fel ? "" : " secondary"}" href="${CALE}?${cu(`${x}perioada=${fel}`)}${ancora}">${text}</a>`;
  return `<div class="filtre" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px">
    ${buton("azi", "Azi")}
    ${buton("ieri", "Ieri")}
    <form method="get" action="${CALE}${ancora}" style="display:flex;gap:6px;align-items:flex-end">
      ${ascunse}
      <label>Luna
        <select name="${x}luna" onchange="this.form.submit()">
          ${per.fel === "luna" ? "" : '<option value="" selected>—</option>'}
          ${luni.map((l) => `<option value="${l}"${per.fel === "luna" && l === per.luna ? " selected" : ""}>${etichetaLuna(l)}</option>`).join("")}
        </select>
      </label>
    </form>
    <form method="get" action="${CALE}${ancora}" style="display:flex;gap:6px;align-items:flex-end;flex-wrap:wrap">
      ${ascunse}
      <input type="hidden" name="${x}perioada" value="custom">
      <label>De la<input type="date" name="${x}de" value="${per.fel === "custom" ? esc(per.deLa) : ""}" required></label>
      <label>Până la<input type="date" name="${x}pana" value="${per.fel === "custom" ? esc(per.panaLa) : ""}" required></label>
      <button class="btn${per.fel === "custom" ? "" : " secondary"}" type="submit">Aplică</button>
    </form>
  </div>`;
}

// ---- rutele -----------------------------------------------------------------

function register(router) {
  // ---- Facturarea perioadei (lib/facturare-perioada.js; Vali, 15.12.2026) ----
  // Raportul de consum, emailul cu raportul atașat și factura ciornă.
  const perioadaCeruta = (ctx) => {
    const zi = String((ctx.query && ctx.query.de_la) || (ctx.body && ctx.body.de_la) || "").slice(0, 10);
    if (!eData(zi)) return null;
    const az = aziComanda();
    const p = perioadaFacturarii(zi, az);
    return FP.seFactureaza(p, az) ? p : null;
  };
  const inapoiLaRaport = (ctx, mesaj) => redirect(ctx.res, CALE + (mesaj ? `?mesaj=${encodeURIComponent(mesaj)}` : ""));
  const paginaPerioadei = (p, extra) => `${CALE}/facturare?de_la=${p.deLa}${extra || ""}`;

  router.get(`${CALE}/facturare`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const p = perioadaCeruta(ctx);
    if (!p) return inapoiLaRaport(ctx, "Perioada asta nu se facturează de aici: n-a început încă sau e dinainte de decembrie 2026.");
    const r = await FP.raport(p.deLa, p.panaLa);
    let st = await FP.stare(p.deLa);
    if (st) st = await FP.cautaRaspuns(st);
    const f = st ? await FP.facturaPerioadei(st) : null;
    const rest = await FP.restDeFacturat(p.deLa, p.panaLa);
    const q = ctx.query || {};
    const per = `${dataRo(r.deLa)} – ${dataRo(r.panaLaReal || r.panaLa)}`;
    const pasi = [
      `<li data-pas-raport><strong>Raportul de consum</strong> — mai jos, socotit la zi (${esc(per)}). <a href="${CALE}/facturare/raport.xlsx?de_la=${p.deLa}" data-descarca-raport>Descarcă Excel</a>${st && st.raport_drive ? ` · <a href="${esc(st.raport_drive)}" target="_blank" rel="noopener">în Drive</a>` : ""}</li>`,
      `<li data-pas-email><strong>Verificarea clientului</strong> — ${
        st && st.email_la
          ? `trimis pe ${esc(dataRo(st.email_la))} ${esc(String(st.email_la).slice(11, 16))} la ${esc(st.email_catre || "")}${nr(st.raport_total) ? `, cu totalul ${FP.lei(st.raport_total)} lei` : ""}. ${
              st.raspuns_la
                ? `<span data-raspuns style="color:var(--ok, #2e7d32)"><strong>A răspuns ${esc(st.raspuns_de || "")}</strong> pe ${esc(dataRo(st.raspuns_la))}: „${esc(st.raspuns_text || "")}”</span>`
                : `<span data-fara-raspuns style="color:var(--warn)">Încă n-am văzut un răspuns în corespondența adusă în ERP.</span>`
            } <a href="${CALE}/facturare/email?de_la=${p.deLa}">Trimite din nou</a>`
          : `raportul nu a fost trimis încă. <a class="btn small secondary" href="${CALE}/facturare/email?de_la=${p.deLa}" data-trimite-raport>Trimite pe email</a>`
      }</li>`,
      `<li data-pas-factura id="factura"><strong>Factura</strong> — ${
        f
          ? `<a href="/facturi/${f.id}">${esc(FP.numeFactura(f))}</a>${f.status === "ciorna" ? " e ciornă: se poate modifica și așteaptă validarea." : " e emisă."}`
          : "nu e făcută încă."
      }</li>`,
    ];
    const cuGrija = [];
    if (r.faraComanda.length) cuGrija.push(`Zile fără comanda zilei (marfa lor intră pe factură, ca în raport, dar n-au comandă în ERP): ${r.faraComanda.map((z) => dataRo(z.data)).join(", ")}.`);
    if (rest.facturat > 0.005 && rest.total > 0.005) cuGrija.push(`Din raportul de ${FP.lei(r.total)} lei s-au facturat ${FP.lei(rest.facturat)} lei. Mai sunt de facturat ${FP.lei(rest.total)} lei.`);
    const fărăCod = FP.nelegate(r);
    if (fărăCod.length) cuGrija.push(`Fără legătură la nomenclator: ${fărăCod.join(", ")}. Factura nu pleacă în SmartBill fără codul produsului — leagă-le din „Comenzi la zi” (legarea la nomenclator), apoi trimite factura.`);
    if (rest.nepotrivit > 0.005) cuGrija.push(`Pe factura deja făcută sunt ${FP.lei(rest.nepotrivit)} lei care nu se regăsesc în raport (alt produs sau alt preț). Verifică factura veche înainte de a o valida pe cea nouă.`);
    if (st && st.email_la && nr(st.raport_total) && Math.abs(nr(st.raport_total) - r.total) > 0.005) cuGrija.push(`Raportul trimis avea totalul ${FP.lei(st.raport_total)} lei; acum e ${FP.lei(r.total)} lei (s-au urcat sau s-au schimbat zile de atunci). Trimite-l din nou înainte de factură.`);
    const butonFactura =
      (!f || f.status === "ciorna") && (rest.total > 0.005 || f)
        ? `<form method="post" action="${CALE}/facturare/factura" class="inline-form" data-genereaza-factura
               onsubmit="return confirm('${
                 f ? "Refac ciorna cu ce e la zi? Modificările făcute de mână pe ea se pierd." : !p.inchisa ? "Perioada nu s-a încheiat. Fac factura ciornă cu ce e în raport până azi? Ce se mai adună intră pe factura următoare." : st && st.raspuns_la ? "Generez factura ciornă a perioadei?" : "Nu am văzut încă un răspuns la raport. Generez oricum factura ciornă?"
               }')">
             <input type="hidden" name="de_la" value="${p.deLa}">
             <button class="btn${st && st.raspuns_la && !f ? "" : " secondary"}" type="submit">${f ? "Refă ciorna cu ce e la zi" : !p.inchisa ? "Facturează azi, cu suma la zi (" + FP.lei(rest.total) + " lei)" : "Generează factura"}</button>
           </form>`
        : f && f.status !== "ciorna" && rest.total > 0.005
        ? `<form method="post" action="${CALE}/facturare/factura" class="inline-form" data-genereaza-factura onsubmit="return confirm('Fac o factură ciornă pentru restul de ${FP.lei(rest.total)} lei din raport?')">
             <input type="hidden" name="de_la" value="${p.deLa}">
             <button class="btn" type="submit" data-factura-rest>${p.inchisa ? "Factură pentru restul din raport" : "Facturează ce s-a mai adunat până azi"} (${FP.lei(rest.total)} lei)</button>
           </form>`
        : "";
    const body = `
      <div class="toolbar"><a href="${CALE}" class="btn secondary small">← Comenzi ${esc(CLIENT)}</a></div>
      ${q.mesaj ? `<div class="flash" role="status">${esc(String(q.mesaj))}</div>` : ""}
      <p style="max-width:780px;color:var(--text-muted)">Perioada ${esc(dataRo(p.deLa))} – ${esc(dataRo(p.panaLa))}, cu facturarea pe ${esc(dataRo(p.facturare))}. Sumele sunt fără TVA, cu prețul fiecărei zile.
        ${p.inchisa ? "" : "Se poate factura și azi: factura ia ce e în raport până acum, iar ce se mai adună în zilele următoare intră pe factura următoare a perioadei, fără să se dubleze nimic."}</p>
      <ol style="max-width:860px;line-height:1.8" data-pasi-facturare>${pasi.join("")}</ol>
      ${cuGrija.length ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)" data-de-stiut>${cuGrija.map(esc).join("<br>")}</div>` : ""}
      <div class="form-actions" style="margin:10px 0 18px">${butonFactura}</div>
      <h2>Consum pe produse — ${esc(per)}</h2>
      ${table(
        ["Cod", "Produs", "UM", "Cantitate", "Preț", "Valoare"],
        r.produse.map((x) => [esc(x.cod || ""), esc(x.denumire), esc(x.um || ""), FP.cant(x.cantitate), pretLei(x.pret), money(x.valoare)]),
        { total: ["", "<strong>Total fără TVA</strong>", "", "", "", `<strong data-total-raport>${money(r.total)}</strong>`] }
      )}
      <h2>Pe zile</h2>
      ${table(
        ["Ziua", "Produse", "Valoare", "Comanda zilei"],
        r.zile.map((z) => [
          dataRo(z.data),
          z.produse,
          money(z.valoare),
          z.comanda_id
            ? `<a href="/comenzi/${z.comanda_id}">${esc(z.comanda_numar || "#" + z.comanda_id)}</a>${z.comanda_factura ? ` · <a href="/facturi/${z.comanda_factura}">facturată</a>` : ""}`
            : '<span style="color:var(--danger)">fără comandă</span>',
        ])
      )}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Facturare ${CLIENT} ${per}`, active: "/rapoarte", body }));
  });

  router.get(`${CALE}/facturare/raport.xlsx`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const p = perioadaCeruta(ctx);
    if (!p) return inapoiLaRaport(ctx);
    const fisier = FP.xlsx(await FP.raport(p.deLa, p.panaLa));
    const st = await FP.rand(p.deLa, p.panaLa);
    await db.prepare("UPDATE facturare_perioade SET raport_la = ?, raport_de = ? WHERE id = ?").run(FP.acumRo(), ctx.user.id, st.id);
    send(ctx.res, 200, fisier.buf, XLSF.antete(fisier.baza, fisier.buf.length));
  });

  router.get(`${CALE}/facturare/email`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const p = perioadaCeruta(ctx);
    if (!p) return inapoiLaRaport(ctx);
    const r = await FP.raport(p.deLa, p.panaLa);
    if (!r.produse.length) return redirect(ctx.res, paginaPerioadei(p, "&mesaj=" + encodeURIComponent("Perioada n-are încă nicio zi cu marfă: n-am ce trimite.")));
    const partener = await partenerSameday();
    const adrese = await FP.adrese(partener);
    const om = (await db.prepare("SELECT * FROM utilizatori WHERE id = ?").get(ctx.user.id).catch(() => null)) || ctx.user;
    const prop = FP.propunere({ r, om });
    const fisier = FP.xlsx(r);
    const q = ctx.query || {};
    const deLa = String(om.email_expeditor || om.email || "").trim();
    const body = `
      <div class="toolbar"><a href="${paginaPerioadei(p)}" class="btn secondary small">← Facturarea perioadei</a></div>
      ${q.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : ""}
      <p style="max-width:760px;color:var(--text-muted)">Emailul pleacă de pe adresa ta${deLa ? ` (<b>${esc(deLa)}</b>)` : ""} și rămâne în Trimise la tine. Raportul de consum se atașează singur, ca Excel. Textul se poate schimba înainte de trimitere.</p>
      <form class="form" method="post" action="${CALE}/facturare/email" style="max-width:760px" data-formular-trimite-raport>
        <input type="hidden" name="de_la" value="${p.deLa}">
        <div class="field"><span>Către — ${esc((partener && partener.nume) || CLIENT)}</span>
          ${
            adrese.length
              ? adrese.map((a) => `<label style="display:flex;gap:8px;align-items:center;font-weight:400;margin:2px 0"><input type="checkbox" name="catre[]" value="${esc(a.adresa)}" style="width:auto"${a.bifat ? " checked" : ""}> ${esc(a.adresa)}${a.cine ? ` <span style="color:var(--text-muted)">— ${esc(a.cine)}</span>` : ""}</label>`).join("")
              : `<p style="color:var(--danger);margin:2px 0" data-fara-adrese>Clientul n-are nicio adresă de email pe fișă. Scrie adresa lui Dragoș mai jos${partener ? ` (și pune-o pe <a href="/parteneri/${partener.id}">fișa clientului</a>, ca să fie aici data viitoare)` : ""}.</p>`
          }
        </div>
        ${adrese.length && !adrese.some((a) => a.bifat) ? `<p style="color:var(--warn);margin:2px 0 8px;font-size:13px" data-fara-dragos>Dragoș nu e printre contactele clientului: bifează adresa bună sau scrie-o mai jos${partener ? ` (și pune-l pe <a href="/parteneri/${partener.id}">fișa clientului</a>, ca să fie bifat data viitoare)` : ""}.</p>` : ""}
        <label class="field"><span>Altă adresă (opțional; mai multe, despărțite prin virgulă)</span><input name="catre_text" type="text" autocomplete="off" placeholder="nume@firma.ro" value="${esc(String(q.catre_text || ""))}"></label>
        <label class="field"><span>Subiect</span><input name="subiect" required maxlength="200" value="${esc(prop.subiect)}"></label>
        <label class="field"><span>Text</span><textarea name="corp" rows="12" required>${esc(prop.corp)}</textarea></label>
        <p style="font-size:13px;color:var(--text-muted);margin:0 0 10px">Atașat: <a href="${CALE}/facturare/raport.xlsx?de_la=${p.deLa}" data-atasament>${esc(fisier.nume)}</a> — ${FP.lei(r.total)} lei fără TVA, ${r.zile.length} zile.</p>
        <div class="form-actions"><button class="btn" type="submit">Trimite raportul</button> <a class="btn secondary" href="${paginaPerioadei(p)}">Renunță</a></div>
      </form>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Trimite raportul de consum ${dataRo(r.deLa)} – ${dataRo(r.panaLaReal || r.panaLa)}`, active: "/rapoarte", body }));
  });

  router.post(`${CALE}/facturare/email`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const p = perioadaCeruta(ctx);
    if (!p) return inapoiLaRaport(ctx);
    const b = ctx.body || {};
    const inapoi = (t) => redirect(ctx.res, `${CALE}/facturare/email?de_la=${p.deLa}&eroare=${encodeURIComponent(t)}&catre_text=${encodeURIComponent(String(b.catre_text || "").slice(0, 300))}`);
    const lista = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
    const catre = require("../lib/factura-email").destinatari(lista(b["catre[]"]).concat(lista(b.catre)), b.catre_text);
    if (!catre.length) return inapoi("Alege sau scrie măcar o adresă de email.");
    if (catre.length > 8) return inapoi("Cel mult 8 adrese la o trimitere.");
    const subiect = String(b.subiect || "").trim().slice(0, 200);
    const corp = String(b.corp || "").trim();
    if (!subiect || !corp) return inapoi("Subiectul și textul nu pot fi goale.");
    const r = await FP.raport(p.deLa, p.panaLa);
    if (!r.produse.length) return inapoi("Perioada n-are nicio zi cu marfă: n-am ce trimite.");
    const fisier = FP.xlsx(r);
    const om = (await db.prepare("SELECT * FROM utilizatori WHERE id = ?").get(ctx.user.id).catch(() => null)) || ctx.user;
    let dus;
    try {
      dus = await (FP.__mail || require("../lib/mail")).trimiteDeLa(om, {
        catre,
        subiect,
        corp,
        atasamente: [{ nume: fisier.nume, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", continut: fisier.buf }],
      });
    } catch (e) {
      return inapoi("Emailul n-a plecat: " + e.message);
    }
    const st = await FP.rand(p.deLa, p.panaLa);
    await FP.noteazaEmail(st, { catre, subiect, user: ctx.user, total: r.total, panaLaReal: r.panaLaReal });
    await FP.inDrive(st, { nume: fisier.nume, buf: fisier.buf }).catch(() => null);
    const partener = await partenerSameday();
    if (partener) {
      await db
        .prepare("INSERT INTO interactiuni (partener_id, utilizator_id, tip, subiect, descriere) VALUES (?, ?, 'email', ?, ?)")
        .run(partener.id, ctx.user.id, subiect, `Raportul de consum ${dataRo(r.deLa)} – ${dataRo(r.panaLaReal || r.panaLa)} (${FP.lei(r.total)} lei fără TVA) trimis la verificat, la ${catre.join(", ")}${dus && dus.expeditor ? ", de pe " + dus.expeditor : ""}.`)
        .catch(() => null);
    }
    console.log(`[comenzi-zi] raportul de consum ${p.deLa} trimis la ${catre.length} adrese de ${ctx.user.nume || "?"}`);
    redirect(ctx.res, paginaPerioadei(p, "&mesaj=" + encodeURIComponent(`Raportul a plecat pe email la ${catre.join(", ")}${dus && dus.expeditor ? ", de pe " + dus.expeditor : ""}. Când răspunde, generezi factura de aici.`)));
  });

  router.post(`${CALE}/facturare/factura`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const p = perioadaCeruta(ctx);
    if (!p) return inapoiLaRaport(ctx);
    const r = await FP.genereaza({ deLa: p.deLa, panaLa: p.panaLa, user: ctx.user, partener: await partenerSameday() });
    if (r.ok) {
      console.log(`[comenzi-zi] factura ciornă #${r.facturaId} a perioadei ${p.deLa} făcută de ${ctx.user.nume || "?"}`);
      return redirect(ctx.res, `/facturi/${r.facturaId}?mesaj=${encodeURIComponent(r.mesaj)}`);
    }
    redirect(ctx.res, paginaPerioadei(p, "&mesaj=" + encodeURIComponent(r.mesaj)));
  });

  router.get(CALE, async (ctx) => {
    const lunaAzi = azi().slice(0, 7);
    const per = perioadaDin(ctx.query || {});
    const { deLa, panaLa } = per;
    // Top clienți are filtrul lui. Neales, urmează perioada de sus.
    const perC0 = perioadaDin(ctx.query || {}, "c");
    const perC = perC0 || { ...per, fel: "" };
    const luna = per.luna || lunaAzi;

    const produse = await db.prepare("SELECT * FROM consumabile_produse WHERE activ = 1 ORDER BY ordine").all();
    const [tLuna, tTot, pProd, zile, toateZilele] = await Promise.all([
      totalPerioada(deLa, panaLa),
      totalPerioada("0000-01-01", "9999-12-31"),
      peProdus(deLa, panaLa),
      peZi(deLa, panaLa),
      peZi("0000-01-01", "9999-12-31"),
    ]);

    const ultima = await db
      .prepare("SELECT data FROM consumabile_zile WHERE client = ? ORDER BY data DESC LIMIT 1")
      .get(CLIENT);
    const tUltima = ultima ? await totalPerioada(ultima.data, ultima.data) : { venit: 0, cost: 0, venit_fara_cost: 0, zile: 0 };

    const cuCostLuna = nr(tLuna.venit) - nr(tLuna.venit_fara_cost);
    const marjaLuna = cuCostLuna - nr(tLuna.cost);
    const acoperire = procent(cuCostLuna, nr(tLuna.venit));
    const mediaZi = nr(tLuna.zile) > 0 ? nr(tLuna.venit) / nr(tLuna.zile) : 0;

    // Ziua din formular: cea de azi dacă n-are deja date, altfel tot azi —
    // formularul se completează cu ce există, ca editarea să fie corectură,
    // nu rescriere oarbă.
    const ziForm = String(ctx.query.zi || azi());
    const existente = await db
      .prepare(
        `SELECT l.produs_id, l.cantitate FROM consumabile_linii l
           JOIN consumabile_zile z ON z.id = l.zi_id
          WHERE z.client = ? AND z.data = ?`
      )
      .all(CLIENT, ziForm);
    const cantitati = {};
    for (const e of existente) cantitati[e.produs_id] = nr(e.cantitate);

    // Clienții de pe AWB-uri. Topul de produse se cere într-o interogare pentru
    // toți cei din top, nu una per client.
    const [topuri, acop, tClienti] = await Promise.all([
      topClienti(perC.deLa, perC.panaLa, 20),
      acoperireAwb(perC.deLa, perC.panaLa),
      perC0 ? totalPerioada(perC.deLa, perC.panaLa) : null,
    ]);
    const tC = tClienti || tLuna;
    const produseTop = await produseTopClienti(topuri.map((c) => Number(c.id)), perC.deLa, perC.panaLa, 3);

    // Legarea la nomenclator se calculează doar când e cerută: parcurge tot
    // nomenclatorul și n-are ce căuta la fiecare deschidere a raportului.
    const legare = String(ctx.query.legare || "") === "1" ? await sugestiiLegare(produse) : null;

    const luniSelect = [];
    for (let i = 0; i < 18; i++) luniSelect.push(lunaPlus(lunaAzi, -i));

    const corp = `
${filtruPerioada(per, luniSelect, { pastreaza: perC0 ? perC0.qs : "" })}

      <div class="cards">
        ${cardulLunii(ultima ? `Ultima zi — ${dataRo(ultima.data)}` : "Ultima zi", tUltima)}
        ${cardulLunii(per.eticheta, tLuna)}
        ${cardulLunii("Cumulat, tot istoricul", tTot)}
        <div class="card">
          <div class="label">Media pe zi lucrătoare, ${esc(per.eticheta)}</div>
          <div class="value">${money(mediaZi)}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px">din ${nr(tLuna.zile)} zile cu comenzi</div>
        </div>
      </div>

      ${
        acoperire < 99.5
          ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">Doar ${acoperire.toFixed(0)}% din venitul perioadei are cost completat în spate. Marja de mai sus e marja produselor cu cost — restul nu e zero, e necunoscut. Completează costurile jos, în „Prețuri și costuri".</div>`
          : ""
      }

      ${ctx.query && ctx.query.mesaj ? `<div class="flash" role="status" data-mesaj-raport>${esc(String(ctx.query.mesaj))}</div>` : ""}

      <h2>Top produse — ${esc(per.eticheta)}</h2>
      ${tabelProduse(pProd, marjaLuna)}

      <h2>Pe zi — ${esc(per.eticheta)}</h2>
      ${tabelZile(zile, per.eticheta, aziComanda(), { poateFace: poateUrca(ctx.user), stari: await FP.stari().catch(() => new Map()) })}

      <h2>Pe luni</h2>
      <p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">Apasă pe o lună ca să-i vezi zilele, cu totalul lunii dedesubt.</p>
      ${tabelLuni(toateZilele)}

      <h2 id="top-clienti">Top clienți — ${esc(perC.eticheta)}</h2>
      ${filtruPerioada(perC, luniSelect, { pre: "c", pastreaza: per.qs, ancora: "top-clienti" })}
      ${AVERTISMENT_CLIENTI}
      ${
        nr(tC.venit) > 0 && nr(acop.venit_awb) < nr(tC.venit) * 0.995
          ? `<p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">Din ${money(tC.venit)} ai perioadei, ${money(
              acop.venit_awb
            )} (${procent(acop.venit_awb, tC.venit).toFixed(0)}%) au AWB-uri în spate și se pot repartiza pe clienți. Restul sunt zile intrate de mână, înainte ca parsarea AWB-urilor să existe.</p>`
          : `<p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">${nr(acop.awb_uri).toLocaleString(
              "ro-RO"
            )} comenzi, ${nr(acop.clienti)} clienți distincți în perioada asta.</p>`
      }
      ${tabelTopClienti(topuri, produseTop, nr(acop.venit_awb))}

      <h2>Adaugă sau corectează o zi</h2>
      ${formularZi(produse, ziForm, cantitati)}

      <h2 id="legare">Legăturile la nomenclator — comanda zilei și costul</h2>
      ${ctx.query.legare_eroare ? `<div class="flash flash-rosu" role="alert">${esc(String(ctx.query.legare_eroare))}</div>` : ""}
      ${ctx.query.legare_ok ? `<div class="flash">${esc(String(ctx.query.legare_ok))}</div>` : ""}
      <p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">
        Legătura spune <strong>ce produs din nomenclator intră pe comanda zilei</strong> — fără ea, produsul din raport
        nu poate ajunge pe comandă. Tot de la ea vine și costul, acolo unde n-ai scris tu unul: <strong>din rețetă</strong>
        dacă îl facem noi, <strong>din ultima intrare de marfă</strong> dacă îl cumpărăm, iar la nevoie din prețul de
        achiziție scris pe produs. Costul scris de mână rămâne neatins. Un cost automat de peste cinci ori prețul
        de vânzare nu se acceptă — aia nu e marjă proastă, e legătură greșită.
      </p>
      ${ctx.user && ctx.user.rol === "admin" ? `<p><a class="btn secondary" href="${CALE_CONFIG}" data-spre-produse-sameday>Produsele Sameday și produsele noastre (cu stoc)</a></p>` : ""}
      ${legare ? formularLegare(produse, legare) : `<p><a class="btn secondary" href="${CALE}?${per.qs}${perC0 ? "&" + perC0.qs : ""}&legare=1">Arată legăturile la nomenclator</a></p>`}

      <h2>Încarcă comenzile aprobate de Sameday</h2>
      <p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">
        Excelul „Comenzi consumabile aprobate” primit pe mail, așa cum vine (ID, Tip Consumabil, Cantitate, Client, punct de ridicare, adresă).
        Se scrie pe ziua aprobării, cu clientul și adresa fiecărei comenzi. Când sosesc etichetele AWB ale aceleiași zile, ele iau locul
        comenzilor — nu se dublează nimic. Dă întâi „probă uscată”.
      </p>
      <form method="post" action="${CALE}/comenzi-aprobate" enctype="multipart/form-data" class="form">
        <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <label style="flex:1 1 260px">Fișierul (.xlsx)<input type="file" name="fisier" accept=".xlsx,.xls,.csv" required></label>
          <label style="flex:0 1 190px">Ziua aprobării<input type="date" name="zi" value="${esc(azi())}" required></label>
          <button class="btn secondary" type="submit" name="uscat" value="1">Probă uscată</button>
          <button class="btn" type="submit">Scrie ziua</button>
        </div>
      </form>

      <h2>Încarcă AWB-urile unei zile</h2>
      <p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">
        Lista de etichete, ca JSON: <code>[{"awb","data","kg","destinatar","adresa","oras","judet","agentie","articole":[{"cantitate","produs"}]}]</code>.
        <strong>Data e cea de pe etichetă</strong> — ziua de raport e cu o zi mai devreme, scăderea o face ERP-ul.
        Dă întâi „probă uscată": îți arată ziua calculată, fără să scrie nimic. Dacă un articol nu e recunoscut,
        nu se scrie nimic — nici parțial.
      </p>
      <form method="post" action="${CALE}/awb" enctype="multipart/form-data" class="form">
        <textarea name="json" rows="5" style="width:100%;font-family:ui-monospace,monospace;font-size:12px" placeholder="[ … ]"></textarea>
        <label style="display:block;margin-top:8px">…sau încarcă fișierul <code>.json</code><input type="file" name="fisier" accept=".json,application/json"></label>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button class="btn secondary" type="submit" name="uscat" value="1">Probă uscată</button>
          <button class="btn" type="submit">Scrie zilele</button>
        </div>
      </form>

      <h2 id="preturi">Prețuri, aliasuri și costuri manuale</h2>
      ${ctx.query.costuri_eroare ? `<div class="flash flash-rosu" role="alert">${esc(String(ctx.query.costuri_eroare))}</div>` : ""}
      ${ctx.query.costuri_ok ? `<div class="flash">${esc(String(ctx.query.costuri_ok))}</div>` : ""}
      <p style="font-size:12px;color:var(--text-muted);margin:-4px 0 10px">
        Prețul și costul de aici se folosesc la zilele pe care le salvezi de acum înainte. Zilele deja salvate își păstrează
        prețul și costul lor — de-aia o scumpire nu rescrie istoricul; doar rândurile care n-aveau deloc cost îl primesc.
        Costul lasă-l gol dacă nu-l știi: un zero ar face marja să pară 100%.
        Pentru plicul AWB C5 ai calculatorul la <a href="/calculator/awb">/calculator/awb</a>, pentru pungi la
        <a href="/calculator/pungi">/calculator/pungi</a>, pentru cutii la <a href="/calculator/cutii">/calculator/cutii</a>.
      </p>
      ${formularCosturi(produse)}
    `;
    send(ctx.res, 200, rapoarte.pagina(ctx, "Comenzi consumabile la zi", CALE, corp));
  });

  router.post(`${CALE}/zi`, async (ctx) => {
    const b = ctx.body || {};
    const data = String(b.data || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return redirect(ctx.res, CALE);

    const produse = await db.prepare("SELECT id, pret, cost FROM consumabile_produse WHERE activ = 1").all();
    let zi = await db.prepare("SELECT id FROM consumabile_zile WHERE client = ? AND data = ?").get(CLIENT, data);
    if (!zi) {
      const ins = await db
        .prepare("INSERT INTO consumabile_zile (client, data, sursa, creat_de) VALUES (?,?,?,?) RETURNING id")
        .run(CLIENT, data, "manual", ctx.user ? ctx.user.id : null);
      zi = { id: Number(ins.lastInsertRowid) };
    }

    for (const p of produse) {
      const brut = b[`c_${p.id}`];
      const cant = Number(String(brut == null ? "" : brut).replace(",", "."));
      if (!Number.isFinite(cant) || cant <= 0) {
        await db.prepare("DELETE FROM consumabile_linii WHERE zi_id = ? AND produs_id = ?").run(zi.id, p.id);
        continue;
      }
      await db
        .prepare(
          `INSERT INTO consumabile_linii (zi_id, produs_id, cantitate, pret, cost)
           VALUES (?,?,?,?,?)
           ON CONFLICT (zi_id, produs_id) DO UPDATE SET cantitate = EXCLUDED.cantitate`
        )
        .run(zi.id, p.id, cant, nr(p.pret), p.cost == null ? null : nr(p.cost));
    }
    // O zi corectată de mână își pune la zi și comanda (cât timp e „nouă").
    await comandaZilei(data, ctx.user, "corectura de mână");
    return redirect(ctx.res, `${CALE}?luna=${data.slice(0, 7)}&zi=${data}`);
  });

  router.post(`${CALE}/costuri`, async (ctx) => {
    // Prețurile, costurile și aliasurile le scrie oricine are raportul (vezi
    // formularCosturi). Cine n-are voie află asta pe pagină — până pe
    // 09.11.2026 se întorcea acolo fără niciun cuvânt.
    if (!poateUrca(ctx.user)) {
      return redirect(ctx.res, `${CALE}?costuri_eroare=${encodeURIComponent("N-ai drept să schimbi prețurile și costurile din raportul Sameday.")}#preturi`);
    }
    const b = ctx.body || {};
    const are = (k) => Object.prototype.hasOwnProperty.call(b, k);
    const acum = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
    const produse = await db
      .prepare("SELECT id, denumire, pret, aliasuri, cost, nota_cost, cost_sursa, produs_id FROM consumabile_produse")
      .all();
    const schimbari = [];
    const refuzate = [];
    let legateSchimbate = 0;
    for (const p of produse) {
      // Doar ce a venit în formular. Produsele scoase din listă (activ = 0)
      // nu apar pe pagină, iar un câmp care lipsește nu înseamnă „golește-l":
      // până pe 09.11.2026 orice salvare le punea prețul pe 0 și le ștergea
      // aliasurile și costul.
      if (are(`p_${p.id}`)) {
        const pretScris = numarScris(b[`p_${p.id}`]);
        const pret = pretScris != null && Number.isFinite(pretScris) && pretScris >= 0 ? pretScris : 0;
        const aliasuri = are(`a_${p.id}`) ? String(b[`a_${p.id}`] || "").slice(0, 500).trim() || null : p.aliasuri || null;
        await db.prepare("UPDATE consumabile_produse SET pret = ?, aliasuri = ? WHERE id = ?").run(pret, aliasuri, p.id);
        if (!egaleBani(nr(p.pret), pret)) schimbari.push(`${p.denumire}: preț ${textBani(nr(p.pret))} → ${textBani(pret)}`);
        if ((p.aliasuri || null) !== aliasuri) schimbari.push(`${p.denumire}: alias „${p.aliasuri || ""}” → „${aliasuri || ""}”`);
      }
      // Costul de mână se scrie și la produsele legate la nomenclator și are
      // întâietate față de cel automat (vezi eCostManual). La un produs legat
      // caseta arată costul automat: neatinsă sau golită, rămâne automat.
      if (!are(`k_${p.id}`)) continue;
      const cost = numarScris(b[`k_${p.id}`]);
      if (cost != null && !(Number.isFinite(cost) && cost >= 0)) {
        // Un cost care nu e număr nu șterge costul vechi: rămâne cum era,
        // iar pagina spune care n-a intrat.
        refuzate.push(p.denumire);
        continue;
      }
      const legat = !!p.produs_id;
      const manual = eCostManual(p);
      const vechi = p.cost == null ? null : Number(p.cost);
      if (legat && !manual && (cost == null || egaleBani(vechi, cost))) continue;
      // Nota e a costului scris de mână. La un produs legat formularul n-o
      // trimite: cea rămasă de la costul automat nu se ia cu costul nou.
      const nota = are(`n_${p.id}`)
        ? String(b[`n_${p.id}`] || "").slice(0, 200).trim() || null
        : legat && (!manual || cost == null)
          ? null
          : p.nota_cost || null;
      if (egaleBani(vechi, cost) && (p.nota_cost || null) === nota) continue;
      await db
        .prepare("UPDATE consumabile_produse SET cost = ?, nota_cost = ?, cost_sursa = ?, cost_la = ? WHERE id = ?")
        .run(cost, nota, cost == null ? null : `scris de mână de ${ctx.user.nume || "cineva"}`, acum, p.id);
      if (legat) legateSchimbate++;
      if (legat && cost == null) schimbari.push(`${p.denumire}: cost ${textBani(vechi)} → cel din nomenclator`);
      else if (!egaleBani(vechi, cost)) schimbari.push(`${p.denumire}: cost ${textBani(vechi)} → ${textBani(cost)}`);
      else schimbari.push(`${p.denumire}: nota costului`);
    }
    // Un produs legat căruia i s-a golit costul de mână îl primește pe loc pe
    // cel din nomenclator, nu abia la următoarea pornire a serverului.
    if (legateSchimbate) await recalculeazaCosturi().catch((e) => console.error("[comenzi-zi] recalcul după costuri:", e.message));
    if (schimbari.length) console.log(`[comenzi-zi] ${ctx.user.nume || "?"} a schimbat în prețuri și costuri: ${schimbari.join("; ")}`);

    // Costul scris aici trebuie să ajungă și pe zilele DEJA scrise, altfel
    // „am completat costul" nu schimbă nimic în raport și omul crede că marja
    // e stricată. Pățit pe 29.10.2026: cinci costuri completate de mână, iar
    // „Top produse" a rămas cu „—" pe toate rândurile, pentru că liniile lunii
    // fuseseră scrise la importul AWB, când produsele n-aveau încă niciun cost.
    //
    // Până acum backfill-ul se făcea doar din formularul de legare la
    // nomenclator (bifa „umple și zilele vechi") și după importul AWB — adică
    // exact pe drumurile pe care nu treci când completezi un cost de mână.
    //
    // umpleCosturiLipsa() atinge DOAR liniile cu cost NULL. O linie care are
    // deja un cost înghețat rămâne cum e, chiar dacă prețul de pe produs s-a
    // schimbat între timp: ăla era costul la data ei. Trecutul nu se rescrie.
    const umplut = await umpleCosturiLipsa().catch(() => ({ linii: 0, linii_awb: 0 }));
    if (nr(umplut.linii) || nr(umplut.linii_awb)) {
      console.log(
        `[comenzi-zi] costuri scrise de mână: ${nr(umplut.linii)} linii umplute + ${nr(umplut.linii_awb)} pe AWB`
      );
    }
    // Ce s-a salvat se spune pe pagină, lângă formular.
    const mesaj = schimbari.length
      ? `Salvat: ${schimbari.join("; ")}.` +
        (nr(umplut.linii) === 1
          ? " Costul a intrat și pe un rând din zilele deja scrise, care nu avea cost."
          : nr(umplut.linii) > 1
            ? ` Costul a intrat și pe ${nr(umplut.linii)} rânduri din zilele deja scrise, care nu aveau cost.`
            : "")
      : "Nicio schimbare de salvat.";
    const q = new URLSearchParams({ costuri_ok: mesaj.slice(0, 1500) });
    if (refuzate.length) q.set("costuri_eroare", `Costul nu e un număr și n-a intrat la: ${refuzate.join(", ")}. A rămas cel de dinainte.`);
    return redirect(ctx.res, `${CALE}?${q.toString()}#preturi`);
  });

  // Comanda zilei, cerută de om din raport. Același drum ca la urcarea zilei:
  // o zi = o comandă, cea scrisă de mână e adoptată, nimic nu se dublează.
  router.post(`${CALE}/comanda-zilei`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const zi = String((ctx.body || {}).zi || "").slice(0, 10);
    const pagina = (stare, corp) => send(ctx.res, stare, rapoarte.pagina(ctx, "Comanda zilei", CALE, corp));
    if (!eData(zi)) return pagina(400, `<p><a href="${CALE}">← Comenzi consumabile la zi</a></p><p>Lipsește ziua.</p>`);
    const inapoi = `<p><a href="${CALE}?perioada=custom&de=${zi}&pana=${zi}">← Ziua ${dataRo(zi)} în raport</a></p>`;
    if (!ziDeComanda(zi, aziComanda())) {
      return pagina(
        422,
        `${inapoi}<h1 style="margin-top:0">Comanda zilei — ${dataRo(zi)}</h1>
         <div class="flash flash-rosu" role="alert">Comanda zilei se face doar pentru ultimele ${ZILE_COMANDA} zile. Ziua ${dataRo(zi)} e mai veche: marfa ei a plecat pe comanda scrisă atunci, iar una nouă ar dubla-o. Dacă chiar îți trebuie, scrie comanda de mână, din Comenzi.</div>`
      );
    }
    const c = await comandaZilei(zi, ctx.user, "butonul din raport");
    return pagina(
      200,
      `${inapoi}<h1 style="margin-top:0">Comanda zilei — ${dataRo(zi)}</h1>
       ${textComandaZi(c) || '<div class="flash">Nimic de făcut.</div>'}`
    );
  });

  // „Nu e a zilei”: comanda scrisă de mână, luată drept comanda zilei, se
  // dezleagă de zi (rămâne neatinsă), iar ERP-ul face comanda din raport.
  router.post(`${CALE}/comanda-zilei/desfa`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const b = ctx.body || {};
    const zi = String(b.zi || "").slice(0, 10);
    const pagina = (stare, corp) => send(ctx.res, stare, rapoarte.pagina(ctx, "Comanda zilei", CALE, corp));
    if (!eData(zi)) return pagina(400, `<p><a href="${CALE}">← Comenzi consumabile la zi</a></p><p>Lipsește ziua.</p>`);
    const cap = `<p><a href="${CALE}?perioada=custom&de=${zi}&pana=${zi}">← Ziua ${dataRo(zi)} în raport</a></p><h1 style="margin-top:0">Comanda zilei — ${dataRo(zi)}</h1>`;
    const refuz = (stare, text) => pagina(stare, `${cap}<div class="flash flash-rosu" role="alert">${text}</div>`);
    if (!ziDeDesfacut(zi, aziComanda())) {
      return refuz(422, `Legătura dintre zi și comandă se schimbă doar pentru ultimele ${ZILE_DESFACERE} zile. Ziua ${dataRo(zi)} e mai veche: marfa ei a plecat, de regulă pe o comandă scrisă de mână; una nouă ar dubla-o.`);
    }
    const ziRand = await db.prepare("SELECT id, comanda_id FROM consumabile_zile WHERE client = ? AND data = ?").get(CLIENT, zi);
    if (!ziRand) return refuz(404, `Ziua ${dataRo(zi)} nu e în raport.`);
    if (!ziRand.comanda_id) return refuz(409, `Ziua ${dataRo(zi)} n-are nicio comandă legată. Apasă „Fă comanda” pe rândul ei.`);
    const cerut = Number(b.comanda) || 0;
    const legata = Number(ziRand.comanda_id);
    if (cerut && cerut !== legata) return refuz(409, `Între timp ziua a primit altă comandă (#${legata}). Deschide raportul din nou.`);
    const c = await db.prepare("SELECT id, sursa FROM comenzi WHERE id = ?").get(legata);
    if (c && c.sursa === "sameday") {
      return refuz(422, `Comanda <a href="/comenzi/${legata}">#${legata}</a> e făcută de ERP din raport: e chiar comanda zilei. Dacă nu mai e bună, anuleaz-o din Comenzi.`);
    }
    const dez = await db
      .prepare("UPDATE consumabile_zile SET comanda_id = NULL WHERE id = ? AND comanda_id = ? RETURNING id")
      .run(ziRand.id, legata)
      .catch(() => ({ changes: 0 }));
    if (!dez.changes) return refuz(409, "Legătura s-a schimbat între timp. Deschide raportul din nou.");
    console.log(`[comenzi-zi] ${ctx.user.nume || "?"} a dezlegat comanda #${legata} de ziua ${zi}: nu era comanda zilei`);
    const r = await comandaZilei(zi, ctx.user, `butonul din raport, după ce comanda #${legata} a fost dezlegată de zi`, { nuAdopta: legata });
    return pagina(
      200,
      `${cap}<div class="flash">Am dezlegat comanda <a href="/comenzi/${legata}">#${legata}</a> de ziua ${dataRo(zi)}. Comanda a rămas neatinsă.</div>
       ${textComandaZi(r) || '<div class="flash">Nimic de făcut.</div>'}`
    );
  });

  // PRODUSELE SAMEDAY ↔ PRODUSELE NOASTRE, pe pagina ei (Vali, 21.12.2026: „comenzile zilnice de la Sameday vin
  // cu produse care nu se găsesc între produsele noastre; lasă-le așa, dar fă o pagină de configurare unde să
  // asociem cu produsele de la noi din stoc. Apoi ține minte și plasează comanda cu codurile noastre").
  // Legătura e aceeași ca în raport (consumabile_produse.produs_id) și se salvează prin aceeași rută; aici se
  // vede și STOCUL fiecărui produs, iar cele care sunt pe stoc stau primele în listă. Comanda zilei se face
  // cu produsul legat aici; ce nu e legat rămâne cu numele de la Sameday, ca până acum.
  router.get(CALE_CONFIG, async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (ctx.user.rol !== "admin") return redirect(ctx.res, CALE);
    const consumabile = await db.prepare("SELECT id, denumire, pret, um, produs_id, aliasuri FROM consumabile_produse WHERE COALESCE(activ, 1) = 1 ORDER BY ordine, denumire").all();
    const date = await sugestiiLegare(consumabile);
    const stoc = await stocPeProdus();
    const dupaId = new Map(date.nomenclator.map((p) => [Number(p.id), p]));
    const cant = (v) => (Math.round(nr(v) * 100) / 100).toLocaleString("ro-RO");
    const cuStoc = (p) => (nr(stoc.get(Number(p.id))) > 0 ? `stoc ${cant(stoc.get(Number(p.id)))} ${p.unitate_masura || ""}`.trim() : "fără stoc");
    const nume = (p) => `${p.denumire}${p.cod ? ` [${p.cod}]` : ""}`;
    const q = ctx.query || {};
    const randuri = consumabile.map((c) => {
      const legat = c.produs_id ? dupaId.get(Number(c.produs_id)) : null;
      const stocLegat = legat ? nr(stoc.get(Number(legat.id))) : 0;
      // Cele opt care seamănă la nume, cu cele de pe stoc primele.
      const sug = (date.sugestii.get(Number(c.id)) || []).slice().sort((x, y) => (nr(stoc.get(Number(y.p.id))) > 0) - (nr(stoc.get(Number(x.p.id))) > 0) || y.s - x.s);
      const legatNesugerat = c.produs_id && !sug.some((x) => Number(x.p.id) === Number(c.produs_id))
        ? `<option value="${c.produs_id}" selected>${legat ? esc(nume(legat)) + " — " + esc(cuStoc(legat)) : `produsul #${Number(c.produs_id)} — nu mai e activ`}</option>`
        : "";
      return [
        `<strong>${esc(c.denumire)}</strong>${c.aliasuri ? `<div style="font-size:12px;color:var(--text-muted)">și: ${esc(c.aliasuri)}</div>` : ""}`,
        !c.produs_id
          ? '<span class="badge" data-legat="nu">nelegat — pe comandă rămâne cu numele de la Sameday</span>'
          : legat
            ? `<a href="/produse/${legat.id}" target="_blank">${esc(legat.denumire)}</a>${legat.cod ? ` <span class="badge gri">${esc(legat.cod)}</span>` : ""}
               <div style="margin-top:3px"><span class="badge ${stocLegat > 0 ? "verde" : "rosu"}" data-stoc-legat="${stocLegat}">${stocLegat > 0 ? "pe stoc: " + cant(stocLegat) + " " + esc(legat.unitate_masura || "") : "nu e pe stoc"}</span>${eCodNou(legat) ? "" : ' <span class="badge rosu">cod vechi</span>'}</div>`
            : `<span class="badge rosu">produsul #${Number(c.produs_id)} nu mai e activ</span>`,
        `<select name="l_${c.id}" style="width:100%" data-alege-produs><option value="">— nelegat —</option>${legatNesugerat}${sug.map((x) => `<option value="${x.p.id}"${Number(c.produs_id) === Number(x.p.id) ? " selected" : ""}>${esc(nume(x.p))} — ${esc(cuStoc(x.p))}</option>`).join("")}</select>
         <div class="mic" data-ales-intreg style="margin-top:3px;white-space:normal;color:var(--text-muted)"></div>
         <input name="alt_${c.id}" autocomplete="off" data-cauta-produs placeholder="alt produs: scrie numele sau codul și alege-l din listă" style="display:block;width:100%;margin-top:4px;font-size:13px">
         <div data-rezultate-produs hidden style="border:1px solid var(--border,#d0d5dd);border-radius:6px;margin-top:2px;max-height:320px;overflow:auto;background:#fff"></div>`,
      ];
    });
    const peStoc = date.noi.filter((p) => nr(stoc.get(Number(p.id))) > 0);
    const faraStoc = consumabile.filter((c) => c.produs_id && !(nr(stoc.get(Number(c.produs_id))) > 0)).length;
    const nelegate = consumabile.filter((c) => !c.produs_id).length;
    const corp = `
      <p style="margin:0 0 10px"><a href="${CALE}">← Comenzi consumabile la zi</a></p>
      <h1 style="margin-top:0">Produsele Sameday și produsele noastre</h1>
      <p style="max-width:860px;color:var(--text-muted);font-size:13px">Sameday comandă cu numele lui de produs. Aici alegi, o singură dată, produsul nostru care pleacă pentru fiecare. ERP-ul ține minte, iar comanda zilei se face cu codul nostru. Ce lași nelegat rămâne pe comandă cu numele de la Sameday. Lista arată întâi produsele care seamănă la nume și sunt pe stoc; în caseta de dedesubt găsești orice alt produs, cu stocul lui.</p>
      ${q.legare_ok ? `<div class="flash" role="status" data-legare-ok>${esc(String(q.legare_ok))}</div>` : ""}
      ${q.legare_eroare ? `<div class="flash flash-rosu" role="alert" data-legare-eroare>${esc(String(q.legare_eroare))}</div>` : ""}
      ${faraStoc || nelegate ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)" data-de-vazut>${faraStoc ? `${faraStoc} ${faraStoc === 1 ? "produs e legat" : "produse sunt legate"} de ceva ce nu e acum pe stoc. ` : ""}${nelegate ? `${nelegate} ${nelegate === 1 ? "produs e nelegat" : "produse sunt nelegate"}.` : ""}</div>` : ""}
      <style>
        [data-form-produse-sameday] { max-width: none; }
        [data-form-produse-sameday] table { width: 100%; }
        [data-form-produse-sameday] td { white-space: normal; vertical-align: top; }
        [data-form-produse-sameday] td:nth-child(1) { min-width: 220px; width: 18%; }
        [data-form-produse-sameday] td:nth-child(2) { min-width: 300px; width: 30%; }
        [data-form-produse-sameday] td:nth-child(3) { min-width: 520px; }
      </style>
      <form method="post" action="${CALE}/legare" class="form" data-form-produse-sameday>
        <input type="hidden" name="inapoi" value="config"><input type="hidden" name="umple" value="1">
        <script type="application/json" id="produse-de-ales">${JSON.stringify(peStoc.concat(date.noi.filter((p) => !(nr(stoc.get(Number(p.id))) > 0))).map((p) => ({ v: `#${Number(p.id)} · ${nume(p)}`, s: cuStoc(p), a: nr(stoc.get(Number(p.id))) > 0 ? 1 : 0 }))).replace(/</g, "\\u003c")}</script>
        <div style="overflow-x:auto">${table(["Produsul din comanda Sameday", "Produsul nostru, acum", "Alege produsul nostru"], randuri)}</div>
        <button class="btn" type="submit" style="margin-top:10px" data-salveaza-produse-sameday>Salvează asocierile</button>
      </form>
      <script>
        // Denumirea întreagă, la vedere (Vali, 22.12.2026): lista de căutare e a noastră, pe mai multe rânduri, nu cea
        // a browserului, care taie numele; sub lista de ales scrie întreg produsul ales.
        (function () {
          var toate = [];
          try { toate = JSON.parse(document.getElementById("produse-de-ales").textContent); } catch (e) { toate = []; }
          var curat = function (t) { return String(t || "").toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, ""); };
          toate.forEach(function (p) { p.k = curat(p.v); });
          document.querySelectorAll("[data-alege-produs]").forEach(function (sel) {
            var sub = sel.parentNode.querySelector("[data-ales-intreg]");
            var arata = function () { var o = sel.options[sel.selectedIndex]; sub.textContent = o && o.value ? o.textContent : ""; };
            sel.addEventListener("change", arata); arata();
          });
          document.querySelectorAll("[data-cauta-produs]").forEach(function (camp) {
            var cutie = camp.parentNode.querySelector("[data-rezultate-produs]");
            var deseneaza = function () {
              var cuv = curat(camp.value).split(/\\s+/).filter(Boolean);
              if (!cuv.length || /^#\\d+ · /.test(camp.value)) { cutie.hidden = true; return; }
              var gasite = toate.filter(function (p) { return cuv.every(function (c) { return p.k.indexOf(c) >= 0; }); }).slice(0, 60);
              cutie.innerHTML = "";
              if (!gasite.length) { cutie.innerHTML = '<div style="padding:6px 8px;color:var(--text-muted)">niciun produs cu numele sau codul ăsta</div>'; cutie.hidden = false; return; }
              gasite.forEach(function (p) {
                var d = document.createElement("div");
                d.setAttribute("data-produs-gasit", "1");
                d.style.cssText = "padding:6px 8px;cursor:pointer;white-space:normal;border-bottom:1px solid #eef0f3;font-size:13px";
                d.textContent = p.v + " — ";
                var st = document.createElement("strong");
                st.textContent = p.s; st.style.color = p.a ? "#1f7a4a" : "#9aa1ab";
                d.appendChild(st);
                d.addEventListener("mousedown", function (e) { e.preventDefault(); camp.value = p.v; cutie.hidden = true; });
                cutie.appendChild(d);
              });
              cutie.hidden = false;
            };
            camp.addEventListener("input", deseneaza);
            camp.addEventListener("focus", deseneaza);
            camp.addEventListener("blur", function () { setTimeout(function () { cutie.hidden = true; }, 150); });
          });
        })();
      </script>
      <p style="font-size:12px;color:var(--text-muted);margin-top:8px;max-width:860px">Se pot alege doar produse cu cod nou (regula din 26.11.2026); dacă marfa de pe stoc stă încă pe un cod vechi, unifică-l în <a href="/configurari/unificare-coduri">Unificare coduri</a> și apoi alege-l aici. Comenzile deja făcute nu se schimbă: asocierea se aplică de la următoarea comandă a zilei.</p>`;
    send(ctx.res, 200, rapoarte.pagina(ctx, "Produsele Sameday", CALE, corp));
  });

  // Legarea la nomenclator + recalculul costurilor, într-un singur drum.
  router.post(`${CALE}/legare`, async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, CALE);
    const b = ctx.body || {};
    const produse = await db.prepare("SELECT id, denumire, produs_id FROM consumabile_produse").all();
    const legaturi = [];
    const refuzate = [];
    const coduriVechi = [];
    for (const p of produse) {
      // Doar ce a venit în formular. Produsele scoase din listă (activ = 0) nu
      // apar pe pagină, iar un câmp care lipsește nu înseamnă „dezleagă-l”:
      // până pe 11.11.2026 orice salvare le rupea legătura.
      const alt = String(b[`alt_${p.id}`] == null ? "" : b[`alt_${p.id}`]).trim();
      if (!alt && !Object.prototype.hasOwnProperty.call(b, `l_${p.id}`)) continue;
      // Caseta „alt produs” are întâietate față de listă. Vine ca
      // „#3449 · Plicuri autoadezive…”; numărul de după # e produsul. Fără #
      // nu se ia: un nume scris de mână care începe cu o cifră („108846 - Plic
      // H18…”) ar lega alt produs decât cel citit de om.
      const brut = alt ? ((alt.match(/^#\s*(\d+)\b/) || [])[1] || "x") : String(b[`l_${p.id}`] == null ? "" : b[`l_${p.id}`]).trim();
      const id = brut === "" ? null : Number(brut);
      const nou = Number.isFinite(id) && id > 0 ? id : null;
      const vechi = Number(p.produs_id) > 0 ? Number(p.produs_id) : null;
      if (!alt && nou === vechi) continue;
      if (nou || alt) {
        // Produsul trebuie să existe; cel scris în casetă, să fie și activ.
        const n = nou ? await db.prepare("SELECT id, denumire, COALESCE(activ, 1) AS activ, fuzionat_in, cod_familie_id, COALESCE(cod_vechi_exceptat, 0) AS cod_vechi_exceptat FROM produse WHERE id = ?").get(nou).catch(() => null) : null;
        if (!n || (alt && (!Number(n.activ) || n.fuzionat_in))) {
          refuzate.push(`${p.denumire} („${(alt || brut).slice(0, 60)}”)`);
          continue;
        }
        // Doar produse cu cod nou (Vali, 26.11.2026). Legătura de dinainte,
        // chiar spre un cod vechi, rămâne până e mutată de om.
        if (nou !== vechi && !eCodNou(n)) {
          coduriVechi.push(`${p.denumire} („${String(n.denumire || "").slice(0, 60)}”)`);
          continue;
        }
      }
      if (nou === vechi) continue;
      await db.prepare("UPDATE consumabile_produse SET produs_id = ? WHERE id = ?").run(nou, p.id);
      legaturi.push(`${p.denumire}: ${vechi ? "#" + vechi : "nelegat"} → ${nou ? "#" + nou : "nelegat"}`);
    }
    // Cine a legat ce rămâne în jurnal: fără legături nu se face comanda zilei,
    // iar pe 11.11.2026 a durat să aflăm că nu fuseseră făcute niciodată.
    if (legaturi.length) console.log(`[comenzi-zi] ${ctx.user.nume || "?"} a schimbat legăturile la nomenclator: ${legaturi.join("; ")}`);
    const r = await recalculeazaCosturi();
    let umplut = { linii: 0, linii_awb: 0 };
    if (String(b.umple || "") === "1") umplut = await umpleCosturiLipsa();
    console.log(
      `[comenzi-zi] costuri recalculate: ${r.cu_cost}/${r.produse} produse cu cost, ${r.fara_cost} fără; linii umplute: ${umplut.linii} + ${umplut.linii_awb} pe AWB`
    );
    const q = new URLSearchParams({ legare: "1", legare_ok: legaturi.length ? `Salvat: ${legaturi.join("; ")}.`.slice(0, 1500) : "Nicio legătură schimbată." });
    const erori = [];
    if (refuzate.length) erori.push(`N-am găsit în nomenclator produsul ales la: ${refuzate.join(", ")}. Scrie numele sau codul și alege-l din lista care apare. A rămas legătura de dinainte.`);
    if (coduriVechi.length) erori.push(`Produsul ales are cod vechi, deci nu l-am legat: ${coduriVechi.join(", ")}. Se pot lega doar produse cu cod nou; a rămas legătura de dinainte.`);
    if (erori.length) q.set("legare_eroare", erori.join(" ").slice(0, 1500));
    if (String(b.inapoi || "") === "config") { q.delete("legare"); return redirect(ctx.res, `${CALE_CONFIG}?${q.toString()}`); }
    return redirect(ctx.res, `${CALE}?${q.toString()}#legare`);
  });

  // Fișa clientului de pe AWB. Aici stau adresa, agenția, ce cumpără și
  // AWB-urile lui — plus, scris o dată, de ce nu-i ofertăm.
  router.get(`${CALE}/client/:id`, async (ctx) => {
    const c = await clientulCu(ctx.params.id);
    if (!c) return send(ctx.res, 404, rapoarte.pagina(ctx, "Client negăsit", CALE, "<p>Clientul nu există.</p>"));

    const [produse, awburi, tot] = await Promise.all([
      produsePerClient(c.id, "0000-01-01", "9999-12-31"),
      awbClient(c.id, 80),
      db
        .prepare(
          `SELECT COUNT(DISTINCT a.id) AS awb_uri, COALESCE(SUM(a.colete), 0) AS colete,
                  COALESCE(SUM(a.kg), 0) AS kg
             FROM consumabile_awb a WHERE a.client_id = ?`
        )
        .get(c.id)
        .catch(() => ({ awb_uri: 0, colete: 0, kg: 0 })),
    ]);
    const venit = produse.reduce((s, p) => s + nr(p.venit), 0);
    const cuCost = venit - produse.reduce((s, p) => s + nr(p.venit_fara_cost), 0);
    const marja = cuCost - produse.reduce((s, p) => s + nr(p.cost), 0);

    const corp = `
      <p style="margin:0 0 10px"><a href="${CALE}">← Comenzi consumabile la zi</a></p>
      <h1 style="margin-top:0">${esc(c.nume)}</h1>
      <div class="flash" style="background:#eef2fb;border-color:#c8d4ee;color:var(--text)">
        ${cc.avertisment(c)}
      </div>
      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Adresa de livrare</div>${esc(c.adresa || "—")}</div>
          <div><div class="k">Oraș / județ</div>${esc([c.oras, c.judet].filter(Boolean).join(", ") || "—")}</div>
          <div><div class="k">Agenția Sameday</div>${esc(c.agentie || "—")}</div>
          <div><div class="k">Prima comandă</div>${esc(dataRo(c.prima_comanda))}</div>
          <div><div class="k">Ultima comandă</div>${esc(dataRo(c.ultima_comanda))}</div>
          <div><div class="k">Expediții</div>${nr(tot.awb_uri).toLocaleString("ro-RO")}${
            nr(tot.colete) ? ` · ${nr(tot.colete).toLocaleString("ro-RO")} colete` : ""
          }${nr(tot.kg) ? ` · ${nr(tot.kg).toLocaleString("ro-RO", { maximumFractionDigits: 1 })} kg` : ""}</div>
          <div><div class="k">Venit, tot istoricul</div>${money(venit)}</div>
          <div><div class="k">Marjă</div>${cuCost > 0 ? `${money(marja)} · ${procent(marja, cuCost).toFixed(1)}%` : "necunoscută"}</div>
        </div>
        ${nr(c.trunchiat) ? `<p style="font-size:12px;color:var(--warn);margin:10px 0 0">Numele e tăiat de lățimea etichetei AWB, deci poate fi incomplet. Se completează singur când vine un AWB cu numele întreg.</p>` : ""}
      </div>

      <h2>Ce cumpără</h2>
      ${
        produse.length
          ? table(
              ["Produs", "Cantitate", "Venit", "Cost", "Marjă"],
              produse.map((p) => {
                const v = nr(p.venit);
                const cc2 = v - nr(p.venit_fara_cost);
                return [
                  esc(p.denumire),
                  nr(p.cantitate).toLocaleString("ro-RO") + " " + esc(p.um || "buc"),
                  money(v),
                  cc2 > 0 ? money(p.cost) : "—",
                  cc2 > 0 ? money(cc2 - nr(p.cost)) : "—",
                ];
              })
            )
          : '<p style="color:var(--text-muted)">Niciun produs — clientul are AWB-uri, dar fără linii recunoscute.</p>'
      }

      <h2>AWB-urile lui</h2>
      ${
        awburi.length
          ? table(
              ["Expediție", "Data etichetei", "Ziua de raport", "Colete", "Produse", "Valoare", "Greutate", "Agenție"],
              awburi.map((a) => [
                `<code>${esc(a.awb)}</code>`,
                dataRo(a.data_awb),
                dataRo(a.zi),
                nr(a.colete),
                nr(a.produse),
                money(a.venit),
                nr(a.kg) ? nr(a.kg).toLocaleString("ro-RO", { maximumFractionDigits: 2 }) + " kg" : "—",
                esc(a.agentie || "—"),
              ])
            )
          : '<p style="color:var(--text-muted)">Niciun AWB.</p>'
      }
    `;
    send(ctx.res, 200, rapoarte.pagina(ctx, c.nume, CALE, corp));
  });

  // Importul AWB-urilor dintr-un JSON lipit în pagină.
  //
  // Jobul de noapte va trimite aici exact aceeași structură — ruta e una, ca să
  // nu existe două drumuri prin care datele intră în bază și să se comporte
  // diferit. „Probă uscată" calculează și arată ziua fără să scrie nimic; e
  // modul în care se verifică o zi înainte s-o accepți.
  router.post(`${CALE}/comenzi-aprobate`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const b = ctx.body || {};
    const f = ((b.__files && b.__files.fisier) || [])[0];
    const zi = String(b.zi || "").slice(0, 10);
    const inapoi = `<p><a href="${CALE}">← Comenzi consumabile la zi</a></p>`;
    if (!f || !eData(zi)) {
      return send(ctx.res, 400, rapoarte.pagina(ctx, "Comenzi aprobate", CALE, `<p>Lipsește fișierul sau ziua.</p>${inapoi}`));
    }
    let r;
    try {
      r = await importaComenziAprobate(parseFisier(f.filename, f.data), {
        zi,
        uscat: String(b.uscat || "") === "1",
        userId: ctx.user.id,
        user: ctx.user,
        fisier: f.filename,
      });
    } catch (e) {
      return send(ctx.res, 400, rapoarte.pagina(ctx, "Comenzi aprobate", CALE, `<p>Nu pot citi fișierul: ${esc(e.message)}</p>${inapoi}`));
    }
    if (r.scris) await umpleCosturiLipsa();
    const d = r.detaliu;
    const corp = `
      ${popupDublate(r.dublate)}
      ${inapoi}
      <h1 style="margin-top:0">${r.scris ? "Comenzi aprobate scrise" : "Comenzi aprobate"} — ${dataRo(zi)}</h1>
      <p>${nr(r.comenzi)} comenzi de la ${nr(r.clienti)} clienți${r.anulate ? `, ${r.anulate} rânduri anulate sărite` : ""}.</p>
      ${r.motiv ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">${esc(r.motiv)}</div>` : ""}
      ${
        r.necunoscute.length
          ? `<h2>Produse pe care nu le recunosc</h2>
             <p style="font-size:13px;color:var(--text-muted)">Adaugă un alias pentru fiecare în „Prețuri, aliasuri și costuri manuale”, apoi reîncarcă fișierul.</p>
             ${table(["Numele exact din fișier", "Exemplu de comandă", "Cantitate"], r.necunoscute.map((n) => [`<code>${esc(n.nume)}</code>`, esc(n.awb), nr(n.cantitate)]))}`
          : ""
      }
      ${
        d && d.linii
          ? `<h2>Pe produs</h2>${table(
              ["Produs", "Cantitate", "Preț", "Valoare"],
              d.linii.map((l) => [esc(l.denumire || ""), nr(l.cantitate).toLocaleString("ro-RO"), pretLei(l.pret), money(l.valoare)])
            )}
             <p><strong>Total ${money(d.venit)}</strong>${d.exista_deja ? ` — ziua există deja (sursa „${esc(d.sursa_existenta || "")}”) și se rescrie` : ""}</p>`
          : ""
      }
      ${d && r.scris ? `<p><strong>Scris: ${money(d.venit)}</strong>, ${nr(d.clienti)} clienți. <a href="${CALE}?perioada=custom&de=${zi}&pana=${zi}">Vezi ziua în raport →</a></p>` : ""}
      ${r.comanda ? textComandaZi(r.comanda) : ""}
    `;
    send(ctx.res, 200, rapoarte.pagina(ctx, "Comenzi aprobate", CALE, corp));
  });

  router.post(`${CALE}/awb`, async (ctx) => {
    if (!poateUrca(ctx.user)) return redirect(ctx.res, CALE);
    const b = ctx.body || {};
    let etichete;
    try {
      // Lista poate veni scrisă în casetă sau urcată ca fișier. Fișierul e
      // pentru zilele mari: o zi de 300 de etichete nu încape comod într-un
      // textarea, iar jobul care le aduce lucrează oricum cu un fișier.
      const f = ((b.__files && b.__files.fisier) || [])[0];
      const brut = f && f.data && f.data.length ? f.data.toString("utf8") : String(b.json || "[]");
      etichete = JSON.parse(brut);
      if (!Array.isArray(etichete)) throw new Error("JSON-ul trebuie să fie o listă de etichete");
    } catch (e) {
      return send(
        ctx.res,
        400,
        rapoarte.pagina(ctx, "AWB-uri — JSON greșit", CALE, `<p>Nu pot citi JSON-ul: ${esc(e.message)}</p><p><a href="${CALE}">Înapoi</a></p>`)
      );
    }
    const uscat = String(b.uscat || "") === "1";
    const r = await importaAwb(etichete, { uscat, userId: ctx.user ? ctx.user.id : null, user: ctx.user });
    if (!uscat && r.scris) await umpleCosturiLipsa();

    const corp = `
      ${popupDublate(r.dublate)}
      <p style="margin:0 0 10px"><a href="${CALE}">← Comenzi consumabile la zi</a></p>
      <h1 style="margin-top:0">${uscat ? "Probă uscată" : "Import AWB"} — ${r.awb_uri} expediții din ${nr(
        r.etichete
      )} etichete (${nr(r.colete)} colete), ${r.zile.length} zile</h1>
      <p style="font-size:13px;color:var(--text-muted);margin:-6px 0 12px">
        Ultimele trei cifre ale AWB-ului sunt numărul coletului, iar eticheta fiecărui colet repetă comanda
        întreagă. De-aia se numără o dată pe expediție: altfel o comandă pe 60 de colete ar intra de 60 de ori.
      </p>
      ${r.motiv ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">${esc(r.motiv)}</div>` : ""}
      ${
        r.necunoscute.length
          ? `<h2>Articole pe care nu le recunosc</h2>
             <p style="font-size:13px;color:var(--text-muted)">Până primesc un alias pentru fiecare, ziua nu se scrie — nici parțial. Aliasurile se adaugă în „Prețuri, aliasuri și costuri manuale".</p>
             ${table(["Numele exact de pe etichetă", "Exemplu de AWB", "Cantitate"], r.necunoscute.map((n) => [`<code>${esc(n.nume)}</code>`, esc(n.awb), nr(n.cantitate)]))}`
          : ""
      }
      ${
        r.detaliu.length
          ? `<h2>Zilele</h2>${table(
              ["Ziua", "Expediții", "Colete", uscat ? "Venit calculat" : "Venit scris", uscat ? "Există deja?" : "Clienți"],
              r.detaliu.map((d) => [
                `<strong>${dataRo(d.zi)}</strong>`,
                nr(d.awb_uri),
                nr(d.colete),
                money(d.venit),
                uscat ? (d.exista_deja ? `da, sursa „${esc(d.sursa_existenta || "")}" — se rescrie` : "nu") : nr(d.clienti),
              ])
            )}`
          : ""
      }
      ${
        uscat && r.detaliu.length
          ? r.detaliu
              .map(
                (d) =>
                  `<h3>${dataRo(d.zi)} — pe produs</h3>${table(
                    ["Produs", "Cantitate", "Preț", "Valoare"],
                    d.linii.map((l) => [esc(l.denumire), nr(l.cantitate).toLocaleString("ro-RO"), pretLei(l.pret), money(l.valoare)])
                  )}`
              )
              .join("")
          : ""
      }
      ${nr(r.fara_data) ? `<p style="color:var(--warn)">${nr(r.fara_data)} etichete fără AWB sau fără dată — sărite.</p>` : ""}
      ${(r.comenzi || []).map(textComandaZi).join("")}
    `;
    send(ctx.res, 200, rapoarte.pagina(ctx, uscat ? "Probă uscată AWB" : "Import AWB", CALE, corp));
  });
}

module.exports = {
  importaComenziAprobate,
  citesteComenzi,
  perioadaDin,
  register,
  seed,
  recalculeazaCosturi,
  umpleCosturiLipsa,
  importaAwb,
  ziuaDeRaport,
  comandaZilei,
  planComandaZi,
  poateUrca,
  stocPeProdus,
  CALE_CONFIG,
  // Expuse pentru teste: recunoașterea produsului e piesa de care atârnă jobul
  // de noapte, iar ea se verifică pe cele 419 etichete reale, nu din priviri.
  __test: { cheieExpeditie, grupeazaColete, cheieText, felProdus, codProdus, semnatura, indexeazaProduse, potrivesteProdus, scorPotrivire, costPlauzibil, eCostManual, ziDeComanda, ziDeDesfacut, ziuaLivrarii, eComandaZilei, textComandaZi, azi: null },
};
