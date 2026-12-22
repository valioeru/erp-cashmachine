"use strict";
const db = require("../lib/db");
const { registerCrud } = require("../lib/crud");
const { esc, money, layout, table, pretLei } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const fuziune = require("../lib/produse-fuziune");
const produsRapid = require("../lib/produs-rapid");
const codbare = require("../lib/codbare");
const SCAN = require("../lib/scan");
const { poateAccesa } = require("../lib/auth");

// Stocul unui produs, cum e el de fapt: un singur depozit, CT-Park, plus
// gestiunea separată din fulfillment. Vali, 05.11.2026: „E doar CT-Park, un
// singur depozit, și o gestiune separată în fulfillment. Niciun alt depozit
// separat." Tabela veche „depozite" (miscari_stoc) nu mai e stocul nimănui.
//
// CT-Park: liniile paleților încă în depozit, fiecare palet cu locurile lui —
// un palet lat stă pe două-trei locuri, de-aia locurile se lipesc în JS, nu
// prin JOIN (ar înmulți cantitatea). Fulfillment: suma mișcărilor, fără cele
// de probă.
async function stocProdus(produsId) {
  const paleti = await db
    .prepare(
      `SELECT p.id, p.cod, p.data_intrare, pl.lot, pl.um, SUM(pl.cantitate) AS cantitate
         FROM ct_palet_linii pl JOIN ct_paleti p ON p.id = pl.palet_id
        WHERE pl.produs_id = ? AND p.data_iesire IS NULL AND pl.cantitate > 0
        GROUP BY p.id, p.cod, p.data_intrare, pl.lot, pl.um
        ORDER BY p.data_intrare, p.id`
    )
    .all(produsId)
    .catch(() => []);
  const ids = [...new Set(paleti.map((p) => Number(p.id)))];
  const locuri = new Map();
  if (ids.length) {
    const r = await db
      .prepare(
        `SELECT o.palet_id, l.adresa FROM ct_ocupari o JOIN ct_locuri l ON l.id = o.loc_id
          WHERE o.palet_id IN (${ids.map(() => "?").join(",")}) ORDER BY l.camp, l.pozitie`
      )
      .all(...ids)
      .catch(() => []);
    for (const x of r) {
      const k = Number(x.palet_id);
      if (!locuri.has(k)) locuri.set(k, []);
      locuri.get(k).push(x.adresa);
    }
  }
  const ff = await db
    .prepare("SELECT COALESCE(SUM(cantitate), 0) AS c FROM ff_miscari WHERE produs_id = ? AND COALESCE(test, 0) = 0")
    .get(produsId)
    .catch(() => null);
  const ctPark = paleti.reduce((s, p) => s + Number(p.cantitate || 0), 0);
  return {
    paleti: paleti.map((p) => Object.assign({}, p, { adrese: locuri.get(Number(p.id)) || [] })),
    ctPark: Math.round(ctPark * 1000) / 1000,
    fulfillment: Math.round(Number((ff && ff.c) || 0) * 1000) / 1000,
  };
}

// Cine scoate un produs din provizorat. Achizițiile (rolul „depozit") și
// adminul — adică exact cine are de unde să-i ia codul și prețul de achiziție.
const poateConfirma = (u) => Boolean(u && (u.rol === "admin" || u.rol === "depozit"));

const TIPURI = [["text", "text liber"], ["numar", "număr"], ["lista", "listă de valori"]];

// ---------------------------------------------------------------------------
// Prețul de listă
//
// Formula e una singură și e scrisă pe față în pagină, ca să nu existe dubiu:
//
//     preț listă = cost de bază × (1 + adaos/100)
//
// „Adaos", nu „marjă". Cele două se confundă permanent și dau rezultate
// diferite pe aceleași cifre: un adaos de 30% peste un cost de 100 dă 130,
// în timp ce o marjă de 30% din prețul de vânzare dă 142,86. Aici e adaos
// peste cost, iar pagina arată alături și marja rezultată din preț, ca să se
// vadă amândouă și să nu se mai confunde nimeni.
//
// COSTUL DE BAZĂ se ia în trei trepte, în ordinea încrederii:
//   1. rețeta (produse.cost_reteta) — calculată din componente, se reface
//      singură când se schimbă prețul materiilor prime;
//   2. costul de producție scris de mână (pret_productie) — pentru ce facem
//      noi și n-are încă rețetă;
//   3. prețul de achiziție (pret_achizitie) — pentru ce cumpărăm.
// Dacă niciuna nu există, costul e necunoscut și prețul de listă nu se
// calculează. Nu se pune zero: un cost zero ar da un preț de listă egal cu
// adaosul și ar arăta ca o cifră serioasă.
const ADAOS_IMPLICIT = 30;

function costBaza(p) {
  const reteta = Number((p && p.cost_reteta) || 0);
  if (reteta > 0) return { valoare: reteta, sursa: "rețetă" };
  // Prețul cu care marfa a intrat de fapt în depozit (lib/cost.js, recalculeazaIntrari) bate ce e scris de mână pe produs.
  const intrare = Number((p && p.pret_intrare) || 0);
  if (intrare > 0) return { valoare: intrare, sursa: "intrare în depozit" };
  const productie = Number((p && p.pret_productie) || 0);
  if (productie > 0) return { valoare: productie, sursa: "producție" };
  const achizitie = Number((p && p.pret_achizitie) || 0);
  if (achizitie > 0) return { valoare: achizitie, sursa: "achiziție" };
  return { valoare: 0, sursa: null };
}

// ADAOSUL se ia în trei trepte (Vali, 18.11.2026: „adaos să fie pus pe
// categorie de produse"):
//   1. adaosul propriu al produsului (adaos_lista), dacă e scris;
//   2. adaosul categoriei lui (tabela adaos_categorii), dacă are unul;
//   3. adaosul implicit al firmei.
// `peCategorie` e Map-ul întors de adaosuriCategorii(); fără el, rămân
// treptele 1 și 3, ca înainte.
const cheieCategorie = (c) => String(c == null ? "" : c).trim().toLowerCase();

function adaosProdus(p, implicit, peCategorie) {
  const a = Number((p && p.adaos_lista) != null ? p.adaos_lista : NaN);
  if (Number.isFinite(a) && a >= 0) return { valoare: a, propriu: true, sursa: "propriu" };
  const k = cheieCategorie(p && p.categorie);
  if (k && peCategorie && peCategorie.has(k)) return { valoare: peCategorie.get(k), propriu: false, sursa: "categorie" };
  return { valoare: Number(implicit) || 0, propriu: false, sursa: "implicit" };
}

function pretLista(p, implicit, peCategorie) {
  const c = costBaza(p);
  if (!(c.valoare > 0)) return null;
  const a = adaosProdus(p, implicit, peCategorie);
  return c.valoare * (1 + a.valoare / 100);
}

// De unde vine adaosul, în cuvinte, pentru lângă cifră.
const sursaAdaos = (a) => (a.sursa === "propriu" ? "" : a.sursa === "categorie" ? "pe categorie" : "implicit");

// Adaosurile scrise pe categorii: Map „categorie cu litere mici" → procent.
async function adaosuriCategorii() {
  const r = await db.prepare("SELECT categorie, adaos FROM adaos_categorii").all().catch(() => []);
  const m = new Map();
  for (const x of r) {
    const v = Number(x.adaos);
    const k = cheieCategorie(x.categorie);
    if (k && Number.isFinite(v) && v >= 0) m.set(k, v);
  }
  return m;
}

// Un procent scris de om: gol = fără adaos pe categorie (null); altfel un
// număr între 0 și 1000. Ce nu se poate citi întoarce undefined.
function procentScris(brut) {
  const t = String(brut == null ? "" : brut).trim().replace(/\s+/g, "").replace(",", ".").replace(/%$/, "");
  if (t === "") return null;
  const v = Number(t);
  return Number.isFinite(v) && v >= 0 && v < 1000 ? v : undefined;
}

// Marja rezultată din preț, ca procent din prețul de vânzare. E cealaltă
// citire a aceluiași lucru, pusă alături ca să nu se confunde cu adaosul.
function marjaDinPret(pret, cost) {
  const pv = Number(pret) || 0;
  const c = Number(cost) || 0;
  if (!(pv > 0) || !(c > 0)) return null;
  return ((pv - c) / pv) * 100;
}

async function adaosImplicit() {
  const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = 'adaos_lista_implicit'").get().catch(() => null);
  const v = r ? Number(String(r.valoare).replace(",", ".")) : NaN;
  return Number.isFinite(v) && v >= 0 ? v : ADAOS_IMPLICIT;
}

async function scrieSetare(cheie, valoare) {
  const acum = new Date().toISOString();
  const exista = await db.prepare("SELECT cheie FROM setari_app WHERE cheie = ?").get(cheie).catch(() => null);
  if (exista) await db.prepare("UPDATE setari_app SET valoare = ?, actualizat_la = ? WHERE cheie = ?").run(String(valoare), acum, cheie);
  else await db.prepare("INSERT INTO setari_app (cheie, valoare, actualizat_la) VALUES (?, ?, ?)").run(cheie, String(valoare), acum);
}

const lei = (v) => (v == null ? '<span style="color:var(--text-muted)">—</span>' : money(v));

// ---------------------------------------------------------------------------
// Codul produsului e cel scris de voi
//
// Cererea lui Vali, 30.10.2026: „când introducem noi produs, codul introdus de
// noi rămâne codul peste tot în aplicație". Ca să fie adevărat, un cod nu poate
// sta pe două produse: căutarea după cod, importurile din SmartBill și
// „Produs nou — configurează-l" ar nimeri la întâmplare unul dintre ele.
//
// Se compară fără spații la capete și fără să conteze literele mari („ps5" e
// „PS5"). Contează doar produsele active și neunificate — unul înghițit la
// Unificarea codurilor își ține codul vechi, dar nu mai e în joc. Și codul
// generat din caracteristici, fiindcă după el caută comanda agentului.
//
// La EDITARE se verifică doar dacă omul a SCHIMBAT codul. Cele câteva coduri
// care stau deja pe două produse, din importurile vechi, nu trebuie să
// blocheze o schimbare de preț; ele se rezolvă la Unificarea codurilor.
//
// 04.11.2026, tot Vali: „când adăugăm produs nou, codul produsului trebuie să
// se autogenereze conform algoritmului din configurări, nu să-l introducem
// noi". De atunci produsul NOU se face doar din configurator
// (/produse/nou-cu-cod, în modules/cod-produs.js), iar formularul generic de
// aici rămâne pentru editare. Verificarea de mai jos lucrează deci doar la
// editare.
const normCod = (c) => String(c == null ? "" : c).trim().toUpperCase();

