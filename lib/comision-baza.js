"use strict";
// Baza de calcul a comisionului agenților — un singur loc, pentru toate paginile.
//
// Comisionul se dă din valoarea FĂRĂ TVA. TVA-ul nu e venitul firmei, e banul
// statului care doar trece prin contul nostru; un comision de 2% aplicat pe
// suma cu TVA înseamnă în realitate 2,42% din ce rămâne la noi.
//
// Problema: o încasare vine întotdeauna cu TVA cu tot, fiindcă atât plătește
// clientul. Ca să scoatem partea fără TVA dintr-o plată, o înmulțim cu
// raportul net/total al facturii pe care s-a făcut plata. Așa iese corect și
// la facturile cu linii pe cote diferite de TVA — nu presupunem nicio cotă,
// o citim din chiar liniile facturii.
//
// Plasa de siguranță: dacă factura n-are linii în ERP, raportul nu se poate
// calcula (0/0). Fără plasă, comisionul pe facturile alea ar ieși zero în
// tăcere — și sunt vreo 2.000, mai ales din 2021–2024, importate fără detaliu
// pe produse. Atunci cădem pe cota standard de la data facturii: 19% până la
// 31.07.2025, 21% de la 01.08.2025.
//
// De ce funcții și nu constante: fiecare interogare își numește altfel
// tabelele. Funcțiile primesc aliasurile folosite acolo și scriu SQL-ul
// potrivit, ca să nu fie nevoie să rescriem expresia de patru ori.

const SUB_NET =
  "(SELECT factura_id, SUM(cantitate * pret_unitar) AS net FROM facturi_linii GROUP BY factura_id)";
const SUB_TOTAL =
  "(SELECT factura_id, SUM(cantitate * pret_unitar * (1 + COALESCE(cota_tva,0) / 100.0)) AS total FROM facturi_linii GROUP BY factura_id)";

// ---- facturile cu minus (stornări, reduceri) ------------------------------
//
// Vali, 18.12.2026: „Începând cu luna asta ia în calcul și facturile cu minus
// la calculul comisioanelor agenților și orice alt calcul." Și, la întrebarea
// cum, fiindcă tot calculul merge pe încasări: „Nu pot apărea ca încasate
// facturile cu minus, așa că ia-le oricum atunci când apar."
//
// De ce e nevoie: raportul de încasări din SmartBill arată factura refăcută
// drept încasată întreagă (și cu partea stinsă prin stornare), dar stornarea
// însăși nu apare acolo niciodată. INEVO, decembrie 2026: CSHM3419 încasată cu
// 1.567,43 în noiembrie, stornată cu CSHM3516, refăcută CSHM3517 și încasată
// cu 2.318,11 — agentul primea comision pe amândouă încasările și stornarea
// nu scădea nimic.
//
// Regula: factura de vânzare cu total negativ, emisă de la STORNO_DE_LA
// încoace, intră în calcule în ziua în care e emisă, cu toată valoarea ei —
// ca o „încasare" cu minus. PLATI de mai jos e tabelul de plăți plus aceste
// rânduri; interogările de comision îl folosesc în locul plăților simple, deci
// toate paginile socotesc la fel fără să știe de el.
//
//   • O plată adevărată pusă pe o asemenea factură nu se mai numără (ar scădea
//     de două ori).
//   • Factura pusă cu mâna la comision rămâne cu linia ei (faraManual()).
//   • „Scoate din calcul" / „parțial" de pe pagina agentului merg și aici:
//     factorul înmulțește și rândul ăsta.
//   • Singura excepție, ca agentul să nu piardă pe o vânzare care n-a existat:
//     stornarea care anulează, la aceeași valoare, o factură a aceluiași
//     client pe care NU s-a încasat niciodată nimic și care n-a fost pusă la
//     comision. Factura aceea n-a adus comision, deci nici stornarea ei nu
//     ia. Perechile se fac una la una, în ordinea datei; dacă pe factura
//     inițială apare mai târziu o încasare, stornarea începe să scadă singură.
const STORNO_DE_LA = "2026-12-01";

const STARI_BUNE = "NOT IN ('anulata', 'ciorna', 'necunoscut')";
// Totalul în precizie dublă: perechile se caută la ban, iar REAL pierde banii
// peste ~100.000 de lei.
const SUB_TOTAL_FIN =
  "(SELECT factura_id, SUM(cantitate::double precision * pret_unitar * (1 + COALESCE(cota_tva,0) / 100.0)) AS total FROM facturi_linii GROUP BY factura_id)";

