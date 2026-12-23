"use strict";
// Depozit · Recepție marfă.
//
// Patru drumuri duc marfă în depozit, și nu sunt același lucru:
//
//   furnizor          — am comandat, a venit. Lipsa e o reclamație.
//   producție         — am făcut-o noi. Lipsa e o pierdere de producție.
//   retur terț        — clientul a trimis marfa înapoi. Poate fi stricată.
//   retur fulfilment  — s-a întors din CT-Park. La fel.
//
// Până acum exista un singur buton, „Intră în stoc", care scria mișcarea și
// gata. Nu se știa cât s-a anunțat față de cât a venit, unde s-a pus marfa,
// sau în ce stare era un retur. Recepția e documentul care ține diferența
// aia — fără el, lipsa de la furnizor nu se vede nicăieri și nu se poate
// reclama.
//
// Regulile de validare NU stau aici, stau în lib/receptie.js, cu teste.
//
// PREZENTAREA (Vali, 13.11.2026: „la recepție marfă să se scrie și prezentarea
// mărfii, nr. de paleți și buc. pe paleți"): pe fiecare rând, câți paleți au
// venit și cât e pe un palet plin (lib/prezentare.js). Obligatorie la marfa
// bună de la furnizor; din ea se propun paleții și etichetele, aici jos și în
// lista „De alocat pe raft" din Intrare marfă.
const db = require("../lib/db");
const PZ = require("../lib/prezentare");
const { esc, money, layout, table, subnavDepozit } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const R = require("../lib/receptie");
const POZE = require("../lib/receptie-poze");
const drive = require("../lib/drive");
const { cantPusa } = require("../lib/gata-productie");
// Prețul scris în lei sau în valută, cu cursul lui (Vali, 17.11.2026).
const PV = require("../lib/pret-valuta");

const nr = (v) => Number(v || 0);
function azi() {
  return new Date().toISOString().slice(0, 10);
}
function acum() {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}
function text(v, max) {
  const s = String(v == null ? "" : v).trim();
  return s ? s.slice(0, max || 200) : null;
}
function poate(user) {
  return Boolean(user && ["admin", "depozit", "productie"].includes(user.rol));
}

const SURSA_ETICHETA = {
  furnizor: '<span class="badge gri">de la furnizor</span>',
  productie: '<span class="badge albastru">din producție</span>',
  retur_tert: '<span class="badge galben">retur de la client</span>',
  retur_fulfilment: '<span class="badge galben">retur din fulfilment</span>',
  inventar_initial: '<span class="badge albastru">stoc inițial</span>',
};
const STARE_ETICHETA = {
  asteptata: '<span class="badge gri">anunțată, neîncepută</span>',
  in_lucru: '<span class="badge galben">în lucru</span>',
  finalizata: '<span class="badge verde">finalizată</span>',
  anulata: '<span class="badge rosu">anulată</span>',
};
const CONDITIE_ETICHETA = {
  bun: '<span class="badge verde">bună</span>',
  deteriorat: '<span class="badge rosu">deteriorată</span>',
  desfacut: '<span class="badge galben">desfăcută</span>',
  lipsa: '<span class="badge rosu">lipsă</span>',
};

async function numarNou() {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM receptii").get();
  return "REC-" + azi().replace(/-/g, "") + "-" + String(Number((r && r.n) || 0) + 1).padStart(3, "0");
}

async function liniile(receptieId) {
  return db
    .prepare(
      `SELECT l.*, p.denumire AS produs_denumire, p.unitate_masura, lo.cod AS loc_cod
         FROM receptii_linii l
         LEFT JOIN produse p ON p.id = l.produs_id
         LEFT JOIN locuri_depozit lo ON lo.id = l.loc_id
        WHERE l.receptie_id = ? ORDER BY l.id`
    )
    .all(receptieId);
}

