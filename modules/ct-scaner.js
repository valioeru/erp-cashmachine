"use strict";
// Scanerul din CT-Park: paginile pentru terminalul din mână (și pentru orice
// telefon), coada „De tipărit" pentru calculatorul de lângă imprimantă,
// etichetele locurilor de pe rafturi și foaia comenzii clientului.
//
// Regulile și datele sunt în lib/ct-scaner.js (acolo e și ce a cerut Vali, pe
// 10.11.2026). Aici e ce vede omul:
//
//   /stocuri/ct-park/scaner            două butoane mari: INTRARE și IEȘIRE
//   …/scaner/intrare                   de unde vine marfa (producție, furnizor,
//                                      retururi), câmpul de scanat, paleții
//                                      care așteaptă raftul și marfa încă
//                                      nepusă pe paleți
//   …/scaner/intrare/palet/:id         paletul scanat: locul propus, locul
//                                      scanat sau ales, EFECTUEAZĂ
//   …/scaner/intrare/rand/:cheie       marfa fără palet: cantitatea, locul,
//                                      EFECTUEAZĂ — sau doar paleți cu etichete
//   …/scaner/iesire                    scanezi paletul, locul sau produsul
//   …/scaner/iesire/palet/:id          unde pleacă, pe ce comandă, cât,
//                                      EFECTUEAZĂ; apoi avizul și comanda
//                                      clientului merg la tipărit
//   /stocuri/ct-park/tipar             ce are de tipărit depozitul; cu bifa
//                                      pusă, calculatorul le scoate singur
//   /stocuri/ct-park/locuri/etichete   etichetele cu cod de bare ale locurilor
//   /stocuri/ct-park/comanda/:id/foaie comanda clientului, de tipărit (fără
//                                      prețuri, ca avizul)
//   /depozit/receptie/:id/paleti       paleții și etichetele unei recepții
//
// Paginile scanerului nu trec prin layout-ul ERP-ului: pe un ecran de 6",
// meniul de sus ar mânca jumătate din el. Au un cap îngust, butoane mari și
// un singur câmp, mereu pregătit pentru cititor.

const db = require("../lib/db");
const { esc, layout, table, dateleInText } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const { poateAccesa } = require("../lib/auth");
const SC = require("../lib/ct-scaner");
const GP = require("../lib/gata-productie");
const SCAN = require("../lib/scan");
const SL = require("../lib/scan-liste");
const CPL = require("../lib/ct-palet-linii");
const codbare = require("../lib/codbare");
// Prețul scris în lei sau în valută, cu cursul lui (Vali, 17.11.2026).
const PV = require("../lib/pret-valuta");
// Cerut la apel: modules/ct-park.js cere la rândul lui modulul ăsta.
const ctPark = () => require("./ct-park");

// „CALE": numele pe care îl caută testele care citesc rutele din sursă.
const CALE = "/stocuri/ct-park/scaner";
const TIPAR = "/stocuri/ct-park/tipar";
const nr = (v) => Number(v) || 0;
const rotunjit = (v) => Math.round(nr(v) * 1000) / 1000;
const poate = (u) => Boolean(u) && poateAccesa(u, "/stocuri/ct-park/intrare");
const cant = (v, um) => `${nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${um ? " " + um : ""}`;
const ids = (v) => [...new Set(String(v == null ? "" : v).split(",").map((x) => parseInt(x, 10)).filter((x) => x > 0))];
// Adresa cu parametrii ei, fără cei goi.
function q(o) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? "?" + s : "";
}
const SURSA_TEXT = {
  productie: "din producție",
  furnizor: "de la furnizor",
  inventar_initial: "stoc inițial",
  retur_tert: "retur de la client",
  retur_fulfilment: "retur din fulfillment",
  alta: "pus de mână",
};
const sursaText = (s) => SURSA_TEXT[s] || String(s || "");
const eSursa = (v) => (SC.SURSE.some(([k]) => k === v) ? String(v) : "toate");

// ---- Pagina de terminal ---------------------------------------------------------
const STIL = `
  body.sc { margin:0; background:#f1f4f7; color:#14181d; }
  .sc-sus { position:sticky; top:0; z-index:5; display:flex; align-items:center; gap:8px; padding:8px 10px; background:#1f3a5f; color:#fff; }
  .sc-sus a { color:#fff; text-decoration:none; font-size:15px; padding:8px 10px; border:1px solid rgba(255,255,255,.4); border-radius:8px; white-space:nowrap; }
  .sc-sus strong { flex:1; font-size:17px; text-align:center; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .sc-corp { max-width:640px; margin:0 auto; padding:10px 12px 48px; }
  .sc-mare { display:block; box-sizing:border-box; width:100%; padding:30px 16px; margin:14px 0; border-radius:16px; font-size:28px; font-weight:800; text-align:center; text-decoration:none; color:#fff; }
  .sc-mare small { display:block; font-size:14px; font-weight:500; margin-top:6px; opacity:.92; }
  .sc-intrare { background:#1f7a4a; } .sc-iesire { background:#b45309; } .sc-print { background:#1f4e8c; }
  .sc-ruta { display:block; box-sizing:border-box; width:100%; padding:20px 14px; margin:10px 0; border-radius:14px; font-size:21px; font-weight:800; text-align:center; text-decoration:none; color:#fff; background:#b45309; }
  .sc-ruta small { display:block; font-size:13px; font-weight:500; margin-top:4px; opacity:.92; }
  .sc-ruta.in { background:#1f7a4a; } .sc-ruta.ff { background:#6d28d9; }
  .sc-camp { display:flex; gap:8px; margin:10px 0 4px; }
  .sc-camp input { flex:1; min-width:0; box-sizing:border-box; font-size:22px; padding:12px; border:2px solid #1f3a5f; border-radius:10px; font-family:ui-monospace,Menlo,Consolas,monospace; background:#fff; }
  .sc-camp input::placeholder { font-size:15px; font-family:system-ui,sans-serif; }
  .sc-btn { display:inline-block; box-sizing:border-box; padding:12px 14px; border-radius:10px; border:1px solid #c5cbd3; background:#fff; color:#14181d; font-size:16px; font-weight:600; text-decoration:none; cursor:pointer; }
  .sc-unelte { display:flex; gap:8px; flex-wrap:wrap; margin:0 0 8px; }
  .sc-unelte .sc-btn { font-size:13px; padding:8px 10px; font-weight:500; }
  .sc-ok { display:block; box-sizing:border-box; width:100%; padding:20px 12px; margin-top:14px; border:0; border-radius:14px; background:#1f7a4a; color:#fff; font-size:22px; font-weight:800; cursor:pointer; }
  .sc-ok.iesire { background:#b45309; }
  .sc-ok[disabled] { background:#9aa4af; cursor:not-allowed; }
  .sc-card { background:#fff; border:1px solid #dfe3e8; border-radius:12px; padding:12px 14px; margin:10px 0; }
  .sc-card h2 { margin:0 0 4px; font-size:22px; letter-spacing:.02em; }
  .sc-rand { display:block; background:#fff; border:1px solid #dfe3e8; border-radius:12px; padding:12px 14px; margin:8px 0; color:#14181d; text-decoration:none; }
  .sc-rand strong { font-size:17px; }
  .sc-mic { font-size:13px; color:#5b6570; line-height:1.45; }
  .sc-chip { display:inline-block; padding:9px 13px; margin:4px 6px 4px 0; border-radius:999px; border:1px solid #c5cbd3; background:#fff; color:#14181d; text-decoration:none; font-size:15px; }
  .sc-chip.activ { background:#1f3a5f; color:#fff; border-color:#1f3a5f; }
  .sc-loc { display:inline-flex; align-items:center; gap:10px; padding:10px 12px; margin:4px 6px 4px 0; border-radius:10px; background:#e7f4ec; border:1px solid #9bd3ad; font-size:20px; font-weight:800; font-family:ui-monospace,Menlo,Consolas,monospace; }
  .sc-loc a { color:#b3261e; text-decoration:none; font-size:24px; line-height:1; padding:0 4px; }
  .sc-propus { display:block; box-sizing:border-box; width:100%; text-align:left; padding:12px 14px; margin:6px 0; border-radius:12px; border:2px dashed #1f7a4a; background:#f3faf5; color:#14181d; text-decoration:none; }
  .sc-propus b { font-size:20px; font-family:ui-monospace,Menlo,Consolas,monospace; }
  .sc-flash { padding:12px 14px; border-radius:10px; margin:10px 0; font-size:16px; font-weight:600; line-height:1.4; }
  .sc-flash.ok { background:#e7f4ec; border:1px solid #9bd3ad; color:#14532d; }
  .sc-flash.rau { background:#f8e5e3; border:1px solid #efc9c4; color:#8c1d18; }
  .sc-t { font-size:13px; text-transform:uppercase; letter-spacing:.05em; color:#5b6570; margin:18px 0 4px; font-weight:700; }
  .sc-dest { display:block; background:#fff; border:2px solid #dfe3e8; border-radius:12px; padding:12px 14px; margin:6px 0; font-size:18px; font-weight:700; }
  .sc-dest input { width:20px; height:20px; margin-right:10px; vertical-align:-3px; }
  .sc-dest:has(input:checked) { border-color:#b45309; background:#fff7ed; }
  .sc-f { display:block; margin:12px 0 4px; font-size:14px; color:#5b6570; }
  .sc-f input, .sc-f select { display:block; box-sizing:border-box; width:100%; margin-top:4px; font-size:18px; padding:11px; border:1px solid #c5cbd3; border-radius:10px; background:#fff; min-height:48px; }
  #sc-video-cutie { margin:8px 0; } #sc-video { width:100%; border-radius:10px; background:#000; }
  [hidden] { display:none !important; }
`;

// Câmpul de scanat: cititorul „tastează" codul și dă Enter, deci formularul
// pleacă singur. Tastatura de pe ecran se poate ascunde (alegerea rămâne pe
// terminalul ăla); unde browserul știe să citească coduri cu camera, apare
// și butonul ei — un telefon obișnuit face atunci treaba cititorului.
const SCRIPT = `
(function () {
  var camp = document.getElementById("sc-cod");
  var form = document.getElementById("sc-form");
  if (!camp || !form) return;
  var CHEIE = "ct-scaner-fara-tastatura", fara = false;
  try { fara = localStorage.getItem(CHEIE) === "1"; } catch (e) {}
  var bt = document.getElementById("sc-tast");
  function aplica() {
    camp.setAttribute("inputmode", fara ? "none" : "text");
    if (bt) bt.textContent = fara ? "Arată tastatura" : "Ascunde tastatura";
  }
  aplica();
  if (bt) bt.addEventListener("click", function () {
    fara = !fara;
    try { localStorage.setItem(CHEIE, fara ? "1" : "0"); } catch (e) {}
    aplica(); camp.blur(); camp.focus();
  });
  camp.focus();
  // Cititorul scrie în câmpul de scanat oriunde ar fi rămas focusul, cât timp
  // omul nu scrie în alt câmp.
  document.addEventListener("keydown", function (ev) {
    var t = ev.target, n = String((t && t.tagName) || "").toUpperCase();
    if (t === camp || n === "INPUT" || n === "TEXTAREA" || n === "SELECT" || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (ev.key && ev.key.length === 1) camp.focus();
  }, true);
  // Ce a scris omul în formularul de jos merge mai departe și la scanare.
  var duse = document.querySelectorAll("[data-tine]");
  form.addEventListener("submit", function () {
    for (var i = 0; i < duse.length; i++) {
      var h = form.querySelector('input[type="hidden"][name="' + duse[i].getAttribute("data-tine") + '"]');
      if (h) h.value = duse[i].value;
    }
  });
  // …și la apăsarea unui loc propus sau a unui „×": linkul pleacă cu ea.
  document.addEventListener("click", function (ev) {
    var a = ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!a || !duse.length || a.origin !== location.origin || a.pathname !== location.pathname) return;
    try {
      var u = new URL(a.href);
      for (var i = 0; i < duse.length; i++) u.searchParams.set(duse[i].getAttribute("data-tine"), duse[i].value);
      ev.preventDefault();
      location.href = u.toString();
    } catch (e) {}
  });
  var cam = document.getElementById("sc-camera");
  if (!cam || !("BarcodeDetector" in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
  if (typeof BarcodeDetector.getSupportedFormats === "function") {
    BarcodeDetector.getSupportedFormats().then(function (f) { if (f && f.indexOf("code_128") !== -1) cam.hidden = false; }).catch(function () {});
  } else cam.hidden = false;
  var cutie = document.getElementById("sc-video-cutie"), video = document.getElementById("sc-video"), flux = null, pornit = false;
  function opreste() { pornit = false; if (flux) flux.getTracks().forEach(function (t) { t.stop(); }); flux = null; cutie.hidden = true; }
  cam.addEventListener("click", function () {
    if (pornit) return opreste();
    var det;
    try { det = new BarcodeDetector({ formats: ["code_128", "code_39", "ean_13", "qr_code", "data_matrix"] }); } catch (e) { det = new BarcodeDetector(); }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then(function (s) { flux = s; video.srcObject = s; cutie.hidden = false; pornit = true; return video.play(); })
      .then(function () {
        (function pas() {
          if (!pornit) return;
          det.detect(video).then(function (coduri) {
            var cod = (coduri || []).map(function (x) { return x && x.rawValue; }).filter(Boolean)[0];
            if (cod) { opreste(); camp.value = cod; if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
            else setTimeout(pas, 150);
          }).catch(function () { setTimeout(pas, 400); });
        })();
      })
      .catch(function (e) { opreste(); alert("Camera nu pornește: " + ((e && e.message) || "fără acces la cameră")); });
  });
})();
`;

function pagina(ctx, { titlu, inapoi, corp }) {
  const qy = ctx.query || {};
  const flash =
    (qy.ok ? `<div class="sc-flash ok" role="status">${esc(String(qy.ok))}</div>` : "") +
    (qy.eroare ? `<div class="sc-flash rau" role="alert">${esc(String(qy.eroare))}</div>` : "");
  const html = `<!doctype html>
<html lang="ro">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(titlu)} · Scaner CT-Park</title>
<link rel="stylesheet" href="/style.css">
<style>${STIL}</style>
</head>
<body class="sc">
<header class="sc-sus">
  <a href="${esc(inapoi ? inapoi.href : CALE)}">‹ ${esc(inapoi ? inapoi.text : "Scaner")}</a>
  <strong>${esc(titlu)}</strong>
  <a href="/stocuri/ct-park" title="Înapoi în ERP, la harta depozitului">ERP</a>
</header>
<main class="sc-corp">
${flash}
${corp}
</main>
<script>${SCRIPT}</script>
${ctx.user ? require("../lib/anunturi").inPagina() + require("../lib/vorbe").script() : ""}
</body>
</html>`;
  send(ctx.res, 200, dateleInText(html));
}