// Toate facturile de vânzare cu minus (de oricând), cu rangul lor între
// stornările de aceeași valoare ale aceluiași client.
const STORNARI_TOATE = `(
  SELECT fs.id AS factura_id, fs.partener_id, SUBSTR(fs.data_emiterii, 1, 10) AS zi, ts.total,
         ROUND(ABS(ts.total)::numeric, 2) AS cheie,
         ROW_NUMBER() OVER (PARTITION BY fs.partener_id, ROUND(ABS(ts.total)::numeric, 2)
                                ORDER BY SUBSTR(fs.data_emiterii, 1, 10), fs.id) AS rang
    FROM facturi fs JOIN ${SUB_TOTAL_FIN} ts ON ts.factura_id = fs.id
   WHERE fs.activ = 1 AND fs.directie = 'vanzare' AND fs.status ${STARI_BUNE} AND ts.total < -0.005)`;

// Facturile cu plus pe care nu s-a încasat nimic și care n-au linie manuală.
const NEINCASATE_DELOC = `(
  SELECT fo.partener_id, SUBSTR(fo.data_emiterii, 1, 10) AS zi, ROUND(tot.total::numeric, 2) AS cheie
    FROM facturi fo JOIN ${SUB_TOTAL_FIN} tot ON tot.factura_id = fo.id
   WHERE fo.activ = 1 AND fo.directie = 'vanzare' AND fo.status ${STARI_BUNE} AND tot.total > 0.005
     AND NOT EXISTS (SELECT 1 FROM plati px WHERE px.factura_id = fo.id AND px.activ = 1)
     AND NOT EXISTS (SELECT 1 FROM comision_manual cx WHERE cx.factura_id = fo.id AND cx.activ = 1))`;

// Stornările de la STORNO_DE_LA care anulează o factură neîncasată deloc.
const STORNARI_FARA_EFECT = `(
  SELECT sa.factura_id
    FROM ${STORNARI_TOATE} sa
    JOIN ${NEINCASATE_DELOC} ne ON ne.partener_id = sa.partener_id AND ne.cheie = sa.cheie AND ne.zi <= sa.zi
   WHERE sa.zi >= '${STORNO_DE_LA}'
   GROUP BY sa.factura_id, sa.rang
  HAVING COUNT(*) >= sa.rang)`;

// Facturile cu minus care intră singure în calcule (toate cele de la dată).
const STORNARI_DE_LA = `(
  SELECT fs.id AS factura_id, SUBSTR(fs.data_emiterii, 1, 10) AS zi, ts.total
    FROM facturi fs JOIN ${SUB_TOTAL_FIN} ts ON ts.factura_id = fs.id
   WHERE fs.activ = 1 AND fs.directie = 'vanzare' AND fs.status ${STARI_BUNE} AND ts.total < -0.005
     AND fs.data_emiterii >= '${STORNO_DE_LA}')`;

// Plățile active, plus câte un rând cu minus pentru fiecare factură cu minus.
// Coloanele sunt cele folosite de interogările de comision; `storno` = 1 pe
// rândurile născute din facturi, iar id-ul lor e minus id-ul facturii.
const PLATI = `(
  SELECT plr.id, plr.factura_id, plr.suma, plr.data, plr.metoda, plr.observatii, 0 AS storno
    FROM plati plr
    LEFT JOIN ${STORNARI_DE_LA} sx ON sx.factura_id = plr.factura_id
   WHERE plr.activ = 1 AND sx.factura_id IS NULL
  UNION ALL
  SELECT -sv.factura_id, sv.factura_id, sv.total, sv.zi, 'factură cu minus', NULL, 1
    FROM ${STORNARI_DE_LA} sv
    LEFT JOIN ${STORNARI_FARA_EFECT} sf ON sf.factura_id = sv.factura_id
   WHERE sf.factura_id IS NULL)`;

// Cota standard de TVA la data facturii. Se folosește DOAR când factura n-are
// linii, deci nu putem citi cota reală.
function cotaImplicita(f) {
  const a = f || "f";
  return `(CASE WHEN COALESCE(${a}.data_emiterii, '') >= '2025-08-01' THEN 21.0 ELSE 19.0 END)`;
}

// Cât din valoarea cu TVA a facturii este valoare fără TVA. Între 0 și 1.
function raportNet(f, n, t) {
  const af = f || "f";
  const an = n || "cbn";
  const at = t || "cbt";
  // Factura cu minus emisă de la STORNO_DE_LA are și ea raportul citit din
  // liniile ei: „încasarea" ei e chiar totalul, deci baza iese exact netul.
  // Cele mai vechi rămân pe cota standard, ca lunile trecute să nu se miște.
  return `(CASE WHEN COALESCE(${at}.total, 0) > 0 THEN COALESCE(${an}.net, 0) / ${at}.total
                WHEN COALESCE(${at}.total, 0) < 0 AND COALESCE(${af}.data_emiterii, '') >= '${STORNO_DE_LA}'
                  THEN COALESCE(${an}.net, 0) / ${at}.total
                ELSE 1.0 / (1 + ${cotaImplicita(af)} / 100.0) END)`;
}