// Creeaza o receptie. Folosita si din modules/productie.js, cand productia
// trimite marfa in depozit.
async function creeaza(date, linii) {
  const d = date || {};
  const numar = d.numar || (await numarNou());
  const ins = await db
    .prepare(
      `INSERT INTO receptii (numar, sursa, partener_id, depozit_id, aprovizionare_id, comanda_productie_id,
                             comanda_id, iesire_id, document_extern, data, stare, anuntata_de, observatii, creata_la, partiala,
                             comanda_furnizor_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'asteptata', ?, ?, ?, ?, ?) RETURNING id`
    )
    .run(
      numar,
      R.SURSE.includes(d.sursa) ? d.sursa : "furnizor",
      d.partener_id || null,
      d.depozit_id || null,
      d.aprovizionare_id || null,
      d.comanda_productie_id || null,
      d.comanda_id || null,
      d.iesire_id || null,
      text(d.document_extern, 120),
      d.data || azi(),
      text(d.anuntata_de, 120),
      text(d.observatii, 500),
      acum(),
      // Finalizare parțială din producție: comanda ei rămâne în lucru
      // (lib/stadiu-comanda.js, finalizeazaPartial).
      d.partiala ? 1 : 0,
      // Recepția făcută din Procurement, pe comanda la furnizor
      // (modules/comenzi-furnizor.js, inDepozit).
      Number(d.comanda_furnizor_id) || null
    );
  const id = ins.lastInsertRowid;
  for (const l of linii || []) {
    await db
      .prepare(
        `INSERT INTO receptii_linii (receptie_id, produs_id, produs_text, cantitate_asteptata, um, pret_unitar, stare, productie_linie_id,
                                     paleti_nr, paleti_pe, comanda_furnizor_linie_id, lot, pret_nota)
         VALUES (?, ?, ?, ?, ?, ?, 'de_primit', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        l.produs_id || null,
        text(l.produs_text, 200),
        nr(l.cantitate),
        text(l.um, 20),
        l.pret_unitar == null ? null : nr(l.pret_unitar),
        // Linia comenzii de producție din care vine rândul, la finalizările
        // parțiale: după ea se știe cât a mai rămas de făcut pe fiecare produs.
        Number(l.productie_linie_id) || null,
        // Prezentarea mărfii (lib/prezentare.js) și linia comenzii la furnizor.
        Number(l.paleti_nr) > 0 ? Math.round(Number(l.paleti_nr)) : null,
        Number(l.paleti_pe) > 0 ? Number(l.paleti_pe) : null,
        Number(l.comanda_furnizor_linie_id) || null,
        // Lotul etichetelor de produs, la marfa din producție
        // (lib/stadiu-comanda.js, cuLotEtichete).
        text(l.lot, 60),
        // Din ce s-a făcut prețul în lei, când a fost scris în valută
        // (lib/pret-valuta.js) — doar dacă rândul are preț.
        l.pret_unitar == null ? null : text(l.pret_nota, 200)
      );
  }
  return id;
}

// Pozele recepției: ce e urcat și formularul de adăugat (lib/receptie-poze.js).
// Le adaugă oricine lucrează recepția, și după finalizare; le scoate doar
// administratorul. Pe o recepție anulată se mai văd, dar nu se mai adaugă.
async function sectiunePoze(r, user) {
  const poze = await db
    .prepare("SELECT id, fel, nota, link, drive_id, nume, marime, creat_de, creat_la FROM receptii_poze WHERE receptie_id = ? ORDER BY id")
    .all(r.id)
    .catch(() => []);
  const eAdmin = !!user && user.rol === "admin";
  const poateAdauga = poate(user) && r.stare !== "anulata";
  if (!poze.length && !poateAdauga) return "";
  const kb = (n) => (nr(n) ? ` · ${Math.max(1, Math.round(nr(n) / 1024))} KB` : "");
  const lista = poze.length
    ? `<ul class="rec-poze">${poze
        .map((z) => {
          const link = String(z.link || "");
          const inDrive = Boolean(z.drive_id) && /^https:\/\//.test(link);
          return `<li>
            ${!inDrive && link.startsWith("data:image/") ? `<img src="${esc(link)}" alt="${esc(POZE.etichetaFel(z.fel))}">` : ""}
            <span><strong>${esc(POZE.etichetaFel(z.fel))}</strong>${z.nota ? " — " + esc(z.nota) : ""}<br>
              <span class="mic">${esc(z.creat_de || "?")} · ${esc(String(z.creat_la || "").slice(0, 16))}${kb(z.marime)}</span><br>
              ${
                inDrive
                  ? `<a href="${esc(link)}" target="_blank" rel="noopener">vezi în Drive</a>`
                  : '<span class="mic" style="color:var(--warn,#b5760b)">a rămas în baza ERP-ului, nu în Drive</span>'
              }
              ${
                eAdmin
                  ? `<form method="post" action="/depozit/receptie/${r.id}/poze/${z.id}/sterge" class="inline-form" onsubmit="return confirm('Scoți poza din recepție? În Drive merge la coș.')">
                       <button class="link-btn danger" type="submit" style="font-size:11px">scoate</button></form>`
                  : ""
              }
            </span></li>`;
        })
        .join("")}</ul>`
    : `<p class="mic">Nicio poză încă.</p>`;
  const formular = !poateAdauga
    ? ""
    : `<form method="post" action="/depozit/receptie/${r.id}/poze" enctype="multipart/form-data" class="form" id="forma-poze" style="max-width:820px">
         <div style="display:grid;grid-template-columns:1fr 2fr;gap:12px">
           <label class="field" style="margin:0"><span>Ce e în poză</span>
             <select name="fel">${POZE.FELURI.map(([c, et]) => `<option value="${c}">${esc(et)}</option>`).join("")}</select></label>
           <label class="field" style="margin:0"><span>Notă (dacă vrei)</span><input name="nota" maxlength="200" autocomplete="off" placeholder="ex. palet rupt la colț"></label>
         </div>
         <div class="rec-poze-alege">
           <label class="btn small secondary">Fă o poză<input type="file" class="poze-fisiere" name="poze" accept="image/*" capture="environment"></label>
           <label class="btn small secondary">Alege din telefon sau calculator<input type="file" class="poze-fisiere" name="poze" accept="image/*" multiple></label>
           <span id="poze-stare" class="mic" role="status"></span>
         </div>
         <div id="poze-alese" class="rec-poze-alese"></div>
         <div id="poze-ascunse"></div>
         <div class="form-actions"><button class="btn small" type="submit" id="poze-trimite">Urcă pozele</button></div>
       </form>
       <script>
       // Pozele se micșorează aici, înainte să plece (1600 px, JPEG): o poză de
       // telefon are 3–5 MB, iar micșorată 200–400 KB — se urcă repede și de pe
       // WiFi-ul din depozit. Fiecare poză pregătită pleacă într-un câmp ascuns
       // al ei; câmpul de fișier se golește, altfel poza ar pleca de două ori.
       // Fără JavaScript, fișierele pleacă întregi și serverul le primește la fel.
       (function () {
         var LATURA = 1600, CALITATE = 0.7, MAX = ${POZE.MAX_POZE};
         var forma = document.getElementById("forma-poze");
         if (!forma) return;
         var ascunse = document.getElementById("poze-ascunse"), stare = document.getElementById("poze-stare");
         var alese = document.getElementById("poze-alese"), buton = document.getElementById("poze-trimite");
         var urmatoarea = 0, inLucru = 0, spus = "";
         forma.querySelectorAll(".poze-fisiere").forEach(function (i) { i.style.display = "none"; });
         function cate() { return ascunse.querySelectorAll("input").length; }
         function arata() {
           var n = cate();
           stare.textContent = inLucru ? "pregătesc pozele…" : spus || (n ? (n === 1 ? "o poză pregătită" : n + " poze pregătite") + " — apasă „Urcă pozele”" : "");
           buton.disabled = inLucru > 0;
         }
         function gata() { inLucru--; arata(); }
         // Pozele rămân în ordinea în care au fost alese, chiar dacă una mică
         // e gata înaintea uneia mari: fiecare își ia numărul când e aleasă.
         function pune(unde, el, nr) {
           el.setAttribute("data-nr", nr);
           var dupa = null;
           [].forEach.call(unde.children, function (c) { if (dupa === null && Number(c.getAttribute("data-nr")) > nr) dupa = c; });
           unde.insertBefore(el, dupa);
         }
         function adauga(f) {
           if (cate() + inLucru >= MAX) { spus = "cel mult " + MAX + " poze odată"; arata(); return; }
           var nrPoza = urmatoarea++;
           inLucru++;
           arata();
           var img = new Image();
           img.onload = function () {
             var s = Math.min(1, LATURA / Math.max(img.width, img.height));
             var cv = document.createElement("canvas");
             cv.width = Math.round(img.width * s);
             cv.height = Math.round(img.height * s);
             cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
             try {
               var date = cv.toDataURL("image/jpeg", CALITATE);
               var h = document.createElement("input");
               h.type = "hidden";
               h.name = "poza_date_" + nrPoza;
               h.value = date;
               pune(ascunse, h, nrPoza);
               var una = document.createElement("span");
               var mica = document.createElement("img");
               mica.src = date;
               mica.alt = "poză pregătită";
               var scoate = document.createElement("button");
               scoate.type = "button";
               scoate.className = "link-btn danger";
               scoate.textContent = "scoate";
               scoate.addEventListener("click", function () { h.remove(); una.remove(); spus = ""; arata(); });
               una.appendChild(mica);
               una.appendChild(scoate);
               pune(alese, una, nrPoza);
               spus = "";
             } catch (e) {
               spus = "n-am putut pregăti poza — încearcă din nou";
             }
             URL.revokeObjectURL(img.src);
             gata();
           };
           img.onerror = function () { spus = "„" + (f.name || "fișierul") + "” nu e o poză"; gata(); };
           img.src = URL.createObjectURL(f);
         }
         forma.addEventListener("change", function (ev) {
           var inp = ev.target;
           if (!inp.classList || !inp.classList.contains("poze-fisiere")) return;
           spus = "";
           [].slice.call(inp.files || []).forEach(adauga);
           inp.value = "";
         });
         forma.addEventListener("submit", function (ev) {
           if (inLucru > 0) { ev.preventDefault(); return; }
           if (!cate()) { ev.preventDefault(); spus = "fă sau alege întâi o poză"; arata(); return; }
           buton.disabled = true;
           stare.textContent = "urc pozele…";
         });
       })();
       </script>`;
  return `
    <h3 id="poze" style="margin:22px 0 4px">Poze${poze.length ? ` (${poze.length})` : ""}</h3>
    <p class="explic">Marfa cum a venit, avizul, factura, CMR-ul. Nu sunt obligatorii, dar la o lipsă sau la marfă lovită ele sunt dovada.
      Se păstrează în Drive, în folderul recepției.</p>
    ${lista}
    ${formular}
    <style>
      .rec-poze { list-style:none; margin:0 0 12px; padding:0; display:grid; grid-template-columns:repeat(auto-fill, minmax(240px, 1fr)); gap:8px; }
      .rec-poze li { display:flex; gap:8px; align-items:flex-start; border:1px solid var(--border); border-radius:8px; padding:8px 10px; background:#fff; font-size:13px; }
      .rec-poze li img { height:64px; border-radius:4px; border:1px solid var(--border); }
      .rec-poze-alege { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin:10px 0 6px; }
      .rec-poze-alege label { margin:0; cursor:pointer; }
      .rec-poze-alese { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 8px; }
      .rec-poze-alese span { display:flex; flex-direction:column; align-items:center; gap:2px; font-size:11px; }
      .rec-poze-alese img { height:72px; border-radius:4px; border:1px solid var(--border); }
    </style>`;
}

// După finalizare: unde se pune marfa. Pentru fiecare rând bun, cât a venit,
// cât e deja în CT-Park (paleții legați de el, cu adresele) și cât mai e de
// pus — cu cele două drumuri: pe raft (Intrare marfă, cu tot completat) sau
// direct la livrare (ieșirea din CT-Park, cu avizul sau eticheta de ieșire).
async function sectiuneCtPark(r, linii) {
  if (r.stare !== "finalizata") return "";
  const bune = linii.filter((l) => l.stare === "primita" && (!l.conditie || l.conditie === "bun") && nr(l.cantitate_primita) > 0);
  if (!bune.length) return "";
  const ids = bune.map((l) => Number(l.id));
  const paleti = await db
    .prepare(
      `SELECT p.id, p.cod, p.cantitate, ${cantPusa("p")} AS pusa, p.um, p.data_iesire, p.receptie_linie_id,
              (SELECT string_agg(lo.adresa, ' + ' ORDER BY lo.camp, lo.pozitie) FROM ct_ocupari o JOIN ct_locuri lo ON lo.id = o.loc_id WHERE o.palet_id = p.id) AS adrese,
              (SELECT i.destinatie FROM ct_iesiri i WHERE i.palet_id = p.id ORDER BY i.id DESC LIMIT 1) AS plecat_la
         FROM ct_paleti p WHERE p.receptie_linie_id IN (${ids.map(() => "?").join(",")}) ORDER BY p.id`
    )
    .all(...ids)
    .catch(() => []);
  const comenzi = await db
    .prepare(
      `SELECT c.id, c.numar, p.nume AS client FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
        WHERE c.status NOT IN ('anulata', 'livrata', 'pe_stoc') ORDER BY c.id DESC LIMIT 200`
    )
    .all()
    .catch(() => []);
  const fmt = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
  // Rândurile care n-au încă toată marfa pe paleți: pentru ele se fac paleții
  // și etichetele, mai jos (Vali, 10.11.2026).
  const faraPaleti = [];
  const randuri = bune.map((l) => {
    const ale = paleti.filter((p) => Number(p.receptie_linie_id) === Number(l.id));
    // Cât a intrat pe paleți din rândul ăsta, nu cât mai e pe ei acum: ce a
    // plecat între timp dintr-un palet nu se întoarce la „de pus".
    const pus = ale.reduce((s, p) => s + nr(p.pusa), 0);
    const ramas = Math.round((nr(l.cantitate_primita) - pus) * 1000) / 1000;
    // Prezentarea de la recepție propune paleții: „3 x 400" pentru tot rândul,
    // sau restul la fel de plin, dacă o parte e deja pe paleți.
    const prez = PZ.dinRand(l, nr(l.cantitate_primita));
    const propus = ramas > R.EPS ? (pus > R.EPS ? PZ.pentruRest(prez ? prez.pe : null, ramas) : prez) : null;
    if (ramas > R.EPS && !l.ct_inchis_la) {
      faraPaleti.push({
        id: Number(l.id),
        produs_id: l.produs_id,
        nume: l.produs_denumire || l.produs_text || "—",
        ramas,
        um: l.um || l.unitate_masura || "",
        propus: propus ? PZ.pentruFormular(propus) : String(ramas).replace(".", ","),
      });
    }
    const um = esc(l.um || l.unitate_masura || "");
    const unde = ale.length
      ? ale
          .map((p) =>
            `<a href="/stocuri/ct-park/palet/${p.id}">${esc(p.cod)}</a> · ${fmt(nr(p.pusa))} ${esc(p.um || "")}${
              !p.data_iesire && Math.abs(nr(p.cantitate) - nr(p.pusa)) > R.EPS ? ` <span class="mic">(acum ${fmt(nr(p.cantitate))})</span>` : ""
            } · ${
              p.data_iesire
                ? `<span class="badge gri">plecat${p.plecat_la ? " la " + esc(p.plecat_la) : ""}</span>`
                : p.adrese
                  ? `<span class="badge albastru">${esc(p.adrese)}</span>`
                  : '<span class="badge galben">fără loc</span>'
            } <a href="/stocuri/ct-park/etichete?paleti=${p.id}" target="_blank" class="mic">etichetă</a>`
          )
          .join("<br>")
      : '<span style="color:var(--text-muted)">încă nimic</span>';
    // Scos din „Gata din producție" de depozit: nu mai e de pus (lib/gata-productie.js).
    const inchis = l.ct_inchis_la
      ? `<span class="badge gri">scos din listă${l.ct_inchis_de ? " de " + esc(l.ct_inchis_de) : ""}: ${esc(l.ct_motiv || "")}</span>`
      : "";
    const actiuni = inchis
      ? inchis
      : ramas > R.EPS
        ? `<a class="btn small" href="/stocuri/ct-park/intrare?receptie_linie=${l.id}">Pune în CT-Park →</a>
           <form method="post" action="/depozit/receptie/${r.id}/linie/${l.id}/livrare" class="inline-form" style="gap:6px;flex-wrap:wrap;margin-top:6px">
             <select name="destinatie" required aria-label="Unde pleacă">
               <option value="">direct la…</option>
               <option value="comanda"${r.comanda_id ? " selected" : ""}>comanda unui client</option>
               <option value="fulfillment">fulfillment</option>
               <option value="productie">producție</option>
             </select>
             <select name="comanda_id" aria-label="Comanda" style="max-width:220px">
               <option value="">— comanda —</option>
               ${comenzi.map((c) => `<option value="${c.id}"${Number(c.id) === Number(r.comanda_id) ? " selected" : ""}>${esc(c.numar || "#" + c.id)} · ${esc(c.client)}</option>`).join("")}
             </select>
             <button class="btn small secondary" type="submit">Direct la livrare →</button>
           </form>`
        : ramas < -R.EPS
          ? `<span class="badge galben">pus cu ${fmt(-ramas)} ${um} mai mult decât a venit</span>`
          : '<span class="badge verde">tot pus</span>';
    return [
      esc(l.produs_denumire || l.produs_text || "—") + (l.lot ? `<br><span class="mic">lot ${esc(l.lot)}</span>` : ""),
      `${fmt(nr(l.cantitate_primita))} ${um}${prez ? `<div class="mic">${esc(PZ.text(prez, l.um || l.unitate_masura || ""))}</div>` : ""}`,
      unde,
      ramas > R.EPS && !inchis ? `<strong>${fmt(ramas)} ${um}</strong>` : "—",
      actiuni,
    ];
  });
  // Prețul de intrare e obligatoriu (Vali, 11.11.2026; modules/ct-park.js,
  // pretDeIntrare). Unde ERP-ul nu-l știe — nici pe rândul recepției, nici
  // pe produs — rândul primește o căsuță de preț.
  for (const x of faraPaleti) {
    x.pret = await require("./ct-park").pretStiut({ receptie_linie_id: x.id, produs_id: x.produs_id }).catch(() => null);
  }
  // „La recepție marfă să te asiguri că se generează etichete pentru fiecare
  // palet — se lipește pe palet, apoi se scanează și se pun pe rafturi."
  // Un singur formular pentru toate rândurile: câte un palet cu tot ce a
  // rămas, dacă omul nu scrie altceva.
  const formularPaleti = faraPaleti.length
    ? `<form method="post" action="/depozit/receptie/${r.id}/paleti" class="form" style="max-width:860px;margin:10px 0 16px;border-left:4px solid var(--primary)">
         <strong>Paleți și etichete</strong>
         <p class="explic" style="margin:0">
           Scrie cât e pe fiecare palet, cu plus între ei: <code>400 + 400 + 200</code>, sau <code>3 x 400</code>. Căsuța vine completată din
           prezentarea scrisă la recepție; fără ea, se face un singur palet cu tot rândul.
           Fiecare palet primește codul lui și o etichetă cu cod de bare. O lipești pe palet, iar pe raft îl pui cu
           <a href="/stocuri/ct-park/scaner">scanerul</a>: scanezi paletul, scanezi locul, Efectuează.
         </p>
         ${faraPaleti
           .map(
             (x) => `<label class="field"><span>${esc(x.nume)} — de pus <strong>${fmt(x.ramas)} ${esc(x.um)}</strong></span>
               <input name="paleti_${x.id}" value="${esc(x.propus)}" inputmode="text" autocomplete="off" placeholder="ex. 400 + 400 + 200 sau 3 x 400 — gol = fără paleți acum"></label>
               ${
                 x.pret
                   ? ""
                   : `<label class="field" style="max-width:420px"><span>Preț de intrare (<span data-pv-um>lei</span> / ${esc(x.um || "UM")}) — ${
                       r.sursa === "productie" ? "produsul n-are cost în ERP; scrie-l doar dacă îl știi" : "ERP-ul nu-l știe, scrie-l de pe factură sau aviz"
                     }</span>
                        <input name="pret_${x.id}" inputmode="decimal" autocomplete="off" data-pv-pret placeholder="ex. 7,35"></label>`
               }`
           )
           .join("")}
         ${
           // Prețurile de mai sus se pot scrie și în valută, cum sunt pe factura
           // furnizorului (lib/pret-valuta.js): pe palet rămân în lei, la cursul ales.
           faraPaleti.some((x) => !x.pret)
             ? `<div style="max-width:520px">${PV.camp({}, { eticheta: "Prețurile scrise mai sus sunt în" })}</div>`
             : ""
         }
         <label style="display:flex;gap:8px;align-items:flex-start;font-size:13px;margin:4px 0 0">
           <input type="checkbox" name="peste" value="1" style="margin-top:3px">
           <span>Pe paleți e mai mult decât s-a numărat — se salvează cantitatea de pe paleți, iar recepția o ia pe aceea.</span></label>
         <div class="form-actions"><button class="btn" type="submit">Fă paleții și scoate etichetele →</button></div>
       </form>
       ${faraPaleti.some((x) => !x.pret) ? PV.script(await PV.bnrAzi(require("./curs").laZiua)) : ""}`
    : "";
  return `
    <h3 style="margin-top:22px" id="ct-park">Unde pui marfa — CT-Park</h3>
    ${formularPaleti}
    <p class="explic" style="max-width:860px">
      Depozitul e unul singur, CT-Park. Pentru fiecare rând spune unde pui marfa: <strong>Pune în CT-Park</strong>
      deschide Intrarea marfă cu produsul, cantitatea, lotul, prețul și furnizorul deja scrise — alegi rândul, nivelul,
      câmpul și poziția, iar la final ies etichetele paleților. <strong>Direct la livrare</strong> nu o mai urcă pe raft:
      deschide ieșirea din CT-Park cu marfa bifată și destinația aleasă (comanda clientului, cu avizul, sau fulfillment).
    </p>
    ${table(["Produs", "A venit", "În CT-Park", "De pus", ""], randuri)}`;
}

function register(router) {
  // ---- Lista -------------------------------------------------------------
  router.get("/depozit/receptie", async (ctx) => {
    const filtru = String(ctx.query.stare || "deschise");
    const unde =
      filtru === "toate" ? "" : filtru === "deschise" ? "WHERE r.stare IN ('asteptata','in_lucru')" : "WHERE r.stare = ?";
    const args = filtru === "toate" || filtru === "deschise" ? [] : [filtru];
    const receptii = await db
      .prepare(
        `SELECT r.*, p.nume AS partener, cp.numar AS comanda_productie_numar,
                (SELECT COUNT(*) FROM receptii_linii l WHERE l.receptie_id = r.id) AS nr_linii,
                (SELECT COUNT(*) FROM receptii_linii l WHERE l.receptie_id = r.id AND l.stare <> 'de_primit') AS nr_gata,
                (SELECT COUNT(*) FROM receptii_poze z WHERE z.receptie_id = r.id) AS nr_poze
           FROM receptii r
           LEFT JOIN parteneri p ON p.id = r.partener_id
           LEFT JOIN comenzi_productie cp ON cp.id = r.comanda_productie_id
           ${unde}
           ORDER BY CASE r.stare WHEN 'asteptata' THEN 0 WHEN 'in_lucru' THEN 1 ELSE 2 END, r.id DESC
           LIMIT 200`
      )
      .all(...args);

    const randuri = receptii.map((r) => {
      const total = Number(r.nr_linii) || 0;
      const gata = Number(r.nr_gata) || 0;
      return [
        `<a href="/depozit/receptie/${r.id}">${esc(r.numar || "#" + r.id)}</a>`,
        SURSA_ETICHETA[r.sursa] || esc(r.sursa),
        esc(r.partener || r.comanda_productie_numar || "—"),
        esc(r.document_extern || "—"),
        esc(r.data || "—"),
        total ? `${gata}/${total} rânduri` : '<span class="badge rosu">fără rânduri</span>',
        (STARE_ETICHETA[r.stare] || esc(r.stare)) +
          (Number(r.nr_poze) ? ` <a class="mic" href="/depozit/receptie/${r.id}#poze">${Number(r.nr_poze) === 1 ? "o poză" : Number(r.nr_poze) + " poze"}</a>` : ""),
      ];
    });

    const filtre = [
      ["deschise", "De făcut"],
      ["asteptata", "Anunțate"],
      ["finalizata", "Finalizate"],
      ["toate", "Toate"],
    ]
      .map(([v, et]) => `<a class="btn small ${filtru === v ? "" : "secondary"}" href="/depozit/receptie?stare=${v}">${esc(et)}</a>`)
      .join(" ");

    const body = `
      ${subnavDepozit("/depozit/receptie", ctx.user)}
      ${ctx.query.eroare ? `<p class="badge rosu" style="display:inline-block;white-space:normal;max-width:760px;line-height:1.5">${esc(ctx.query.eroare)}</p>` : ""}
      ${ctx.query.ok ? `<p class="badge verde" style="display:inline-block;white-space:normal;max-width:760px;line-height:1.5">${esc(ctx.query.ok)}</p>` : ""}
      <p style="max-width:820px;color:var(--text-muted)">
        Tot ce intră în depozit trece pe aici: marfă de la furnizor, marfă terminată de producție, și ce se întoarce —
        de la client sau din fulfilment. Recepția se face <strong>rând cu rând</strong>: pe fiecare linie scrii cât ai
        primit <em>de fapt</em>. Diferența dintre cât s-a anunțat și cât a venit e exact lucrul pentru care există
        documentul ăsta — la furnizor, pe ea se face reclamația. După finalizare spui unde pui marfa în
        <a href="/stocuri/ct-park">CT-Park</a> (rând, nivel, câmp, poziție) sau o trimiți direct la livrare.
      </p>
      <div style="display:flex;gap:8px;align-items:center;margin:14px 0;flex-wrap:wrap">
        ${filtre}<span style="flex:1"></span>
        <a class="btn small secondary" href="/depozit/receptie/noua">Recepție nouă</a>
        <a class="btn small secondary" href="/stocuri/ct-park">Harta CT-Park</a>
      </div>
      ${table(["Număr", "De unde", "De la cine", "Document", "Data", "Rânduri", "Stare"], randuri)}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Recepție marfă", active: "/depozit/receptie", body }));
  });

  // ---- Recepție nouă, scrisă de mână -------------------------------------
  router.get("/depozit/receptie/noua", async (ctx) => {
    const parteneri = await db.prepare("SELECT id, nume FROM parteneri ORDER BY nume LIMIT 3000").all();
    const depozite = await db.prepare("SELECT id, denumire FROM depozite ORDER BY id").all();
    const body = `
      ${subnavDepozit("/depozit/receptie", ctx.user)}
      <p style="max-width:780px;color:var(--text-muted)">
        Pentru marfa care vine fără să fi fost anunțată în ERP: o livrare de la furnizor, un retur adus de client,
        ceva întors din fulfilment. Ce vine din producție apare singur aici, când producția apasă
        „Trimit în depozit".
      </p>
      <p style="max-width:780px;color:var(--text-muted)">
        <strong>Stoc inițial</strong> e pentru prima încărcare: marfa care era deja pe rafturi când ați pornit cu
        ERP-ul. Acolo nu se verifică o livrare, se <em>numără</em> — nu există „cât ar fi trebuit să vină", deci nu
        ți se cere să explici nicio diferență. Rămâne însă scris pe document că stocul ăla a venit dintr-o numărătoare,
        nu dintr-o cumpărare, ca să nu-l caute cineva peste un an într-o factură care nu există.
      </p>
      <form method="post" action="/depozit/receptie/noua" class="form" style="max-width:860px">
        <div style="display:grid;grid-template-columns:1.4fr 2fr 1fr;gap:14px">
          <label class="field"><span>De unde vine</span>
            <select name="sursa" required>
              <option value="furnizor">de la furnizor</option>
              <option value="retur_tert">retur de la client</option>
              <option value="retur_fulfilment">retur din fulfilment</option>
              <option value="productie">din producție</option>
              <option value="inventar_initial">stoc inițial (ce era deja pe rafturi)</option>
            </select></label>
          <label class="field"><span>De la cine</span>
            <select name="partener_id"><option value="">—</option>${parteneri.map((p) => `<option value="${p.id}">${esc(p.nume)}</option>`).join("")}</select></label>
          <label class="field"><span>Data</span><input type="date" name="data" value="${azi()}"></label>
        </div>
        <div style="display:grid;grid-template-columns:2fr 1fr;gap:14px">
          <label class="field"><span>Document (aviz, factură, AWB)</span><input name="document_extern"></label>
          <label class="field"><span>Depozit</span>
            <select name="depozit_id">${depozite.map((d) => `<option value="${d.id}">${esc(d.denumire)}</option>`).join("")}</select></label>
        </div>
        <label class="field"><span>Observații</span><input name="observatii"></label>
        <button class="btn" type="submit">Deschide recepția</button>
      </form>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Recepție nouă", active: "/depozit/receptie", body }));
  });

  router.post("/depozit/receptie/noua", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const b = ctx.body || {};
    const id = await creeaza(
      {
        sursa: b.sursa,
        partener_id: parseInt(b.partener_id, 10) || null,
        depozit_id: parseInt(b.depozit_id, 10) || null,
        document_extern: b.document_extern,
        data: text(b.data, 10) || azi(),
        anuntata_de: ctx.user.nume,
        observatii: b.observatii,
      },
      []
    );
    redirect(ctx.res, `/depozit/receptie/${id}`);
  });

  // ---- Fișa recepției: rând cu rând --------------------------------------
  router.get("/depozit/receptie/:id", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const r = await db
      .prepare(
        `SELECT r.*, p.nume AS partener, cp.numar AS comanda_productie_numar, d.denumire AS depozit
           FROM receptii r
           LEFT JOIN parteneri p ON p.id = r.partener_id
           LEFT JOIN comenzi_productie cp ON cp.id = r.comanda_productie_id
           LEFT JOIN depozite d ON d.id = r.depozit_id
          WHERE r.id = ?`
      )
      .get(id);
    if (!r) return redirect(ctx.res, "/depozit/receptie");

    const linii = await liniile(id);
    // Recepția din producție: costul calculat vine propus în câmpul de preț (lib/receptie-cost-productie.js).
    const propuse = await require("../lib/receptie-cost-productie").propune(id).catch(() => new Map());
    const z = R.rezumat(linii);
    // Locul nu se mai alege dintr-o listă de coduri: depozitul e unul singur,
    // CT-Park, iar marfa se pune pe hartă după finalizare (secțiunea de jos).
    // Fără produsele parcate; cele cu cod vechi fără stoc poartă eticheta în denumire (lib/cod-vechi.js).
    const produse = (await require("../lib/cod-vechi").pentruAles(await db.prepare("SELECT id, denumire, unitate_masura FROM produse WHERE activ = 1 ORDER BY denumire LIMIT 6000").all())).map((p) => Object.assign(p, { denumire: require("../lib/cod-vechi").cuEticheta(p.denumire, p) }));
    const retur = R.esteRetur(r.sursa);
    const inchisa = r.stare === "finalizata" || r.stare === "anulata";
    // Prezentarea mărfii: câți paleți și cât pe un palet plin. La stocul
    // inițial marfa e deja pe raft, n-are ce prezentare să aibă.
    const cuPrezentare = r.sursa !== "inventar_initial";

    const randuri = linii.map((l) => {
      const denumire = l.produs_denumire || l.produs_text || "—";
      const asteptata = nr(l.cantitate_asteptata);
      const primita = l.cantitate_primita == null ? null : nr(l.cantitate_primita);
      const lipsa = primita == null ? null : Math.round((asteptata - primita) * 1000) / 1000;
      const prez = primita == null ? null : PZ.dinRand(l, primita);
      return [
        esc(denumire) + (l.lot ? `<br><span style="font-size:11px;color:var(--text-muted)">lot ${esc(l.lot)}</span>` : ""),
        `${asteptata} ${esc(l.um || l.unitate_masura || "")}`,
        inchisa
          ? primita == null
            ? "—"
            : `<strong>${primita}</strong>${prez ? `<div class="mic">${esc(PZ.text(prez, l.um || l.unitate_masura || ""))}</div>` : ""}`
          : `<input form="lin-${l.id}" name="cantitate_primita" type="number" step="any" min="0"
                    value="${primita == null ? "" : primita}" style="width:92px" placeholder="cât a venit">${
              cuPrezentare
                ? `<div class="prezentare" style="display:flex;gap:4px;align-items:center;margin-top:4px;font-size:12px;white-space:nowrap">
                     <input form="lin-${l.id}" name="paleti_nr" inputmode="numeric" autocomplete="off" value="${l.paleti_nr == null ? "" : esc(String(l.paleti_nr))}"
                            style="width:46px" placeholder="paleți" aria-label="Câți paleți au venit" title="Câți paleți au venit">
                     <span>×</span>
                     <input form="lin-${l.id}" name="paleti_pe" inputmode="decimal" autocomplete="off" value="${l.paleti_pe == null ? "" : esc(String(l.paleti_pe).replace(".", ","))}"
                            style="width:72px" placeholder="pe palet" aria-label="Cât e pe un palet plin" title="Cât e pe un palet plin; ultimul poate fi mai gol">
                   </div>`
                : ""
            }${
              r.sursa === "furnizor" || r.sursa === "productie"
                ? `<div style="margin-top:4px;font-size:12px" data-pret-rand>
                     <input form="lin-${l.id}" name="pret_unitar" inputmode="decimal" autocomplete="off" value="${Number(l.pret_unitar) > 0 ? esc(String(l.pret_unitar).replace(".", ",")) : (propuse.get(Number(l.id)) || {}).pret ? esc(String(Math.round(propuse.get(Number(l.id)).pret * 10000) / 10000).replace(".", ",")) : l.pret_unitar == null ? "" : esc(String(l.pret_unitar).replace(".", ","))}"
                            style="width:92px${Number(l.pret_unitar) > 0 || (propuse.get(Number(l.id)) || {}).pret ? "" : ";border-color:var(--danger)"}" placeholder="preț intrare" aria-label="Prețul de intrare, lei fără TVA" title="Prețul de intrare pe unitate, în lei, fără TVA — din comandă, de pe factură sau costul de producție. ERP-ul îl propune când îl știe; fără el recepția nu se finalizează.">
                     <span class="mic">lei${Number(l.comanda_furnizor_linie_id) > 0 && Number(l.pret_unitar) > 0 ? " · din comandă" : ""}</span>${
                       String(l.pret_nota || "").startsWith("calculat: ") && Number(l.pret_unitar) > 0 ? `<div class="mic" data-pret-propus>${esc(l.pret_nota)}</div>` : ""
                     }${!(Number(l.pret_unitar) > 0) && (propuse.get(Number(l.id)) || {}).pret ? `<div class="mic" data-pret-sugerat="${l.id}">propus de ERP — ${esc(String(propuse.get(Number(l.id)).sursa).replace(/^calculat: /, ""))}; îl poți schimba</div>` : ""}${!(Number(l.pret_unitar) > 0) && !(propuse.get(Number(l.id)) || {}).pret && (propuse.get(Number(l.id)) || {}).motiv && !String(l.pret_nota || "").startsWith("fără cost: ") ? `<div class="mic" style="color:var(--danger)" data-fara-cost-motiv>fără cost: ${esc(propuse.get(Number(l.id)).motiv)}</div>` : ""
                     }${String(l.pret_nota || "").startsWith("fără cost: ") && !(Number(l.pret_unitar) > 0) ? `<div class="mic" style="color:var(--danger)" data-fara-cost-motiv>${esc(l.pret_nota)}</div>` : ""}
                   </div>`
                : ""
            }`,
        primita == null
          ? "—"
          : lipsa > R.EPS
            ? `<span class="badge rosu">-${lipsa}</span>`
            : lipsa < -R.EPS
              ? `<span class="badge galben">+${Math.abs(lipsa)}</span>`
              : '<span class="badge verde">exact</span>',
        inchisa
          ? CONDITIE_ETICHETA[l.conditie] || esc(l.conditie || "—")
          : `<select form="lin-${l.id}" name="conditie" style="width:120px"${retur ? " required" : ""}>
               ${retur ? '<option value="">— alege —</option>' : ""}
               ${R.CONDITII.map((c) => `<option value="${c}"${String(l.conditie || (retur ? "" : "bun")) === c ? " selected" : ""}>${c}</option>`).join("")}
             </select>`,
        inchisa
          ? esc(l.motiv || "")
          : `<input form="lin-${l.id}" name="lot" value="${esc(l.lot || "")}" placeholder="lot" style="width:90px">
             <input form="lin-${l.id}" name="motiv" value="${esc(l.motiv || "")}" placeholder="dacă lipsește ceva, de ce" style="width:100%;min-width:150px;margin-top:3px">`,
        inchisa
          ? l.stare === "primita"
            ? '<span class="badge verde">primită</span>'
            : l.stare === "respinsa"
              ? '<span class="badge rosu">respinsă</span>'
              : '<span class="badge gri">neatinsă</span>'
          : `<form id="lin-${l.id}" method="post" action="/depozit/receptie/${r.id}/linie/${l.id}">
               <button class="btn small ${l.stare === "de_primit" ? "" : "secondary"}" type="submit">${l.stare === "de_primit" ? "Confirm rândul" : "Schimb"}</button>
             </form>
             <form method="post" action="/depozit/receptie/${r.id}/linie/${l.id}/sterge" class="inline-form">
               <button class="link-btn danger" type="submit" style="font-size:11px">Șterge</button>
             </form>`,
      ];
    });

    const body = `
      ${subnavDepozit("/depozit/receptie", ctx.user)}
      ${ctx.query.eroare ? `<p class="badge rosu" style="display:inline-block;white-space:normal;max-width:760px;line-height:1.5">${esc(ctx.query.eroare)}</p>` : ""}
      ${ctx.query.ok ? `<p class="badge verde" style="display:inline-block;white-space:normal;max-width:760px;line-height:1.5">${esc(ctx.query.ok)}</p>` : ""}
      <div class="toolbar"><a class="btn secondary" href="/depozit/receptie">← Toate recepțiile</a></div>
      <h2 style="margin-top:0">${esc(r.numar || "Recepție #" + r.id)} ${SURSA_ETICHETA[r.sursa] || ""} ${STARE_ETICHETA[r.stare] || ""}</h2>
      <p style="color:var(--text-muted);margin-top:-6px">
        ${esc(r.partener || r.comanda_productie_numar || "—")}${r.document_extern ? " · " + esc(r.document_extern) : ""}
        ${r.data ? " · " + esc(r.data) : ""}${r.depozit ? " · " + esc(r.depozit) : ""}
        ${r.primita_de ? "<br>recepționată de " + esc(r.primita_de) + (r.finalizata_la ? " la " + esc(r.finalizata_la) : "") : ""}
      </p>
      ${
        r.sursa === "inventar_initial" && !inchisa
          ? `<p class="badge albastru" style="display:block;max-width:820px;white-space:normal;line-height:1.5">
               Încărcare de stoc inițial: scrie pe fiecare rând <strong>cât ai numărat pe raft</strong>. Coloana
               „anunțat" rămâne 0 — nimeni n-a anunțat nimic, fiindcă marfa era deja acolo.
             </p>`
          : ""
      }
      ${
        retur && !inchisa
          ? `<p class="badge galben" style="display:block;max-width:820px;white-space:normal;line-height:1.5">
               E marfă întoarsă. Pe fiecare rând trebuie spus în ce stare a venit: numai cea bună intră în stocul din
               care se vinde. Un retur necontrolat se vinde a doua oară și se întoarce a doua oară.
             </p>`
          : ""
      }
      ${
        retur
          ? inchisa
            ? `<p data-retur-destinatie-scrisa>Marfa bună a intrat în <strong>${r.destinatie_stoc === "fulfillment" ? "stocul de fulfillment" : "depozit"}</strong>.</p>`
            : `<form method="post" action="/depozit/receptie/${r.id}/destinatie" class="detail-box" data-retur-destinatie style="max-width:820px;margin:8px 0">
                 <strong>Unde intră marfa bună din retur</strong>
                 <div style="display:flex;flex-wrap:wrap;gap:8px 22px;align-items:center;margin-top:6px">
                   <label style="display:flex;align-items:center;gap:6px;font-weight:400"><input type="radio" name="destinatie_stoc" value="depozit"${r.destinatie_stoc === "fulfillment" ? "" : " checked"} style="width:auto"> Depozit — se așază pe raft din Intrare marfă</label>
                   <label style="display:flex;align-items:center;gap:6px;font-weight:400"><input type="radio" name="destinatie_stoc" value="fulfillment"${r.destinatie_stoc === "fulfillment" ? " checked" : ""} style="width:auto"> Stocul de fulfillment — intră direct, fără palet</label>
                   <button class="btn small secondary" type="submit">Salvează</button>
                 </div>
               </form>`
          : ""
      }
      ${
        linii.length
          ? `<p style="color:var(--text-muted)">${z.gata} din ${z.total} rânduri făcute${z.cuLipsa ? ` · <strong>${z.cuLipsa}</strong> cu lipsă` : ""}${z.stricate ? ` · <strong>${z.stricate}</strong> cu marfă stricată` : ""}</p>`
          : ""
      }
      ${
        !inchisa && cuPrezentare
          ? `<p style="font-size:13px;color:var(--text-muted);max-width:860px;margin:0 0 6px">
               Sub „Primit” scrie și <strong>prezentarea</strong>: câți paleți au venit × cât e pe un palet plin (ultimul poate fi mai
               gol) — de exemplu 3 × 400 pentru 1.000 buc pe paleți de câte 400.${r.sursa === "furnizor" ? " La marfa de la furnizor e obligatorie." : ""}
               Din ea se fac apoi, dintr-o apăsare, paleții și etichetele.
             </p>`
          : ""
      }
      ${table(["Produs", "Anunțat", "Primit", "Diferență", "Stare marfă", "Lot / de ce", ""], randuri)}
      ${await sectiuneCtPark(r, linii)}
      ${await sectiunePoze(r, ctx.user)}

      ${
        inchisa
          ? ""
          : `<details style="margin-top:14px"><summary style="cursor:pointer;font-size:13px;color:var(--text-muted)">Adaugă un rând</summary>
               <form method="post" action="/depozit/receptie/${r.id}/linie" class="form" style="max-width:820px;margin-top:10px">
                 <div style="display:grid;grid-template-columns:3fr 1fr 1fr 1fr;gap:12px">
                   <label class="field" style="margin:0"><span>Produs</span>
                     <select name="produs_id"><option value="">— scriu mai jos —</option>${produse.map((p) => `<option value="${p.id}">${esc(p.denumire)}</option>`).join("")}</select></label>
                   <label class="field" style="margin:0"><span>Cantitate anunțată</span><input type="number" step="any" name="cantitate" required></label>
                   <label class="field" style="margin:0"><span>UM (doar pentru marfa scrisă liber)</span><input name="um" placeholder="buc" title="La produsele din nomenclator unitatea vine din fișa produsului."></label>
                   <label class="field" style="margin:0"><span>Preț unitar (<span data-pv-um>lei</span>)</span><input type="text" inputmode="decimal" name="pret_unitar" data-pv-pret autocomplete="off"></label>
                 </div>
                 <label class="field"><span>…sau produs scris liber</span><input name="produs_text"></label>
                 <div style="max-width:520px;margin-bottom:8px">${PV.camp({}, { eticheta: "Prețul e scris în" })}</div>
                 <button class="btn small" type="submit">Adaugă rândul</button>
               </form>
               ${PV.script(await PV.bnrAzi(require("./curs").laZiua))}
             </details>

             <div class="toolbar" style="margin-top:18px">
               <form method="post" action="/depozit/receptie/${r.id}/finalizeaza" class="inline-form">
                 <button class="btn" type="submit">Finalizează recepția și scrie stocul</button>
               </form>
               <form method="post" action="/depozit/receptie/${r.id}/anuleaza" class="inline-form" onsubmit="return confirm('Anulezi recepția? Nu se scrie nimic pe stoc.')">
                 <button class="link-btn danger" type="submit">Anulează</button>
               </form>
             </div>
             <p style="font-size:12px;color:var(--text-muted);max-width:760px">
               Finalizarea scrie mișcările de stoc. Se face o singură dată: dacă apeși din nou, ERP-ul refuză, fiindcă
               a doua scriere ar dubla marfa pe stoc.
             </p>`
      }
      ${await require("../lib/receptie-modificari").bloc(ctx.user, r, linii)}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: r.numar || "Recepție", active: "/depozit/receptie", body }));
  });

  // ---- Un rând ------------------------------------------------------------
  router.post("/depozit/receptie/:id/linie", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10);
    const b = ctx.body || {};
    const produsId = parseInt(b.produs_id, 10) || null;
    const liber = text(b.produs_text, 200);
    const cant = R.cifra(b.cantitate);
    if ((!produsId && !liber) || cant == null || cant < 0) return redirect(ctx.res, `/depozit/receptie/${id}`);
    // Prețul scris în valută (lib/pret-valuta.js) se trece în lei la cursul
    // ales, iar rândul ține minte din ce s-a făcut. Un curs care nu se poate
    // folosi oprește rândul, cu motivul lui: fără el, prețul ar intra greșit.
    const scris = R.cifra(b.pret_unitar);
    const valuta = scris == null ? PV.LEI : await PV.dinFormular(b, require("./curs").laZiua);
    if (!valuta.ok) return redirect(ctx.res, `/depozit/receptie/${id}?eroare=${encodeURIComponent(valuta.eroare)}`);
    await db
      .prepare(
        `INSERT INTO receptii_linii (receptie_id, produs_id, produs_text, cantitate_asteptata, um, pret_unitar, stare, pret_nota)
         VALUES (?, ?, ?, ?, ?, ?, 'de_primit', ?)`
      )
      .run(id, produsId, liber, cant, (produsId && (await require("../lib/um-produs").aProdusului(produsId))) || text(b.um, 20), scris == null ? null : PV.inLei(scris, valuta), scris == null ? null : PV.nota(scris, valuta) || null);
    redirect(ctx.res, `/depozit/receptie/${id}`);
  });

  router.post("/depozit/receptie/:id/linie/:lid", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10);
    const lid = parseInt(ctx.params.lid, 10);
    const r = await db.prepare("SELECT * FROM receptii WHERE id = ?").get(id);
    if (!r) return redirect(ctx.res, "/depozit/receptie");
    if (r.stare === "finalizata" || r.stare === "anulata") {
      return redirect(ctx.res, `/depozit/receptie/${id}?eroare=` + encodeURIComponent("Recepția e închisă; rândurile nu se mai schimbă."));
    }
    const l = await db.prepare("SELECT * FROM receptii_linii WHERE id = ? AND receptie_id = ?").get(lid, id);
    if (!l) return redirect(ctx.res, `/depozit/receptie/${id}`);

    // Locul nu se mai cere pe rând: marfa se pune în CT-Park după
    // finalizare, pe hartă, sau pleacă direct la livrare.
    const v = R.validareLinie(l, ctx.body || {}, { sursa: r.sursa, cereLoc: false });
    if (v.eroare) {
      return redirect(ctx.res, `/depozit/receptie/${id}?eroare=` + encodeURIComponent(v.eroare.slice(0, 220)));
    }
    // Prezentarea mărfii (lib/prezentare.js): obligatorie la marfa bună de la
    // furnizor, oricând se poate scrie la celelalte. La zero primit nu contează.
    let paletiNr = null;
    let paletiPe = null;
    if (r.sursa !== "inventar_initial" && nr(v.cantitate_primita) > R.EPS) {
      const b = ctx.body || {};
      const p = PZ.citeste(b.paleti_nr, b.paleti_pe, v.cantitate_primita);
      if (p.eroare) return redirect(ctx.res, `/depozit/receptie/${id}?eroare=` + encodeURIComponent(("Prezentarea: " + p.eroare).slice(0, 300)));
      if (p.gol && r.sursa === "furnizor" && v.vandabila) {
        return redirect(
          ctx.res,
          `/depozit/receptie/${id}?eroare=` +
            encodeURIComponent("Scrie și prezentarea: câți paleți au venit și cât e pe un palet plin (ultimul poate fi mai gol). Din ea se fac paleții și etichetele.")
        );
      }
      if (!p.gol) {
        paletiNr = p.nr;
        paletiPe = p.pe;
      }
    }
    // Un palet lat sta pe mai multe locuri. Cand receptia a fost deschisa
    // din harta, locurile sunt deja alese si se pun pe fiecare rand — omul
    // le-a aratat cu degetul o data, n-are de ce sa le mai caute in lista.
    const dinHarta = String(r.locuri_alese || "").split(",").map((x) => parseInt(x, 10)).filter(Boolean);
    const locuri = dinHarta.length ? dinHarta : v.loc_id ? [v.loc_id] : [];
    await db
      .prepare(
        `UPDATE receptii_linii SET cantitate_primita = ?, loc_id = ?, lot = ?, conditie = ?, motiv = ?, stare = ?, paleti_nr = ?, paleti_pe = ?
          WHERE id = ? AND receptie_id = ?`
      )
      .run(v.cantitate_primita, locuri[0] || v.loc_id, v.lot, v.conditie, v.motiv, v.stare, paletiNr, paletiPe, lid, id);
    // Prețul de intrare scris pe rând (lib/pret-intrare.js): se ține minte cine l-a scris și când.
    {
      const scrisP = String((ctx.body || {}).pret_unitar === undefined ? "" : (ctx.body || {}).pret_unitar).trim();
      if (scrisP !== "") {
        const pretNou = R.cifra(scrisP);
        if (!(pretNou > 0) || pretNou > 1e7) return redirect(ctx.res, `/depozit/receptie/${id}?eroare=` + encodeURIComponent("Prețul de intrare trebuie să fie un număr mai mare ca zero."));
        // Prețul propus de ERP, lăsat neschimbat de om: se scrie cu sursa lui („calculat: …"), nu ca preț scris de mână,
        // ca la finalizare costul real al comenzii să-l mai poată înlocui.
        const propus = !(nr(l.pret_unitar) > 0) ? (await require("../lib/receptie-cost-productie").propune(id).catch(() => new Map())).get(Number(lid)) : null;
        if (propus && propus.pret && Math.abs(pretNou - Math.round(propus.pret * 10000) / 10000) < 1e-9) {
          await db.prepare("UPDATE receptii_linii SET pret_unitar = ?, pret_nota = ? WHERE id = ? AND receptie_id = ?").run(propus.pret, String(propus.sursa).slice(0, 200), lid, id);
        } else
        if (!(Math.abs(pretNou - nr(l.pret_unitar)) < 1e-9)) {
          await db
            .prepare("UPDATE receptii_linii SET pret_unitar = ?, pret_din = 'manual', pret_nota = NULL, pret_acceptat_de = ?, pret_acceptat_la = ? WHERE id = ? AND receptie_id = ?")
            .run(pretNou, (ctx.user && ctx.user.nume) || "?", require("../lib/pret-intrare").acumRo(), lid, id);
          await require("../lib/receptie-modificari").noteaza(id, lid, [{ ce: "preț unitar", vechi: l.pret_unitar == null ? null : Number(l.pret_unitar), nou: pretNou }], ctx.user, "").catch(() => {});
        }
      }
    }
    // Cine, ce și când a schimbat pe rând (lib/receptie-modificari.js).
    await require("../lib/receptie-modificari")
      .noteaza(id, lid, [
        { ce: "cantitate primită", vechi: l.cantitate_primita == null ? null : Number(l.cantitate_primita), nou: v.cantitate_primita == null ? null : Number(v.cantitate_primita) },
        { ce: "lot", vechi: l.lot, nou: v.lot },
        { ce: "starea mărfii", vechi: l.conditie, nou: v.conditie },
        { ce: "explicație", vechi: l.motiv, nou: v.motiv },
      ], ctx.user, null)
      .catch((e) => console.error("[receptie] istoricul rândului:", e.message));
    await db.prepare("DELETE FROM receptii_linii_locuri WHERE linie_id = ?").run(lid).catch(() => {});
    for (const locId of locuri) {
      await db
        .prepare("INSERT INTO receptii_linii_locuri (linie_id, loc_id) VALUES (?, ?)")
        .run(lid, locId)
        .catch(() => {});
    }
    // Prima linie atinsa muta receptia din „anuntata" in „in lucru": altfel
    // nu se vede, pe lista, ca a inceput cineva s-o faca.
    if (r.stare === "asteptata") {
      await db.prepare("UPDATE receptii SET stare = 'in_lucru', primita_de = ? WHERE id = ?").run(ctx.user.nume, id);
    }
    const spune =
      v.lipsa_reala
        ? "Rând salvat: lipsesc " + v.lipsa + "."
        : v.in_plus > R.EPS
          ? "Rând salvat: " + v.in_plus + " în plus față de cât s-a anunțat."
          : "Rând salvat.";
    redirect(ctx.res, `/depozit/receptie/${id}?ok=` + encodeURIComponent(spune));
  });

  router.post("/depozit/receptie/:id/linie/:lid/sterge", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10);
    const r = await db.prepare("SELECT stare FROM receptii WHERE id = ?").get(id);
    if (r && (r.stare === "finalizata" || r.stare === "anulata")) {
      return redirect(ctx.res, `/depozit/receptie/${id}?eroare=` + encodeURIComponent("Recepția e închisă."));
    }
    await db.prepare("DELETE FROM receptii_linii WHERE id = ? AND receptie_id = ?").run(parseInt(ctx.params.lid, 10), id);
    redirect(ctx.res, `/depozit/receptie/${id}`);
  });

  // ---- Modificarea, cu istoric (lib/receptie-modificari.js) ----------------
  router.post("/depozit/receptie/:id/modifica", async (ctx) => {
    const id = parseInt(ctx.params.id, 10) || 0;
    const r = await require("../lib/receptie-modificari").modificaAntet(id, ctx.body, ctx.user);
    redirect(ctx.res, `/depozit/receptie/${id}?${r.ok ? "ok=" + encodeURIComponent("Antetul e modificat; schimbarea e în istoric.") : "eroare=" + encodeURIComponent(r.eroare)}#modificari`);
  });
  router.post("/depozit/receptie/:id/linie/:lid/modifica", async (ctx) => {
    const id = parseInt(ctx.params.id, 10) || 0;
    const r = await require("../lib/receptie-modificari").modificaLinie(id, ctx.params.lid, ctx.body, ctx.user);
    redirect(ctx.res, `/depozit/receptie/${id}?${r.ok ? "ok=" + encodeURIComponent("Rândul e modificat" + (r.urmari.length ? ": " + r.urmari.join("; ") : "") + ". Schimbarea e în istoric.") : "eroare=" + encodeURIComponent(r.eroare)}#modificari`);
  });

  // ---- Finalizarea: aici se scrie stocul ---------------------------------
  // Retur: unde intră marfa bună — depozit sau stocul de fulfillment
  // (Vali, 09.12.2026: „Retururile pot veni la recepție marfă și să se
  // înregistreze marfa direct în stoc fulfillment sau depozit, să se poată alege").
  router.post("/depozit/receptie/:id/destinatie", async (ctx) => {
    const id = parseInt(ctx.params.id, 10) || 0;
    if (!poate(ctx.user)) return redirect(ctx.res, `/depozit/receptie/${id}`);
    const r = await db.prepare("SELECT id, sursa, stare FROM receptii WHERE id = ?").get(id);
    if (r && R.esteRetur(r.sursa) && !["finalizata", "anulata"].includes(String(r.stare))) {
      await db.prepare("UPDATE receptii SET destinatie_stoc = ? WHERE id = ?").run(String((ctx.body || {}).destinatie_stoc) === "fulfillment" ? "fulfillment" : null, id);
    }
    redirect(ctx.res, `/depozit/receptie/${id}`);
  });

  router.post("/depozit/receptie/:id/finalizeaza", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10);
    const r = await db.prepare("SELECT id FROM receptii WHERE id = ?").get(id);
    if (!r) return redirect(ctx.res, "/depozit/receptie");
    const f = await finalizeaza(id, ctx.user);
    if (f.eroare) return redirect(ctx.res, `/depozit/receptie/${id}?eroare=` + encodeURIComponent(f.eroare.slice(0, 220)));
    redirect(
      ctx.res,
      `/depozit/receptie/${id}?ok=` +
        encodeURIComponent(f.mesaj + (f.scrise ? " Acum fă, mai jos, paleții și etichetele lor — sau spune direct unde pui marfa în CT-Park, ori trimite-o la livrare." : "")) +
        (f.scrise ? "#ct-park" : "")
    );
  });

  // Direct la livrare: marfa nu urcă pe raft. Se face paletul ei, fără loc,
  // legat de recepție, și se deschide ieșirea din CT-Park cu el bifat și cu
  // destinația aleasă — acolo iese avizul (la comandă) sau eticheta de ieșire.
  router.post("/depozit/receptie/:id/linie/:lid/livrare", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10);
    const lid = parseInt(ctx.params.lid, 10);
    const b = ctx.body || {};
    const x = await livrareDirecta(ctx.user, id, lid, b.destinatie, b.comanda_id);
    if (x.eroare) {
      return redirect(ctx.res, x.faraReceptie ? "/depozit/receptie" : `/depozit/receptie/${id}?eroare=` + encodeURIComponent(x.eroare));
    }
    redirect(ctx.res, x.url);
  });

  // ---- Pozele recepției ------------------------------------------------------
  // Marfa cum a venit, avizul, factura, CMR-ul (lib/receptie-poze.js). Nu sunt
  // obligatorii și se pot adăuga și după finalizare — avizul se pozează uneori
  // abia la birou. Se urcă în Drive; aici rămâne rândul cu legătura.
  router.post("/depozit/receptie/:id/poze", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const inapoi = (k, mesaj) => redirect(ctx.res, `/depozit/receptie/${id}?${k}=${encodeURIComponent(String(mesaj).slice(0, 600))}#poze`);
    const r = await db
      .prepare("SELECT r.id, r.numar, r.stare, p.nume AS partener FROM receptii r LEFT JOIN parteneri p ON p.id = r.partener_id WHERE r.id = ?")
      .get(id);
    if (!r) return redirect(ctx.res, "/depozit/receptie");
    if (r.stare === "anulata") return inapoi("eroare", "Recepția e anulată: nu i se mai adaugă poze.");
    const a = POZE.adunaPoze(ctx.body);
    if (a.eroare) return inapoi("eroare", a.eroare);
    if (!a.poze.length) return inapoi("eroare", "N-a ajuns nicio poză. Fă sau alege una și apasă din nou „Urcă pozele”.");
    const fel = POZE.felCurat(ctx.body.fel);
    const nota = text(ctx.body.nota, 200);
    const cand = POZE.acumRo();
    let inDrive = 0;
    let inErp = 0;
    let duble = 0;
    let motiv = "";
    for (let i = 0; i < a.poze.length; i++) {
      const rez = await POZE.pastreaza(r, a.poze[i], { fel, index: i, cand });
      // Aceeași poză urcată a doua oară: Drive o are deja, n-o mai scriem o dată.
      if (rez.duplicat && (await db.prepare("SELECT 1 AS x FROM receptii_poze WHERE receptie_id = ? AND drive_id = ?").get(id, rez.driveId))) {
        duble++;
        continue;
      }
      await db
        .prepare("INSERT INTO receptii_poze (receptie_id, fel, nota, link, drive_id, nume, marime, creat_de, creat_la) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, fel, nota, rez.link, rez.driveId || null, rez.nume, rez.marime, ctx.user ? ctx.user.nume : null, cand);
      if (rez.inDrive) inDrive++;
      else {
        inErp++;
        motiv = rez.motiv || "";
      }
    }
    const cate = (n) => (n === 1 ? "o poză" : n + " poze");
    const bucati = [];
    if (inDrive) bucati.push(`${cate(inDrive)} ${inDrive === 1 ? "e" : "sunt"} în Drive`);
    if (duble) bucati.push(`${cate(duble)} ${duble === 1 ? "era" : "erau"} deja ${duble === 1 ? "urcată" : "urcate"}`);
    if (inErp) bucati.push(`Atenție: Drive n-a răspuns (${motiv}), deci ${cate(inErp)} ${inErp === 1 ? "a rămas" : "au rămas"} în baza ERP-ului, nu în Drive`);
    console.log(`[receptie] ${r.numar || "#" + r.id}: poze (${fel}) — ${inDrive} în Drive, ${inErp} în ERP, ${duble} duble, de ${(ctx.user && ctx.user.nume) || "?"}`);
    return inapoi(inErp && !inDrive ? "eroare" : "ok", bucati.join("; ") + ".");
  });

  // O poză pusă din greșeală o scoate administratorul. În Drive merge la coș
  // (de unde se mai poate lua 30 de zile); dacă Drive nu răspunde, rândul
  // dispare oricum din recepție, iar fișierul rămâne de șters de mână.
  router.post("/depozit/receptie/:id/poze/:pid/sterge", async (ctx) => {
    const id = parseInt(ctx.params.id, 10);
    const inapoi = (k, mesaj) => redirect(ctx.res, `/depozit/receptie/${id}?${k}=${encodeURIComponent(mesaj)}#poze`);
    if (!ctx.user || ctx.user.rol !== "admin") return inapoi("eroare", "Pozele le scoate doar administratorul.");
    const z = await db.prepare("SELECT * FROM receptii_poze WHERE id = ? AND receptie_id = ?").get(parseInt(ctx.params.pid, 10) || 0, id);
    if (!z) return inapoi("eroare", "Poza nu mai există.");
    let nota = "";
    if (z.drive_id) {
      try {
        await drive.sterge(z.drive_id);
      } catch (e) {
        nota = ` Din Drive n-am putut-o muta la coș (${String(e.message || e).slice(0, 80)}): fișierul „${z.nume || ""}” a rămas acolo.`;
      }
    }
    await db.prepare("DELETE FROM receptii_poze WHERE id = ?").run(z.id);
    console.log(`[receptie] poza ${z.id} (${z.nume || ""}) scoasă din recepția ${id} de ${ctx.user.nume}`);
    return inapoi("ok", "Poza a fost scoasă." + nota);
  });

  router.post("/depozit/receptie/:id/anuleaza", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/receptie");
    const id = parseInt(ctx.params.id, 10);
    const r = await db.prepare("SELECT stare FROM receptii WHERE id = ?").get(id);
    if (r && r.stare === "finalizata") {
      return redirect(
        ctx.res,
        `/depozit/receptie/${id}?eroare=` +
          encodeURIComponent("Recepția e finalizată, stocul e deja scris. Anularea ar lăsa marfa pe stoc fără document.")
      );
    }
    await db.prepare("UPDATE receptii SET stare = 'anulata' WHERE id = ?").run(id);
    // O recepție din producție anulată: comanda de producție nu mai are
    // trimiterea în depozit, deci se poate trimite din nou din fișa ei.
    await db
      .prepare("UPDATE comenzi_productie SET trimisa_depozit_la = NULL, receptie_id = NULL WHERE receptie_id = ?")
      .run(id)
      .catch(() => {});
    redirect(ctx.res, "/depozit/receptie");
  });

  // AICI A FOST o a doua hartă de depozit, pe care am construit-o fiindcă
  // depozitul propriu n-avea rafturi definite. Vali a cerut s-o scot: harta
  // care contează e cea din CT-Park (/stocuri/ct-park), care exista deja,
  // are structura reală a halei — rânduri, niveluri cu înălțimi proprii,
  // câmpuri — și pe care lucrează oamenii. Două hărți care arată același
  // lucru în două feluri sunt mai rele decât una singură: oricare ar fi
  // greșită, cineva s-ar uita la cealaltă.
  //
  // Alegerea locurilor cu degetul, paletul lat pe mai multe locuri lipite și
  // intrarea de marfă direct pe locurile alese stau ACUM în modules/ct-park.js,
  // pe harta rândului. Ce a rămas aici e lista simplă de locuri, folosită de
  // recepție pentru depozitul propriu.

  // ---- Locurile din depozit ------------------------------------------------
  router.get("/depozit/locuri", async (ctx) => {
    const locuri = await db
      .prepare(
        `SELECT l.*, d.denumire AS depozit,
                (SELECT COUNT(*) FROM receptii_linii rl WHERE rl.loc_id = l.id) AS folosit
           FROM locuri_depozit l LEFT JOIN depozite d ON d.id = l.depozit_id
          ORDER BY l.cod LIMIT 1000`
      )
      .all();
    const depozite = await db.prepare("SELECT id, denumire FROM depozite ORDER BY id").all();
    const randuri = locuri.map((l) => [
      esc(l.cod) + (Number(l.blocat) ? ' <span class="badge rosu">blocat</span>' : ""),
      esc(l.zona || "—"),
      esc(l.raft || "—"),
      esc(l.nivel || "—"),
      esc(l.categorie || "—"),
      esc(l.depozit || "—"),
      Number(l.folosit) ? `${l.folosit} recepții` : "—",
      `<form method="post" action="/depozit/locuri/${l.id}/sterge" class="inline-form" onsubmit="return confirm('Ștergi locul?')"><button class="link-btn danger" type="submit">Șterge</button></form>`,
    ]);
    const body = `
      ${subnavDepozit("/depozit/receptie", ctx.user)}
      <p style="max-width:820px;color:var(--text-muted)">
        Rafturile din depozitul propriu. Se scriu o dată și de-atunci se aleg dintr-o listă la recepție. CT-Park are
        structura lui separată (rânduri, niveluri, câmpuri) — asta e pentru depozitul nostru, unde până acum
        răspunsul la „unde e marfa" era „pe undeva".
      </p>
      ${table(["Cod", "Zonă", "Raft", "Nivel", "Categorie", "Depozit", "Folosit", ""], randuri)}
      <h3 style="margin-top:24px">Adaugă un loc</h3>
      <form method="post" action="/depozit/locuri" class="form" style="max-width:860px">
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr 1.4fr;gap:12px">
          <label class="field" style="margin:0"><span>Cod</span><input name="cod" required placeholder="A-01-2"></label>
          <label class="field" style="margin:0"><span>Zonă</span><input name="zona" placeholder="Hala 1"></label>
          <label class="field" style="margin:0"><span>Raft</span><input name="raft"></label>
          <label class="field" style="margin:0"><span>Nivel</span><input name="nivel"></label>
          <label class="field" style="margin:0"><span>Depozit</span>
            <select name="depozit_id">${depozite.map((d) => `<option value="${d.id}">${esc(d.denumire)}</option>`).join("")}</select></label>
        </div>
        <label class="field"><span>Ce se ține aici</span>
          <select name="categorie">
            <option value="">— orice —</option>
            <option>materie primă</option>
            <option>produs intermediar</option>
            <option>produs finit</option>
            <option>ambalaje</option>
            <option>consumabile</option>
          </select></label>
        <button class="btn" type="submit">Adaugă</button>
      </form>
      <details style="margin-top:18px"><summary style="cursor:pointer;font-size:13px;color:var(--text-muted)">Generează mai multe locuri deodată</summary>
        <form method="post" action="/depozit/locuri/serie" class="form" style="max-width:760px;margin-top:10px">
          <p style="font-size:12px;color:var(--text-muted);max-width:620px">
            Scrie zona și câte rânduri, etaje și locuri pe etaj sunt; ies codurile de forma
            <code>A-01-2-3</code> = zona A, rândul 1, etajul 2, al treilea palet pe etaj. Cele care există deja
            se sar, deci se poate rula de două ori fără să facă dubluri. Harta pe care se dă click ca să alegi
            locurile e cea din <a href="/stocuri/ct-park">CT-Park</a>.
          </p>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1.4fr;gap:12px">
            <label class="field" style="margin:0"><span>Prefix</span><input name="prefix" required value="A"></label>
            <label class="field" style="margin:0"><span>Câte rafturi</span><input type="number" name="rafturi" min="1" max="200" required value="10"></label>
            <label class="field" style="margin:0"><span>Câte etaje</span><input type="number" name="niveluri" min="1" max="20" required value="4"></label>
            <label class="field" style="margin:0"><span>Câți paleți încap pe un etaj</span><input type="number" name="locuri" min="1" max="20" required value="3"></label>
          </div>
          <div style="display:grid;grid-template-columns:1fr 2fr;gap:12px">
            <label class="field" style="margin:0"><span>Zonă</span><input name="zona" placeholder="Hala 1"></label>
            <label class="field" style="margin:0"><span>Ce se ține aici</span>
              <select name="categorie">
                <option value="">— orice —</option>
                <option>materie primă</option>
                <option>produs intermediar</option>
                <option>produs finit</option>
                <option>ambalaje</option>
                <option>consumabile</option>
              </select></label>
          </div>
          <button class="btn small" type="submit">Generează</button>
        </form>
      </details>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Locuri în depozit", active: "/depozit/receptie", body }));
  });

  router.post("/depozit/locuri", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/locuri");
    const b = ctx.body || {};
    const cod = text(b.cod, 40);
    if (!cod) return redirect(ctx.res, "/depozit/locuri");
    const e = await db.prepare("SELECT id FROM locuri_depozit WHERE cod = ?").get(cod);
    if (e) return redirect(ctx.res, "/depozit/locuri");
    await db
      .prepare("INSERT INTO locuri_depozit (depozit_id, cod, zona, raft, nivel, categorie, blocat, creat_la) VALUES (?, ?, ?, ?, ?, ?, 0, ?)")
      .run(parseInt(b.depozit_id, 10) || null, cod, text(b.zona, 60), text(b.raft, 20), text(b.nivel, 20), text(b.categorie, 80), azi());
    redirect(ctx.res, "/depozit/locuri");
  });

  router.post("/depozit/locuri/serie", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/locuri");
    const b = ctx.body || {};
    const prefix = (text(b.prefix, 10) || "A").toUpperCase();
    const rafturi = Math.min(200, Math.max(1, parseInt(b.rafturi, 10) || 1));
    const niveluri = Math.min(20, Math.max(1, parseInt(b.niveluri, 10) || 1));
    const zona = text(b.zona, 60);
    const depozit = await db.prepare("SELECT id FROM depozite ORDER BY id LIMIT 1").get();
    let puse = 0;
    const locPeEtaj = Math.min(20, Math.max(1, parseInt(b.locuri, 10) || 1));
    for (let rf = 1; rf <= rafturi; rf++) {
      for (let nv = 1; nv <= niveluri; nv++) {
        for (let pz = 1; pz <= locPeEtaj; pz++) {
        const cod = locPeEtaj > 1 ? `${prefix}-${String(rf).padStart(2, "0")}-${nv}-${pz}` : `${prefix}-${String(rf).padStart(2, "0")}-${nv}`;
        const e = await db.prepare("SELECT id FROM locuri_depozit WHERE cod = ?").get(cod);
        if (e) continue;
        await db
          .prepare(
            `INSERT INTO locuri_depozit (depozit_id, cod, zona, raft, nivel, rand_nr, nivel_nr, pozitie_nr, categorie, blocat, creat_la)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(depozit ? depozit.id : null, cod, zona || prefix, String(rf), String(nv), rf, nv, pz, text(b.categorie, 80), azi());
        puse++;
        }
      }
    }
    redirect(ctx.res, "/depozit/locuri");
  });

  router.post("/depozit/locuri/:id/sterge", async (ctx) => {
    if (!poate(ctx.user)) return redirect(ctx.res, "/depozit/locuri");
    const id = parseInt(ctx.params.id, 10);
    // Un loc folosit pe o receptie nu se sterge: randul ala ar ramane fara
    // raspuns la „unde e marfa", ceea ce e exact ce incercam sa evitam.
    const folosit = await db.prepare("SELECT COUNT(*) AS n FROM receptii_linii WHERE loc_id = ?").get(id);
    if (Number((folosit && folosit.n) || 0) > 0) {
      await db.prepare("UPDATE locuri_depozit SET blocat = 1 WHERE id = ?").run(id);
    } else {
      await db.prepare("DELETE FROM locuri_depozit WHERE id = ?").run(id);
    }
    redirect(ctx.res, "/depozit/locuri");
  });
}