// Câmpul de scanat, cu ce trebuie ținut minte între scanări în câmpuri ascunse.
function campScan(actiune, ascunse, eticheta) {
  return `
    <form id="sc-form" method="get" action="${esc(actiune)}" autocomplete="off">
      ${Object.entries(ascunse || {})
        .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(String(v == null ? "" : v))}">`)
        .join("")}
      <div class="sc-camp">
        <input id="sc-cod" name="cod" autofocus autocapitalize="characters" spellcheck="false" enterkeyhint="go" aria-label="${esc(eticheta)}" placeholder="${esc(eticheta)}">
        <button class="sc-btn" type="submit">OK</button>
      </div>
    </form>
    <div class="sc-unelte">
      <button class="sc-btn" type="button" id="sc-camera" hidden>Scanează cu camera</button>
      <button class="sc-btn" type="button" id="sc-tast">Ascunde tastatura</button>
    </div>
    <div id="sc-video-cutie" hidden><video id="sc-video" playsinline muted></video></div>`;
}

// Locurile alese (scanate sau din propuneri), fiecare cu „×" lui.
function locuriAlese(alese, adresaFara) {
  if (!alese.length) return "";
  return `<div>${alese.map((l) => `<span class="sc-loc">${esc(l.adresa)} <a href="${esc(adresaFara(Number(l.id)))}" aria-label="Scoate ${esc(l.adresa)}">×</a></span>`).join("")}</div>`;
}

// Un loc scanat, verificat pe loc: omul află acum, nu la „Efectuează", că
// locul nu există, e scos din uz sau are deja marfă.
async function locScanat(cod, paletId) {
  const l = await SC.locDupaAdresa(cod);
  if (!l) return { eroare: `Locul ${SC.curat(cod)} nu există pe hartă.` };
  if (!nr(l.rand_activ) || nr(l.blocat)) return { eroare: `Locul ${l.adresa} e scos din uz.` };
  if (l.ocupat_de && Number(l.ocupat_de) !== Number(paletId || 0)) return { eroare: `Pe ${l.adresa} stă deja alt palet. Alege alt loc.` };
  return { loc: l };
}

async function coduriPaleti(lista) {
  const curate = (lista || []).map((x) => Math.round(nr(x))).filter((x) => x > 0);
  if (!curate.length) return [];
  const r = await db
    .prepare(`SELECT id, cod FROM ct_paleti WHERE id IN (${curate.map(() => "?").join(",")}) ORDER BY id`)
    .all(...curate)
    .catch(() => []);
  return r.map((x) => x.cod);
}

// Ce se propune ca loc pentru o marfă: caracteristicile ei, din nomenclator.
async function tintaPropunere(produsId, categorie) {
  const p = nr(produsId)
    ? await db.prepare("SELECT id, categorie, cod_familie_id FROM produse WHERE id = ?").get(nr(produsId)).catch(() => null)
    : null;
  return { produs_id: nr(produsId) || null, cod_familie_id: p ? p.cod_familie_id : null, produs_categorie: p ? p.categorie : null, categorie: categorie || null };
}

function blocPropuneri(propuneri, adresaCu, aleseIds) {
  if (!propuneri.length) return `<p class="sc-mic">Nu mai e niciun loc liber potrivit. Scanează tu un loc.</p>`;
  const [prima, ...rest] = propuneri;
  const e = (pr) => pr.ids.join(",") === aleseIds.join(",");
  return `
    <a class="sc-propus" href="${esc(adresaCu(prima.ids))}">
      <span class="sc-mic">Loc propus${e(prima) ? " — ales" : ""}</span><br><b>${esc(prima.adresa)}</b><br><span class="sc-mic">${esc(prima.motiv)} · apasă ca să-l alegi</span>
    </a>
    ${rest.length ? `<div class="sc-mic" style="margin-top:6px">Alte locuri libere potrivite:</div><div>${rest.map((pr) => `<a class="sc-chip${e(pr) ? " activ" : ""}" href="${esc(adresaCu(pr.ids))}" title="${esc(pr.motiv)}">${esc(pr.adresa)}</a>`).join("")}</div>` : ""}`;
}

// „Aici să te lase și liber să alegi ceva, și după ce alegi verifică să și fie
// loc, altfel nu lasă să aleagă acel loc" (Vali, 15.12.2026). Lista are toată
// harta, pe rânduri; locul ocupat sau scos din uz se vede, dar nu se poate
// alege. Alegerea trece prin aceeași verificare ca scanarea (locScanat), iar
// la „Efectuează" locul se mai verifică o dată.
function blocAlegeLiber(locuri, actiune, ascunse, paletId) {
  if (!locuri.length) return "";
  const randuri = new Map();
  for (const l of locuri) {
    if (!randuri.has(l.rand)) randuri.set(l.rand, []);
    randuri.get(l.rand).push(l);
  }
  const libere = locuri.filter((l) => l.liber).length;
  const optiune = (l) => {
    const alMeu = l.ocupat_de && Number(l.ocupat_de) === Number(paletId || 0);
    const sePoate = l.liber || alMeu;
    return `<option value="${esc(l.adresa)}"${sePoate ? "" : " disabled"}>${esc(l.adresa)}${l.blocat ? " — scos din uz" : l.ocupat_de && !alMeu ? " — ocupat" : ""}</option>`;
  };
  return `
    <div class="sc-t">Alt loc, la alegere</div>
    <form method="get" action="${esc(actiune)}" data-alege-liber>
      ${Object.entries(ascunse || {})
        .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(String(v == null ? "" : v))}">`)
        .join("")}
      <div class="sc-camp">
        <select name="cod" required aria-label="Alege orice loc de pe hartă" style="flex:1;font-size:17px;padding:12px;border-radius:10px;border:1px solid #c5cbd3;background:#fff">
          <option value="">Alege orice loc (${libere} libere)</option>
          ${[...randuri].map(([r, ll]) => `<optgroup label="${esc(r)} — ${ll.filter((l) => l.liber).length} libere">${ll.map(optiune).join("")}</optgroup>`).join("")}
        </select>
        <button class="sc-btn" type="submit">Alege</button>
      </div>
      <div class="sc-mic">Locurile ocupate nu se pot alege. Locul se verifică din nou când apeși „Efectuează”.</div>
    </form>`;
}

// LIVRĂRILE (Vali, 19.12.2026): „livrări, după ce e apăsat, să deschidă alte butoane mari:
// producție–depozit, depozit–producție, depozit–fulfillment și invers, depozit–client, retur de la
// client, fulfillment–client și retur". Fiecare duce la scanarea fluxului care ține stocul:
// ieșirea din CT-Park cu destinația ei, intrarea cu sursa ei, sau paginile fulfillment-ului.
const RUTE_LIVRARI = [
  { cheie: "productie-depozit", text: "PRODUCȚIE → DEPOZIT", ce: "marfa gata din producție, de pus în depozit", clasa: "in" },
  { cheie: "depozit-productie", text: "DEPOZIT → PRODUCȚIE", ce: "materie de dat în fabricație" },
  { cheie: "depozit-fulfillment", text: "DEPOZIT → FULFILLMENT", ce: "marfă pentru comenzile Sameday", clasa: "ff" },
  { cheie: "fulfillment-depozit", text: "FULFILLMENT → DEPOZIT", ce: "marfă întoarsă din fulfillment", clasa: "in" },
  { cheie: "depozit-client", text: "DEPOZIT → CLIENT", ce: "livrare către client" },
  { cheie: "retur-client", text: "RETUR DE LA CLIENT", ce: "marfă întoarsă de client", clasa: "in" },
  { cheie: "fulfillment-client", text: "FULFILLMENT → CLIENT", ce: "scanezi AWB-urile Sameday care pleacă", href: `${CALE}/awb`, clasa: "ff" },
  { cheie: "retur-fulfillment", text: "RETUR (FULFILLMENT)", ce: "colete întoarse: scanezi AWB-ul", href: "/fulfillment/retururi", clasa: "ff" },
].map((r) => Object.assign({ href: `${CALE}/lista?ruta=${r.cheie}` }, r));
const TITLU_IESIRE = { productie: "Depozit → Producție", fulfillment: "Depozit → Fulfillment", comanda: "Depozit → Client", consum: "Consum intern" };

function register(router) {
  // ---- Acasă: trei butoane -----------------------------------------------------
  router.get(CALE, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const faraLoc = await SC.faraLoc("toate");
    const deAsezat = await SC.deAsezat("toate");
    const pregatite = await GP.pregatite().catch(() => []);
    const deTiparit = await SC.deTiparit(null, 36);
    const listeDeOperat = await SL.cateDeOperat();
    // Vali, 19.12.2026: „două butoane mari, livrări și recepții […] pe lângă livrări și recepții am și
    // buton mare de print". Rutele de sub „Livrări" sunt în RUTE_LIVRARI, mai jos.
    const corp = `
      <a class="sc-mare sc-iesire" href="${CALE}/livrari" data-buton-livrari>LIVRĂRI
        <small>${pregatite.length ? `${pregatite.length} ${pregatite.length === 1 ? "palet pregătit" : "paleți pregătiți"} pentru ieșire` : "între producție, depozit, fulfillment și client"}</small></a>
      <a class="sc-mare sc-intrare" href="${CALE}/receptii" data-buton-receptii>RECEPȚII
        <small>${faraLoc.length ? `${faraLoc.length} ${faraLoc.length === 1 ? "palet așteaptă" : "paleți așteaptă"} raftul` : "niciun palet nu așteaptă raftul"}${deAsezat.length ? ` · ${deAsezat.length} ${deAsezat.length === 1 ? "rând" : "rânduri"} de pus pe paleți` : ""}</small></a>
      <a class="sc-mare sc-print" href="${CALE}/print" data-buton-print>PRINT
        <small>${deTiparit.length ? `${deTiparit.length} de tipărit` : "AWB, etichete, aviz, factură"}</small></a>
      ${listeDeOperat ? `<p><a class="sc-btn" href="/stocuri/ct-park/liste-scaner" data-liste-de-operat>Liste de pe scaner de operat în stoc (${listeDeOperat})</a></p>` : ""}`;
    pagina(ctx, { titlu: "Scaner CT-Park", inapoi: { href: "/stocuri/ct-park", text: "Depozit" }, corp });
  });

  // ---- Livrări: de unde pleacă și unde ajunge marfa ---------------------------------
  router.get(`${CALE}/livrari`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const corp = `
      ${RUTE_LIVRARI.map((r) => `<a class="sc-ruta${r.clasa ? " " + r.clasa : ""}" href="${esc(r.href)}" data-ruta="${esc(r.cheie)}">${esc(r.text)}<small>${esc(r.ce)}</small></a>`).join("")}
      <p class="sc-mic">Alegi drumul mărfii, apoi scanezi: codul, cantitatea, următorul cod… și la sfârșit Finalizează. Scanerul face lista; stocul se mișcă apoi cu metodele de până acum.</p>`;
    pagina(ctx, { titlu: "Livrări", corp });
  });

  // ---- Lista de pe scaner: cod, cantitate, următorul cod… Finalizează -----------------
  // (lib/scan-liste.js) Lista NU mișcă stocul: e hârtia făcută cu scanerul. Stocul se mișcă apoi cu
  // metodele de până acum; legătura spre ele e pe fiecare pagină („direct în stoc").
  const cuRuta = (ruta, o) => `${CALE}/lista${q(Object.assign({ ruta }, o || {}))}`;
  router.get(`${CALE}/lista`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const ruta = String(qy.ruta || "");
    if (!SL.eRuta(ruta)) return redirect(ctx.res, `${CALE}/livrari`);
    const R = SL.RUTE[ruta];
    const l = await SL.deschisa(ctx.user, ruta);
    const randuri = l ? l.randuri : [];
    let formular = "";
    if (SC.curat(qy.cod)) {
      const g = await SL.gaseste(qy.cod);
      if (g.eroare) return redirect(ctx.res, cuRuta(ruta, { eroare: g.eroare }));
      formular = `
        <div class="sc-card" data-rand-nou="${esc(g.fel)}">
          <div class="sc-t" style="margin-top:0">${esc(g.denumire)}</div>
          <div class="sc-mic"><code>${esc(g.cod)}</code>${g.palet_cod && g.palet_cod !== g.cod.toUpperCase() ? " · palet " + esc(g.palet_cod) : ""}${g.unde ? " · pe " + esc(g.unde) : ""}${g.lot ? " · lot " + esc(g.lot) : ""}${g.propus ? " · pe palet " + esc(cant(g.propus, g.um)) : ""}${g.iesit ? " · <strong>paletul apare ieșit din depozit</strong>" : ""}${g.necunoscut ? " · <strong>codul nu e în ERP; rândul se trece oricum, însemnat</strong>" : ""}</div>
          <form method="post" action="${CALE}/lista/rand" autocomplete="off">
            <input type="hidden" name="ruta" value="${esc(ruta)}"><input type="hidden" name="cod" value="${esc(g.cod)}">
            <div class="sc-camp" style="margin-top:10px">
              <input name="cant" inputmode="decimal" autofocus required aria-label="Cantitatea" placeholder="Cantitatea${g.um ? " (" + esc(g.um) + ")" : ""}" value="${esc(String(qy.cant || (g.propus ? String(g.propus).replace(".", ",") : "")))}" data-cantitate-rand>
              <button class="sc-btn" type="submit" data-adauga-rand>Adaugă</button>
            </div>
          </form>
          <p style="margin:8px 0 0"><a class="sc-btn" href="${cuRuta(ruta)}">Renunță la codul ăsta</a></p>
        </div>`;
    }
    const corp = `
      ${formular || campScan(`${CALE}/lista`, { ruta }, "Scanează codul (palet, loc sau produs)")}
      <div class="sc-t">Lista ${l ? "#" + l.id : "nouă"} — ${randuri.length} ${randuri.length === 1 ? "rând" : "rânduri"}</div>
      ${
        randuri.length
          ? randuri
              .slice()
              .reverse()
              .map(
                (r) => `<div class="sc-rand" data-rand="${r.id}"><strong>${esc(cant(r.cantitate, r.um))}</strong> · ${esc(r.denumire || "")}<br>
                  <span class="sc-mic"><code>${esc(r.cod)}</code>${r.unde ? " · " + esc(r.unde) : ""}${r.lot ? " · lot " + esc(r.lot) : ""}</span>
                  <form method="post" action="${CALE}/lista/rand/${r.id}/scoate" style="display:inline;margin-left:6px"><input type="hidden" name="ruta" value="${esc(ruta)}"><button class="sc-btn" type="submit" style="padding:4px 10px;font-size:12px">scoate</button></form></div>`
              )
              .join("")
          : `<p class="sc-mic">Încă nimic scanat. Fiecare cod scanat cere cantitatea și devine un rând.</p>`
      }
      ${
        l && randuri.length && !formular
          ? `<form method="post" action="${CALE}/lista/${l.id}/finalizeaza" onsubmit="return confirm('Finalizezi lista cu ${randuri.length} ${randuri.length === 1 ? "rând" : "rânduri"}?')">
               <button class="sc-mare ${R.fel === "receptie" ? "sc-intrare" : "sc-iesire"}" type="submit" data-finalizeaza style="border:0;cursor:pointer">FINALIZEAZĂ<small>${randuri.length} ${randuri.length === 1 ? "rând" : "rânduri"} · poți și să mai scanezi</small></button>
             </form>`
          : ""
      }
      <p class="sc-mic">Lista nu mișcă stocul: o pregătești aici, iar ieșirea sau intrarea se face cu metoda de până acum.
        <a href="${esc(R.clasic)}" data-metoda-clasica>Mișcă direct în stoc (metoda de până acum) →</a></p>`;
    pagina(ctx, { titlu: R.text, inapoi: { href: `${CALE}/${R.fel === "receptie" ? "receptii" : "livrari"}`, text: R.fel === "receptie" ? "Recepții" : "Livrări" }, corp });
  });
  router.post(`${CALE}/lista/rand`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const b = ctx.body || {};
    const ruta = String(b.ruta || "");
    const r = await SL.adauga(ctx.user, ruta, { cod: b.cod, cant: b.cant });
    if (r.eroare) return redirect(ctx.res, SL.eRuta(ruta) ? cuRuta(ruta, { cod: r.gasit ? r.gasit.cod : "", cant: String(b.cant || ""), eroare: r.eroare }) : `${CALE}/livrari`);
    redirect(ctx.res, cuRuta(ruta, { ok: `Adăugat: ${cant(r.cantitate, r.rand.um)} ${r.rand.denumire}. Scanează următorul sau finalizează.` }));
  });
  router.post(`${CALE}/lista/rand/:id/scoate`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const ruta = String((ctx.body || {}).ruta || "");
    const r = await SL.scoateRand(ctx.user, ctx.params.id);
    redirect(ctx.res, SL.eRuta(ruta) ? cuRuta(ruta, r.eroare ? { eroare: r.eroare } : { ok: "Rândul a fost scos." }) : `${CALE}/livrari`);
  });
  router.post(`${CALE}/lista/:id/finalizeaza`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const r = await SL.finalizeaza(ctx.user, ctx.params.id, (ctx.body || {}).observatii);
    if (r.eroare) return redirect(ctx.res, `${CALE}/livrari${q({ eroare: r.eroare })}`);
    await SC.laTipar("a4", `Lista de pe scaner #${r.lista.id} — ${r.lista.ruta_text}`, `/stocuri/ct-park/liste-scaner/${r.lista.id}`, ctx.user);
    redirect(ctx.res, `${CALE}/lista/${r.lista.id}${q({ ok: `Lista #${r.lista.id} e finalizată: ${r.lista.randuri.length} ${r.lista.randuri.length === 1 ? "rând" : "rânduri"}.` })}`);
  });
  router.get(`${CALE}/lista/:id`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const l = await SL.lista(ctx.params.id);
    if (!l) return redirect(ctx.res, `${CALE}/livrari${q({ eroare: "Lista nu există." })}`);
    const R = SL.RUTE[l.ruta] || { fel: l.fel, text: l.ruta, clasic: `${CALE}` };
    const corp = `
      <div class="sc-card">
        <strong>${esc(R.text)}</strong> · ${l.randuri.length} ${l.randuri.length === 1 ? "rând" : "rânduri"} · ${l.stare === "deschisa" ? "deschisă" : l.stare === "operata" ? "operată în stoc" : "finalizată, de operat în stoc"}
        <p style="margin:8px 0 0"><a class="sc-btn" href="/stocuri/ct-park/liste-scaner/${l.id}" data-lista-print>Tipărește lista</a></p>
      </div>
      ${l.randuri.map((r) => `<div class="sc-rand"><strong>${esc(cant(r.cantitate, r.um))}</strong> · ${esc(r.denumire || "")}<br><span class="sc-mic"><code>${esc(r.cod)}</code>${r.unde ? " · " + esc(r.unde) : ""}</span></div>`).join("")}
      <a class="sc-mare ${R.fel === "receptie" ? "sc-intrare" : "sc-iesire"}" href="${cuRuta(l.ruta)}" data-lista-noua>LISTĂ NOUĂ<small>${esc(R.text)}</small></a>
      <p><a class="sc-btn" href="${CALE}">Acasă</a> <a class="sc-btn" href="${esc(R.clasic)}">Mișcă în stoc acum</a></p>`;
    pagina(ctx, { titlu: `Lista #${l.id}`, inapoi: { href: `${CALE}/${R.fel === "receptie" ? "receptii" : "livrari"}`, text: R.fel === "receptie" ? "Recepții" : "Livrări" }, corp });
  });

  // Listele, în ERP: ce a pregătit scanerul și ce mai e de operat în stoc.
  router.get("/stocuri/ct-park/liste-scaner", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const liste = await SL.toate({ limita: 150 });
    const dataRo = (d) => (d ? String(d).slice(0, 10).split("-").reverse().join(".") + " " + String(d).slice(11, 16) : "—");
    const STARE = { deschisa: '<span class="badge gri">deschisă pe scaner</span>', finalizata: '<span class="badge galben">de operat în stoc</span>', operata: '<span class="badge verde">operată</span>' };
    const body = `
      ${qy.ok ? `<div class="flash" role="status">${esc(String(qy.ok))}</div>` : ""}
      ${qy.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(qy.eroare))}</div>` : ""}
      <p class="explic">Listele făcute cu scanerul (Livrări și Recepții): ce marfă și câtă, pe ce drum. O listă nu mișcă stocul; ieșirea, intrarea sau recepția se fac cu metodele de până acum, apoi lista se bifează „operată”.</p>
      ${
        liste.length
          ? table(
              ["Lista", "Drumul mărfii", "Rânduri", "Făcută de", "Finalizată (UTC)", "Stare", ""],
              liste.map((l) => [
                `<a href="/stocuri/ct-park/liste-scaner/${l.id}" data-lista="${l.id}">#${l.id}</a>`,
                esc((SL.RUTE[l.ruta] || {}).text || l.ruta),
                String(l.nr_randuri),
                esc(l.creat_de_nume || "—"),
                esc(dataRo(l.finalizat_la)),
                (STARE[l.stare] || esc(l.stare)) + (l.operata_de ? ` <span style="font-size:12px;color:var(--text-muted)">${esc(l.operata_de)}</span>` : ""),
                `<a class="btn small secondary" href="/stocuri/ct-park/liste-scaner/${l.id}">Deschide</a>`,
              ])
            )
          : `<p style="color:var(--text-muted)">Nicio listă încă. Se fac din scaner, la Livrări sau Recepții.</p>`
      }`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Liste de pe scaner", active: "/stocuri/ct-park", body }));
  });
  router.get("/stocuri/ct-park/liste-scaner/:id", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const l = await SL.lista(ctx.params.id);
    if (!l) return redirect(ctx.res, "/stocuri/ct-park/liste-scaner?eroare=" + encodeURIComponent("Lista nu există."));
    const R = SL.RUTE[l.ruta] || { text: l.ruta, clasic: CALE };
    const qy = ctx.query || {};
    const body = `
      <style>@media print { .nu-tipar, header.topbar, .footer, .subnav, nav { display:none !important; } }</style>
      ${qy.ok ? `<div class="flash nu-tipar" role="status">${esc(String(qy.ok))}</div>` : ""}
      ${qy.eroare ? `<div class="flash flash-rosu nu-tipar" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(qy.eroare))}</div>` : ""}
      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Drumul mărfii</div><strong>${esc(R.text)}</strong></div>
          <div><div class="k">Făcută de</div>${esc(l.creat_de_nume || "—")}</div>
          <div><div class="k">Începută (UTC)</div>${esc(String(l.creat_la || "").slice(0, 16))}</div>
          <div><div class="k">Finalizată (UTC)</div>${esc(String(l.finalizat_la || "—").slice(0, 16))}</div>
          <div><div class="k">Stare</div>${l.stare === "deschisa" ? "deschisă pe scaner" : l.stare === "operata" ? `operată în stoc de ${esc(l.operata_de || "?")}, ${esc(String(l.operata_la || "").slice(0, 16))}` : "de operat în stoc"}</div>
        </div>
      </div>
      ${table(
        ["#", "Cod scanat", "Marfă", "Cantitate", "Loc / lot", "Scanat (UTC)"],
        l.randuri.map((r, i) => [
          String(i + 1),
          `<code>${esc(r.cod)}</code>`,
          (r.produs_id ? `<a href="/produse/${r.produs_id}">${esc(r.denumire || "")}</a>` : esc(r.denumire || "")) + (r.palet_id ? ` <a class="nu-tipar" style="font-size:12px" href="/stocuri/ct-park/palet/${r.palet_id}">paletul</a>` : ""),
          `<strong>${esc(cant(r.cantitate, r.um))}</strong>`,
          esc([r.unde, r.lot ? "lot " + r.lot : ""].filter(Boolean).join(" · ") || "—"),
          esc(String(r.scanat_la || "").slice(11, 16)),
        ])
      )}
      <div class="toolbar nu-tipar" style="margin-top:12px">
        <button class="btn" type="button" onclick="window.print()">Tipărește</button>
        <a class="btn secondary" href="${esc(R.clasic)}">Mișcă în stoc (scaner)</a>
        ${l.stare === "finalizata" ? `<form method="post" action="/stocuri/ct-park/liste-scaner/${l.id}/operata" class="inline-form" onsubmit="return confirm('Bifezi lista ca operată în stoc?')"><button class="btn secondary" type="submit" data-bifeaza-operata>Am operat-o în stoc</button></form>` : ""}
        <a class="btn secondary" href="/stocuri/ct-park/liste-scaner">Toate listele</a>
      </div>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Lista de pe scaner #${l.id}`, active: "/stocuri/ct-park", body }));
  });
  router.post("/stocuri/ct-park/liste-scaner/:id/operata", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const r = await SL.operata(ctx.user, ctx.params.id);
    redirect(ctx.res, `/stocuri/ct-park/liste-scaner/${parseInt(ctx.params.id, 10) || 0}?${r.ok ? "ok=" + encodeURIComponent("Lista e bifată ca operată în stoc.") : "eroare=" + encodeURIComponent(r.eroare)}`);
  });

  // ---- Fulfillment → client: AWB-urile scanate la plecare ---------------------------
  // (lib/ff-awb-scan.js) Fiecare cod scanat se leagă de expediția venită de la Sameday; pagina arată
  // în orice moment ce s-a făcut și ce nu din ziua de lucru.
  const poateAwb = (u) => poate(u) || (Boolean(u) && poateAccesa(u, "/fulfillment"));
  router.get(`${CALE}/awb`, async (ctx) => {
    if (!poateAwb(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const AW = require("../lib/ff-awb-scan");
    const qy = ctx.query || {};
    const cod = AW.curat(qy.cod);
    if (cod) {
      const r = await AW.scaneaza(cod, ctx.user);
      const zi = r.expeditie ? r.expeditie.zi : String(qy.zi || "");
      return redirect(ctx.res, `${CALE}/awb${q({ zi, lista: String(qy.lista || "") === "1" ? 1 : "", ok: r.ok && !r.repetat ? r.mesaj : "", eroare: r.eroare || (r.repetat ? r.mesaj : ""), ultim: r.expeditie ? r.expeditie.awb : "" })}`);
    }
    const z = await AW.ziua(qy.zi);
    const dataRo = (d) => String(d || "").slice(0, 10).split("-").reverse().join(".");
    const gata = z.expeditii.filter((e) => e.complet);
    const partiale = z.expeditii.filter((e) => !e.complet && e.facute > 0);
    const nefacute = z.expeditii.filter((e) => e.facute === 0);
    const colete = z.expeditii.reduce((t, e) => t + e.colete, 0);
    const coleteFacute = z.expeditii.reduce((t, e) => t + e.facute, 0);
    // Lista e scurtă din oficiu (Vali, 19.12.2026): ultimele scanate și numerele; toată lista, la cerere.
    const toataLista = String(qy.lista || "") === "1";
    const doarComenzi = z.expeditii.filter((e) => /^CMD-/.test(e.awb)).length;
    const nelegate = await AW.nelegate();
    // Teancul vine pe email după miezul nopții și poartă ziua comenzilor (cea dinainte): pe scaner se spune și când a venit,
    // ca „AWB-urile de sâmbătă" să fie găsite sub ziua de vineri (Vali, 21.12.2026).
    let venite = "";
    if (z.zi) {
      const maine = new Date(Date.parse(z.zi + "T12:00:00Z") + 86400000).toISOString().slice(0, 10);
      const t = await db
        .prepare("SELECT MAX(m.data) AS d, COUNT(DISTINCT a.drive_id) AS n FROM email_atasamente a JOIN email_mesaje m ON m.id = a.mesaj_id WHERE a.nume ILIKE 'awbs%.pdf' AND a.drive_id IS NOT NULL AND REPLACE(m.data, 'T', ' ') >= ? AND REPLACE(m.data, 'T', ' ') < ?")
        .get(z.zi + " 12:00", maine + " 12:00")
        .catch(() => null);
      if (t && t.d && Number(t.n)) {
        const ro = require("./fulfillment").ziOraRo(t.d);
        venite = `Comenzile din ${dataRo(z.zi)} — etichetele au venit pe email ${dataRo(ro.zi)} la ${ro.ora} (${Number(t.n)} ${Number(t.n) === 1 ? "teanc" : "teancuri"}).`;
      }
    }
    const ultimele = z.expeditii.filter((e) => e.ultima).sort((a, b) => String(b.ultima).localeCompare(String(a.ultima))).slice(0, 8);
    const rand = (e) => `
      <div class="sc-rand" data-awb="${esc(e.awb)}" data-facute="${e.facute}" data-colete="${e.colete}"${String(qy.ultim || "") === e.awb ? ' style="outline:3px solid #1f7a4a"' : ""}>
        <strong>${esc(e.client || "client nescris")}</strong>${e.oras ? " · " + esc(e.oras) : ""}
        ${e.complet ? '<span class="badge verde">făcut</span>' : e.facute ? `<span class="badge galben">${e.facute} din ${e.colete}</span>` : '<span class="badge rosu">nescanat</span>'}<br>
        <span class="sc-mic"><code>${esc(e.awb)}</code> · ${e.colete} ${e.colete === 1 ? "colet" : "colete"}${e.ultima ? " · scanat " + esc(String(e.ultima).slice(11, 16)) + " UTC" : ""}${e.stare === "livrata" ? " · livrată" : ""}</span>
        ${/^CMD-/.test(e.awb) ? "" : `<a class="sc-btn" style="padding:4px 10px;font-size:12px;margin-left:6px" href="${CALE}/awb/print${q({ awb: e.awb, zi: z.zi })}" data-awb-print="${esc(e.awb)}">tipărește AWB</a>`}
        ${e.facute ? `<form method="post" action="${CALE}/awb/scoate" style="display:inline;margin-left:6px" onsubmit="return confirm('Scoți scanările pentru ${esc(e.awb)}? Expediția redevine nefăcută.')"><input type="hidden" name="awb" value="${esc(e.awb)}"><input type="hidden" name="zi" value="${esc(z.zi)}"><button class="sc-btn" type="submit" style="padding:4px 10px;font-size:12px">scanat din greșeală</button></form>` : ""}
      </div>`;
    const corp = !z.zi
      ? `<p>Nu e importată nicio zi cu AWB-uri Sameday. Importul se face în ERP, la Rapoarte → Comenzi consumabile la zi.</p>`
      : `
      ${campScan(`${CALE}/awb`, toataLista ? { zi: z.zi, lista: 1 } : { zi: z.zi }, "Scanează AWB-ul de pe colet")}
      <div class="sc-card" data-awb-rezumat data-gata="${gata.length}" data-total="${z.expeditii.length}">
        <strong>Ziua ${esc(dataRo(z.zi))}:</strong> ${gata.length} din ${z.expeditii.length} expediții făcute · ${coleteFacute} din ${colete} colete scanate${partiale.length ? ` · ${partiale.length} începute` : ""}
        ${venite ? `<br><span class="sc-mic" data-awb-venite>${esc(venite)}</span>` : ""}
      </div>
      ${z.zile.length > 1 ? `<p class="sc-mic">Altă zi: ${z.zile.map((d) => (d === z.zi ? `<strong>${esc(dataRo(d))}</strong>` : `<a href="${CALE}/awb${q({ zi: d })}">${esc(dataRo(d))}</a>`)).join(" · ")}</p>` : ""}
      ${
        doarComenzi
          ? `<div class="sc-flash rau" data-awb-doar-comenzi>Ziua asta e importată doar din comenzile Sameday (${doarComenzi} din ${z.expeditii.length} fără AWB): etichetele AWB ale zilei n-au fost încă importate în „Comenzi consumabile la zi”. AWB-urile scanate se țin minte și se leagă singure de comenzi când se importă etichetele.</div>`
          : ""
      }
      ${
        nelegate.length
          ? `<div class="sc-t" data-awb-nelegate="${nelegate.length}">Scanate azi, încă nelegate de o comandă (${nelegate.length})</div>
             ${nelegate.slice(0, 8).map((n) => `<div class="sc-rand"><code>${esc(n.cod || n.awb)}</code> <span class="badge galben">nelegat</span><br><span class="sc-mic">scanat ${esc(String(n.scanat_la).slice(11, 16))} UTC${n.scanat_de_nume ? " · " + esc(n.scanat_de_nume) : ""} · <a href="${CALE}/awb/print${q({ awb: n.awb, zi: z.zi })}">tipărește AWB</a></span></div>`).join("")}
             ${nelegate.length > 8 ? `<p class="sc-mic">…și încă ${nelegate.length - 8}.</p>` : ""}`
          : ""
      }
      ${partiale.length ? `<div class="sc-t">Începute (${partiale.length})</div>${partiale.map(rand).join("")}` : ""}
      <div class="sc-t">Ultimele scanate</div>
      ${ultimele.map(rand).join("") || `<p class="sc-mic">Încă nimic scanat.</p>`}
      <div class="sc-t" data-awb-de-facut="${nefacute.length}">De făcut: ${nefacute.length} · făcute: ${gata.length}</div>
      ${
        toataLista
          ? `${nefacute.map(rand).join("") || `<p class="sc-mic">Toate expedițiile zilei sunt scanate.</p>`}
             <div class="sc-t">Făcute (${gata.length})</div>${gata.map(rand).join("")}
             <p><a class="sc-btn" href="${CALE}/awb${q({ zi: z.zi })}">Ascunde lista</a></p>`
          : `<p><a class="sc-btn" href="${CALE}/awb${q({ zi: z.zi, lista: 1 })}" data-awb-toata-lista>Arată toată lista (${z.expeditii.length})</a></p>`
      }
      <div class="sc-t">Tipărește din nou</div>
      <form method="get" action="${CALE}/awb/print" class="sc-camp" autocomplete="off" data-awb-print-form>
        <input type="hidden" name="zi" value="${esc(z.zi)}">
        <input name="awb" required aria-label="AWB de tipărit" placeholder="Un singur AWB: scrie-l sau scanează-l" autocapitalize="characters">
        <button class="sc-btn" type="submit">Tipărește</button>
      </form>
      <p><a class="sc-btn" href="/fulfillment/etichete" data-awb-retipareste>Toate etichetele zilei (teancurile Sameday)</a></p>
      <p class="sc-mic">Un singur AWB: ERP-ul îl caută în teancurile de la Sameday din Drive și îți arată doar eticheta lui, gata de tipărit.</p>`;
    pagina(ctx, { titlu: "Fulfillment → Client", inapoi: { href: `${CALE}/livrari`, text: "Livrări" }, corp });
  });
  // Teancurile de etichete (awbs*.pdf) sosite pe email în jurul zilei: în ele se caută un AWB anume.
  // Teancul vine pe email în ziua de raport (eticheta poartă data zilei următoare): întâi ziua, apoi vecinele.
  async function teancuriAwb(zi) {
    const z = /^\d{4}-\d{2}-\d{2}$/.test(String(zi || "")) ? String(zi) : new Date().toISOString().slice(0, 10);
    const plus = (n) => new Date(new Date(z + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
    const r = await db
      .prepare(
        `SELECT a.id, a.nume, a.drive_id, SUBSTR(m.data, 1, 10) AS zi
           FROM email_atasamente a JOIN email_mesaje m ON m.id = a.mesaj_id
          WHERE a.drive_id IS NOT NULL AND a.nume ILIKE 'awbs%.pdf' AND SUBSTR(m.data, 1, 10) BETWEEN ? AND ?
          ORDER BY CASE SUBSTR(m.data, 1, 10) WHEN ? THEN 0 WHEN ? THEN 1 WHEN ? THEN 2 ELSE 3 END, m.data, a.id DESC`
      )
      .all(plus(-1), plus(4), z, plus(1), plus(-1))
      .catch(() => []);
    const vazute = new Set();
    return r.filter((x) => (vazute.has(x.drive_id) ? false : vazute.add(x.drive_id))).slice(0, 30).map((x) => ({ id: Number(x.id), nume: x.nume, zi: x.zi }));
  }
  // Un singur AWB, din teancul lui (Vali, 19.12.2026: „să aduci din Drive un AWB […] să îl poți printa
  // doar pe el"). Serverul n-are cu ce despărți un PDF, deci pagina o face în browser: deschide
  // teancurile zilei, caută AWB-ul în textul fiecărei pagini și arată doar paginile lui, de tipărit.
  router.get(`${CALE}/awb/print`, async (ctx) => {
    if (!poateAwb(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const AW = require("../lib/ff-awb-scan");
    const qy = ctx.query || {};
    const cod = AW.curat(qy.awb);
    if (!cod) return redirect(ctx.res, `${CALE}/awb${q({ zi: String(qy.zi || ""), eroare: "Scrie sau scanează AWB-ul de tipărit." })}`);
    const e = await AW.expeditia(cod);
    const awb = e ? String(e.awb).toUpperCase() : cod;
    const zi = e ? e.zi : String(qy.zi || "");
    const teancuri = await teancuriAwb(zi);
    const corp = `
      <style>
        #awb-pagini canvas { display:block; width:100%; max-width:420px; margin:10px auto; border:1px solid #c5cbd3; background:#fff; }
        @media print { body.sc > *:not(main), .sc-corp > *:not(#awb-pagini) { display:none !important; } .sc-corp { padding:0 !important; }
          #awb-pagini canvas { border:0; margin:0; max-width:none; width:100%; page-break-after:always; } @page { margin:0; } }
      </style>
      <div class="sc-card" data-awb-de-tiparit="${esc(awb)}">
        <strong>AWB ${esc(awb)}</strong>${e ? ` · ${esc(e.client || "")}${e.oras ? " (" + esc(e.oras) + ")" : ""} · ${e.colete} ${e.colete === 1 ? "colet" : "colete"}` : " · nu e printre expedițiile importate; îl caut oricum în teancuri"}
        <div class="sc-mic" id="awb-stare">${teancuri.length ? `Caut în ${teancuri.length} ${teancuri.length === 1 ? "teanc" : "teancuri"} de etichete…` : "Nu e niciun teanc de etichete Sameday în Drive în jurul zilei ăsteia."}</div>
      </div>
      <button class="sc-mare sc-print" type="button" id="awb-tipareste" hidden style="border:0;cursor:pointer" onclick="window.print()">TIPĂREȘTE<small>doar eticheta AWB-ului ăsta</small></button>
      <div id="awb-pagini"></div>
      <p><a class="sc-btn" href="${CALE}/awb${q({ zi })}">Înapoi la AWB-uri</a> <a class="sc-btn" href="/fulfillment/etichete">Toate teancurile</a></p>
      <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
      <script>
      (function () {
        var AWB = ${JSON.stringify(awb)}, TEANCURI = ${JSON.stringify(teancuri)};
        var stare = document.getElementById("awb-stare"), loc = document.getElementById("awb-pagini"), buton = document.getElementById("awb-tipareste");
        var curat = function (t) { return String(t || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase(); };
        function spune(t) { stare.textContent = t; }
        if (!TEANCURI.length) return;
        if (!window.pdfjsLib) { spune("Nu s-a putut încărca cititorul de PDF (fără internet?). Deschide „Toate teancurile” și alege pagina de mână."); return; }
        pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        var gasite = 0;
        function unTeanc(i) {
          if (i >= TEANCURI.length || gasite) return Promise.resolve();
          var t = TEANCURI[i];
          spune("Caut în teancul " + (i + 1) + " din " + TEANCURI.length + " (" + t.zi + ")…");
          return pdfjsLib.getDocument({ url: "/fulfillment/etichete/" + t.id + "/pdf", withCredentials: true }).promise.then(function (pdf) {
            var p = Promise.resolve();
            for (var n = 1; n <= pdf.numPages; n++) (function (n) {
              p = p.then(function () { return pdf.getPage(n); }).then(function (pg) {
                return pg.getTextContent().then(function (tc) {
                  var text = curat(tc.items.map(function (x) { return x.str; }).join(""));
                  if (text.indexOf(AWB) < 0) return;
                  gasite++;
                  var vp = pg.getViewport({ scale: 3 });
                  var c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height; c.setAttribute("data-awb-pagina", t.id + ":" + n);
                  loc.appendChild(c);
                  return pg.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
                });
              });
            })(n);
            return p;
          }).catch(function (e) { console.log("teanc " + t.id + ": " + (e && e.message)); }).then(function () { return unTeanc(i + 1); });
        }
        unTeanc(0).then(function () {
          if (gasite) { spune(gasite + (gasite === 1 ? " etichetă găsită" : " etichete găsite (câte una pe colet)") + ". Apasă Tipărește și alege imprimanta."); buton.hidden = false; document.body.setAttribute("data-awb-gasite", String(gasite)); }
          else { spune("N-am găsit AWB-ul în teancurile din jurul zilei. Poate eticheta n-a sosit încă pe email sau e într-un teanc mai vechi: vezi „Toate teancurile”."); document.body.setAttribute("data-awb-gasite", "0"); }
        });
      })();
      </script>`;
    pagina(ctx, { titlu: "Tipărește AWB", inapoi: { href: `${CALE}/awb${q({ zi })}`, text: "AWB-uri" }, corp });
  });

  router.post(`${CALE}/awb/scoate`, async (ctx) => {
    if (!poateAwb(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const b = ctx.body || {};
    await require("../lib/ff-awb-scan").scoate(String(b.awb || ""), ctx.user);
    redirect(ctx.res, `${CALE}/awb${q({ zi: String(b.zi || ""), ok: `Scanările pentru ${String(b.awb || "")} au fost scoase.` })}`);
  });

  // ---- Recepții: ce intră în depozit ------------------------------------------------
  router.get(`${CALE}/receptii`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const pe = async (sursa) => ({ paleti: (await SC.faraLoc(sursa)).length, randuri: (await SC.deAsezat(sursa)).length });
    const [f, p, r] = [await pe("furnizor"), await pe("productie"), await pe("retur")];
    const cate = (x) => (x.paleti || x.randuri ? `${x.paleti} ${x.paleti === 1 ? "palet" : "paleți"} de pus pe raft${x.randuri ? ` · ${x.randuri} ${x.randuri === 1 ? "rând" : "rânduri"} fără paleți` : ""}` : "nimic de pus pe raft acum");
    const corp = `
      <a class="sc-ruta in" href="${CALE}/lista?ruta=receptie-furnizor" data-receptie="furnizor">DE LA FURNIZOR<small>${esc(cate(f))}</small></a>
      <a class="sc-ruta in" href="${CALE}/lista?ruta=receptie-productie" data-receptie="productie">DIN PRODUCȚIE<small>${esc(cate(p))}</small></a>
      <a class="sc-ruta in" href="${CALE}/lista?ruta=receptie-retur" data-receptie="retur">RETURURI<small>${esc(cate(r))}</small></a>
      <a class="sc-ruta in" href="${CALE}/intrare" data-receptie="toate" style="background:#475467">PUNE PE RAFT<small>metoda de până acum: paletul scanat primește locul</small></a>
      <p class="sc-mic">Scanezi codul, scrii cantitatea, scanezi următorul… și la sfârșit Finalizează. Lista ajunge la Depozit; stocul se mișcă apoi cu metodele de până acum.</p>`;
    pagina(ctx, { titlu: "Recepții", corp });
  });

  // ---- Print: tot ce se poate tipări ------------------------------------------------
  // Imprimanta se alege în fereastra de tipărire a aparatului: ERP-ul e pe internet și nu vede
  // imprimantele din depozit. Fiecare document se deschide gata de tipărit.
  router.get(`${CALE}/print`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const cod = SC.curat(qy.cod);
    if (cod) {
      // Un palet scanat: eticheta lui, din nou.
      const x = await SC.paletiPentruIesire(cod).catch(() => null);
      const pl = x && (x.paleti || []).filter(Boolean);
      if (pl && pl.length) return redirect(ctx.res, `/stocuri/ct-park/etichete?paleti=${pl.map((p) => p.id).slice(0, 40).join(",")}`);
      return redirect(ctx.res, `${CALE}/print${q({ eroare: `Nu găsesc niciun palet cu codul ${cod}.` })}`);
    }
    const deTiparit = await SC.deTiparit(null, 36);
    const avize = await db
      .prepare("SELECT id, serie, numar, data, client_nume, sursa FROM avize WHERE COALESCE(anulat, 0) = 0 ORDER BY id DESC LIMIT 12")
      .all()
      .catch(() => []);
    const vedeFacturi = poateAccesa(ctx.user, "/facturi");
    const facturi = vedeFacturi
      ? await db
          .prepare(
            `SELECT f.id, f.serie, f.numar, SUBSTR(f.data_emiterii, 1, 10) AS data, p.nume AS client
               FROM facturi f JOIN parteneri p ON p.id = f.partener_id
              WHERE f.activ = 1 AND f.directie = 'vanzare' AND f.status NOT IN ('ciorna', 'anulata') ORDER BY f.id DESC LIMIT 12`
          )
          .all()
          .catch(() => [])
      : [];
    const vedeFulfillment = poateAccesa(ctx.user, "/fulfillment");
    const dataRo = (d) => String(d || "").slice(0, 10).split("-").reverse().join(".");
    const corp = `
      <a class="sc-ruta" style="background:#1f4e8c" href="${TIPAR}" data-print="coada">DE TIPĂRIT ACUM<small>${deTiparit.length ? `${deTiparit.length} ${deTiparit.length === 1 ? "document așteaptă" : "documente așteaptă"}: etichete, avize, comenzi` : "nimic nu așteaptă; aici vin singure hârtiile după fiecare scanare"}</small></a>
      ${vedeFulfillment ? `<a class="sc-ruta ff" href="/fulfillment/etichete" data-print="awb">AWB-URI SAMEDAY<small>teancurile de etichete AWB, pe zile; le poți scoate din nou</small></a>` : ""}
      <a class="sc-ruta" style="background:#475467" href="/stocuri/ct-park/liste-scaner" data-print="liste">LISTELE DE PE SCANER<small>livrări și recepții finalizate; se deschid gata de tipărit</small></a>
      <div class="sc-t">Eticheta unui palet, din nou</div>
      ${campScan(`${CALE}/print`, {}, "Scanează paletul sau locul")}
      <div class="sc-t">Avize (ultimele ${avize.length})</div>
      ${avize.length ? avize.map((a) => `<a class="sc-rand" href="/stocuri/ct-park/aviz/${a.id}" data-print-aviz="${a.id}"><strong>${esc(a.serie || "")} ${esc(String(a.numar || "#" + a.id))}</strong> · ${esc(dataRo(a.data))}<br><span class="sc-mic">${esc(a.client_nume || "")}</span></a>`).join("") : `<p class="sc-mic">Niciun aviz încă.</p>`}
      ${
        vedeFacturi
          ? `<div class="sc-t">Facturi (ultimele ${facturi.length})</div>
             ${facturi.length ? facturi.map((f) => `<a class="sc-rand" href="/facturi/${f.id}/tipar" data-print-factura="${f.id}"><strong>${esc(f.serie || "")} ${esc(String(f.numar || "#" + f.id))}</strong> · ${esc(dataRo(f.data))}<br><span class="sc-mic">${esc(f.client || "")}</span></a>`).join("") : `<p class="sc-mic">Nicio factură încă.</p>`}`
          : ""
      }
      <div class="sc-t">Altele</div>
      <p>
        <a class="sc-btn" href="/stocuri/ct-park/locuri/etichete">Etichete pentru rafturi</a>
        ${poateAccesa(ctx.user, "/productie/etichete") ? `<a class="sc-btn" href="/productie/etichete">Etichete de produs</a>` : ""}
      </p>
      <p class="sc-mic">Documentul se deschide gata de tipărit; imprimanta o alegi în fereastra de tipărire a aparatului. Calculatorul de lângă imprimantă, cu „De tipărit” deschis și bifa „Printează singur”, le scoate fără să apeși nimic.</p>`;
    pagina(ctx, { titlu: "Print", corp });
  });

  // Un loc scanat din afara scanerului (de oriunde din ERP): cu marfă pe el,
  // duce la paletul lui; liber, îl ține ales pentru următoarea intrare.
  router.get(`${CALE}/loc`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const l = await SC.locDupaAdresa((ctx.query || {}).cod);
    if (!l) return redirect(ctx.res, `${CALE}${q({ eroare: `Locul ${SC.curat((ctx.query || {}).cod)} nu există pe hartă.` })}`);
    if (l.ocupat_de) return redirect(ctx.res, `${CALE}/iesire/palet/${l.ocupat_de}`);
    return redirect(ctx.res, `${CALE}/intrare${q({ cod: l.adresa })}`);
  });

  // ---- Intrare: ce e de pus pe raft ----------------------------------------------
  router.get(`${CALE}/intrare`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const sursa = eSursa(qy.sursa);
    let loc = ids(qy.loc);
    const tine = () => ({ sursa: sursa === "toate" ? "" : sursa, loc: loc.join(",") });
    const aici = (extra) => `${CALE}/intrare${q(Object.assign(tine(), extra))}`;
    const cod = SC.curat(qy.cod);
    let gasite = null;
    if (cod) {
      if (SC.ePalet(cod)) {
        const p = await SC.paletDupaCod(cod);
        if (!p) return redirect(ctx.res, aici({ eroare: `Paletul ${cod} nu există în CT-Park.` }));
        if (p.data_iesire) return redirect(ctx.res, aici({ eroare: `Paletul ${cod} a ieșit din depozit pe ${String(p.data_iesire).slice(0, 10)}.` }));
        return redirect(ctx.res, `${CALE}/intrare/palet/${p.id}${q(tine())}`);
      }
      if (SC.eLoc(cod)) {
        const x = await locScanat(cod, 0);
        if (x.eroare) return redirect(ctx.res, aici({ eroare: x.eroare }));
        loc = [...new Set(loc.concat(Number(x.loc.id)))].slice(-3);
        return redirect(ctx.res, aici({ ok: `Loc ales: ${x.loc.adresa}. Acum scanează paletul sau marfa.` }));
      }
      const { forme } = SCAN.interpreteaza(cod);
      const randuri = (await SC.deAsezat("toate")).filter((r) => SC.potrivesteRand(r, cod, forme));
      const paleti = (await SC.faraLoc("toate")).filter((p) => SC.potrivestePalet(p, cod, forme));
      if (!randuri.length && !paleti.length) return redirect(ctx.res, aici({ eroare: `Nu e nimic de pus pe raft cu codul ${cod}.` }));
      if (paleti.length === 1 && !randuri.length) return redirect(ctx.res, `${CALE}/intrare/palet/${paleti[0].id}${q(tine())}`);
      if (randuri.length === 1 && !paleti.length) return redirect(ctx.res, `${CALE}/intrare/rand/${randuri[0].cheie}${q(tine())}`);
      gasite = { randuri, paleti };
    }

    const paleti = gasite ? gasite.paleti : await SC.faraLoc(sursa);
    const randuri = gasite ? gasite.randuri : await SC.deAsezat(sursa);
    const alese = loc.length ? await SC.locuriDupaId(loc) : [];
    const randPalet = (p) => `
      <a class="sc-rand" href="${CALE}/intrare/palet/${p.id}${q(tine())}">
        <strong>${esc(p.cod)}</strong> · ${esc(p.denumire)}<br>
        <span class="sc-mic">${esc(cant(p.cantitate, p.um))}${p.lot ? " · lot " + esc(p.lot) : ""} · ${esc(sursaText(p.sursa))}${p.receptie_numar ? " · recepția " + esc(p.receptie_numar) : ""}</span>
      </a>`;
    const randMarfa = (r) => `
      <a class="sc-rand" href="${CALE}/intrare/rand/${esc(r.cheie)}${q(tine())}">
        <strong>${esc(r.denumire)}</strong>${r.cod ? ` <span class="sc-mic">${esc(r.cod)}</span>` : ""}<br>
        <span class="sc-mic">de pus <strong>${esc(cant(r.ramas, r.um))}</strong> · ${esc(sursaText(r.sursa))}${r.detaliu ? " · " + esc(r.detaliu) : ""}</span>
      </a>`;
    const corp = `
      <div class="sc-t">De unde vine marfa</div>
      <div>${SC.SURSE.map(([k, t]) => `<a class="sc-chip${k === sursa ? " activ" : ""}" href="${CALE}/intrare${q({ sursa: k === "toate" ? "" : k, loc: loc.join(",") })}">${esc(t)}</a>`).join("")}</div>
      ${campScan(`${CALE}/intrare`, tine(), "Scanează paletul sau marfa")}
      ${alese.length ? `<div class="sc-t">Loc ales</div>${locuriAlese(alese, (id) => `${CALE}/intrare${q({ sursa: tine().sursa, loc: loc.filter((x) => x !== id).join(",") })}`)}` : ""}
      ${gasite ? `<div class="sc-flash ok">Cu codul ${esc(cod)} sunt mai multe. Alege.</div>` : ""}
      <div class="sc-t">Paleți cu etichetă, care așteaptă raftul (${paleti.length})</div>
      ${paleti.length ? paleti.map(randPalet).join("") : `<p class="sc-mic">Niciunul.</p>`}
      <div class="sc-t">Marfă încă nepusă pe paleți (${randuri.length})</div>
      ${randuri.length ? randuri.map(randMarfa).join("") : `<p class="sc-mic">Nimic.</p>`}
      ${gasite ? `<p><a class="sc-btn" href="${esc(aici({}))}">Arată tot</a></p>` : ""}`;
    pagina(ctx, { titlu: "Intrare marfă", corp });
  });

  // ---- Intrare: paletul scanat → locul → Efectuează --------------------------------
  router.get(`${CALE}/intrare/palet/:id`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const sursa = eSursa(qy.sursa);
    const lista = (extra) => `${CALE}/intrare${q(Object.assign({ sursa: sursa === "toate" ? "" : sursa }, extra))}`;
    const p = await SC.palet(ctx.params.id);
    if (!p) return redirect(ctx.res, lista({ eroare: "Paletul nu există." }));
    if (p.data_iesire) return redirect(ctx.res, lista({ eroare: `Paletul ${p.cod} a ieșit din depozit pe ${String(p.data_iesire).slice(0, 10)}.` }));
    const mutare = p.locuri.length > 0;
    let loc = ids(qy.loc).slice(0, mutare ? p.locuri.length : 3);
    // Câte locuri ține: paletul de pe raft, câte ține acum; cel fără loc, câte
    // a spus omul (sau câte a scanat deja).
    const cate = mutare ? p.locuri.length : Math.min(3, Math.max(1, parseInt(qy.lat, 10) || 1, loc.length));
    const aici = (extra) => `${CALE}/intrare/palet/${p.id}${q(Object.assign({ sursa: sursa === "toate" ? "" : sursa, lat: mutare || cate === 1 ? "" : cate, loc: loc.join(",") }, extra))}`;
    const cod = SC.curat(qy.cod);
    if (cod) {
      if (SC.ePalet(cod)) return redirect(ctx.res, cod === String(p.cod).toUpperCase() ? aici({}) : lista({ cod }));
      if (!SC.eLoc(cod)) return redirect(ctx.res, aici({ eroare: `„${cod}” nu e eticheta unui loc. Scanează eticheta de pe raft (ex. R3-05-2-1).` }));
      const x = await locScanat(cod, p.id);
      if (x.eroare) return redirect(ctx.res, aici({ eroare: x.eroare }));
      const id = Number(x.loc.id);
      if (!loc.includes(id)) {
        // Un palet de un loc: ultimul scanat e cel ales. Unul lat le adună.
        if (cate === 1) loc = [id];
        else if (loc.length >= cate) return redirect(ctx.res, aici({ eroare: `Paletul ține ${cate} locuri și ai ales deja ${loc.length}. Scoate unul (×) dacă vrei altul.` }));
        else loc.push(id);
      }
      return redirect(ctx.res, aici({}));
    }
    const gasite = await SC.locuriDupaId(loc);
    const alese = loc.map((id) => gasite.find((l) => Number(l.id) === id)).filter(Boolean);
    const propuneri = await SC.propuneLocuri(
      { produs_id: p.produs_id, cod_familie_id: p.cod_familie_id, produs_categorie: p.produs_categorie, categorie: p.categorie },
      cate,
      6
    );
    const undeAcum = p.locuri.map((l) => l.adresa).join(" + ");
    const corp = `
      <div class="sc-card">
        <h2>${esc(p.cod)}</h2>
        <strong>${esc(p.denumire)}</strong><br>
        <span class="sc-mic">${esc(cant(p.cantitate, p.um))}${p.lot ? " · lot " + esc(p.lot) : ""} · ${esc(sursaText(p.sursa))}</span><br>
        ${mutare ? `<span class="sc-mic">Acum pe <strong>${esc(undeAcum)}</strong>. Alegi alt loc și paletul se <strong>mută</strong> acolo.</span>` : `<span class="sc-mic">Fără loc pe raft.</span>`}
      </div>
      ${campScan(`${CALE}/intrare/palet/${p.id}`, { sursa: sursa === "toate" ? "" : sursa, lat: mutare || cate === 1 ? "" : cate, loc: loc.join(",") }, "Scanează locul de pe raft")}
      ${alese.length ? `<div class="sc-t">${alese.length === 1 ? "Loc ales" : "Locuri alese"}</div>${locuriAlese(alese, (id) => aici({ loc: loc.filter((x) => x !== id).join(",") }))}` : ""}
      <form method="post" action="${CALE}/intrare/palet/${p.id}">
        <input type="hidden" name="locuri" value="${esc(loc.join(","))}">
        <input type="hidden" name="sursa" value="${esc(sursa)}">
        <input type="hidden" name="lat" value="${esc(String(cate))}">
        <button class="sc-ok" type="submit"${alese.length ? "" : " disabled"}>${alese.length ? `EFECTUEAZĂ — ${mutare ? "mută" : "pune"} pe ${esc(alese.map((l) => l.adresa).join(" + "))}` : "Scanează sau alege locul"}</button>
      </form>
      ${mutare ? "" : await blocContopire(p, sursa)}
      <div class="sc-t">${mutare ? "Unde încape" : "Unde îl pui"}</div>
      ${blocPropuneri(propuneri, (x) => aici({ loc: x.join(",") }), loc)}
      ${blocAlegeLiber(await SC.toateLocurile(), `${CALE}/intrare/palet/${p.id}`, { sursa: sursa === "toate" ? "" : sursa, lat: mutare || cate === 1 ? "" : cate, loc: loc.join(",") }, p.id)}
      ${
        mutare
          ? ""
          : `<div class="sc-t">Câte locuri ține paletul</div>
             <div>${[1, 2, 3].map((n) => `<a class="sc-chip${n === cate ? " activ" : ""}" href="${esc(aici({ lat: n === 1 ? "" : n, loc: "" }))}">${n} ${n === 1 ? "loc" : "locuri"}</a>`).join("")}</div>`
      }
      <p style="margin-top:16px"><a class="sc-btn" href="${CALE}/iesire/palet/${p.id}">Scoate paletul (ieșire)</a> <a class="sc-btn" href="/stocuri/ct-park/etichete?paleti=${p.id}">Eticheta</a></p>`;
    pagina(ctx, { titlu: mutare ? "Mută paletul" : "Pune pe raft", inapoi: { href: lista({}), text: "Intrare" }, corp });
  });

  router.post(`${CALE}/intrare/palet/:id`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const b = ctx.body || {};
    const sursa = eSursa(b.sursa);
    const tine = { sursa: sursa === "toate" ? "" : sursa };
    const loc = ids(b.locuri);
    const r = await SC.pune(ctx.user, ctx.params.id, loc);
    if (r.eroare) {
      return redirect(ctx.res, `${CALE}/intrare/palet/${parseInt(ctx.params.id, 10) || 0}${q(Object.assign({}, tine, { lat: nr(b.lat) > 1 ? nr(b.lat) : "", loc: loc.join(","), eroare: r.eroare }))}`);
    }
    // Un palet „pregătit pentru ieșire” pus pe raft se întoarce pe stoc: nu mai e
    // pregătit; când e cazul se scoate din nou, tot sau o parte (cerut de Vali, 16.12.2026).
    const pid = parseInt(ctx.params.id, 10) || 0;
    const plan = await db.prepare("SELECT iesire_plan FROM ct_paleti WHERE id = ?").get(pid).catch(() => null);
    if (plan && plan.iesire_plan) {
      await db.prepare("UPDATE ct_paleti SET iesire_plan = NULL, iesire_comanda_id = NULL, iesire_productie_id = NULL WHERE id = ?").run(pid);
      console.log(`[ct-scaner] ${r.palet.cod} pus pe raft de ${(ctx.user && ctx.user.nume) || "?"}: nu mai e pregătit pentru ieșire (era ${plan.iesire_plan})`);
    }
    const pePlan = plan && plan.iesire_plan ? " Nu mai e pregătit pentru ieșire: îl scoți din nou, tot sau o parte, când e cazul." : "";
    const mesaj = (r.mutare ? `${r.palet.cod} s-a mutat de pe ${r.de_la} pe ${r.unde}.` : `${r.palet.cod} e pe ${r.unde}. Scanează următorul palet.`) + pePlan;
    redirect(ctx.res, `${CALE}/intrare${q(Object.assign({}, tine, { ok: mesaj }))}`);
  });

  // Pune marfa paletului pe un palet din raft cu același produs (lib/ct-scaner.js contopeste).
  async function blocContopire(p, sursa) {
    const tinte = await SC.tintePentruContopire(p).catch(() => []);
    if (!tinte.length) return "";
    const sus = p.linii[0] || {};
    return `<div class="sc-t" data-contopire>Sau pune marfa pe un palet din raft cu același produs</div>
      <p class="sc-mic">Cele ${esc(cant(sus.cantitate, sus.um))} trec pe paletul ales; ${esc(p.cod)} iese din depozit (eticheta lui nu se mai folosește). Prețul face media.</p>
      ${tinte
        .map(
          (x) => `<form method="post" action="${CALE}/intrare/palet/${p.id}/pe-palet" style="margin:0 0 6px">
          <input type="hidden" name="tinta" value="${Number(x.id)}"><input type="hidden" name="sursa" value="${esc(sursa)}">
          <button class="sc-rand" type="submit" style="width:100%;text-align:left" onclick="return confirm('Pui ${esc(cant(sus.cantitate, sus.um))} de pe ${esc(p.cod)} pe ${esc(x.cod)}?')">
            <strong>${esc(x.cod)}</strong> · pe <strong>${esc(x.adrese || "")}</strong> · are ${esc(cant(x.cantitate, x.um))}${x.lot ? " · lot " + esc(x.lot) : ""}<br>
            <span class="sc-mic">după: ${esc(cant(nr(x.cantitate) + nr(sus.cantitate), x.um))} · intrat ${esc(String(x.data_intrare || "").slice(0, 10))}</span>
          </button></form>`
        )
        .join("")}`;
  }
  router.post(`${CALE}/intrare/palet/:id/pe-palet`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const b = ctx.body || {};
    const sursa = eSursa(b.sursa);
    const tine = { sursa: sursa === "toate" ? "" : sursa };
    const r = await SC.contopeste(ctx.user, ctx.params.id, b.tinta);
    if (r.eroare) return redirect(ctx.res, `${CALE}/intrare/palet/${parseInt(ctx.params.id, 10) || 0}${q(Object.assign({}, tine, { eroare: r.eroare }))}`);
    await SC.laTipar("etichete", `Eticheta paletului ${r.tinta.cod} (după ce s-a pus ${r.sursa.cod} pe el)`, `/stocuri/ct-park/etichete?paleti=${r.tinta.id}`, ctx.user).catch(() => null);
    redirect(ctx.res, `${CALE}/intrare${q(Object.assign({}, tine, { ok: `${cant(r.cantitate, r.um)} de pe ${r.sursa.cod} sunt acum pe ${r.tinta.cod}${r.unde ? " (" + r.unde + ")" : ""}: are ${cant(r.total, r.um)}. Eticheta nouă e la „De tipărit”.` }))}`);
  });

  // ---- Intrare: marfa fără palet → cantitate → loc → Efectuează -------------------
  router.get(`${CALE}/intrare/rand/:cheie`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const sursa = eSursa(qy.sursa);
    const lista = (extra) => `${CALE}/intrare${q(Object.assign({ sursa: sursa === "toate" ? "" : sursa }, extra))}`;
    const r = await SC.randDeAsezat(ctx.params.cheie);
    if (!r) return redirect(ctx.res, lista({ eroare: "Marfa asta nu mai e de pus: are deja paleți sau a ieșit din listă." }));
    let loc = ids(qy.loc).slice(0, 3);
    const cate = Math.min(3, Math.max(1, parseInt(qy.lat, 10) || 1, loc.length));
    const cantScrisa = qy.cant !== undefined && String(qy.cant).trim() !== "" ? String(qy.cant).slice(0, 80) : String(r.ramas).replace(".", ",");
    // Prețul de intrare: dacă ERP-ul îl știe (recepție sau produs), doar se
    // arată; dacă nu, se cere aici, o dată, și se ține minte între scanări.
    const pretStiut = await SC.pretRand(r.cheie);
    const pretScris = qy.pret !== undefined ? String(qy.pret).slice(0, 20) : "";
    // Moneda prețului scris și cursul ei (lib/pret-valuta.js), ținute minte
    // între scanări ca și prețul.
    const monedaScrisa = pretStiut ? "RON" : PV.moneda(qy.pret_moneda) || "RON";
    const cursScris = monedaScrisa === "RON" ? "" : String(qy.pret_curs === undefined ? "" : qy.pret_curs).slice(0, 20);
    const stare = () => ({
      sursa: sursa === "toate" ? "" : sursa, lat: cate === 1 ? "" : cate, loc: loc.join(","), cant: qy.cant !== undefined ? cantScrisa : "", pret: pretStiut ? "" : pretScris,
      pret_moneda: monedaScrisa === "RON" ? "" : monedaScrisa, pret_curs: cursScris,
    });
    const alegeMoneda = pretStiut ? "" : PV.camp({ pret_moneda: monedaScrisa, pret_curs: cursScris }, { compact: true, clasa: "sc-f", tine: true, eticheta: "Prețul e în" });
    const aici = (extra) => `${CALE}/intrare/rand/${r.cheie}${q(Object.assign(stare(), extra))}`;
    const cod = SC.curat(qy.cod);
    if (cod) {
      if (SC.ePalet(cod)) return redirect(ctx.res, lista({ cod }));
      if (!SC.eLoc(cod)) return redirect(ctx.res, aici({ eroare: `„${cod}” nu e eticheta unui loc. Scanează eticheta de pe raft (ex. R3-05-2-1).` }));
      const x = await locScanat(cod, 0);
      if (x.eroare) return redirect(ctx.res, aici({ eroare: x.eroare }));
      const id = Number(x.loc.id);
      if (!loc.includes(id)) {
        if (cate === 1) loc = [id];
        else if (loc.length >= cate) return redirect(ctx.res, aici({ eroare: `Paletul ține ${cate} locuri și ai ales deja ${loc.length}. Scoate unul (×) dacă vrei altul.` }));
        else loc.push(id);
      }
      return redirect(ctx.res, aici({}));
    }
    const gasite = await SC.locuriDupaId(loc);
    const alese = loc.map((id) => gasite.find((l) => Number(l.id) === id)).filter(Boolean);
    const propuneri = await SC.propuneLocuri(await tintaPropunere(r.produs_id, r.sursa === "productie" ? "produse finite" : null), cate, 6);
    const corp = `
      <div class="sc-card">
        <strong style="font-size:18px">${esc(r.denumire)}</strong>${r.cod ? ` <span class="sc-mic">${esc(r.cod)}</span>` : ""}<br>
        <span class="sc-mic">de pus <strong>${esc(cant(r.ramas, r.um))}</strong> · ${esc(sursaText(r.sursa))}${r.detaliu ? " · " + esc(r.detaliu) : ""}</span>
      </div>
      ${campScan(`${CALE}/intrare/rand/${r.cheie}`, Object.assign(stare(), { cant: cantScrisa }), "Scanează locul de pe raft")}
      ${alese.length ? `<div class="sc-t">${alese.length === 1 ? "Loc ales" : "Locuri alese"}</div>${locuriAlese(alese, (id) => aici({ loc: loc.filter((x) => x !== id).join(",") }))}` : ""}
      <form method="post" action="${CALE}/intrare/rand/${esc(r.cheie)}">
        <input type="hidden" name="locuri" value="${esc(loc.join(","))}">
        <input type="hidden" name="sursa" value="${esc(sursa)}">
        <input type="hidden" name="lat" value="${esc(String(cate))}">
        ${
          // Pagina s-a întors cu „ai scris mai mult decât era de pus": a doua
          // apăsare, cu aceeași cantitate, e confirmarea (lib/ct-scaner.js, faPaleti).
          nr(qy.peste) > 0 ? `<input type="hidden" name="confirma_peste" value="${esc(String(nr(qy.peste)))}">` : ""
        }
        <label class="sc-f">Cât e pe palet${r.um ? " (" + esc(r.um) + ")" : ""}
          <input name="cant" data-tine="cant" inputmode="decimal" value="${esc(cantScrisa)}" autocomplete="off">
        </label>
        ${
          pretStiut
            ? `<div class="sc-mic" id="sc-pret-stiut">Preț de intrare: <strong>${esc(ctPark().scriePret(pretStiut.pret))} lei${r.um ? " / " + esc(r.um) : ""}</strong> — ${esc(pretStiut.sursa)}</div>`
            : r.sursa === "productie"
              ? // Marfa făcută de noi, fără cost pe produs: prețul nu se cere
                // (modules/ct-park.js, regula prețului de intrare).
                `<label class="sc-f">Preț de intrare (<span data-pv-um>lei</span>${r.um ? " / " + esc(r.um) : ""}) — produsul n-are cost în ERP; scrie-l doar dacă îl știi
                   <input name="pret" data-tine="pret" data-pv-pret inputmode="decimal" value="${esc(pretScris)}" autocomplete="off"></label>${alegeMoneda}`
              : `<label class="sc-f">Preț de intrare (<span data-pv-um>lei</span>${r.um ? " / " + esc(r.um) : ""}) — ERP-ul nu-l știe, scrie-l de pe factură sau aviz
                   <input name="pret" data-tine="pret" data-pv-pret inputmode="decimal" value="${esc(pretScris)}" autocomplete="off" required></label>${alegeMoneda}`
        }
        <div class="sc-mic">Mai mulți paleți, fără loc deocamdată: scrie cât e pe fiecare, cu plus între ei — „400 + 400 + 200” sau „3 x 400” — și apasă butonul de jos.</div>
        <button class="sc-ok" type="submit" name="actiune" value="loc"${alese.length ? "" : " disabled"}>${alese.length ? `EFECTUEAZĂ — pune pe ${esc(alese.map((l) => l.adresa).join(" + "))}` : "Scanează sau alege locul"}</button>
        <button class="sc-btn" type="submit" name="actiune" value="paleti" style="width:100%;margin-top:10px">Fă doar paleții și etichetele (fără loc)</button>
      </form>
      <div class="sc-t">Unde îl pui</div>
      ${blocPropuneri(propuneri, (x) => aici({ loc: x.join(",") }), loc)}
      ${blocAlegeLiber(await SC.toateLocurile(), `${CALE}/intrare/rand/${r.cheie}`, Object.assign(stare(), { cant: cantScrisa }))}
      <div class="sc-t">Câte locuri ține paletul</div>
      <div>${[1, 2, 3].map((n) => `<a class="sc-chip${n === cate ? " activ" : ""}" href="${esc(aici({ lat: n === 1 ? "" : n, loc: "" }))}">${n} ${n === 1 ? "loc" : "locuri"}</a>`).join("")}</div>
      ${pretStiut ? "" : PV.script(await PV.bnrAzi(require("./curs").laZiua))}`;
    pagina(ctx, { titlu: "Marfă de pus pe raft", inapoi: { href: lista({}), text: "Intrare" }, corp });
  });

  router.post(`${CALE}/intrare/rand/:cheie`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const b = ctx.body || {};
    const cheie = String(ctx.params.cheie || "");
    const sursa = eSursa(b.sursa);
    const tine = { sursa: sursa === "toate" ? "" : sursa };
    const cuLoc = String(b.actiune || "loc") !== "paleti";
    const loc = cuLoc ? ids(b.locuri) : [];
    const inapoi = (eroare, peste) =>
      redirect(ctx.res, `${CALE}/intrare/rand/${encodeURIComponent(cheie)}${q(Object.assign({}, tine, { lat: nr(b.lat) > 1 ? nr(b.lat) : "", loc: ids(b.locuri).join(","), cant: String(b.cant || "").slice(0, 80), pret_moneda: (PV.moneda(b.pret_moneda) || "RON") === "RON" ? "" : PV.moneda(b.pret_moneda), pret_curs: String(b.pret_curs || "").slice(0, 20), pret: String(b.pret || "").slice(0, 20), eroare, peste: peste ? String(peste) : "" }))}`);
    const cantitati = SC.cantitatiDinText(b.cant);
    if (!cantitati.length || cantitati.some((x) => !(x > 0))) return inapoi("Scrie cât e pe palet: un număr mai mare ca zero (sau mai multe, cu plus între ele: 400 + 400 + 200).");
    if (cuLoc && !loc.length) return inapoi("Scanează locul de pe raft sau alege unul din cele propuse.");
    if (cuLoc && cantitati.length > 1) return inapoi("Pe locul ales se pune un singur palet. Scrie o singură cantitate, sau apasă „Fă doar paleții și etichetele”.");
    const r = await SC.faPaleti(ctx.user, cheie, cantitati, loc, { confirmaPeste: b.confirma_peste, pret: b.pret, moneda: b.pret_moneda, curs: b.pret_curs });
    // Mai mult decât era de pus: pagina se întoarce cu întrebarea și ține
    // minte suma, ca a doua apăsare s-o confirme.
    if (r.eroare) {
      return r.peste
        ? inapoi(`${r.eroare} Dacă atât e pe ${r.peste.paleti === 1 ? "palet" : "paleți"}, apasă încă o dată: se salvează cantitatea de pe ${r.peste.paleti === 1 ? "palet" : "paleți"}.`, r.peste.total)
        : inapoi(r.eroare);
    }
    const coduri = await coduriPaleti(r.ids);
    await SC.laTipar("etichete", `${coduri.length === 1 ? "Eticheta paletului" : "Etichetele paleților"} ${coduri.join(", ")}`, `/stocuri/ct-park/etichete?paleti=${r.ids.join(",")}`, ctx.user);
    const spusPeste = r.peste > SC.EPS ? ` E cu ${cant(r.peste, r.um)} peste cât era de pus: s-a salvat cantitatea de pe ${coduri.length === 1 ? "palet" : "paleți"}.` : "";
    if (cuLoc) {
      const unde = (await SC.locuriDupaId(loc)).map((l) => l.adresa).join(" + ");
      const mesaj = `${coduri[0]} e pe ${unde}. Eticheta lui e la tipărit.${spusPeste}`;
      if (r.ramas > SC.EPS) {
        return redirect(ctx.res, `${CALE}/intrare/rand/${encodeURIComponent(cheie)}${q(Object.assign({}, tine, { ok: `${mesaj} Mai sunt de pus ${cant(r.ramas, r.um)}.` }))}`);
      }
      return redirect(ctx.res, `${CALE}/intrare${q(Object.assign({}, tine, { ok: mesaj }))}`);
    }
    redirect(
      ctx.res,
      `${CALE}/intrare${q(Object.assign({}, tine, { ok: `${coduri.length === 1 ? "Un palet făcut" : coduri.length + " paleți făcuți"}: ${coduri.join(", ")}. Etichetele sunt la tipărit; lipește-le, apoi scanează paletul și locul.${spusPeste}` }))}`
    );
  });

  registerIesire(router);
  registerTipar(router);
  registerHartii(router);
}