// Cele două LEFT JOIN de care are nevoie raportNet(). Se lipesc în interogare
// după join-ul pe facturi.
function joinRaport(f, n, t) {
  const af = f || "f";
  const an = n || "cbn";
  const at = t || "cbt";
  return `LEFT JOIN ${SUB_NET} ${an} ON ${an}.factura_id = ${af}.id
         LEFT JOIN ${SUB_TOTAL} ${at} ON ${at}.factura_id = ${af}.id
         LEFT JOIN ${SUB_AJUSTARE} ${aliasAjustare(af)} ON ${aliasAjustare(af)}.factura_id = ${af}.id`;
}

// ---- cât din factură intră la comision -----------------------------------
//
// Agentul poate scoate o factură din calcul sau o poate lăsa doar parțial
// (anumite produse ori o valoare) — lib/comision-ajustari.js. Acolo se scrie
// un factor între 0 și 1; aici fiecare încasare a facturii se înmulțește cu
// el. Join-ul vine odată cu joinRaport(), deci toate paginile care socotesc
// baza prin incasatNet() îl aplică la fel, fără să știe de el.
const SUB_AJUSTARE = "(SELECT factura_id, MIN(factor) AS factor FROM comision_ajustari WHERE activ = 1 GROUP BY factura_id)";
function aliasAjustare(f) {
  return `caj_${String(f || "f").replace(/[^a-z0-9_]/gi, "")}`;
}
function factorComision(f) {
  return `COALESCE(${aliasAjustare(f || "f")}.factor, 1)`;
}

// Partea fără TVA dintr-o plată. `pl` e aliasul tabelului de plăți.
function incasatNet(pl, f, n, t) {
  return `(${pl || "pl"}.suma * ${raportNet(f, n, t)} * ${factorComision(f)})`;
}

// Același lucru, dar în JavaScript, pentru cazurile în care avem deja
// rândurile în memorie (prognoza din facturi neîncasate).
function raportNetJs(net, total, dataEmiterii) {
  const n = Number(net || 0);
  const t = Number(total || 0);
  if (t > 0) return n / t;
  const cota = String(dataEmiterii || "") >= "2025-08-01" ? 21 : 19;
  return 1 / (1 + cota / 100);
}

// ---- facturi puse la comision cu mâna ------------------------------------
//
// Unele facturi nu ajung niciodată să producă comision pe drumul normal:
// încasarea a fost pusă pe alt agent, sau factura n-a fost încasată și totuși
// munca a fost făcută. Pentru alea există tabelul comision_manual: o linie
// care spune „factura asta intră în comisionul lui X, în luna Y, cu baza Z".
//
// Regula de aur: o factură care are linie manuală NU mai produce comision și
// din încasările ei. Altfel, când intră banii, s-ar plăti de două ori. De-aia
// fiecare interogare pe încasări primește condiția de mai jos.
function faraManual(f) {
  const a = f || "f";
  return `NOT EXISTS (SELECT 1 FROM comision_manual cm WHERE cm.factura_id = ${a}.id AND cm.activ = 1)`;
}

// Baza adăugată manual, pe agent și pe lună.
const MANUAL_PE_LUNA = `
  SELECT luna, COALESCE(SUM(baza), 0) AS baza, COUNT(*) AS facturi
    FROM comision_manual
   WHERE activ = 1 AND utilizator_id = ? AND luna >= ?
   GROUP BY luna`;

// Baza adăugată manual, pe agent, într-un interval de date de lună.
const MANUAL_PE_INTERVAL = `
  SELECT utilizator_id, COALESCE(SUM(baza), 0) AS baza
    FROM comision_manual
   WHERE activ = 1 AND luna >= ? AND luna <= ?
   GROUP BY utilizator_id`;

module.exports = {
  STORNO_DE_LA, PLATI, STORNARI_DE_LA, STORNARI_FARA_EFECT,
  SUB_NET, SUB_TOTAL, cotaImplicita, raportNet, joinRaport, incasatNet, raportNetJs,
  faraManual, MANUAL_PE_LUNA, MANUAL_PE_INTERVAL,
  SUB_AJUSTARE, aliasAjustare, factorComision,
};