// ---- Finalizarea: aici se scrie stocul ---------------------------------
// Funcție, nu doar rută: o cheamă și lista „Gata din producție" din Intrare
// marfă (modules/gata-productie.js), unde depozitul alocă marfa direct.
async function finalizeaza(id, user, opt) {
  const r = await db.prepare("SELECT * FROM receptii WHERE id = ?").get(id);
  if (!r) return { eroare: "Recepția nu există." };
  let linii = await liniile(id);
  let v = R.validareFinalizare(r, linii);
  if (v.eroare) return { eroare: v.eroare };
  // Prețul de intrare e obligatoriu (Vali, 15.12.2026; lib/pret-intrare.js): vine din comandă sau de pe
  // factură; ce nu se găsește se scrie. Rândurile se citesc din nou, cu prețurile puse acum.
  const pretIntrare = await require("../lib/pret-intrare").inainteDeFinalizare(id, user, { cere: !(opt && opt.automat) });
  if (!pretIntrare.ok) return { eroare: pretIntrare.eroare };
  linii = await liniile(id);
  v = R.validareFinalizare(r, linii);
  if (v.eroare) return { eroare: v.eroare };

  let depozitId = r.depozit_id || null;
  if (!depozitId) {
    const d = await db.prepare("SELECT id FROM depozite ORDER BY id LIMIT 1").get();
    depozitId = d ? d.id : null;
  }

  // Starea se muta PRIMA. Daca scrierea miscarilor pica la jumatate, a doua
  // apasare e refuzata si nu dubleaza ce a apucat sa intre — mai bine o
  // receptie de reparat manual decat stoc fantoma.
  await db
    .prepare("UPDATE receptii SET stare = 'finalizata', primita_de = COALESCE(primita_de, ?), finalizata_la = ? WHERE id = ?")
    .run(user.nume, acum(), id);
  // Recepția din producție își ia costul pe rând: cel real al comenzii de
  // producție sau cel din rețetă (lib/receptie-cost-productie.js; Vali, 15.12.2026).
  if (r.sursa === "productie") {
    await require("../lib/receptie-cost-productie").completeaza(id).catch((e) => console.error("[receptie] costul din producție:", e.message));
    await require("../lib/pret-intrare").dupaProductie(id, user).catch((e) => console.error("[receptie] urma costului:", e.message));
  }

  let scrise = 0;
  const spreFulfillment = R.esteRetur(r.sursa) && String(r.destinatie_stoc || "") === "fulfillment";
  for (const l of v.deIntrat) {
    if (!l.produs_id || (!depozitId && !spreFulfillment)) continue;
    // Marfa stricata nu intra in stocul din care se vinde. Intra pe
    // document, se vede pe receptie, dar nu se poate vinde din greseala.
    if (l.conditie && l.conditie !== "bun") continue;
    // Returul trimis în stocul de fulfillment: intră acolo ca „retur", fără
    // palet și fără loc pe raft (nu apare la „De alocat pe raft").
    if (spreFulfillment) {
      await db
        .prepare("INSERT INTO ff_miscari (produs_id, cantitate, fel, referinta, data, creat_de, observatii) VALUES (?, ?, 'retur', ?, ?, ?, ?)")
        .run(l.produs_id, nr(l.cantitate_primita), r.numar || "REC-" + id, azi(), (user && user.id) || null, ["retur primit la recepție", l.lot ? "lot " + l.lot : null, l.motiv].filter(Boolean).join(" · "));
      scrise++;
      continue;
    }
    await db
      .prepare(
        `INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, data, observatii)
         VALUES (?, ?, 'intrare', ?, ?, ?, ?, ?)`
      )
      .run(
        l.produs_id,
        depozitId,
        nr(l.cantitate_primita),
        l.pret_unitar == null ? null : nr(l.pret_unitar),
        r.numar || "REC-" + id,
        acum(),
        [l.loc_cod ? "loc " + l.loc_cod : null, l.lot ? "lot " + l.lot : null, l.motiv].filter(Boolean).join(" · ") || null
      );
    scrise++;

    // Si pe hartă: pana acum singura urma a locului era coloana de pe
    // randul de receptie, deci se stia unde A INTRAT marfa, nu unde ESTE.
    // Un palet lat ocupa mai multe locuri: cantitatea se imparte intre
    // ele, ca harta sa nu arate acelasi palet de trei ori.
    const locuriLinie = await db
      .prepare("SELECT loc_id FROM receptii_linii_locuri WHERE linie_id = ?")
      .all(l.id)
      .catch(() => []);
    const peCare = locuriLinie.length ? locuriLinie.map((x) => Number(x.loc_id)) : l.loc_id ? [Number(l.loc_id)] : [];
    if (peCare.length) {
      const bucata = Math.round((nr(l.cantitate_primita) / peCare.length) * 1000) / 1000;
      for (const locId of peCare) {
        await db
          .prepare(
            `INSERT INTO stoc_locuri (loc_id, produs_id, produs_text, cantitate, um, lot, receptie_id, receptie_linie_id, intrat_la)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(locId, l.produs_id || null, l.produs_text || l.produs_denumire || null, bucata,
               l.um || null, l.lot || null, r.id, l.id, azi())
          .catch(() => {});
      }
    }
  }

  // Daca receptia a venit dintr-o aprovizionare, aceasta se inchide odata
  // cu ea — altfel ar ramane in lista „de aprovizionat" cu marfa deja in
  // depozit, si ar comanda cineva a doua oara.
  //
  // O recepție PARȚIALĂ din producție nu închide cererea: comanda de producție
  // încă se face, iar restul vine pe altă recepție. Cererea se închide când
  // comanda e gata și nu mai are nicio recepție de preluat
  // (lib/stadiu-comanda.js, inchideCerereaDacaAIntratTot).
  if (r.aprovizionare_id) {
    if (Number(r.partiala) === 1 && r.comanda_productie_id) {
      await require("../lib/stadiu-comanda")
        .inchideCerereaDacaAIntratTot(r.comanda_productie_id)
        .catch((e) => console.error("[receptie] cererea depozitului, dupa o receptie partiala:", e.message));
    } else {
      await db
        .prepare("UPDATE aprovizionari SET status = 'primita' WHERE id = ? AND status <> 'primita'")
        .run(r.aprovizionare_id)
        .catch(() => {});
    }
  }

  // Și comanda clientului pentru care a venit marfa: dacă acum stocul o
  // acoperă, trece „în stoc depozit" și agentul o poate factura. Până pe
  // 05.11.2026 recepția scria stocul, dar comanda rămânea unde era — „Intră
  // în stoc" din De aprovizionat o muta, recepția nu.
  let spuneComanda = "";
  if (r.comanda_id) {
    try {
      const m = await require("../lib/stadiu-comanda").dupaIntrareMarfa(r.comanda_id, {
        user,
        motiv: `Recepția ${r.numar || "#" + r.id}${r.sursa === "productie" ? " (din producție)" : ""} a fost finalizată de ${user.nume}.`,
        potrivire: require("./warehouse").potrivire,
      });
      if (m.schimbat) spuneComanda = `Comanda clientului e acum „${require("../lib/comenzi-stari").TEXTE[m.status] || m.status}”.`;
    } catch (e) {
      console.error("[receptie] nu am putut muta comanda clientului:", e.message);
    }
  }

  const parti = [];
  parti.push(scrise + (scrise === 1 ? " rând a intrat pe stoc" : " rânduri au intrat pe stoc"));
  if (v.nevandabile.length) {
    parti.push(
      v.nevandabile.length + (v.nevandabile.length === 1 ? " rând cu marfă stricată NU a intrat pe stocul vandabil" : " rânduri cu marfă stricată NU au intrat pe stocul vandabil")
    );
  }
  if (v.lipsuri.length) parti.push(v.lipsuri.length + " cu lipsă față de cât s-a anunțat");
  if (v.respinse.length) parti.push(v.respinse.length + " respins" + (v.respinse.length === 1 ? "" : "e"));
  return {
    ok: true,
    scrise,
    mesaj: "Recepție finalizată: " + parti.join(" · ") + "." + (spuneComanda ? " " + spuneComanda : ""),
  };
}

// Recepția din producție luată „cum a fost anunțată": fiecare rând încă
// neatins primește cantitatea anunțată, în stare bună. O folosește alocarea
// directă din Intrare marfă — cine vrea să numere altceva deschide recepția.
async function primesteTot(id) {
  await db
    .prepare(
      `UPDATE receptii_linii
          SET stare = 'primita', cantitate_primita = COALESCE(cantitate_primita, cantitate_asteptata), conditie = COALESCE(conditie, 'bun')
        WHERE receptie_id = ? AND COALESCE(stare, 'de_primit') = 'de_primit'`
    )
    .run(id);
}

// RECEPȚIA IA CANTITATEA DE PE PALEȚI.
//
// Vali, 10.11.2026: „Cantitatea recepționată poate fi mai mare decât cea din
// comandă și se salvează cantitatea din recepție."
//
// Recepția din producție luată „cum a fost anunțată" are drept „primit" ce
// scria pe comandă. Dacă depozitul pune pe paleți mai mult — producția a făcut
// 42.000, comanda era de 40.000 —, adevărul e pe paleți, nu pe comandă. Când
// pe paleții făcuți dintr-un rând ajunge mai mult decât scria rândul că a
// venit, rândul ia cantitatea de pe paleți. Așa recepția, „de alocat", stocul
// și „cât a plecat din comanda de producție" (lib/stadiu-comanda.js) spun
// același lucru ca rafturile. Diferența intră și în mișcările de stoc, sub
// numărul recepției, ca la finalizare.
//
// Doar la recepția finalizată, pe rândul primit în stare bună; în jos nu
// coboară niciodată (un rând cu mai puțin pe paleți e marfă încă de pus).
// O cheamă modules/ct-park.js, puneMarfa — singurul loc care face paleți.
async function aliniazaLaPaleti(linieId, user) {
  const l = await db
    .prepare(
      `SELECT rl.id, rl.receptie_id, rl.produs_id, rl.cantitate_primita, rl.pret_unitar, rl.stare, rl.conditie, rl.um,
              r.stare AS receptie_stare, r.numar, r.depozit_id,
              COALESCE((SELECT SUM(${cantPusa("x")}) FROM ct_paleti x WHERE x.receptie_linie_id = rl.id), 0) AS pus
         FROM receptii_linii rl JOIN receptii r ON r.id = rl.receptie_id
        WHERE rl.id = ?`
    )
    .get(Number(linieId) || 0);
  if (!l || l.receptie_stare !== "finalizata" || l.stare !== "primita" || (l.conditie && l.conditie !== "bun")) return { surplus: 0 };
  const primit = Math.round(nr(l.cantitate_primita) * 1000) / 1000;
  const pus = Math.round(nr(l.pus) * 1000) / 1000;
  const surplus = Math.round((pus - primit) * 1000) / 1000;
  if (!(surplus > R.EPS)) return { surplus: 0, primit };
  await db.prepare("UPDATE receptii_linii SET cantitate_primita = ? WHERE id = ?").run(pus, l.id);
  if (l.produs_id) {
    let depozitId = l.depozit_id || null;
    if (!depozitId) {
      const d = await db.prepare("SELECT id FROM depozite ORDER BY id LIMIT 1").get();
      depozitId = d ? d.id : null;
    }
    if (depozitId) {
      await db
        .prepare(
          `INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, data, observatii)
           VALUES (?, ?, 'intrare', ?, ?, ?, ?, ?)`
        )
        .run(
          l.produs_id,
          depozitId,
          surplus,
          l.pret_unitar == null ? null : nr(l.pret_unitar),
          l.numar || "REC-" + l.receptie_id,
          acum(),
          `pe paleți e mai mult decât scria recepția: ${pus} față de ${primit}${l.um ? " " + l.um : ""}${user && user.nume ? " · " + user.nume : ""}`
        );
    }
  }
  console.log(`[receptie] ${l.numar || "#" + l.receptie_id}, randul ${l.id}: primit ${primit} -> ${pus} (pe paleti e mai mult) de ${(user && user.nume) || "?"}`);
  return { surplus, primit: pus, inainte: primit, um: l.um || "" };
}

// Direct la livrare, ca funcție: o folosește și lista „Gata din producție"
// din Intrare marfă. Întoarce adresa ieșirii din CT-Park, cu paletul bifat.
// Fără cantitate pleacă tot ce a rămas; cu cantitate, doar atât — restul
// rămâne de alocat (Vali, 09.11.2026: „o parte la client, o parte în depozit
// și alta în fulfillment… orice combinație").
//
// Cantitatea cerută poate trece de ce a rămas doar cu `opt.peste` — omul a
// spus că a venit mai mult decât scria recepția; atunci recepția ia cantitatea
// de pe paleți (aliniazaLaPaleti).
async function livrareDirecta(user, id, lid, destinatieCeruta, comandaCeruta, cantitateCeruta, opt) {
  const r = await db.prepare("SELECT * FROM receptii WHERE id = ?").get(id);
  if (!r) return { eroare: "Recepția nu există.", faraReceptie: true };
  if (r.stare !== "finalizata") return { eroare: "Întâi finalizează recepția: atunci marfa e pe stoc și poate pleca." };
  const l = (await liniile(id)).find((x) => Number(x.id) === Number(lid));
  if (!l || l.stare !== "primita" || (l.conditie && l.conditie !== "bun")) return { eroare: "Pleacă la livrare doar marfa primită în stare bună." };
  const destinatie = ["comanda", "fulfillment", "productie"].includes(String(destinatieCeruta || "")) ? String(destinatieCeruta) : "";
  if (!destinatie) return { eroare: "Alege unde pleacă marfa: comanda unui client, fulfillment sau producție." };
  const pus = await db
    .prepare(`SELECT COALESCE(SUM(${cantPusa("x")}), 0) AS c FROM ct_paleti x WHERE x.receptie_linie_id = ?`)
    .get(l.id)
    .catch(() => ({ c: 0 }));
  const ramas = Math.max(0, Math.round((nr(l.cantitate_primita) - nr(pus && pus.c)) * 1000) / 1000);
  const ceruta = cantitateCeruta == null || cantitateCeruta === "" ? null : Number(String(cantitateCeruta).replace(",", "."));
  if (ceruta != null && !(ceruta > R.EPS)) return { eroare: "Scrie o cantitate mai mare decât zero." };
  const peste = Boolean(opt && opt.peste) && ceruta != null;
  if (!(ramas > R.EPS) && !peste) return { eroare: "Tot ce a venit pe rândul ăsta e deja pus în CT-Park sau plecat." };
  if (ceruta != null && ceruta > ramas + R.EPS && !peste) {
    const um = l.um || l.unitate_masura || "";
    return { eroare: `Mai sunt doar ${ramas.toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${um ? " " + um : ""} de alocat pe rândul ăsta.` };
  }
  const cantitate = ceruta == null ? ramas : Math.round(ceruta * 1000) / 1000;
  const cidPlan = destinatie === "comanda" ? parseInt(comandaCeruta, 10) || r.comanda_id || null : null;
  // Direct în producție (Vali, 17.12.2026): pentru ce comandă de producție pleacă.
  const cpPlan = destinatie === "productie" ? parseInt(opt && opt.comanda_productie_id, 10) || null : null;
  const CT = require("./ct-park");
  // Fără denumire nu se face palet (modules/ct-park.js, areNume).
  if (!CT.areNume({ produs_id: l.produs_id, produs_text: l.produs_text })) {
    return { eroare: "Rândul n-are denumirea mărfii. Scrie-o în recepție, apoi trimite marfa." };
  }
  // De la cine e marfa: furnizorul recepției sau, la marfa din producție,
  // furnizorul ales acolo pentru material (lib/furnizor-comanda.js).
  const fz = await require("../lib/furnizor-comanda").furnizorReceptiei(r);
  const marfa = {
    produs_id: l.produs_id || "",
    produs_text: l.produs_id ? "" : l.produs_text || "",
    um: l.um || l.unitate_masura || "",
    lot: l.lot || "",
    pret_unitar: l.pret_unitar == null ? "" : String(l.pret_unitar),
    furnizor_id: fz.furnizor_id || "",
    furnizor_text: fz.furnizor_id ? "" : fz.furnizor_text || "",
    observatii: `Direct ${destinatie === "productie" ? "în producție" : "la livrare"} din recepția ${r.numar || "#" + r.id}`,
    receptie_id: r.id,
    receptie_linie_id: l.id,
    iesire_plan: destinatie,
    iesire_comanda_id: cidPlan || "",
    iesire_productie_id: cpPlan || "",
  };
  // SPRE PRODUCȚIE PREȚUL E OBLIGATORIU (Vali, 17.12.2026: „să am datele pentru
  // notele contabile neapărat"): din prețul paletului ies nota recepției, nota
  // materiei date în producție și costul lotului produs. Marfa făcută de noi
  // rămâne scutită, ca la raft (modules/ct-park.js, intraSiFaraPret).
  if (destinatie === "productie" && !(await CT.pretInRegula(marfa))) {
    return { eroare: `Rândul din recepția ${r.numar || "#" + r.id} n-are preț de intrare. Scrie-l pe recepție, apoi dă marfa în producție: fără el, comanda de producție și notele contabile ar rămâne fără cost.`, faraPret: true };
  }
  const ids = await CT.puneMarfa(
    { user },
    marfa,
    [[]],
    cantitate,
    // Pleacă direct la client sau în fulfillment, fără raft: prețul se ia dacă
    // ERP-ul îl știe, dar lipsa lui nu oprește livrarea (modules/ct-park.js,
    // pretDeIntrare).
    { faraPret: destinatie !== "productie" }
  );
  if (!ids.length) return { eroare: "Paletul pentru livrare nu s-a putut face." };
  const cid = cidPlan || "";
  const q = new URLSearchParams({
    palet: String(ids[0]),
    destinatie,
    ...(cid ? { comanda_id: String(cid) } : {}),
    ...(cpPlan ? { comanda_productie_id: String(cpPlan) } : {}),
    motiv: `${destinatie === "productie" ? "direct în producție" : "livrare directă"} din recepția ${r.numar || "#" + r.id}`,
  });
  return { ok: true, url: "/stocuri/ct-park/iesire?" + q.toString(), palet: Number(ids[0]), cantitate };
}

module.exports = { register, creeaza, liniile, finalizeaza, primesteTot, livrareDirecta, aliniazaLaPaleti };