// ---- Ieșire ------------------------------------------------------------------------
function registerIesire(router) {
  router.get(`${CALE}/iesire`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const cod = SC.curat(qy.cod);
    // Drumul ales la „Livrări" rămâne ales pe toată scanarea: paletul se deschide cu destinația bifată.
    const dest = TITLU_IESIRE[String(qy.destinatie || "")] ? String(qy.destinatie) : "";
    const eroare = (m) => redirect(ctx.res, `${CALE}/iesire${q({ destinatie: dest, eroare: m })}`);
    let gasiti = null;
    if (cod) {
      const x = await SC.paletiPentruIesire(cod);
      const inDepozit = x.paleti.filter((p) => p && !p.data_iesire);
      if (x.lipsaLoc) return eroare(`Locul ${cod} nu există pe hartă.`);
      if (x.fel === "loc" && !inDepozit.length) return eroare(`Locul ${x.loc.adresa} e gol.`);
      if (x.fel === "palet" && !x.paleti.length) return eroare(`Paletul ${cod} nu există în CT-Park.`);
      if (x.fel === "palet" && !inDepozit.length) return eroare(`Paletul ${cod} a ieșit deja din depozit pe ${String(x.paleti[0].data_iesire).slice(0, 10)}.`);
      if (!inDepozit.length) return eroare(`Nu e niciun palet în depozit cu codul ${cod}.`);
      if (inDepozit.length === 1) return redirect(ctx.res, `${CALE}/iesire/palet/${inDepozit[0].id}${q({ destinatie: dest })}`);
      gasiti = inDepozit;
    }
    const pregatite = await GP.pregatite().catch(() => []);
    const randPalet = (p, i) => `
      <a class="sc-rand" href="${CALE}/iesire/palet/${p.id}${q({ destinatie: dest })}">
        <strong>${esc(p.cod)}</strong> · ${esc(p.denumire)}${i === 0 ? ' <span class="badge verde">primul la rând</span>' : ""}<br>
        <span class="sc-mic">${esc(cant(p.cantitate, p.um))} · ${p.locuri.length ? "pe " + esc(p.locuri.map((l) => l.adresa).join(" + ")) : "fără loc"} · intrat ${esc(String(p.data_intrare || "").slice(0, 10))}</span>
      </a>`;
    const corp = `
      ${campScan(`${CALE}/iesire`, dest ? { destinatie: dest } : {}, "Scanează paletul sau locul")}
      <p class="sc-mic">Merge și codul produsului: îți arată paleții lui, cel mai vechi primul.</p>
      ${gasiti ? `<div class="sc-t">Paleții cu ${esc(cod)} (${gasiti.length}) — cel mai vechi primul</div>${gasiti.map(randPalet).join("")}<p><a class="sc-btn" href="${CALE}/iesire${q({ destinatie: dest })}">Altă scanare</a></p>` : ""}
      <div class="sc-t">Pregătite pentru ieșire (${pregatite.length})</div>
      ${
        pregatite.length
          ? pregatite
              .map(
                (p) => `
      <a class="sc-rand" href="${CALE}/iesire/palet/${p.id}">
        <strong>${esc(p.cod)}</strong> · ${esc(p.denumire)}<br>
        <span class="sc-mic">${esc(cant(p.cantitate, p.um))} · ${p.destinatie === "comanda" ? `comanda ${esc(p.comanda_numar || "#" + p.comanda_id)}${p.client ? " · " + esc(p.client) : ""}` : esc(p.destinatie)}</span>
      </a>`
              )
              .join("")
          : `<p class="sc-mic">Niciun palet alocat dinainte unui client sau fulfillment-ului.</p>`
      }`;
    pagina(ctx, { titlu: dest ? TITLU_IESIRE[dest] : "Ieșire marfă", inapoi: dest ? { href: `${CALE}/livrari`, text: "Livrări" } : undefined, corp });
  });

  router.get(`${CALE}/iesire/palet/:id`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const p = await SC.palet(ctx.params.id);
    if (!p) return redirect(ctx.res, `${CALE}/iesire${q({ eroare: "Paletul nu există." })}`);
    if (p.data_iesire) return redirect(ctx.res, `${CALE}/iesire${q({ eroare: `Paletul ${p.cod} a ieșit deja din depozit pe ${String(p.data_iesire).slice(0, 10)}.` })}`);
    const CT = require("./ct-park");
    const vechi = await SC.maiVechi(p);
    const comenzi = await SC.comenziPentru(p);
    const campProductie = await require("../lib/loturi").campProductie(0, "sc-f");
    const oLinie = p.linii.length === 1;
    const total = oLinie ? nr(p.linii[0].cantitate) : nr(p.cantitate);
    const um = (oLinie ? p.linii[0].um : p.um) || "";
    const destAleasa = CT.DESTINATII.some(([k]) => k === qy.destinatie) ? String(qy.destinatie) : p.iesire_plan || "";
    const comandaAleasa = nr(qy.comanda_id) || nr(p.iesire_comanda_id);
    const corp = `
      <div class="sc-card">
        <h2>${esc(p.cod)}</h2>
        <strong>${esc(p.denumire)}</strong><br>
        <span class="sc-mic">${esc(cant(p.cantitate, p.um))}${p.lot ? " · lot " + esc(p.lot) : ""} · ${p.locuri.length ? "pe <strong>" + esc(p.locuri.map((l) => l.adresa).join(" + ")) + "</strong>" : "fără loc"} · intrat ${esc(String(p.data_intrare || "").slice(0, 10))}</span>
        ${p.linii.length > 1 ? `<br><span class="sc-mic">Pe palet: ${p.linii.map((l) => esc(`${cant(l.cantitate, l.um)} ${l.produs_text || ""}`.trim())).join("; ")}</span>` : ""}
      </div>
      <form method="post" action="${CALE}/iesire/palet/${p.id}">
        ${
          vechi.length
            ? `<div class="sc-flash rau" style="font-weight:500">
                 <strong>Nu e primul la rând.</strong> ${vechi.length === 1 ? "E un palet mai vechi" : "Sunt " + vechi.length + " paleți mai vechi"} din aceeași marfă:
                 ${vechi.map((v) => `<a href="${CALE}/iesire/palet/${v.id}">${esc(v.cod)}</a>${v.adrese ? " (" + esc(v.adrese) + ")" : ""}`).join(", ")}.
                 <label class="sc-f" style="color:inherit">De ce îl scoți pe ăsta
                   <input name="peste_rand" required value="${esc(String(qy.peste_rand || ""))}" placeholder="ex. cel vechi e blocat în spate">
                 </label>
               </div>`
            : ""
        }
        <div class="sc-t">Unde pleacă</div>
        ${CT.DESTINATII.map(
          ([k, t, explic]) => `<label class="sc-dest"><input type="radio" name="destinatie" value="${k}" required${destAleasa === k ? " checked" : ""}>${esc(t)}<br><span class="sc-mic" style="font-weight:400">${esc(explic)}</span></label>`
        ).join("")}
        <label class="sc-f" id="sc-comanda">Comanda clientului
          <select name="comanda_id">
            <option value="">— alege comanda —</option>
            ${comenzi
              .map(
                (c) =>
                  `<option value="${c.id}"${comandaAleasa === Number(c.id) ? " selected" : ""}>${c.are_produsul ? "✓ " : ""}${esc(c.numar || "#" + c.id)} · ${esc(c.client)} · ${esc(String(c.data || "").slice(0, 10))}</option>`
              )
              .join("")}
          </select>
          <span class="sc-mic">Cu ✓ sunt comenzile care au produsul ăsta. La ieșire se fac avizul și comanda clientului, de tipărit.</span>
        </label>
        ${campProductie}
        <div id="sc-consum">
          <label class="sc-f">Pentru ce s-a scos
            <input name="consum_motiv" maxlength="300" autocomplete="off" value="${esc(String(qy.consum_motiv || ""))}" placeholder="ex. folie pentru înfoliat paleții">
          </label>
          <label class="sc-f">Cine a cerut
            <input name="consum_solicitant" maxlength="120" autocomplete="off" value="${esc(String(qy.consum_solicitant || ""))}" placeholder="numele persoanei">
          </label>
        </div>
        ${
          oLinie
            ? `<label class="sc-f">Cât pleacă${um ? " (" + esc(um) + ")" : ""} — pe palet sunt ${esc(cant(total, um))}
                 <input name="q" inputmode="decimal" autocomplete="off" value="${esc(String(qy.q !== undefined && String(qy.q).trim() !== "" ? qy.q : total).replace(".", ","))}">
                 <span class="sc-mic">Mai puțin decât tot: restul rămâne pe palet, pe locul lui.</span>
               </label>`
            : `<p class="sc-mic">${p.linii.length > 1 ? `Palet cu ${p.linii.length} produse: de aici iese întreg. O parte din el se scoate din <a href="/stocuri/ct-park/palet/${p.id}">fișa paletului</a>.` : "Paletul iese întreg."}</p>`
        }
        <label class="sc-f">Observații (opțional)
          <input name="observatii" value="${esc(String(qy.observatii || ""))}" placeholder="ex. ridicat de curier">
        </label>
        <button class="sc-ok iesire" type="submit">EFECTUEAZĂ IEȘIREA</button>
      </form>
      <p style="margin-top:16px">${p.locuri.length ? `<a class="sc-btn" href="${CALE}/intrare/palet/${p.id}">Mută pe alt loc</a>` : `<a class="sc-btn" href="${CALE}/intrare/palet/${p.id}">Pune pe raft</a>`}</p>
      <script>
      (function () {
        var camp = document.getElementById("sc-comanda"), radio = document.querySelectorAll('input[name="destinatie"]');
        function comuta() {
          var ales = null;
          for (var i = 0; i < radio.length; i++) if (radio[i].checked) ales = radio[i].value;
          camp.hidden = ales !== "comanda";
          camp.querySelector("select").required = ales === "comanda";
          // „Consum intern": pentru ce și cine a cerut — obligatorii doar atunci;
          // ascunse nu sunt, altfel n-ar mai pleca nicio altă ieșire.
          var cons = document.getElementById("sc-consum");
          if (cons) {
            cons.hidden = ales !== "consum";
            var ci = cons.querySelectorAll("input");
            for (var j = 0; j < ci.length; j++) ci[j].required = ales === "consum";
          }
        }
        for (var i = 0; i < radio.length; i++) radio[i].addEventListener("change", comuta);
        comuta();
      })();
      </script>`;
    pagina(ctx, { titlu: "Scoate paletul", inapoi: { href: `${CALE}/iesire`, text: "Ieșire" }, corp });
  });

  router.post(`${CALE}/iesire/palet/:id`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const b = ctx.body || {};
    const p = await SC.palet(ctx.params.id);
    if (!p) return redirect(ctx.res, `${CALE}/iesire${q({ eroare: "Paletul nu există." })}`);
    if (p.data_iesire) return redirect(ctx.res, `${CALE}/iesire${q({ eroare: `Paletul ${p.cod} a ieșit deja din depozit.` })}`);
    const CT = require("./ct-park");
    const destinatie = String(b.destinatie || "");
    const text = (v) => String(v == null ? "" : v).trim().slice(0, 300);
    const inapoi = (eroare) =>
      redirect(
        ctx.res,
        `${CALE}/iesire/palet/${p.id}${q({ destinatie, comanda_id: nr(b.comanda_id) || "", q: text(b.q), peste_rand: text(b.peste_rand), observatii: text(b.observatii), consum_motiv: text(b.consum_motiv), consum_solicitant: text(b.consum_solicitant), eroare })}`
      );
    const oLinie = p.linii.length === 1;
    const total = oLinie ? nr(p.linii[0].cantitate) : nr(p.cantitate);
    const um = (oLinie ? p.linii[0].um : p.um) || "";
    let pleaca = total;
    if (oLinie && text(b.q) !== "") {
      const v = CPL.cifra(b.q);
      if (v === null || !(v > 0)) return inapoi("Scrie cât pleacă: un număr mai mare ca zero.");
      if (v > total + SC.EPS) return inapoi(`Pe palet sunt doar ${cant(total, um)}.`);
      pleaca = v;
    }
    const partial = oLinie && pleaca < total - SC.EPS;
    let r;
    if (partial) {
      const l = p.linii[0];
      r = await CT.iesirePartiala(ctx.user, p.id, {
        destinatie,
        comanda_id: b.comanda_id,
        comanda_productie_id: b.comanda_productie_id,
        observatii: [text(b.peste_rand), text(b.observatii)].filter(Boolean).join(" · "),
        consum_motiv: b.consum_motiv,
        consum_solicitant: b.consum_solicitant,
        ["pleaca_" + l.id]: String(pleaca),
        ["ramane_" + l.id]: String(rotunjit(total - pleaca)),
      });
    } else {
      r = await CT.iesireIntreaga(ctx.user, {
        paleti: [p.id],
        destinatie,
        comanda_id: b.comanda_id,
        comanda_productie_id: b.comanda_productie_id,
        peste_rand: text(b.peste_rand),
        observatii: text(b.observatii),
        consum_motiv: b.consum_motiv,
        consum_solicitant: b.consum_solicitant,
      });
    }
    if (r.eroare) return inapoi(r.eroare);

    const unde =
      destinatie === "comanda"
        ? `comanda ${(r.comanda && (r.comanda.numar || "#" + r.comanda.id)) || "#" + nr(b.comanda_id)}`
        : CT.etichetaDestinatie(destinatie).toLowerCase() + (destinatie === "consum" ? `, cerut de ${text(b.consum_solicitant).replace(/\s+/g, " ")}` : "");
    const mesaj = partial ? r.mesaj : `${p.cod} (${cant(total, um)} ${p.denumire}) a ieșit spre ${unde}.`.replace(/\s+/g, " ");
    // Hârtiile: pe comanda clientului, avizul și comanda; altfel, eticheta de
    // ieșire a paletului plecat întreg. Merg la coada de tipărit, de unde le
    // scoate calculatorul de lângă imprimantă.
    const cid = destinatie === "comanda" ? nr(b.comanda_id) : 0;
    if (r.aviz) {
      await SC.laTipar("a4", `Avizul ${r.aviz.serie || ""} ${r.aviz.numar || "#" + r.aviz.id} — ${unde}`.replace(/\s+/g, " "), `/stocuri/ct-park/aviz/${r.aviz.id}`, ctx.user);
      await SC.laTipar("a4", `Comanda clientului — ${unde}`, `/stocuri/ct-park/comanda/${cid}/foaie`, ctx.user);
    } else if (!partial || r.paletGol) {
      await SC.laTipar("a4", `Eticheta de ieșire ${p.cod} — ${unde}`, `/stocuri/ct-park/etichete?paleti=${p.id}`, ctx.user);
    }
    redirect(
      ctx.res,
      `${CALE}/iesire/gata${q({ destinatie: TITLU_IESIRE[destinatie] && destinatie !== "consum" ? destinatie : "", palet: p.id, aviz: r.aviz ? r.aviz.id : "", comanda: cid || "", intreg: !partial || r.paletGol ? 1 : "", ok: mesaj, eroare: r.avizEroare ? `Ieșirea s-a făcut, dar avizul nu s-a putut emite: ${r.avizEroare}` : "" })}`
    );
  });

  router.get(`${CALE}/iesire/gata`, async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const aviz = Math.round(nr(qy.aviz));
    const comanda = Math.round(nr(qy.comanda));
    const palet = Math.round(nr(qy.palet));
    const hartii = [
      aviz ? `<a class="sc-btn" href="/stocuri/ct-park/aviz/${aviz}">Avizul</a>` : "",
      comanda ? `<a class="sc-btn" href="/stocuri/ct-park/comanda/${comanda}/foaie">Comanda clientului</a>` : "",
      !aviz && palet && qy.intreg ? `<a class="sc-btn" href="/stocuri/ct-park/etichete?paleti=${palet}">Eticheta de ieșire</a>` : "",
    ].filter(Boolean);
    const corp = `
      ${
        hartii.length
          ? `<div class="sc-card">
               <div class="sc-t" style="margin-top:0">De tipărit</div>
               <p>${hartii.join(" ")}</p>
               <p class="sc-mic">Sunt și în <a href="${TIPAR}">Depozit → De tipărit</a>. Calculatorul de lângă imprimantă, cu pagina aia deschisă și bifa „Printează singur”, le scoate fără să apeși nimic.</p>
             </div>`
          : ""
      }
      <a class="sc-mare sc-iesire" href="${CALE}/iesire${q({ destinatie: TITLU_IESIRE[String(qy.destinatie || "")] ? String(qy.destinatie) : "" })}" data-urmatorul>SCANEAZĂ URMĂTORUL${TITLU_IESIRE[String(qy.destinatie || "")] ? `<small>${esc(TITLU_IESIRE[String(qy.destinatie)])}</small>` : ""}</a>
      <p><a class="sc-btn" href="${CALE}">Acasă</a> <a class="sc-btn" href="${CALE}/livrari">Livrări</a>${palet && !qy.intreg ? ` <a class="sc-btn" href="${CALE}/iesire/palet/${palet}">Mai scoate din același palet</a>` : ""}</p>`;
    pagina(ctx, { titlu: "Ieșire făcută", inapoi: { href: `${CALE}/iesire`, text: "Ieșire" }, corp });
  });
}

