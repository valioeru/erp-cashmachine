"use strict";
// Modul Rapoarte — un hub cu rapoarte grupate pe categorii (financiare,
// operaționale, comerciale), fiecare la propriul URL. Toate calculele se fac
// agregat, în SQL: baza reală are mii de facturi importate din SmartBill, iar
// varianta "aduc tot în memorie și calculez în JS" ar face paginile inutilizabile.
const db = require("../lib/db");
const { SUB_STOC, SUB_STOC_PRODUS } = require("../lib/stoc");

// Costul unei linii se ia în calcul doar dacă e credibil. O linie cu preț de
// achiziție de peste cinci ori mai mare decât ce s-a încasat pe ea (plus 100
// de lei, ca să nu se agațe de fleacuri) nu e marjă proastă, e o greșeală de
// date: fie prețul produsului e luat în altă unitate, fie cantitatea de pe
// factură a fost importată strâmb — 1.720 bucăți la 1 leu în loc de o rolă la
// 1.720 de lei. Astfel de linii se numără la „fără cost", exact ca cele fără
// produs identificat, iar rapoartele spun pe față că marja e o estimare în
// plus. Praguri identice cu verificarea „cost de marfă aberant" din
// modules/verificari.js, ca cele două să arate aceleași rânduri.
const cost = require("../lib/cost");
const grup = require("../lib/grup");
const costuri = require("./costuri");
const { ALOC_FACTURA } = require("./alocari");
const cb = require("../lib/comision-baza");
const rez121 = require("../lib/rezultat-121");
const IB = require("../lib/indicatori-bilant");
const { esc, money, layout, table, dataRo, dateleInText } = require("../lib/render");
const { chipuriPerioada } = require("../lib/perioada");
const { send, redirect } = require("../lib/router");

// Subinterogări refolosite: totalul fiecărei facturi (calculat din liniile ei)
// și cât s-a încasat/plătit pe ea. Scrise o singură dată ca să nu divergă
// între rapoarte — dacă se schimbă formula, se schimbă într-un singur loc.
// Netul facturii — fără TVA. Perechea lui, SUB_TOTAL, e cu TVA. Amândouă sunt
// nevoie: banii care intră în cont sunt cu TVA, iar ca să-i arăți fără trebuie
// să-i împarți la raportul net/brut al facturii pe care s-au încasat. O cotă
// fixă de 19% ar minți pe facturile cu cote amestecate sau cu 0%.
const SUB_NET =
  "(SELECT factura_id, SUM(cantitate * pret_unitar) AS net FROM facturi_linii GROUP BY factura_id)";

const SUB_TOTAL =
  "(SELECT factura_id, SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva,0) / 100.0)) AS total FROM facturi_linii GROUP BY factura_id)";
const SUB_PLATIT = "(SELECT factura_id, SUM(suma) AS platit FROM (SELECT * FROM plati WHERE activ = 1) plati GROUP BY factura_id)";

// DE CE toate listele de „ce mai am de plătit / de încasat" exclud statusul
// „platita", nu doar compară totalul cu plățile:
//
// La import, o factură marcată achitată în SmartBill primește status
// „platita", dar NU i se mai naște o plată (vezi comentariul lung din
// modules/import.js — plata inventată pe data facturii strica luna încasării
// și se dubla cu încasarea reală). Banii intră separat, din raportul de
// încasări. Raportul acela există însă doar pentru VÂNZĂRI: la achiziții nu
// avem de unde lua plățile, deci tabelul „plati" e gol pentru ele.
//
// Rezultatul: fiecare factură de furnizor achitată vreodată apărea la
// „de plătit" cu suma întreagă, iar totalul creștea an de an. Pe 19.09.2026
// scadențarul de grup arăta 56,5 milioane de plătit, cu furnizori de 6,5
// milioane în balanță.
//
// Regula, de aici încolo: statusul „platita" înseamnă achitat, indiferent ce
// scrie în tabelul de plăți. Plățile rămân sursa pentru CÂND și CU CÂT s-a
// plătit (cash flow, comisioane); statusul e sursa pentru DACĂ s-a plătit.
// Pentru vânzări cele două spun oricum același lucru, fiindcă acolo statusul
// se recalculează din plăți.

const CATEGORII = [
  {
    titlu: "Financiare",
    descriere: "Bani: ce ai facturat, ce ai încasat, ce mai ai de încasat și când.",
    rapoarte: [
      {
        href: "/rapoarte/balanta",
        nume: "Balanță de verificare (la zi)",
        desc: "Balanță contabilă pe planul de conturi RO, generată automat din documente: solduri inițiale, rulaje, total sume, solduri finale — pe orice perioadă sau zi.",
      },
      {
        href: "/rapoarte/consolidat",
        nume: "Situație consolidată — grup",
        desc: "Cash Machine + Warehouse All adunate, cu facturile dintre ele eliminate. Vânzări, costuri, marjă, solduri — pe firme și pe total grup.",
      },
      {
        href: "/rapoarte/clienti-cheie",
        nume: "Clienți cheie vs. restul",
        desc: "Cât s-a facturat fără TVA, lună cu lună, la Delivery + Cargus, eMAG Retail și Poșta Română față de toți ceilalți — cu sumele și procentele. Fără Negru and Negru, fără BCR Leasing, fără facturile de peste 100.000 de la Warehouse All.",
      },
      {
        href: "/rapoarte/scadentar-grup",
        nume: "Scadențar grup — de încasat & de plătit",
        desc: "Tot ce ai de încasat și de plătit, pe ambele firme, într-o singură fereastră, cu poziția netă pe fiecare zi.",
      },
      {
        href: "/rapoarte/inchide-istoric",
        nume: "Închiderea istoricului vechi",
        desc: "Marchează achitate facturile de dinainte de un prag ales de tine, ca „de încasat” și „de plătit” să arate cât arată balanța. Reversibil, și blochează încasările viitoare pe facturile închise.",
      },
      {
        href: "/rapoarte/comisioane",
        nume: "Comisioane agenți (pe grup)",
        desc: "Vânzările fiecărui agent din ambele firme și comisionul aferent, la încasat sau la facturat.",
      },
      {
        href: "/rapoarte/profit-produs",
        nume: "Profit pe produs (marja reală)",
        desc: "Vânzări nete, costul bunurilor vândute, profit și marjă pe fiecare produs — cu costul real din gestiune, plus produsele vândute în pierdere.",
      },
      {
        href: "/rapoarte/produse-fara-cost",
        nume: "Produse care se vând, dar n-au cost",
        desc: "Pe ele marja iese 100%, adică fals. Ordonate după cât s-au vândut, ca să știi pe care merită să pui prețul de achiziție de mână.",
      },
      {
        href: "/rapoarte/cashflow",
        nume: "Cash flow la zi + proiecție",
        desc: "Cash disponibil azi, intrări/ieșiri așteptate pe scadențe zi cu zi, cu adăugare manuală de plăți/încasări viitoare pentru forecast.",
      },
      {
        href: "/rapoarte/tva",
        nume: "TVA de plată (la zi)",
        desc: "TVA colectată minus TVA deductibilă, în orice moment: pe luna curentă, pe orice perioadă și cumulat la zi.",
      },
      {
        href: "/rapoarte/incasari",
        nume: "Scadențar încasări (pe zile)",
        desc: "Cât ai de încasat în fiecare zi, după scadența facturii. Statusul se poate schimba direct din listă.",
      },
      {
        href: "/rapoarte/restante",
        nume: "Restanțe & vechime (aging)",
        desc: "Facturi neîncasate grupate pe întârziere: nescadente, 1–30, 31–60, 61–90 și peste 90 de zile.",
      },
      { href: "/rapoarte/indicatori", nume: "Indicatori financiari — ochii băncii", desc: "DSO, concentrare clienți, restanțe, trend — cu estimare de sumă finanțabilă și sugestii de îmbunătățire." },
      { href: "/rapoarte/comparatie", nume: "Comparație la zi cu anii trecuți", desc: "1 ianuarie → azi: vânzări, costuri, încasări, clienți — anul curent față de ultimii doi ani." },
      { href: "/rapoarte/incasari?directie=achizitie&interval=sapt_viitoare", nume: "Plăți furnizori (pe zile)", desc: "Cât ai de plătit în fiecare zi din săptămâna/perioada aleasă, cu totaluri pe furnizor." },
      { href: "/rapoarte/vanzari", nume: "Vânzări vs. achiziții", desc: "Evoluția lunară a facturării și diferența dintre vânzări și achiziții." },
      { href: "/rapoarte/parteneri", nume: "Top clienți & furnizori", desc: "Cine aduce cei mai mulți bani și către cine pleacă cei mai mulți." },
      { href: "/rapoarte/furnizori-volume", nume: "Furnizori: volum cumpărat și termen mediu de plată", desc: "Cât am cumpărat de la fiecare furnizor în 2025 și 2026 și la câte zile, în medie, l-am plătit — din SmartBill Conta, pe grup sau pe firmă." },
    ],
  },
  {
    titlu: "Operaționale",
    descriere: "Marfă și execuție: stocuri, comenzi, ce e blocat.",
    rapoarte: [
      { href: "/rapoarte/stocuri", nume: "Situația stocurilor", desc: "Stoc curent pe produs și pe depozit, cu alertă la produsele sub stocul minim." },
      { href: "/rapoarte/miscari-stoc", nume: "Mișcări de stoc pe produs", desc: "Ce a intrat și ce a ieșit din CT-Park pe fiecare produs, pe perioadă, cu defalcarea ieșirilor pe comenzi la click pe produs." },
      { href: "/rapoarte/comenzi", nume: "Comenzi pe status", desc: "Câte comenzi și ce valoare are fiecare stadiu, de la ce agent vin, pe perioada aleasă; plus cele mai vechi nefinalizate." },
      {
        href: "/rapoarte/comenzi-la-zi",
        nume: "Comenzi consumabile la zi (Sameday)",
        desc: "Comenzile zilnice de consumabile, cu venitul, costul și marja pe fiecare zi, pe fiecare produs și pe fiecare client de pe AWB — cu oraș și adresă. Costul vine singur din nomenclator: din rețetă dacă îl facem noi, din ultima intrare de marfă dacă îl cumpărăm. Prețul rămâne înghețat pe linie, deci o creștere de preț nu rescrie istoricul.",
      },
    ],
  },
  {
    titlu: "Producție și profitabilitate",
    descriere: "Ce s-a produs, cât a costat și cu ce marjă se vinde.",
    rapoarte: [
      { href: "/rapoarte/productie", nume: "Ce am produs — pe zile și pe produse", desc: "Marfa intrată în depozit din producție: cantități și cost de producție pe fiecare zi și pe fiecare produs, cu totalul perioadei. Din oficiu luna în curs; intră tot ce s-a produs, și produsele finite, și semifabricatele. Căutare pe produs." },
    ],
  },
  {
    titlu: "Comerciale",
    descriere: "Clienți și vânzare: pipeline, activitate, clienți în risc de pierdere.",
    rapoarte: [
      { href: "/rapoarte/produse-top", nume: "Top produse & marjă pe produs", desc: "Ce se vinde cel mai bine și cu ce marjă — pe toată firma sau pe portofoliul unui agent." },
      { href: "/rapoarte/forecast", nume: "Forecast vânzări", desc: "Proiecție pe următoarele luni din sezonalitatea și trendul istoricului real, cu scenarii pesimist/probabil/optimist și pipeline-ul CRM ponderat." },
      { href: "/rapoarte/agenti", nume: "Profitabilitate pe agent & client", desc: "Venit, marjă (unde există costuri), pipeline și solduri pe fiecare agent — cu detaliu pe clienții lui." },
      {
        href: "/rapoarte/agenti-lunar",
        nume: "Facturări & încasări pe agent, lunar",
        desc: "Cât a facturat și cât a încasat fiecare agent, lună de lună — pe luna curentă, luna trecută, anul curent, anul trecut sau orice perioadă, cu export CSV.",
      },
      { href: "/rapoarte/comenzi-mici", nume: "Comenzi mici pe clienți", desc: "Comenzile sub 500 și sub 1.000 de lei (fără TVA), lună de lună, pe fiecare client, pe tot anul — cu export în Excel." },
      { href: "/rapoarte/pipeline", nume: "Pipeline oportunități", desc: "Valoarea oportunităților deschise pe fiecare stadiu din CRM." },
      { href: "/rapoarte/clienti", nume: "Clienți activi & inactivi", desc: "Cine a cumpărat recent și cine n-a mai cumpărat de mult." },
      {
        href: "/rapoarte/concurenta",
        nume: "Prețurile concurenței — istoric",
        desc: "Tot ce s-a aflat din piață, la vânzare și la achiziție: ce produs, ce concurent, ce preț și la ce dată. Grupat pe produs sau rând cu rând, cu semn la informațiile vechi.",
      },
    ],
  },
];

// Lista lunilor, construită din componente locale (NU din toISOString pe o
// dată locală — asta putea sări o lună în urmă pentru fusurile cu offset
// pozitiv, exact cazul României).
function lunileUltimele(n) {
  const azi = new Date();
  const rez = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(azi.getFullYear(), azi.getMonth() - i, 1);
    rez.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return rez;
}

// Interval de raportare cu preseturi: ultimele N luni, anul curent, anul
// trecut sau o perioadă custom aleasă de om. Folosit de rapoartele cu filtru
// de perioadă, ca toate să se comporte la fel.
function intervalDinQuery(ctx, implicitLuni = 12, presetImplicit = null) {
  const aziStr = azi();
  const an = Number(aziStr.slice(0, 4));
  // „perioada" vine de la presetari (butoane), „luni" din selectul cu ultimele
  // N luni. Cand se apasa o presetare, formularul trimite si selectul — de-aia
  // presetarea are intaietate; selectul conteaza doar cand el a fost schimbat.
  const luniAlese = String(ctx.query.luni || "").trim();
  const presetCerut = String(ctx.query.perioada || "").trim();
  const preset = presetCerut || luniAlese || String(presetImplicit || implicitLuni);
  let deLa;
  let panaLa = aziStr;
  const luna = Number(aziStr.slice(5, 7));
  const ultimaZi = (a, l) => `${a}-${String(l).padStart(2, "0")}-${new Date(Date.UTC(a, l, 0)).getUTCDate()}`;
  if (preset === "luna_curenta") deLa = `${aziStr.slice(0, 7)}-01`;
  else if (preset === "luna_trecuta") {
    const a = luna === 1 ? an - 1 : an;
    const l = luna === 1 ? 12 : luna - 1;
    deLa = `${a}-${String(l).padStart(2, "0")}-01`;
    panaLa = ultimaZi(a, l);
  } else if (preset === "an_curent") deLa = `${an}-01-01`;
  else if (preset === "an_trecut") {
    deLa = `${an - 1}-01-01`;
    panaLa = `${an - 1}-12-31`;
  } else if (preset === "tot") deLa = "2000-01-01";
  else if (preset === "custom") {
    deLa = /^\d{4}-\d{2}-\d{2}$/.test(String(ctx.query.de_la || "")) ? String(ctx.query.de_la) : `${an}-01-01`;
    panaLa = /^\d{4}-\d{2}-\d{2}$/.test(String(ctx.query.pana_la || "")) ? String(ctx.query.pana_la) : aziStr;
  } else {
    const n = Math.min(120, Math.max(1, parseInt(preset, 10) || implicitLuni));
    deLa = lunileUltimele(n)[0] + "-01";
  }
  return { preset, deLa, panaLa };
}

// Aceleasi patru presetari ca peste tot in aplicatie, la un click — plus
// „tot", „ultimele N luni" (specific rapoartelor) si intervalul la alegere.
// Sunt butoane, nu linkuri, ca sa se pastreze singure celelalte campuri ale
// formularului (de exemplu partenerii exclusi din raportul de parteneri).
function selectorPerioada(actiune, interval, extraCampuri = "") {
  const { preset, deLa, panaLa } = interval;
  const luniAltele = [["3", "3 luni"], ["6", "6 luni"], ["12", "12 luni"], ["24", "24 de luni"]];
  const opt = (v, t) => `<option value="${v}"${preset === v ? " selected" : ""}>${t}</option>`;
  return `
    <form class="filtre perioade" method="get" action="${actiune}">
      <span class="perioade-titlu">Perioada</span>
      ${chipuriPerioada(preset)}
      <select name="luni" onchange="this.form.submit()" title="ultimele N luni" class="perioade-select">
        <option value="">ultimele…</option>
        ${luniAltele.map(([v, t]) => opt(v, t)).join("")}
      </select>
      <span class="perioade-custom">
        <input type="date" name="de_la" value="${deLa}">
        <span class="perioade-sageata">→</span>
        <input type="date" name="pana_la" value="${panaLa}">
        <button class="chip${preset === "custom" ? " activ" : ""}" type="submit" name="perioada" value="custom">Aplică</button>
      </span>
      <span class="perioade-interval">${deLa} → ${panaLa}</span>
      ${extraCampuri ? `<span class="perioade-alte">${extraCampuri}</span>` : ""}
    </form>`;
}

function bar(pct, cls) {
  const p = Math.max(0, Math.min(100, pct || 0));
  return `<div class="bar-track"><div class="bar-fill ${cls}" style="width:${p}%"></div></div>`;
}

function azi() {
  return new Date().toISOString().slice(0, 10);
}

// ---- Intervalele scadențarului ---------------------------------------------
// Omul nu se gândește în „următoarele 60 de zile", ci în „săptămâna asta",
// „luna viitoare", „până la final de an". Intervalele se calculează în UTC pe
// șiruri de forma aaaa-ll-zz, ca să nu sară o zi din cauza fusului orar.
const INTERVALE = [
  ["sapt_curenta", "săptămâna curentă"],
  ["sapt_viitoare", "săptămâna viitoare"],
  ["luna_curenta", "luna curentă"],
  ["luna_viitoare", "luna viitoare"],
  ["pana_final_an", "până la final de an"],
  ["zile_30", "următoarele 30 de zile"],
  ["zile_60", "următoarele 60 de zile"],
  ["zile_90", "următoarele 90 de zile"],
  ["custom", "interval ales de mine"],
];

const zi = (d) => new Date(d).toISOString().slice(0, 10);
const plusZile = (s, n) => zi(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10) + n));
// Luni e prima zi a săptămânii: getUTCDay() dă 0 pentru duminică.
const inceputSaptamanii = (s) => {
  const d = new Date(s + "T00:00:00Z");
  return plusZile(s, -((d.getUTCDay() + 6) % 7));
};
const inceputLunii = (s) => s.slice(0, 8) + "01";
const finalLunii = (s) => zi(Date.UTC(+s.slice(0, 4), +s.slice(5, 7), 0));
const lunaUrmatoare = (s) => zi(Date.UTC(+s.slice(0, 4), +s.slice(5, 7), 1));

function calculeazaInterval(cheie, q) {
  const a = azi();
  const custom = (x, implicit) => {
    const v = String((q && q[x]) || "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : implicit;
  };
  switch (cheie) {
    case "sapt_curenta": {
      const de = inceputSaptamanii(a);
      return { deLa: de, panaLa: plusZile(de, 6) };
    }
    case "sapt_viitoare": {
      const de = plusZile(inceputSaptamanii(a), 7);
      return { deLa: de, panaLa: plusZile(de, 6) };
    }
    case "luna_curenta":
      return { deLa: inceputLunii(a), panaLa: finalLunii(a) };
    case "luna_viitoare": {
      const de = lunaUrmatoare(a);
      return { deLa: de, panaLa: finalLunii(de) };
    }
    case "pana_final_an":
      return { deLa: a, panaLa: a.slice(0, 4) + "-12-31" };
    case "zile_30":
      return { deLa: a, panaLa: plusZile(a, 30) };
    case "zile_60":
      return { deLa: a, panaLa: plusZile(a, 60) };
    case "zile_90":
      return { deLa: a, panaLa: plusZile(a, 90) };
    case "custom":
      return { deLa: custom("de_la", a), panaLa: custom("pana_la", plusZile(a, 30)) };
    default:
      return { deLa: a, panaLa: plusZile(a, 60) };
  }
}

// ---- Vechimea documentelor luate în calcul ---------------------------------
// DE CE există pragul ăsta, și de ce e pus implicit pe 12 luni:
//
// Plățile către furnizori nu ajung deocamdată în ERP. Statusul „platita" vine
// din SmartBill doar pentru facturile marcate acolo ca achitate; restul rămân
// „emisa" la nesfârșit, chiar dacă banii au plecat din bancă acum patru ani.
// Fără un prag, „de plătit" aduna fiecare factură de furnizor din 2021 încoace
// și ieșeau 55 de milioane, din care 19,2 doar din două facturi de test de la
// BSI A/S (numere tastate la întâmplare, sume rotunde) și 12,5 din utilajele
// Rovenma plătite în 2022.
//
// Măsurat pe 19.09.2026: 1.172 facturi neplătite, 55,2 milioane în total, dar
// numai 5,3 milioane pe ultimele 12 luni — iar ăsta e ordinul de mărime din
// balanță (furnizori ~6,5 milioane). Deci pragul nu ascunde datorii, ci taie
// ecoul unui istoric pe care ERP-ul nu-l cunoaște.
//
// Nimic nu dispare: ce cade sub prag se arată separat, pe ani, cu suma lui.
// Când intră importul de extrase bancare (task #29) și plățile către furnizori
// devin reale, pragul se poate pune pe „tot istoricul" fără să mintă.
const VECHIMI = [
  ["6", "documente din ultimele 6 luni"],
  ["12", "documente din ultimele 12 luni"],
  ["24", "documente din ultimii 2 ani"],
  ["tot", "tot istoricul (inclusiv facturi vechi, probabil deja plătite)"],
];

// Odata ce istoricul vechi a fost inchis, filtrul pe vechime nu mai are ce
// filtra: tot ce a ramas deschis e de dupa prag. Daca ar ramane pe 12 luni,
// scadentarul ar taia inca o data peste taietura deja facuta si ar arata alta
// cifra decat Financiar sau Consolidat — exact confuzia pe care o reparam.
// Deci: cat timp exista o inchidere activa, implicitul e „tot istoricul"; daca
// inchiderea se anuleaza, filtrul isi reia rolul de la sine.
async function existaInchidereActiva() {
  try {
    const r = await db.prepare("SELECT 1 AS x FROM inchideri_istoric WHERE anulata_la IS NULL LIMIT 1").get();
    return Boolean(r);
  } catch (e) {
    return false;
  }
}

function pragVechime(cheie) {
  if (cheie === "tot") return null;
  const luni = parseInt(cheie, 10);
  const a = azi();
  return zi(Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1 - (luni || 12), +a.slice(8, 10)));
}

// Bara rapoartelor arată doar ce poate deschide omul: cine are doar raportul
// Sameday (Gabi) nu vede o bară de linkuri care-i răspund „Nu ai acces”.
function subnav(activ, user) {
  const poate = (href) => {
    if (!user) return true;
    try {
      return require("../lib/auth").poateAccesa(user, href);
    } catch (e) {
      return true;
    }
  };
  const linkuri = CATEGORII.flatMap((c) => c.rapoarte)
    .filter((r) => poate(r.href))
    .map((r) => `<a href="${r.href}" class="subnav-link${activ === r.href ? " activ" : ""}">${esc(r.nume)}</a>`)
    .join("");
  const toate = poate("/rapoarte") ? `<a href="/rapoarte" class="subnav-link${activ === "/rapoarte" ? " activ" : ""}">Toate rapoartele</a>` : "";
  return `<div class="subnav">${toate}${linkuri}</div>`;
}

function pagina(ctx, titlu, activ, continut) {
  return layout({ user: ctx.user, title: titlu, active: "/rapoarte", body: subnav(activ, ctx.user) + continut });
}

// ===========================================================================
// Balanțele SmartBill Conta — citire, curățare, analiză, comparație multi-an
// ===========================================================================
//
// Banca nu se uită la o singură balanță, ci la aceeași lună pe mai mulți ani
// și la finalurile de an. De-aia tot ce ține de balanțe stă aici, o dată, și e
// folosit de raportul de indicatori — ca să nu diveargă două formule pentru
// aceeași cifră.

// O balanță adevărată are peste o sută de conturi. În același tabel au rămas
// însă și loturi de un singur rând, din încercări de sincronizare cu Conta.
// Dacă intră în comparație, strică toate coloanele (un an ar avea cifra de
// afaceri zero). Le sărim la citire; rămân în „Balanțe istorice", de unde se
// pot șterge cu mâna — nu șterg eu date din spatele omului.
const PRAG_CONTURI_BALANTA = 20;

const LUNI_SCURT = ["ian.", "feb.", "mar.", "apr.", "mai", "iun.", "iul.", "aug.", "sep.", "oct.", "nov.", "dec."];

function lunaScurt(iso) {
  const l = Number(String(iso || "").slice(5, 7));
  return l >= 1 && l <= 12 ? LUNI_SCURT[l - 1] : "";
}

function etichetaLuna(iso) {
  return `${lunaScurt(iso)} ${String(iso || "").slice(0, 4)}`;
}

// „Lună închisă" = balanța merge fix până în ultima zi a lunii. O balanță
// trasă pe 14 septembrie e la zi, dar nu e o lună închisă: n-are ce căuta
// într-o comparație an/an, fiindcă s-ar compara două săptămâni cu o lună.
function esteLunaInchisa(iso) {
  const s = String(iso || "");
  const an = Number(s.slice(0, 4));
  const luna = Number(s.slice(5, 7));
  const zi = Number(s.slice(8, 10));
  if (!an || !luna || !zi) return false;
  return zi === new Date(Date.UTC(an, luna, 0)).getUTCDate();
}

// Câte zile de an acoperă cifrele. Se socotește ÎNTOTDEAUNA de la 1 ianuarie
// până la data balanței, indiferent ce scrie în antetul ei.
//
// De ce: balanțele vin în două feluri. Unele sunt trase cumulat (01.01 → 31.08),
// altele pe o singură lună (01.08 → 31.08). La cele lunare, coloana „Rulaje
// perioada" are doar luna aia, dar „Total sume" e cumulat de la începutul
// anului — și de acolo luăm noi fluxurile (vezi rulaje() mai jos). Deci
// cifrele sunt cumulate în ambele cazuri, iar perioada lor e de la 1 ianuarie.
// Dacă am fi luat intervalul din antet, o balanță pe august ar fi ieșit cu
// 31 de zile și ar fi umflat EBITDA anualizat de opt ori.
function zileDeLaInceputDeAn(panaLa) {
  const s = String(panaLa || "");
  const p = Date.parse(s + "T00:00:00Z");
  const d = Date.parse(s.slice(0, 4) + "-01-01T00:00:00Z");
  if (!isFinite(p) || !isFinite(d) || p < d) return null;
  return Math.round((p - d) / 86400000) + 1;
}

// Soldurile, pe grupe. Se rulează de două ori pe aceeași balanță: o dată pe
// soldurile FINALE și o dată pe cele INIȚIALE (balanța le are pe amândouă).
// Diferența dintre ele e variația din perioadă — de acolo ies fluxurile de cash
// fără să am nevoie de o a doua balanță.
//
// Soldul net al unui cont = debitor − creditor. Pozitiv = activ sau creanță,
// negativ = datorie.
function soldurile(conturi, faza) {
  const b = { capitaluri: 0, datoriiTL: 0, credite519: 0, datoriiCurente: 0, activeImob: 0, activeCirc: 0, stocuri: 0, cash: 0 };
  for (const c of conturi) {
    const cont = String(c.cont || "");
    const g2 = cont.slice(0, 2);
    const cls = cont.charAt(0);
    const netD = faza === "initial" ? Number(c.si_d) - Number(c.si_c) : Number(c.sf_d) - Number(c.sf_c);
    // CONTURILE RECTIFICATIVE SCAD ACTIVUL, NU SE ARUNCĂ.
    //
    // Până la 21.10.2026 aici scria `Math.max(0, netD)` pe clasa 2. Amortizarea
    // (281x) are sold CREDITOR, deci netD negativ, deci max(0, ...) o făcea
    // zero: amortizarea dispărea din socoteală în loc să scadă din imobilizări.
    // La 30.09.2026 asta umfla activul cu 1.734.275,52 lei — raportul arăta
    // 19,76 milioane în loc de 18,02 — și, mai rău, „total activ" nu mai era
    // egal cu „capitaluri + datorii". Un analist de credit vede imediat o
    // balanță care nu se închide, iar raportul de capitaluri proprii pe total
    // activ ieșea 8,4% în loc de 9,2%.
    //
    // Aceeași capcană era pe provizioane și ajustări (39x, 49x, 59x). Ele nu
    // sunt nici active, nici datorii: sunt scăderi din activul pe care îl
    // corectează.
    const eRectificativ = /^(28|29|39|49|59)/.test(cont);
    if (["10", "11", "12"].includes(g2)) b.capitaluri += -netD;
    else if (g2 === "16") b.datoriiTL += Math.max(0, -netD);
    else if (cls === "2") b.activeImob += netD;
    else if (cls === "3") {
      b.activeCirc += netD;
      b.stocuri += netD;
    } else if (cls === "4") {
      if (eRectificativ) b.activeCirc += netD;
      else if (netD > 0) b.activeCirc += netD;
      else b.datoriiCurente += -netD;
    } else if (cls === "5") {
      if (cont.startsWith("519")) {
        // credit pe termen scurt: e datorie curentă, dar e FINANȚARE, nu
        // exploatare — de-aia se ține separat, altfel intră în CFO și-l umflă
        const v = Math.max(0, -netD);
        b.credite519 += v;
        b.datoriiCurente += v;
      } else if (eRectificativ) {
        b.activeCirc += netD;
      } else if (netD >= 0) {
        b.activeCirc += netD;
        if (["51", "53", "54"].includes(g2)) b.cash += netD;
      } else {
        // Cont bancar pe credit = descoperit de cont. E datorie, nu activ
        // negativ: altfel ar scădea și activul, și datoriile, iar bilanțul ar
        // părea mai mic decât e.
        b.datoriiCurente += -netD;
      }
    }
  }
  return b;
}

// Cum se citește o balanță SmartBill Conta.
//
// 1. FLUXURILE se iau din „Total sume" minus „Solduri inițiale", nu din
//    „Rulaje perioada". Motivul e că balanțele vin în două feluri: unele
//    cumulat (01.01 → 31.08), altele pe o singură lună (01.08 → 31.08). La cele
//    lunare, „Rulaje perioada" e doar luna, iar o comparație între opt luni și
//    o lună n-ar însemna nimic. „Total sume" e cumulat de la 1 ianuarie în
//    amândouă, deci scăderea soldurilor inițiale dă exact cumulatul anului.
//    Pentru o balanță deja cumulată, cele două formule dau același număr.
//    Balanțele vechi, trase prin punte, nu au coloanele de total sume — pentru
//    ele se cade înapoi pe rulaje, care la ele sunt oricum cumulate.
//
// 2. Conta închide LUNAR clasele 6 și 7 prin 121, deci pe 6xx/7xx debitul
//    ajunge egal cu creditul și „venituri − cheltuieli" ar ieși mereu zero.
//    Partea adevărată e rulajul care NU e închiderea: la venituri creditul,
//    la cheltuieli debitul.
//
// 3. PROFITUL nu se ia din soldul lui 121, ci din veniturile închise în 121
//    minus cheltuielile perioadei. Diferența contează: dacă rezultatul anului
//    trecut e încă nerepartizat în 121 la 1 ianuarie, soldul final îl conține
//    și el, iar profitul anului iese greșit cu exact suma aia. Pe august 2025,
//    121 avea 644.939,05 lei din 2024 în sold inițial. Soldul rămâne calculat
//    separat, pentru verificare, iar dacă cele două nu se potrivesc, raportul
//    o spune.
function rulaje(c, areTotaluri) {
  return areTotaluri
    ? { d: Number(c.ts_d) - Number(c.si_d), c: Number(c.ts_c) - Number(c.si_c) }
    : { d: Number(c.r_d), c: Number(c.r_c) };
}