async function produsulCuCodul(cod, exceptId) {
  const c = normCod(cod);
  if (!c) return null;
  return db
    .prepare(
      `SELECT id, cod, denumire FROM produse
        WHERE id <> ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL
          AND (UPPER(TRIM(COALESCE(cod, ''))) = ? OR UPPER(TRIM(COALESCE(cod_generat, ''))) = ?)
        ORDER BY id LIMIT 1`
    )
    .get(Number(exceptId) || 0, c, c);
}

async function verificaCodul(valori, { vechi } = {}) {
  const c = normCod(valori && valori.cod);
  if (!c) return null;
  if (vechi && normCod(vechi.cod) === c) return null;
  const alt = await produsulCuCodul(c, vechi ? vechi.id : 0);
  if (!alt) return null;
  return `Codul <strong>${esc(String(valori.cod).trim())}</strong> e deja pe produsul
    <a href="/produse/${Number(alt.id)}">${esc(alt.denumire)}</a>. Un cod e al unui singur produs:
    alege alt cod, sau, dacă e același produs, lucrează pe acela.`;
}

// ---- prețul scris în valută, trecut în lei --------------------------------
//
// Vali, 17.11.2026: „prețurile se introduc în RON sau EUR; se păstrează cursul
// introdus sau BNR; odată plasat, așa rămâne în istoric". Prețurile produsului
// stau în lei (din ele se fac comenzile, ofertele, marjele). Cine are prețul în
// euro sau dolari îl scrie aici: se trece în lei, în câmpul ales, la cursul
// scris sau la BNR-ul zilei, iar „Din ce s-au făcut prețurile" ține minte
// suma, moneda și cursul. Nu se convertește nimic la salvare: un formular cu
// prețuri deja în lei, salvat cu moneda rămasă pe euro, le-ar fi înmulțit.
const CAMPURI_PRET = [
  ["pret_achizitie", "Preț achiziție"],
  ["pret_productie", "Cost de producție"],
  ["pret_minim", "Preț minim"],
  ["pret_vanzare", "Preț vânzare"],
];
function trecereDinValuta(bnr) {
  const date = JSON.stringify(bnr || {}).replace(/</g, "\\u003c");
  return `<div data-trecere-valuta style="font-weight:400;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <input type="text" inputmode="decimal" data-tv-suma placeholder="suma" style="width:100px" aria-label="Suma în valută">
      <select data-tv-moneda aria-label="Moneda" style="width:auto"><option>EUR</option><option>USD</option></select>
      <span>la cursul</span>
      <input type="text" inputmode="decimal" data-tv-curs style="width:100px" aria-label="Cursul; gol = BNR-ul zilei">
      <span>→</span>
      <select data-tv-camp aria-label="În ce câmp" style="width:auto">${CAMPURI_PRET.map(([n, e]) => `<option value="${n}">${esc(e)}</option>`).join("")}</select>
      <button type="button" class="btn secondary small" data-tv-pune>Trece în lei</button>
      <span data-tv-mesaj style="font-size:13px;color:var(--text-muted)">Cursul gol = BNR-ul zilei.</span>
    </div>
    <script>
      (function () {
        var BNR = ${date};
        var cutie = document.querySelector("[data-trecere-valuta]");
        if (!cutie || cutie.getAttribute("data-legat")) return;
        cutie.setAttribute("data-legat", "1");
        var q = function (s) { return cutie.querySelector(s); };
        var nr = function (v) { var t = String(v == null ? "" : v).trim().replace(",", "."); if (!t) return null; var n = Number(t); return isFinite(n) && n > 0 ? n : NaN; };
        var ro = function (x, z) { return Number(x).toLocaleString("ro-RO", { minimumFractionDigits: z, maximumFractionDigits: z, useGrouping: false }); };
        var ziRo = function (d) { var p = String(d || "").split("-"); return p.length === 3 ? p[2] + "." + p[1] + "." + p[0] : String(d || ""); };
        var moneda = q("[data-tv-moneda]"), curs = q("[data-tv-curs]"), mesaj = q("[data-tv-mesaj]");
        var arataBnr = function () { var b = BNR[moneda.value]; curs.placeholder = b ? ro(b.valoare, 4) : "scrie cursul"; };
        moneda.addEventListener("change", arataBnr);
        arataBnr();
        q("[data-tv-pune]").addEventListener("click", function () {
          var suma = nr(q("[data-tv-suma]").value), scris = nr(curs.value), b = BNR[moneda.value];
          if (suma === null || isNaN(suma)) { mesaj.textContent = "Scrie suma, ca număr."; return; }
          if (isNaN(scris)) { mesaj.textContent = "Cursul nu e un număr."; return; }
          var c = scris !== null ? scris : b ? b.valoare : null;
          if (c === null) { mesaj.textContent = "BNR nu are acum curs pentru " + moneda.value + ". Scrie cursul."; return; }
          var camp = q("[data-tv-camp]"), tinta = document.querySelector('input[name="' + camp.value + '"]');
          if (!tinta) return;
          var lei = Math.round(suma * c * 10000) / 10000;
          tinta.value = String(lei);
          var deUnde = scris !== null && !(b && Math.abs(scris - b.valoare) < 0.00005) ? "curs pus de voi" : "BNR din " + ziRo(b.data);
          var eticheta = camp.options[camp.selectedIndex].text;
          var rand = eticheta + ": " + ro(suma, 2).replace(/,?0+$/, "") + " " + moneda.value + " × " + ro(c, 4) + " (" + deUnde + ")";
          var nota = document.querySelector('input[name="pret_nota"]');
          if (nota) {
            // Nota veche a aceluiași câmp se înlocuiește; ale celorlalte rămân.
            var parti = String(nota.value || "").split(" · ").filter(function (x) { return x && x.indexOf(eticheta + ": ") !== 0; });
            parti.push(rand);
            nota.value = parti.join(" · ");
          }
          mesaj.textContent = eticheta + " = " + ro(lei, 4) + " lei. Salvează ca să rămână.";
        });
      })();
    </script>`;
}