// ---- De tipărit ------------------------------------------------------------------------
const FEL_TEXT = { etichete: "etichete de palet (100 × 150)", a4: "document A4" };

function registerTipar(router) {
  router.get("/stocuri/ct-park/tipar", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const de = SC.oraRo(new Date(Date.now() - 72 * 3600 * 1000));
    const randuri = await db
      .prepare("SELECT * FROM ct_tipar WHERE creat_la >= ? ORDER BY (tiparit_la IS NULL) DESC, id DESC LIMIT 200")
      .all(de)
      .catch(() => []);
    const asteapta = randuri.filter((r) => !r.tiparit_la).length;
    const body = `
      ${require("./ct-park").subtabs(TIPAR, ctx.user)}
      ${ctx.query.ok ? `<div class="flash">${esc(String(ctx.query.ok))}</div>` : ""}
      <p class="explic" style="max-width:900px">
        Aici ajunge ce are de tipărit depozitul după o mișcare făcută cu scanerul: etichetele paleților făcuți din terminal,
        iar la ieșirea pe o comandă, avizul și comanda clientului. Lasă pagina deschisă pe calculatorul de lângă imprimantă și
        bifează „Printează singur ce apare”: se uită singură la 20 de secunde și scoate ce e nou.
        Ca să iasă fără fereastra de tipărire, Chrome se pornește cu <code>--kiosk-printing</code> și cu imprimanta aceea ca implicită —
        la fel ca la etichetele AWB. Etichetele de palet merg pe Zebra, documentele pe imprimanta A4: alege mai jos ce scoate calculatorul ăsta.
      </p>
      <div class="detail-box" style="max-width:900px;display:flex;gap:14px;align-items:center;flex-wrap:wrap">
        <label style="display:flex;gap:8px;align-items:center;margin:0"><input type="checkbox" id="auto" style="width:18px;height:18px"> <strong>Printează singur ce apare</strong></label>
        <label style="display:flex;gap:8px;align-items:center;margin:0">Calculatorul ăsta scoate
          <select id="ce">
            <option value="a4">documentele A4 (aviz, comandă, etichetă de ieșire)</option>
            <option value="etichete">etichetele de palet (Zebra 100 × 150)</option>
            <option value="tot">și unele, și altele</option>
          </select>
        </label>
        <span id="stare-auto" style="color:var(--text-muted);font-size:13px">${asteapta ? `${asteapta} ${asteapta === 1 ? "document așteaptă" : "documente așteaptă"}.` : "Nu așteaptă nimic."}</span>
      </div>
      ${
        randuri.length
          ? table(
              ["Făcut la", "Ce", "Fel", "De cine", "Stare", ""],
              randuri.map((r) => [
                esc(String(r.creat_la || "").slice(0, 16)),
                `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.titlu)}</a>`,
                esc(FEL_TEXT[r.fel] || r.fel),
                esc(r.creat_de || "—"),
                r.tiparit_la
                  ? `<span class="badge verde">tipărit ${esc(String(r.tiparit_la).slice(0, 16))}</span>`
                  : r.eroare
                    ? `<span class="badge rosu" title="${esc(r.eroare)}">n-a mers</span>`
                    : '<span class="badge galben">așteaptă</span>',
                `<button class="btn small${r.tiparit_la ? " secondary" : ""}" type="button" data-print="${r.id}" data-url="${esc(r.url)}">${r.tiparit_la ? "Tipărește iar" : "Tipărește"}</button>`,
              ])
            )
          : "<p>Nimic de tipărit în ultimele trei zile.</p>"
      }
      <iframe id="tipar" title="tipărire" style="position:fixed;width:0;height:0;border:0;left:-9999px"></iframe>
      <script>
      (function () {
        var sus = document.getElementById("stare-auto"), bifa = document.getElementById("auto"), ce = document.getElementById("ce");
        var cadru = document.getElementById("tipar"), ocupat = false;
        function spune(t) { sus.textContent = t; }
        try { bifa.checked = localStorage.getItem("ct-tipar-auto") === "1"; ce.value = localStorage.getItem("ct-tipar-ce") || "a4"; } catch (e) {}
        if (!ce.value) ce.value = "a4";
        bifa.addEventListener("change", function () {
          try { localStorage.setItem("ct-tipar-auto", bifa.checked ? "1" : "0"); } catch (e) {}
          spune(bifa.checked ? "Pornit. Verific acum…" : "Oprit.");
          if (bifa.checked) verifica();
        });
        ce.addEventListener("change", function () { try { localStorage.setItem("ct-tipar-ce", ce.value); } catch (e) {} if (bifa.checked) verifica(); });
        // Documentul se încarcă în cadrul ascuns, se dă la imprimantă și abia
        // DUPĂ aceea se scrie că a ieșit — invers, o pagină căzută la mijloc
        // ar lăsa un document „tipărit" pe care nu l-a văzut nimeni.
        function printeaza(url) {
          return new Promise(function (gata, rau) {
            var ceas = setTimeout(function () { rau(new Error("documentul nu s-a încărcat")); }, 45000);
            cadru.onload = function () {
              clearTimeout(ceas);
              setTimeout(function () {
                try { cadru.contentWindow.focus(); cadru.contentWindow.print(); gata(); } catch (e) { rau(e); }
              }, 400);
            };
            cadru.src = url;
          });
        }
        function marcheaza(id, eroare) {
          return fetch(${JSON.stringify(TIPAR)} + "/" + id + "/tiparit", {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "eroare=" + encodeURIComponent(eroare || ""),
          });
        }
        async function unul(id, url) {
          try { await printeaza(url); await marcheaza(id, ""); return true; }
          catch (e) { await marcheaza(id, String((e && e.message) || e)); return false; }
        }
        document.addEventListener("click", async function (ev) {
          var b = ev.target.closest("[data-print]");
          if (!b || ocupat) return;
          ocupat = true; b.disabled = true; b.textContent = "Se tipărește…";
          var ok = await unul(b.getAttribute("data-print"), b.getAttribute("data-url"));
          ocupat = false;
          b.textContent = ok ? "Trimis la imprimantă" : "N-a mers";
          if (ok) setTimeout(function () { location.reload(); }, 1500); else b.disabled = false;
        });
        async function verifica() {
          if (!bifa.checked || ocupat) return;
          ocupat = true;
          try {
            var r = await fetch(${JSON.stringify(TIPAR)} + "/noi.json?fel=" + encodeURIComponent(ce.value), { credentials: "same-origin", cache: "no-store" });
            var d = await r.json();
            if (!d.documente || !d.documente.length) spune("Nimic nou. Ultima verificare " + new Date().toLocaleTimeString("ro-RO") + ".");
            else {
              spune(d.documente.length + (d.documente.length === 1 ? " document nou, îl scot" : " documente noi, le scot") + " la imprimantă…");
              var n = 0;
              // Unul câte unul: două tipăriri pornite deodată în același cadru s-ar călca.
              for (var i = 0; i < d.documente.length; i++) { if (await unul(d.documente[i].id, d.documente[i].url)) n++; }
              spune("Am tipărit " + n + " din " + d.documente.length + " la " + new Date().toLocaleTimeString("ro-RO") + ".");
              setTimeout(function () { location.reload(); }, 2500);
            }
          } catch (e) { spune("Nu pot verifica: " + ((e && e.message) || e)); }
          ocupat = false;
        }
        setInterval(verifica, 20000);
        if (bifa.checked) setTimeout(verifica, 1500);
      })();
      </script>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "De tipărit — depozit", active: "/stocuri/ct-park", body }));
  });

  router.get("/stocuri/ct-park/tipar/noi.json", async (ctx) => {
    const json = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
    if (!poate(ctx.user)) return send(ctx.res, 403, "{}", json);
    const fel = String((ctx.query || {}).fel || "");
    const lista = await SC.deTiparit(SC.FELURI_TIPAR.includes(fel) ? fel : null, 36);
    send(ctx.res, 200, JSON.stringify({ documente: lista.map((d) => ({ id: Number(d.id), fel: d.fel, titlu: d.titlu, url: d.url })) }), json);
  });

  router.post("/stocuri/ct-park/tipar/:id/tiparit", async (ctx) => {
    const json = { "Content-Type": "application/json; charset=utf-8" };
    if (!poate(ctx.user)) return send(ctx.res, 403, "{}", json);
    await SC.tiparit(ctx.params.id, ctx.user, (ctx.body || {}).eroare);
    send(ctx.res, 200, '{"ok":true}', json);
  });
}

// ---- Hârtiile: etichetele locurilor, comanda clientului, paleții recepției --------
function registerHartii(router) {
  // Etichetele locurilor. Cititorul de mână citește de aproape, deci
  // etichetele nivelurilor de sus se lipesc jos, pe stâlpul câmpului, la
  // înălțimea ochilor: de-aia nivelul e scris mare, cu săgeată, iar ordinea de
  // tipărire e câmp → poziție → nivelul de sus întâi, cum stau pe stâlp.
  router.get("/stocuri/ct-park/locuri/etichete", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const qy = ctx.query || {};
    const randId = Math.round(nr(qy.rand));
    const randuri = await db
      .prepare("SELECT r.id, r.numar, r.eticheta, (SELECT COUNT(*) FROM ct_locuri l WHERE l.rand_id = r.id) AS locuri FROM ct_randuri r WHERE r.activ = 1 ORDER BY r.numar")
      .all()
      .catch(() => []);
    const rand = randuri.find((r) => Number(r.id) === randId);
    if (!rand) {
      const body = `
        ${require("./ct-park").subtabs("/stocuri/ct-park/scaner", ctx.user)}
        <p class="explic" style="max-width:860px">
          Fiecare loc din CT-Park are adresa lui (de exemplu <code>R3-05-2-1</code>: rândul 3, câmpul 05, nivelul 2, poziția 1). Eticheta are adresa
          scrisă mare și codul ei de bare. Lipește-le pe stâlpul câmpului, <strong>la înălțimea ochilor</strong>, una sub alta, cu nivelul de sus deasupra:
          cititorul de mână citește de aproape, nu de la patru metri. Nivelul e scris mare pe fiecare, cu săgeată în sus pentru cele de deasupra.
        </p>
        ${
          randuri.length
            ? table(
                ["Rând", "Locuri", "Etichete"],
                randuri.map((r) => [
                  `Rândul ${esc(String(r.numar))}${r.eticheta ? " · " + esc(r.eticheta) : ""}`,
                  esc(String(r.locuri)),
                  `<a class="btn small" href="/stocuri/ct-park/locuri/etichete?rand=${r.id}" target="_blank" rel="noopener">A4, de tăiat</a>
                   <a class="btn small secondary" href="/stocuri/ct-park/locuri/etichete?rand=${r.id}&format=zebra" target="_blank" rel="noopener">Zebra 100 × 150</a>`,
                ])
              )
            : "<p>Nu e niciun rând configurat.</p>"
        }
        <p class="mic">Doar un nivel sau un câmp: adaugă la adresă <code>&amp;nivel=2</code> sau <code>&amp;camp=5</code>.</p>`;
      return send(ctx.res, 200, layout({ user: ctx.user, title: "Etichete pentru rafturi", active: "/stocuri/ct-park", body }));
    }
    const zebra = String(qy.format || "") === "zebra";
    const nivel = Math.round(nr(qy.nivel));
    const camp = Math.round(nr(qy.camp));
    const locuri = await db
      .prepare(
        `SELECT id, nivel, camp, pozitie, adresa FROM ct_locuri WHERE rand_id = ?${nivel ? " AND nivel = ?" : ""}${camp ? " AND camp = ?" : ""}
          ORDER BY camp, pozitie, nivel DESC`
      )
      .all(...[rand.id].concat(nivel ? [nivel] : [], camp ? [camp] : []));
    const eticheta = (l) => `
      <div class="le">
        <div class="le-sus">
          <div class="le-adresa">${esc(l.adresa)}<div class="le-unde">rândul ${esc(String(rand.numar))} · câmpul ${esc(String(l.camp).padStart(2, "0"))} · poziția ${esc(String(l.pozitie))}</div></div>
          <div class="le-nivel"><span>NIVEL</span><b>${esc(String(l.nivel))}</b><i>${Number(l.nivel) > 1 ? "▲" : "jos"}</i></div>
        </div>
        <div class="le-cod">${codbare.svg(l.adresa, { modul: zebra ? 0.5 : 0.4, inalt: zebra ? 28 : 11, subtitlu: false, latimeMax: zebra ? 92 : 86 })}</div>
      </div>`;
    const html = `<!doctype html><html lang="ro"><head><meta charset="utf-8">
      <title>Etichete locuri — rândul ${esc(String(rand.numar))}</title>
      <style>
        @page { ${zebra ? "size: 100mm 150mm; margin: 0;" : "size: A4; margin: 8mm;"} }
        body { margin:0; font-family: Arial, Helvetica, sans-serif; color:#000; background:#eee; }
        .bara { text-align:center; padding:10px; background:#fff; border-bottom:1px solid #ccc; font-family:system-ui,sans-serif; }
        .foaie { ${zebra ? "" : "display:grid; grid-template-columns: 1fr 1fr; gap:0; width:194mm; margin:0 auto; background:#fff;"} }
        .le { box-sizing:border-box; background:#fff; break-inside:avoid; page-break-inside:avoid; overflow:hidden;
              ${zebra ? "width:100mm; height:150mm; padding:8mm 4mm; margin:6px auto; page-break-after:always; display:flex; flex-direction:column; justify-content:center; gap:10mm;" : "height:39.5mm; padding:3mm 4mm; border:0.3mm dashed #999;"} }
        .le-sus { display:flex; justify-content:space-between; align-items:center; gap:3mm; }
        .le-adresa { font-size:${zebra ? "34pt" : "21pt"}; font-weight:800; letter-spacing:.02em; line-height:1.05; white-space:nowrap; }
        .le-unde { font-size:${zebra ? "13pt" : "8pt"}; font-weight:400; letter-spacing:0; margin-top:1mm; white-space:normal; }
        .le-nivel { border:0.6mm solid #000; border-radius:2mm; padding:1mm 2.5mm; text-align:center; line-height:1; }
        .le-nivel span { display:block; font-size:${zebra ? "10pt" : "6.5pt"}; font-weight:700; }
        .le-nivel b { display:block; font-size:${zebra ? "44pt" : "22pt"}; }
        .le-nivel i { display:block; font-style:normal; font-size:${zebra ? "14pt" : "8pt"}; }
        .le-cod { text-align:center; margin-top:${zebra ? "0" : "1.5mm"}; }
        .le-cod svg { display:inline-block; max-width:100%; }
        @media print { .bara { display:none; } body { background:#fff; } .le { margin:0; } }
      </style></head><body>
      <div class="bara"><strong>Rândul ${esc(String(rand.numar))}${rand.eticheta ? " · " + esc(rand.eticheta) : ""}: ${locuri.length} ${locuri.length === 1 ? "etichetă" : "etichete"}${zebra ? ", câte una pe 100 × 150" : ", 14 pe foaia A4"}</strong> —
        <button onclick="window.print()">Tipărește</button> <a href="/stocuri/ct-park/locuri/etichete">înapoi</a></div>
      <div class="foaie">${locuri.map(eticheta).join("")}</div>
      </body></html>`;
    send(ctx.res, 200, html);
  });

  // Comanda clientului, de tipărit la ieșirea mărfii: ce a comandat, cât a
  // plecat până acum din depozit (din avize) și cât mai e. Fără prețuri, ca
  // avizul — foaia merge cu marfa.
  router.get("/stocuri/ct-park/comanda/:id/foaie", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/stocuri/ct-park");
    const id = parseInt(ctx.params.id, 10) || 0;
    const c = await db
      .prepare(
        `SELECT c.*, p.nume AS client, p.cui, p.adresa, p.judet, p.localitate, p.telefon, p.persoana_contact, u.nume AS agent
           FROM comenzi c JOIN parteneri p ON p.id = c.partener_id LEFT JOIN utilizatori u ON u.id = c.agent_id WHERE c.id = ?`
      )
      .get(id)
      .catch(() => null);
    if (!c) return send(ctx.res, 404, layout({ user: ctx.user, title: "Comanda nu există", active: "/stocuri/ct-park", body: "<p>Comanda nu există.</p>" }));
    const linii = await db
      .prepare(
        `SELECT cl.id, cl.produs_id, cl.cantitate, COALESCE(NULLIF(TRIM(cl.um), ''), pr.unitate_masura) AS um, pr.denumire,
                COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod
           FROM comenzi_linii cl JOIN produse pr ON pr.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id`
      )
      .all(id);
    const plecat = await db
      .prepare(
        `SELECT al.produs_id, SUM(al.cantitate) AS q FROM avize_linii al JOIN avize a ON a.id = al.aviz_id
          WHERE a.comanda_id = ? AND a.anulat = 0 AND al.produs_id IS NOT NULL GROUP BY al.produs_id`
      )
      .all(id)
      .catch(() => []);
    const avize = await db.prepare("SELECT serie, numar, data FROM avize WHERE comanda_id = ? AND anulat = 0 ORDER BY id").all(id).catch(() => []);
    // Ce a plecat se împarte pe rândurile aceluiași produs în ordinea lor: un
    // produs trecut de două ori pe comandă nu apare plecat de două ori.
    const ramasDeImpartit = new Map(plecat.map((x) => [Number(x.produs_id), nr(x.q)]));
    const randuri = linii.map((l, i) => {
      const disponibil = ramasDeImpartit.get(Number(l.produs_id)) || 0;
      const dus = Math.min(disponibil, nr(l.cantitate));
      const ultimul = !linii.slice(i + 1).some((x) => Number(x.produs_id) === Number(l.produs_id));
      const aici = ultimul ? disponibil : dus;
      ramasDeImpartit.set(Number(l.produs_id), disponibil - aici);
      return Object.assign({}, l, { plecat: rotunjit(aici), ramas: rotunjit(Math.max(0, nr(l.cantitate) - aici)) });
    });
    const adresa = [c.adresa, c.localitate, c.judet ? "jud. " + c.judet : ""].map((x) => String(x || "").trim()).filter(Boolean).join(", ");
    const numar = c.numar || "#" + c.id;
    const html = `<!doctype html><html lang="ro"><head><meta charset="utf-8">
      <title>Comanda ${esc(numar)} — ${esc(c.client)}</title>
      <style>
        @page { size: A4; margin: 10mm; }
        body { margin:0; font-family: Arial, Helvetica, sans-serif; color:#000; background:#eee; font-size:10.5pt; }
        .bara { text-align:center; padding:10px; background:#fff; border-bottom:1px solid #ccc; font-family:system-ui,sans-serif; }
        .foaie { box-sizing:border-box; width:190mm; min-height:277mm; margin:8px auto; background:#fff; padding:6mm; }
        .cap { display:flex; justify-content:space-between; align-items:flex-start; gap:8mm; border-bottom:0.6mm solid #000; padding-bottom:4mm; }
        h1 { margin:0; font-size:19pt; } .sub { font-size:10pt; margin-top:1mm; }
        .doua { display:flex; gap:8mm; margin:5mm 0; } .doua > div { flex:1; }
        .et { font-size:8pt; text-transform:uppercase; letter-spacing:.04em; color:#444; }
        table { width:100%; border-collapse:collapse; margin-top:3mm; }
        th, td { border:0.25mm solid #000; padding:1.6mm 2mm; vertical-align:middle; }
        th { background:#eee; font-size:8.5pt; text-align:left; }
        td.n, th.n { text-align:right; white-space:nowrap; }
        .cod svg { display:block; } .patrat { display:inline-block; width:6mm; height:6mm; border:0.4mm solid #000; }
        .jos { display:flex; gap:12mm; margin-top:14mm; } .jos > div { flex:1; border-top:0.3mm solid #000; padding-top:1.5mm; font-size:9pt; }
        @media print { .bara { display:none; } body { background:#fff; } .foaie { margin:0; width:auto; min-height:0; padding:0; } }
      </style></head><body>
      <div class="bara"><strong>Comanda ${esc(numar)} · ${esc(c.client)}</strong> — <button onclick="window.print()">Tipărește</button> <a href="/comenzi/${c.id}">comanda în ERP</a></div>
      <div class="foaie">
        <div class="cap">
          <div>
            <div class="et">Cash Machine SRL · document de depozit, fără prețuri</div>
            <h1>COMANDĂ CLIENT ${esc(numar)}</h1>
            <div class="sub">din ${esc(String(c.data || "").slice(0, 10))}${c.status ? " · " + esc(c.status) : ""}</div>
          </div>
          <div class="cod">${codbare.svg(SCAN.codComanda(c.id), { modul: 0.33, inalt: 13 })}</div>
        </div>
        <div class="doua">
          <div><div class="et">Client</div><strong style="font-size:13pt">${esc(c.client)}</strong>${c.cui ? "<br>CUI " + esc(c.cui) : ""}${adresa ? "<br>" + esc(adresa) : ""}${
            c.persoana_contact || c.telefon ? "<br>" + esc([c.persoana_contact, c.telefon].filter(Boolean).join(" · ")) : ""
          }</div>
          <div><div class="et">Livrare</div>${c.data_livrare_ceruta ? "cerută pentru <strong>" + esc(String(c.data_livrare_ceruta).slice(0, 10)) + "</strong><br>" : ""}${
            c.livrare_partiala ? "livrare parțială: " + esc(c.livrare_partiala) + "<br>" : ""
          }${c.branding ? "branding: " + esc(c.branding) + "<br>" : ""}${c.agent ? "agent: " + esc(c.agent) + "<br>" : ""}${
            avize.length ? "avize: " + avize.map((a) => esc(`${a.serie} ${a.numar}`)).join(", ") : "încă fără aviz"
          }</div>
        </div>
        ${c.observatii ? `<div><span class="et">Observații</span><br>${esc(c.observatii)}</div>` : ""}
        <table>
          <thead><tr><th style="width:8mm">Nr.</th><th>Produs</th><th style="width:52mm">Cod</th><th style="width:12mm">UM</th><th class="n">Comandat</th><th class="n">Plecat</th><th class="n">Rămas</th><th style="width:16mm">Încărcat</th></tr></thead>
          <tbody>
            ${randuri
              .map(
                (l, i) => `<tr>
              <td class="n">${i + 1}</td>
              <td>${esc(l.denumire)}</td>
              <td class="cod">${codbare.svg(SCAN.codProdus(l.cod, l.produs_id), { modul: 0.25, inalt: 8, latimeMax: 50 })}</td>
              <td>${esc(l.um || "")}</td>
              <td class="n"><strong>${esc(cant(l.cantitate))}</strong></td>
              <td class="n">${l.plecat ? esc(cant(l.plecat)) : "—"}</td>
              <td class="n">${esc(cant(l.ramas))}</td>
              <td style="text-align:center"><span class="patrat"></span></td>
            </tr>`
              )
              .join("")}
          </tbody>
        </table>
        <p style="font-size:8.5pt;margin-top:3mm">„Plecat” e ce a ieșit din depozit cu aviz pe comanda asta, până la ${esc(SC.oraRo().slice(0, 16))}.</p>
        <div class="jos"><div>Predat (depozit) — nume și semnătură</div><div>Primit — nume și semnătură</div></div>
      </div>
      </body></html>`;
    send(ctx.res, 200, dateleInText(html));
  });

  // Paleții unei recepții numărate: omul scrie cât e pe fiecare palet, la
  // fiecare rând, iar ERP-ul face paleții (fără loc) și deschide etichetele
  // lor. Eticheta se lipește pe palet; raftul îl primește apoi din scaner.
  router.post("/depozit/receptie/:id/paleti", async (ctx) => {
    const u = ctx.user;
    if (!u || !["admin", "depozit", "productie"].includes(u.rol)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10) || 0;
    const inapoi = (k, m) => redirect(ctx.res, `/depozit/receptie/${id}?${k}=${encodeURIComponent(String(m).slice(0, 400))}#ct-park`);
    const b = ctx.body || {};
    const linii = await db.prepare("SELECT id FROM receptii_linii WHERE receptie_id = ? ORDER BY id").all(id).catch(() => []);
    const facute = [];
    const erori = [];
    for (const l of linii) {
      const scris = String(b["paleti_" + l.id] == null ? "" : b["paleti_" + l.id]).trim();
      if (!scris) continue;
      const cantitati = SC.cantitatiDinText(scris);
      if (!cantitati.length || cantitati.some((x) => !(x > 0))) {
        erori.push(`„${scris.slice(0, 40)}” nu e o listă de cantități.`);
        continue;
      }
      const r = await SC.faPaleti(u, "r" + l.id, cantitati, [], { peste: String(b.peste || "") === "1", pret: b["pret_" + l.id], moneda: b.pret_moneda, curs: b.pret_curs });
      if (r.eroare) erori.push(r.peste ? `${r.eroare} Dacă a venit mai mult, bifează „pe paleți e mai mult decât s-a numărat” și trimite din nou.` : r.faraPret ? `„${scris.slice(0, 40)}”: ${r.eroare} Scrie-l în căsuța de preț a rândului.` : r.eroare);
      if (r.ids && r.ids.length) facute.push(...r.ids);
    }
    if (!facute.length) return inapoi("eroare", erori.length ? erori.join(" ") : "Scrie cât e pe fiecare palet, la rândurile pentru care faci paleți.");
    redirect(ctx.res, `/stocuri/ct-park/etichete?paleti=${facute.join(",")}${erori.length ? "&eroare=" + encodeURIComponent(erori.join(" ").slice(0, 400)) : ""}`);
  });
}

module.exports = { register, CALE, TIPAR };