function analizeazaBalanta(conturi, zile) {
  const F = soldurile(conturi, "final");
  const I = soldurile(conturi, "initial");
  const areTotaluri = conturi.some((c) => Number(c.ts_d) !== 0 || Number(c.ts_c) !== 0);

  let ca = 0, amortizare = 0, dobanzi = 0, impozit = 0, consumStocuri = 0, cheltuieli = 0, dividende = 0;
  let venitActive = 0, costActive = 0;
  let venituriInchise = 0, profitSold = 0, are121 = false;
  for (const c of conturi) {
    const cont = String(c.cont || "");
    const g2 = cont.slice(0, 2);
    const cls = cont.charAt(0);
    const r = rulaje(c, areTotaluri);
    if (g2 === "70" && !cont.startsWith("709")) ca += r.c;
    if (cont.startsWith("709")) ca -= r.d;
    // „cheltuieli" = tot ce se închide pe DEBITUL lui 121, ca scăderea din
    // venituriInchise (creditul lui 121) să dea exact rezultatul perioadei.
    // Două excepții de cont cu sold invers:
    //  - 609, reduceri comerciale primite: cont de cheltuieli cu sold
    //    CREDITOR, se închide prin 121 pe credit. Debitul lui e închiderea,
    //    nu o cheltuială — numărat aici, profitul ieșea mai mic cu 609.
    //  - 709, reduceri comerciale acordate: cont de venituri cu sold
    //    DEBITOR, se închide prin 121 pe debit (creditul lui e închiderea).
    // Pe august 2026 greșeala era 5.126,48 − 47,68 = 5.078,80 lei.
    if (cls === "6" && !cont.startsWith("609")) cheltuieli += r.d;
    if (cont.startsWith("709")) cheltuieli += r.c;
    if (cont === "121") {
      are121 = true;
      venituriInchise = r.c;
      profitSold = Number(c.sf_c) - Number(c.sf_d);
    }
    // Repartizarile din rezultatul reportat: in practica, dividendele. Conteaza
    // la explicat de ce au scazut capitalurile — una e ca firma a pierdut bani,
    // alta e ca s-au scos bani din ea. Banca intreaba exact asta.
    if (cont.startsWith("117")) dividende += r.d;
    if (cont.startsWith("681")) amortizare += r.d;
    if (cont.startsWith("666")) dobanzi += r.d;
    if (cont.startsWith("691") || cont.startsWith("698")) impozit += r.d;
    // ce trece efectiv prin stoc: materii prime, materiale, mărfuri
    if (cont.startsWith("601") || cont.startsWith("602") || cont.startsWith("607")) consumStocuri += r.d;
    // Vânzarea de active: prețul (7583) și valoarea contabilă a activului cedat
    // (6583). Diferența e un câștig o singură dată, nu activitate — vezi
    // castigActive în lib/indicatori-bilant.js.
    if (cont.startsWith("7583")) venitActive += r.c;
    if (cont.startsWith("6583")) costActive += r.d;
  }
  // PROFITUL NU SE MAI SOCOTEȘTE DIN RULAJE BRUTE.
  //
  // „Venituri închise în 121 minus rulajul debitor al conturilor 6xx" pare
  // corect și nu e: clasele 6 și 7 au, pe lângă închideri, mișcări interne
  // (stornări, treceri dintr-un cont în altul), iar rulajul brut le numără pe
  // toate. Pe nouă luni 2026, Σ7xx creditor era 20.666.093,74 dar în 121 s-au
  // închis 15.874.666,43 — diferența nu e nici profit, nici pierdere.
  // Formula aia dădea 336.205,14 lei în loc de 523.870,90.
  //
  // Adevărul stă în SOLDUL lui 121, după ce te asiguri că rezultatul anului
  // trecut a plecat din el. Soldul e o poziție, nu o sumă de mișcări, deci
  // nu-l poate umfla nicio mișcare internă. Regula, cu tot cu cum s-a greșit
  // prima dată, e scrisă pe larg în lib/rezultat-121.js.
  const r121 = rez121.rezultatPerioadei(conturi);
  const profit = r121 ? r121.rezultat : are121 && areTotaluri ? venituriInchise - cheltuieli : profitSold;

  // Controlul: mișcarea capitalurilor proprii, un drum care nu trece deloc
  // prin 121. Dacă cele două nu duc în același loc, raportul o spune.
  const control = rez121.verificarePeCapitaluri(conturi);
  const nepotrivireProfit = are121 ? control.diferenta : 0;

  // Indicatorii (EBITDA, structura, rotația stocurilor, cash flow-ul) se
  // socotesc în lib/indicatori-bilant.js, cu aceleași formule pe care le
  // folosește și estimarea de final de an.
  return Object.assign(
    IB.indicatoriDin(F, I, { ca, profit, amortizare, dobanzi, impozit, consumStocuri, castigActive: venitActive - costActive }, zile),
    { profitSold, nepotrivireProfit, cheltuieli, dividende, venitActive, costActive }
  );
}

async function balanteAnalizate() {
  const etichete = await db
    .prepare(
      `SELECT eticheta, MIN(data_pana) AS pana, MIN(data_de_la) AS de_la, COUNT(*) AS conturi
         FROM balante_snapshot
        GROUP BY eticheta
       HAVING COUNT(*) >= ${PRAG_CONTURI_BALANTA}
        ORDER BY MIN(data_pana) ASC`
    )
    .all();
  const iesire = [];
  for (const e of etichete) {
    const conturi = await db.prepare("SELECT cont, si_d, si_c, r_d, r_c, ts_d, ts_c, sf_d, sf_c FROM balante_snapshot WHERE eticheta = ?").all(e.eticheta);
    const pana = String(e.pana || "");
    iesire.push({
      eticheta: e.eticheta,
      pana,
      deLa: e.de_la ? String(e.de_la) : null,
      an: Number(pana.slice(0, 4)),
      luna: pana.slice(5, 7),
      nrConturi: Number(e.conturi),
      inchisa: esteLunaInchisa(pana),
      ...analizeazaBalanta(conturi, zileDeLaInceputDeAn(pana)),
    });
  }

  // BALANȚA TRASĂ ÎNAINTE DE VREME. Aceeași capcană reparată în Buget, pe alt
  // drum: pe 14.09 s-a tras din Conta „01.01 → 14.09", dar august nu era postat,
  // deci conținea cifrele până la 31.07. Pe 19.09 s-a tras „01.01 → 31.08", cu
  // august închis. Sortate după perioadă, cea de pe 14.09 vine ultima și pare
  // cea mai proaspătă — iar tabelul lunar arăta un septembrie cu −1.502.072 lei
  // cifră de afaceri și −311.023 lei profit, adică exact cât adusese august, dat
  // înapoi. Un raport de bancă în care ultima lună e pe minus fără motiv.
  //
  // Regula e o proprietate a cifrelor, nu o ghicitoare: ÎNTR-UN AN, CIFRA DE
  // AFACERI CUMULATĂ DE LA 1 IANUARIE NU POATE SĂ SCADĂ. Când scade, balanța e
  // o tragere prematură și se sare peste ea.
  const ignorate = [];
  const bune = [];
  const maximPeAn = new Map();
  for (const b of iesire) {
    const caB = Number(b.ca || 0);
    const maxim = maximPeAn.get(b.an);
    if (maxim && caB < Number(maxim.ca || 0) - 0.01) {
      ignorate.push({ ...b, fataDe: maxim });
      continue;
    }
    if (!maxim || caB >= Number(maxim.ca || 0)) maximPeAn.set(b.an, b);
    bune.push(b);
  }
  bune.ignorate = ignorate;
  return bune;
}

// Rândurile comune ale tabelelor multi-an. Scrise o dată, ca tabelul „la
// aceeași lună" și cel „la final de an" să arate exact aceiași indicatori în
// aceeași ordine — altfel ochiul nu poate sări de la unul la altul.
const RANDURI_BILANT = [
  { grup: "Rezultate" },
  { cheie: "ca", nume: "Cifra de afaceri (rulaj 70x)", fmt: "bani", sens: 1, tinta: "în creștere" },
  { cheie: "ebitda", nume: "EBITDA (fără vânzările de active)", fmt: "semn", sens: 1, tinta: "pozitiv, în creștere" },
  { cheie: "marjaEbitda", nume: "Marja EBITDA", fmt: "proc", sens: 1, tinta: "> 8%", sus: [8, 4] },
  { cheie: "profit", nume: "Profit / (pierdere) — sold 121", fmt: "semn", sens: 1, tinta: "pozitiv" },
  // Câștigul din vânzarea de active e în profit (așa e în contabilitate), dar nu
  // e activitate: se arată separat, ca banca să vadă cât din profit e o dată.
  { cheie: "castigActive", nume: "din care câștig din vânzarea de active (7583 − 6583)", fmt: "bani", sens: 0, tinta: "—" },
  { cheie: "marja", nume: "Marja netă", fmt: "proc", sens: 1, tinta: "> 3%", sus: [3, 0] },

  { grup: "Bilanț" },
  { cheie: "totalActiv", nume: "Total activ", fmt: "bani", sens: 1, tinta: "—" },
  { cheie: "activeImob", nume: "Active imobilizate", fmt: "bani", sens: 0, tinta: "—" },
  { cheie: "activeCirc", nume: "Active circulante", fmt: "bani", sens: 1, tinta: "—" },
  { cheie: "stocuri", nume: "din care stocuri", fmt: "bani", sens: 0, tinta: "—" },
  { cheie: "cash", nume: "Cash (51x + 53x)", fmt: "bani", sens: 1, tinta: "—" },
  { cheie: "capitaluri", nume: "Capitaluri proprii", fmt: "semn", sens: 1, tinta: "pozitive, în creștere" },
  { cheie: "datoriiFin", nume: "Datorii financiare (16x + 519)", fmt: "bani", sens: -1, tinta: "—" },
  { cheie: "datoriiCurente", nume: "Datorii curente", fmt: "bani", sens: -1, tinta: "—" },
  { cheie: "totalDatorii", nume: "Total datorii", fmt: "bani", sens: -1, tinta: "—" },
  { cheie: "capitalLucru", nume: "Capital de lucru (circulante − datorii curente)", fmt: "semn", sens: 1, tinta: "pozitiv" },

  { grup: "Structura și riscul — ce se uită banca" },
  { cheie: "equityRatio", nume: "Equity ratio (capitaluri ÷ total activ)", fmt: "proc", sens: 1, tinta: "≥ 30%", sus: [30, 20] },
  { cheie: "indatorare", nume: "Grad de îndatorare (datorii ÷ activ)", fmt: "proc", sens: -1, tinta: "≤ 60%", jos: [60, 80] },
  { cheie: "leverage", nume: "Leverage (total datorii ÷ capitaluri)", fmt: "rata", sens: -1, tinta: "≤ 2,0", jos: [2, 3] },
  { cheie: "gearing", nume: "Gearing (datorie netă ÷ capitaluri)", fmt: "proc", sens: -1, tinta: "≤ 100%", jos: [100, 150] },
  { cheie: "datorieBrutaEbitda", nume: "Datorie brută ÷ EBITDA (anualizat)", fmt: "rata", sens: -1, tinta: "≤ 3,5", jos: [3.5, 4.5] },
  { cheie: "datorieNetaEbitda", nume: "Datorie netă ÷ EBITDA (anualizat)", fmt: "rata", sens: -1, tinta: "≤ 3,0", jos: [3, 4] },
  { cheie: "acoperireDobanda", nume: "Acoperirea dobânzii (EBIT ÷ dobânzi)", fmt: "rata", sens: 1, tinta: "≥ 3,0", sus: [3, 1.5] },
  { cheie: "lichiditate", nume: "Lichiditate curentă", fmt: "rata", sens: 1, tinta: "≥ 1,20", sus: [1.2, 1] },
  { cheie: "rotatieStoc", nume: "Rotația stocurilor (ori pe an)", fmt: "rata", sens: 1, tinta: "cât mai mare" },
  { cheie: "zileStoc", nume: "Zile de stoc", fmt: "zile", sens: -1, tinta: "cât mai puține" },

  { grup: "Cash flow (metoda indirectă)" },
  { cheie: "cfo", nume: "Cash flow din exploatare (CFO)", fmt: "semn", sens: 1, tinta: "pozitiv" },
  { cheie: "cfi", nume: "Cash flow din investiții (CFI)", fmt: "semn", sens: 0, tinta: "—" },
  { cheie: "cff", nume: "Cash flow din finanțare (CFF)", fmt: "semn", sens: 0, tinta: "—" },
  { cheie: "variatieCash", nume: "Variația de cash în perioadă", fmt: "semn", sens: 1, tinta: "—" },
];

const GOL = '<span style="color:var(--text-muted)">—</span>';

// Semaforul unui indicator. „sus" = mai mult e mai bine, „jos" = mai puțin e
// mai bine; fiecare are pragul bun și pragul de atenție.
function semafor(v, r) {
  const p = r.sus || r.jos;
  if (!p) return "";
  const [bun, avert] = p;
  const stare = r.sus ? (v >= bun ? 0 : v >= avert ? 1 : 2) : v <= bun ? 0 : v <= avert ? 1 : 2;
  return ` <span class="badge ${["verde", "galben", "rosu"][stare]}">${["bun", "atenție", "slab"][stare]}</span>`;
}

function celulaBilant(a, r) {
  if (!a) return GOL;
  const v = a[r.cheie];
  if (v === null || v === undefined || !isFinite(v)) return GOL;
  if (r.fmt === "bani") return money(v);
  if (r.fmt === "semn") return `<span style="color:${v >= 0 ? "var(--success)" : "var(--danger)"}">${money(v)}</span>` + semafor(v, r);
  if (r.fmt === "proc") return `${v.toFixed(1)}%` + semafor(v, r);
  if (r.fmt === "rata") return `${v.toFixed(2)}` + semafor(v, r);
  if (r.fmt === "zile") return `${Math.round(v)} zile` + semafor(v, r);
  return String(v);
}

// Rândurile unui tabel multi-an: titlurile de grup ocupă un rând propriu, ca
// tabelul de douăzeci și ceva de linii să se citească pe capitole.
function randuriBilant(seturi, extra) {
  const nrExtra = extra ? extra.nr : 0;
  return RANDURI_BILANT.map((r) =>
    r.grup
      ? [
          `<strong style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted)">${esc(r.grup)}</strong>`,
          ...Array(seturi.length + nrExtra).fill(""),
        ]
      : [`<strong>${esc(r.nume)}</strong>`, ...seturi.map((s) => celulaBilant(s, r)), ...(extra ? extra.celule(r) : [])]
  );
}

// Diferența dintre două coloane. Culoarea urmează sensul indicatorului: la
// datorii, „mai puțin" e verde, nu roșu.
function deltaBilant(nou, vechi, r) {
  if (!nou || !vechi) return GOL;
  const a = nou[r.cheie];
  const b = vechi[r.cheie];
  if (a === null || b === null || a === undefined || b === undefined || !isFinite(a) || !isFinite(b) || b === 0) return GOL;
  const p = ((a - b) / Math.abs(b)) * 100;
  if (!isFinite(p)) return GOL;
  const semn = p > 0 ? "+" : "";
  const bun = r.sens === 0 ? null : r.sens > 0 ? p >= 0 : p <= 0;
  const culoare = bun === null ? "var(--text-muted)" : bun ? "var(--success)" : "var(--danger)";
  return `<span style="color:${culoare}">${semn}${p.toFixed(1)}%</span>`;
}

// Estimarea anului în curs: IB.estimeazaAnul (lib/indicatori-bilant.js). Din
// 16.11.2026 are toți indicatorii, nu doar rezultatele — regula e scrisă acolo.
//
// Nota de sub tabelul de final de an spune cum s-a făcut fiecare parte a
// coloanei estimate, cu sumele ei. Fără ea, coloana ar arăta ca o balanță
// adevărată, iar banca ar citi-o ca atare.
function notaEstimare(e, ref) {
  const factor = e.liniar
    ? `12 ÷ ${Number(ref.luna)} luni — pro-rata liniară, fiindcă n-am aceeași lună în niciun an încheiat cu care să măsor sezonul`
    : `factorul mediu de sezon ${e.factor.toFixed(2)}, măsurat pe ${esc(e.aniFactor.join(" și "))} (cât din anul întreg se făcuse până la aceeași lună)`;
  const castig = Number(ref.castigActive) || 0;
  const marja = (ref.ca > 0 ? ((ref.profit - castig) / ref.ca) * 100 : 0).toFixed(1);
  const faraCastig = Math.abs(castig) > 0.005
    ? ` Câștigul din vânzarea de active (${money(castig)}) s-a făcut o dată: intră o singură dată în profitul anului și deloc în EBITDA.`
    : "";
  const miscari = [
    e.profitRamas >= 0
      ? `profitul rămas de făcut până la 31 decembrie (${money(e.profitRamas)}) intră în capitaluri`
      : `pierderea estimată pe restul anului (${money(-e.profitRamas)}) scade capitalurile`,
  ];
  if (e.amortizareRamasa > 0.005) miscari.push(`amortizarea rămasă (${money(e.amortizareRamasa)}) scade imobilizările`);
  const generat = e.profitRamas + e.amortizareRamasa;
  miscari.push(
    generat >= 0
      ? `banii făcuți așa (${money(generat)}) se socotesc folosiți la plata datoriilor curente${
          e.inCash > 0.005 ? `, până la ${money(e.platit)}; restul de ${money(e.inCash)} rămâne în cash` : ""
        }`
      : `ce lipsește (${money(-generat)}) se socotește acoperit din datorii curente`
  );
  const ultima = miscari.pop();
  return `<p style="font-size:12px;color:var(--text-muted)">Estimarea ${e.an}. <strong>Fluxurile anului</strong> — cifra de afaceri, EBITDA, profitul, dobânzile, amortizarea, consumul de stocuri — sunt cele realizate până la ${esc(
    etichetaLuna(ref.pana)
  )} (cifra de afaceri ${money(ref.ca)}) × ${factor}. Profitul din activitate păstrează deci marja realizată până acum (${marja}%).${faraCastig} <strong>Bilanțul</strong> rămâne cel de la ${esc(
    dataRo(ref.pana)
  )}: activele nu mai cresc anul ăsta, iar creditele, stocurile, creanțele și cash-ul rămân cum sunt. Se mișcă doar ce trebuie ca bilanțul să se închidă: ${miscari.join(", ")}, iar ${ultima}. Indicatorii de structură și cash flow-ul ies din bilanțul ăsta, cu aceleași formule ca pe balanțele reale.</p>`;
}

// ===========================================================================
// Partea scrisă a dosarului: prezentarea firmei și comentariul indicatorilor
// ===========================================================================
//
// Un dosar de credit are două jumătăți. Tabelele sunt una; cealaltă e ce scrii
// lângă ele. Analistul de credit vede cifrele oricum — ce nu vede e dacă omul
// din fața lui le înțelege. De-aia partea asta nu înfrumusețează nimic: spune
// cifra așa cum e, spune ce se vede în date despre cauza ei, și lasă loc gol
// exact unde urmează angajamentul, fiindcă ăla nu-l poate scrie decât omul.
//
// Regula pe care am ținut-o: NICIO propoziție generată aici nu spune ceva ce
// nu se poate citi din balanțele încărcate. Unde cauza nu se vede în cifre,
// scrie „[de completat]", nu o inventez. Un dosar în care banca prinde o
// înfloritură devine un dosar în care banca verifică tot restul de două ori.

const TEXTE_BANCA = [
  {
    cheie: "prezentare",
    eticheta: "Prezentarea firmei",
    ajutor: "Ce face firma, de când, pentru cine. Se scrie o dată și rămâne — apare la începutul fiecărui raport.",
    randuri: 14,
    implicit: `[NUMELE FIRMEI] este o companie românească cu activitate în [domeniul de activitate], înființată în [anul], cu sediul în [localitate].

CE FACEM
[Două-trei rânduri: ce produce și ce distribuie firma, pentru ce fel de clienți, pe ce piețe.]

CLIENȚII ȘI PIAȚA
[Câți clienți activi avem, ce fel de clienți sunt, dacă lucrăm pe contracte-cadru sau pe comenzi punctuale, cum arată cererea în piața noastră.]

CAPACITATE ȘI OAMENI
[Spații, utilaje, capacitate de producție, număr de angajați, certificări.]

CE NE DIFERENȚIAZĂ
[De ce cumpără clienții de la noi și nu de la concurență.]

CE S-A ÎNTÂMPLAT ÎN ULTIMII DOI ANI
[Cu cifre: investiții făcute, contracte câștigate sau pierdute, schimbări de piață, de ce arată indicatorii așa cum arată.]`,
  },
  {
    cheie: "masuri",
    eticheta: "Măsurile pe care ni le asumăm",
    ajutor: "Ce faceți concret, cu sume și termene. Tabelul de mai jos vă dă pârghiile uzuale — aici se scrie ce alegeți dintre ele.",
    randuri: 10,
    implicit: `[Pentru fiecare indicator sub țintă, scrie ce faceți concret, cu cifră și cu termen. Un plan fără sume și fără date nu convinge pe nimeni.]

Exemplu de formă, nu de conținut:
— Reducerea stocului cu [sumă] lei până la [dată], prin [ce anume].
— Aport de capital de [sumă] lei până la [dată], din [sursa].
— Renegocierea termenului de plată cu [furnizor] de la [x] la [y] zile.`,
  },
  {
    cheie: "concluzie",
    eticheta: "Ce cerem băncii",
    ajutor: "Produsul, suma, termenul, garanțiile propuse și la ce folosesc banii.",
    randuri: 8,
    implicit: `SOLICITARE
[Ce produs: linie de capital de lucru / factoring / credit de investiții. Ce sumă. Pe ce termen.]

LA CE FOLOSESC BANII
[Concret: ce se finanțează și ce efect are asupra cifrelor de mai sus.]

GARANȚII PROPUSE
[Ce putem pune.]

DE CE NE PUTEM PERMITE RAMBURSAREA
[Din ce se rambursează, cu cifre.]`,
  },
];

// VÂNZĂRILE DE ACTIVE NU SUNT CLIENȚI. Vali, 16.11.2026: „Scoate din top
// clienți BCR și Negru, sunt vânzări de active spot.” Activele vândute firmelor
// astea (BCR Leasing, Negru & Negru) au factură de vânzare, deci intrau în
// topul clienților și în concentrare. Dar nu sunt clienți care cumpără din nou:
// în dosarul de credit ar arăta un portofoliu mai împărțit decât e. Administratorul îi trece pe lista asta din pagină; ei
// ies din top și din bazele procentelor, iar sub tabel se spune cine a ieșit și
// cu ce sumă — banca vede de ce lipsesc, nu pare că i-am ascuns.
const CHEIE_ACTIVE = "banca_vanzari_active";

async function parteneriVanzariActive() {
  const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get(CHEIE_ACTIVE).catch(() => null);
  let v = [];
  try {
    v = JSON.parse((r && r.valoare) || "[]");
  } catch (e) {
    v = [];
  }
  return Array.isArray(v) ? [...new Set(v.map((x) => parseInt(x, 10)).filter((x) => x > 0))] : [];
}