function register(router) {
  // Adaosul implicit se citește o dată per cerere și se ține aici, ca să nu
  // facem o interogare pentru fiecare dintre cele peste patru mii de rânduri.
  let adaosCurent = ADAOS_IMPLICIT;
  let adaosCat = new Map();
  let bnrCurent = {};

  registerCrud(router, {
    path: "/produse",
    table: "produse",
    title: "Produse",
    singular: "produs",
    search: ["cod", "denumire"],
    filtre: [
      { name: "categorie", label: "Categorie" },
      { name: "gestiune", label: "Gestiune" },
    ],
    limita: 200,
    ordine: "denumire",
    inainte: async () => {
      adaosCurent = await adaosImplicit();
      adaosCat = await adaosuriCategorii();
      // Cursul BNR al zilei, pentru trecerea unui preț din valută în lei (mai jos).
      bnrCurent = await require("../lib/pret-valuta").bnrAzi(require("./curs").laZiua).catch(() => ({}));
    },
    valideaza: verificaCodul,
    // Produsul nou: familia, caracteristicile, codul generat și restul
    // câmpurilor de mai jos, într-un singur formular.
    adaugare: "/produse/nou-cu-cod",
    banner: async (ctx) => {
      const r = await db.prepare("SELECT COUNT(*) AS n FROM produse WHERE cota_tva = 19").get().catch(() => ({ n: 0 }));
      const n = Number((r && r.n) || 0);
      const tva = n
        ? `<div class="flash" style="background:#fbf0da;border-color:#e6d0a0;color:var(--warn)">
             <strong>${n.toLocaleString("ro-RO")} ${n === 1 ? "produs are" : "produse au"} încă TVA 19%.</strong>
             Cota standard e 21% de la 01.08.2025. Produsele noi intră deja cu 21%; pe cele vechi nu le-am schimbat singur.
             <form method="post" action="/produse/tva" style="display:inline;margin-left:8px">
               <button class="btn small" type="submit">Treci-le pe 21%</button>
             </form>
           </div>`
        : "";
      const setare = `<form method="post" action="/produse/adaos" class="filtre" style="margin-bottom:12px">
          <label>Adaos implicit pentru prețul de listă
            <input name="adaos" type="number" step="0.1" min="0" value="${esc(adaosCurent)}" style="width:90px"> %
          </label>
          <button class="btn small" type="submit">Salvează</button>
          <span style="font-size:12px;color:var(--text-muted)">
            Preț listă = cost × (1 + adaos/100). Se aplică produselor care n-au adaos propriu.
          </span>
        </form>`;
      // Adaosul pe categorii: câte un procent pentru fiecare categorie din
      // nomenclator. Gol = categoria merge pe adaosul implicit.
      const eAdminAici = Boolean(ctx && ctx.user && ctx.user.rol === "admin");
      const cat = await db
        .prepare("SELECT categorie AS c, COUNT(*) AS n FROM produse WHERE categorie IS NOT NULL AND TRIM(categorie) <> '' GROUP BY categorie ORDER BY 1")
        .all()
        .catch(() => []);
      // Aceeași categorie scrisă cu litere mari și mici e una singură.
      const peCheie = new Map();
      for (const x of cat) {
        const k = cheieCategorie(x.c);
        const e = peCheie.get(k);
        if (e) e.n += Number(x.n) || 0;
        else peCheie.set(k, { nume: String(x.c).trim(), n: Number(x.n) || 0 });
      }
      const randuriCat = [...peCheie.entries()];
      const cuAdaos = randuriCat.filter(([k]) => adaosCat.has(k)).length;
      const peCategorii = randuriCat.length
        ? `<details class="adaos-categorii" style="margin-bottom:12px"${ctx && ctx.query && ctx.query.adaos_cat ? " open" : ""}>
            <summary style="cursor:pointer;font-size:14px"><strong>Adaos pe categorii</strong>
              <span style="font-size:12px;color:var(--text-muted)">— ${cuAdaos} din ${randuriCat.length} categorii au adaosul lor; restul merg pe cel implicit (${esc(adaosCurent)}%)</span></summary>
            <form method="post" action="/produse/adaos-categorii" style="margin-top:8px">
              <input type="hidden" name="n" value="${randuriCat.length}">
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:6px 16px;max-width:1100px">
                ${randuriCat
                  .map(
                    ([k, x], i) => `<label style="display:flex;align-items:center;gap:6px;font-size:13px;margin:0">
                      <span style="flex:1 1 auto;min-width:0">${esc(x.nume)} <span style="color:var(--text-muted);font-size:11px">(${x.n})</span></span>
                      <input type="hidden" name="cat_${i}" value="${esc(x.nume)}">
                      <input type="text" inputmode="decimal" name="adaos_${i}" value="${adaosCat.has(k) ? esc(adaosCat.get(k)) : ""}" placeholder="${esc(adaosCurent)}" style="width:70px"${eAdminAici ? "" : " disabled"}> %
                    </label>`
                  )
                  .join("")}
              </div>
              <div style="margin-top:8px;font-size:12px;color:var(--text-muted)">
                Ordinea: adaosul propriu al produsului, apoi al categoriei, apoi cel implicit. Lasă gol ca o categorie să meargă pe cel implicit.
                Schimbă prețul de listă calculat; prețul de vânzare scris pe produs rămâne cum e.
              </div>
              ${eAdminAici ? '<button class="btn small" type="submit" style="margin-top:6px">Salvează adaosurile pe categorii</button>' : ""}
            </form>
          </details>`
        : "";
      // Gestiunile: listă, gestiuni noi și mutarea codurilor (Vali, 18.12.2026; modules/gestiuni-produse.js).
      const gestiuni = '<p style="margin:0 0 10px"><a class="btn small secondary" href="/produse/gestiuni" data-link-gestiuni>Gestiuni: listă, gestiuni noi, mută coduri</a></p>';
      return gestiuni + tva + setare + peCategorii;
    },
    fields: [
      {
        name: "cod",
        label: "Cod produs",
        ajutor: "La un produs nou se generează singur, din caracteristici. Rămâne codul produsului peste tot — comenzi, stoc, CT-Park, etichete, producție. Un cod poate fi pe un singur produs.",
      },
      { name: "denumire", label: "Denumire", required: true },
      { name: "categorie", label: "Categorie", datalist: true, ajutor: "Scrie una nouă sau alege din cele existente." },
      { name: "gestiune", label: "Gestiune", datalist: true, ajutor: "Gestiunea din contabilitate în care stă produsul." },
      { name: "unitate_masura", label: "Unitate de măsură", default: "buc" },
      // Text liber cu sugestii din ce s-a mai scris pe alte produse (Vali,
      // 18.11.2026): alegi din listă sau scrii altceva — ce scrii nou apare
      // în listă la următorul produs.
      { name: "greutate_neta", label: "Greutate netă", datalist: true, ajutor: "Scrie liber (ex. 12,5 kg) sau alege din cele deja introduse." },
      { name: "greutate_bruta", label: "Greutate brută", datalist: true, ajutor: "Scrie liber (ex. 13,2 kg) sau alege din cele deja introduse." },
      { name: "mod_ambalare", label: "Mod ambalare", datalist: true, ajutor: "Scrie liber (ex. 6 role/cutie) sau alege din cele deja introduse." },
      { name: "_valuta", label: "Ai prețul în euro sau dolari?", type: "calculat", calc: () => trecereDinValuta(bnrCurent) },
      { name: "pret_achizitie", label: "Preț achiziție", type: "number", step: "0.0001", default: 0, ajutor: "Pentru marfa pe care o cumpărăm. În lei." },
      { name: "pret_productie", label: "Cost de producție", type: "number", step: "0.0001", ajutor: "Pentru ce facem noi. Lasă gol dacă produsul are rețetă — atunci costul se ia din ea." },
      {
        name: "_cost",
        label: "Cost de bază folosit",
        type: "calculat",
        calc: (r) => {
          const c = costBaza(r);
          return c.sursa ? `${money(c.valoare)} <span style="font-weight:400;color:var(--text-muted)">(${c.sursa})</span>` : "necunoscut";
        },
      },
      { name: "adaos_lista", label: "Adaos propriu (%)", type: "number", step: "0.1", ajutor: "Lasă gol ca să folosească adaosul categoriei, iar dacă n-are unul, pe cel implicit al firmei." },
      {
        name: "_lista",
        label: "Preț de listă (calculat)",
        type: "calculat",
        calc: (r) => {
          const pl = pretLista(r, adaosCurent, adaosCat);
          if (pl == null) return 'necunoscut — produsul n-are cost';
          const a = adaosProdus(r, adaosCurent, adaosCat);
          return `${money(pl)} <span style="font-weight:400;color:var(--text-muted)">(adaos ${a.valoare}%${a.propriu ? "" : ", " + sursaAdaos(a)})</span>`;
        },
      },
      { name: "pret_minim", label: "Preț minim de vânzare", type: "number", step: "0.0001", ajutor: "Sub prețul ăsta pagina te avertizează. Lasă gol dacă n-ai o limită." },
      { name: "pret_vanzare", label: "Preț vânzare (fără TVA)", type: "number", step: "0.0001", default: 0, ajutor: "Prețul folosit efectiv în oferte și facturi. În lei." },
      { name: "pret_nota", label: "Din ce s-au făcut prețurile", ajutor: "Se completează singur când treci un preț din valută în lei, cu cursul din ziua aceea. Rămâne scris cât nu-l schimbi." },
      { name: "cota_tva", label: "Cotă TVA (%)", type: "number", step: "0.01", default: 21 },
      { name: "stoc_minim", label: "Stoc minim (alertă)", type: "number", step: "0.01", default: 0 },
    ],
    listColumns: [
      { key: "cod", label: "Cod" },
      { key: "denumire", label: "Denumire", render: (r) => `<a href="/produse/${r.id}">${esc(r.denumire)}</a>` },
      { key: "categorie", label: "Categorie", render: (r) => esc(r.categorie || "—") },
      { key: "gestiune", label: "Gestiune", render: (r) => esc(r.gestiune || "—") },
      { key: "unitate_masura", label: "UM" },
      {
        key: "_cost",
        label: "Achiziție / producție",
        render: (r) => {
          const c = costBaza(r);
          if (!c.sursa) return '<span style="color:var(--text-muted)">—</span>';
          return `${money(c.valoare)}<br><span style="font-size:11px;color:var(--text-muted)">${c.sursa}</span>`;
        },
      },
      {
        key: "_adaos",
        label: "Adaos",
        render: (r) => {
          const a = adaosProdus(r, adaosCurent, adaosCat);
          return `${a.valoare}%${a.propriu ? "" : `<br><span style="font-size:11px;color:var(--text-muted)">${sursaAdaos(a)}</span>`}`;
        },
      },
      {
        key: "_lista",
        label: "Preț listă",
        render: (r) => {
          const pl = pretLista(r, adaosCurent, adaosCat);
          if (pl == null) return '<span style="color:var(--text-muted)">—</span>';
          const pv = Number(r.pret_vanzare) || 0;
          const sub = pv > 0 && pv < pl * 0.995;
          return `${money(pl)}${sub ? '<br><span class="badge galben" title="prețul de vânzare e sub prețul de listă">sub listă</span>' : ""}`;
        },
      },
      {
        key: "pret_vanzare",
        label: "Preț vânzare",
        render: (r) => {
          const pv = Number(r.pret_vanzare) || 0;
          const pmin = Number(r.pret_minim) || 0;
          const subMinim = pmin > 0 && pv > 0 && pv < pmin;
          const c = costBaza(r);
          const m = marjaDinPret(pv, c.valoare);
          return `${money(pv)}${subMinim ? ' <span class="badge rosu" title="sub prețul minim de vânzare">sub minim</span>' : ""}` +
            (m != null ? `<br><span style="font-size:11px;color:var(--text-muted)">marjă ${m.toFixed(1)}%</span>` : "");
        },
      },
      { key: "pret_minim", label: "Preț minim", render: (r) => lei(Number(r.pret_minim) > 0 ? r.pret_minim : null) },
      { key: "cota_tva", label: "TVA", render: (r) => `${esc(r.cota_tva)}%${Number(r.cota_tva) === 19 ? ' <span class="badge galben">vechi</span>' : ""}` },
    ],
  });

  // Trecerea produselor rămase pe 19% la cota curentă de 21%. Se face numai la
  // apăsarea butonului, de un admin, și atinge EXACT rândurile cu 19 — nu
  // umblă la cotele reduse de 9% sau 5%, care sunt în continuare valabile.
  router.post("/produse/tva", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/produse");
    const r = await db.prepare("UPDATE produse SET cota_tva = 21 WHERE cota_tva = 19").run();
    console.log(`[produse] cota TVA 19 -> 21 pe ${r.changes} produse`);
    return redirect(ctx.res, "/produse");
  });

  router.post("/produse/adaos", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/produse");
    const v = Number(String((ctx.body && ctx.body.adaos) || "").replace(",", "."));
    if (Number.isFinite(v) && v >= 0 && v < 1000) await scrieSetare("adaos_lista_implicit", v);
    return redirect(ctx.res, "/produse");
  });

  // Adaosurile pe categorii, toate dintr-un formular: cat_<i> + adaos_<i>.
  // Gol șterge adaosul categoriei (merge pe cel implicit); o valoare care nu
  // se poate citi nu schimbă nimic la categoria ei.
  router.post("/produse/adaos-categorii", async (ctx) => {
    if (!ctx.user || ctx.user.rol !== "admin") return redirect(ctx.res, "/produse");
    const b = ctx.body || {};
    const n = Math.min(Math.max(parseInt(b.n, 10) || 0, 0), 2000);
    const acum = new Date().toISOString();
    for (let i = 0; i < n; i++) {
      const nume = String(b["cat_" + i] == null ? "" : b["cat_" + i]).trim();
      if (!nume) continue;
      const v = procentScris(b["adaos_" + i]);
      if (v === undefined) continue;
      await db.prepare("DELETE FROM adaos_categorii WHERE LOWER(TRIM(categorie)) = ?").run(cheieCategorie(nume));
      if (v !== null) await db.prepare("INSERT INTO adaos_categorii (categorie, adaos, actualizat_la) VALUES (?, ?, ?)").run(nume, v, acum);
    }
    return redirect(ctx.res, "/produse?adaos_cat=1");
  });

  // ---- produsul scris direct pe comandă ---------------------------------
  //
  // Clientul cere ceva ce nu e în nomenclator. Până acum agentul se oprea
  // aici: lista nu-l conținea, câmpul ascuns rămânea gol, comanda nu se
  // salva. Ruta asta îl creează de pe linia de comandă și întoarce JSON, ca
  // pagina să-l pună pe rând fără reîncărcare.
  //
  // Două lucruri o țin să nu strice nomenclatorul:
  //   • caută întâi un produs existent cu aceeași denumire normalizată și îl
  //     reutilizează. Fără asta, "banda adeziva 48" ar intra a cincea oară.
  //   • ce chiar e nou intră cu provizoriu = 1, deci apare la
  //     /produse/provizorii până îl completează cineva.
  //
  // Înregistrată înaintea lui /produse/:id — altfel "rapid" ar fi citit ca id.
  router.post("/produse/rapid", async (ctx) => {
    const raspunde = (stare, obiect) =>
      send(ctx.res, stare, JSON.stringify(obiect), { "Content-Type": "application/json; charset=utf-8" });
    if (!ctx.user) return raspunde(401, { eroare: "Nu ești autentificat." });
    // 27.10.2026, cererea lui Vali: agentul nu mai scrie produse doar cu o
    // denumire tastată. El configurează familia și caracteristicile
    // obligatorii, iar codul se scrie singur (vezi modules/comenzi.js).
    //
    // Butonul e ascuns pentru agenți în formularul de comandă, dar ascunderea
    // nu e o verificare: ruta se poate chema și direct. De-aia regula stă și
    // aici, nu doar în pagină.
    if (ctx.user.rol !== "admin") {
      return raspunde(403, {
        eroare: "Produsele noi se configurează, nu se scriu dintr-o denumire. Apasă „Produs nou — configurează-l”.",
      });
    }

    const v = produsRapid.validare(ctx.body || {});
    if (v.eroare) return raspunde(400, { eroare: v.eroare });

    // Toate produsele în joc, ca să comparăm pe denumirea normalizată. E o
    // citire întreagă, dar se întâmplă doar când omul apasă anume butonul, iar
    // formularul de comandă încarcă oricum aceeași listă la fiecare deschidere.
    const existente = await db
      .prepare("SELECT id, cod, denumire, categorie, unitate_masura, pret_vanzare, activ, fuzionat_in FROM produse")
      .all()
      .catch(() => []);
    const gasit = produsRapid.potrivire(existente, v.cheie);
    if (gasit) {
      return raspunde(200, {
        id: gasit.id,
        cod: gasit.cod || "",
        denumire: gasit.denumire,
        categorie: String(gasit.categorie || "").trim(),
        um: String(gasit.unitate_masura || "").trim(),
        pret: Number(gasit.pret_vanzare || 0),
        reutilizat: true,
      });
    }

    const acum = new Date().toISOString().slice(0, 19).replace("T", " ");
    const ins = await db
      .prepare(
        `INSERT INTO produse (denumire, categorie, unitate_masura, activ, provizoriu, creat_de, creat_la)
         VALUES (?, ?, ?, 1, 1, ?, ?) RETURNING id`
      )
      .run(v.denumire, v.categorie, v.um, ctx.user.id, acum);
    console.log(`[produse] provizoriu nou #${ins.lastInsertRowid} "${v.denumire}" de ${ctx.user.nume || ctx.user.id}`);
    return raspunde(200, {
      id: ins.lastInsertRowid,
      cod: "",
      denumire: v.denumire,
      categorie: v.categorie || "",
      um: v.um,
      pret: 0,
      reutilizat: false,
    });
  });

  // Lista produselor provizorii. E coada de lucru a achizițiilor: fiecare rând
  // de aici e un produs pe care l-a cerut un client și pe care încă nu l-a
  // verificat nimeni. Dacă pagina asta rămâne goală, mecanismul e sănătos.
  router.get("/produse/provizorii", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const randuri = await db
      .prepare(
        `SELECT p.id, p.denumire, p.categorie, p.unitate_masura, p.creat_la, u.nume AS creat_de_nume,
                (SELECT COUNT(*) FROM comenzi_linii cl WHERE cl.produs_id = p.id) AS pe_comenzi
           FROM produse p LEFT JOIN utilizatori u ON u.id = p.creat_de
          WHERE p.provizoriu = 1 AND COALESCE(p.activ, 1) = 1
          ORDER BY p.id DESC LIMIT 300`
      )
      .all()
      .catch(() => []);

    const body = `
      <p style="max-width:780px;color:var(--text-muted)">
        Produse pe care le-a cerut un client și le-a scris un agent direct pe comandă. Sunt bune de comandat,
        dar n-au cod, preț de achiziție sau unitate verificată. Se completează din fișa produsului, apoi se apasă
        „Confirmă” — atunci ies din lista asta.
        ${
          poateConfirma(ctx.user)
            ? ""
            : `<br><span style="color:var(--text-muted)">Confirmarea o fac achizițiile — tu vezi aici doar ce așteaptă.</span>`
        }
      </p>
      ${
        randuri.length
          ? table(
              ["#", "Denumire", "Categorie", "UM", "Pe comenzi", "Scris de", "Când", ""],
              randuri.map((r) => [
                String(r.id),
                `<a href="/produse/${r.id}">${esc(r.denumire)}</a>`,
                esc(r.categorie || "—"),
                esc(r.unitate_masura || "—"),
                String(Number(r.pe_comenzi || 0)),
                esc(r.creat_de_nume || "—"),
                esc(String(r.creat_la || "").slice(0, 16)),
                poateConfirma(ctx.user)
                  ? `<form method="post" action="/produse/${r.id}/confirma" class="inline-form">
                       <button type="submit" class="btn small">Confirmă</button>
                     </form>`
                  : "",
              ])
            )
          : `<p style="color:var(--text-muted)">Niciun produs provizoriu. Nomenclatorul e curat.</p>`
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Produse de verificat", active: "/produse/provizorii", body }));
  });

  // Scoaterea din provizorat. Nu se face singură la prima completare de câmp:
  // cineva trebuie să se uite la produs și să spună „e în regulă". De-aia e un
  // buton, nu un declanșator pe UPDATE.
  router.post("/produse/:id/confirma", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    // Lista se vede de oricine lucrează cu produse — e util ca agentul să știe
    // că articolul lui încă n-a fost verificat. Dar APĂSAT nu poate fi de
    // oricine: dacă agentul care a scris produsul în grabă îl poate declara
    // bun tot el, verificarea nu există, există doar un buton în plus.
    if (!poateConfirma(ctx.user)) return redirect(ctx.res, "/produse/provizorii");
    const id = parseInt(ctx.params.id, 10);
    if (!Number.isFinite(id)) return redirect(ctx.res, "/produse/provizorii");
    await db.prepare("UPDATE produse SET provizoriu = 0 WHERE id = ?").run(id);
    console.log(`[produse] provizoriu #${id} confirmat de ${ctx.user.nume || ctx.user.id}`);
    return redirect(ctx.res, "/produse/provizorii");
  });

  // Pagină de detaliu produs: stoc pe depozite + rețetă de fabricație (BOM) —
  // din ce alte produse (componente) e format acest produs, util pentru
  // producție. Înregistrată după registerCrud, ca să nu intre în conflict cu
  // rutele literale /produse/nou, /produse/:id/editare etc.

  // Unificarea codurilor. Înregistrată înaintea lui /produse/:id, altfel
  // "fuziune" ar fi citit ca un id de produs.
  router.get("/produse/fuziune", async (ctx) => {
    const grupe = await fuziune.posibileDuplicate(60);
    const istoric = await db
      .prepare(
        `SELECT f.*, p.denumire AS pastrat_denumire, p.cod AS pastrat_cod
           FROM produse_fuziuni f LEFT JOIN produse p ON p.id = f.pastrat_id
          ORDER BY f.id DESC LIMIT 30`
      )
      .all();

    const grupeHtml = grupe.length
      ? grupe
          .map(
            (g) => `
        <form method="post" action="/produse/fuziune/previzualizare" class="detail-box" style="margin-bottom:10px">
          <div style="font-weight:600;margin-bottom:6px">${esc(g.produse[0].denumire)} — ${g.produse.length} coduri</div>
          ${table(
            ["Păstrez", "Unific", "Cod", "Denumire", "UM"],
            g.produse.map((p, i) => [
              `<input type="radio" name="pastrat_id" value="${p.id}"${i === 0 ? " checked" : ""}>`,
              `<input type="checkbox" name="inghitit_id" value="${p.id}"${i === 0 ? "" : " checked"}>`,
              esc(p.cod) || "—",
              `<a href="/produse/${p.id}">${esc(p.denumire)}</a>`,
              esc(p.unitate_masura),
            ])
          )}
          <button class="btn small" type="submit">Vezi ce se mută</button>
        </form>`
          )
          .join("")
      : "<p>Nu am găsit denumiri care să se repete. Poți unifica și manual, de pe fișa produsului.</p>";

    const body = `
      <h1>Unificare coduri de produs</h1>
      <p style="color:var(--text-muted)">Același articol ajuns sub mai multe coduri face stocul să pară înjumătățit și marja pe produs greșită. Aici alegi codul care rămâne și le aduci pe celelalte la el. <strong>Produsul unificat nu se șterge</strong> — rămâne în bază, dezactivat, legat de cel păstrat.</p>
      <h2>Posibile duplicate, după denumire</h2>
      ${grupeHtml}
      <h2>Unificări făcute</h2>
      ${table(
        ["Când", "Păstrat", "Unificat", "Rânduri mutate"],
        istoric.map((f) => [
          esc(String(f.facut_la || "").slice(0, 16)),
          `<a href="/produse/${f.pastrat_id}">${esc(f.pastrat_denumire || f.pastrat_id)}</a>`,
          `${esc(f.inghitit_cod || "")} ${esc(f.inghitit_denumire || f.inghitit_id)}`,
          (() => { try { const m = JSON.parse(f.mutari || "{}"); return Object.entries(m).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join("<br>") || "—"; } catch (e) { return "—"; } })(),
        ])
      )}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Unificare coduri", active: "/produse", body }));
  });

  router.post("/produse/fuziune/previzualizare", async (ctx) => {
    const pastrat = parseInt(ctx.body.pastrat_id, 10) || 0;
    const inghitite = [].concat(ctx.body.inghitit_id || []).map((x) => parseInt(x, 10)).filter((x) => x && x !== pastrat);
    const prev = await fuziune.previzualizeaza(pastrat, inghitite);
    const tinta = await db.prepare("SELECT * FROM produse WHERE id = ?").get(pastrat);
    const surse = inghitite.length
      ? await db.prepare(`SELECT id, cod, denumire FROM produse WHERE id IN (${inghitite.join(",")})`).all()
      : [];

    const body = `
      <h1>Previzualizare unificare</h1>
      ${!tinta || !surse.length ? "<p>Alege un produs de păstrat și cel puțin unul de unificat.</p>" : `
      <div class="detail-box">
        <div><strong>Rămâne:</strong> ${esc(tinta.cod || "")} ${esc(tinta.denumire)} (id ${tinta.id})</div>
        <div style="margin-top:6px"><strong>Se unifică în el:</strong> ${surse.map((p) => `${esc(p.cod || "")} ${esc(p.denumire)} (id ${p.id})`).join(" · ")}</div>
      </div>
      <h2>Ce se mută, tabel cu tabel</h2>
      ${table(
        ["Tabel și coloană", "Rânduri care se mută", "Rânduri blocate"],
        prev.randuri.map((r) => [esc(r.cheie), r.eroare ? `<span style="color:var(--danger)">${esc(r.eroare)}</span>` : String(r.muta), r.blocat ? `<strong>${r.blocat}</strong>` : "—"]),
        { total: ["Total", String(prev.total), prev.blocate ? String(prev.blocate) : "—"] }
      )}
      ${prev.blocate ? `<p style="color:var(--warn)"><strong>${prev.blocate} rânduri nu se pot muta automat</strong>, pentru că în același inventar există deja și produsul păstrat. Ele rămân pe produsul vechi și se rezolvă manual, din inventarul respectiv.</p>` : ""}
      <form method="post" action="/produse/fuziune/aplica" onsubmit="return confirm('Unific definitiv? Produsele unificate rămân în bază, dezactivate.')">
        <input type="hidden" name="pastrat_id" value="${tinta.id}">
        ${surse.map((p) => `<input type="hidden" name="inghitit_id" value="${p.id}">`).join("")}
        <div class="form-actions"><button class="btn" type="submit">Unifică</button> <a class="btn secondary" href="/produse/fuziune">Renunță</a></div>
      </form>`}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Previzualizare unificare", active: "/produse", body }));
  });

  router.post("/produse/fuziune/aplica", async (ctx) => {
    const pastrat = parseInt(ctx.body.pastrat_id, 10) || 0;
    const inghitite = [].concat(ctx.body.inghitit_id || []).map((x) => parseInt(x, 10)).filter((x) => x && x !== pastrat);
    try {
      await fuziune.fuzioneaza(pastrat, inghitite, ctx.user ? ctx.user.id : null);
    } catch (e) {
      return send(ctx.res, 400, layout({ user: ctx.user, title: "Unificare eșuată", active: "/produse", body: `<p>${esc(e.message)}</p><p><a href="/produse/fuziune">Înapoi</a></p>` }));
    }
    redirect(ctx.res, `/produse/${pastrat}`);
  });

  router.get("/produse/:id", async (ctx) => {
    const produs = await db.prepare("SELECT * FROM produse WHERE id = ?").get(ctx.params.id);
    if (!produs) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/produse", body: "<p>Produs inexistent.</p>" }));

    const stoc = await stocProdus(produs.id);
    const um = produs.unitate_masura || "";
    const cantStoc = (v) => `${Number(v || 0).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${esc(um)}`;
    // Codul de pe bare: cel din nomenclator, iar fără el, cel generat; un produs
    // fără niciun cod se scanează ca „P-<id>" (lib/scan.js).
    const codAfisat = String(produs.cod || "").trim() || String(produs.cod_generat || "").trim();
    const codScan = SCAN.codProdus(codAfisat, produs.id);
    const vedePaleti = poateAccesa(ctx.user, "/stocuri/ct-park");

    const fluxuriProdus = await db.prepare("SELECT id, cod, denumire FROM fluxuri WHERE activ = 1 ORDER BY cod").all();

    const componente = await db
      .prepare(
        `SELECT rc.id, rc.cantitate, rc.cantitate_scrisa, rc.um_scrisa, c.id AS componenta_id, c.denumire, c.unitate_masura
         FROM retete_componente rc JOIN produse c ON c.id = rc.componenta_id
         WHERE rc.produs_id = ? ORDER BY c.denumire`
      )
      .all(produs.id);

    // Formula prețului (Vali, 22.12.2026: „la rețetă să fie și formula prin care a ajuns la prețul produsului").
    const detReteta = componente.length ? await require("../lib/cost").detaliuReteta(produs.id).catch((e) => { console.error("[produse] formula rețetei:", e.message); return null; }) : null;
    const costPeComp = new Map(((detReteta && [...detReteta.linii, ...detReteta.regie]) || []).map((l) => [Number(l.componenta_id), l]));
    const nrF = (v, z) => Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: z || 4 });
    const formulaReteta = (() => {
      if (!detReteta || !detReteta.linii.length) return "";
      const baza = Number(produs.reteta_baza) > 1 ? Number(produs.reteta_baza) : 1;
      const toate = [...detReteta.linii, ...detReteta.regie];
      const total = detReteta.total + detReteta.totalRegie;
      const peUnitate = total / baza;
      const umP = produs.unitate_masura || "buc";
      const pv = Number(produs.pret_vanzare) || 0;
      const termeni = toate.map((l) => `${nrF(l.cantitate, 6)} × ${l.cost_unitar > 0 ? nrF(l.cost_unitar) : "<b style=\"color:var(--danger)\">?</b>"}`).join(" + ");
      return `<div class="detail-box" data-formula-pret style="max-width:980px">
        <strong>Cum se ajunge la costul produsului</strong>
        <div style="font-size:13px;margin-top:6px">cost = cantitate × prețul fiecărei componente, adunate:</div>
        <div style="font-family:ui-monospace,monospace;font-size:13px;margin:6px 0;overflow-wrap:anywhere">${termeni} = <b>${nrF(total)} lei</b>${baza > 1 ? ` pe ${nrF(baza, 0)} ${esc(umP)} → ${nrF(total)} ÷ ${nrF(baza, 0)} = <b>${nrF(peUnitate)} lei / ${esc(umP)}</b>` : ` / ${esc(umP)}`}</div>
        ${detReteta.lipsa ? `<div style="font-size:13px;color:var(--danger)">${detReteta.lipsa} ${detReteta.lipsa === 1 ? "componentă n-are" : "componente n-au"} preț de intrare (semnul „?”): costul de mai sus e incomplet.</div>` : ""}
        ${pv > 0 && peUnitate > 0 ? `<div style="font-size:13px;margin-top:4px">Preț de vânzare ${nrF(pv)} lei − cost ${nrF(peUnitate)} lei = ${nrF(pv - peUnitate)} lei pe ${esc(umP)}, adică marjă <b>${(((pv - peUnitate) / pv) * 100).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}%</b> din preț (adaos ${(((pv - peUnitate) / peUnitate) * 100).toLocaleString("ro-RO", { maximumFractionDigits: 1 })}% peste cost).</div>` : pv > 0 ? "" : `<div style="font-size:13px;color:var(--text-muted);margin-top:4px">Produsul n-are încă preț de vânzare.</div>`}
        <div style="font-size:12px;color:var(--text-muted);margin-top:4px">Prețul fiecărei componente e cel din coloana „Preț componentă”, cu temeiul lui scris dedesubt. Detalii și modificări: <a href="/productie/retete/${produs.id}">pagina rețetei</a>.</div>
      </div>`;
    })();

    const toateProdusele = await db.prepare("SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod, COALESCE(e_generic, 0) AS e_generic, generic_id FROM produse WHERE id != ? AND activ = 1 AND fuzionat_in IS NULL ORDER BY denumire").all(produs.id);
    // Materia generică (Vali, 17.12.2026; lib/materie-generica.js).
    const MG = require("../lib/materie-generica");
    const eGeneric = Number(produs.e_generic) === 1;
    const membriGeneric = eGeneric ? await MG.membri(produs.id) : [];
    const genericul = Number(produs.generic_id) ? toateProdusele.find((p) => Number(p.id) === Number(produs.generic_id)) || null : null;
    const genericeToate = toateProdusele.filter((p) => Number(p.e_generic) === 1);
    const qg = ctx.query || {};
    const cantG = (v) => Number(v || 0).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
    // Genericul e acum rândul din rețetă, pe categorie (Vali, 17.12.2026). Caseta de mai jos
    // rămâne doar pentru produsele generice făcute înainte, ca să poată fi desfăcute.
    const categoriiGen = await MG.categorii();
    // Categoriile materiilor prime, aduse și pe fișa produsului (Vali, 17.12.2026: „categoriile de
    // materii prime să le aducă și aici"; lib/categorii-materii.js): în ce categorie e produsul ăsta
    // ca materie primă, cu schimbare pe loc, și toate categoriile făcute, cu câte materii au.
    const categoriiDefinite = await require("../lib/categorii-materii").definite().catch(() => []);
    const cateInCategorie = new Map(categoriiGen.map((k) => [String(k.categorie).trim().toLowerCase(), k.n]));
    const categoriaMea = String(produs.categorie_materie || "").trim();
    const casetaCategorieMaterie = `
      <h2 id="categorie-materie">Categoria de materie primă</h2>
      ${qg.catm_ok ? `<div class="flash" role="status" data-catm-ok>${esc(String(qg.catm_ok))}</div>` : ""}
      ${qg.catm_eroare ? `<div class="flash flash-rosu" role="alert" data-catm-eroare style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(qg.catm_eroare))}</div>` : ""}
      <p style="color:var(--text-muted);font-size:13px">Dacă produsul ăsta e o materie primă care se poate înlocui cu altele în producție (aceeași granulă de la alt producător), pune-l în categoria lor.
        În rețete se alege apoi categoria, iar materia se alege la comanda de producție. Categoria din nomenclator (cea cu adaosul) e altceva și nu se schimbă de aici.</p>
      <div data-categorie-materie="${esc(categoriaMea)}" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:6px 0 10px">
        <span>${categoriaMea ? `Acum: <strong>${esc(categoriaMea)}</strong>` : "Acum: <strong>în nicio categorie</strong>"}</span>
        ${
          categoriiDefinite.length
            ? `<form method="post" action="/produse/${produs.id}/categorie-materie" class="inline-form" style="display:flex;gap:6px;align-items:center;margin:0">
                 <select name="categorie" required><option value="">— alege categoria —</option>${categoriiDefinite.map((c) => `<option value="${esc(c.nume)}"${c.nume.toLowerCase() === categoriaMea.toLowerCase() ? " selected" : ""}>${esc(c.nume)} (${cateInCategorie.get(c.nume.trim().toLowerCase()) || 0})</option>`).join("")}</select>
                 <button class="btn small" type="submit">${categoriaMea ? "Mută în categoria asta" : "Pune în categorie"}</button>
               </form>`
            : `<span style="color:var(--text-muted);font-size:13px">Încă nu e făcută nicio categorie.</span>`
        }
        ${categoriaMea ? `<form method="post" action="/produse/${produs.id}/categorie-materie" class="inline-form" style="margin:0"><input type="hidden" name="scoate" value="1"><button class="btn small secondary" type="submit">Scoate din categorie</button></form>` : ""}
        <a class="btn small secondary" href="/productie/retete/categorii-materii">${categoriiDefinite.length ? "Toate categoriile" : "Fă prima categorie"}</a>
      </div>`;
    const categoriiRetetei = await MG.categoriileRetetei(produs.id);
    const mesajeCategorie = `${qg.categorie_ok ? `<div class="flash" role="status" data-categorie-ok>${esc(String(qg.categorie_ok))}</div>` : ""}${qg.categorie_eroare ? `<div class="flash flash-rosu" role="alert" data-categorie-eroare style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(qg.categorie_eroare))}</div>` : ""}`;
    const casetaGeneric = !(eGeneric || genericul) ? "" : `
      <h2 id="generic">Materie generică</h2>
      ${qg.generic_ok ? `<div class="flash" role="status">${esc(String(qg.generic_ok))}</div>` : ""}
      ${qg.generic_eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(qg.generic_eroare))}</div>` : ""}
      <p style="color:var(--text-muted);font-size:13px;max-width:760px">O materie generică (de exemplu „Granulă LDPE MFI 2”) se pune în rețetă în locul unui produs anume. Depozitul dă atunci marfa cea mai veche de pe stoc din oricare produs care îi ține locul, de la orice producător, iar costul comenzii de producție e cel al lotului scos efectiv.</p>
      ${
        eGeneric
          ? `<div class="detail-box" data-generic-da style="max-width:760px">
              <strong>Produsul acesta e o materie generică.</strong> Îi țin locul:
              ${
                membriGeneric.length
                  ? table(["Produs", "Pe stoc", ""], membriGeneric.map((m) => [
                      `<a href="/produse/${m.id}">${m.cod ? esc(m.cod) + " · " : ""}${esc(m.denumire)}</a>`,
                      `${cantG(m.stoc)} ${esc(m.unitate_masura || "")}`,
                      `<form method="post" action="/produse/${produs.id}/generic/membru/${m.id}/scoate" class="inline-form" onsubmit="return confirm('Scoți produsul dintre cele care țin locul materiei generice?')"><button type="submit" class="link-btn danger">Scoate</button></form>`,
                    ]))
                  : '<p data-generic-fara-membri style="margin:6px 0">Încă niciun produs. Adaugă mai jos granulele (sau foliile) concrete care pot intra în locul ei.</p>'
              }
              <form method="post" action="/produse/${produs.id}/generic/membru" class="form" style="max-width:520px;margin-top:8px">
                <label class="field"><span>Adaugă un produs care îi ține locul</span>
                  <select name="membru_id" required data-cautabil><option value="">— alege produsul —</option>${toateProdusele.filter((p) => !Number(p.e_generic) && !Number(p.generic_id)).map((p) => `<option value="${p.id}">${p.cod ? esc(p.cod) + " - " : ""}${esc(p.denumire)}</option>`).join("")}</select></label>
                <button type="submit" class="btn small" data-generic-adauga>Adaugă</button>
              </form>
              ${membriGeneric.length ? "" : `<form method="post" action="/produse/${produs.id}/generic" class="inline-form" style="margin-top:8px"><input type="hidden" name="e_generic" value="0"><button type="submit" class="link-btn">Nu mai e materie generică</button></form>`}
            </div>`
          : genericul
            ? `<div class="detail-box" data-generic-membru style="max-width:760px">Ține locul materiei generice <a href="/produse/${genericul.id}#generic"><strong>${esc(genericul.denumire)}</strong></a>: în rețetele care o cer, marfa de aici intră pe FIFO, alături de celelalte.
                <form method="post" action="/produse/${genericul.id}/generic/membru/${produs.id}/scoate" class="inline-form" style="margin-left:8px"><input type="hidden" name="inapoi" value="${produs.id}"><button type="submit" class="link-btn danger">Scoate de acolo</button></form></div>`
            : `<div class="detail-box" style="max-width:760px;display:flex;flex-wrap:wrap;gap:10px 18px;align-items:flex-end">
                ${genericeToate.length ? `<form method="post" action="/produse/${produs.id}/generic/apartine" class="form" style="margin:0;display:flex;gap:8px;align-items:flex-end">
                  <label class="field" style="margin:0"><span>Ține locul materiei generice</span>
                    <select name="generic_id" required data-cautabil><option value="">— alege —</option>${genericeToate.map((p) => `<option value="${p.id}">${p.cod ? esc(p.cod) + " - " : ""}${esc(p.denumire)}</option>`).join("")}</select></label>
                  <button type="submit" class="btn small" data-generic-apartine>Salvează</button></form>` : ""}
                <form method="post" action="/produse/${produs.id}/generic" class="inline-form" style="margin:0" onsubmit="return confirm('Produsul devine materie generică: nu va mai sta pe raft sub numele lui, ci va ține locul altor produse. Continui?')">
                  <input type="hidden" name="e_generic" value="1"><button type="submit" class="btn small secondary" data-generic-marcheaza>Fă din produsul acesta o materie generică</button></form>
              </div>`
      }`;
    const caracteristici = await db
      .prepare("SELECT * FROM produse_caracteristici WHERE produs_id = ? AND activ = 1 ORDER BY ordine, id")
      .all(produs.id);
    const fuzionate = await db.prepare("SELECT id, cod, denumire FROM produse WHERE fuzionat_in = ?").all(produs.id);
    // Furnizorul, când produsul s-a născut dintr-o categorie cu „Furnizor"
    // scris și firma e în Parteneri (vezi modules/cod-produs.js).
    const furnizor = produs.furnizor_id
      ? await db.prepare("SELECT id, nume FROM parteneri WHERE id = ?").get(produs.furnizor_id).catch(() => null)
      : null;

    const body = `
      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Cod</div>${esc(codAfisat) || "—"}</div>
          <div><div class="k">Preț vânzare</div>${pretLei(produs.pret_vanzare)}</div>
          <div><div class="k">Preț achiziție</div>${pretLei(produs.pret_achizitie)}</div>
          <div><div class="k">TVA</div>${esc(produs.cota_tva)}%</div>
          <div><div class="k">Stoc minim</div>${esc(produs.stoc_minim)} ${esc(produs.unitate_masura)}</div>
          ${String(produs.greutate_neta || "").trim() ? `<div><div class="k">Greutate netă</div>${esc(produs.greutate_neta)}</div>` : ""}
          ${String(produs.greutate_bruta || "").trim() ? `<div><div class="k">Greutate brută</div>${esc(produs.greutate_bruta)}</div>` : ""}
          ${String(produs.mod_ambalare || "").trim() ? `<div><div class="k">Mod ambalare</div>${esc(produs.mod_ambalare)}</div>` : ""}
          <div><div class="k">Stoc CT-Park</div>${cantStoc(stoc.ctPark)}</div>
          <div><div class="k">Stoc fulfillment</div>${cantStoc(stoc.fulfillment)}</div>
          ${furnizor ? `<div><div class="k">Furnizor</div><a href="/parteneri/${Number(furnizor.id)}">${esc(furnizor.nume)}</a></div>` : ""}
        </div>
        <div class="cod-produs-bare" style="margin-top:12px">${codbare.svg(codScan, { inalt: 11, modul: 0.33, latimeMax: 90 })}</div>
        <div class="toolbar" style="margin-top:10px">
          <a href="/produse/${produs.id}/editare" class="btn secondary small">Editează datele</a>
          <a href="/produse/${produs.id}/eticheta" class="btn secondary small" target="_blank">Etichetă cu cod de bare</a>
          ${poateAccesa(ctx.user, "/productie/etichete") ? `<a href="/productie/etichete/noua?produs_id=${produs.id}" class="btn secondary small">Etichete pe lot…</a>` : ""}
        </div>
      </div>

      <h2>Stoc în CT-Park</h2>
      <p style="color:var(--text-muted);font-size:13px">Un singur depozit, CT-Park: paleții pe care e produsul acum, cu locul lor. Fulfillment-ul e gestiune separată — ${cantStoc(stoc.fulfillment)} acolo.</p>
      ${table(
        ["Palet", "Unde stă", "Cantitate", "Lot", "Intrat"],
        stoc.paleti.map((p) => [
          vedePaleti ? `<a href="/stocuri/ct-park/palet/${Number(p.id)}">${esc(p.cod)}</a>` : esc(p.cod),
          p.adrese.length ? esc(p.adrese.join(", ")) : '<span style="color:var(--text-muted)">fără loc</span>',
          `${Number(p.cantitate || 0).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${esc(p.um || um)}`,
          esc(p.lot || "—"),
          esc(String(p.data_intrare || "").slice(0, 10)),
        ])
      )}

      ${casetaCategorieMaterie}

      <h2>Rețetă de fabricație (componente)</h2>
      <p style="color:var(--text-muted);font-size:13px">Din ce alte produse (materii prime / semifabricate) e format acest produs, și în ce cantitate.</p>
      ${table(
        ["Componentă", "Cantitate necesară", "UM", "Preț componentă", "Cost în produs", ""],
        componente.map((c) => [
          categoriiRetetei.has(Number(c.componenta_id))
            ? ((k) => `<span class="badge albastru" data-componenta-categorie>CATEGORIE</span> <strong>${esc(k.categorie)}</strong> <span style="color:var(--text-muted);font-size:12px">— materia se alege la producție: cea de pe stoc, sau care vrei dacă sunt mai multe</span>
                <div style="font-size:12px;color:var(--text-muted)">${k.produse.map((m) => `${esc(m.denumire)} (${cantG(m.stoc)} ${esc(m.unitate_masura || "")} pe stoc)`).join(" · ")}</div>`)(categoriiRetetei.get(Number(c.componenta_id)))
            : esc(c.denumire),
          ((v) => esc(v.text) + (v.egal ? ` <span style="font-size:12px;color:var(--text-muted)" data-egal-in-um>${esc(v.egal)}</span>` : ""))(require("../lib/reteta-unitate").arata(c, c.unitate_masura)),
          c.um_scrisa ? "" : esc(c.unitate_masura),
          ((l) => !l ? "—" : l.cost_unitar > 0
            ? `${nrF(l.cost_unitar)} lei / ${esc(l.um || c.unitate_masura || "")}<div style="font-size:11px;color:var(--text-muted);max-width:240px">${esc(String(l.temei || "").slice(0, 120))}</div>`
            : `<span style="color:var(--danger)">fără preț</span>`)(costPeComp.get(Number(c.componenta_id))),
          ((l) => (l && l.cost_unitar > 0 ? `<span data-cost-componenta>${nrF(l.cost)} lei</span>` : "—"))(costPeComp.get(Number(c.componenta_id))),
          `<form method="post" action="/produse/${produs.id}/reteta/${c.id}/sterge" class="inline-form" onsubmit="return confirm('Ștergi componenta din rețetă?')"><button type="submit" class="link-btn danger">Șterge</button></form>`,
        ])
      )}
      ${formulaReteta}
      <h2>Flux tehnologic</h2>
      <p style="color:var(--text-muted);font-size:13px;max-width:760px">
        Prin ce utilaje trece produsul, în ce ordine. De aici își iau comenzile operațiile de pe
        <strong>fișa însoțitoare de lot</strong> — hârtia tipărită care merge cu marfa prin hală. Dacă rămâne
        neales, fișa ghicește fluxul după denumirea produsului și o spune pe ea, ca să se vadă că n-a ales nimeni.
      </p>
      <form method="post" action="/produse/${produs.id}/flux" class="form" style="max-width:520px">
        <label class="field"><span>Fluxul produsului</span>
          <select name="flux_id">
            <option value="">— neales, se ghicește după denumire —</option>
            ${fluxuriProdus
              .map((f) => `<option value="${f.id}"${Number(f.id) === Number(produs.flux_id) ? " selected" : ""}>${esc(f.cod)} · ${esc(f.denumire || "")}</option>`)
              .join("")}
          </select>
        </label>
        <button type="submit" class="btn small">Salvează fluxul</button>
        <a class="btn small secondary" href="/fluxuri">Vezi pașii fluxurilor</a>
      </form>

      <h2>Caracteristici cerute la comandă</h2>
      <p style="color:var(--text-muted);font-size:13px">Se definesc una câte una. La o comandă nouă în producție, când se alege acest produs, fiecare caracteristică de mai jos devine un câmp <strong>obligatoriu</strong>. Fără ele nu se poate înregistra comanda.</p>
      ${table(
        ["Caracteristică", "Tip", "Unitate", "Valori permise", "Obligatorie", ""],
        caracteristici.map((c) => [
          esc(c.denumire),
          esc((TIPURI.find((t) => t[0] === c.tip) || ["", c.tip])[1]),
          esc(c.unitate) || "—",
          esc(c.valori) || "—",
          c.obligatoriu ? "da" : "nu",
          `<form method="post" action="/produse/${produs.id}/caracteristica/${c.id}/sterge" class="inline-form" onsubmit="return confirm('Scoți caracteristica? Comenzile vechi își păstrează valorile.')"><button type="submit" class="link-btn danger">Scoate</button></form>`,
        ])
      )}
      <form method="post" action="/produse/${produs.id}/caracteristica" class="form" style="max-width:720px">
        <div style="display:grid;grid-template-columns:1fr 150px 110px;gap:12px">
          <label class="field"><span>Denumire caracteristică</span><input name="denumire" required placeholder="Ex: Grosime, Lățime, Culoare"></label>
          <label class="field"><span>Tip</span><select name="tip">${TIPURI.map((t) => `<option value="${t[0]}">${esc(t[1])}</option>`).join("")}</select></label>
          <label class="field"><span>Unitate</span><input name="unitate" placeholder="µm, mm, kg"></label>
        </div>
        <label class="field"><span>Valori permise (doar pentru tipul „listă”, separate prin bară verticală)</span><input name="valori" placeholder="transparent|negru|alb"></label>
        <label class="field" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="obligatoriu" value="1" checked> <span>Obligatorie la comandă</span></label>
        <button type="submit" class="btn small">Adaugă caracteristica</button>
      </form>

      ${fuzionate.length ? `<h2>Coduri unificate în acest produs</h2>${table(["Cod", "Denumire"], fuzionate.map((p) => [esc(p.cod) || "—", esc(p.denumire)]))}` : ""}

      ${
        toateProdusele.length
          ? `<div id="reteta-adauga">${mesajeCategorie}</div><form method="post" action="/produse/${produs.id}/reteta" class="form" style="max-width:480px">
              <label class="field"><span>Adaugă componentă</span>
                <select name="componenta_id" required data-cautabil>${
                  // Categoriile întâi (Vali, 17.12.2026: „componenta să fie generică, nu produsul"; lib/materie-generica.js).
                  categoriiGen.map((k) => `<option value="cat:${esc(k.categorie)}" data-optiune-categorie>CATEGORIE · ${esc(k.categorie)} — alegi materia la producție (${k.n} ${k.n === 1 ? "materie" : "materii"})</option>`).join("") +
                  // Materiile generice întâi: de obicei pe ele le cauți (lib/materie-generica.js).
                  genericeToate.concat(toateProdusele.filter((p) => Number(p.e_generic) !== 1)).map((p) => `<option value="${p.id}">${Number(p.e_generic) === 1 ? "GENERIC · " : ""}${p.cod ? esc(p.cod) + " - " : ""}${esc(p.denumire)}${Number(p.e_generic) === 1 ? " (FIFO, orice producător)" : ""}</option>`).join("")
                }</select>
              </label>
              <label class="field"><span>Cantitate necesară</span>
                <span style="display:flex;gap:6px;align-items:center"><input name="cantitate" inputmode="decimal" autocomplete="off" value="1" required style="max-width:160px" data-cantitate-reteta>
                  ${require("../lib/reteta-unitate").select({ nume: "um", esc })}</span>
                <span class="ajutor">Cu virgulă sau cu punct (0,85). Unitatea: a produsului sau una înrudită, de exemplu 850 g pentru o materie ținută în kg.</span></label>
              <button type="submit" class="btn small">Adaugă în rețetă</button>
              <p class="mic" style="margin:6px 0 0">Variante de materie primă (alta în locul unei componente, aleasă la intrarea în producție):
                <a href="/productie/retete/${produs.id}#variante">pe pagina rețetei</a>.</p>
              <p class="mic" style="margin:4px 0 0">Alege o „CATEGORIE” în loc de o materie anume când în producție poate intra oricare din materiile ei; materia se alege la comanda de producție (cea de pe stoc, sau care vrei dacă sunt mai multe). Categoriile se fac în <a href="/productie/retete/categorii-materii">Categoriile materiilor prime</a>.</p>
            </form>`
          : ""
      }
      ${casetaGeneric}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Produs: ${produs.denumire}`, active: "/produse", body }));
  });

  // Eticheta produsului: 100 × 150 mm, ca etichetele de palet și AWB-urile
  // din depozit — iese pe aceeași Zebra. Denumirea mare și codul de bare,
  // pentru cutii, rafturi, mostre: scanată, deschide produsul (05.11.2026,
  // „cod de bare pe orice etichetă, să poți scana produsul").
  router.get("/produse/:id/eticheta", async (ctx) => {
    const produs = await db.prepare("SELECT id, cod, cod_generat, denumire, unitate_masura FROM produse WHERE id = ?").get(ctx.params.id);
    if (!produs) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/produse", body: "<p>Produs inexistent.</p>" }));
    const cod = String(produs.cod || "").trim() || String(produs.cod_generat || "").trim();
    const codScan = SCAN.codProdus(cod, produs.id);
    const lung = String(produs.denumire || "").length;
    const marime = lung > 90 ? 15 : lung > 55 ? 19 : 24;
    const html = `<!doctype html><html lang="ro"><head><meta charset="utf-8">
      <title>Etichetă ${esc(codScan)}</title>
      <style>
        @page { size: 100mm 150mm; margin: 0; }
        * { box-sizing: border-box; }
        body { margin:0; font-family: system-ui, "Segoe UI", Arial, sans-serif; background:#eceff3; }
        .et { width:100mm; height:150mm; padding:7mm; background:#fff; margin:0 auto; border:1px solid #ccc; display:flex; flex-direction:column; overflow:hidden; }
        .sus { display:flex; justify-content:space-between; font-size:9pt; letter-spacing:.04em; border-bottom:1.5pt solid #000; padding-bottom:2mm; font-weight:700; }
        .den { font-size:${marime}pt; font-weight:700; line-height:1.15; margin-top:8mm; overflow-wrap:anywhere; }
        .um { font-size:12pt; color:#444; margin-top:3mm; }
        .jos { margin-top:auto; text-align:center; border-top:1.5pt solid #000; padding-top:4mm; line-height:0; }
        .jos .cod-bare { display:inline-block; max-width:100%; height:auto; }
        .bara { text-align:center; padding:10px; background:#fff; border-bottom:1px solid #ccc; }
        @media print { .bara { display:none; } .et { border:0; } body { background:#fff; } }
      </style></head><body>
      <div class="bara"><button onclick="window.print()">Tipărește</button> <a href="/produse/${produs.id}">înapoi la produs</a></div>
      <div class="et">
        <div class="sus"><span>CASH MACHINE</span><span>PRODUS</span></div>
        <div class="den">${esc(produs.denumire)}</div>
        <div class="um">UM: ${esc(produs.unitate_masura || "buc")}</div>
        <div class="jos">${codbare.svg(codScan, { inalt: 24, modul: 0.45, latimeMax: 86 })}</div>
      </div>
      </body></html>`;
    send(ctx.res, 200, html);
  });

  // Fluxul tehnologic al produsului. De aici il mostenesc comenzile, si de la
  // comenzi ajunge pe fisa de lot. Gol inseamna „ghiceste dupa denumire", nu
  // „fara operatii" — o fisa fara operatii n-ar ajuta pe nimeni in hala.
  router.post("/produse/:id/flux", async (ctx) => {
    await db
      .prepare("UPDATE produse SET flux_id = ? WHERE id = ?")
      .run(parseInt((ctx.body || {}).flux_id, 10) || null, ctx.params.id);
    redirect(ctx.res, `/produse/${ctx.params.id}`);
  });

  router.post("/produse/:id/caracteristica", async (ctx) => {
    const b = ctx.body;
    const denumire = String(b.denumire || "").trim();
    if (denumire) {
      const tip = TIPURI.some((t) => t[0] === b.tip) ? b.tip : "text";
      const ultima = await db.prepare("SELECT COALESCE(MAX(ordine), 0) AS n FROM produse_caracteristici WHERE produs_id = ?").get(ctx.params.id);
      await db
        .prepare(
          `INSERT INTO produse_caracteristici (produs_id, denumire, tip, unitate, valori, obligatoriu, ordine)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ctx.params.id,
          denumire,
          tip,
          String(b.unitate || "").trim() || null,
          tip === "lista" ? String(b.valori || "").trim() || null : null,
          b.obligatoriu ? 1 : 0,
          Number(ultima.n) + 10
        );
    }
    redirect(ctx.res, `/produse/${ctx.params.id}`);
  });

  router.post("/produse/:id/caracteristica/:cid/sterge", async (ctx) => {
    // Nu ștergem rândul: comenzile vechi trimit la el. Îl scoatem din uz.
    await db.prepare("UPDATE produse_caracteristici SET activ = 0 WHERE id = ? AND produs_id = ?").run(ctx.params.cid, ctx.params.id);
    redirect(ctx.res, `/produse/${ctx.params.id}`);
  });

  // Categoria de materie primă, de pe fișa produsului (Vali, 17.12.2026; lib/categorii-materii.js).
  router.post("/produse/:id/categorie-materie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = parseInt(ctx.params.id, 10) || 0;
    const CM = require("../lib/categorii-materii");
    const b = ctx.body || {};
    const r = String(b.scoate || "") === "1" ? await CM.scoateMaterie(id, ctx.user) : await CM.pune([id], b.categorie, ctx.user);
    if (r.ok) await require("../lib/cost").recalculeazaRetete().catch(() => null);
    const mesaj = r.ok ? (String(b.scoate || "") === "1" ? `Scos din categoria „${r.categorie}”.` : `Pus în categoria „${r.nume}”.`) : r.eroare;
    redirect(ctx.res, `/produse/${id}?${r.ok ? "catm_ok" : "catm_eroare"}=${encodeURIComponent(mesaj)}#categorie-materie`);
  });

  router.post("/produse/:id/reteta", async (ctx) => {
    const { componenta_id, cantitate } = ctx.body;
    // Prin lib/retete.js (Vali, 27.11.2026): cu istoric, și fără a doua linie
    // pentru aceeași componentă.
    const RT = require("../lib/retete");
    // Cantitatea, cu virgulă și în unitatea aleasă, dusă în unitatea componentei (lib/reteta-unitate.js).
    const RU = require("../lib/reteta-unitate");
    const q = componenta_id ? RU.inUnitateaProdusului(cantitate, (ctx.body || {}).um, await RU.umComponentei(db, componenta_id)) : { ok: false, eroare: "Alege componenta." };
    if (componenta_id && !q.ok) return redirect(ctx.res, `/produse/${ctx.params.id}?categorie_eroare=${encodeURIComponent(q.eroare)}#reteta-adauga`);
    if (/^cat:/.test(String(componenta_id || ""))) {
      const r = await require("../lib/materie-generica").puneCategoria({ produsId: ctx.params.id, categorie: String(componenta_id).slice(4), cantitate: q.cantitate, user: ctx.user });
      if (r.ok) await RU.tineMinteCategorie(db, ctx.params.id, r.categorie, q);
      if (r.ok) await require("../lib/cost").recalculeazaRetete().catch(() => null);
      return redirect(ctx.res, `/produse/${ctx.params.id}?${r.ok ? "categorie_ok=" + encodeURIComponent(`Rețeta cere acum categoria „${r.categorie}” (${r.produse} ${r.produse === 1 ? "materie" : "materii"}): materia se alege la producție.`) : "categorie_eroare=" + encodeURIComponent(r.eroare)}#reteta-adauga`);
    }
    if (componenta_id && q.ok) {
      await RT.pune({ produsId: ctx.params.id, componentaId: componenta_id, cantitate: q.cantitate, sursa: "om", user: ctx.user });
      await RU.tineMinte(db, ctx.params.id, componenta_id, q);
      await require("../lib/cost").recalculeazaRetete().catch(() => null);
    }
    redirect(ctx.res, `/produse/${ctx.params.id}`);
  });

  // Materia generică (Vali, 17.12.2026; lib/materie-generica.js).
  const inapoiGeneric = (ctx, id, r, bine) => redirect(ctx.res, `/produse/${id}?${r.ok ? "generic_ok=" + encodeURIComponent(bine) : "generic_eroare=" + encodeURIComponent(r.eroare)}#generic`);
  const dupaGeneric = () => require("../lib/cost").recalculeazaRetete().catch(() => null);
  router.post("/produse/:id/generic", async (ctx) => {
    const da = String((ctx.body || {}).e_generic || "") === "1";
    const r = await require("../lib/materie-generica").marcheaza(ctx.params.id, da, ctx.user);
    inapoiGeneric(ctx, ctx.params.id, r, da ? "Produsul e acum materie generică. Adaugă produsele care îi țin locul." : "Produsul nu mai e materie generică.");
  });
  router.post("/produse/:id/generic/membru", async (ctx) => {
    const r = await require("../lib/materie-generica").leaga(ctx.params.id, (ctx.body || {}).membru_id, ctx.user);
    if (r.ok) await dupaGeneric();
    inapoiGeneric(ctx, ctx.params.id, r, r.ok ? `„${r.nume}” ține acum locul materiei generice.` : "");
  });
  router.post("/produse/:id/generic/membru/:mid/scoate", async (ctx) => {
    const r = await require("../lib/materie-generica").dezleaga(ctx.params.id, ctx.params.mid, ctx.user);
    if (r.ok) await dupaGeneric();
    const inapoi = parseInt((ctx.body || {}).inapoi, 10) || ctx.params.id;
    inapoiGeneric(ctx, inapoi, r, r.ok ? `„${r.nume}” nu mai ține locul materiei generice.` : "");
  });
  router.post("/produse/:id/generic/apartine", async (ctx) => {
    const r = await require("../lib/materie-generica").leaga((ctx.body || {}).generic_id, ctx.params.id, ctx.user);
    if (r.ok) await dupaGeneric();
    inapoiGeneric(ctx, ctx.params.id, r, r.ok ? `Produsul ține acum locul materiei generice „${r.generic}”.` : "");
  });

  router.post("/produse/:id/reteta/:randId/sterge", async (ctx) => {
    const rand = await db.prepare("SELECT componenta_id FROM retete_componente WHERE id = ? AND produs_id = ?").get(ctx.params.randId, ctx.params.id);
    if (rand) {
      await require("../lib/retete").scoate({ produsId: ctx.params.id, componentaId: rand.componenta_id, sursa: "om", user: ctx.user });
      await require("../lib/cost").recalculeazaRetete().catch(() => null);
    }
    redirect(ctx.res, `/produse/${ctx.params.id}`);
  });
}

module.exports = {
  register, poateConfirma, verificaCodul, produsulCuCodul, trecereDinValuta,
  costBaza, adaosProdus, pretLista, adaosImplicit, adaosuriCategorii, procentScris, cheieCategorie,
};