// Numele venite din importuri vechi au uneori entitățile HTML scrise ca text
// („NEGRU &amp; NEGRU BIO”), iar esc() le mai scapă o dată. În rapoartele
// pentru bancă numele apare curat.
function numeCurat(v) {
  return String(v == null ? "" : v)
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

async function citesteTexteBanca() {
  const iesire = {};
  for (const t of TEXTE_BANCA) {
    const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = ?").get("banca_" + t.cheie);
    iesire[t.cheie] = r && r.valoare !== null && r.valoare !== undefined ? String(r.valoare) : "";
  }
  return iesire;
}

// Textul liber scris de om, redat ca text — nu ca HTML. Dacă cineva lipește
// acolo o etichetă, se vede eticheta, nu se execută.
function textLiber(t) {
  const curat = String(t || "").trim();
  if (!curat) return "";
  return curat
    .split(/\n{2,}/)
    .map((p) => `<p style="white-space:pre-wrap;margin:0 0 10px">${esc(p)}</p>`)
    .join("");
}

function procent(v, z) {
  return v === null || v === undefined || !isFinite(v) ? "—" : v.toFixed(z === undefined ? 1 : z) + "%";
}

function rata(v) {
  return v === null || v === undefined || !isFinite(v) ? "—" : v.toFixed(2);
}

// Cât s-a schimbat față de aceeași lună a anului trecut, în cuvinte.
function evolutie(acum, inainte, formator) {
  if (!isFinite(acum) || !isFinite(inainte) || inainte === 0) return "";
  const p = ((acum - inainte) / Math.abs(inainte)) * 100;
  const sens = p >= 0 ? "în creștere" : "în scădere";
  return ` (${formator(inainte)} anul trecut, ${sens} cu ${Math.abs(p).toFixed(1)}%)`;
}

// Comentariul propriu-zis. Pentru fiecare indicator: ce arată cifra, ce se
// vede în date despre cauză, ce pârghii există. Angajamentul rămâne gol.
function comentariulIndicatorilor(ref, prec, perioada, top1, numeTop1) {
  if (!ref) return [];
  const c = [];
  const bani = (v) => money(v);
  const pune = (x) => c.push(x);

  // --- Rezultate ---------------------------------------------------------
  pune({
    nume: "EBITDA și marja EBITDA",
    valoare: `${bani(ref.ebitda)} · ${procent(ref.marjaEbitda)}`,
    tinta: "pozitiv, marjă peste 8%",
    bun: ref.ebitda > 0 && (ref.marjaEbitda === null || ref.marjaEbitda >= 8),
    ceArata: `La ${perioada}, EBITDA e ${bani(ref.ebitda)}${prec ? evolutie(ref.ebitda, prec.ebitda, bani) : ""}, adică ${procent(
      ref.marjaEbitda
    )} din cifra de afaceri. Din EBITDA se plătesc dobânzile și se rambursează creditul, deci ăsta e numărul din care banca dimensionează finanțarea.`,
    deCe:
      prec && isFinite(prec.ca) && prec.ca > 0
        ? Math.abs((ref.ca - prec.ca) / prec.ca) < 0.1 && ref.ebitda < prec.ebitda
          ? `Cifra de afaceri e practic la fel ca anul trecut (${bani(ref.ca)} față de ${bani(
              prec.ca
            )}), deci diferența nu vine din volum, ci din costuri. [De completat: ce anume a crescut — materie primă, energie, transport, personal — și cu cât.]`
          : ref.ca < prec.ca && ref.ebitda < prec.ebitda
          ? `Cifra de afaceri a scăzut de la ${bani(prec.ca)} la ${bani(ref.ca)}, iar marja a urmat-o. [De completat: ce clienți sau ce produse au lipsit față de anul trecut.]`
          : `[De completat: ce a determinat evoluția asta.]`
        : "[De completat: ce a determinat nivelul actual.]",
    parghii: "Prețul de vânzare, mixul de produse, costul de achiziție (vezi ofertele comparate în Procurement), cheltuielile fixe.",
  });

  pune({
    nume: "Rezultatul perioadei",
    valoare: bani(ref.profit),
    tinta: "pozitiv",
    bun: ref.profit > 0,
    ceArata: `Rezultatul la ${perioada} e ${bani(ref.profit)}${prec ? evolutie(ref.profit, prec.profit, bani) : ""}, la o cifră de afaceri de ${bani(
      ref.ca
    )} și cheltuieli de ${bani(ref.cheltuieli)}.${
      Math.abs(Number(ref.castigActive) || 0) > 0.005
        ? ` Din el, ${bani(ref.castigActive)} e câștigul din vânzarea de active, care s-a făcut o dată și nu se repetă; din activitate rămân ${bani(ref.profit - ref.castigActive)}.`
        : ""
    }`,
    deCe:
      ref.profit < 0
        ? `Diferența dintre EBITDA (${bani(ref.ebitda)}) și rezultat vine din amortizare ${bani(ref.amortizare)}, dobânzi ${bani(
            ref.dobanzi
          )} și impozit ${bani(ref.impozit)}. Amortizarea nu e un ban care pleacă din cont; dobânda, da. [De completat: dacă pierderea e din cauze cu termen — investiție amortizată, contract pierdut, preț de materie primă — spune care și până când.]`
        : "",
    parghii: "Marja operațională, costul finanțării, ritmul de amortizare al investițiilor recente.",
  });

  // --- Structura capitalului ---------------------------------------------
  const scadereCapital = prec && isFinite(prec.capitaluri) ? prec.capitaluri - ref.capitaluri : null;
  pune({
    nume: "Equity ratio (capitaluri proprii ÷ total activ)",
    valoare: procent(ref.equityRatio),
    tinta: "≥ 30%",
    bun: ref.equityRatio !== null && ref.equityRatio >= 30,
    ceArata: `Capitalurile proprii sunt ${bani(ref.capitaluri)} la un activ total de ${bani(ref.totalActiv)}, adică ${procent(
      ref.equityRatio
    )}. Asta arată cât din firmă e finanțat din bani proprii și cât din bani împrumutați.`,
    deCe:
      scadereCapital !== null && scadereCapital > 0
        ? `Față de anul trecut, capitalurile au scăzut cu ${bani(scadereCapital)}.${
            ref.dividende > 0
              ? ` Din aceasta, ${bani(
                  ref.dividende
                )} sunt repartizări din rezultatul reportat (dividende) făcute în perioada curentă — bani scoși din firmă, nu pierduți de ea. Restul e rezultatul perioadei.`
              : " [De completat: din ce provine scăderea.]"
          }`
        : "",
    parghii:
      "Capitalizarea profitului în loc de distribuire, aport de capital de la asociați, împrumut subordonat de la asociați (banca îl tratează aproape ca pe capital dacă e subordonat contractual).",
  });

  pune({
    nume: "Gradul de îndatorare: leverage, gearing și datorie ÷ EBITDA (brută și netă)",
    valoare: `leverage ${rata(ref.leverage)} · gearing ${procent(ref.gearing, 0)} · datorie brută/EBITDA ${rata(ref.datorieBrutaEbitda)} · datorie netă/EBITDA ${rata(ref.datorieNetaEbitda)}`,
    tinta: "leverage ≤ 2,0 · gearing ≤ 100% · datorie brută/EBITDA ≤ 3,5 · datorie netă/EBITDA ≤ 3,0",
    bun: ref.leverage !== null && ref.leverage <= 2 && ref.datorieNetaEbitda !== null && ref.datorieNetaEbitda <= 3,
    ceArata: `Datoriile financiare sunt ${bani(ref.datoriiFin)}, cash-ul ${bani(ref.cash)}, deci datoria netă e ${bani(
      ref.datorieNeta
    )}. Raportată la EBITDA anualizat (${bani(ref.ebitdaAnual)}), datoria brută dă ${rata(ref.datorieBrutaEbitda)}, iar cea netă ${rata(
      ref.datorieNetaEbitda
    )}. Ăsta e indicatorul pe care banca îl scrie ca angajament în contract.`,
    deCe:
      prec && isFinite(prec.datoriiFin)
        ? `Datoriile financiare au evoluat de la ${bani(prec.datoriiFin)} la ${bani(ref.datoriiFin)}, iar EBITDA de la ${bani(
            prec.ebitda
          )} la ${bani(ref.ebitda)}. Raportul se mișcă din amândouă. [De completat: la ce au folosit banii împrumutați și ce aduc înapoi.]`
        : "",
    parghii: "Refacerea EBITDA, rambursare din surplusul de numerar, eliberarea banilor blocați în stocuri și creanțe, reeșalonare pe termen mai lung.",
  });

  pune({
    nume: "Acoperirea dobânzii (EBIT ÷ dobânzi)",
    valoare: rata(ref.acoperireDobanda),
    tinta: "≥ 3,0",
    bun: ref.acoperireDobanda !== null && ref.acoperireDobanda >= 3,
    ceArata:
      ref.dobanzi > 0
        ? `Câștigul operațional acoperă de ${rata(ref.acoperireDobanda)} ori dobânzile plătite în perioadă (${bani(ref.dobanzi)}).`
        : "Nu sunt cheltuieli cu dobânzi în perioadă.",
    deCe: "",
    parghii: "Costul creditelor existente, ponderea finanțării în total, nivelul EBITDA.",
  });

  // --- Capitalul de lucru -------------------------------------------------
  pune({
    nume: "Lichiditatea curentă",
    valoare: rata(ref.lichiditate),
    tinta: "≥ 1,20",
    bun: ref.lichiditate !== null && ref.lichiditate >= 1.2,
    ceArata: `Activele circulante sunt ${bani(ref.activeCirc)}, datoriile curente ${bani(ref.datoriiCurente)}, deci raportul e ${rata(
      ref.lichiditate
    )}. Sub 1 înseamnă că ce se încasează și se vinde în următorul an nu acoperă ce e de plătit în același interval.`,
    deCe:
      ref.lichiditate !== null && ref.lichiditate < 1.2
        ? `Capitalul de lucru e ${bani(ref.capitalLucru)}, iar în stocuri stau ${bani(ref.stocuri)}${
            prec && isFinite(prec.stocuri) ? evolutie(ref.stocuri, prec.stocuri, bani) : ""
          }. [De completat: ce parte din stoc e marfă care se mișcă și ce parte e blocată.]`
        : "",
    parghii: "Reducerea stocului lent, încasarea creanțelor vechi, mutarea unei părți din creditul pe termen scurt pe termen lung.",
  });

  pune({
    nume: "Rotația stocurilor",
    valoare: ref.rotatieStoc !== null ? `${rata(ref.rotatieStoc)} ori/an · ${Math.round(ref.zileStoc)} zile` : "—",
    tinta: "cât mai multe rotații, cât mai puține zile",
    bun: prec && isFinite(prec.zileStoc) && isFinite(ref.zileStoc) ? ref.zileStoc <= prec.zileStoc : true,
    ceArata:
      ref.zileStoc !== null && ref.zileStoc !== undefined
        ? `Marfa stă în medie ${Math.round(ref.zileStoc)} de zile${
            prec && isFinite(prec.zileStoc) ? ` (${Math.round(prec.zileStoc)} anul trecut)` : ""
          }, pe un stoc mediu de ${bani(ref.stocMediu)} și un consum de ${bani(ref.consumStocuri)} în perioadă.`
        : "Nu se poate calcula: nu sunt consumuri de materii, materiale sau mărfuri în perioadă.",
    deCe:
      prec && isFinite(prec.zileStoc) && isFinite(ref.zileStoc) && ref.zileStoc > prec.zileStoc
        ? `Zilele de stoc au crescut cu ${Math.round(ref.zileStoc - prec.zileStoc)}. Fiecare zi în plus înseamnă aproximativ ${bani(
            ref.consumStocuri && ref.zile ? (ref.consumStocuri / ref.zile) : 0
          )} blocați. [De completat: ce a determinat creșterea — aprovizionare în avans, marfă care nu s-a vândut, schimbare de mix.]`
        : "",
    parghii: "Lichidarea stocului lent, comenzi mai mici și mai dese, negocierea termenelor cu furnizorii.",
  });

  // --- Cash flow -----------------------------------------------------------
  pune({
    nume: "Cash flow din exploatare (CFO)",
    valoare: bani(ref.cfo),
    tinta: "pozitiv, apropiat de EBITDA",
    bun: ref.cfo > 0,
    ceArata: `Activitatea a produs ${bani(ref.cfo)} numerar în perioadă, față de un EBITDA de ${bani(
      ref.ebitda
    )}. Diferența dintre cele două arată cât din câștig a rămas blocat în creanțe și stocuri în loc să ajungă în cont.`,
    deCe: "",
    parghii: "Termenele de încasare, nivelul stocului, termenele de plată la furnizori.",
  });

  // --- Concentrarea -------------------------------------------------------
  if (isFinite(top1) && top1 > 0) {
    pune({
      nume: "Concentrarea pe primul client",
      valoare: procent(top1, 0),
      tinta: "< 30%",
      bun: top1 < 30,
      ceArata: `Primul client${numeTop1 ? ` (${numeTop1})` : ""} înseamnă ${procent(
        top1,
        0
      )} din vânzările ultimelor douăsprezece luni. Dependența de un singur client e primul risc pe care îl notează analistul.`,
      deCe: "",
      parghii: "Diversificarea portofoliului, contracte-cadru cu clienții mari, pipeline-ul comercial.",
    });
  }

  return c;
}

function sectiuneComentariu(comentarii) {
  if (!comentarii.length) return "";
  const subTinta = comentarii.filter((x) => !x.bun);
  return `
    <h2>Comentariul indicatorilor</h2>
    <p style="font-size:12px;color:var(--text-muted);max-width:900px">Fiecare cifră de mai jos e luată din balanțele contabile încărcate în ERP. Unde cauza se vede în date, e scrisă; unde nu, e lăsat loc marcat cu paranteze drepte — acolo se completează cu ce știe firma, nu cu ce sună bine.</p>
    ${comentarii
      .map(
        (x) => `
      <div style="border-left:3px solid ${x.bun ? "var(--success)" : "var(--warn)"};padding:2px 0 2px 14px;margin:0 0 18px;max-width:900px">
        <h3 style="margin:0 0 4px;font-size:14px">${esc(x.nume)} — <span style="font-weight:400">${x.valoare}</span> <span style="font-size:12px;color:var(--text-muted)">(țintă: ${esc(
          x.tinta
        )})</span></h3>
        <p style="margin:0 0 6px">${x.ceArata}</p>
        ${x.deCe ? `<p style="margin:0 0 6px"><strong>De ce:</strong> ${x.deCe}</p>` : ""}
        ${x.parghii ? `<p style="margin:0;font-size:13px;color:var(--text-muted)"><strong>Pârghii:</strong> ${esc(x.parghii)}</p>` : ""}
      </div>`
      )
      .join("")}
    ${
      subTinta.length
        ? `<h2>Plan de măsuri</h2>
    ${table(
      ["Indicator sub țintă", "Unde suntem", "Ținta băncii", "Ce facem, concret"],
      subTinta.map((x) => [
        `<strong>${esc(x.nume)}</strong>`,
        x.valoare,
        `<span style="font-size:12px;color:var(--text-muted)">${esc(x.tinta)}</span>`,
        `<span style="color:var(--text-muted)">[de completat: acțiunea, suma, termenul, cine răspunde]</span>`,
      ])
    )}`
        : ""
    }`;
}

function register(router) {
  // ---- Hub -------------------------------------------------------------
  router.get("/rapoarte", async (ctx) => {
    const continut = CATEGORII.map(
      (c) => `
      <h2>${esc(c.titlu)}</h2>
      <p style="color:var(--text-muted);font-size:13px;margin:-4px 0 12px">${esc(c.descriere)}</p>
      <div class="rapoarte-grid">
        ${c.rapoarte
          .map(
            (r) => `<a class="raport-card" href="${r.href}">
              <div class="raport-nume">${esc(r.nume)}</div>
              <div class="raport-desc">${esc(r.desc)}</div>
            </a>`
          )
          .join("")}
      </div>`
    ).join("");
    send(ctx.res, 200, pagina(ctx, "Rapoarte", "/rapoarte", continut));
  });

  // ---- Financiar: scadențar încasări pe zile ---------------------------
  // Scadențarul pe zile. Filtrele s-au refăcut pe 19.09.2026, după ce Vali a
  // arătat trei lucruri stricate deodată:
  //
  // 1. Bifa „include scadențele depășite" nu se putea scoate. Un checkbox
  //    nebifat pur și simplu nu se trimite, iar codul citea `vechi !== "0"` —
  //    adică lipsa parametrului însemna „pornit". Se debifa, se apăsa Aplică,
  //    și se întorcea bifată. Acum e listă cu valori explicite: ce alegi, aia
  //    ajunge în adresă.
  // 2. Nu se putea alege o fereastră omenească. „următoarele 60 de zile" nu e
  //    felul în care se gândește cineva la scadențe; „săptămâna viitoare" și
  //    „până la final de an" sunt. Vezi INTERVALE.
  // 3. Sume dublate. Alea NU erau un defect de afișare: în bază chiar există
  //    aceeași factură de două-trei ori (CSHMUPA0038 apărea cu trei id-uri
  //    diferite, aceeași zi, aceeași sumă). Se repară în Verificări →
  //    „Facturi de vânzare cu același număr de document", nu aici; raportul
  //    doar le pune una sub alta, cinstit.
  router.get("/rapoarte/incasari", async (ctx) => {
    const directie = ctx.query.directie === "achizitie" ? "achizitie" : "vanzare";
    const cheieInterval = INTERVALE.some(([k]) => k === ctx.query.interval) ? ctx.query.interval : "zile_60";
    const { deLa, panaLa } = calculeazaInterval(cheieInterval, ctx.query);
    // Explicit „1"/„0", ca alegerea să nu depindă de un parametru lipsă.
    const includeVechi = String(ctx.query.vechi ?? "1") !== "0";
    const cheieVechime = VECHIMI.some(([k]) => k === ctx.query.vechime) ? ctx.query.vechime : (await existaInchidereActiva()) ? "tot" : "12";
    const prag = pragVechime(cheieVechime);
    const sortare = ["zi", "suma"].includes(ctx.query.sort) ? ctx.query.sort : "zi";
    const vedere = ctx.query.vedere === "lista" ? "lista" : "zile";
    const aziStr = azi();

    const facturi = await db
      .prepare(
        `SELECT f.id, f.serie, f.numar, f.document_extern, f.data_emiterii, f.data_scadenta, f.status, f.moneda,
                p.id AS partener_id, p.nume AS partener_nume,
                COALESCE(l.total, 0) AS total,
                COALESCE(pl.platit, 0) AS platit,
                COALESCE(l.total, 0) - COALESCE(pl.platit, 0) AS restant
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
         WHERE f.directie = ? AND f.status NOT IN ('anulata','ciorna','platita') AND f.intercompany = 0
           AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
           AND (f.data_scadenta <= ? OR f.data_scadenta = '' OR f.data_scadenta IS NULL)
           AND (CAST(? AS TEXT) = '' OR COALESCE(f.data_emiterii, f.data_scadenta, '') = '' OR COALESCE(f.data_emiterii, f.data_scadenta) >= CAST(? AS TEXT))
         ORDER BY f.data_scadenta ASC, f.id ASC`
      )
      .all(directie, panaLa, prag || "", prag || "");

    const peZi = new Map();
    let totalRestant = 0;
    let totalDepasit = 0;
    const retinute = [];
    for (const f of facturi) {
      const scad = (f.data_scadenta || "").slice(0, 10);
      const depasita = Boolean(scad) && scad < aziStr;
      if (depasita && !includeVechi) continue;
      // Cu „doar din interval" cerut, ce e scadent înainte de începutul
      // ferestrei nu mai are ce căuta în total.
      if (!includeVechi && scad && scad < deLa) continue;
      retinute.push(f);
      const cheie = scad || "(fără scadență)";
      if (!peZi.has(cheie)) peZi.set(cheie, { zi: cheie, depasita, facturi: [], suma: 0 });
      const g = peZi.get(cheie);
      g.facturi.push(f);
      g.suma += Number(f.restant);
      totalRestant += Number(f.restant);
      if (depasita) totalDepasit += Number(f.restant);
    }
    // Facturile fără scadență (există în export — 158 în istoricul real) merg
    // la finalul listei, nu la început: altfel un singur document mare fără
    // dată domină raportul și ascunde ce chiar e scadent zilele astea.
    const grupuri = [...peZi.values()].sort((a, b) => {
      const aFara = a.zi === "(fără scadență)";
      const bFara = b.zi === "(fără scadență)";
      if (aFara !== bFara) return aFara ? 1 : -1;
      if (sortare === "suma") return b.suma - a.suma;
      return a.zi < b.zi ? -1 : a.zi > b.zi ? 1 : 0;
    });
    const maxZi = Math.max(1, ...grupuri.map((g) => g.suma));

    const eticheta = directie === "achizitie" ? "de plătit" : "de încasat";
    const optInterval = INTERVALE.map(([k, t]) => `<option value="${k}"${cheieInterval === k ? " selected" : ""}>${esc(t)}</option>`).join("");
    const optVechime = VECHIMI.map(([k, t]) => `<option value="${k}"${cheieVechime === k ? " selected" : ""}>${esc(t)}</option>`).join("");

    const randDocument = (f) => {
      const scad = (f.data_scadenta || "").slice(0, 10);
      const depasita = Boolean(scad) && scad < aziStr;
      return `
        <td><a href="/facturi/${f.id}">${esc(f.document_extern || `${f.serie}-${f.numar}`)}</a></td>
        <td><a href="/parteneri/${f.partener_id}">${esc(f.partener_nume)}</a></td>
        <td>${money(f.total)}</td>
        <td>${money(f.platit)}</td>
        <td><strong>${money(f.restant)}</strong></td>
        <td>
          <form method="post" action="/rapoarte/incasari/status" class="status-form">
            <input type="hidden" name="factura_id" value="${f.id}">
            <input type="hidden" name="redirect" value="${esc(ctx.req.url)}">
            <select name="actiune" onchange="this.form.submit()">
              <option value="">${f.status === "platita_partial" ? "achitat parțial" : "neachitat"}${depasita ? " · depășit" : ""}</option>
              <option value="incasata">→ marchează achitat integral</option>
              <option value="amana">→ amână scadența cu 30 de zile</option>
              <option value="anulata">→ anulează documentul</option>
            </select>
          </form>
          <form method="post" action="/rapoarte/incasari/status" class="status-form" style="margin-top:4px">
            <input type="hidden" name="factura_id" value="${f.id}">
            <input type="hidden" name="redirect" value="${esc(ctx.req.url)}">
            <input type="hidden" name="actiune" value="scadenta">
            <input type="date" name="scadenta" value="${esc(scad)}" onchange="this.form.submit()" title="Setează scadența">
          </form>
        </td>`;
    };

    // Vederea „listă": un singur tabel, deci se poate sorta după orice coloană
    // cu un click pe antet (scriptul global din layout). Pe zile nu se putea:
    // fiecare zi era propriul tabel.
    const vedereLista = () =>
      `<table class="table"><thead><tr><th>Scadența</th><th>Document</th><th>${directie === "achizitie" ? "Furnizor" : "Client"}</th><th>Total</th><th>Achitat</th><th>Rest</th><th>Status</th></tr></thead><tbody>` +
      retinute
        .slice()
        .sort((a, b) => (sortare === "suma" ? Number(b.restant) - Number(a.restant) : String(a.data_scadenta || "9999").localeCompare(String(b.data_scadenta || "9999"))))
        .map((f) => {
          const scad = (f.data_scadenta || "").slice(0, 10);
          const depasita = Boolean(scad) && scad < aziStr;
          return `<tr><td>${scad ? (depasita ? `<span class="badge rosu">${esc(scad)}</span>` : esc(scad)) : '<span class="badge gri">fără scadență</span>'}</td>${randDocument(f)}</tr>`;
        })
        .join("") +
      `</tbody></table>`;

    const continut = `
      <div class="cards">
        <div class="card"><div class="label">Total ${eticheta}</div><div class="value">${money(totalRestant)}</div></div>
        <div class="card"><div class="label">Din care depășit (scadență trecută)</div><div class="value" style="color:var(--danger)">${money(totalDepasit)}</div></div>
        <div class="card"><div class="label">Documente</div><div class="value">${retinute.length}</div></div>
      </div>

      <form class="filtre" method="get" action="/rapoarte/incasari">
        <select name="directie" onchange="this.form.submit()">
          <option value="vanzare"${directie === "vanzare" ? " selected" : ""}>Încasări de la clienți</option>
          <option value="achizitie"${directie === "achizitie" ? " selected" : ""}>Plăți către furnizori</option>
        </select>
        <select name="interval" onchange="this.form.submit()">${optInterval}</select>
        ${cheieInterval === "custom" ? `<input type="date" name="de_la" value="${esc(deLa)}"><input type="date" name="pana_la" value="${esc(panaLa)}">` : ""}
        <select name="vechi" onchange="this.form.submit()">
          <option value="1"${includeVechi ? " selected" : ""}>cu scadențele depășite</option>
          <option value="0"${includeVechi ? "" : " selected"}>doar din intervalul ales</option>
        </select>
        <select name="vechime" onchange="this.form.submit()">${optVechime}</select>
        <select name="sort" onchange="this.form.submit()">
          <option value="zi"${sortare === "zi" ? " selected" : ""}>ordonat pe zile</option>
          <option value="suma"${sortare === "suma" ? " selected" : ""}>ordonat după sumă</option>
        </select>
        <select name="vedere" onchange="this.form.submit()">
          <option value="zile"${vedere === "zile" ? " selected" : ""}>grupat pe zile</option>
          <option value="lista"${vedere === "lista" ? " selected" : ""}>listă (sortabilă din antet)</option>
        </select>
        <button class="btn small" type="submit">Aplică</button>
      </form>
      <p style="font-size:12px;color:var(--text-muted);margin-top:-6px">
        Fereastra: ${esc(deLa)} → ${esc(panaLa)}${prag ? ` · documente emise după ${esc(prag)}` : " · tot istoricul"}.
      </p>

      ${
        directie === "achizitie" && retinute.length
          ? (() => {
              const peFurnizor = new Map();
              for (const f of retinute) {
                if (!peFurnizor.has(f.partener_id)) peFurnizor.set(f.partener_id, { nume: f.partener_nume, id: f.partener_id, suma: 0, nr: 0 });
                const g = peFurnizor.get(f.partener_id);
                g.suma += Number(f.restant);
                g.nr++;
              }
              const listaF = [...peFurnizor.values()].sort((a, b) => b.suma - a.suma);
              return `<h2>Total pe furnizor în perioada selectată</h2>` + table(
                ["Furnizor", "Documente", "Total de plătit"],
                listaF.map((x) => [`<a href="/parteneri/${x.id}">${esc(x.nume)}</a>`, x.nr, money(x.suma)]),
                { total: ["Total", String(retinute.length), money(totalRestant)] }
              );
            })()
          : ""
      }

      ${
        retinute.length === 0
          ? `<p>Nimic ${eticheta} în intervalul selectat.</p>`
          : vedere === "lista"
          ? vedereLista()
          : grupuri
              .map(
                (g) => `
        <div class="zi-bloc${g.depasita ? " depasita" : ""}">
          <div class="zi-antet">
            <div class="zi-data">${esc(g.zi)}${
                  g.depasita ? ' <span class="badge rosu">depășit</span>' : g.zi === aziStr ? ' <span class="badge galben">azi</span>' : ""
                }</div>
            <div class="zi-suma">${money(g.suma)}</div>
          </div>
          ${bar((g.suma / maxZi) * 100, g.depasita ? "rosu" : "verde")}
          <table class="table" style="margin-top:10px">
            <tr><th>Document</th><th>${directie === "achizitie" ? "Furnizor" : "Client"}</th><th>Total</th><th>Achitat</th><th>Rest</th><th>Status</th></tr>
            ${g.facturi.map((f) => `<tr>${randDocument(f)}</tr>`).join("")}
          </table>
        </div>`
              )
              .join("")
      }
      <p style="font-size:12px;color:var(--text-muted);margin-top:18px">
        „Depășit” nu e un status stocat, ci se calculează automat din scadență față de ziua curentă — așa nu poate rămâne niciodată nesincronizat.
        Statusul stocat pe factură (neachitat / achitat parțial / achitat / anulat) se schimbă din coloana Status.
        Dacă vezi același document de două ori, nu e afișarea: chiar e de două ori în bază — <a href="/verificari">Verificări</a> le listează.
      </p>
    `;
    send(ctx.res, 200, pagina(ctx, `Scadențar ${directie === "achizitie" ? "plăți" : "încasări"}`, "/rapoarte/incasari", continut));
  });

  router.post("/rapoarte/incasari/status", async (ctx) => {
    const id = parseInt(ctx.body.factura_id, 10);
    const actiune = String(ctx.body.actiune || "");
    const inapoi = String(ctx.body.redirect || "/rapoarte/incasari");
    if (!id || !actiune) return redirect(ctx.res, inapoi);

    const f = await db
      .prepare(
        `SELECT f.id, f.data_scadenta, COALESCE(l.total,0) AS total, COALESCE(pl.platit,0) AS platit
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
         WHERE f.id = ?`
      )
      .get(id);
    if (!f) return redirect(ctx.res, inapoi);

    if (actiune === "incasata") {
      const rest = Number(f.total) - Number(f.platit);
      if (rest > 0.005) {
        await db
          .prepare("INSERT INTO plati (factura_id, suma, data, metoda, observatii) VALUES (?, ?, ?, 'manual', ?)")
          .run(id, rest, azi(), `Marcat achitat din scadențar de ${ctx.user ? ctx.user.nume : "utilizator"}`);
      }
      await db.prepare("UPDATE facturi SET status = 'platita' WHERE id = ?").run(id);
    } else if (actiune === "anulata") {
      await db.prepare("UPDATE facturi SET status = 'anulata' WHERE id = ?").run(id);
    } else if (actiune === "scadenta") {
      // 158 de facturi din exportul SmartBill n-au scadență completată —
      // câmpul de dată din raport permite setarea ei fără să deschizi factura.
      const noua = String(ctx.body.scadenta || "").trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(noua)) await db.prepare("UPDATE facturi SET data_scadenta = ? WHERE id = ?").run(noua, id);
    } else if (actiune === "amana") {
      const baza = f.data_scadenta && f.data_scadenta >= azi() ? f.data_scadenta.slice(0, 10) : azi();
      const noua = new Date(baza + "T00:00:00Z");
      noua.setUTCDate(noua.getUTCDate() + 30);
      await db.prepare("UPDATE facturi SET data_scadenta = ? WHERE id = ?").run(noua.toISOString().slice(0, 10), id);
    }
    redirect(ctx.res, inapoi);
  });

  // ---- Financiar: restanțe cu vechime (aging) --------------------------
  router.get("/rapoarte/restante", async (ctx) => {
    const directie = ctx.query.directie === "achizitie" ? "achizitie" : "vanzare";
    const facturi = await db
      .prepare(
        `SELECT f.id, f.serie, f.numar, f.document_extern, f.data_emiterii, f.data_scadenta,
                p.id AS partener_id, p.nume AS partener_nume,
                COALESCE(l.total,0) - COALESCE(pl.platit,0) AS restant
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
         WHERE f.directie = ? AND f.status NOT IN ('anulata','necunoscut','platita') AND f.intercompany = 0 AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
         ORDER BY f.data_scadenta ASC`
      )
      .all(directie);

    const aziStr = azi();
    const intervale = [
      { nume: "Nescadente încă", test: (z) => z === null || z < 0, suma: 0, nr: 0, cls: "verde" },
      { nume: "1–30 zile întârziere", test: (z) => z !== null && z >= 0 && z <= 30, suma: 0, nr: 0, cls: "galben" },
      { nume: "31–60 zile", test: (z) => z !== null && z > 30 && z <= 60, suma: 0, nr: 0, cls: "galben" },
      { nume: "61–90 zile", test: (z) => z !== null && z > 60 && z <= 90, suma: 0, nr: 0, cls: "rosu" },
      { nume: "Peste 90 de zile", test: (z) => z !== null && z > 90, suma: 0, nr: 0, cls: "rosu" },
    ];
    const perPartener = new Map();
    const detalii = [];
    for (const f of facturi) {
      const scad = (f.data_scadenta || "").slice(0, 10);
      const zileInt = scad ? Math.floor((Date.parse(aziStr) - Date.parse(scad)) / 86400000) : null;
      const rest = Number(f.restant);
      const interval = intervale.find((i) => i.test(zileInt)) || intervale[0];
      interval.suma += rest;
      interval.nr++;
      if (!perPartener.has(f.partener_id))
        perPartener.set(f.partener_id, { nume: f.partener_nume, id: f.partener_id, suma: 0, nr: 0, celMaiVechi: null });
      const pp = perPartener.get(f.partener_id);
      pp.suma += rest;
      pp.nr++;
      if (zileInt !== null && (pp.celMaiVechi === null || zileInt > pp.celMaiVechi)) pp.celMaiVechi = zileInt;
      if (zileInt !== null && zileInt > 0) detalii.push({ f, rest, zileInt });
    }
    detalii.sort((a, b) => b.zileInt - a.zileInt);
    const topPartener = [...perPartener.values()].sort((a, b) => b.suma - a.suma).slice(0, 20);
    const totalRestant = intervale.reduce((s, i) => s + i.suma, 0);
    const maxInterval = Math.max(1, ...intervale.map((i) => i.suma));

    const continut = `
      <form class="filtre" method="get" action="/rapoarte/restante">
        <select name="directie" onchange="this.form.submit()">
          <option value="vanzare"${directie === "vanzare" ? " selected" : ""}>De încasat de la clienți</option>
          <option value="achizitie"${directie === "achizitie" ? " selected" : ""}>De plătit către furnizori</option>
        </select>
      </form>
      <div class="cards">
        <div class="card"><div class="label">Total deschis</div><div class="value">${money(totalRestant)}</div></div>
        <div class="card"><div class="label">Documente deschise</div><div class="value">${facturi.length}</div></div>
        <div class="card"><div class="label">Parteneri implicați</div><div class="value">${perPartener.size}</div></div>
      </div>

      <h2>Vechimea sumelor (aging)</h2>
      <div class="chart">
        ${intervale
          .map(
            (i) => `<div class="chart-row">
              <div class="chart-label" style="width:auto">${esc(i.nume)}</div>
              <div class="chart-bars">${bar((i.suma / maxInterval) * 100, i.cls)}</div>
              <div class="chart-values">${money(i.suma)} · ${i.nr} doc.</div>
            </div>`
          )
          .join("")}
      </div>

      <h2>Parteneri cu cele mai mari solduri</h2>
      ${table(
        ["Partener", "Sold", "Documente", "Cea mai veche întârziere"],
        topPartener.map((p) => [
          `<a href="/parteneri/${p.id}">${esc(p.nume)}</a>`,
          money(p.suma),
          p.nr,
          p.celMaiVechi !== null && p.celMaiVechi > 0
            ? `<span class="badge ${p.celMaiVechi > 60 ? "rosu" : "galben"}">${p.celMaiVechi} zile</span>`
            : "—",
        ])
      )}

      <h2>Documente cu scadența depășită ${detalii.length > 100 ? "(primele 100, cele mai vechi)" : ""}</h2>
      ${table(
        ["Document", "Partener", "Scadență", "Întârziere", "Rest"],
        detalii.slice(0, 100).map((d) => [
          `<a href="/facturi/${d.f.id}">${esc(d.f.document_extern || `${d.f.serie}-${d.f.numar}`)}</a>`,
          `<a href="/parteneri/${d.f.partener_id}">${esc(d.f.partener_nume)}</a>`,
          esc((d.f.data_scadenta || "").slice(0, 10)) || "—",
          `<span class="badge ${d.zileInt > 60 ? "rosu" : "galben"}">${d.zileInt} zile</span>`,
          money(d.rest),
        ])
      )}
    `;
    send(ctx.res, 200, pagina(ctx, "Restanțe & vechime", "/rapoarte/restante", continut));
  });

  // ---- Financiar: vânzări vs. achiziții --------------------------------
  router.get("/rapoarte/vanzari", async (ctx) => {
    const interval = intervalDinQuery(ctx, 12);
    const { deLa, panaLa } = interval;
    // lista lunilor din interval (max 48, ca graficul să rămână lizibil)
    const luni = [];
    {
      let [a, l] = [Number(deLa.slice(0, 4)), Number(deLa.slice(5, 7))];
      const [aF, lF] = [Number(panaLa.slice(0, 4)), Number(panaLa.slice(5, 7))];
      while ((a < aF || (a === aF && l <= lF)) && luni.length < 48) {
        luni.push(`${a}-${String(l).padStart(2, "0")}`);
        l++;
        if (l > 12) {
          l = 1;
          a++;
        }
      }
    }

    const randuri = await db
      .prepare(
        `SELECT f.directie, SUBSTR(f.data_emiterii, 1, 7) AS luna, COALESCE(SUM(l.total), 0) AS valoare, COUNT(*) AS nr
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         WHERE f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ? AND f.data_emiterii <= ?
         GROUP BY f.directie, SUBSTR(f.data_emiterii, 1, 7)`
      )
      .all(deLa, panaLa);

    const perLuna = Object.fromEntries(luni.map((l) => [l, { vanzari: 0, achizitii: 0, nrV: 0 }]));
    let totalV = 0;
    let totalA = 0;
    for (const r of randuri) {
      const v = Number(r.valoare || 0);
      if (!perLuna[r.luna]) continue;
      if (r.directie === "achizitie") {
        perLuna[r.luna].achizitii += v;
        totalA += v;
      } else {
        perLuna[r.luna].vanzari += v;
        perLuna[r.luna].nrV += Number(r.nr);
        totalV += v;
      }
    }
    const maxLuna = Math.max(1, ...luni.map((l) => Math.max(perLuna[l].vanzari, perLuna[l].achizitii)));

    const continut = `
      ${selectorPerioada("/rapoarte/vanzari", interval)}
      <div class="cards">
        <div class="card"><div class="label">Vânzări</div><div class="value">${money(totalV)}</div></div>
        <div class="card"><div class="label">Achiziții</div><div class="value">${money(totalA)}</div></div>
        <div class="card"><div class="label">Diferență</div><div class="value">${money(totalV - totalA)}</div></div>
        <div class="card"><div class="label">Medie vânzări / lună</div><div class="value">${money(totalV / luni.length)}</div></div>
      </div>

      <h2>Evoluție lunară</h2>
      <div class="chart">
        ${luni
          .map(
            (l) => `<div class="chart-row">
              <div class="chart-label">${esc(l)}</div>
              <div class="chart-bars">
                ${bar((perLuna[l].vanzari / maxLuna) * 100, "verde")}
                ${bar((perLuna[l].achizitii / maxLuna) * 100, "rosu")}
              </div>
              <div class="chart-values">${money(perLuna[l].vanzari)} / ${money(perLuna[l].achizitii)}</div>
            </div>`
          )
          .join("")}
      </div>
      <p style="font-size:12px;color:var(--text-muted)">Bară verde = vânzări, bară roșie = achiziții (sume cu TVA).</p>

      <h2>Detaliu pe luni</h2>
      ${table(
        ["Luna", "Vânzări", "Facturi emise", "Achiziții", "Diferență"],
        luni
          .slice()
          .reverse()
          .map((l) => [esc(l), money(perLuna[l].vanzari), perLuna[l].nrV, money(perLuna[l].achizitii), money(perLuna[l].vanzari - perLuna[l].achizitii)])
      )}
    `;
    send(ctx.res, 200, pagina(ctx, "Vânzări vs. achiziții", "/rapoarte/vanzari", continut));
  });


  // ---- GRUP: situație financiară consolidată -----------------------------
  // Cash Machine + Warehouse All lucrează ca o singură afacere: aceiași
  // clienți, aceiași furnizori, aceiași oameni de vânzări. Raportul le
  // adună, dar ELIMINĂ facturile dintre ele — altfel același leu ar fi
  // numărat de două ori (venit la una, cost la cealaltă), iar cifra de
  // afaceri a grupului ar fi umflată artificial.
  router.get("/rapoarte/consolidat", async (ctx) => {
    const interval = intervalDinQuery(ctx, 12);
    const { deLa, panaLa } = interval;
    const firme = await grup.listaFirmeOperationale();

    async function cifre(filtruFirma) {
      const q = async (sql, ...args) => (await db.prepare(sql).get(...args)) || {};
      const vanzari = await q(
        `SELECT COALESCE(SUM(n.net),0) AS net, COALESCE(SUM(t.total),0) AS total, COUNT(*) AS nr
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN (SELECT factura_id, SUM(cantitate*pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n ON n.factura_id=f.id
         JOIN ${SUB_TOTAL} t ON t.factura_id=f.id
         WHERE f.directie='vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.data_emiterii >= ? AND f.data_emiterii <= ? ${filtruFirma.sql}`,
        deLa, panaLa, ...filtruFirma.args
      );
      const achizitii = await q(
        `SELECT COALESCE(SUM(n.net),0) AS net, COALESCE(SUM(t.total),0) AS total, COUNT(*) AS nr
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN (SELECT factura_id, SUM(cantitate*pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n ON n.factura_id=f.id
         JOIN ${SUB_TOTAL} t ON t.factura_id=f.id
         WHERE f.directie='achizitie' AND f.status NOT IN ('anulata','ciorna') AND f.data_emiterii >= ? AND f.data_emiterii <= ? ${filtruFirma.sql}`,
        deLa, panaLa, ...filtruFirma.args
      );
      const incasari = await q(
        `SELECT COALESCE(SUM(pl.suma),0) AS s FROM (SELECT * FROM plati WHERE activ = 1) pl JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id=pl.factura_id
         WHERE f.directie='vanzare' AND f.status NOT IN ('anulata','ciorna') AND pl.data >= ? AND pl.data <= ? ${filtruFirma.sql}`,
        deLa, panaLa, ...filtruFirma.args
      );
      const plati = await q(
        `SELECT COALESCE(SUM(pl.suma),0) AS s FROM (SELECT * FROM plati WHERE activ = 1) pl JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id=pl.factura_id
         WHERE f.directie='achizitie' AND f.status NOT IN ('anulata','ciorna') AND pl.data >= ? AND pl.data <= ? ${filtruFirma.sql}`,
        deLa, panaLa, ...filtruFirma.args
      );
      // soldurile sunt "la zi", nu pe perioadă
      const solduri = await db
        .prepare(
          `SELECT f.directie, COALESCE(SUM(COALESCE(l.total,0)-COALESCE(pl.platit,0)),0) AS sold
           FROM (SELECT * FROM facturi WHERE activ = 1) f
           LEFT JOIN ${SUB_TOTAL} l ON l.factura_id=f.id
           LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id=f.id
           WHERE f.status NOT IN ('anulata','necunoscut','platita') AND COALESCE(l.total,0)-COALESCE(pl.platit,0) > 0.5 ${filtruFirma.sql}
           GROUP BY f.directie`
        )
        .all(...filtruFirma.args);
      const sV = solduri.find((x) => x.directie === "vanzare") || { sold: 0 };
      const sA = solduri.find((x) => x.directie === "achizitie") || { sold: 0 };
      return {
        vanzariNet: Number(vanzari.net), vanzariTotal: Number(vanzari.total), nrVanzari: Number(vanzari.nr),
        achizitiiNet: Number(achizitii.net), achizitiiTotal: Number(achizitii.total),
        incasari: Number(incasari.s), plati: Number(plati.s),
        deIncasat: Number(sV.sold), dePlatit: Number(sA.sold),
      };
    }

    const peFirma = [];
    for (const f of firme) peFirma.push({ firma: f, c: await cifre({ sql: " AND f.firma_id = ?", args: [f.id] }) });
    const totalGrup = await cifre({ sql: " AND f.intercompany = 0", args: [] });
    const intercompany = await cifre({ sql: " AND f.intercompany = 1", args: [] });

    const rand = (eticheta, camp, semnBun = 1) => [
      eticheta,
      ...peFirma.map((x) => money(x.c[camp])),
      `<strong>${money(totalGrup[camp])}</strong>`,
      `<span style="color:var(--text-muted)">${money(intercompany[camp])}</span>`,
    ];

    const marjaGrup = totalGrup.vanzariNet - totalGrup.achizitiiNet;
    const marjaPct = totalGrup.vanzariNet > 0 ? (marjaGrup / totalGrup.vanzariNet) * 100 : 0;

    const continut = `
      ${selectorPerioada("/rapoarte/consolidat", interval)}

      <div class="cards">
        <div class="card"><div class="label">Vânzări grup (net, fără TVA)</div><div class="value">${money(totalGrup.vanzariNet)}</div></div>
        <div class="card"><div class="label">Costuri grup (achiziții, net)</div><div class="value">${money(totalGrup.achizitiiNet)}</div></div>
        <div class="card"><div class="label">Marjă brută grup</div><div class="value" style="color:${marjaGrup >= 0 ? "var(--success)" : "var(--danger)"}">${money(marjaGrup)} <span style="font-size:14px">(${marjaPct.toFixed(1)}%)</span></div></div>
        <div class="card"><div class="label">De încasat − de plătit</div><div class="value">${money(totalGrup.deIncasat - totalGrup.dePlatit)}</div></div>
      </div>

      ${
        intercompany.vanzariNet > 0
          ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">
              În perioada aleasă, firmele grupului și-au facturat reciproc <strong>${money(intercompany.vanzariNet)}</strong> (net).
              Suma NU intră în totalul grupului — la nivel de grup nu s-a creat valoare, banul doar s-a mutat dintr-un buzunar în altul.
              O vezi separat în ultima coloană, ca să știi cât e volumul intern.
            </div>`
          : ""
      }

      <h2>Situația pe firme și consolidat</h2>
      ${table(
        ["Indicator", ...peFirma.map((x) => esc(x.firma.nume)), "TOTAL GRUP", "din care intern (eliminat)"],
        [
          rand("Vânzări (net, fără TVA)", "vanzariNet"),
          rand("Vânzări (cu TVA)", "vanzariTotal"),
          rand("Achiziții (net)", "achizitiiNet"),
          rand("Încasări efective", "incasari"),
          rand("Plăți efective", "plati"),
          rand("De încasat de la clienți (la zi)", "deIncasat"),
          rand("De plătit către furnizori (la zi)", "dePlatit"),
        ]
      )}
      <p style="font-size:12px;color:var(--text-muted)">
        Coloanele pe firme arată tot ce a facturat fiecare, inclusiv către cealaltă firmă din grup.
        Coloana TOTAL GRUP e consolidată: adună firmele și scade facturile dintre ele.
        Partenerii (clienți și furnizori) și angajații sunt comuni pe tot grupul — o singură listă, un singur istoric.
      </p>
    `;
    send(ctx.res, 200, pagina(ctx, "Situație consolidată — grupul de firme", "/rapoarte/consolidat", continut));
  });

  // ---- GRUP: de încasat și de plătit, într-o singură fereastră ------------
  router.get("/rapoarte/scadentar-grup", async (ctx) => {
    const aziStr = azi();
    const cheieInterval = INTERVALE.some(([k]) => k === ctx.query.interval) ? ctx.query.interval : "zile_30";
    const { deLa, panaLa } = calculeazaInterval(cheieInterval, ctx.query);
    const cheieVechime = VECHIMI.some(([k]) => k === ctx.query.vechime) ? ctx.query.vechime : (await existaInchidereActiva()) ? "tot" : "12";
    const prag = pragVechime(cheieVechime);

    const randuri = await db
      .prepare(
        `SELECT f.id, f.directie, f.serie, f.numar, f.document_extern, f.data_scadenta, f.data_emiterii,
                fi.nume AS firma_nume, p.id AS partener_id, p.nume AS partener_nume,
                COALESCE(l.total,0) - COALESCE(pl.platit,0) AS rest
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN parteneri p ON p.id = f.partener_id
         LEFT JOIN firme fi ON fi.id = f.firma_id
         LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
         WHERE f.status NOT IN ('anulata','necunoscut','platita') AND f.intercompany = 0 AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
         ORDER BY (f.data_scadenta IS NULL OR f.data_scadenta = ''), f.data_scadenta ASC`
      )
      .all();

    // Documentul e „vechi" după data emiterii, nu după scadență: o factură din
    // 2022 rămasă fără scadență completată nu trebuie să scape de prag.
    const dataDoc = (r) => String(r.data_emiterii || r.data_scadenta || "").slice(0, 10);
    const eVechi = (r) => prag !== null && dataDoc(r) !== "" && dataDoc(r) < prag;
    const recente = randuri.filter((r) => !eVechi(r));
    const vechi = randuri.filter(eVechi);

    const deIncasat = recente.filter((r) => r.directie === "vanzare");
    const dePlatit = recente.filter((r) => r.directie === "achizitie");
    const sum = (l) => l.reduce((s, r) => s + Number(r.rest), 0);
    const restant = (l) => l.filter((r) => r.data_scadenta && r.data_scadenta < aziStr);
    const inOrizont = (l) => l.filter((r) => r.data_scadenta && r.data_scadenta >= deLa && r.data_scadenta <= panaLa);

    // poziția netă pe zile: cât intră minus cât iese, în intervalul ales
    const peZi = new Map();
    for (const r of [...inOrizont(deIncasat), ...inOrizont(dePlatit)]) {
      const z = r.data_scadenta;
      if (!peZi.has(z)) peZi.set(z, { zi: z, incasez: 0, platesc: 0 });
      const g = peZi.get(z);
      if (r.directie === "vanzare") g.incasez += Number(r.rest);
      else g.platesc += Number(r.rest);
    }
    const zileOrd = [...peZi.values()].sort((a, b) => (a.zi < b.zi ? -1 : 1));
    let cumulat = 0;
    for (const z of zileOrd) {
      z.net = z.incasez - z.platesc;
      cumulat += z.net;
      z.cumulat = cumulat;
    }

    const tabelDocumente = (lista, etichetaPartener) =>
      table(
        ["Scadența", "Firma", etichetaPartener, "Document", "Sumă", "Stare"],
        lista.slice(0, 200).map((r) => [
          r.data_scadenta ? (r.data_scadenta < aziStr ? `<span class="badge rosu">${esc(r.data_scadenta)}</span>` : esc(r.data_scadenta)) : '<span class="badge gri">fără scadență</span>',
          `<span style="font-size:12px">${esc(r.firma_nume || "—")}</span>`,
          `<a href="/parteneri/${r.partener_id}">${esc(r.partener_nume)}</a>`,
          `<a href="/facturi/${r.id}">${esc(r.document_extern || `${r.serie}-${r.numar}`)}</a>`,
          money(r.rest),
          r.data_scadenta && r.data_scadenta < aziStr ? '<span class="badge rosu">restant</span>' : '<span class="badge galben">de urmărit</span>',
        ])
      );

    const optInterval = INTERVALE.map(([k, t]) => `<option value="${k}"${cheieInterval === k ? " selected" : ""}>${esc(t)}</option>`).join("");
    const optVechime = VECHIMI.map(([k, t]) => `<option value="${k}"${cheieVechime === k ? " selected" : ""}>${esc(t)}</option>`).join("");

    // ---- ce a rămas afară, pe ani ----------------------------------------
    const peAn = new Map();
    for (const r of vechi) {
      const an = dataDoc(r).slice(0, 4) || "fără dată";
      if (!peAn.has(an)) peAn.set(an, { an, incasat: 0, platit: 0, nrI: 0, nrP: 0 });
      const g = peAn.get(an);
      if (r.directie === "vanzare") { g.incasat += Number(r.rest); g.nrI++; }
      else { g.platit += Number(r.rest); g.nrP++; }
    }
    const aniOrd = [...peAn.values()].sort((a, b) => (a.an < b.an ? -1 : 1));
    const vechiDeIncasat = vechi.filter((r) => r.directie === "vanzare");
    const vechiDePlatit = vechi.filter((r) => r.directie === "achizitie");

    const blocVechi = !vechi.length
      ? ""
      : `
      <h2>Ce n-a intrat în totalurile de sus (${vechi.length} documente, ${money(sum(vechi))})</h2>
      <p style="font-size:13px;color:var(--text-muted);max-width:820px">
        Documente emise înainte de ${esc(prag)}. Nu sunt șterse și nu sunt uitate — sunt scoase din totaluri
        fiindcă <strong>ERP-ul nu are încă istoricul plăților către furnizori</strong>: o plată se naște doar
        din raportul de încasări, care merge numai pe vânzări. O factură de furnizor plătită prin bancă acum
        trei ani a rămas aici „emisă" și se aduna la infinit. Se repară definitiv când intră importul de
        extrase bancare — atunci pune filtrul pe „tot istoricul” și cifra rămâne corectă.
        Dacă vrei să scapi de ele acum, <a href="/rapoarte/inchide-istoric">închide istoricul vechi</a>:
        le marchează achitate dintr-o dată, reversibil, și le ferește de încasările care ar veni pe ele mai târziu.
      </p>
      ${table(
        ["Anul", "Documente de încasat", "De încasat", "Documente de plătit", "De plătit"],
        aniOrd.map((g) => [esc(g.an), String(g.nrI), money(g.incasat), String(g.nrP), money(g.platit)]),
        {
          total: ["Total", String(vechiDeIncasat.length), money(sum(vechiDeIncasat)), String(vechiDePlatit.length), money(sum(vechiDePlatit))],
        }
      )}
    `;

    const continut = `
      <form class="filtre" method="get" action="/rapoarte/scadentar-grup">
        <label>Proiecția pe zile <select name="interval" onchange="this.form.submit()">${optInterval}</select></label>
        ${cheieInterval === "custom" ? `<input type="date" name="de_la" value="${esc(deLa)}"><input type="date" name="pana_la" value="${esc(panaLa)}">` : ""}
        <label>Ia în calcul <select name="vechime" onchange="this.form.submit()">${optVechime}</select></label>
        ${cheieInterval === "custom" ? '<button type="submit" class="btn small">Aplică</button>' : ""}
      </form>

      <div class="cards">
        <div class="card"><div class="label">Total de încasat</div><div class="value" style="color:var(--success)">${money(sum(deIncasat))}</div></div>
        <div class="card"><div class="label">din care restant</div><div class="value" style="color:var(--danger)">${money(sum(restant(deIncasat)))}</div></div>
        <div class="card"><div class="label">Total de plătit</div><div class="value" style="color:var(--danger)">${money(sum(dePlatit))}</div></div>
        <div class="card"><div class="label">din care restant</div><div class="value" style="color:var(--danger)">${money(sum(restant(dePlatit)))}</div></div>
        <div class="card"><div class="label">Poziție netă</div><div class="value" style="color:${sum(deIncasat) - sum(dePlatit) >= 0 ? "var(--success)" : "var(--danger)"}">${money(sum(deIncasat) - sum(dePlatit))}</div></div>
      </div>
      <p style="font-size:12px;color:var(--text-muted);margin-top:-8px">
        Totalurile de mai sus cuprind ${recente.length} documente${prag ? ` emise după ${esc(prag)}` : " — tot istoricul"}.
      </p>

      <h2>Pe zile, ${esc((INTERVALE.find(([k]) => k === cheieInterval) || [, ""])[1])} (${esc(deLa)} → ${esc(panaLa)})</h2>
      ${
        zileOrd.length
          ? table(
              ["Ziua", "Încasez", "Plătesc", "Net pe zi", "Cumulat"],
              zileOrd.map((z) => [
                esc(z.zi),
                z.incasez ? `<span style="color:var(--success)">${money(z.incasez)}</span>` : "",
                z.platesc ? `<span style="color:var(--danger)">−${money(z.platesc)}</span>` : "",
                money(z.net),
                `<strong style="color:${z.cumulat >= 0 ? "inherit" : "var(--danger)"}">${money(z.cumulat)}</strong>`,
              ])
            )
          : "<p>Nimic scadent în intervalul ales.</p>"
      }

      <h2>De încasat de la clienți (${deIncasat.length} documente)</h2>
      ${tabelDocumente(deIncasat, "Client")}

      <h2>De plătit către furnizori (${dePlatit.length} documente)</h2>
      ${tabelDocumente(dePlatit, "Furnizor")}

      ${blocVechi}

      <p style="font-size:12px;color:var(--text-muted)">Cumulat pe tot grupul, cu facturile dintre firmele grupului eliminate. Documentele fără scadență apar la final și nu intră în proiecția pe zile.</p>
    `;
    send(ctx.res, 200, pagina(ctx, "Scadențar grup — de încasat și de plătit", "/rapoarte/scadentar-grup", continut));
  });


  // ---- Închiderea istoricului vechi --------------------------------------
  // DE CE există pagina asta, cu cuvintele lui Vali: „pune tot din urma
  // incasat lasa ce se potriveste din balanta" și „ia anul curent restul pune
  // incasat si ignora incasarile ptr facturi vechi viitoare".
  //
  // ERP-ul n-a avut niciodată plățile către furnizori (se nasc doar din
  // raportul de încasări, care merge pe vânzări), iar încasările vechi s-au
  // pierdut prin importuri succesive. Rezultatul, măsurat pe 19.09.2026:
  // 55,2 milioane „de plătit" și 2,3 milioane „de încasat", față de ~6,5
  // milioane furnizori în balanță. Soldurile alea nu există; sunt ecoul unui
  // istoric pe care ERP-ul nu-l cunoaște.
  //
  // Închiderea le marchează „platita" și le pune data în `inchis_istoric`.
  // Coloana aia e cea care contează mai departe: importul de încasări
  // (modules/import.js, modules/punte.js) și reconcilierea bancară
  // (modules/banca.js) sar peste facturile care o au. Altfel o încasare
  // sosită mâine pe o factură din 2022 ar redeschide exact ce s-a închis.
  //
  // Nu se șterge nimic. Fiecare închidere își scrie în `inchideri_istoric`
  // id-urile atinse ȘI statusul dinainte al fiecăreia, deci se poate anula
  // în întregime, exact cum era.
  const DIRECTII_INCHIDERE = [
    ["vanzare", "facturi emise (de încasat)", "de încasat"],
    ["achizitie", "facturi de furnizor (de plătit)", "de plătit"],
  ];

  async function situatiaInchiderii(directie, prag) {
    const r = await db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(l.total,0) - COALESCE(pl.platit,0)), 0) AS suma
           FROM (SELECT * FROM facturi WHERE activ = 1) f
           LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
           LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
          WHERE f.directie = ? AND f.status NOT IN ('anulata','ciorna','necunoscut','platita')
            AND f.inchis_istoric IS NULL
            AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
            AND COALESCE(f.data_emiterii, f.data_scadenta, '') <> ''
            AND COALESCE(f.data_emiterii, f.data_scadenta) < CAST(? AS TEXT)`
      )
      .get(directie, prag);
    // „Rămâne" se arată și fără facturile dintre firmele grupului, fiindcă TOATE
    // rapoartele le elimină (la nivel de grup banul doar se mută dintr-un
    // buzunar în altul). Fără despărțirea asta, pagina spunea 3.488.291, iar
    // scadențarul 1.564.897, și părea că una dintre ele minte.
    const ramane = await db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(l.total,0) - COALESCE(pl.platit,0)), 0) AS suma,
                COALESCE(SUM(CASE WHEN COALESCE(f.intercompany,0) = 1 THEN COALESCE(l.total,0) - COALESCE(pl.platit,0) ELSE 0 END), 0) AS intern
           FROM (SELECT * FROM facturi WHERE activ = 1) f
           LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
           LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
          WHERE f.directie = ? AND f.status NOT IN ('anulata','ciorna','necunoscut','platita')
            AND f.inchis_istoric IS NULL
            AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
            AND (COALESCE(f.data_emiterii, f.data_scadenta, '') = ''
                 OR COALESCE(f.data_emiterii, f.data_scadenta) >= CAST(? AS TEXT))`
      )
      .get(directie, prag);
    return { seInchid: r, ramane };
  }

  router.get("/rapoarte/inchide-istoric", async (ctx) => {
    // „ia anul curent" — deci pragul implicit e 1 ianuarie anul curent.
    const implicit = azi().slice(0, 4) + "-01-01";
    const prag = /^\d{4}-\d{2}-\d{2}$/.test(String(ctx.query.prag || "")) ? ctx.query.prag : implicit;

    const situatii = [];
    for (const [dir, eticheta, scurt] of DIRECTII_INCHIDERE) {
      situatii.push({ dir, eticheta, scurt, ...(await situatiaInchiderii(dir, prag)) });
    }
    const istoric = await db
      .prepare(
        `SELECT i.*, u.nume AS autor FROM inchideri_istoric i
         LEFT JOIN utilizatori u ON u.id = i.facut_de ORDER BY i.id DESC LIMIT 20`
      )
      .all();
    const eAdmin = ctx.user && ctx.user.rol === "admin";

    const carduri = situatii
      .map(
        (s) => `
      <div class="card" style="min-width:260px">
        <div class="label">${esc(s.eticheta)}</div>
        <div class="value" style="color:var(--danger)">${money(s.seInchid.suma)}</div>
        <div style="font-size:12px;color:var(--text-muted)">${s.seInchid.n} documente se închid</div>
        <div style="margin-top:8px;font-size:13px">rămâne <strong>${money(s.ramane.suma)}</strong> pe ${s.ramane.n} documente</div>
        ${
          Number(s.ramane.intern) > 0.5
            ? `<div style="font-size:12px;color:var(--text-muted)">din care ${money(s.ramane.intern)} între firmele grupului — rapoartele le scot, deci acolo vezi ${money(Number(s.ramane.suma) - Number(s.ramane.intern))}</div>`
            : ""
        }
      </div>`
      )
      .join("");

    const formular = !eAdmin
      ? `<p style="color:var(--text-muted)">Închiderea o face doar administratorul.</p>`
      : `
      <form method="get" action="/rapoarte/inchide-istoric" class="filtre">
        <label>Închide tot ce e emis înainte de
          <input type="date" name="prag" value="${esc(prag)}">
        </label>
        <button class="btn small secondary" type="submit">Recalculează</button>
      </form>
      <form method="post" action="/rapoarte/inchide-istoric" class="filtre"
            onsubmit="return confirm('Marchezi ca achitate toate documentele emise înainte de ${esc(prag)}? Se poate anula după, din istoricul de mai jos.')">
        <input type="hidden" name="prag" value="${esc(prag)}">
        <select name="directie">
          <option value="ambele">amândouă (și de încasat, și de plătit)</option>
          ${DIRECTII_INCHIDERE.map(([d, e]) => `<option value="${d}">doar ${esc(e)}</option>`).join("")}
        </select>
        <button class="btn" type="submit">Marchează ca achitate</button>
      </form>`;

    const tabelIstoric = table(
      ["Când", "Cine", "Ce", "Prag", "Documente", "Sumă închisă", ""],
      istoric.map((i) => [
        esc(String(i.facut_la || "").slice(0, 16)),
        esc(i.autor || "—"),
        i.directie === "vanzare" ? "de încasat" : "de plătit",
        esc(i.prag),
        String(i.nr_documente),
        money(i.suma),
        i.anulata_la
          ? `<span class="badge gri">anulată ${esc(String(i.anulata_la).slice(0, 10))}</span>`
          : eAdmin
          ? `<form method="post" action="/rapoarte/inchide-istoric/${i.id}/anuleaza" class="inline-form" onsubmit="return confirm('Redeschizi cele ${i.nr_documente} documente, exact cum erau înainte?')"><button class="link-btn danger" type="submit">Anulează</button></form>`
          : "",
      ])
    );

    const continut = `
      <p style="max-width:860px">
        ERP-ul n-a avut niciodată plățile către furnizori, iar încasările vechi s-au pierdut prin importuri.
        De-aia „de plătit" arăta <strong>55,2 milioane</strong> pe 19.09.2026, cu ~6,5 milioane furnizori în balanță.
        Aici se închid dintr-o dată documentele vechi, ca ERP-ul să arate cât arată balanța.
        <br><strong>Nimic nu se șterge</strong>: fiecare închidere reține id-urile și statusul dinainte al fiecărei facturi, deci se poate da înapoi.
        Iar facturile închise nu mai primesc încasări la importurile viitoare — dacă mâine vine o încasare pe o factură din 2022, e ignorată și raportată ca atare.
      </p>
      <div class="cards">${carduri}</div>
      ${formular}
      <h2>Închideri făcute până acum</h2>
      ${tabelIstoric}
    `;
    send(ctx.res, 200, pagina(ctx, "Închiderea istoricului vechi", "/rapoarte/scadentar-grup", continut));
  });

  router.post("/rapoarte/inchide-istoric", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/rapoarte/inchide-istoric?eroare=acces");
    const prag = /^\d{4}-\d{2}-\d{2}$/.test(String(ctx.body.prag || "")) ? ctx.body.prag : azi().slice(0, 4) + "-01-01";
    const cerut = String(ctx.body.directie || "ambele");
    const directii = cerut === "ambele" ? DIRECTII_INCHIDERE.map(([d]) => d) : DIRECTII_INCHIDERE.map(([d]) => d).filter((d) => d === cerut);
    const acum = new Date().toISOString().slice(0, 19).replace("T", " ");

    for (const dir of directii) {
      const tinte = await db
        .prepare(
          `SELECT f.id, f.status, COALESCE(l.total,0) - COALESCE(pl.platit,0) AS rest
             FROM (SELECT * FROM facturi WHERE activ = 1) f
             LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
             LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
            WHERE f.directie = ? AND f.status NOT IN ('anulata','ciorna','necunoscut','platita')
              AND f.inchis_istoric IS NULL
              AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
              AND COALESCE(f.data_emiterii, f.data_scadenta, '') <> ''
              AND COALESCE(f.data_emiterii, f.data_scadenta) < CAST(? AS TEXT)`
        )
        .all(dir, prag);
      if (!tinte.length) continue;

      // Pe loturi: o listă de 1.100 de id-uri într-un singur IN (...) e la
      // limita a ce înghite driverul, iar dacă pică la jumătate rămâne o
      // închidere pe jumătate făcută, care nu se mai poate anula corect.
      const LOT = 200;
      for (let i = 0; i < tinte.length; i += LOT) {
        const lot = tinte.slice(i, i + LOT);
        await db
          .prepare(`UPDATE facturi SET status = 'platita', inchis_istoric = ? WHERE id IN (${lot.map(() => "?").join(",")})`)
          .run(acum.slice(0, 10), ...lot.map((t) => t.id));
      }
      await db
        .prepare("INSERT INTO inchideri_istoric (facut_la, facut_de, directie, prag, nr_documente, suma, ids) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(
          acum,
          ctx.user.id,
          dir,
          prag,
          tinte.length,
          tinte.reduce((s, t) => s + Number(t.rest || 0), 0),
          JSON.stringify(tinte.map((t) => [t.id, t.status]))
        );
    }
    redirect(ctx.res, `/rapoarte/inchide-istoric?prag=${encodeURIComponent(prag)}&gata=1`);
  });

  router.post("/rapoarte/inchide-istoric/:id/anuleaza", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/rapoarte/inchide-istoric?eroare=acces");
    const inch = await db.prepare("SELECT * FROM inchideri_istoric WHERE id = ?").get(ctx.params.id);
    if (!inch || inch.anulata_la) return redirect(ctx.res, "/rapoarte/inchide-istoric");

    let perechi = [];
    try { perechi = JSON.parse(inch.ids || "[]"); } catch (e) { perechi = []; }
    // Fiecare factură se pune înapoi pe statusul ei de dinainte, nu pe unul
    // presupus: unele erau „emisa", altele „platita_partial".
    const peStatus = new Map();
    for (const [id, st] of perechi) {
      const cheie = st || "emisa";
      if (!peStatus.has(cheie)) peStatus.set(cheie, []);
      peStatus.get(cheie).push(id);
    }
    for (const [st, ids] of peStatus) {
      const LOT = 200;
      for (let i = 0; i < ids.length; i += LOT) {
        const lot = ids.slice(i, i + LOT);
        await db
          .prepare(`UPDATE facturi SET status = ?, inchis_istoric = NULL WHERE id IN (${lot.map(() => "?").join(",")})`)
          .run(st, ...lot);
      }
    }
    await db
      .prepare("UPDATE inchideri_istoric SET anulata_la = ?, anulata_de = ? WHERE id = ?")
      .run(new Date().toISOString().slice(0, 19).replace("T", " "), ctx.user.id, inch.id);
    redirect(ctx.res, "/rapoarte/inchide-istoric");
  });

  // ---- GRUP: comisioane agenți de vânzări --------------------------------
  // Agenții lucrează pentru tot grupul, deci comisionul se calculează pe
  // vânzările din AMBELE firme, fără facturile interne. Procentul se
  // setează per agent în pagina Utilizatori (implicit 0 = fără comision).
  //
  // Baza de calcul, regula lui Vali: TOATE încasările intrate în luna
  // respectivă pe facturile agentului, indiferent când au fost emise. O
  // factură din martie încasată în august aduce comision în august. De aceea
  // filtrul e pe data plății, nu pe data facturii.
  //
  // Agentul unei facturi se ia din alocarea ei (ALOC_FACTURA), la fel ca în
  // biroul agentului și în raportul lunar. Varianta veche se lua după agentul
  // PARTENERULUI, ceea ce dădea alte cifre pe aceeași lună: un client mutat
  // între agenți își muta retroactiv tot istoricul, iar facturile cu agent pus
  // pe ele nu se potriveau cu cine e trecut acum pe client.
  router.get("/rapoarte/comisioane", async (ctx) => {
    const interval = intervalDinQuery(ctx, 3);
    const { deLa, panaLa } = interval;
    const bazaIncasat = String(ctx.query.baza || "incasat") === "facturat" ? "facturat" : "incasat";

    const agenti = await db
      .prepare(
        `SELECT u.id, u.nume, u.rol, COALESCE(u.comision_procent,0) AS pct,
                COUNT(DISTINCT x.factura_id) AS nr_facturi,
                COUNT(DISTINCT x.partener_id) AS nr_clienti,
                COALESCE(SUM(COALESCE(n.net,0) * x.procent / 100.0),0) AS facturat_net,
                COALESCE(SUM(COALESCE(t.total,0) * x.procent / 100.0),0) AS facturat_total
         FROM utilizatori u
         LEFT JOIN (SELECT al.utilizator_id, al.procent, f.id AS factura_id, f.partener_id
                      FROM ${ALOC_FACTURA} al
                      JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = al.factura_id
                     WHERE f.directie='vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
                       AND f.data_emiterii >= ? AND f.data_emiterii <= ?) x ON x.utilizator_id = u.id
         LEFT JOIN ${SUB_NET} n ON n.factura_id = x.factura_id
         LEFT JOIN ${SUB_TOTAL} t ON t.factura_id = x.factura_id
         WHERE u.activ = 1
         GROUP BY u.id, u.nume, u.rol, u.comision_procent
         ORDER BY facturat_net DESC`
      )
      .all(deLa, panaLa);

    // încasat efectiv pe agent (baza corectă pentru comision, de regulă)
    const incasat = await db
      .prepare(
        `SELECT al.utilizator_id AS agent,
                COALESCE(SUM(pl.suma * al.procent / 100.0),0) AS s,
                COALESCE(SUM(${cb.incasatNet("pl", "f")} * al.procent / 100.0),0) AS s_net
         FROM ${cb.PLATI} pl
         JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id=pl.factura_id
         ${cb.joinRaport("f")}
         JOIN ${ALOC_FACTURA} al ON al.factura_id = f.id
         WHERE f.directie='vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
           AND pl.data >= ? AND pl.data <= ?
           AND ${cb.faraManual("f")}
         GROUP BY al.utilizator_id`
      )
      .all(deLa, panaLa);
    const incasatPeAgent = new Map(incasat.map((r) => [r.agent, Number(r.s)]));
    // baza de comision: partea fără TVA din ce a intrat efectiv
    const bazaPeAgent = new Map(incasat.map((r) => [r.agent, Number(r.s_net)]));
    // plus facturile puse la comision cu mâna, din /crm/comision. Fără ele,
    // raportul adminului ar arăta mai puțin decât pagina agentului.
    const manual = await db.prepare(cb.MANUAL_PE_INTERVAL).all(String(deLa).slice(0, 7), String(panaLa).slice(0, 7));
    for (const m of manual)
      bazaPeAgent.set(m.utilizator_id, (bazaPeAgent.get(m.utilizator_id) || 0) + Number(m.baza || 0));

    // costul lunar al fiecărui agent (salariu + CAM + mașină + carburant),
    // ca să se vadă nu doar ce încasează, ci și cât costă
    const luniInterval = [];
    {
      let d = new Date(deLa + "T00:00:00Z");
      const pana = new Date(panaLa + "T00:00:00Z");
      while (d <= pana && luniInterval.length < 36) {
        luniInterval.push(d.toISOString().slice(0, 7));
        d.setUTCMonth(d.getUTCMonth() + 1);
      }
    }
    const costPeAgent = new Map();
    for (const luna of luniInterval) {
      for (const l of await costuri.costuriPeLuna(luna)) {
        costPeAgent.set(l.utilizator.id, (costPeAgent.get(l.utilizator.id) || 0) + l.sume.total);
      }
    }

    const randuri = agenti
      .filter((a) => Number(a.facturat_net) > 0 || Number(a.pct) > 0)
      .map((a) => {
        const inc = incasatPeAgent.get(a.id) || 0;
        // Comisionul se dă din valoarea FĂRĂ TVA, deci baza nu e nici suma
        // încasată brut, nici facturatul cu TVA — vezi lib/comision-baza.js.
        const baza = bazaIncasat === "incasat" ? bazaPeAgent.get(a.id) || 0 : Number(a.facturat_net);
        const comision = (baza * Number(a.pct)) / 100;
        const cost = costPeAgent.get(a.id) || 0;
        return { ...a, incasat: inc, baza, comision, cost, costTotal: cost + comision, net: inc - cost - comision };
      });
    const totalComision = randuri.reduce((s, r) => s + r.comision, 0);
    const totalCost = randuri.reduce((s, r) => s + r.cost, 0);

    const continut = `
      ${selectorPerioada(
        "/rapoarte/comisioane",
        interval,
        `<select name="baza" onchange="this.form.submit()">
           <option value="incasat"${bazaIncasat === "incasat" ? " selected" : ""}>comision la ÎNCASAT (fără TVA)</option>
           <option value="facturat"${bazaIncasat === "facturat" ? " selected" : ""}>comision la FACTURAT (fără TVA)</option>
         </select>`
      )}

      <div class="cards">
        <div class="card"><div class="label">Total comisioane de plată</div><div class="value">${money(totalComision)}</div></div>
        <div class="card"><div class="label">Baza de calcul</div><div class="value" style="font-size:16px">${bazaIncasat === "incasat" ? "încasările efective" : "valoarea facturată"}</div></div>
        <div class="card"><div class="label">Agenți cu vânzări</div><div class="value">${randuri.length}</div></div>
        <div class="card"><div class="label">Cost echipă în perioadă (salariu+CAM+mașină)</div><div class="value">${money(totalCost)}</div></div>
        <div class="card"><div class="label">Cost total cu comisioane</div><div class="value">${money(totalCost + totalComision)}</div></div>
      </div>

      ${table(
        ["Agent", "Clienți", "Facturi", "Facturat (fără TVA)", "Încasat (cu TVA)", "Bază comision (fără TVA)", "Comision %", "Comision", "Cost lunar (sal.+CAM+mașină)", "Încasat − cost − comision"],
        randuri.map((r) => [
          `<a href="/crm/birou?agent=${r.id}">${esc(r.nume)}</a>`,
          r.nr_clienti,
          r.nr_facturi,
          money(r.facturat_net),
          money(r.incasat),
          money(r.baza),
          Number(r.pct) > 0 ? `${Number(r.pct).toFixed(2)}%` : '<span class="badge gri">nesetat</span>',
          `<strong>${money(r.comision)}</strong>`,
          r.cost ? money(r.cost) : `<a class="link-btn" href="/costuri/nou?utilizator_id=${r.id}">setează</a>`,
          r.cost ? `<strong style="color:${r.net >= 0 ? "var(--success)" : "var(--danger)"}">${money(r.net)}</strong>` : "—",
        ])
      )}

      <p style="font-size:12px;color:var(--text-muted)">
        Comisionul se calculează pe vânzările din <strong>tot grupul</strong> (Cash Machine + Warehouse All), fără facturile interne —
        agenții lucrează pentru ambele firme, deci portofoliul lor e unul singur. Procentul fiecărui agent se setează în
        <a href="/admin/utilizatori">Utilizatori</a>; cât timp e 0, comisionul iese 0 (nu ghicesc procente).
        Recomandarea uzuală e comisionul la încasat, nu la facturat — altfel plătești comision pe bani care n-au intrat încă.
        Oricare ar fi baza, procentul se aplică pe valoarea <strong>fără TVA</strong>: TVA-ul e banul statului, nu venitul firmei.
      </p>
    `;
    send(ctx.res, 200, pagina(ctx, "Comisioane agenți — pe grup", "/rapoarte/comisioane", continut));
  });

  // ---- Financiar: top parteneri ----------------------------------------
  // Excluderea unor parteneri din top e DOAR pe vizualizarea curentă (stă în
  // URL, nu în baza de date) — la o nouă deschidere a raportului reapar toți.
  // Procentele se recalculează pe ce rămâne după excludere.
  router.get("/rapoarte/parteneri", async (ctx) => {
    const interval = intervalDinQuery(ctx, 12);
    const { deLa, panaLa } = interval;
    const excluse = String(ctx.query.exclude || "")
      .split(",")
      .map((x) => parseInt(x, 10))
      .filter((x) => Number.isFinite(x) && x > 0);

    async function top(directie) {
      const filtruExcl = excluse.length ? `AND p.id NOT IN (${excluse.map(() => "?").join(",")})` : "";
      return await db
        .prepare(
          `SELECT p.id, p.nume, p.cui, COALESCE(SUM(l.total), 0) AS valoare, COUNT(*) AS nr, MAX(f.data_emiterii) AS ultima
           FROM (SELECT * FROM facturi WHERE activ = 1) f
           JOIN parteneri p ON p.id = f.partener_id
           JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
           WHERE f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.directie = ? AND f.data_emiterii >= ? AND f.data_emiterii <= ? ${filtruExcl}
           GROUP BY p.id, p.nume, p.cui
           ORDER BY valoare DESC
           LIMIT 25`
        )
        .all(directie, deLa, panaLa, ...excluse);
    }
    const clienti = await top("vanzare");
    const furnizori = await top("achizitie");
    const totalC = clienti.reduce((s, c) => s + Number(c.valoare), 0);
    const totalF = furnizori.reduce((s, c) => s + Number(c.valoare), 0);

    const numeExcluse = excluse.length
      ? await db.prepare(`SELECT id, nume FROM parteneri WHERE id IN (${excluse.map(() => "?").join(",")})`).all(...excluse)
      : [];

    const urlCu = (lista) => {
      const u = new URLSearchParams();
      u.set("perioada", interval.preset);
      if (interval.preset === "custom") {
        u.set("de_la", deLa);
        u.set("pana_la", panaLa);
      }
      if (lista.length) u.set("exclude", lista.join(","));
      return "/rapoarte/parteneri?" + u.toString();
    };
    const linkExclude = (id) => urlCu([...excluse, id]);

    const randuriTop = (lista, total, etichetaValoare) =>
      table(
        ["Partener", "CUI", etichetaValoare, "% din top (recalculat)", "Facturi", "Ultima factură", ""],
        lista.map((c) => [
          `<a href="/parteneri/${c.id}">${esc(c.nume)}</a>`,
          esc(c.cui || "—"),
          money(c.valoare),
          total > 0 ? `${((Number(c.valoare) / total) * 100).toFixed(1)}%` : "—",
          c.nr,
          esc((c.ultima || "").slice(0, 10)),
          `<a class="link-btn danger" href="${linkExclude(c.id)}" title="Scoate din această vizualizare (revine la regenerare)">elimină</a>`,
        ])
      );

    const continut = `
      ${selectorPerioada("/rapoarte/parteneri", interval, excluse.length ? `<input type="hidden" name="exclude" value="${excluse.join(",")}">` : "")}

      ${
        numeExcluse.length
          ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">
              Excluși din această vizualizare (procentele sunt recalculate fără ei):
              ${numeExcluse.map((e) => `<strong>${esc(e.nume)}</strong> <a href="${urlCu(excluse.filter((x) => x !== e.id))}" style="color:inherit">✕</a>`).join(" · ")}
              — <a href="${urlCu([])}">readu-i pe toți</a>. Excluderea NU se salvează: la o nouă deschidere a raportului reapar toți.
            </div>`
          : ""
      }

      <h2>Top clienți</h2>
      ${randuriTop(clienti, totalC, "Valoare facturată")}

      <h2>Top furnizori</h2>
      ${
        furnizori.length
          ? randuriTop(furnizori, totalF, "Valoare achiziționată")
          : '<p>Nu există încă facturi de achiziție în ERP. Le poți importa din pagina <a href="/import">Import</a> sau adăuga manual din <a href="/facturi/achizitii">Achiziții</a>.</p>'
      }
    `;
    send(ctx.res, 200, pagina(ctx, "Top clienți & furnizori", "/rapoarte/parteneri", continut));
  });

  // ---- Operațional: stocuri --------------------------------------------
  router.get("/rapoarte/stocuri", async (ctx) => {
    const stocuri = await db
      .prepare(
        `SELECT p.id, p.denumire, p.cod, p.unitate_masura, p.stoc_minim, p.pret_achizitie,
                COALESCE(s.stoc, 0) AS stoc
         FROM produse p
         LEFT JOIN ${require("../lib/stoc").SUB_STOC_PRODUS_VIZIBIL} s ON s.produs_id = p.id
         WHERE NOT ${require("../lib/stoc").DOAR_IN_ASCUNSE("p")}
         ORDER BY p.denumire`
      )
      .all();
    const subMinim = stocuri.filter((s) => Number(s.stoc_minim) > 0 && Number(s.stoc) <= Number(s.stoc_minim));
    const valoareTotala = stocuri.reduce((s, p) => s + Number(p.stoc) * Number(p.pret_achizitie || 0), 0);

    const peDepozit = await db
      .prepare(
        `SELECT d.denumire AS depozit, COUNT(DISTINCT s.produs_id) AS produse,
                COALESCE(SUM(s.stoc), 0) AS bucati
         FROM depozite d LEFT JOIN ${SUB_STOC} s ON s.depozit_id = d.id
         WHERE ${require("../lib/stoc").VIZIBIL}
         GROUP BY d.id, d.denumire ORDER BY d.denumire`
      )
      .all();

    const continut = `
      <div class="cards">
        <div class="card"><div class="label">Produse în catalog</div><div class="value">${stocuri.length}</div></div>
        <div class="card"><div class="label">Sub stocul minim</div><div class="value" style="color:${subMinim.length ? "var(--danger)" : "inherit"}">${subMinim.length}</div></div>
        <div class="card"><div class="label">Valoare stoc (preț de achiziție)</div><div class="value">${money(valoareTotala)}</div></div>
      </div>

      ${
        stocuri.length === 0
          ? '<p>Nu există încă produse în ERP. Importă stocul din SmartBill din pagina <a href="/import">Import</a>.</p>'
          : `
      <h2>Produse sub stocul minim</h2>
      ${
        subMinim.length
          ? table(
              ["Produs", "Cod", "Stoc curent", "Stoc minim", "Lipsă"],
              subMinim.map((p) => [
                `<a href="/produse/${p.id}">${esc(p.denumire)}</a>`,
                esc(p.cod || "—"),
                `<span class="badge rosu">${p.stoc} ${esc(p.unitate_masura || "")}</span>`,
                p.stoc_minim,
                Math.max(0, Number(p.stoc_minim) - Number(p.stoc)),
              ])
            )
          : "<p>Niciun produs sub stocul minim.</p>"
      }

      <h2>Stoc pe depozite / gestiuni</h2>
      ${table(["Depozit", "Produse distincte", "Cantitate totală"], peDepozit.map((d) => [esc(d.depozit), d.produse, d.bucati]))}

      <h2>Situația completă a stocurilor</h2>
      ${table(
        ["Produs", "Cod", "Stoc", "UM", "Stoc minim", "Valoare"],
        stocuri.map((p) => [
          `<a href="/produse/${p.id}">${esc(p.denumire)}</a>`,
          esc(p.cod || "—"),
          p.stoc,
          esc(p.unitate_masura || "—"),
          p.stoc_minim || "—",
          money(Number(p.stoc) * Number(p.pret_achizitie || 0)),
        ])
      )}`
      }
    `;
    send(ctx.res, 200, pagina(ctx, "Situația stocurilor", "/rapoarte/stocuri", continut));
  });

  // ---- Operațional: comenzi --------------------------------------------
  router.get("/rapoarte/comenzi", async (ctx) => {
    // Vali, 18.11.2026: „La raportul comenzi pe status vreau și sume și
    // totaluri pe categorii de comenzi și de la ce agent vin" și „să pot alege
    // eu perioada". Valoarea e fără TVA, în lei: comanda în valută intră la
    // cursul ei, iar cea fără curs nu se adună (se numără separat).
    const CO = require("../lib/comenzi-ordine");
    const CS = require("../lib/comenzi-stari");
    const CC = require("../lib/curs-comanda");
    const interval = intervalDinQuery(ctx, 12, "luna_curenta");
    const randuri = await db
      .prepare(
        `SELECT c.status, COALESCE(NULLIF(TRIM(u.nume), ''), 'fără agent') AS agent, COUNT(*) AS nr,
                COALESCE(SUM(COALESCE(v.val, 0) * ${CC.sqlFactorLei("c")}), 0) AS valoare,
                SUM(CASE WHEN UPPER(COALESCE(c.moneda, 'RON')) <> 'RON' AND COALESCE(c.curs_bnr, 0) <= 0 THEN 1 ELSE 0 END) AS fara_curs
           FROM comenzi c
           LEFT JOIN utilizatori u ON u.id = c.agent_id
           LEFT JOIN (SELECT comanda_id, SUM(cantitate * pret_unitar) AS val FROM comenzi_linii GROUP BY comanda_id) v ON v.comanda_id = c.id
          WHERE LEFT(c.data::text, 10) >= ? AND LEFT(c.data::text, 10) <= ?
          GROUP BY c.status, COALESCE(NULLIF(TRIM(u.nume), ''), 'fără agent')`
      )
      .all(interval.deLa, interval.panaLa);
    const R = CO.aduna(randuri);
    const vechi = await db
      .prepare(
        `SELECT c.id, c.numar, c.data, c.status, p.nume AS partener_nume, p.id AS partener_id
         FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
         WHERE c.status NOT IN ('livrata', 'anulata', 'finalizata', 'pe_stoc')
         ORDER BY c.data ASC LIMIT 50`
      )
      .all();
    const stare = (s) => CS.STATUS_LABEL[s] || esc(s || "—");
    const pct = (x) => (x * 100).toLocaleString("ro-RO", { maximumFractionDigits: 1 }) + "%";
    const inLucru = R.peStatus.filter((s) => !["livrata", "anulata"].includes(s.status));
    const anulate = R.peStatus.find((s) => s.status === "anulata") || { nr: 0, valoare: 0 };
    const maxVal = Math.max(1, ...R.peStatus.map((s) => s.valoare));

    const continut = `
      ${selectorPerioada("/rapoarte/comenzi", interval)}
      <p style="font-size:13px;color:var(--text-muted);margin:6px 0 10px">Comenzile cu data între ${esc(interval.deLa)} și ${esc(interval.panaLa)}. Valorile sunt în lei, fără TVA; comanda în euro sau dolari intră la cursul ei.</p>
      <div class="cards" data-raport-comenzi>
        <div class="card"><div class="label">Comenzi</div><div class="value">${R.total.nr}</div><div class="ct-sub">${money(R.total.valoare)}</div></div>
        <div class="card"><div class="label">Încă în lucru</div><div class="value">${inLucru.reduce((a, s) => a + s.nr, 0)}</div><div class="ct-sub">${money(inLucru.reduce((a, s) => a + s.valoare, 0))}</div></div>
        <div class="card"><div class="label">Anulate</div><div class="value">${anulate.nr}</div><div class="ct-sub">${money(anulate.valoare)}</div></div>
        <div class="card"><div class="label">Agenți</div><div class="value">${R.peAgent.length}</div><div class="ct-sub">cu comenzi în perioadă</div></div>
      </div>
      ${
        R.total.faraCurs
          ? `<div class="flash flash-rosu" role="alert">${R.total.faraCurs} ${R.total.faraCurs === 1 ? "comandă în valută n-are curs și nu e adunată" : "comenzi în valută n-au curs și nu sunt adunate"} la valoare. Scrie-le cursul din „Modifică comanda”.</div>`
          : ""
      }
      ${
        R.total.nr === 0
          ? "<p>Nicio comandă în perioada aleasă.</p>"
          : `
      <h2>Pe status</h2>
      <div class="tabel-scroll"><table class="table" data-pe-status>
        <thead><tr><th>Status</th><th style="text-align:right">Comenzi</th><th style="text-align:right">Valoare (lei, fără TVA)</th><th style="text-align:right">Din total</th><th></th></tr></thead>
        <tbody>${R.peStatus
          .map(
            (s) => `<tr data-status="${esc(s.status)}"><td>${stare(s.status)}</td><td style="text-align:right">${s.nr}</td><td style="text-align:right">${money(s.valoare)}</td>
              <td style="text-align:right">${pct(s.parte)}</td><td style="min-width:160px"><div class="chart-bars">${bar((s.valoare / maxVal) * 100, "verde")}</div></td></tr>`
          )
          .join("")}</tbody>
        <tfoot><tr style="font-weight:600;border-top:2px solid var(--border)"><td>Total</td><td style="text-align:right">${R.total.nr}</td><td style="text-align:right">${money(R.total.valoare)}</td><td style="text-align:right">100%</td><td></td></tr></tfoot>
      </table></div>

      <h2>Pe agent</h2>
      <p style="font-size:13px;color:var(--text-muted);margin-top:-4px">De la ce agent vin comenzile și în ce stadiu sunt. În fiecare căsuță: valoarea, iar dedesubt numărul de comenzi.</p>
      <div class="tabel-scroll"><table class="table" data-pe-agent>
        <thead><tr><th>Agent</th><th style="text-align:right">Comenzi</th><th style="text-align:right">Valoare</th><th style="text-align:right">Din total</th>${R.stari.map((s) => `<th style="text-align:right">${stare(s)}</th>`).join("")}</tr></thead>
        <tbody>${R.peAgent
          .map(
            (a) => `<tr data-agent="${esc(a.agent)}"><td>${esc(a.agent)}</td><td style="text-align:right">${a.nr}</td><td style="text-align:right;font-weight:600">${money(a.valoare)}</td><td style="text-align:right">${pct(a.parte)}</td>${R.stari
              .map((s) => {
                const x = a.peStatus[s];
                return `<td style="text-align:right">${x ? `${money(x.valoare)}<div style="font-size:12px;color:var(--text-muted)">${x.nr} ${x.nr === 1 ? "comandă" : "comenzi"}</div>` : '<span style="color:var(--text-muted)">—</span>'}</td>`;
              })
              .join("")}</tr>`
          )
          .join("")}</tbody>
        <tfoot><tr style="font-weight:600;border-top:2px solid var(--border)"><td>Total</td><td style="text-align:right">${R.total.nr}</td><td style="text-align:right">${money(R.total.valoare)}</td><td style="text-align:right">100%</td>${R.peStatus
          .map((s) => `<td style="text-align:right">${money(s.valoare)}<div style="font-size:12px;font-weight:400;color:var(--text-muted)">${s.nr}</div></td>`)
          .join("")}</tr></tfoot>
      </table></div>`
      }

      <h2>Cele mai vechi comenzi nefinalizate</h2>
      <p style="font-size:13px;color:var(--text-muted);margin-top:-4px">Din toate timpurile, nu doar din perioada aleasă.</p>
      ${
        vechi.length
          ? table(
              ["Comandă", "Client", "Data", "Status"],
              vechi.map((c) => [
                `<a href="/comenzi/${c.id}">#${esc(String(c.numar || c.id))}</a>`,
                `<a href="/parteneri/${c.partener_id}">${esc(c.partener_nume)}</a>`,
                esc((c.data || "").slice(0, 10)),
                stare(c.status),
              ])
            )
          : "<p>Nicio comandă nefinalizată.</p>"
      }
    `;
    send(ctx.res, 200, pagina(ctx, "Comenzi pe status", "/rapoarte/comenzi", continut));
  });

  // ---- Comercial: pipeline ---------------------------------------------
  router.get("/rapoarte/pipeline", async (ctx) => {
    const peStadiu = await db
      .prepare("SELECT stadiu, COUNT(*) AS nr, COALESCE(SUM(valoare_estimata),0) AS valoare FROM oportunitati GROUP BY stadiu")
      .all();
    const total = peStadiu.reduce((s, r) => s + Number(r.valoare), 0);
    const maxV = Math.max(1, ...peStadiu.map((r) => Number(r.valoare)));

    const continut = `
      <div class="cards">
        <div class="card"><div class="label">Valoare totală pipeline</div><div class="value">${money(total)}</div></div>
        <div class="card"><div class="label">Oportunități</div><div class="value">${peStadiu.reduce((s, r) => s + Number(r.nr), 0)}</div></div>
      </div>
      ${
        peStadiu.length === 0
          ? '<p>Nu există încă oportunități. Adaugă-le din <a href="/crm">CRM</a>.</p>'
          : `<h2>Valoare pe stadiu</h2>
      <div class="chart">
        ${peStadiu
          .map(
            (r) => `<div class="chart-row">
              <div class="chart-label" style="width:auto">${esc(r.stadiu)}</div>
              <div class="chart-bars">${bar((Number(r.valoare) / maxV) * 100, r.stadiu === "pierdut" ? "rosu" : "verde")}</div>
              <div class="chart-values">${money(r.valoare)} · ${r.nr}</div>
            </div>`
          )
          .join("")}
      </div>
      <p style="margin-top:14px"><a href="/crm" class="btn secondary small">Deschide pipeline-ul complet →</a></p>`
      }
    `;
    send(ctx.res, 200, pagina(ctx, "Pipeline oportunități", "/rapoarte/pipeline", continut));
  });



  // ---- Financiar: indicatorii la care se uită o bancă --------------------
  // Calculați DOAR din ce există în ERP, cu afișarea explicită a lipsurilor:
  // o bancă va cere bilanț + balanță complete, iar aici arătăm exact aceiași
  // indicatori pe datele disponibile, plus cât valorează firma ca dosar de
  // finanțare și ce ar îmbunătăți punctajul.
  // Raportul se construiește o singură dată, aici, iar cele două pagini care
  // îl arată (cea din ERP și dosarul de tipărit pentru bancă) doar îl redau.
  // Altfel ar fi două locuri în care se calculează aceleași cifre, iar două
  // locuri diverg întotdeauna.
  async function construiesteRaportBanca() {
    const aziStr = azi();
    const acum12 = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const acum24 = new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 10);
    // Topurile de parteneri se socotesc pe ANUL ÎN CURS, de la 1 ianuarie
    // încoace: asta e perioada despre care se vorbește la masă și cea pe care
    // o cere banca la „cine sunt clienții voștri". Fereastra de douăsprezece
    // luni rămâne pentru DSO, DPO și plafoane, unde un an întreg de rulaj e
    // singura bază corectă.
    const anCurent = Number(aziStr.slice(0, 4));
    const deLaAnul = `${anCurent}-01-01`;

    // Vânzările de active (parteneriVanzariActive) ies din tot ce se socotește
    // aici din facturile de vânzare: cifra pe 12 luni și creșterea, totalul
    // anului, creanțele și restanțele (deci DSO și plafoanele), topul și
    // concentrarea. Vali, 16.11.2026: „da, scoate de peste tot”. Achizițiile
    // rămân cum sunt.
    const excluse = await parteneriVanzariActive();
    const faraActive = excluse.length ? `AND f.partener_id NOT IN (${excluse.join(",")})` : "";
    const agg = async (directie, deLa, panaLa, filtru) =>
      await db
        .prepare(
          `SELECT COALESCE(SUM(n.net),0) AS net, COUNT(*) AS nr
           FROM (SELECT * FROM facturi WHERE activ = 1) f JOIN (SELECT factura_id, SUM(cantitate*pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n ON n.factura_id = f.id
           WHERE f.directie = ? AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ? AND f.data_emiterii <= ?
             ${filtru || ""}`
        )
        .get(directie, deLa, panaLa);

    const v12 = await agg("vanzare", acum12, aziStr, faraActive);
    const v24 = await agg("vanzare", acum24, acum12, faraActive);
    const a12 = await agg("achizitie", acum12, aziStr);
    const vAn = await agg("vanzare", deLaAnul, aziStr, faraActive);
    const aAn = await agg("achizitie", deLaAnul, aziStr);
    // Cât s-a scos, pe 12 luni, ca să se poată spune lângă cifra de afaceri.
    const active12 = excluse.length ? Number((await agg("vanzare", acum12, aziStr, `AND f.partener_id IN (${excluse.join(",")})`)).net) : 0;

    const solduri = await db
      .prepare(
        `SELECT f.directie,
                COALESCE(SUM(COALESCE(l.total,0) - COALESCE(pl.platit,0)), 0) AS sold,
                COALESCE(SUM(CASE WHEN f.data_scadenta <> '' AND f.data_scadenta < ? THEN COALESCE(l.total,0) - COALESCE(pl.platit,0) ELSE 0 END), 0) AS depasit
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         LEFT JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
         WHERE f.status NOT IN ('anulata','necunoscut','platita') AND f.intercompany = 0 AND COALESCE(l.total,0) - COALESCE(pl.platit,0) > 0.5
           ${excluse.length ? `AND NOT (f.directie = 'vanzare' AND f.partener_id IN (${excluse.join(",")}))` : ""}
         GROUP BY f.directie`
      )
      .all(aziStr);
    const sV = solduri.find((s) => s.directie === "vanzare") || { sold: 0, depasit: 0 };
    const sA = solduri.find((s) => s.directie === "achizitie") || { sold: 0, depasit: 0 };

    const vanzariNet12 = Number(v12.net);
    const vanzariNetPrec = Number(v24.net);
    const achizitiiNet12 = Number(a12.net);
    const vanzariNetAn = Number(vAn.net);
    const achizitiiNetAn = Number(aAn.net);
    const creanteClienti = Number(sV.sold);
    const datoriiFurnizori = Number(sA.sold);

    // Concentrarea clienților — primul lucru la care se uită analistul de credit.
    // Vânzările de active nu intră: nici în top, nici în baza procentelor
    // (vanzariNetAn e deja fără ele). Cei cincisprezece de sus sunt și lista din
    // care administratorul alege ce scoate.
    const vanzariClienti = (conditie) =>
      db
        .prepare(
          `SELECT p.id, p.nume, COALESCE(SUM(n.net),0) AS net FROM (SELECT * FROM facturi WHERE activ = 1) f
           JOIN parteneri p ON p.id = f.partener_id
           JOIN (SELECT factura_id, SUM(cantitate*pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n ON n.factura_id = f.id
           WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ?
             ${conditie}
           GROUP BY p.id, p.nume ORDER BY net DESC LIMIT 15`
        )
        .all(deLaAnul);
    const topClienti15 = await vanzariClienti(faraActive);
    const vanzariActive = excluse.length ? await vanzariClienti(`AND f.partener_id IN (${excluse.join(",")})`) : [];
    for (const c of topClienti15.concat(vanzariActive)) c.nume = numeCurat(c.nume);
    const topClienti = topClienti15.slice(0, 5);
    const totalActive = vanzariActive.reduce((s, c) => s + Number(c.net), 0);
    // Baza procentelor: vânzările comerciale, adică totalul anului fără
    // vânzările de active.
    const vanzariComerciale = vanzariNetAn;
    const top1 = topClienti.length && vanzariComerciale > 0 ? (Number(topClienti[0].net) / vanzariComerciale) * 100 : 0;
    const top5 = vanzariComerciale > 0 ? (topClienti.reduce((s, c) => s + Number(c.net), 0) / vanzariComerciale) * 100 : 0;

    // Concentrarea pe furnizori — partea cealaltă a aceluiași risc. Banca se
    // uită și aici: dacă marfa vine de la un singur om, o ceartă cu el oprește
    // firma la fel de sigur ca pierderea clientului mare.
    const topFurnizori = await db
      .prepare(
        `SELECT p.nume, COALESCE(SUM(n.net),0) AS net, COUNT(DISTINCT f.id) AS facturi, MAX(f.data_emiterii) AS ultima
           FROM (SELECT * FROM facturi WHERE activ = 1) f
           JOIN parteneri p ON p.id = f.partener_id
           JOIN ${SUB_NET} n ON n.factura_id = f.id
          WHERE f.directie = 'achizitie' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ?
          GROUP BY p.id, p.nume ORDER BY net DESC LIMIT 5`
      )
      .all(deLaAnul);
    for (const c of topFurnizori) c.nume = numeCurat(c.nume);
    const furn1 = topFurnizori.length && achizitiiNetAn > 0 ? (Number(topFurnizori[0].net) / achizitiiNetAn) * 100 : 0;
    const furn5 = achizitiiNetAn > 0 ? (topFurnizori.reduce((s, c) => s + Number(c.net), 0) / achizitiiNetAn) * 100 : 0;

    const dso = vanzariNet12 > 0 ? (creanteClienti / (vanzariNet12 * 1.19)) * 365 : null; // creanțele sunt cu TVA
    const dpo = achizitiiNet12 > 0 ? (datoriiFurnizori / (achizitiiNet12 * 1.19)) * 365 : null;
    const crestere = vanzariNetPrec > 0 ? (vanzariNet12 / vanzariNetPrec - 1) * 100 : null;
    const pctDepasit = creanteClienti > 0 ? (Number(sV.depasit) / creanteClienti) * 100 : 0;

    const areSolduriInitiale = Number((await db.prepare("SELECT COUNT(*) AS n FROM inregistrari_contabile WHERE sursa = 'sold_initial'").get()).n) > 0;
    const areAchizitii = achizitiiNet12 > 0 || achizitiiNetAn > 0;

    // Estimarea de finanțabilitate — pe logica standard a produselor bancare:
    //  - linie de credit pentru capital de lucru: uzual ~8–12% din cifra anuală;
    //  - factoring: ~80% din creanțele nedepășite (sub 90 de zile întârziere).
    const creanteEligibile = Math.max(0, creanteClienti - Number(sV.depasit));
    const linieCreditMin = vanzariNet12 * 0.08;
    const linieCreditMax = vanzariNet12 * 0.12;
    const factoring = creanteEligibile * 0.8;

    const nota = (ok, avert) => (ok ? '<span class="badge verde">bun</span>' : avert ? '<span class="badge galben">atenție</span>' : '<span class="badge rosu">slab</span>');

    // --- indicatori REALI din balanțele Conta încărcate (snapshoturi) ------
    //
    // Banca nu citește o listă de balanțe una sub alta, ci compară: aceeași
    // lună pe trei ani (ca să vadă trendul fără sezonalitate) și finalurile de
    // an (ca să vadă bilanțul auditat). De-aia sunt două tabele cu anii pe
    // coloane, nu unul cu perioadele pe rânduri — iar evoluția lunară a anului
    // în curs stă separat, ca detaliu, nu amestecată în comparație.
    const balante = await balanteAnalizate();
    const inchise = balante.filter((b) => b.inchisa);
    const refLuna = inchise.length ? inchise[inchise.length - 1] : null; // ultima lună închisă
    const finaluri = inchise.filter((b) => b.luna === "12");

    // Coloanele comparației „la aceeași lună": anul de referință și cei doi
    // dinaintea lui. Dacă într-un an nu există fix luna de referință, iau cea
    // mai apropiată lună închisă DINAINTEA ei din anul acela și scriu pe
    // coloană care e — o comparație aproximativă spusă pe față e utilă, una
    // ascunsă e o minciună.
    const coloaneLuna = [];
    if (refLuna) {
      for (const an of [refLuna.an, refLuna.an - 1, refLuna.an - 2]) {
        const exacta = inchise.find((b) => b.an === an && b.luna === refLuna.luna);
        let aleasa = exacta || null;
        if (!aleasa) {
          const candidate = inchise.filter((b) => b.an === an && b.luna < refLuna.luna);
          aleasa = candidate.length ? candidate[candidate.length - 1] : null;
        }
        coloaneLuna.push({ an, b: aleasa, exacta: !!exacta });
      }
    }
    const lipsaLuni = coloaneLuna.filter((c) => !c.exacta).map((c) => `${lunaScurt(refLuna.pana)} ${c.an}`);

    // Finalurile de an: ultimii trei încheiați, cel mai nou primul, plus
    // estimarea anului în curs.
    const estimare = refLuna && !finaluri.some((f) => f.an === refLuna.an) ? IB.estimeazaAnul(refLuna, finaluri, inchise) : null;
    const coloaneAn = finaluri.slice(-3).reverse();

    const indicatori = [
      {
        nume: "Cifra de afaceri (12 luni, fără TVA)",
        valoare: money(vanzariNet12),
        tinta: "—",
        stare: "",
        explicatie: `Baza oricărei analize de credit.${
          active12 > 0 ? ` Fără vânzările de active (${money(active12)} în ultimele 12 luni): nu sunt clienți care cumpără din nou.` : ""
        }`,
      },
      {
        nume: "Creștere an/an",
        valoare: crestere !== null ? crestere.toFixed(1) + "%" : "—",
        tinta: "> 0%",
        stare: crestere !== null ? nota(crestere > 5, crestere > -5) : "",
        explicatie: "Trend pozitiv = capacitate de rambursare în creștere.",
      },
      {
        nume: "DSO — zile medii de încasare",
        valoare: dso !== null ? Math.round(dso) + " zile" : "—",
        tinta: "< 60 de zile",
        stare: dso !== null ? nota(dso < 60, dso < 90) : "",
        explicatie: "Cât stau banii la clienți. Peste 90 de zile = presiune pe cash și punctaj slab.",
      },
      {
        nume: "DPO — zile medii de plată furnizori",
        valoare: dpo !== null ? Math.round(dpo) + " zile" : "n/a (fără facturi de achiziție)",
        tinta: "≈ DSO sau mai mare",
        stare: dpo !== null ? nota(dso === null || dpo >= dso * 0.7, true) : "",
        explicatie: "Dacă plătești mult mai repede decât încasezi, finanțezi tu piața.",
      },
      {
        nume: "Creanțe cu scadența depășită",
        valoare: money(sV.depasit) + ` (${pctDepasit.toFixed(0)}% din sold)`,
        tinta: "< 20% din sold",
        stare: nota(pctDepasit < 20, pctDepasit < 40),
        explicatie: "Banca scade creanțele vechi din garanții — și din încredere.",
      },
      {
        nume: `Concentrarea pe primul client (${anCurent})`,
        valoare: topClienti.length ? `${top1.toFixed(0)}% (${esc(topClienti[0].nume)})` : "—",
        tinta: "< 30%",
        stare: nota(top1 < 30, top1 < 50),
        explicatie: "Dependența de un singur client e primul risc semnalat de analist.",
      },
      {
        nume: `Concentrarea pe top 5 clienți (${anCurent})`,
        valoare: `${top5.toFixed(0)}%`,
        tinta: "< 60%",
        stare: nota(top5 < 60, top5 < 80),
        explicatie: "",
      },
      {
        nume: `Concentrarea pe primul furnizor (${anCurent})`,
        valoare: topFurnizori.length ? `${furn1.toFixed(0)}% (${esc(topFurnizori[0].nume)})` : "n/a (fără facturi de achiziție)",
        tinta: "< 40%",
        stare: topFurnizori.length ? nota(furn1 < 40, furn1 < 60) : "",
        explicatie: "Dacă marfa vine de la un singur om, o ceartă cu el oprește firma la fel de sigur ca pierderea clientului mare.",
      },
      {
        nume: "Fond de rulment operațional (creanțe − furnizori)",
        valoare: money(creanteClienti - datoriiFurnizori),
        tinta: "pozitiv",
        stare: nota(creanteClienti - datoriiFurnizori > 0, true),
        explicatie: areAchizitii ? "" : "Parțial: facturile de furnizori nu sunt încă în ERP.",
      },
    ];

    // Indicatorii pe care banca îi scrie în contract — toți din balanța
    // contabilă, nu din ce știe ERP-ul despre facturi. Sunt puși după cei din
    // ERP fiindcă lipsesc cu totul dacă nu e încărcată nicio balanță.
    if (refLuna) {
      const B = refLuna;
      const per = `la ${etichetaLuna(B.pana)}`;
      const val = (v, f) => (v === null || v === undefined || !isFinite(v) ? "—" : f(v));
      const st = (v, r) => (v === null || v === undefined || !isFinite(v) ? "" : semafor(v, r).trim());
      indicatori.push(
        {
          nume: `EBITDA (${per})`,
          valoare: money(B.ebitda),
          tinta: "pozitiv, în creștere",
          stare: nota(B.ebitda > 0, B.ebitda > 0),
          explicatie: `Profit net + impozit + dobânzi + amortizare − câștigul din vânzarea de active${
            Math.abs(Number(B.castigActive) || 0) > 0.005 ? ` (${money(B.castigActive)}, care nu e activitate)` : ""
          }. Banca dimensionează creditul din EBITDA, nu din profitul net — amortizarea nu e un ban care pleacă din cont.`,
        },
        {
          nume: "Marja EBITDA",
          valoare: val(B.marjaEbitda, (v) => v.toFixed(1) + "%"),
          tinta: "> 8%",
          stare: st(B.marjaEbitda, { sus: [8, 4] }),
          explicatie: "Cât rămâne din fiecare leu vândut înainte de dobânzi, impozit și amortizare.",
        },
        {
          nume: `Cash flow din exploatare — CFO (${per})`,
          valoare: money(B.cfo),
          tinta: "pozitiv, apropiat de EBITDA",
          stare: nota(B.cfo > 0, B.cfo > 0),
          explicatie: `Banii pe care i-a produs efectiv activitatea: profit (fără câștigul din vânzarea de active, care e la investiții) + amortizare − creșterea creanțelor − creșterea stocurilor + creșterea datoriilor la furnizori. Dacă e mult sub EBITDA, profitul stă în creanțe și stocuri, nu în cont. Aici EBITDA e ${money(B.ebitda)}.`,
        },
        {
          nume: "Equity ratio (capitaluri ÷ total activ)",
          valoare: val(B.equityRatio, (v) => v.toFixed(1) + "%"),
          tinta: "≥ 30%",
          stare: st(B.equityRatio, { sus: [30, 20] }),
          explicatie: "Cât din firmă e al tău și cât al creditorilor. Sub 20% analistul cere garanții sau aport.",
        },
        {
          nume: "Leverage (total datorii ÷ capitaluri)",
          valoare: val(B.leverage, (v) => v.toFixed(2)),
          tinta: "≤ 2,0",
          stare: st(B.leverage, { jos: [2, 3] }),
          explicatie: "De câte ori sunt datoriile mai mari decât banii proprii.",
        },
        {
          nume: "Gearing (datorie netă ÷ capitaluri)",
          valoare: val(B.gearing, (v) => v.toFixed(0) + "%"),
          tinta: "≤ 100%",
          stare: st(B.gearing, { jos: [100, 150] }),
          explicatie: `Datoria financiară minus cash-ul, raportată la capitaluri. Datorie financiară ${money(B.datoriiFin)}, cash ${money(B.cash)} ⇒ datorie netă ${money(B.datorieNeta)}.`,
        },
        {
          nume: "Datorie brută ÷ EBITDA (anualizat)",
          valoare: val(B.datorieBrutaEbitda, (v) => v.toFixed(2)),
          tinta: "≤ 3,5",
          stare: st(B.datorieBrutaEbitda, { jos: [3.5, 4.5] }),
          explicatie: `Toată datoria financiară (${money(B.datoriiFin)}: credite pe termen lung + credite pe termen scurt), fără să se scadă cash-ul, raportată la EBITDA anualizat. E varianta prudentă a indicatorului de mai jos: cash-ul de azi poate să nu mai fie în cont mâine, datoria rămâne.`,
        },
        {
          nume: "Datorie netă ÷ EBITDA (anualizat)",
          valoare: val(B.datorieNetaEbitda, (v) => v.toFixed(2)),
          tinta: "≤ 3,0",
          stare: st(B.datorieNetaEbitda, { jos: [3, 4] }),
          explicatie: "Covenantul scris în contractele de credit: în câți ani se stinge datoria din câștigul operațional. Peste 4 se refuză sau se scumpește.",
        },
        {
          nume: "Acoperirea dobânzii (EBIT ÷ dobânzi)",
          valoare: val(B.acoperireDobanda, (v) => v.toFixed(2)),
          tinta: "≥ 3,0",
          stare: st(B.acoperireDobanda, { sus: [3, 1.5] }),
          explicatie: B.dobanzi > 0 ? "De câte ori acoperă câștigul operațional dobânzile plătite." : "Nu sunt cheltuieli cu dobânzi în perioadă.",
        },
        {
          nume: "Rotația stocurilor",
          valoare: val(B.rotatieStoc, (v) => v.toFixed(2) + " ori/an"),
          tinta: "cât mai mare",
          stare: "",
          explicatie: B.zileStoc
            ? `${Math.round(B.zileStoc)} zile de stoc, calculate pe stoc mediu ${money(B.stocMediu)} (de la ${money(B.stocInitial)} la ${money(B.stocuri)}) și consum de materii, materiale și mărfuri ${money(B.consumStocuri)} în perioadă. Stocul lent e cash blocat — banca îl scade din garanții.`
            : "Nu am consum de materii, materiale sau mărfuri în perioadă, deci rotația nu se poate calcula.",
        }
      );
    }

    const sugestii = [];
    if (dso !== null && dso > 60)
      sugestii.push(
        `<strong>Scade DSO-ul (${Math.round(dso)} zile).</strong> Folosește zilnic <a href="/rapoarte/incasari">scadențarul</a> și task-urile de încasare; renegociază termenele cu clienții mari. Fiecare 10 zile de DSO în minus eliberează ≈ ${money((vanzariNet12 * 1.19 * 10) / 365)} cash permanent.`
      );
    if (pctDepasit > 20)
      sugestii.push(
        `<strong>Curăță restanțele (${pctDepasit.toFixed(0)}% din sold e depășit).</strong> Creanțele sub 90 de zile sunt eligibile la factoring; cele peste — nu. Recuperarea lor crește direct plafonul finanțabil.`
      );
    if (top1 > 30)
      sugestii.push(
        `<strong>Diversifică portofoliul.</strong> ${esc(topClienti.length ? topClienti[0].nume : "")} = ${top1.toFixed(0)}% din vânzările de anul ăsta. Băncile taie punctajul peste 30%. Pipeline-ul CRM și lead-urile sunt unealta — fiecare client nou mare scade riscul.`
      );
    if (furn1 > 40)
      sugestii.push(
        `<strong>Ai a doua sursă la ${esc(topFurnizori.length ? topFurnizori[0].nume : "")}?</strong> ${furn1.toFixed(0)}% din achizițiile de anul ăsta vin de la el. Analistul de credit întreabă exact asta, iar răspunsul „nu" se plătește în preț la fiecare negociere. Ofertele alternative se strâng în <a href="/procurement">Procurement</a>.`
      );
    if (!areAchizitii)
      sugestii.push(
        `<strong>Importă facturile de furnizori.</strong> Fără ele, DPO, marja și fondul de rulment sunt incomplete — iar dosarul de credit se face pe cifre complete. Ai pagina <a href="/import">Import</a> pregătită.`
      );
    if (!areSolduriInitiale)
      sugestii.push(
        `<strong>Preia soldurile din balanța Conta.</strong> Lichiditatea curentă, gradul de îndatorare și capitalurile proprii — exact ce cere banca — se pot calcula abia după <a href="/rapoarte/balanta/solduri-initiale">preluarea soldurilor inițiale</a>.`
      );
    sugestii.push(
      `<strong>Ține istoricul de încasări curat în ERP.</strong> Un raport de aging + scadențar exportabile, cu cifre care se leagă cu extrasul de cont (modulul <a href="/banca">Bancă</a>), scurtează analiza de credit de la săptămâni la zile.`
    );

    const tinta = (r) => `<span style="font-size:12px;color:var(--text-muted)">${esc(r ? r.tinta : "")}</span>`;

    function tabelMultiAn(capete, seturi) {
      return table(
        ["Indicator", ...capete, "Ținta băncii"],
        randuriBilant(seturi, { nr: 1, celule: (r) => [tinta(r)] })
      );
    }

    const sectiuneLuna = refLuna
      ? `
      <h2>La aceeași lună, pe trei ani — ${esc(etichetaLuna(refLuna.pana))}</h2>
      ${table(
        ["Indicator", ...coloaneLuna.map((c) => (c.b ? etichetaLuna(c.b.pana) : String(c.an))), `Δ ${String(coloaneLuna[0].an).slice(2)}/${String(coloaneLuna[1] ? coloaneLuna[1].an : "").slice(2)}`, "Ținta băncii"],
        randuriBilant(
          coloaneLuna.map((c) => c.b),
          {
            nr: 2,
            celule: (r) => [deltaBilant(coloaneLuna[0] && coloaneLuna[0].b, coloaneLuna[1] && coloaneLuna[1].b, r), tinta(r)],
          }
        )
      )}
      ${
        lipsaLuni.length
          ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">Nu am balanța pe ${esc(lipsaLuni.join(" și "))} — coloanele alea arată cea mai apropiată lună închisă dinainte, deci comparația e aproximativă. Trage balanțele lipsă din Conta (Import → Punte) sau încarcă-le la <a href="/rapoarte/balanta/istoric">Balanțe istorice</a> și tabelul se face exact.</div>`
          : `<p style="font-size:12px;color:var(--text-muted)">Toate cele trei coloane sunt pe aceeași lună — comparația e curată, fără efect de sezon.</p>`
      }`
      : "";

    const sectiuneAn = coloaneAn.length || estimare
      ? `
      <h2>La final de an${estimare ? ` (cu estimat ${estimare.an})` : ""}</h2>
      ${tabelMultiAn(
        [...(estimare ? [`${estimare.an} estimat`] : []), ...coloaneAn.map((c) => String(c.an))],
        [...(estimare ? [estimare] : []), ...coloaneAn]
      )}
      ${estimare ? notaEstimare(estimare, refLuna) : ""}`
      : "";

    // Evoluția lunară a anului în curs — cerută separat, ca detaliu.
    // „În lună" = diferența față de cumulatul lunii anterioare; balanța din
    // Conta e cumulată de la 1 ianuarie, nu pe lună.
    const lunarAnCurent = refLuna ? inchise.filter((b) => b.an === refLuna.an) : [];
    const partiala = refLuna ? balante.filter((b) => b.an === refLuna.an && !b.inchisa && b.pana > refLuna.pana).slice(-1)[0] : null;
    const randuriLunar = [];
    for (let i = 0; i < lunarAnCurent.length; i++) {
      const b = lunarAnCurent[i];
      const prec = i > 0 ? lunarAnCurent[i - 1] : null;
      randuriLunar.push({ b, prec, eticheta: etichetaLuna(b.pana), partial: false });
    }
    if (partiala) randuriLunar.push({ b: partiala, prec: lunarAnCurent[lunarAnCurent.length - 1] || null, eticheta: `${etichetaLuna(partiala.pana)} (parțial, la ${dataRo(partiala.pana)})`, partial: true });

    const sectiuneLunar = randuriLunar.length
      ? `
      <h2>Evoluția pe luni — ${refLuna.an}</h2>
      ${table(
        ["Luna", "Cifra de afaceri cumulată", "din care în lună", "EBITDA cumulat", "Profit cumulat", "din care în lună", "Marja netă", "CFO cumulat", "Capitaluri proprii", "Cash", "Datorii curente", "Lichiditate", "Îndatorare"],
        randuriLunar.map((x) => [
          x.partial ? `<span style="color:var(--text-muted)">${esc(x.eticheta)}</span>` : `<strong>${esc(x.eticheta)}</strong>`,
          money(x.b.ca),
          x.prec ? money(x.b.ca - x.prec.ca) : GOL,
          `<span style="color:${x.b.ebitda >= 0 ? "var(--success)" : "var(--danger)"}">${money(x.b.ebitda)}</span>`,
          `<span style="color:${x.b.profit >= 0 ? "var(--success)" : "var(--danger)"}">${money(x.b.profit)}</span>`,
          x.prec ? `<span style="color:${x.b.profit - x.prec.profit >= 0 ? "var(--success)" : "var(--danger)"}">${money(x.b.profit - x.prec.profit)}</span>` : GOL,
          x.b.marja !== null ? `${x.b.marja.toFixed(1)}%` : GOL,
          `<span style="color:${x.b.cfo >= 0 ? "var(--success)" : "var(--danger)"}">${money(x.b.cfo)}</span>`,
          money(x.b.capitaluri),
          money(x.b.cash),
          money(x.b.datoriiCurente),
          x.b.lichiditate !== null ? x.b.lichiditate.toFixed(2) : GOL,
          x.b.indatorare !== null ? `${x.b.indatorare.toFixed(0)}%` : GOL,
        ])
      )}
      <p style="font-size:12px;color:var(--text-muted)">Balanța din Conta e cumulată de la 1 ianuarie; coloanele „din care în lună" sunt diferența față de luna dinainte, iar EBITDA și CFO sunt cumulate de la 1 ianuarie. O lună fără balanță încărcată lipsește din tabel.</p>`
      : "";

    // Controlul de bun-simț al cash flow-ului: CFO + CFI + CFF trebuie să dea
    // variația reală de cash din perioadă. Dacă nu dă, e din reclasificări pe
    // care balanța nu le arată (dividende, aporturi, vânzări de mijloace fixe).
    // O spun, nu o netezesc.
    const nep = refLuna ? refLuna.nepotrivireCash : 0;
    const bazaNep = refLuna ? Math.max(Math.abs(refLuna.variatieCash), Math.abs(refLuna.cfo), 1) : 1;
    const notaCashFlow = refLuna
      ? `<p style="font-size:12px;color:var(--text-muted)">Verificarea cash flow-ului la ${esc(etichetaLuna(refLuna.pana))}: CFO ${money(refLuna.cfo)} + CFI ${money(refLuna.cfi)} + CFF ${money(refLuna.cff)} = ${money(
          refLuna.cfo + refLuna.cfi + refLuna.cff
        )}, față de variația reală de cash ${money(refLuna.variatieCash)}. ${
          Math.abs(nep) / bazaNep < 0.05
            ? "Se leagă."
            : `<strong style="color:var(--warn)">Diferență de ${money(Math.abs(nep))}</strong> — vine din mișcări pe care balanța nu le desparte (dividende, aporturi, vânzări de mijloace fixe, reclasificări). Cifrele de mai sus rămân cele din balanță; diferența se lămurește cu contabila.`
        }</p>`
      : "";

    // Al doilea control de bun-simț, și e unul serios: rezultatul citit din
    // contul 121 față de cel care iese din mișcarea capitalurilor proprii
    // (variație − aport de capital + dividende + corecții de erori). Al
    // doilea drum nu trece deloc prin 121, deci dacă amândouă dau același
    // leu, cifra e solidă. Când nu dau, a trecut prin capitaluri ceva ce
    // raportul nu știe să numească — se spune, nu se netezește.
    const nepProfit = refLuna ? refLuna.nepotrivireProfit : 0;
    const notaProfit =
      refLuna && Math.abs(nepProfit) > Math.max(Math.abs(refLuna.profit) * 0.01, 100)
        ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">La ${esc(
            etichetaLuna(refLuna.pana)
          )}, rezultatul din contul 121 (${money(refLuna.profit)}) nu se potrivește cu cel care iese din mișcarea capitalurilor proprii — diferență de ${money(
            Math.abs(nepProfit)
          )}. Cele două se socotesc pe drumuri care nu se ating, deci diferența înseamnă că prin capitaluri a mai trecut ceva (o repartizare, o ajustare) pe care raportul nu-l recunoaște. Merită întrebată contabila; până atunci, cifra afișată e cea din 121.</div>`
        : "";

    // Balanțele sărite se spun pe față. Altfel raportul pare că a pierdut o
    // lună, iar cine se uită la el nu are cum să afle de ce.
    const sarite = balante.ignorate || [];
    const notaBalanteSarite = sarite.length
      ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">
           ${sarite
             .map(
               (b) =>
                 `Balanța <strong>${esc(b.eticheta)}</strong> (până la ${esc(String(b.pana).slice(0, 10))}) e sărită: are cifra de afaceri cumulată ${money(
                   b.ca
                 )}, sub cea de la ${esc(String(b.fataDe.pana).slice(0, 10))} (${money(b.fataDe.ca)}).`
             )
             .join(" ")}
           Într-un an cifra cumulată nu poate să scadă, deci balanța a fost trasă din Conta înainte să fie postată luna dinainte. Luată în calcul, ar arăta o lună pe minus exact cât a adus luna precedentă. Trage din nou raportul din Conta ca să intre și luna care lipsește.
         </div>`
      : "";

    const sectiuneBilant = balante.length
      ? `${sectiuneLuna}${sectiuneAn}${sectiuneLunar}${notaProfit}${notaCashFlow}${notaBalanteSarite}
      <p style="font-size:12px;color:var(--text-muted)">Ținte uzuale de bancă: lichiditate curentă ≥ 1,2 · equity ratio ≥ 30% · grad de îndatorare ≤ 60–70% · leverage ≤ 2,0 · datorie brută ÷ EBITDA ≤ 3,5 · datorie netă ÷ EBITDA ≤ 3,0 · capitaluri proprii pozitive și în creștere. EBITDA = profit net + impozit + dobânzi + amortizare − câștigul din vânzarea de active (7583 − 6583): o vânzare de active se face o dată, nu e activitate, iar banii din ea sunt la investiții, nu la exploatare. Calculat direct din balanțele SmartBill Conta încărcate la <a href="/rapoarte/balanta/istoric">Balanțe istorice</a>. Balanțele cu mai puțin de ${PRAG_CONTURI_BALANTA} de conturi sunt sărite — nu sunt balanțe întregi și ar strica comparația.</p>`
      : `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">Pentru indicatorii de bilanț REALI (capitaluri proprii, EBITDA, CFO, lichiditate, leverage, gearing — exact ce cere banca), încarcă balanțele din SmartBill Conta la <a href="/rapoarte/balanta/istoric">Balanțe istorice</a>.</div>`;

    const carduri = `
      <div class="cards">
        <div class="card"><div class="label">Linie de credit estimată (capital de lucru)</div><div class="value">${money(linieCreditMin)} – ${money(linieCreditMax)}</div></div>
        <div class="card"><div class="label">Plafon factoring estimat (80% din creanțe eligibile)</div><div class="value">${money(factoring)}</div></div>
        <div class="card"><div class="label">Creanțe eligibile (nedepășite)</div><div class="value">${money(creanteEligibile)}</div></div>
      </div>
      <p style="font-size:12px;color:var(--text-muted)">Estimări orientative pe practica uzuală a băncilor din România (linie de capital de lucru ≈ 8–12% din cifra anuală; factoring ≈ 80% din creanțele nedepășite). Suma reală depinde de bilanț, garanții, istoric bancar și politica fiecărei bănci — nu e o ofertă.</p>`;

    const tabelIndicatori = `
      <h2>Indicatorii dosarului de credit</h2>
      ${table(
        ["Indicator", "Valoare", "Ținta băncii", "Stare", "De ce contează"],
        indicatori.map((i) => [i.nume, i.valoare, i.tinta, i.stare, `<span style="font-size:12px;color:var(--text-muted)">${i.explicatie}</span>`])
      )}`;

    const tabelTopuri = `
      <h2 id="topuri">Top 5 clienți în ${anCurent} (concentrarea riscului)</h2>
      ${table(
        [`Client`, `Vânzări ${anCurent} (net)`, vanzariActive.length ? "% din vânzările comerciale" : "% din total"],
        topClienti.map((c) => [esc(c.nume), money(c.net), vanzariComerciale > 0 ? ((Number(c.net) / vanzariComerciale) * 100).toFixed(1) + "%" : "—"]),
        { total: ["<strong>Top 5</strong>", `<strong>${money(topClienti.reduce((s, c) => s + Number(c.net), 0))}</strong>`, `<strong>${top5.toFixed(1)}%</strong>`] }
      )}
      ${
        vanzariActive.length
          ? `<p style="font-size:12px;color:var(--text-muted)">Scoase din topul clienților, ca vânzări de active (spot), nu clienți comerciali: ${vanzariActive
              .map((c) => `${esc(c.nume)} (${money(c.net)})`)
              .join(", ")}. Procentele clienților sunt din vânzările comerciale: ${money(vanzariComerciale)} = total vânzări ${money(vanzariNetAn + totalActive)} minus ${money(
              totalActive
            )} vânzări de active. Vânzările de active lipsesc și din cifra de afaceri pe 12 luni, din creanțe și din DSO.</p>`
          : ""
      }

      <h2>Top 5 furnizori în ${anCurent} (concentrarea aprovizionării)</h2>
      ${table(
        [`Furnizor`, `Achiziții ${anCurent} (net)`, "% din total", "Facturi", "Ultima factură"],
        topFurnizori.map((c) => [
          esc(c.nume),
          money(c.net),
          achizitiiNetAn > 0 ? ((Number(c.net) / achizitiiNetAn) * 100).toFixed(1) + "%" : "—",
          String(c.facturi),
          esc(String(c.ultima || "")),
        ]),
        { total: ["<strong>Top 5</strong>", `<strong>${money(topFurnizori.reduce((s, c) => s + Number(c.net), 0))}</strong>`, `<strong>${furn5.toFixed(1)}%</strong>`, "", ""] }
      )}
      <p style="font-size:12px;color:var(--text-muted)">Amândouă topurile sunt pe anul în curs, 1 ianuarie ${anCurent} → ${dataRo(aziStr)}, fără TVA și fără intercompany. ${
        achizitiiNetAn > 0
          ? `Total vânzări ${money(vanzariNetAn)}${vanzariActive.length ? " (fără vânzările de active)" : ""}, total achiziții ${money(achizitiiNetAn)}.`
          : `Total vânzări ${money(vanzariNetAn)}${vanzariActive.length ? " (fără vânzările de active)" : ""}. Nu sunt facturi de achiziție pe ${anCurent} — tabelul de furnizori se umple după importul facturilor de la <a href="/import">Import</a>.`
      }</p>`;

    const blocSugestii = `
      <h2>Ce ar îmbunătăți punctajul</h2>
      <ol style="line-height:1.7">${sugestii.map((s) => `<li>${s}</li>`).join("")}</ol>
      <p style="font-size:12px;color:var(--text-muted)">Nu sunt consultant de credit — raportul arată indicatorii standard pe datele din ERP; dosarul final se face cu banca și contabilul.</p>`;

    // --- partea scrisă a dosarului ----------------------------------------
    const texte = await citesteTexteBanca();
    const anulTrecut = coloaneLuna[1] && coloaneLuna[1].b ? coloaneLuna[1].b : null;
    const comentarii = comentariulIndicatorilor(
      refLuna,
      anulTrecut,
      refLuna ? etichetaLuna(refLuna.pana) : "",
      top1,
      topClienti.length ? topClienti[0].nume : ""
    );
    const blocComentariu = sectiuneComentariu(comentarii);

    const sectiunePrezentare = texte.prezentare
      ? `<h2>Prezentarea firmei</h2>${textLiber(texte.prezentare)}`
      : `<h2>Prezentarea firmei</h2><div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">Prezentarea firmei nu e scrisă încă. Se completează o singură dată, din raportul de indicatori, și apare de aici încolo la începutul fiecărui dosar.</div>`;
    const sectiuneMasuri = texte.masuri ? `<h2>Măsurile pe care ni le asumăm</h2>${textLiber(texte.masuri)}` : "";
    const sectiuneConcluzie = texte.concluzie ? `<h2>Ce cerem băncii</h2>${textLiber(texte.concluzie)}` : "";

    // Editorul apare doar în ERP, nu în dosarul tipărit.
    // Lista vânzărilor de active, ținută de administrator. Stă doar în pagina din
    // ERP, nu și în dosarul tipărit: în dosar rămâne doar ce s-a scos și de ce.
    const numeExcluse = excluse.length
      ? await db.prepare(`SELECT id, nume FROM parteneri WHERE id IN (${excluse.join(",")}) ORDER BY nume`).all().catch(() => [])
      : [];
    const editorActive = `
      <div style="max-width:900px;margin:4px 0 20px;padding:10px 14px;border:1px dashed var(--border,#d8dce3);border-radius:8px">
        <div style="font-weight:600;font-size:14px;margin-bottom:4px">Vânzări de active (spot), scoase din topul clienților</div>
        <p style="font-size:12px;color:var(--text-muted);margin:0 0 8px">Clientul trecut aici iese din top și din procentele de concentrare: o vânzare de active nu e un client care cumpără din nou. Sub tabel se spune cine a ieșit și cu ce sumă. Doar administratorul vede lista asta.</p>
        ${numeExcluse
          .map(
            (p) => `<form method="post" action="/rapoarte/indicatori/active" class="inline-form" style="margin:0 0 6px">
            <input type="hidden" name="actiune" value="pune"><input type="hidden" name="partener_id" value="${Number(p.id)}">
            <strong>${esc(numeCurat(p.nume))}</strong> <button class="btn small secondary" type="submit">Pune înapoi în top</button></form>`
          )
          .join("")}
        ${
          topClienti15.length
            ? `<form method="post" action="/rapoarte/indicatori/active" class="inline-form">
            <input type="hidden" name="actiune" value="scoate">
            <select name="partener_id">${topClienti15.map((c) => `<option value="${Number(c.id)}">${esc(c.nume)} · ${money(c.net)}</option>`).join("")}</select>
            <button class="btn small" type="submit">Scoate din top: vânzare de active</button></form>`
            : ""
        }
      </div>`;

    const editorTexte = `
      <h2>Partea scrisă a dosarului</h2>
      <p style="color:var(--text-muted);font-size:13px;max-width:900px;margin:-4px 0 12px">
        Textele de aici intră în raportul pentru bancă, înaintea tabelelor. Comentariul indicatorilor se scrie singur,
        din cifrele de mai sus — ce e în paranteze drepte rămâne de completat de tine. Ce scrii aici se păstrează și se
        refolosește la fiecare raport.
      </p>
      ${TEXTE_BANCA.map(
        (t) => `
        <form method="post" action="/rapoarte/indicatori/text" class="form" style="max-width:900px;margin-bottom:18px">
          <input type="hidden" name="cheie" value="${t.cheie}">
          <label class="field"><span>${esc(t.eticheta)}</span>
            <textarea name="valoare" rows="${t.randuri}" style="font-family:inherit">${esc(texte[t.cheie] || t.implicit)}</textarea>
          </label>
          <p style="font-size:12px;color:var(--text-muted);margin:-6px 0 8px">${esc(t.ajutor)}</p>
          <button class="btn" type="submit">Salvează</button>
        </form>`
      ).join("")}`;

    return {
      sectiuneBilant, carduri, tabelIndicatori, tabelTopuri, blocSugestii,
      sectiunePrezentare, blocComentariu, sectiuneMasuri, sectiuneConcluzie, editorTexte, editorActive,
      refLuna, estimare, aziStr,
      perioada: refLuna ? etichetaLuna(refLuna.pana) : "",
      deLa: refLuna ? refLuna.deLa : null,
      panaLa: refLuna ? refLuna.pana : null,
    };
  }

  // ---- raportul, așa cum se vede în ERP ----------------------------------
  router.get("/rapoarte/indicatori", async (ctx) => {
    const r = await construiesteRaportBanca();
    const continut = `
      <div class="actions" style="margin:0 0 14px">
        <a class="link-btn" href="/rapoarte/indicatori/raport-banca" target="_blank" rel="noopener">Generează raport pentru bancă</a>
      </div>
      <p style="font-size:12px;color:var(--text-muted);margin:-8px 0 16px">Butonul deschide aceleași cifre ca o singură pagină de tipărit — antet cu firma și perioada, toate tabelele, fără meniuri și fără butoane. Din ea salvezi PDF-ul pe care îl trimiți la bancă.</p>
      ${r.sectiuneBilant}${r.carduri}${r.tabelIndicatori}${r.tabelTopuri}${ctx.user && ctx.user.rol === "admin" ? r.editorActive : ""}${r.blocSugestii}
      ${r.blocComentariu}
      ${ctx.user && ctx.user.rol === "admin" ? r.editorTexte : ""}`;
    send(ctx.res, 200, pagina(ctx, "Indicatori financiari — ochii băncii", "/rapoarte/indicatori", continut));
  });

  // Vânzările de active scoase din topul clienților (vezi CHEIE_ACTIVE): doar
  // administratorul le trece pe listă sau le pune înapoi.
  router.post("/rapoarte/indicatori/active", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/rapoarte/indicatori");
    const b = ctx.body || {};
    const actiune = String(b.actiune || "");
    const id = parseInt(b.partener_id, 10) || 0;
    const p = id ? await db.prepare("SELECT id, nume FROM parteneri WHERE id = ?").get(id).catch(() => null) : null;
    if (!p || !["scoate", "pune"].includes(actiune)) return redirect(ctx.res, "/rapoarte/indicatori#topuri");
    const lista = await parteneriVanzariActive();
    const noua = actiune === "pune" ? lista.filter((x) => x !== id) : [...new Set(lista.concat([id]))];
    await db
      .prepare(
        `INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)
         ON CONFLICT (cheie) DO UPDATE SET valoare = EXCLUDED.valoare, actualizat_la = EXCLUDED.actualizat_la`
      )
      .run(CHEIE_ACTIVE, JSON.stringify(noua), azi());
    console.log(`[indicatori] ${ctx.user.nume || "?"}: ${actiune === "pune" ? "pus înapoi în topul clienților" : "scos din topul clienților (vânzare de active)"} ${numeCurat(p.nume)}`);
    return redirect(ctx.res, "/rapoarte/indicatori#topuri");
  });

  router.post("/rapoarte/indicatori/text", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/rapoarte/indicatori");
    const b = ctx.body || {};
    const cheie = String(b.cheie || "");
    if (!TEXTE_BANCA.some((t) => t.cheie === cheie)) return redirect(ctx.res, "/rapoarte/indicatori");
    // Textul se salvează ca text. Se redă escapat, deci ce lipește omul acolo
    // se vede, nu se execută.
    await db
      .prepare(
        `INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)
         ON CONFLICT (cheie) DO UPDATE SET valoare = EXCLUDED.valoare, actualizat_la = EXCLUDED.actualizat_la`
      )
      .run("banca_" + cheie, String(b.valoare || "").slice(0, 20000), azi());
    return redirect(ctx.res, "/rapoarte/indicatori");
  });

  // ---- aceleași cifre, ca dosar de tipărit --------------------------------
  // Pagină de sine stătătoare: fără bara de sus, fără subnavigație, fără
  // butoane. Ce apasă omul e Ctrl+P, iar ce iese e PDF-ul care pleacă la
  // bancă — de-aia are antet cu firma, perioada și data generării, iar
  // tabelele nu se rup între pagini.
  router.get("/rapoarte/indicatori/raport-banca", async (ctx) => {
    const r = await construiesteRaportBanca();
    const firma =
      (await db.prepare("SELECT nume, cui FROM firme ORDER BY implicita DESC, id ASC LIMIT 1").get()) || { nume: "", cui: "" };
    const perioadaTxt = r.panaLa
      ? `Perioada de referință: ${r.deLa ? dataRo(r.deLa) + " – " : "până la "}${dataRo(r.panaLa)}`
      : "Perioada de referință: nu e încărcată nicio balanță";
    const corp = `
      <div class="antet-banca">
        <div>
          <h1>Dosar financiar — indicatori pentru bancă</h1>
          <p class="firma">${esc(firma.nume || "")}${firma.cui ? ` · CUI ${esc(firma.cui)}` : ""}</p>
          <p class="meta">${esc(perioadaTxt)} · Generat la ${dataRo(r.aziStr)}${ctx.user && ctx.user.nume ? ` de ${esc(ctx.user.nume)}` : ""}</p>
        </div>
        <button class="tipar" type="button" onclick="window.print()">Tipărește / salvează PDF</button>
      </div>
      ${r.sectiunePrezentare}
      ${r.sectiuneBilant}${r.carduri}${r.tabelIndicatori}${r.tabelTopuri}
      ${r.blocComentariu}
      ${r.sectiuneMasuri}
      ${r.sectiuneConcluzie}
      ${r.blocSugestii}
      <p class="subsol">Cifrele contabile provin din balanțele SmartBill Conta încărcate în ERP; cele comerciale, din facturile din ERP. Documentul e o pregătire de dosar, nu un bilanț semnat și nu o ofertă de creditare.</p>`;
    const html = `<!doctype html>
<html lang="ro"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dosar financiar pentru bancă${firma.nume ? " · " + esc(firma.nume) : ""}</title>
<link rel="stylesheet" href="/style.css">
<style>
  body { background:#fff; margin:0; }
  .foaie { max-width:1100px; margin:0 auto; padding:28px 32px 60px; }
  .antet-banca { display:flex; align-items:flex-start; justify-content:space-between; gap:24px; border-bottom:2px solid var(--border,#d8dce3); padding-bottom:14px; margin-bottom:22px; }
  .antet-banca h1 { margin:0 0 6px; font-size:22px; }
  .antet-banca .firma { margin:0 0 2px; font-weight:600; }
  .antet-banca .meta { margin:0; font-size:12px; color:var(--text-muted,#6b7280); }
  .tipar { flex:none; padding:9px 16px; border:1px solid var(--border,#d8dce3); border-radius:6px; background:#fff; cursor:pointer; font:inherit; }
  .tipar:hover { background:#f3f4f6; }
  h2 { margin:26px 0 10px; font-size:15px; text-transform:uppercase; letter-spacing:.04em; }
  .subsol { margin-top:28px; font-size:11px; color:var(--text-muted,#6b7280); }
  .flash { padding:10px 12px; border:1px solid; border-radius:6px; margin:10px 0; }
  table.table { width:100%; }
  @media print {
    @page { size: A4 landscape; margin: 12mm; }
    .tipar { display:none; }
    .foaie { max-width:none; padding:0; }
    body { font-size:10px; }
    table.table { page-break-inside:avoid; font-size:9px; }
    h2 { page-break-after:avoid; }
    a { color:inherit; text-decoration:none; }
  }
</style></head>
<body><div class="foaie">${dateleInText(corp)}</div></body></html>`;
    send(ctx.res, 200, html);
  });

  // ---- Financiar: comparație la zi cu anii precedenți ---------------------
  router.get("/rapoarte/comparatie", async (ctx) => {
    const aziStr = azi();
    const anCurent = Number(aziStr.slice(0, 4));
    const mmzz = aziStr.slice(5, 10);
    const ani = [anCurent, anCurent - 1, anCurent - 2];

    async function perioada(an) {
      const deLa = `${an}-01-01`;
      const panaLa = `${an}-${mmzz}`;
      const vanzari = await db
        .prepare(
          `SELECT COALESCE(SUM(n.net),0) AS net, COALESCE(SUM(t.total),0) AS total, COUNT(*) AS nr, COUNT(DISTINCT f.partener_id) AS clienti
           FROM (SELECT * FROM facturi WHERE activ = 1) f
           JOIN (SELECT factura_id, SUM(cantitate*pret_unitar) AS net FROM facturi_linii GROUP BY factura_id) n ON n.factura_id = f.id
           JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
           WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ? AND f.data_emiterii <= ?`
        )
        .get(deLa, panaLa);
      const achizitii = await db
        .prepare(
          `SELECT COALESCE(SUM(t.total),0) AS total FROM (SELECT * FROM facturi WHERE activ = 1) f JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
           WHERE f.directie = 'achizitie' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ? AND f.data_emiterii <= ?`
        )
        .get(deLa, panaLa);
      const incasari = await db
        .prepare(
          `SELECT COALESCE(SUM(pl.suma),0) AS s FROM (SELECT * FROM plati WHERE activ = 1) pl JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = pl.factura_id
           WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND pl.data >= ? AND pl.data <= ?`
        )
        .get(deLa, panaLa);
      return {
        an,
        net: Number(vanzari.net),
        total: Number(vanzari.total),
        nr: Number(vanzari.nr),
        clienti: Number(vanzari.clienti),
        mediaFactura: Number(vanzari.nr) > 0 ? Number(vanzari.total) / Number(vanzari.nr) : 0,
        achizitii: Number(achizitii.total),
        incasari: Number(incasari.s),
      };
    }
    const date = [];
    for (const an of ani) date.push(await perioada(an));
    const [c, p1, p2] = date;

    const delta = (a, b) => (b > 0 ? (((a - b) / b) * 100).toFixed(1) + "%" : "—");
    const culoare = (a, b) => (b > 0 ? (a >= b ? "var(--success)" : "var(--danger)") : "inherit");
    const rand = (nume, camp, fmt = money) => [
      nume,
      fmt(c[camp]),
      `${fmt(p1[camp])} <span style="color:${culoare(c[camp], p1[camp])};font-size:12px">(${delta(c[camp], p1[camp])})</span>`,
      `${fmt(p2[camp])} <span style="color:${culoare(c[camp], p2[camp])};font-size:12px">(${delta(c[camp], p2[camp])})</span>`,
    ];
    const nrFmt = (x) => String(Math.round(x));

    // Vânzări lunare pe cei 3 ani, pentru grafic comparativ.
    const lunar = await db
      .prepare(
        `SELECT SUBSTR(f.data_emiterii,1,4) AS an, SUBSTR(f.data_emiterii,6,2) AS luna, COALESCE(SUM(t.total),0) AS v
         FROM (SELECT * FROM facturi WHERE activ = 1) f JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
         WHERE f.directie='vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ?
         GROUP BY SUBSTR(f.data_emiterii,1,4), SUBSTR(f.data_emiterii,6,2)`
      )
      .all(`${anCurent - 2}-01-01`);
    const gr = {};
    for (const r of lunar) (gr[r.luna] ||= {})[r.an] = Number(r.v);
    const maxLunar = Math.max(1, ...lunar.map((r) => Number(r.v)));

    const continut = `
      <p style="color:var(--text-muted);font-size:13px">Aceeași perioadă în fiecare an: <strong>1 ianuarie → ${esc(mmzz.replace("-", "."))}</strong> — mere cu mere, la zi.</p>
      ${table(
        ["Indicator", `${anCurent} (curent)`, `${anCurent - 1} (vs. curent)`, `${anCurent - 2} (vs. curent)`],
        [
          rand("Vânzări (cu TVA)", "total"),
          rand("Vânzări (net, fără TVA)", "net"),
          rand("Încasări efective", "incasari"),
          rand("Costuri (facturi furnizori, cu TVA)", "achizitii"),
          rand("Facturi emise", "nr", nrFmt),
          rand("Clienți activi (au cumpărat)", "clienti", nrFmt),
          rand("Valoarea medie a facturii", "mediaFactura"),
        ]
      )}
      ${c.achizitii === 0 ? '<p style="font-size:12px;color:var(--warn)">Costurile arată 0 pentru că facturile de furnizori nu sunt încă importate în ERP.</p>' : ""}

      <h2>Vânzări pe luni — ${anCurent} vs. ${anCurent - 1} vs. ${anCurent - 2}</h2>
      <div class="chart">
        ${["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"]
          .map((luna) => {
            const v = (an) => (gr[luna] || {})[String(an)] || 0;
            return `<div class="chart-row">
              <div class="chart-label">luna ${luna}</div>
              <div class="chart-bars">
                ${bar((v(anCurent) / maxLunar) * 100, "verde")}
                ${bar((v(anCurent - 1) / maxLunar) * 100, "rosu")}
                ${bar((v(anCurent - 2) / maxLunar) * 100, "galbena")}
              </div>
              <div class="chart-values">${money(v(anCurent))} / ${money(v(anCurent - 1))} / ${money(v(anCurent - 2))}</div>
            </div>`;
          })
          .join("")}
      </div>
      <p style="font-size:12px;color:var(--text-muted)">Verde = ${anCurent}, roșu = ${anCurent - 1}, galben = ${anCurent - 2}. Luna curentă e parțială.</p>
    `;
    send(ctx.res, 200, pagina(ctx, `Comparație la zi: ${anCurent} vs. ${anCurent - 1} vs. ${anCurent - 2}`, "/rapoarte/comparatie", continut));
  });

  // ---- Comercial: profitabilitate pe agent și pe client -----------------
  // Marja reală se poate calcula doar acolo unde liniile de factură au produs
  // cu preț de achiziție cunoscut. Facturile importate din SmartBill au o
  // singură linie sumar, fără produse — pentru ele arătăm venitul, iar
  // coloana de marjă spune explicit cât din venit ARE cost cunoscut, ca să nu
  // pretindem o profitabilitate pe care n-avem de unde s-o știm.
  router.get("/rapoarte/agenti", async (ctx) => {
    const nrLuni = Math.min(240, Math.max(1, parseInt(ctx.query.luni || "12", 10) || 12));
    const luni = lunileUltimele(nrLuni);
    const deLa = luni[0] + "-01";
    const agentAles = parseInt(ctx.query.agent, 10) || null;

    const COST_LINIE = cost.costLinie(await cost.rataFirma());
    const SUB_COST =
      `(SELECT fl.factura_id, SUM(${COST_LINIE}) AS cost, SUM(${cost.VENIT_CU_COST_REAL}) AS venit_cu_cost FROM facturi_linii fl LEFT JOIN produse pr ON pr.id = fl.produs_id GROUP BY fl.factura_id)`;
    const SUB_NET = "(SELECT factura_id, SUM(cantitate * pret_unitar) AS net FROM facturi_linii GROUP BY factura_id)";

    const peAgent = await db
      .prepare(
        `SELECT u.id, u.nume,
                COUNT(DISTINCT p.id) AS clienti,
                COUNT(DISTINCT f.id) AS facturi,
                COALESCE(SUM(n.net), 0) AS venit,
                COALESCE(SUM(c.cost), 0) AS cost,
                COALESCE(SUM(c.venit_cu_cost), 0) AS venit_cu_cost,
                COALESCE(SUM(COALESCE(t.total,0) - COALESCE(pl.platit,0)), 0) AS sold
         FROM utilizatori u
         LEFT JOIN parteneri p ON p.agent_id = u.id AND p.tip IN ('client','ambele')
         LEFT JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.partener_id = p.id AND f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ?
         LEFT JOIN ${SUB_NET} n ON n.factura_id = f.id
         LEFT JOIN ${SUB_COST} c ON c.factura_id = f.id
         LEFT JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
         LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
         WHERE u.activ = 1
         GROUP BY u.id, u.nume
         ORDER BY venit DESC`
      )
      .all(deLa);

    const pipelineAgent = await db
      .prepare(
        `SELECT COALESCE(o.atribuit_lui, p.agent_id) AS agent_id, COALESCE(SUM(o.valoare_estimata),0) AS valoare
         FROM oportunitati o LEFT JOIN parteneri p ON p.id = o.partener_id
         WHERE o.stadiu NOT IN ('castigat','pierdut')
         GROUP BY COALESCE(o.atribuit_lui, p.agent_id)`
      )
      .all();
    const pipelineMap = Object.fromEntries(pipelineAgent.map((r) => [r.agent_id, Number(r.valoare)]));

    let detaliuClienti = "";
    if (agentAles) {
      const agent = await db.prepare("SELECT nume FROM utilizatori WHERE id = ?").get(agentAles);
      const clienti = await db
        .prepare(
          `SELECT p.id, p.nume,
                  COUNT(DISTINCT f.id) AS facturi,
                  COALESCE(SUM(n.net), 0) AS venit,
                  COALESCE(SUM(c.cost), 0) AS cost,
                  COALESCE(SUM(c.venit_cu_cost), 0) AS venit_cu_cost,
                  COALESCE(SUM(COALESCE(t.total,0) - COALESCE(pl.platit,0)), 0) AS sold
           FROM parteneri p
           LEFT JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.partener_id = p.id AND f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ?
           LEFT JOIN ${SUB_NET} n ON n.factura_id = f.id
           LEFT JOIN ${SUB_COST} c ON c.factura_id = f.id
           LEFT JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
           LEFT JOIN ${SUB_PLATIT} pl ON pl.factura_id = f.id
           WHERE p.agent_id = ? AND p.tip IN ('client','ambele')
           GROUP BY p.id, p.nume
           ORDER BY venit DESC`
        )
        .all(deLa, agentAles);
      detaliuClienti = `
        <h2>Clienții lui ${esc(agent ? agent.nume : "?")} — profitabilitate pe client</h2>
        ${table(
          ["Client", "Facturi", "Venit net", "Marjă", "% din venit cu cost măsurat", "Sold de încasat"],
          clienti.map((c) => {
            const marja = Number(c.venit) - Number(c.cost);
            const acoperire = Number(c.venit) > 0 ? (Number(c.venit_cu_cost) / Number(c.venit)) * 100 : 0;
            return [
              `<a href="/parteneri/${c.id}">${esc(c.nume)}</a>`,
              c.facturi,
              money(c.venit),
              Number(c.venit) > 0 ? `${money(marja)} (${((marja / Number(c.venit)) * 100).toFixed(1)}%)` : "—",
              `${acoperire.toFixed(0)}%`,
              money(Math.max(0, c.sold)),
            ];
          })
        )}`;
    }

    const optiuni = [3, 6, 12, 24, 240]
      .map((n) => `<option value="${n}"${nrLuni === n ? " selected" : ""}>${n >= 240 ? "tot istoricul" : `ultimele ${n} de luni`}</option>`)
      .join("");

    const continut = `
      <form class="filtre" method="get" action="/rapoarte/agenti">
        <select name="luni" onchange="this.form.submit()">${optiuni}</select>
        <select name="agent" onchange="this.form.submit()">
          <option value="">— alege un agent pentru detaliu pe clienți —</option>
          ${peAgent.map((a) => `<option value="${a.id}"${agentAles === a.id ? " selected" : ""}>${esc(a.nume)}</option>`).join("")}
        </select>
      </form>

      <h2>Profitabilitate pe agent</h2>
      ${table(
        ["Agent", "Clienți", "Facturi", "Venit net", "Marjă", "% din venit cu cost măsurat", "Pipeline deschis", "Sold de încasat", ""],
        peAgent.map((a) => {
          const marja = Number(a.venit) - Number(a.cost);
          const acoperire = Number(a.venit) > 0 ? (Number(a.venit_cu_cost) / Number(a.venit)) * 100 : 0;
          return [
            esc(a.nume),
            a.clienti,
            a.facturi,
            money(a.venit),
            Number(a.venit) > 0 ? `${money(marja)} (${((marja / Number(a.venit)) * 100).toFixed(1)}%)` : "—",
            `${acoperire.toFixed(0)}%`,
            money(pipelineMap[a.id] || 0),
            money(Math.max(0, a.sold)),
            `<a class="link-btn" href="/rapoarte/agenti?luni=${nrLuni}&agent=${a.id}">clienții lui →</a> <a class="link-btn" href="/crm/birou?agent=${a.id}">biroul lui →</a>`,
          ];
        })
      )}
      <p style="font-size:12px;color:var(--text-muted)">
        Marja e pe tot venitul. Costul se ia în trei trepte: rata reală a produsului din raportul de contabilitate, altfel
        prețul lui de achiziție, altfel rata de cost a firmei. Coloana „% din venit cu cost măsurat" spune cât din calcul
        stă pe cifre luate din gestiune și cât e estimat cu rata firmei — la 0% marja e o estimare cap-coadă, nu o măsurătoare.
      </p>
      ${detaliuClienti}
    `;
    send(ctx.res, 200, pagina(ctx, "Profitabilitate pe agent & client", "/rapoarte/agenti", continut));
  });



  // ---- Comercial: facturări & încasări pe agent, lună de lună -------------
  // Două întrebări diferite, puse una lângă alta: cât a facturat fiecare agent
  // în luna X (după data facturii) și cât a intrat efectiv în bancă în luna X
  // (după data plății). Nu coincid niciodată — între ele stă termenul de
  // plată — și tocmai diferența e informația utilă.
  //
  // Împărțirea pe agenți e cea din ALOC_FACTURA, aceeași folosită la comision
  // și în biroul agentului: dacă un client e împărțit 60/40, și banii se împart
  // 60/40. Altfel raportul ăsta ar arăta alte cifre decât cele pe care le vede
  // agentul la el, iar oamenii s-ar certa pe care e „adevărat".
  router.get("/rapoarte/agenti-lunar", async (ctx) => {
    // Implicit se deschide pe luna în curs: ăsta e intervalul pe care se uită
    // omul de zece ori pe zi. Restul se aleg din selector.
    const interval = intervalDinQuery(ctx, 12, "luna_curenta");
    const { deLa, panaLa } = interval;
    const arata = ["ambele", "facturat", "incasat", "marja"].includes(String(ctx.query.arata)) ? String(ctx.query.arata) : "ambele";
    // Cu sau fara TVA. Contabilitatea vorbeste in net, banca in brut — raportul
    // le da pe amandoua, dar spune mereu, sus si mare, pe care o arata acum.
    const cuTva = String(ctx.query.tva || "fara") === "cu";
    const eticheta = cuTva ? "cu TVA" : "fără TVA";

    // Lunile din interval. Peste 24 de luni tabelul devine ilizibil pe lat,
    // așa că trecem automat pe granulație anuală.
    const luni = [];
    {
      let [a, l] = [Number(deLa.slice(0, 4)), Number(deLa.slice(5, 7))];
      const [aF, lF] = [Number(panaLa.slice(0, 4)), Number(panaLa.slice(5, 7))];
      while ((a < aF || (a === aF && l <= lF)) && luni.length < 400) {
        luni.push(`${a}-${String(l).padStart(2, "0")}`);
        l++;
        if (l > 12) {
          l = 1;
          a++;
        }
      }
    }
    const peAni = luni.length > 24;
    const coloane = peAni ? [...new Set(luni.map((m) => m.slice(0, 4)))] : luni;
    const cheia = (m) => (peAni ? m.slice(0, 4) : m);

    const facturat = await db
      .prepare(
        `SELECT al.utilizator_id AS agent, SUBSTR(f.data_emiterii, 1, 7) AS luna,
                COALESCE(SUM(COALESCE(${cuTva ? "t.total" : "n.net"},0) * al.procent / 100.0), 0) AS suma,
                COUNT(DISTINCT f.id) AS nr
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN ${ALOC_FACTURA} al ON al.factura_id = f.id
         LEFT JOIN ${SUB_NET} n ON n.factura_id = f.id
         LEFT JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
         WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
           AND f.data_emiterii >= ? AND f.data_emiterii <= ?
         GROUP BY al.utilizator_id, SUBSTR(f.data_emiterii, 1, 7)`
      )
      .all(deLa, panaLa);

    const incasat = await db
      .prepare(
        `SELECT al.utilizator_id AS agent, SUBSTR(pl.data, 1, 7) AS luna,
                COALESCE(SUM(pl.suma * al.procent / 100.0
                             ${cuTva ? "" : "* CASE WHEN COALESCE(t.total,0) > 0 OR (pl.storno = 1 AND COALESCE(t.total,0) < 0) THEN COALESCE(n.net,0) / t.total ELSE 1 END"}), 0) AS suma,
                COUNT(*) AS nr
         FROM ${cb.PLATI} pl
         JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = pl.factura_id
         JOIN ${ALOC_FACTURA} al ON al.factura_id = f.id
         LEFT JOIN ${SUB_NET} n ON n.factura_id = f.id
         LEFT JOIN ${SUB_TOTAL} t ON t.factura_id = f.id
         WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
           AND pl.data >= ? AND pl.data <= ?
         GROUP BY al.utilizator_id, SUBSTR(pl.data, 1, 7)`
      )
      .all(deLa, panaLa);

    // Marja pe facturile emise în lună. Costul vine din lib/cost.js — rata reală
    // din contabilitate, altfel rețeta produsului, altfel prețul de achiziție,
    // altfel rata firmei. Se calculează ÎNTOTDEAUNA pe net, chiar dacă butonul
    // de sus e pe „cu TVA": un cost fără TVA scăzut dintr-o vânzare cu TVA ar
    // da o marjă falsă, mai mare cu vreo nouăsprezece procente.
    const COST_LINIE_LUNAR = cost.costLinie(await cost.rataFirma());
    const SUB_COST_LUNAR = `(SELECT fl.factura_id, SUM(${COST_LINIE_LUNAR}) AS cost,
                                    SUM(${cost.VENIT_CU_COST_REAL}) AS venit_masurat
                               FROM facturi_linii fl LEFT JOIN produse pr ON pr.id = fl.produs_id
                              GROUP BY fl.factura_id)`;
    const costuri = await db
      .prepare(
        `SELECT al.utilizator_id AS agent, SUBSTR(f.data_emiterii, 1, 7) AS luna,
                COALESCE(SUM(COALESCE(c.cost,0) * al.procent / 100.0), 0) AS cost,
                COALESCE(SUM(COALESCE(c.venit_masurat,0) * al.procent / 100.0), 0) AS masurat,
                COALESCE(SUM(COALESCE(n.net,0) * al.procent / 100.0), 0) AS net
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN ${ALOC_FACTURA} al ON al.factura_id = f.id
         LEFT JOIN ${SUB_NET} n ON n.factura_id = f.id
         LEFT JOIN ${SUB_COST_LUNAR} c ON c.factura_id = f.id
         WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
           AND f.data_emiterii >= ? AND f.data_emiterii <= ?
         GROUP BY al.utilizator_id, SUBSTR(f.data_emiterii, 1, 7)`
      )
      .all(deLa, panaLa)
      .catch(() => []);

    const utilizatori = await db.prepare("SELECT id, nume, rol, activ FROM utilizatori").all();
    const numeAgent = new Map(utilizatori.map((u) => [u.id, u.nume]));

    // agent -> { luna -> {f, i, cost, net, masurat}, totaluri }
    const date = new Map();
    const linie = (id) => {
      if (!date.has(id))
        date.set(id, {
          id, nume: numeAgent.get(id) || "Fără agent", pe: new Map(),
          totalF: 0, totalI: 0, nrF: 0, nrI: 0, totalCost: 0, totalNet: 0, totalMasurat: 0,
        });
      return date.get(id);
    };
    const celula = (r, k) => {
      if (!r.pe.has(k)) r.pe.set(k, { f: 0, i: 0, cost: 0, net: 0, masurat: 0 });
      return r.pe.get(k);
    };
    for (const r of facturat) {
      const k = cheia(String(r.luna || ""));
      if (!coloane.includes(k)) continue;
      const x = linie(r.agent);
      celula(x, k).f += Number(r.suma) || 0;
      x.totalF += Number(r.suma) || 0;
      x.nrF += Number(r.nr) || 0;
    }
    for (const r of incasat) {
      const k = cheia(String(r.luna || ""));
      if (!coloane.includes(k)) continue;
      const x = linie(r.agent);
      celula(x, k).i += Number(r.suma) || 0;
      x.totalI += Number(r.suma) || 0;
      x.nrI += Number(r.nr) || 0;
    }
    for (const r of costuri) {
      const k = cheia(String(r.luna || ""));
      if (!coloane.includes(k)) continue;
      const x = linie(r.agent);
      const c = celula(x, k);
      c.cost += Number(r.cost) || 0;
      c.net += Number(r.net) || 0;
      c.masurat += Number(r.masurat) || 0;
      x.totalCost += Number(r.cost) || 0;
      x.totalNet += Number(r.net) || 0;
      x.totalMasurat += Number(r.masurat) || 0;
    }

    // Și agentul rămas pe minus (doar facturi cu minus în perioadă) trebuie să se vadă.
    const randuri = [...date.values()].filter((r) => Math.abs(r.totalF) > 0.005 || Math.abs(r.totalI) > 0.005).sort((a, b) => b.totalF - a.totalF || b.totalI - a.totalI);
    const totalPeColoana = coloane.map((k) => ({
      k,
      f: randuri.reduce((s, r) => s + (r.pe.get(k) ? r.pe.get(k).f : 0), 0),
      i: randuri.reduce((s, r) => s + (r.pe.get(k) ? r.pe.get(k).i : 0), 0),
      cost: randuri.reduce((s, r) => s + (r.pe.get(k) ? r.pe.get(k).cost : 0), 0),
      net: randuri.reduce((s, r) => s + (r.pe.get(k) ? r.pe.get(k).net : 0), 0),
      masurat: randuri.reduce((s, r) => s + (r.pe.get(k) ? r.pe.get(k).masurat : 0), 0),
    }));
    const totalF = randuri.reduce((s, r) => s + r.totalF, 0);
    const totalI = randuri.reduce((s, r) => s + r.totalI, 0);
    const totalCost = randuri.reduce((s, r) => s + r.totalCost, 0);
    const totalNet = randuri.reduce((s, r) => s + r.totalNet, 0);
    const totalMasurat = randuri.reduce((s, r) => s + r.totalMasurat, 0);
    const totalMarja = totalNet - totalCost;
    const acoperireMarja = totalNet > 0 ? (totalMasurat / totalNet) * 100 : 0;
    // Marja se scrie în procente doar când există venit — altfel „0%" ar fi o
    // afirmație despre ceva ce nu s-a vândut.
    const proc = (marja, net) => (net > 0 ? `${((marja / net) * 100).toFixed(1)}%` : "—");

    // Export CSV: aceleași cifre, pentru cine vrea să le ducă în Excel.
    if (String(ctx.query.format) === "csv") {
      const q = (v) => `"${String(v).replace(/"/g, '""')}"`;
      const n2 = (v) => Number(v || 0).toFixed(2).replace(".", ",");
      const et = cuTva ? "cu TVA" : "fara TVA";
      const cap = [
        "Agent",
        ...coloane.flatMap((k) => [`${k} facturat (${et})`, `${k} incasat (${et})`, `${k} marja (net)`]),
        `Total facturat (${et})`,
        `Total incasat (${et})`,
        "Vanzari nete",
        "Cost marfa",
        "Marja",
        "Marja %",
        "Cost masurat %",
      ];
      const linii = randuri.map((r) => {
        const marja = r.totalNet - r.totalCost;
        const acop = r.totalNet > 0 ? (r.totalMasurat / r.totalNet) * 100 : 0;
        return [
          q(r.nume),
          ...coloane.flatMap((k) => {
            const c = r.pe.get(k) || { f: 0, i: 0, cost: 0, net: 0 };
            return [n2(c.f), n2(c.i), n2(c.net - c.cost)];
          }),
          n2(r.totalF),
          n2(r.totalI),
          n2(r.totalNet),
          n2(r.totalCost),
          n2(marja),
          r.totalNet > 0 ? n2((marja / r.totalNet) * 100) : "",
          r.totalNet > 0 ? n2(acop) : "",
        ];
      });
      const totalLinie = [
        "TOTAL",
        ...totalPeColoana.flatMap((c) => [n2(c.f), n2(c.i), n2(c.net - c.cost)]),
        n2(totalF),
        n2(totalI),
        n2(totalNet),
        n2(totalCost),
        n2(totalMarja),
        totalNet > 0 ? n2((totalMarja / totalNet) * 100) : "",
        totalNet > 0 ? n2(acoperireMarja) : "",
      ];
      const csv = "﻿" + [cap.map(q).join(";"), ...linii.map((l) => l.join(";")), totalLinie.join(";")].join("\r\n");
      return send(ctx.res, 200, csv, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="agenti-${deLa}_${panaLa}.csv"`,
      });
    }

    const linkCsv = `/rapoarte/agenti-lunar?${new URLSearchParams({ perioada: interval.preset, de_la: deLa, pana_la: panaLa, arata, tva: cuTva ? "cu" : "fara", format: "csv" }).toString()}`;

    const celulaHtml = (c) => {
      const f = c ? c.f : 0;
      const i = c ? c.i : 0;
      const net = c ? c.net : 0;
      const marja = net - (c ? c.cost : 0);
      if (!f && !i && !net) return '<span style="color:var(--text-muted)">—</span>';
      if (arata === "facturat") return money(f);
      if (arata === "incasat") return money(i);
      if (arata === "marja")
        return net > 0
          ? `${money(marja)}<br><span style="font-size:11px;color:var(--text-muted)">${proc(marja, net)}</span>`
          : '<span style="color:var(--text-muted)">—</span>';
      return `${money(f)}<br><span style="font-size:11px;color:var(--success)">${money(i)}</span>${
        net > 0
          ? `<br><span style="font-size:11px;color:var(--primary)">marjă ${money(marja)} · ${proc(marja, net)}</span>`
          : ""
      }`;
    };

    const antet = [
      "Agent",
      ...coloane.map((k) => (peAni ? k : k.slice(5) + "." + k.slice(2, 4))),
      "Total facturat",
      "Total încasat",
      "Cost marfă",
      "Marjă",
    ];
    const corp = randuri.map((r) => {
      const marja = r.totalNet - r.totalCost;
      const acop = r.totalNet > 0 ? (r.totalMasurat / r.totalNet) * 100 : 0;
      return [
        `<a href="/crm/birou?agent=${r.id}">${esc(r.nume)}</a>`,
        ...coloane.map((k) => celulaHtml(r.pe.get(k))),
        `<strong>${money(r.totalF)}</strong>`,
        `<span style="color:var(--success)">${money(r.totalI)}</span>`,
        r.totalNet > 0
          ? `${money(r.totalCost)}<br><span style="font-size:11px;color:var(--text-muted)">măsurat pe ${acop.toFixed(0)}%</span>`
          : "—",
        r.totalNet > 0
          ? `<strong style="color:${marja >= 0 ? "var(--success)" : "var(--danger)"}">${money(marja)}</strong><br><span style="font-size:11px;color:var(--text-muted)">${proc(marja, r.totalNet)}</span>`
          : "—",
      ];
    });
    const randTotal = [
      "<strong>TOTAL</strong>",
      ...totalPeColoana.map((c) => celulaHtml(c)),
      `<strong>${money(totalF)}</strong>`,
      `<span style="color:var(--success)">${money(totalI)}</span>`,
      `<strong>${money(totalCost)}</strong>`,
      `<strong style="color:${totalMarja >= 0 ? "var(--success)" : "var(--danger)"}">${money(totalMarja)}</strong> <span style="font-size:11px;color:var(--text-muted)">${proc(totalMarja, totalNet)}</span>`,
    ];

    // Evoluția totală pe lună, ca să se vadă dintr-o privire dacă încasările
    // țin pasul cu facturarea.
    const maxLuna = Math.max(1, ...totalPeColoana.map((c) => Math.max(c.f, c.i)));

    const continut = `
      ${selectorPerioada(
        "/rapoarte/agenti-lunar",
        interval,
        `<select name="arata" onchange="this.form.submit()">
           <option value="ambele"${arata === "ambele" ? " selected" : ""}>facturat + încasat</option>
           <option value="facturat"${arata === "facturat" ? " selected" : ""}>doar facturat</option>
           <option value="incasat"${arata === "incasat" ? " selected" : ""}>doar încasat</option>
           <option value="marja"${arata === "marja" ? " selected" : ""}>doar marja</option>
         </select>
         <button type="submit" name="tva" value="fara" class="chip${cuTva ? "" : " activ"}">fără TVA</button>
         <button type="submit" name="tva" value="cu" class="chip${cuTva ? " activ" : ""}">cu TVA</button>
         <a class="link-btn" href="${linkCsv}">descarcă CSV</a>`
      )}

      <p style="margin:0 0 12px;font-size:14px">
        Sumele din raport sunt <strong>${eticheta}</strong>.
        ${cuTva
          ? "Adică exact banii de pe factură și exact banii intrați în cont."
          : "Adică baza de impozitare — încasările, care intră în cont cu TVA, sunt împărțite la raportul net/brut al facturii pe care s-au încasat."}
        Diferența nu e „restul de încasat": se încasează și facturi din lunile trecute, deci poate ieși și negativă.
      </p>

      <div class="cards">
        <div class="card"><div class="label">Facturat, ${eticheta}</div><div class="value">${money(totalF)}</div></div>
        <div class="card"><div class="label">Încasat, ${eticheta}</div><div class="value" style="color:var(--success)">${money(totalI)}</div></div>
        <div class="card"><div class="label">Diferență (facturat − încasat)</div><div class="value" style="color:${totalF - totalI >= 0 ? "inherit" : "var(--warn)"}">${money(totalF - totalI)}</div></div>
        <div class="card"><div class="label">Cost marfă (pe facturat)</div><div class="value">${money(totalCost)}</div>
          <div class="mic">măsurat pe ${acoperireMarja.toFixed(0)}% din venit, restul estimat</div></div>
        <div class="card"><div class="label">Marjă din facturat</div>
          <div class="value" style="color:${totalMarja >= 0 ? "var(--success)" : "var(--danger)"}">${money(totalMarja)}</div>
          <div class="mic">${proc(totalMarja, totalNet)} din ${money(totalNet)} vânzări nete</div></div>
      </div>

      <h2>Pe agent și ${peAni ? "an" : "lună"}</h2>
      ${table(antet, corp, { total: randTotal })}
      <p style="font-size:12px;color:var(--text-muted)">
        ${arata === "ambele" ? "În fiecare celulă: sus <strong>facturat</strong> (după data facturii), la mijloc, cu verde, <strong>încasat</strong> (după data plății), jos <strong>marja</strong> lunii, în lei și în procente. " : ""}
        ${arata === "marja" ? "În fiecare celulă: <strong>marja lunii</strong> în lei și în procente din vânzările nete ale lunii. " : ""}
        Încasarea se pune pe luna în care au intrat banii, nu pe luna facturii — de aceea liniile nu se
        potrivesc una peste alta, iar diferența e chiar creditul pe care îl dai clienților.
        ${peAni ? "Perioada aleasă depășește 24 de luni, așa că tabelul e grupat pe ani; alege un interval mai scurt pentru detaliu lunar." : ""}
      </p>
      <p style="font-size:12px;color:var(--text-muted);max-width:900px">
        <strong>Marja e pe facturat, nu pe încasat</strong>, și se calculează <strong>întotdeauna pe net</strong>,
        chiar dacă butonul de sus e pe „cu TVA" — un cost fără TVA scăzut dintr-o vânzare cu TVA ar arăta o marjă
        mai bună decât e. Costul mărfii se ia în patru trepte: rata reală a produsului din raportul de contabilitate,
        apoi <a href="/productie/retete">costul din rețeta lui</a>, apoi prețul de achiziție, iar pentru liniile fără
        produs identificat se estimează cu rata firmei. Coloana „Cost marfă" spune, pe fiecare agent, cât din venitul
        lui are cost <strong>măsurat</strong> și cât e estimat — la un procent mic, marja lui e o aproximare, nu o
        măsurătoare.
      </p>

      <h2>Total ${peAni ? "pe an" : "pe lună"} — facturat vs. încasat</h2>
      <div class="chart">
        ${totalPeColoana
          .map(
            (c) => `<div class="chart-row">
              <div class="chart-label">${esc(c.k)}</div>
              <div class="chart-bars">
                ${bar((c.f / maxLuna) * 100, "albastru")}
                ${bar((c.i / maxLuna) * 100, "verde")}
              </div>
              <div class="chart-values">${money(c.f)} / ${money(c.i)}${c.net > 0 ? ` · marjă ${money(c.net - c.cost)} (${proc(c.net - c.cost, c.net)})` : ""}</div>
            </div>`
          )
          .join("")}
      </div>
      <p style="font-size:12px;color:var(--text-muted)">
        Bară albastră = facturat, bară verde = încasat. Împărțirea pe agenți respectă alocările din
        <a href="/alocari">Alocări clienți</a>: un client împărțit 60/40 își duce și banii 60/40. Facturile între firmele
        grupului sunt scoase, ca să nu umfle cifrele nimănui.
      </p>
    `;
    send(ctx.res, 200, pagina(ctx, "Facturări & încasări pe agent, lunar", "/rapoarte/agenti-lunar", continut));
  });


  // ---- Comercial: forecast de vânzări ------------------------------------
  // Două surse, combinate transparent:
  //  1. Istoricul de facturare (10 ani de facturi importate) → sezonalitate
  //     (media aceleiași luni calendaristice din ultimii ani) × trendul
  //     ultimelor 12 luni față de precedentele 12.
  //  2. Pipeline-ul CRM → oportunitățile deschise, ponderate pe stadiu.
  // Scenariile optimist/pesimist vin din volatilitatea reală a ultimelor 12
  // luni (deviația față de medie), nu dintr-un procent inventat.
  router.get("/rapoarte/forecast", async (ctx) => {
    const aziStr = azi();
    const lunaCurenta = aziStr.slice(0, 7);

    // ---- orizontul prognozei ---------------------------------------------
    //
    // Cererea lui Vali: „standard să-mi arate până la final de an în curs, și
    // să am tot timpul filtru pentru interval custom pe lângă cele existente".
    //
    // Până acum se putea alege doar „următoarele N luni", pornind mereu din
    // luna curentă. Asta răspunde la „cum merge trimestrul", dar nu la
    // întrebarea pe care o pune oricine în septembrie: „cu ce închei anul".
    //
    // De-aia sunt acum patru feluri de a alege, iar implicit e primul:
    //   • până la final de an  — luna curentă → decembrie. Cât mai e de făcut.
    //   • anul întreg          — ianuarie → decembrie, cu lunile încheiate
    //                            afișate CU CIFRA REALĂ, nu cu o prognoză.
    //                            Ăsta e numărul „cum închei anul".
    //   • următoarele N luni   — ce era și până acum.
    //   • interval la alegere  — două luni, mereu la vedere.
    //
    // O lună deja încheiată nu se prognozează: se știe cât a fost. Dacă am
    // prezice-o, totalul ar fi o ficțiune peste o realitate cunoscută.
    const lunaPlus = (luna, n) => {
      const a = Number(luna.slice(0, 4));
      const m = Number(luna.slice(5, 7));
      const d = new Date(Date.UTC(a, m - 1 + n, 1));
      return d.toISOString().slice(0, 7);
    };
    const eLuna = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ""));
    const anCurent = Number(aziStr.slice(0, 4));
    const lunaCurentaNr = Number(aziStr.slice(5, 7));

    const ORIZONTURI = [
      ["an_curent", "până la final de an"],
      ["an_intreg", `anul ${anCurent} întreg (realizat + prognoză)`],
      ["3", "următoarele 3 luni"],
      ["6", "următoarele 6 luni"],
      ["9", "următoarele 9 luni"],
      ["12", "următoarele 12 luni"],
      ["custom", "interval la alegere"],
    ];
    // „luni" rămâne acceptat din adresă, ca linkurile vechi să nu se rupă.
    let orizont = String(ctx.query.orizont || (ctx.query.luni ? String(ctx.query.luni) : "an_curent"));
    if (!ORIZONTURI.some(([k]) => k === orizont)) orizont = "an_curent";

    const lunaDeLa = eLuna(ctx.query.de_la) ? String(ctx.query.de_la) : lunaCurenta;
    const lunaPanaLa = eLuna(ctx.query.pana_la) ? String(ctx.query.pana_la) : `${anCurent}-12`;

    let primaLuna = lunaCurenta;
    let ultimaLuna = `${anCurent}-12`;
    if (orizont === "an_intreg") {
      primaLuna = `${anCurent}-01`;
    } else if (orizont === "custom") {
      primaLuna = lunaDeLa <= lunaPanaLa ? lunaDeLa : lunaPanaLa;
      ultimaLuna = lunaDeLa <= lunaPanaLa ? lunaPanaLa : lunaDeLa;
    } else if (orizont !== "an_curent") {
      ultimaLuna = lunaPlus(lunaCurenta, Number(orizont) - 1);
    }
    // „până la final de an" în decembrie ar da zero luni; atunci arătăm măcar
    // luna curentă, altfel pagina e goală fix în luna în care contează.
    if (ultimaLuna < primaLuna) ultimaLuna = primaLuna;

    const lunileForecast = [];
    for (let l = primaLuna; l <= ultimaLuna && lunileForecast.length < 60; l = lunaPlus(l, 1))
      lunileForecast.push(l);
    const nrLuniForecast = lunileForecast.length;

    // Două serii din aceeași interogare, fiindcă sunt două întrebări diferite:
    //   • CU TVA — cât intră pe factură, adică ce se încasează;
    //   • FĂRĂ TVA — cifra de afaceri. TVA-ul nu e al nostru, e al statului,
    //     iar când Vali se uită la „cât fac anul ăsta", asta e cifra.
    // Se prognozează amândouă, cu același model, ca să nu apară tentația de a
    // împărți una la 1,19 — cotele diferă de la produs la produs.
    const istoric = await db
      .prepare(
        `SELECT SUBSTR(f.data_emiterii, 1, 7) AS luna,
                COALESCE(SUM(l.total), 0) AS valoare,
                COALESCE(SUM(n.net), 0) AS net,
                COUNT(*) AS nr
         FROM (SELECT * FROM facturi WHERE activ = 1) f
         JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         LEFT JOIN (SELECT factura_id, SUM(cantitate * pret_unitar) AS net
                      FROM facturi_linii GROUP BY factura_id) n ON n.factura_id = f.id
         WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
         GROUP BY SUBSTR(f.data_emiterii, 1, 7)
         ORDER BY luna`
      )
      .all();
    const valoarePeLuna = new Map(istoric.map((r) => [r.luna, Number(r.valoare)]));
    const netPeLuna = new Map(istoric.map((r) => [r.luna, Number(r.net)]));

    // Trend: ultimele 12 luni ÎNTREGI vs. precedentele 12.
    const luniIntregi = istoric.filter((r) => r.luna < lunaCurenta).map((r) => r.luna);
    const ultimele12 = luniIntregi.slice(-12);
    const precedente12 = luniIntregi.slice(-24, -12);
    const suma = (list) => list.reduce((s, l) => s + (valoarePeLuna.get(l) || 0), 0);
    const s12 = suma(ultimele12);
    const s24 = suma(precedente12);
    const crestere = precedente12.length >= 6 && s24 > 0 ? s12 / s24 : 1;

    // Volatilitate: cât de mult sar lunile față de media lor (ultimele 12).
    const media12 = ultimele12.length ? s12 / ultimele12.length : 0;
    const abateri = ultimele12.map((l) => Math.abs((valoarePeLuna.get(l) || 0) - media12));
    const abatereMedie = abateri.length ? abateri.reduce((a, b) => a + b, 0) / abateri.length : 0;
    const banda = media12 > 0 ? Math.min(0.5, abatereMedie / media12) : 0.2;

    // Aceeași metodă, aplicată seriei fără TVA. E scrisă o dată și folosită
    // pentru cifra de afaceri, ca prognoza de CA să fie construită la fel ca
    // cea cu TVA — nu dedusă din ea printr-o împărțire la o cotă medie care
    // n-ar fi adevărată la niciun produs.
    function prognozaSerie(harta) {
      const luni = [...harta.keys()].filter((l) => l < lunaCurenta).sort();
      const u12 = luni.slice(-12);
      const p12 = luni.slice(-24, -12);
      const sum = (list) => list.reduce((s, l) => s + (harta.get(l) || 0), 0);
      const a = sum(u12);
      const b = sum(p12);
      const cr = p12.length >= 6 && b > 0 ? a / b : 1;
      const med = u12.length ? a / u12.length : 0;
      return function pentru(luna) {
        if (luna < lunaCurenta) return harta.get(luna) || 0;
        const mm = luna.slice(5, 7);
        const anL = Number(luna.slice(0, 4));
        const vechi = [];
        for (let an = anL - 1; an >= anL - 3; an--) {
          const v = harta.get(`${an}-${mm}`);
          if (v && v > 0) vechi.push(v);
        }
        const baza = vechi.length ? vechi.reduce((x, y) => x + y, 0) / vechi.length : med;
        let val = baza * cr;
        if (luna === lunaCurenta) {
          const realizat = harta.get(luna) || 0;
          const zileTrecute = Number(aziStr.slice(8, 10));
          const zileTotal = new Date(Date.UTC(anCurent, lunaCurentaNr, 0)).getUTCDate();
          const ritm = zileTrecute >= 3 ? (realizat / zileTrecute) * zileTotal : val;
          const pondere = zileTrecute / zileTotal;
          val = ritm * pondere + val * (1 - pondere);
        }
        return Math.max(0, val);
      };
    }
    const netPentru = prognozaSerie(netPeLuna);

    // Forecast pe lunile următoare (inclusiv restul lunii curente).
    const randuri = [];
    for (const luna of lunileForecast) {
      const mm = luna.slice(5, 7);
      const anLunii = Number(luna.slice(0, 4));
      // Sezonalitate: media aceleiași luni calendaristice din ultimii 3 ani.
      const istoriceAceeasiLuna = [];
      for (let an = anLunii - 1; an >= anLunii - 3; an--) {
        const v = valoarePeLuna.get(`${an}-${mm}`);
        if (v && v > 0) istoriceAceeasiLuna.push(v);
      }
      const baza = istoriceAceeasiLuna.length
        ? istoriceAceeasiLuna.reduce((a, b) => a + b, 0) / istoriceAceeasiLuna.length
        : media12;
      let probabil = baza * crestere;
      let nota = istoriceAceeasiLuna.length
        ? `media lunii ${mm} din ultimii ${istoriceAceeasiLuna.length} ani × trend ${(crestere * 100 - 100).toFixed(1)}%`
        : "media ultimelor 12 luni (fără istoric pe luna asta)";

      let realizat = null;
      let incheiata = false;
      if (luna < lunaCurenta) {
        // Lună încheiată: nu se prognozează ce s-a întâmplat deja.
        realizat = valoarePeLuna.get(luna) || 0;
        probabil = realizat;
        incheiata = true;
        nota = "lună încheiată — cifra reală, nu o prognoză";
      } else if (luna === lunaCurenta) {
        realizat = valoarePeLuna.get(lunaCurenta) || 0;
        const zileTrecute = Number(aziStr.slice(8, 10));
        const zileTotal = new Date(Date.UTC(anCurent, lunaCurentaNr, 0)).getUTCDate();
        const proiectieRunRate = zileTrecute >= 3 ? (realizat / zileTrecute) * zileTotal : probabil;
        // Luna în curs: media dintre proiecția sezonieră și ritmul real de
        // până acum — ritmul real contează mai mult pe măsură ce avansează luna.
        const pondere = zileTrecute / zileTotal;
        probabil = proiectieRunRate * pondere + probabil * (1 - pondere);
        nota = `mix: ritmul de până azi (${money(proiectieRunRate)}) și sezonalitatea, ponderat cu ${(pondere * 100).toFixed(0)}% / ${(100 - pondere * 100).toFixed(0)}%`;
      }

      randuri.push({
        luna,
        realizat,
        incheiata,
        net: netPentru(luna),
        // O lună încheiată n-are bandă: cifra e cunoscută, nu estimată.
        probabil: Math.max(0, probabil),
        pesimist: incheiata ? Math.max(0, probabil) : Math.max(0, probabil * (1 - banda)),
        optimist: incheiata ? Math.max(0, probabil) : probabil * (1 + banda),
        nota,
      });
    }
    const totalProbabil = randuri.reduce((s, r) => s + r.probabil, 0);
    const totalPesimist = randuri.reduce((s, r) => s + r.pesimist, 0);
    const totalOptimist = randuri.reduce((s, r) => s + r.optimist, 0);
    // Cât din total e deja în bancă și cât mai e de făcut. Fără despărțirea
    // asta, „anul întreg" arată un număr mare care pare prognoză, când de
    // fapt cea mai mare parte s-a întâmplat deja.
    const totalIncheiat = randuri.filter((r) => r.incheiata).reduce((s, r) => s + r.probabil, 0);
    const luniIncheiate = randuri.filter((r) => r.incheiata).length;
    // Cifra de afaceri — fără TVA. E numărul cu care te compari cu anul trecut,
    // cu concurența și cu pragurile din contabilitate.
    const totalNet = randuri.reduce((s, r) => s + Number(r.net || 0), 0);
    const netIncheiat = randuri.filter((r) => r.incheiata).reduce((s, r) => s + Number(r.net || 0), 0);

    // Pipeline-ul CRM, ponderat pe stadiu.
    const PROBABILITATI = { lead: 0.1, calificat: 0.25, oferta: 0.5, negociere: 0.75 };
    const pipeline = await db
      .prepare(
        `SELECT o.stadiu, COUNT(*) AS nr, COALESCE(SUM(o.valoare_estimata),0) AS valoare
         FROM oportunitati o WHERE o.stadiu NOT IN ('castigat','pierdut') GROUP BY o.stadiu`
      )
      .all();
    const pipelinePonderat = pipeline.reduce((s, r) => s + Number(r.valoare) * (PROBABILITATI[r.stadiu] || 0.1), 0);
    const pipelineBrut = pipeline.reduce((s, r) => s + Number(r.valoare), 0);

    const maxV = Math.max(1, ...randuri.map((r) => r.optimist));
    const optiuni = ORIZONTURI.map(
      ([k, t]) => `<option value="${k}"${orizont === k ? " selected" : ""}>${esc(t)}</option>`
    ).join("");
    const eticheta =
      orizont === "custom"
        ? `${primaLuna} → ${ultimaLuna}`
        : (ORIZONTURI.find(([k]) => k === orizont) || [, ""])[1];

    const continut = `
      <form class="filtre" method="get" action="/rapoarte/forecast" style="align-items:flex-end;gap:10px">
        <label>Orizont
          <select name="orizont" onchange="this.form.submit()">${optiuni}</select>
        </label>
        <label>De la luna <input type="month" name="de_la" value="${esc(lunaDeLa)}"></label>
        <label>Până la luna <input type="month" name="pana_la" value="${esc(lunaPanaLa)}"></label>
        <button class="btn secondary small" type="submit" name="orizont" value="custom">Arată intervalul</button>
      </form>
      <p style="margin:-4px 0 14px;font-size:12px;color:var(--text-muted)">
        Cele două luni se aplică apăsând „Arată intervalul" — restul opțiunilor pornesc din luna curentă.
        ${luniIncheiate ? `Lunile încheiate din interval (${luniIncheiate}) intră cu cifra reală, nu cu o prognoză.` : ""}
      </p>

      <div class="cards">
        <div class="card"><div class="label">CA totală ${esc(eticheta)}</div>
          <div class="value">${money(totalNet)}</div>
          <div style="font-size:12px;color:var(--text-muted)">fără TVA · ${nrLuniForecast} ${nrLuniForecast === 1 ? "lună" : "luni"}${
      luniIncheiate ? ` · din care realizat ${money(netIncheiat)}` : ""
    }</div></div>
        <div class="card"><div class="label">Total facturat ${esc(eticheta)}</div><div class="value">${money(totalProbabil)}</div>
          <div style="font-size:12px;color:var(--text-muted)">cu TVA</div></div>
        ${
          luniIncheiate
            ? `<div class="card"><div class="label">Din care realizat</div><div class="value">${money(totalIncheiat)}</div>
                 <div style="font-size:12px;color:var(--text-muted)">cu TVA · ${luniIncheiate} ${luniIncheiate === 1 ? "lună încheiată" : "luni încheiate"}</div></div>
               <div class="card"><div class="label">Rămas de făcut</div><div class="value" style="color:var(--warn)">${money(totalProbabil - totalIncheiat)}</div>
                 <div style="font-size:12px;color:var(--text-muted)">cu TVA · prognoză</div></div>`
            : ""
        }
        <div class="card"><div class="label">Scenariu pesimist</div><div class="value" style="color:var(--warn)">${money(totalPesimist)}</div></div>
        <div class="card"><div class="label">Scenariu optimist</div><div class="value" style="color:var(--success)">${money(totalOptimist)}</div></div>
        <div class="card"><div class="label">Trend an/an (ultimele 12 luni)</div><div class="value" style="color:${crestere >= 1 ? "var(--success)" : "var(--danger)"}">${((crestere - 1) * 100).toFixed(1)}%</div></div>
        <div class="card"><div class="label">Pipeline CRM ponderat</div><div class="value">${money(pipelinePonderat)}</div></div>
      </div>

      <h2>Forecast pe luni</h2>
      <div class="chart">
        ${randuri
          .map(
            (r) => `<div class="chart-row">
              <div class="chart-label">${esc(r.luna)}</div>
              <div class="chart-bars">
                ${bar((r.probabil / maxV) * 100, "verde")}
                ${r.realizat !== null ? bar((r.realizat / maxV) * 100, "rosu") : ""}
              </div>
              <div class="chart-values">${money(r.probabil)}${r.realizat !== null ? ` / realizat: ${money(r.realizat)}` : ""}</div>
            </div>`
          )
          .join("")}
      </div>
      <p style="font-size:12px;color:var(--text-muted)">Bară verde = forecast probabil; bară roșie = cât s-a facturat deja în luna curentă.</p>

      ${table(
        ["Luna", "CA (fără TVA)", "Pesimist", "Probabil (cu TVA)", "Optimist", "Cum e calculat"],
        randuri.map((r) => [
          esc(r.luna) +
            (r.luna === lunaCurenta
              ? ' <span class="badge galben">în curs</span>'
              : r.incheiata
              ? ' <span class="badge">încheiată</span>'
              : ""),
          `<strong>${money(r.net)}</strong>`,
          r.incheiata ? "—" : money(r.pesimist),
          money(r.probabil),
          r.incheiata ? "—" : money(r.optimist),
          `<span style="font-size:12px;color:var(--text-muted)">${esc(r.nota)}</span>`,
        ])
      )}

      <h2>Pipeline CRM — ce se poate adăuga peste forecast</h2>
      ${
        pipeline.length
          ? table(
              ["Stadiu", "Oportunități", "Valoare brută", "Probabilitate", "Valoare ponderată"],
              pipeline.map((r) => [
                esc(r.stadiu),
                r.nr,
                money(r.valoare),
                `${((PROBABILITATI[r.stadiu] || 0.1) * 100).toFixed(0)}%`,
                money(Number(r.valoare) * (PROBABILITATI[r.stadiu] || 0.1)),
              ])
            ) +
            `<p style="font-size:12px;color:var(--text-muted)">Total brut ${money(pipelineBrut)} → ponderat ${money(pipelinePonderat)}. Pipeline-ul e PESTE forecastul istoric doar în măsura în care oportunitățile sunt clienți/afaceri noi — vânzările recurente către clienții existenți sunt deja prinse în istoric.</p>`
          : '<p style="color:var(--text-muted)">Nu există oportunități deschise în CRM. Forecastul de mai sus se bazează exclusiv pe istoricul de facturare.</p>'
      }

      <p style="font-size:12px;color:var(--text-muted)">
        Metodă: sezonalitate (media aceleiași luni calendaristice din ultimii ≤3 ani) × trendul an/an al ultimelor 12 luni întregi
        (${money(s12)} vs. ${money(s24)}). Banda pesimist–optimist = abaterea medie reală a ultimelor 12 luni față de media lor
        (±${(banda * 100).toFixed(0)}%). Luna în curs amestecă ritmul zilnic real cu sezonalitatea. E o proiecție statistică, nu o promisiune.
      </p>
    `;
    send(ctx.res, 200, pagina(ctx, "Forecast vânzări", "/rapoarte/forecast", continut));
  });


  // ---- Comercial: top produse & profitabilitate pe produs ----------------
  // Onest despre acoperire: facturile importate din SmartBill au o singură
  // linie sumar, FĂRĂ produse — deci topul acoperă doar facturile emise din
  // ERP cu linii reale de produs. Raportul afișează explicit procentul de
  // venit care are detaliu pe produse, ca să nu tragă nimeni concluzii de pe
  // date parțiale fără să știe.
  router.get("/rapoarte/produse-top", async (ctx) => {
    const interval = intervalDinQuery(ctx, 12);
    const { deLa, panaLa } = interval;
    const agentAles = parseInt(ctx.query.agent, 10) || null;
    const agenti = await db.prepare("SELECT id, nume FROM utilizatori WHERE activ = 1 ORDER BY nume").all();

    const filtruAgent = agentAles ? "AND p.agent_id = ?" : "";
    const argsAgent = agentAles ? [agentAles] : [];
    const COST_LINIE = cost.costLinie(await cost.rataFirma());

    const produse = await db
      .prepare(
        `SELECT pr.id, pr.denumire, pr.cod, pr.pret_achizitie,
                SUM(fl.cantitate) AS cantitate,
                SUM(fl.cantitate * fl.pret_unitar) AS venit,
                SUM(${COST_LINIE}) AS cost,
                COUNT(DISTINCT f.id) AS facturi,
                COUNT(DISTINCT f.partener_id) AS clienti
         FROM facturi_linii fl
         JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = fl.factura_id
         JOIN parteneri p ON p.id = f.partener_id
         JOIN produse pr ON pr.id = fl.produs_id
         WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ? AND f.data_emiterii <= ? ${filtruAgent}
         GROUP BY pr.id, pr.denumire, pr.cod, pr.pret_achizitie
         ORDER BY venit DESC
         LIMIT 50`
      )
      .all(deLa, panaLa, ...argsAgent);

    const acoperire = await db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN fl.produs_id IS NOT NULL THEN fl.cantitate * fl.pret_unitar ELSE 0 END), 0) AS cu_produs,
                COALESCE(SUM(fl.cantitate * fl.pret_unitar), 0) AS total
         FROM facturi_linii fl JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.id = fl.factura_id JOIN parteneri p ON p.id = f.partener_id
         WHERE f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0 AND f.data_emiterii >= ? AND f.data_emiterii <= ? ${filtruAgent}`
      )
      .get(deLa, panaLa, ...argsAgent);
    // Aliasul e cu underscore, nu camelCase: Postgres intoarce `cuProdus` drept
    // `cuprodus`, iar citirea gresita dadea NaN in card.
    const pctAcoperire = Number(acoperire.total) > 0 ? (Number(acoperire.cu_produs) / Number(acoperire.total)) * 100 : 0;

    const totalVenit = produse.reduce((s, p) => s + Number(p.venit), 0);
    const totalMarja = produse.reduce((s, p) => s + (Number(p.venit) - Number(p.cost)), 0);

    const continut = `
      ${selectorPerioada(
        "/rapoarte/produse-top",
        interval,
        `<select name="agent" onchange="this.form.submit()">
           <option value="">toți agenții</option>
           ${agenti.map((a) => `<option value="${a.id}"${agentAles === a.id ? " selected" : ""}>doar clienții lui ${esc(a.nume)}</option>`).join("")}
         </select>`
      )}

      <div class="cards">
        <div class="card"><div class="label">Venit pe produse identificate</div><div class="value">${money(totalVenit)}</div></div>
        <div class="card"><div class="label">Marjă totală (unde există cost)</div><div class="value">${money(totalMarja)}</div></div>
        <div class="card"><div class="label">Acoperire: venit cu detaliu pe produs</div><div class="value" style="color:${pctAcoperire > 50 ? "inherit" : "var(--warn)"}">${pctAcoperire.toFixed(0)}%</div></div>
      </div>
      ${
        pctAcoperire < 50
          ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">Doar ${pctAcoperire.toFixed(0)}% din venitul perioadei are detaliu pe produse — facturile importate din SmartBill vin fără linii de produs. Topul de mai jos e valabil pentru facturile emise din ERP; pe măsură ce facturezi din aplicație, acoperirea crește singură.</div>`
          : ""
      }

      <h2>Top produse vândute${agentAles ? " (portofoliul agentului ales)" : ""}</h2>
      ${
        produse.length
          ? table(
              ["Produs", "Cod", "Cantitate", "Venit (net)", "Cost", "Marjă", "Marjă %", "Facturi", "Clienți"],
              produse.map((p) => {
                const marja = Number(p.venit) - Number(p.cost);
                const pct = Number(p.venit) > 0 && Number(p.cost) > 0 ? ((marja / Number(p.venit)) * 100).toFixed(1) + "%" : "—";
                return [
                  `<a href="/produse/${p.id}">${esc(p.denumire)}</a>`,
                  esc(p.cod || "—"),
                  Number(p.cantitate).toLocaleString("ro-RO"),
                  money(p.venit),
                  Number(p.cost) > 0 ? money(p.cost) : "—",
                  Number(p.cost) > 0 ? money(marja) : "—",
                  pct,
                  p.facturi,
                  p.clienti,
                ];
              })
            )
          : '<p style="color:var(--text-muted)">Nicio linie de factură cu produs identificat în perioada aleasă. Emite facturi din ERP (cu produse din catalog) sau importă stocul ca să existe catalogul.</p>'
      }
      <p style="font-size:12px;color:var(--text-muted)">Costul = cantitate × prețul de achiziție din catalogul de produse. Fără preț de achiziție completat, marja produsului nu se afișează (nu e zero — e necunoscută).</p>
    `;
    send(ctx.res, 200, pagina(ctx, "Top produse & profitabilitate pe produs", "/rapoarte/produse-top", continut));
  });

  // ---- Comercial: clienți activi / inactivi -----------------------------
  // ---- Comercial: comenzile mici pe clienți (lib/raport-comenzi-mici.js; Vali, 14.12.2026) ----
  const filtruComenziMici = (ctx) => {
    const RCM = require("../lib/raport-comenzi-mici");
    const lu = RCM.lunile(ctx.query || {});
    return { RCM, an: RCM.anul(ctx.query || {}), firma: String((ctx.query || {}).firma || "").trim(), q: String((ctx.query || {}).q || "").trim().slice(0, 80), lunaDe: lu.de, lunaLa: lu.la };
  };
  router.get("/rapoarte/comenzi-mici.xlsx", async (ctx) => {
    const { RCM, an, firma, q, lunaDe, lunaLa } = filtruComenziMici(ctx);
    const r = await RCM.raport({ an, firma, q, lunaDe, lunaLa });
    const XLS = require("../lib/export-xlsx");
    const buf = XLS.carte(RCM.foi(r, { firma, q, cine: (ctx.user && (ctx.user.nume || ctx.user.email)) || "" }));
    const doi = (n) => String(n).padStart(2, "0");
    send(ctx.res, 200, buf, XLS.antete(`comenzi-mici-pe-clienti-${an}${lunaDe === 1 && lunaLa === 12 ? "" : lunaDe === lunaLa ? "-" + doi(lunaDe) : "-" + doi(lunaDe) + "-" + doi(lunaLa)}`, buf.length));
  });
  router.get("/rapoarte/comenzi-mici", async (ctx) => {
    const { RCM, an, firma, q, lunaDe, lunaLa } = filtruComenziMici(ctx);
    const r = await RCM.raport({ an, firma, q, lunaDe, lunaLa });
    const acum = Number(azi().slice(0, 4));
    const totAnul = lunaDe === 1 && lunaLa === 12;
    const coada = `an=${an}${totAnul ? "" : "&luna_de=" + lunaDe + "&luna_la=" + lunaLa}${firma ? "&firma=" + encodeURIComponent(firma) : ""}${q ? "&q=" + encodeURIComponent(q) : ""}`;
    const lunaAzi = Number(azi().slice(5, 7));
    const optLuni = (aleasa) => RCM.LUNI.map((n, i) => `<option value="${i + 1}"${i + 1 === aleasa ? " selected" : ""}>${n}</option>`).join("");
    const baza = `an=${an}${firma ? "&firma=" + encodeURIComponent(firma) : ""}${q ? "&q=" + encodeURIComponent(q) : ""}`;
    const continut = `
      <h1>Comenzi mici pe clienți — ${totAnul ? an : (lunaDe === lunaLa ? RCM.LUNI[lunaDe - 1] : RCM.LUNI[lunaDe - 1] + " – " + RCM.LUNI[lunaLa - 1]) + " " + an}</h1>
      <p style="max-width:900px;color:var(--text-muted);font-size:13px">O comandă = o factură de vânzare, la valoarea ei fără TVA (comenzile de client există în ERP abia din noiembrie 2026, deci pe tot anul se numără facturile).
        „Sub 1.000” le cuprinde și pe cele sub 500. Nu intră facturile anulate, ciornele, facturile dintre firmele grupului și ${r.scoase} stornări sau facturi fără valoare.</p>
      <form method="get" action="/rapoarte/comenzi-mici" class="filtre" data-filtru-comenzi-mici style="display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center">
        <label>Anul <select name="an">${[...new Set([an, acum, acum - 1, acum - 2])].sort((x, y) => y - x).map((a) => `<option value="${a}"${a === an ? " selected" : ""}>${a}</option>`).join("")}</select></label>
        <label>din luna <select name="luna_de" data-luna-de>${optLuni(lunaDe)}</select></label>
        <label>până în luna <select name="luna_la" data-luna-la>${optLuni(lunaLa)}</select></label>
        <label>Firma <select name="firma"><option value="">toate</option>${r.firme.map((f) => `<option value="${esc(f)}"${f === firma ? " selected" : ""}>${esc(f)}</option>`).join("")}</select></label>
        <label>Client <input name="q" value="${esc(q)}" placeholder="nume sau CUI" style="min-width:200px"></label>
        <button class="btn secondary" type="submit">Arată</button>
        <a class="btn" href="/rapoarte/comenzi-mici.xlsx?${coada}" data-export-comenzi-mici>Descarcă Excel</a>
        <span style="font-size:13px"><a href="/rapoarte/comenzi-mici?${baza}">tot anul</a> · <a href="/rapoarte/comenzi-mici?${baza}&luna_de=${lunaAzi}&luna_la=${lunaAzi}">luna în curs</a> · <a href="/rapoarte/comenzi-mici?${baza}&luna_de=${Math.max(1, lunaAzi - 1)}&luna_la=${Math.max(1, lunaAzi - 1)}">luna trecută</a></span>
      </form>
      <div class="cards" data-total-comenzi-mici>
        <div class="card"><div class="label">Comenzi ${totAnul ? "în " + an : "în lunile alese"}</div><div class="value">${r.total.nr}</div><div style="font-size:12px">${money(r.total.val)} fără TVA · ${r.total.clienti} clienți</div></div>
        <div class="card"><div class="label">Sub 1.000 lei</div><div class="value">${r.total.s1000nr}</div><div style="font-size:12px">${money(r.total.s1000val)} · ${r.total.nr ? Math.round((r.total.s1000nr / r.total.nr) * 100) : 0}% din comenzi · ${r.total.clientiCuMici} clienți</div></div>
        <div class="card"><div class="label">Sub 500 lei</div><div class="value">${r.total.s500nr}</div><div style="font-size:12px">${money(r.total.s500val)} · ${r.total.nr ? Math.round((r.total.s500nr / r.total.nr) * 100) : 0}% din comenzi</div></div>
      </div>
      <h2>Pe luni</h2>
      ${table(
        ["Luna", "Comenzi", "Valoare", "Sub 500: comenzi", "Sub 500: valoare", "Sub 1.000: comenzi", "Sub 1.000: valoare", "Clienți cu comenzi sub 1.000"],
        r.luni.map((l) => [esc(l.nume), l.nr, money(l.val), l.s500nr, money(l.s500val), l.s1000nr, money(l.s1000val), l.clienti]),
        { total: ["Total", r.total.nr, money(r.total.val), r.total.s500nr, money(r.total.s500val), r.total.s1000nr, money(r.total.s1000val), r.total.clientiCuMici] }
      )}
      <h2 style="margin-top:22px">Pe clienți — cei cu cele mai multe comenzi mici întâi</h2>
      ${table(
        ["Client", "Agent", "Comenzi în an", "Valoare în an", "Sub 500", "500–1.000", "Sub 1.000", "Valoare sub 1.000", "% sub 1.000"],
        r.clienti.filter((c) => c.s1000nr > 0).map((c) => [`<a href="/parteneri/${c.partener_id}">${esc(c.client)}</a>`, esc(c.agent || "—"), c.nr, money(c.val), c.s500nr, c.s5001000nr, c.s1000nr, money(c.s1000val), String(c.procent).replace(".", ",") + "%"]),
        { filtre: "raport-comenzi-mici", cauta: true }
      )}
      <p style="font-size:13px;color:var(--text-muted)">În Excel sunt și clienții fără comenzi mici, fiecare client pe luni și lista tuturor comenzilor sub 1.000 de lei.</p>`;
    send(ctx.res, 200, pagina(ctx, "Comenzi mici pe clienți", "/rapoarte/comenzi-mici", continut));
  });

  // ---- Producție: ce am produs, pe zile și pe produse (lib/raport-productie.js; Vali, 14.12.2026) ----
  router.get("/rapoarte/productie", async (ctx) => {
    const RP = require("../lib/raport-productie");
    const q = ctx.query || {};
    const per = RP.perioada(q);
    const categorie = String(q.categorie || "").trim();
    const cauta = String(q.q || "").trim().slice(0, 80);
    const r = await RP.raport({ de: per.de, la: per.la, categorie, q: cauta });
    const nrRo = (v, z) => Number(v || 0).toLocaleString("ro-RO", { maximumFractionDigits: z == null ? 3 : z });
    const cant = (l) => (l.length ? l.map((x) => `${nrRo(x.cantitate)} ${esc(x.um)}`).join(" + ") : "—");
    const cost = (v) => (v == null ? '<span class="badge galben">fără cost</span>' : `${nrRo(v, 4)} lei`);
    const lunaTrecuta = (() => { const [a, l] = per.de.slice(0, 7).split("-").map(Number); const d = new Date(Date.UTC(a, l - 2, 1)); const k = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; return { de: `${k}-01`, la: `${k}-${String(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()).padStart(2, "0")}` }; })();
    const coada = (o) => Object.entries(Object.assign({ de: per.de, la: per.la, categorie, q: cauta }, o)).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
    const continut = `
      <h1>Ce am produs — pe zile și pe produse</h1>
      <p style="max-width:900px;color:var(--text-muted);font-size:13px">Marfa intrată în depozit din producție (recepțiile din producție, finalizate), în ziua în care a ajuns în depozit. Intră tot ce s-a produs: produse finite, semifabricate, orice categorie.
        Costul e prețul de intrare de pe palet — costul real pe loturi, costul din rețetă sau o estimare. Cantitățile se adună doar pe aceeași unitate de măsură.</p>
      <form method="get" action="/rapoarte/productie" class="filtre" data-filtru-productie style="display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center">
        <label>de la <input type="date" name="de" value="${per.de}"></label>
        <label>până la <input type="date" name="la" value="${per.la}"></label>
        <label>Categorie <select name="categorie"><option value="">toate</option>${r.categorii.map((c) => `<option value="${esc(c)}"${c === categorie ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        <label>Produs <input name="q" value="${esc(cauta)}" placeholder="denumire sau cod" style="min-width:220px"></label>
        <button class="btn secondary" type="submit">Arată</button>
        <a href="/rapoarte/productie">luna în curs</a> · <a href="/rapoarte/productie?${coada({ de: lunaTrecuta.de, la: lunaTrecuta.la })}">luna dinainte</a> · <a href="/rapoarte/productie?${coada({ de: per.la.slice(0, 4) + "-01-01", la: per.la.slice(0, 4) + "-12-31" })}">tot anul</a>
      </form>
      <div class="cards" data-total-productie>
        <div class="card"><div class="label">Valoare produsă, la cost</div><div class="value">${money(r.total.valoare)}</div><div style="font-size:12px">${dataRo(per.de)} – ${dataRo(per.la)}</div></div>
        <div class="card"><div class="label">Cantitate produsă</div><div class="value" style="font-size:18px">${cant(r.total.cantitati)}</div></div>
        <div class="card"><div class="label">Produse · zile cu producție</div><div class="value">${r.total.produse} · ${r.total.zile}</div><div style="font-size:12px">${r.total.paleti} ${r.total.paleti === 1 ? "palet" : "paleți"}</div></div>
        <div class="card"><div class="label">Fără cost</div><div class="value"${r.total.randuriFaraCost ? ' style="color:#b3261e"' : ""}>${r.total.randuriFaraCost}</div><div style="font-size:12px">rânduri cu paleți fără preț — nu intră în valoare</div></div>
      </div>
      ${
        r.detaliu.length
          ? `<h2>Pe produse — totalul perioadei</h2>
             ${table(
               ["Produs", "Cod", "Categorie", "Cantitate", "UM", "Cost / unitate", "Total", "Zile", "Paleți"],
               r.produse.map((x) => [
                 x.produs_id ? `<a href="/produse/${x.produs_id}">${esc(x.produs)}</a>` : esc(x.produs),
                 esc(x.cod), esc(x.categorie), nrRo(x.cantitate), esc(x.um), cost(x.cost_unitar),
                 money(x.valoare) + (x.fara_cost > 0.0005 ? `<div style="font-size:11px;color:#b3261e">${nrRo(x.fara_cost)} ${esc(x.um)} fără cost</div>` : ""),
                 x.zile, x.paleti,
               ]),
               { filtre: "raport-productie-produse", cauta: true }
             )}
             <h2 style="margin-top:22px">Pe zile</h2>
             ${table(
               ["Ziua", "Produse", "Cantitate", "Paleți", "Total"],
               r.zile.map((z) => [dataRo(z.zi), z.produse, cant(z.cantitati), z.paleti, money(z.valoare) + (z.fara_cost ? ' <span class="badge galben">are paleți fără cost</span>' : "")]),
               { total: ["Total", r.total.produse, cant(r.total.cantitati), r.total.paleti, money(r.total.valoare)] }
             )}
             <h2 style="margin-top:22px">Zi cu zi, pe produse</h2>
             ${table(
               ["Ziua", "Produs", "Categorie", "Cantitate", "UM", "Cost / unitate", "Total", "Paleți", "Comanda de producție"],
               r.detaliu.map((x) => [
                 dataRo(x.zi), x.produs_id ? `<a href="/produse/${x.produs_id}">${esc(x.produs)}</a>` : esc(x.produs), esc(x.categorie), nrRo(x.cantitate), esc(x.um), cost(x.cost_unitar), money(x.valoare), x.paleti,
                 x.productie_id ? `<a href="/productie/${x.productie_id}">${esc(x.productie_numar || "#" + x.productie_id)}</a>${x.comenzi > 1 ? ` și încă ${x.comenzi - 1}` : ""}` : "—",
               ]),
               { filtre: "raport-productie-zile", cauta: true }
             )}`
          : `<p data-nimic-produs style="color:var(--text-muted)">Nimic intrat din producție în perioada și cu filtrul ales.</p>`
      }`;
    send(ctx.res, 200, pagina(ctx, "Ce am produs — pe zile și pe produse", "/rapoarte/productie", continut));
  });

  router.get("/rapoarte/clienti", async (ctx) => {
    const prag = Math.min(1095, Math.max(30, parseInt(ctx.query.prag || "180", 10) || 180));
    const limita = new Date(Date.now() - prag * 86400000).toISOString().slice(0, 10);

    const clienti = await db
      .prepare(
        `SELECT p.id, p.nume, COUNT(*) AS nr, COALESCE(SUM(l.total),0) AS valoare, MAX(f.data_emiterii) AS ultima
         FROM parteneri p
         JOIN (SELECT * FROM facturi WHERE activ = 1) f ON f.partener_id = p.id AND f.directie = 'vanzare' AND f.status NOT IN ('anulata','ciorna') AND f.intercompany = 0
         JOIN ${SUB_TOTAL} l ON l.factura_id = f.id
         GROUP BY p.id, p.nume`
      )
      .all();

    const activi = clienti.filter((c) => (c.ultima || "") >= limita).sort((a, b) => Number(b.valoare) - Number(a.valoare));
    const inactivi = clienti.filter((c) => (c.ultima || "") < limita).sort((a, b) => Number(b.valoare) - Number(a.valoare));
    const valoareInactivi = inactivi.reduce((s, c) => s + Number(c.valoare), 0);
    const optiuni = [90, 180, 365, 730].map((n) => `<option value="${n}"${prag === n ? " selected" : ""}>fără cumpărături de peste ${n} de zile</option>`).join("");

    const continut = `
      <form class="filtre" method="get" action="/rapoarte/clienti">
        <select name="prag" onchange="this.form.submit()">${optiuni}</select>
      </form>
      <div class="cards">
        <div class="card"><div class="label">Clienți activi</div><div class="value">${activi.length}</div></div>
        <div class="card"><div class="label">Clienți inactivi</div><div class="value" style="color:var(--warn)">${inactivi.length}</div></div>
        <div class="card"><div class="label">Valoare istorică a celor inactivi</div><div class="value">${money(valoareInactivi)}</div></div>
      </div>

      <h2>Clienți inactivi — de recontactat ${inactivi.length > 50 ? "(primii 50 după valoare)" : ""}</h2>
      ${
        inactivi.length
          ? table(
              ["Client", "Ultima factură", "Total istoric", "Facturi"],
              inactivi
                .slice(0, 50)
                .map((c) => [
                  `<a href="/parteneri/${c.id}">${esc(c.nume)}</a>`,
                  `<span class="badge galben">${esc((c.ultima || "").slice(0, 10))}</span>`,
                  money(c.valoare),
                  c.nr,
                ])
            )
          : "<p>Toți clienții au cumpărat recent.</p>"
      }

      <h2>Clienți activi ${activi.length > 50 ? "(primii 50 după valoare)" : ""}</h2>
      ${table(
        ["Client", "Ultima factură", "Total istoric", "Facturi"],
        activi.slice(0, 50).map((c) => [`<a href="/parteneri/${c.id}">${esc(c.nume)}</a>`, esc((c.ultima || "").slice(0, 10)), money(c.valoare), c.nr])
      )}
    `;
    send(ctx.res, 200, pagina(ctx, "Clienți activi & inactivi", "/rapoarte/clienti", continut));
  });
}

// „pagina" e exportată ca să poată fi folosită de rapoartele ținute în module
// separate (ex. comenzi-zi.js): altfel ar avea alt subnav decât restul și
// cititorul n-ar mai putea sări de la un raport la altul.
module.exports = { register, pagina };
