"use strict";
const db = require("../lib/db");
const { esc, money, layout, table, actionLinks, cautaClient, cautaClientScript, randuriClienti } = require("../lib/render");
const { perioadaDin, chipuriPerioada } = require("../lib/perioada");
const { send, redirect } = require("../lib/router");
const livrare = require("../lib/livrare-partiala");

// Produsul configurat pe comandă: agentul alege familia și completează
// caracteristicile obligatorii, iar codul și denumirea se scriu singure.
// Regula e în lib/cod-produs.js, stratul dintre formular și ea în
// lib/comanda-config.js, iar scrierea produsului în modules/cod-produs.js —
// aceeași funcție pe care o folosește și „Produs nou” din nomenclator, ca să
// nu existe două produse cu același cod.
const K = require("../lib/comanda-config");

// Modificarea unei comenzi și urma pe care o lasă. Regula de comparație și cea
// de „cine are voie” sunt în lib/comanda-istoric.js, cu testul lor.
const IST = require("../lib/comanda-istoric");
const TP = require("../lib/termen-plata");
const CC = require("../lib/curs-comanda");
const BR = require("../lib/branding");

// Brandingul comenzii (Vali, 09.11.2026): obligatoriu, ca livrarea parțială.
// Același câmp pe comanda nouă și la modificare.
function campBranding(v) {
  const ales = BR.valid(v && v.branding);
  return `<fieldset class="field" style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
        <legend style="font-size:13px;padding:0 4px">Produsele comenzii sunt:</legend>
        <label style="display:inline-flex;align-items:center;gap:6px;margin-right:18px">
          <input type="radio" name="branding" value="cash_machine" required${ales === "cash_machine" ? " checked" : ""}>
          <span>Cu branding Cash Machine</span>
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px">
          <input type="radio" name="branding" value="nepersonalizat" required${ales === "nepersonalizat" ? " checked" : ""}>
          <span>Nepersonalizate</span>
        </label>
        <div class="mic" style="color:var(--text-muted);margin-top:6px">Producția și depozitul văd alegerea pe comanda lor.</div>
      </fieldset>`;
}

// Furnizorul de pe linie: obligatoriu doar când produsul e pe stoc, ales
// dintre furnizorii paleților (Vali, 06.11.2026). Regula în
// lib/furnizor-linie.js, citirile din bază în lib/furnizor-comanda.js.
const FL = require("../lib/furnizor-linie");
const FC = require("../lib/furnizor-comanda");
// Comanda preluată în producție se modifică doar cu acordul producției (Vali, 19.11.2026).
const ACP = require("../lib/acord-productie");
const ACP_HTML = require("../lib/acord-productie-html");
// Moneda pe fiecare articol; comanda rămâne în lei (Vali, 19.11.2026).
const ML = require("../lib/moneda-linie");
const cursAziPentru = (m) => require("./curs").laZiua(m, new Date().toISOString().slice(0, 10)).catch(() => null);
// Scrie pe liniile comenzii moneda, prețul în valută și cursul fiecăreia.
async function scrieMonedeLinii(comandaId, produsIds, cantitati, extra) {
  for (let i = 0; i < produsIds.length; i++) {
    const produsId = parseInt(produsIds[i], 10);
    if (!produsId || !(Number(cantitati[i] || 0) > 0)) continue;
    const e = (extra && extra[i]) || { moneda: "RON", pret_valuta: null, curs: null };
    await db.prepare("UPDATE comenzi_linii SET moneda = ?, pret_valuta = ?, curs = ? WHERE comanda_id = ? AND produs_id = ?").run(e.moneda, e.pret_valuta, e.curs, comandaId, produsId);
  }
}

// Scrie în istoric ce s-a schimbat.
//
// Numele omului se copiază în rând, nu se lasă doar legătura: peste doi ani
// el poate fi plecat din firmă și șters din utilizatori, iar un istoric care
// spune „modificat de (nimeni)” n-apără pe nimeni.
//
// Dacă scrierea istoricului cade, CADE TOATĂ SALVAREA — de-aia nu e prins în
// try/catch. O comandă schimbată fără urmă e mai rea decât una neschimbată:
// peste trei luni nimeni nu mai poate spune cine a pus 25.000 în loc de
// 20.000.
async function scrieIstoric(comandaId, user, schimbari) {
  if (!schimbari.length) return 0;
  const q = db.prepare(
    `INSERT INTO comenzi_istoric (comanda_id, utilizator_id, utilizator_nume, ce, vechi, nou)
     VALUES (?,?,?,?,?,?)`
  );
  for (const s of schimbari) {
    await q.run(comandaId, user ? user.id : null, user ? user.nume || user.email || "" : "", s.ce, s.vechi, s.nou);
  }
  return schimbari.length;
}

async function citesteIstoric(comandaId) {
  return await db
    .prepare("SELECT * FROM comenzi_istoric WHERE comanda_id = ? ORDER BY id DESC LIMIT 200")
    .all(comandaId)
    .catch(() => []);
}

function trimiteJson(ctx, status, obiect) {
  ctx.res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  ctx.res.end(JSON.stringify(obiect));
}

// Familiile cu caracteristicile lor, pentru panoul din linia de comandă.
//
// Se cheamă `./cod-produs` târziu, nu la încărcarea modulului: ambele module
// se înregistrează la pornire și o cerință încrucișată la vârf ar putea
// întoarce un obiect pe jumătate construit.
async function familiiPentruFormular() {
  const CP = require("./cod-produs");
  const fam = await CP.familii();
  const peFamilie = {};
  for (const f of fam) {
    peFamilie[f.id] = await CP.citesteCaracteristici(false, f.id);
    // Textul liber (furnizor, denumire) vine cu sugestiile lui: ce s-a mai
    // scris, ca același furnizor să nu intre în două feluri.
    for (const c of peFamilie[f.id]) if (c.fel === "text") c.sugestii = await CP.sugestiiText(c);
  }
  return K.familiiPentruPagina(fam, peFamilie);
}

// Stările comenzii și bara de pași stau în lib/comenzi-stari.js: le citește
// și depozitul, iar o a doua copie aici ar fi rămas în urmă la prima
// modificare. Vezi comentariul de acolo.
const stari = require("../lib/comenzi-stari");
const { STATUS_LABEL, poateFactura, bara: baraStatus } = stari;

// Moneda comenzii și unitățile cu care se lucrează. Moneda stă pe comandă, nu
// pe linie: o comandă în două monede n-are total, iar un total care nu se
// poate aduna n-ajută pe nimeni. Unitatea stă pe linie, fiindcă acolo se
// schimbă — aceeași folie se comandă și la rolă, și la kilogram.
const MONEDE = ["RON", "EUR", "USD"];
const UNITATI = ["buc", "kg", "ml", "mp", "rolă", "palet", "set", "litru", "tonă", "cutie", "bax"];
const SIMBOL = { RON: "lei", EUR: "€", USD: "$" };
const sumaIn = (v, moneda) =>
  Number(v || 0).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
  " " +
  (SIMBOL[moneda] || moneda || "lei");

// Prețul UNITAR se scrie altfel decât un total: ține până la patru zecimale.
//
// Cererea lui Vali, 27.10.2026. O pungă la 0,4235 lei nu încape în două
// zecimale — la 500.000 de bucăți, rotunjirea la 0,42 pierde 1.750 de lei pe
// o singură linie. Totalurile rămân pe două: sunt bani de încasat, nu prețuri.
const BNR = require("../lib/curs-bnr");
const LL = require("../lib/livrare-la");
const CST = require("../lib/comanda-stoc");
const CMO = require("../lib/comanda-mostre");
// Cum se arată și cum se citește prețul din câmp. Povestea — câmpul care
// primea doar 0.16005859375 și refuza 0,16 — e în lib/pret-camp.js.
const PC = require("../lib/pret-camp");

// Liniile cu marfă (produs și cantitate) al căror preț nu se poate citi.
// Câmpul are și „pattern", deci în mod normal browserul le oprește înainte să
// plece — dar ce vine prin HTTP nu se crede pe cuvânt. Un preț ghicit greșit
// e mai rău decât unul refuzat: „1.234,56" poate fi 1,23 sau 1.234,56, iar
// diferența e de o mie de ori.
function liniiCuPretRau(produsIds, cantitati, preturiCitite) {
  const rele = [];
  produsIds.forEach((id, i) => {
    if (parseInt(id, 10) && Number(cantitati[i] || 0) > 0 && !preturiCitite[i].ok) rele.push(i + 1);
  });
  if (!rele.length) return "";
  return (
    (rele.length === 1 ? `Prețul de pe linia ${rele[0]} nu e un număr` : `Prețurile de pe liniile ${rele.join(", ")} nu sunt numere`) +
    " pe care să le pot citi. Scrie zecimalele cu virgulă sau cu punct — de exemplu 0,16 — și fără separator de mii."
  );
}
// COMANDA FĂRĂ PREȚ NU SE MAI SALVEAZĂ (Vali, 18.12.2026): „să nu se mai poată băga comenzi fără preț".
// Fiecare linie cu produs și cantitate trebuie să aibă preț mai mare ca zero. Până acum câmpul gol
// trecea drept 0, iar comanda ajungea la depozit, la producție și la facturare fără valoare.
// Nu se cere preț la comanda de mostre (nu se facturează) și la cea pentru stocul propriu.
function liniiFaraPret(produsIds, cantitati, preturiCitite) {
  const fara = [];
  produsIds.forEach((id, i) => {
    const p = preturiCitite[i];
    if (parseInt(id, 10) && Number(cantitati[i] || 0) > 0 && p && p.ok && !(Number(p.valoare) > 0)) fara.push(i + 1);
  });
  if (!fara.length) return "";
  return (
    (fara.length === 1 ? `Linia ${fara[0]} nu are preț.` : `Liniile ${fara.join(", ")} nu au preț.`) +
    " O comandă nu se poate salva fără preț pe fiecare produs. Dacă sunt mostre, bifează „Comandă de mostre”."
  );
}
const pretIn = (v, moneda) => BNR.scriePret(v) + " " + (SIMBOL[moneda] || moneda || "lei");

// Termenul de plată pe pagina comenzii (Vali, 17.11.2026; lib/termen-plata.js).
// Comenzile de dinainte n-au termen copiat: pentru ele se spune că se ia din
// fișa clientului, în ziua facturii.
function celulaTermenPlata(c) {
  const pe = TP.normal(c.termen_plata_zile);
  const fisa = TP.normal(c.partener_termen);
  const mic = (t) => `<div style="font-size:12px;color:var(--text-muted)">${t}</div>`;
  if (pe !== null) return esc(TP.zileText(pe)) + mic("pe factură: scadența = data facturii + termen");
  if (fisa !== null) return esc(TP.zileText(fisa)) + mic("din fișa clientului, la facturare");
  return '<span style="color:var(--text-muted)">nedefinit</span>' + mic("factura pleacă fără scadență");
}

// ---- cursul comenzii (Vali, 17.11.2026; lib/curs-comanda.js) ---------------
//
// Cursurile BNR de azi pentru monedele în care se poate scrie o comandă.
async function cursuriAzi() {
  const azi = new Date().toISOString().slice(0, 10);
  const out = {};
  for (const m of MONEDE) {
    if (m === "RON") continue;
    const c = await require("./curs").laZiua(m, azi).catch(() => null);
    if (c && Number(c.valoare) > 0) out[m] = { valoare: Number(c.valoare), data: c.data || "" };
  }
  return out;
}

// Factura unei comenzi în altă monedă se scrie în lei, la cursul fixat pe
// comandă (lib/curs-comanda.js). Până pe 17.11.2026 ciorna lua prețurile în
// euro și le scria drept lei — o comandă de 1.000 € ieșea factură de 1.000 lei.
// Fără curs pe comandă nu se facturează: o cifră ghicită ar arăta ca una bună.
function facturaInLei(comanda) {
  const moneda = String(comanda.moneda || "RON").toUpperCase();
  if (moneda === "RON") return { ok: true, moneda, nota: "", pret: (p) => p };
  if (!(Number(comanda.curs_bnr) > 0)) return { ok: false, moneda };
  return {
    ok: true,
    moneda,
    nota: `Comandă în ${moneda}: prețurile sunt trecute în lei la cursul comenzii, ${CC.eticheta(comanda)}.`,
    pret: (p) => CC.pretInLei(p, comanda),
  };
}
function paginaFaraCurs(ctx, comanda, moneda) {
  return send(
    ctx.res,
    200,
    layout({
      user: ctx.user,
      title: "Comanda n-are curs",
      active: "/comenzi",
      body: `<h1>Comanda e în ${esc(moneda)} și n-are curs</h1>
        <p style="max-width:620px">Factura se scrie în lei, la cursul fixat pe comandă, iar comanda asta n-are unul
          (BNR-ul n-a răspuns când a fost plasată). Deschide „Modifică comanda", scrie cursul și salvează — apoi cere factura din nou.</p>
        <a class="btn" href="/comenzi/${comanda.id}/editare">Modifică comanda</a>
        <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a>`,
    })
  );
}

// Câmpul de curs din formularul comenzii. Ascuns la comenzile în lei.
// `valoare` = textul scris de om sau cursul de pe comandă; `atins` = e al
// omului, deci alegerea monedei nu-l rescrie.
function campCurs(v, atins) {
  const moneda = MONEDE.includes(String(v.moneda || "")) ? String(v.moneda) : "RON";
  const valoare = v.curs === null || v.curs === undefined ? "" : typeof v.curs === "string" ? v.curs : CC.scrie(v.curs);
  return `<label class="field" id="cmd-camp-curs"${moneda === "RON" ? ' style="display:none"' : ""}><span>Curs — lei pentru 1 <b class="cmd-m">${esc(moneda)}</b></span>
      <input type="text" inputmode="decimal" name="curs" id="cmd-curs" value="${esc(valoare)}" autocomplete="off"${atins ? ' data-atins="1"' : ""} style="width:100%">
      <small id="cmd-nota-curs" style="display:block;color:var(--text-muted);font-size:12px;margin-top:3px"></small>
    </label>`;
}

// Scriptul câmpului: propune BNR-ul zilei, spune cu cât diferă cursul scris.
function scriptCursComanda(bnr) {
  const date = JSON.stringify(bnr || {}).replace(/</g, "\\u003c");
  return `<script>
    (function () {
      var BNR = ${date};
      var sel = document.querySelector('select[name="moneda"]');
      var camp = document.getElementById("cmd-camp-curs");
      var inp = document.getElementById("cmd-curs");
      var nota = document.getElementById("cmd-nota-curs");
      if (!sel || !camp || !inp) return;
      function scrie(x) { return Number(x).toLocaleString("ro-RO", { minimumFractionDigits: 4, maximumFractionDigits: 4, useGrouping: false }); }
      function nr(v) { var t = String(v || "").trim().replace(",", "."); if (!t) return null; var n = Number(t); return isFinite(n) && n > 0 ? n : NaN; }
      function arata() {
        var m = sel.value;
        camp.style.display = m === "RON" ? "none" : "";
        document.querySelectorAll(".cmd-m").forEach(function (e) { e.textContent = m; });
        if (m === "RON" || !nota) return;
        var b = BNR[m], v = nr(inp.value);
        if (!b) { nota.textContent = "BNR n-are curs pentru " + m + " — scrie-l tu"; return; }
        var t = "BNR" + (b.data ? " din " + b.data : "") + ": " + scrie(b.valoare);
        if (v === null) t += " · lăsat gol, se ia BNR-ul";
        else if (isNaN(v)) t += " · cursul scris nu e un număr";
        else if (Math.abs(v - b.valoare) >= 0.00005) {
          var d = (v / b.valoare - 1) * 100;
          t += " · cursul vostru diferă cu " + (d > 0 ? "+" : "") + d.toLocaleString("ro-RO", { maximumFractionDigits: 2 }) + "%";
        }
        nota.textContent = t + ". Rămâne scris pe comandă.";
      }
      sel.addEventListener("change", function () {
        // Altă monedă = alt curs: cel vechi nu mai are ce căuta în câmp.
        var b = BNR[sel.value];
        inp.value = sel.value === "RON" || !b ? "" : scrie(b.valoare);
        inp.removeAttribute("data-atins");
        arata();
      });
      inp.addEventListener("input", function () { inp.setAttribute("data-atins", "1"); arata(); });
      if (sel.value !== "RON" && !inp.value && BNR[sel.value]) inp.value = scrie(BNR[sel.value].valoare);
      arata();
    })();
  </script>`;
}

// ------------------------------------------------------------------
// Anuntul de comanda noua
// ------------------------------------------------------------------
// Pe langa fluxul din ERP (comanda intra in lista depozitului), comanda pleaca
// si pe email: la biroul firmei, la Mihai si inapoi la agentul care a plasat-o,
// ca sa aiba dovada scrisa fara sa intre in aplicatie. Adresele stau in
// setari_app, deci se schimba din baza fara sa mai umblam prin cod.
// 09.10.2026: anunțul nu mai pleacă la office@, ci la comercial@ — cererea lui
// Vali. Restul adreselor rămân cum erau. Cine vrea altceva fără deploy pune
// cheia „comanda_noua_catre” în setari_app, care bate valoarea de aici.
const CATRE_IMPLICIT = "comercial@cashmachine.ro, mihai.mosneanu@cashmachine.ro";

function adreseDinText(text) {
  return String(text || "")
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
}

async function destinatariComandaNoua(agentEmail) {
  let brut = CATRE_IMPLICIT;
  try {
    const r = await db.prepare("SELECT valoare FROM setari_app WHERE cheie = 'comanda_noua_catre'").get();
    if (r && String(r.valoare || "").trim()) brut = r.valoare;
  } catch (e) {
    // setarea lipseste: ramanem pe adresele implicite
  }
  const lista = adreseDinText(brut);
  for (const a of adreseDinText(agentEmail)) lista.push(a);
  const vazute = new Set();
  return lista.filter((a) => {
    const k = a.toLowerCase();
    if (vazute.has(k)) return false;
    vazute.add(k);
    return true;
  });
}

async function expeditorEmail(user) {
  const mail = require("../lib/mail");
  const candidati = [];
  if (user && user.id) candidati.push(user.id);
  for (const r of await db
    .prepare("SELECT id FROM utilizatori WHERE activ = 1 AND smtp_host IS NOT NULL ORDER BY CASE WHEN rol = 'admin' THEN 0 ELSE 1 END, id")
    .all())
    candidati.push(r.id);
  for (const id of candidati) {
    const u = await db.prepare("SELECT * FROM utilizatori WHERE id = ?").get(id);
    const cfg = u && mail.configUtilizator(u);
    if (cfg) return { user: u, config: cfg };
  }
  return null;
}

async function anuntaComandaNoua(comandaId, user) {
  const mail = require("../lib/mail");
  const c = await db
    .prepare(
      `SELECT c.*, p.nume AS client, p.telefon AS client_telefon, p.email AS client_email, u.nume AS agent, u.email AS agent_email
         FROM comenzi c
         JOIN parteneri p ON p.id = c.partener_id
         LEFT JOIN utilizatori u ON u.id = c.agent_id
        WHERE c.id = ?`
    )
    .get(comandaId);
  if (!c) return { status: "esuat", eroare: "comanda nu a fost gasita" };

  const linii = await db
    .prepare(
      `SELECT cl.cantitate, cl.pret_unitar, cl.um, pr.denumire, pr.unitate_masura
         FROM comenzi_linii cl JOIN produse pr ON pr.id = cl.produs_id
        WHERE cl.comanda_id = ?`
    )
    .all(comandaId);
  const total = linii.reduce((s, l) => s + Number(l.cantitate) * Number(l.pret_unitar), 0);
  // Emailul scrie moneda comenzii, nu „lei” din reflex: o comandă în euro
  // anunțată în lei e o cifră greșită trimisă la trei oameni deodată.
  const lei = (v) => sumaIn(v, c.moneda);

  const subiect = `Comandă nouă ${c.numar ? c.numar + " " : ""}#${c.id} — ${c.client}`;
  const corp = [
    `Comandă nouă în ERP.`,
    ``,
    `Client:   ${c.client}${c.client_telefon ? " · " + c.client_telefon : ""}${c.client_email ? " · " + c.client_email : ""}`,
    `Agent:    ${c.agent || "—"}`,
    `Număr:    ${c.numar || "(fără număr)"} (id ${c.id})`,
    `Livrare cerută: ${c.data_livrare_ceruta || "—"}`,
    ``,
    `Produse:`,
    ...linii.map((l) => `  - ${l.denumire} — ${l.cantitate} ${l.um || l.unitate_masura || "buc"} × ${pretIn(l.pret_unitar, c.moneda)} = ${lei(Number(l.cantitate) * Number(l.pret_unitar))}`),
    ``,
    `Total fără TVA: ${lei(total)}`,
    c.observatii ? `\nObservații: ${c.observatii}` : "",
    ``,
    `Comanda: ${(process.env.ERP_URL || "https://erp-cashmachine-app.onrender.com").replace(/\/$/, "")}/comenzi/${c.id}`,
  ].join("\n");

  const catre = await destinatariComandaNoua(c.agent_email || (user && user.email));
  let status = "trimis";
  let eroare = null;
  if (!catre.length) {
    status = "esuat";
    eroare = "Nu e configurată nicio adresă pentru anunțul de comandă nouă.";
  } else {
    const exp = await expeditorEmail(user);
    if (!exp) {
      status = "esuat";
      eroare = "Niciun utilizator nu are contul de email configurat (Profilul meu → Email).";
    } else {
      try {
        await mail.trimite(exp.config, { catre, subiect, corp });
      } catch (e) {
        status = "esuat";
        eroare = e.message;
      }
    }
  }

  try {
    await db
      .prepare(
        `INSERT INTO emailuri (utilizator_id, partener_id, catre, subiect, corp, status, eroare)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(user && user.id ? user.id : null, c.partener_id, catre.join(", ") || "—", subiect, corp, status, eroare);
  } catch (e) {
    console.error("[comenzi] nu am putut scrie emailul in istoric:", e.message);
  }
  return { status, eroare, catre };
}

function asArray(v) {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

// Produsele pleacă o singură dată în pagină, ca date, nu ca mii de
// `<option>` clonate pe fiecare linie. Normalizarea pentru căutare se face
// în browser, la încărcare: un al doilea exemplar al fiecărei denumiri, scris
// în HTML, ar fi dublat degeaba pagina.
//
// MAX_REZULTATE ține lista scurtă. Fără el, o categorie cu 400 de articole
// desenează 400 de rânduri la fiecare literă tastată și câmpul se mișcă greu
// exact când omul scrie mai repede.
const MAX_REZULTATE = 40;

// Tabelul de linii al unei comenzi: filtrul de categorie, căutarea de produs
// și câmpurile de pe rând.
//
// Stă într-o funcție fiindcă îl desenează DOUĂ ecrane: comanda nouă și
// modificarea unei comenzi existente. Scris de două ori, al doilea ar fi rămas
// în urmă la prima schimbare — exact cum s-a întâmplat cu alte formulare din
// ERP — iar agentul ar fi avut panoul de produs configurat la plasare și nu și
// la corectură.
// `vechi` (la modificare): furnizorul scris deja pe fiecare produs al comenzii,
// ca Map produs_id → { cheie, eticheta }. Linia veche nu e oprită pentru un
// furnizor pe care nu i l-a cerut nimeni la plasare, iar ce avea rămâne.
// `peLinii`: fiecare rând își are moneda (comenzile în lei, adică toate cele
// noi). Fără el — comenzile vechi scrise într-o singură valută — rândul duce
// doar un câmp ascuns, ca listele din formular să rămână aliniate.
function blocLinii(produse, linii, { vechi, peLinii } = {}) {
  const categorii =[...new Set(produse.map((p) => String(p.categorie || "").trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "ro")
  );
  const faraCategorie = produse.some((p) => !String(p.categorie || "").trim());
  const optiuniCategorie = (aleasa) =>
    [`<option value="">— toate categoriile —</option>`]
      .concat(
        categorii.map(
          (c) => `<option value="${esc(c)}"${String(aleasa || "") === c ? " selected" : ""}>${esc(c)}</option>`
        )
      )
      .concat(faraCategorie ? [`<option value="\u0000"${String(aleasa || "") === "\u0000" ? " selected" : ""}>(fără categorie)</option>`] : [])
      .join("");

  const numeProdus = (id) => {
    const p = produse.find((x) => String(x.id) === String(id));
    return p ? p.denumire : "";
  };
  const categoriaProdusului = (id) => {
    const p = produse.find((x) => String(x.id) === String(id));
    return p ? String(p.categorie || "").trim() : "";
  };
  const unitateaProdusului = (id) => {
    const p = produse.find((x) => String(x.id) === String(id));
    return p ? String(p.unitate_masura || "").trim() : "";
  };

  // `data-eticheta` pe fiecare celulă: pe telefon rândul se desface în
  // cartelă, iar atunci capul de tabel nu se mai vede deasupra coloanelor.
  // Fără eticheta asta, agentul ar avea trei căsuțe de numere una sub alta
  // și nimic care să spună care e cantitatea și care e prețul. Regula de
  // desfacere e în blocul de stil din lineRowsScript.
  // Prețul. NU mai e <input type="number" step="0.0001">: acolo pasul se
  // numără de la valoarea cu care pornește câmpul, deci un preț de
  // 0.16005859375 făcea ca 0,16 să fie refuzat de browser — „vrea doar acea
  // valoare", cum a zis Vali. Câmp de text cu tastatura de cifre pe telefon,
  // virgula sau punctul ca zecimale, verificarea pe server. Detaliile, în
  // lib/pret-camp.js.
  //
  // `pret_exact[]` ține prețul din bază. Se golește când omul tastează în
  // câmp; dacă rămâne plin, omul n-a atins prețul și se păstrează exact cel
  // de dinainte — câmpul arată 0,1601, dar nu are voie să schimbe singur
  // prețul de pe 150.000 de bucăți.
  //
  // Cantitatea rămâne „number", dar cu step="any", din același motiv: o
  // cantitate cu multe zecimale (kilogramele calculate din metri, la stretch)
  // ar fi făcut ca orice cantitate rotundă să fie refuzată la modificare.
  const campPret = (l) => {
    const exact = l.pret_exact === undefined || l.pret_exact === null ? "" : String(l.pret_exact);
    const nota = PC.areZecimaleInPlus(exact)
      ? `<div class="pret-exact" title="Câmpul arată prețul rotunjit la 4 zecimale. Dacă nu-l atingi, rămâne exact cel din bază; dacă tastezi altul, se scrie cel tastat.">în bază: ${esc(PC.scrieExact(exact))}</div>`
      : "";
    return `<input type="text" class="camp-pret" inputmode="decimal" autocomplete="off" name="pret_unitar[]"
                     pattern="[0-9]+([.,][0-9]*)?|[.,][0-9]+" title="Prețul, cu virgulă sau punct — de exemplu 0,16"
                     value="${esc(PC.pretPentruCamp(l.pret_unitar))}" oninput="comenziPretAtins(this)">
            <input type="hidden" name="pret_exact[]" value="${esc(exact)}">${nota}`;
  };

  // Furnizorul liniei: câmpul ascuns pleacă mereu, câte unul pe rând, ca
  // listele din formular să rămână aliniate; lista de furnizori o desenează
  // JS-ul (comenziFurnizor), după ce află ce e pe stoc din produsul ales.
  const campFurnizor = (l) => {
    const v = vechi && l.produs_id ? vechi.get(Number(l.produs_id)) : null;
    const ales = l.furnizor_ales !== undefined && l.furnizor_ales !== null ? String(l.furnizor_ales) : v ? v.cheie : "";
    return `<input type="hidden" name="furnizor_ales[]" value="${esc(ales)}">
            <div class="furnizor-linie"${
              v ? ` data-produs-vechi="${esc(String(l.produs_id))}" data-furnizor-vechi="${esc(v.cheie)}" data-furnizor-vechi-nume="${esc(v.eticheta)}"` : ""
            }></div>`;
  };

  const randLinie = (l) => `<tr>
          <td data-eticheta="Categorie" style="min-width:130px">
            <select class="cat-produs" onchange="comenziFiltreaza(this)">${optiuniCategorie(categoriaProdusului(l.produs_id))}</select>
          </td>
          <td data-eticheta="Produs" style="min-width:230px">
            <span class="alege-produs" style="position:relative;display:block">
              <input type="hidden" name="produs_id[]" value="${esc(l.produs_id || "")}">
              <input type="search" class="cauta-produs" autocomplete="off" style="width:100%"
                     placeholder="scrie din cod sau denumire" value="${esc(numeProdus(l.produs_id))}"
                     oninput="comenziCauta(this)" onfocus="comenziCauta(this)">
              <div class="rezultate-produs" hidden></div>
            </span>
            <button type="button" class="link-btn configureaza-linie" onclick="comenziDeschideConfig(this)">
              sau configurează un produs nou (cod generat)
            </button>
            ${campFurnizor(l)}
          </td>
          <td data-eticheta="Cantitate"><input type="number" step="any" inputmode="decimal" name="cantitate[]" value="${esc(l.cantitate || "")}"></td>
          <td data-eticheta="UM"><input class="um-linie" name="um[]" list="comenzi-unitati" style="width:84px" placeholder="UM"
                     title="Unitatea vine din fișa produsului; se schimbă doar din Produse."${l.produs_id && (l.um || unitateaProdusului(l.produs_id)) ? ' readonly tabindex="-1" style="width:84px;background:var(--bg-subtle,#f2f4f7);color:var(--text-muted)"' : ""}
                     value="${esc(l.um || unitateaProdusului(l.produs_id))}"></td>
          <td data-eticheta="Preț unitar">${campPret(l)}</td>
          ${
            peLinii
              ? `<td data-eticheta="Moneda și curs">${ML.camp(l.moneda_linie, esc, l.curs_linie)}</td>`
              : `<td style="display:none"><input type="hidden" name="moneda_linie[]" value=""><input type="hidden" name="curs_linie[]" value=""></td>`
          }
          <td data-eticheta=""><button type="button" class="link-btn danger" onclick="comenziRemoveRow(this)">Șterge</button></td>
        </tr>`;

  const randuri = (Array.isArray(linii) && linii.length ? linii : [{}]).map(randLinie).join("");
  return `
      <table class="table lines-table">
        <thead><tr><th>Categorie</th><th>Produs</th><th style="min-width:110px">Cantitate</th><th style="min-width:96px">UM</th><th style="min-width:120px">Preț unitar</th>${peLinii ? '<th style="min-width:96px">Moneda și curs</th>' : '<th style="display:none"></th>'}<th></th></tr></thead>
        <tbody id="linii-body">${randuri}</tbody>
      </table>
      <button type="button" class="btn secondary small" onclick="comenziAddRow()">+ Adaugă linie</button>`;
}

// Stocul de sub fiecare produs, în căutarea de pe comandă. Vali, 09.11.2026,
// cu poza listei: „aici vreau să fie mic jos și stocul pe produsul respectiv".
// Aceleași cifre ca „Stoc la zi" (lib/stoc-produse.js): stocul din CT-Park și
// cât e liber după comenzi și rezervări. Dacă nu se poate citi, căutarea merge
// mai departe fără el — o comandă nu se oprește pentru un rând de informație.
async function stocPentruCautare() {
  try {
    const SP = require("../lib/stoc-produse");
    await require("../lib/rezervari-agenti").actualizeaza();
    const m = new Map();
    for (const r of await SP.citeste({ vedeTot: false })) if (r.produs_id) m.set(Number(r.produs_id), SP.textScurt(r));
    return m;
  } catch (e) {
    console.error("[comenzi] stocul pentru căutare:", e.message);
    return new Map();
  }
}

function lineRowsScript(produse, familii, eAdmin, stocuri) {
  const date = (produse || []).map((p) => {
    // Produsul fără nimic în CT-Park nu primește text: „fără stoc" îl scrie
    // pagina, ca lista de patru mii de produse să nu care același text de
    // patru mii de ori.
    const st = stocuri && typeof stocuri.get === "function" ? stocuri.get(Number(p.id)) : null;
    return [
      p.id,
      String(p.cod || ""),
      String(p.denumire || ""),
      Number(p.pret_vanzare || 0),
      String(p.categorie || "").trim(),
      "", // locul cheii de căutare, umplută mai jos
      String(p.unitate_masura || "").trim(),
      st && st.fel !== "gol" ? st.text : "",
      st && st.fel !== "gol" ? st.fel : "",
      p.cod_vechi ? 1 : 0, // cod vechi fără stoc: se vede la alegere, cu „nu selecta”
    ];
  });
  return `<script>
    var COMENZI_PRODUSE = ${JSON.stringify(date).replace(/</g, "\\u003c")};
    var COMENZI_MAX = ${MAX_REZULTATE};
    var COMENZI_FAMILII = ${JSON.stringify(familii || []).replace(/</g, "\\u003c")};
    var COMENZI_ADMIN = ${eAdmin ? "true" : "false"};
    // Prețul scris în câmp: aceeași funcție ca pe server (lib/pret-camp.js),
    // pusă aici ca text, ca prețul completat din nomenclator să arate exact
    // ca cel desenat de server — cel mult 4 zecimale, cu virgulă.
    var comenziPretPentruCamp = ${PC.pretPentruCamp.toString()};
    // Omul a tastat în câmpul de preț: prețul exact din bază nu mai contează,
    // de acum se scrie ce a tastat el. Nota „în bază: ..." dispare odată cu el.
    function comenziPretAtins(camp) {
      var celula = camp.closest('td');
      if (!celula) return;
      var exact = celula.querySelector('input[name="pret_exact[]"]');
      if (exact) exact.value = '';
      var nota = celula.querySelector('.pret-exact');
      if (nota) nota.remove();
    }
    // Completarea automată din nomenclator e tot o schimbare de preț, chiar
    // dacă n-a tastat-o omul.
    function comenziPunePret(camp, valoare) {
      camp.value = comenziPretPentruCamp(valoare);
      comenziPretAtins(camp);
      // Prețul pus de aici vine din nomenclator, deci e în lei: și moneda
      // rândului trece pe lei.
      var r = camp.closest ? camp.closest('tr') : null;
      var m = r ? r.querySelector('select.moneda-linie') : null;
      if (m) { m.value = 'RON'; if (window.comenziMonedaLinie) window.comenziMonedaLinie(m, true); }
    }
    (function () {
      var fara = function (s) {
        return String(s || '').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
      };
      COMENZI_PRODUSE.forEach(function (p) { p[5] = fara(p[1] + ' ' + p[2]); });
      window.comenziFaraDiacritice = fara;
    })();

    function comenziRand(el) { return el.closest('tr'); }

    // Lista de rezultate stă pe „fixed”, nu pe „absolute”.
    //
    // Pe „absolute” se desena corect, dar se vedea doar o dungă de câțiva
    // pixeli: rândul e o celulă de tabel, iar undeva deasupra există un
    // overflow pentru derularea pe orizontală. Orice strămoș cu overflow
    // taie un element poziționat absolut, oricât de mare i-ar fi z-index-ul.
    // „Fixed” îl scoate din tabel cu totul, iar poziția o calculăm noi din
    // dreptunghiul câmpului. Prețul: trebuie repusă la derulare și la
    // redimensionare, de-aia cele două ascultători de mai jos.
    function comenziAseaza(cutie, input) {
      var r = input.getBoundingClientRect();
      var subSpatiu = window.innerHeight - r.bottom - 8;
      cutie.style.left = r.left + 'px';
      cutie.style.width = r.width + 'px';
      // Dacă nu încape dedesubt, o punem deasupra câmpului.
      if (subSpatiu < 140 && r.top > subSpatiu) {
        cutie.style.top = 'auto';
        cutie.style.bottom = (window.innerHeight - r.top + 4) + 'px';
        cutie.style.maxHeight = Math.max(120, r.top - 12) + 'px';
      } else {
        cutie.style.bottom = 'auto';
        cutie.style.top = (r.bottom + 4) + 'px';
        cutie.style.maxHeight = Math.max(120, subSpatiu) + 'px';
      }
    }
    function comenziReaseaza() {
      document.querySelectorAll('.rezultate-produs').forEach(function (cutie) {
        if (cutie.hidden) return;
        var input = cutie.parentNode.querySelector('.cauta-produs');
        if (input) comenziAseaza(cutie, input);
      });
    }
    window.addEventListener('scroll', comenziReaseaza, true);
    window.addEventListener('resize', comenziReaseaza);

    // Filtrul de categorie: golește produsul ales dacă nu mai e în categorie,
    // ca să nu rămână pe linie un articol care contrazice filtrul de deasupra.
    function comenziFiltreaza(select) {
      var rand = comenziRand(select);
      var cautare = rand.querySelector('.cauta-produs');
      var ascuns = rand.querySelector('input[name="produs_id[]"]');
      if (ascuns && ascuns.value) {
        var ales = COMENZI_PRODUSE.find(function (p) { return String(p[0]) === String(ascuns.value); });
        var cat = select.value === '\\u0000' ? '' : select.value;
        if (ales && select.value && ales[4] !== cat) { ascuns.value = ''; cautare.value = ''; comenziFurnizor(rand); }
      }
      cautare.focus();
      comenziCauta(cautare);
    }

    function comenziCauta(input) {
      var rand = comenziRand(input);
      var cutie = rand.querySelector('.rezultate-produs');
      var catSel = rand.querySelector('.cat-produs');
      var cat = catSel ? catSel.value : '';
      var q = window.comenziFaraDiacritice(input.value).trim();
      var gasite = [];
      for (var i = 0; i < COMENZI_PRODUSE.length && gasite.length < COMENZI_MAX; i++) {
        var p = COMENZI_PRODUSE[i];
        if (cat === '\\u0000') { if (p[4]) continue; }
        else if (cat && p[4] !== cat) continue;
        if (q && p[5].indexOf(q) === -1) continue;
        gasite.push(p);
      }
      if (!gasite.length) {
        cutie.innerHTML = '<div class="rezultat-gol">Niciun produs aici. Schimbă categoria sau scrie altceva.</div>' +
                          comenziButonNou(input.value);
        cutie.hidden = false;
        comenziAseaza(cutie, input);
        return;
      }
      cutie.innerHTML = gasite.map(function (p) {
        var cod = p[1] ? '<span class="rezultat-cod">' + p[1] + '</span> ' : '';
        var catTxt = p[4] ? '<span class="rezultat-cat">' + p[4] + '</span>' : '';
        // Stocul, mic, sub produs (Stoc la zi: CT-Park, cât e liber).
        var stocTxt = '<span class="rezultat-stoc rezultat-stoc-' + (p[8] || 'gol') + '">' +
                      comenziEscHtml(p[7] || 'fără stoc în CT-Park') + '</span>';
        var vechiTxt = p[9] ? ' <span class="rezultat-cod-vechi" style="color:#b42318;font-weight:600;font-size:12px">COD VECHI — nu selecta</span>' : '';
        return '<button type="button" class="rezultat-produs" data-id="' + p[0] + '" data-pret="' + p[3] +
               '" onclick="comenziAlege(this)">' + cod + p[2] + vechiTxt + ' ' + catTxt + stocTxt + '</button>';
      }).join('') + comenziButonNou(input.value);
      cutie.hidden = false;
      comenziAseaza(cutie, input);
    }

    // „+ Produs nou — configurează-l”
    //
    // Butonul apare si cand lista ARE rezultate, nu doar cand e goala: cazul
    // real e tocmai acela in care se vad patru benzi adezive si niciuna nu e
    // aia ceruta. Daca ar aparea doar pe lista goala, omul ar trebui sa scrie
    // intentionat o prostie ca sa ajunga la el.
    //
    // 27.10.2026, cererea lui Vali: agentul NU mai poate adauga un produs doar
    // cu o denumire tastata. Alege familia si completeaza caracteristicile
    // obligatorii, iar codul si denumirea se scriu singure. Altfel intrau in
    // nomenclator „punga curier 35x45” si „Punga Curier 350x450” ca doua
    // produse diferite, si stocul se rupea in doua.
    //
    // Adminul pastreaza si calea veche, pentru ce nu intra in nicio familie
    // (consumabile, marfa de revanzare) — dar constient, nu din reflex.
    function comenziEscHtml(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function comenziButonNou(q) {
      var t = String(q || '').trim();
      var b = '';
      if (COMENZI_FAMILII.length) {
        b += '<button type="button" class="rezultat-nou" onclick="comenziDeschideConfig(this)">' +
             '+ Produs nou — configurează-l</button>';
      }
      if (COMENZI_ADMIN && t.length >= 3) {
        b += '<button type="button" class="rezultat-nou rezultat-nou-liber" onclick="comenziProdusNou(this)">' +
             '+ Adaugă „' + comenziEscHtml(t) + '” ca produs liber (doar admin)</button>';
      }
      return b;
    }

    // ---- Produsul configurat ------------------------------------------------
    //
    // Panoul sta pe un rand al lui sub linie, nu intr-o fereastra: agentul
    // trebuie sa vada in acelasi timp cantitatea si pretul pe care le-a scris.
    //
    // Campurile NU au atribut name. Produsul se scrie prin fetch, iar comanda
    // duce mai departe doar id-ul lui. Asa nu exista doua drumuri prin care un
    // produs poate intra in baza — unul cu verificari, altul fara.
    function comenziPanou(rand) {
      var urm = rand.nextElementSibling;
      return (urm && urm.classList.contains('rand-config')) ? urm : null;
    }

    function comenziDeschideConfig(btn) {
      var rand = comenziRand(btn);
      var cutie = rand.querySelector('.rezultate-produs');
      if (cutie) cutie.hidden = true;
      if (comenziPanou(rand)) { comenziPanou(rand).hidden = false; return; }

      var tr = document.createElement('tr');
      tr.className = 'rand-config';
      var td = document.createElement('td');
      td.colSpan = 6;
      td.innerHTML =
        '<div class="config-produs">' +
          '<div class="config-sus">' +
            '<label>Familia de produse ' +
              '<select class="config-familie" onchange="comenziCampuri(this)">' +
                '<option value="">— alege familia —</option>' +
                COMENZI_FAMILII.map(function (f) {
                  return '<option value="' + f.id + '">' + comenziEscHtml(f.nume) + '</option>';
                }).join('') +
              '</select>' +
            '</label>' +
            '<button type="button" class="link-btn" onclick="comenziInchideConfig(this)">Renunță</button>' +
          '</div>' +
          '<div class="config-campuri"></div>' +
          '<div class="config-jos">' +
            '<div class="config-cod">—</div>' +
            '<div class="config-den"></div>' +
            '<div class="config-avertisment"></div>' +
          '</div>' +
          '<button type="button" class="btn small config-ia" disabled onclick="comenziIaProdusul(this)">Pune produsul pe comandă</button>' +
        '</div>';
      tr.appendChild(td);
      rand.parentNode.insertBefore(tr, rand.nextSibling);
      tr.querySelector('.config-familie').focus();
    }

    function comenziInchideConfig(el) {
      var tr = el.closest('tr.rand-config');
      if (tr) tr.remove();
    }

    // Campurile familiei alese. Obligatoriile sunt marcate si in pagina, nu
    // doar refuzate la final: agentul trebuie sa vada de la inceput ce i se
    // cere, nu dupa ce apasa butonul.
    function comenziCampuri(sel) {
      var panou = sel.closest('.config-produs');
      var gazda = panou.querySelector('.config-campuri');
      var f = COMENZI_FAMILII.find(function (x) { return String(x.id) === String(sel.value); });
      gazda.innerHTML = '';
      if (!f) { comenziPreview(panou); return; }
      f.campuri.forEach(function (c) {
        // Furnizorul nu e o caracteristică a produsului comandat: îl alegi pe
        // linie, dacă produsul e pe stoc, altfel îl alege producția.
        if (c.furnizor) {
          var nota = document.createElement('div');
          nota.className = 'config-camp config-furnizor-nota';
          nota.innerHTML = '<span>' + comenziEscHtml(c.nume) + '</span>' +
            '<span class="ajutor-greutate">nu se alege aici: pe linie, dacă produsul e pe stoc, altfel în producție</span>';
          gazda.appendChild(nota);
          return;
        }
        var w = document.createElement('label');
        w.className = 'config-camp' + (c.obligatoriu ? ' obligatoriu' : '');
        var eticheta = comenziEscHtml(c.nume) + (c.um ? ' (' + comenziEscHtml(c.um) + ')' : '') +
                       (c.obligatoriu ? ' <span class="steluta">*</span>' : '');
        var intrare;
        if (c.fel === 'text') {
          var dl = 'dl-config-' + c.id + '-' + Math.random().toString(36).slice(2, 7);
          intrare = '<input type="text" class="config-val" data-id="' + c.id + '" maxlength="120" autocomplete="off" list="' + dl + '"' +
                    ' title="În cod intră primele ' + (c.litere || 3) + ' litere">' +
                    '<datalist id="' + dl + '">' + (c.sugestii || []).map(function (v) {
                      return '<option value="' + comenziEscHtml(v) + '">';
                    }).join('') + '</datalist>';
        } else if (c.fel === 'numar') {
          intrare = '<input type="number" step="any" class="config-val" data-id="' + c.id + '"' +
                    (c.min != null ? ' min="' + c.min + '"' : '') +
                    (c.max != null ? ' max="' + c.max + '"' : '') + '>';
        } else {
          intrare = '<select class="config-val" data-id="' + c.id + '"><option value="">—</option>' +
                    c.valori.map(function (v) {
                      return '<option value="' + comenziEscHtml(v) + '">' + comenziEscHtml(v) + '</option>';
                    }).join('') + '</select>';
        }
        w.innerHTML = '<span>' + eticheta + '</span>' + intrare;
        gazda.appendChild(w);
      });
      // Greutatea ↔ lungimea, la familiile cu lățime fixă (folia stretch).
      //
      // Cererea lui Vali, 27.10.2026: „dacă completează greutatea se
      // calculează automat lungimea, iar dacă completează lungimea se
      // calculează automat greutatea". Lățimea e mereu 50 cm, densitatea
      // foliei 0,918 g/cm³ — de unde iese 0,000459 kg pe metru și micron.
      //
      // Greutatea NU intră în cod și nu se trimite nicăieri: e doar felul în
      // care omul știe marfa. În cod intră tot lungimea.
      if (f.conversie) {
        var cv = f.conversie;
        var cmp = function (id) { return gazda.querySelector('.config-val[data-id="' + id + '"]'); };
        var kgInput;
        if (cv.greutate_id && cmp(cv.greutate_id)) {
          // Familia are deja câmpul ei de greutate — pe ăla îl legăm, nu
          // desenăm al doilea. Două căsuțe de greutate una sub alta ar fi
          // însemnat că omul o completează pe care nimerește, iar în cod ar
          // intra alta decât cea calculată.
          kgInput = cmp(cv.greutate_id);
          kgInput.classList.add('camp-greutate');
          var et = kgInput.parentNode.querySelector('span');
          if (et && et.innerHTML.indexOf('ajutor-greutate') === -1) {
            et.innerHTML += ' <span class="ajutor-greutate">se leagă de lungime</span>';
          }
        } else {
          var w = document.createElement('label');
          w.className = 'config-camp config-greutate';
          w.innerHTML = '<span>Greutate (kg) <span class="ajutor-greutate">se leagă de lungime</span></span>' +
                        '<input type="number" step="0.001" min="0" class="camp-greutate" autocomplete="off">';
          gazda.appendChild(w);
          kgInput = w.querySelector('.camp-greutate');
        }
        var seScrie = false; // ca sa nu se cheme unul pe altul la nesfarsit
        var dinLungime = function () {
          if (seScrie) return;
          var L = Number(cmp(cv.lungime_id) && cmp(cv.lungime_id).value);
          var g = Number(cmp(cv.grosime_id) && cmp(cv.grosime_id).value);
          if (!(L > 0) || !(g > 0)) return;
          seScrie = true;
          kgInput.value = Math.round(L * g * cv.kg_pe_metru_micron * 1000) / 1000;
          seScrie = false;
        };
        var dinGreutate = function () {
          if (seScrie) return;
          var kg = Number(kgInput.value);
          var g = Number(cmp(cv.grosime_id) && cmp(cv.grosime_id).value);
          if (!(kg > 0) || !(g > 0)) return;
          seScrie = true;
          var L = cmp(cv.lungime_id);
          // Lungimea se rotunjeste la metru: nimeni nu taie folie la
          // centimetru, iar „287,4316" pe o comanda arata a precizie care nu
          // exista.
          if (L) { L.value = Math.round(kg / (g * cv.kg_pe_metru_micron)); }
          seScrie = false;
          comenziCereIntarziat(panou);
        };
        kgInput.addEventListener('input', dinGreutate);
        var cl = cmp(cv.lungime_id);
        var cg = cmp(cv.grosime_id);
        if (cl) cl.addEventListener('input', dinLungime);
        // Grosimea schimbata rescrie greutatea, nu lungimea: lungimea e ce-a
        // ales omul, greutatea e ce iese din ea.
        if (cg) cg.addEventListener('input', dinLungime);
      }

      gazda.querySelectorAll('.config-val').forEach(function (el) {
        el.addEventListener('input', function () { comenziCereIntarziat(panou); });
        el.addEventListener('change', function () { comenziCereIntarziat(panou); });
      });
      comenziPreview(panou);
    }

    var comenziCeas = null;
    function comenziCereIntarziat(panou) {
      clearTimeout(comenziCeas);
      comenziCeas = setTimeout(function () { comenziPreview(panou); }, 200);
    }

    function comenziAlegerile(panou) {
      var sel = panou.querySelector('.config-familie');
      var corp = { familie: sel ? sel.value : '' };
      panou.querySelectorAll('.config-val').forEach(function (el) {
        if (String(el.value).trim() !== '') corp['c_' + el.getAttribute('data-id')] = el.value;
      });
      return corp;
    }

    // Previzualizarea cheama ACEEASI functie de pe server ca salvarea. Daca ar
    // fi calculata in browser, ecranul ar putea spune „gata” iar serverul
    // „lipseste grosimea” — si nimeni n-ar sti pe cine sa creada.
    function comenziPreview(panou) {
      var cod = panou.querySelector('.config-cod');
      var den = panou.querySelector('.config-den');
      var av = panou.querySelector('.config-avertisment');
      var btn = panou.querySelector('.config-ia');
      var corp = comenziAlegerile(panou);
      if (!corp.familie) { cod.textContent = '—'; den.textContent = ''; av.textContent = ''; btn.disabled = true; return; }
      fetch('/comenzi/produs-configurat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corp)
      })
        .then(function (r) { return r.json(); })
        .then(function (x) {
          cod.textContent = x.cod || '—';
          den.textContent = x.denumire || '';
          av.textContent = x.rezumat || '';
          av.className = 'config-avertisment' + (x.exista ? ' e-vechi' : '');
          btn.disabled = !x.sePoate;
          btn.textContent = x.exista ? 'Pune produsul existent pe comandă' : 'Pune produsul pe comandă';
        })
        .catch(function () { av.textContent = 'Nu am putut verifica codul. Verifică legătura.'; });
    }

    function comenziIaProdusul(btn) {
      var panou = btn.closest('.config-produs');
      var trConfig = btn.closest('tr.rand-config');
      var rand = trConfig.previousElementSibling;
      var umInput = rand.querySelector('.um-linie');
      var corp = comenziAlegerile(panou);
      corp.um = umInput ? umInput.value.trim() : '';
      var av = panou.querySelector('.config-avertisment');
      btn.disabled = true;
      var textInitial = btn.textContent;
      btn.textContent = 'Se scrie…';
      fetch('/comenzi/produs-configurat/creeaza', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corp)
      })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (!res.ok || !res.d || !res.d.id) {
            btn.disabled = false; btn.textContent = textInitial;
            av.textContent = (res.d && res.d.eroare) || 'Nu am putut pune produsul. Încearcă din nou.';
            return;
          }
          var d = res.d;
          if (!COMENZI_PRODUSE.some(function (x) { return String(x[0]) === String(d.id); })) {
            var p = [d.id, d.cod || '', d.denumire, Number(d.pret || 0), d.categorie || '', '', d.um || ''];
            p[5] = window.comenziFaraDiacritice(p[1] + ' ' + p[2]);
            COMENZI_PRODUSE.push(p);
          }
          rand.querySelector('input[name="produs_id[]"]').value = d.id;
          rand.querySelector('.cauta-produs').value = (d.cod ? d.cod + ' — ' : '') + d.denumire;
          comenziUmDinProdus(umInput, d.um);
          trConfig.remove();
          comenziFurnizor(rand);
          var cant = rand.querySelector('input[name="cantitate[]"]');
          if (cant && !cant.value) cant.focus();
        })
        .catch(function () {
          btn.disabled = false; btn.textContent = textInitial;
          av.textContent = 'Nu am putut pune produsul. Verifică legătura și încearcă din nou.';
        });
    }

    // Ce scrie omul nu se interpoleaza in cod: butonul nu poarta denumirea cu
    // el, o citeste din campul randului in momentul apasarii.
    function comenziProdusNou(btn) {
      var rand = comenziRand(btn);
      var cautare = rand.querySelector('.cauta-produs');
      var catSel = rand.querySelector('.cat-produs');
      var umInput = rand.querySelector('.um-linie');
      var cutie = rand.querySelector('.rezultate-produs');
      var denumire = cautare.value.trim();
      if (denumire.length < 3) return;
      var cat = (catSel && catSel.value && catSel.value !== '\\u0000') ? catSel.value : '';

      btn.disabled = true;
      var textInitial = btn.textContent;
      btn.textContent = 'Se adaugă…';
      var opreste = function (mesaj) {
        btn.disabled = false;
        btn.textContent = textInitial;
        var av = cutie.querySelector('.rezultat-eroare');
        if (!av) { av = document.createElement('div'); av.className = 'rezultat-eroare'; cutie.appendChild(av); }
        av.textContent = mesaj;
      };

      fetch('/produse/rapid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ denumire: denumire, categorie: cat, um: umInput ? umInput.value.trim() : '' })
      })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (!res.ok || !res.d || !res.d.id) {
            return opreste((res.d && res.d.eroare) || 'Nu am putut adăuga produsul. Încearcă din nou.');
          }
          var d = res.d;
          // Intra si in lista din pagina, ca sa fie gasibil pe celelalte randuri
          // fara reincarcare. Fara asta, doua linii cu acelasi produs nou ar
          // insemna doua apasari si doua cautari in baza.
          if (!COMENZI_PRODUSE.some(function (x) { return String(x[0]) === String(d.id); })) {
            var p = [d.id, d.cod || '', d.denumire, Number(d.pret || 0), d.categorie || '', '', d.um || ''];
            p[5] = window.comenziFaraDiacritice(p[1] + ' ' + p[2]);
            COMENZI_PRODUSE.push(p);
          }
          rand.querySelector('input[name="produs_id[]"]').value = d.id;
          cautare.value = d.denumire;
          comenziFurnizor(rand);
          comenziUmDinProdus(umInput, d.um);
          var pretInput = rand.querySelector('input[name="pret_unitar[]"]');
          if (pretInput && !pretInput.value && Number(d.pret) > 0) comenziPunePret(pretInput, d.pret);
          cutie.hidden = true;
          var cant = rand.querySelector('input[name="cantitate[]"]');
          if (cant && !cant.value) cant.focus();
        })
        .catch(function () { opreste('Nu am putut adăuga produsul. Verifică legătura și încearcă din nou.'); });
    }

    // Pune unitatea produsului pe linie și închide câmpul; fără unitate pe produs, câmpul rămâne de scris.
    function comenziUmDinProdus(umInput, um) {
      if (!umInput) return;
      if (um) {
        umInput.value = um; umInput.readOnly = true; umInput.tabIndex = -1;
        umInput.style.background = 'var(--bg-subtle,#f2f4f7)'; umInput.style.color = 'var(--text-muted)';
      } else {
        umInput.readOnly = false; umInput.tabIndex = 0; umInput.style.background = ''; umInput.style.color = '';
      }
    }

    function comenziAlege(btn) {
      var rand = comenziRand(btn);
      var id = btn.getAttribute('data-id');
      var pret = btn.getAttribute('data-pret');
      var p = COMENZI_PRODUSE.find(function (x) { return String(x[0]) === String(id); });
      rand.querySelector('input[name="produs_id[]"]').value = id;
      rand.querySelector('.cauta-produs').value = p ? p[2] : '';
      rand.querySelector('.rezultate-produs').hidden = true;
      var pretInput = rand.querySelector('input[name="pret_unitar[]"]');
      if (pretInput && pret && !pretInput.value) comenziPunePret(pretInput, pret);
      // Unitatea e cea din fișa produsului și nu se schimbă de aici (Vali,
      // 23.12.2026): se schimbă doar din Produse. Produsul fără unitate în
      // fișă lasă câmpul liber.
      var umInput = rand.querySelector('.um-linie');
      comenziUmDinProdus(umInput, p && p[6]);
      comenziFurnizor(rand);
      var cant = rand.querySelector('input[name="cantitate[]"]');
      if (cant && !cant.value) cant.focus();
    }

    // ---- Furnizorul liniei ----------------------------------------------
    //
    // Vali, 06.11.2026: „furnizor obligatoriu doar dacă găsește produsul în
    // stoc, altfel să fie pusă fără, și furnizorul se alocă când se alocă
    // materialul în producție". După ce se alege produsul, serverul spune ce
    // furnizori are pe paleții din CT-Park; dacă are, lista e obligatorie.
    // Altfel rămâne doar o notă și linia pleacă fără furnizor.
    //
    // „pastreaza": la încărcarea paginii alegerea scrisă deja rămâne; la
    // schimbarea produsului se golește — era a altui produs.
    function comenziFurnizor(rand, pastreaza) {
      var gazda = rand.querySelector('.furnizor-linie');
      var ascuns = rand.querySelector('input[name="furnizor_ales[]"]');
      var produs = rand.querySelector('input[name="produs_id[]"]');
      if (!gazda || !ascuns || !produs) return;
      var id = String(produs.value || '');
      if (!pastreaza) ascuns.value = '';
      gazda.setAttribute('data-produs', id);
      if (!id) { gazda.innerHTML = ''; ascuns.value = ''; return; }
      gazda.innerHTML = '<span class="furnizor-nota">se verifică stocul…</span>';
      fetch('/comenzi/furnizori-stoc?produs=' + encodeURIComponent(id), { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.json(); })
        .then(function (s) {
          // Între timp s-a ales alt produs pe rând: răspunsul ăsta nu mai e al lui.
          if (gazda.getAttribute('data-produs') !== id) return;
          comenziDeseneazaFurnizor(rand, s);
        })
        .catch(function () {
          if (gazda.getAttribute('data-produs') !== id) return;
          gazda.innerHTML = '<span class="furnizor-nota">Nu am putut verifica stocul. Dacă e pe stoc, salvarea îți cere furnizorul.</span>';
        });
    }

    function comenziDeseneazaFurnizor(rand, s) {
      var gazda = rand.querySelector('.furnizor-linie');
      var ascuns = rand.querySelector('input[name="furnizor_ales[]"]');
      var produs = rand.querySelector('input[name="produs_id[]"]').value;
      var vechi = gazda.getAttribute('data-furnizor-vechi') || '';
      var vechiNume = gazda.getAttribute('data-furnizor-vechi-nume') || '';
      // Linia care era deja pe comandă, cu același produs (la modificare).
      var eVeche = String(gazda.getAttribute('data-produs-vechi') || '') === String(produs);
      if (!s || !s.relevant) { gazda.innerHTML = ''; ascuns.value = eVeche ? vechi : ''; return; }
      var notaVeche = eVeche && vechi
        ? '<span class="furnizor-nota">Pe linie: <b>' + comenziEscHtml(vechiNume) + '</b></span>'
        : '';
      if (!s.cere) {
        ascuns.value = eVeche ? vechi : '';
        gazda.innerHTML = notaVeche + '<span class="furnizor-nota">' + comenziEscHtml(s.mesaj || '') + '</span>';
        return;
      }
      var ales = ascuns.value || (eVeche ? vechi : '');
      var cant = function (o) {
        return Number(o.cantitate).toLocaleString('ro-RO', { maximumFractionDigits: 3 }) + (o.um ? ' ' + o.um : '');
      };
      var optiuni = s.optiuni.slice();
      // Furnizorul scris deja pe linie, chiar dacă paleții lui au plecat între
      // timp: rămâne de ales, ca o modificare de cantitate să nu-l piardă.
      if (eVeche && vechi && !optiuni.some(function (o) { return o.cheie === vechi; })) {
        optiuni.unshift({ cheie: vechi, nume: vechiNume + ' (ales înainte)', cantitate: null });
      }
      var html = '<option value="">— alege furnizorul —</option>' + optiuni.map(function (o) {
        return '<option value="' + comenziEscHtml(o.cheie) + '"' + (o.cheie === ales ? ' selected' : '') + '>' +
          comenziEscHtml(o.nume) + (o.cantitate === null ? '' : ' — ' + comenziEscHtml(cant(o)) + ' pe stoc') + '</option>';
      }).join('');
      gazda.innerHTML =
        '<label class="furnizor-camp"><span>Furnizor <span class="steluta">*</span></span>' +
          '<select class="furnizor-select"' + (eVeche ? '' : ' required') + '>' + html + '</select></label>' +
        '<span class="furnizor-nota">' + comenziEscHtml(s.mesaj || '') + '</span>';
      var sel = gazda.querySelector('select');
      ascuns.value = sel.value;
      sel.addEventListener('change', function () { ascuns.value = sel.value; });
    }

    // La deschiderea paginii: rândurile cu produs (comanda modificată, sau
    // formularul întors cu o eroare) își află furnizorii de pe stoc.
    document.querySelectorAll('#linii-body tr:not(.rand-config)').forEach(function (rand) {
      var p = rand.querySelector('input[name="produs_id[]"]');
      if (p && p.value) comenziFurnizor(rand, true);
    });

    // Click în afară: lista se închide, dar produsul ales rămâne. Dacă omul a
    // scris ceva și n-a apăsat pe nimic, textul se șterge — altfel ar rămâne
    // pe ecran o denumire pe jumătate scrisă lângă o linie fără produs.
    document.addEventListener('click', function (e) {
      document.querySelectorAll('.alege-produs').forEach(function (sp) {
        if (sp.contains(e.target)) return;
        sp.querySelector('.rezultate-produs').hidden = true;
        var ascuns = sp.querySelector('input[name="produs_id[]"]');
        var cautare = sp.querySelector('.cauta-produs');
        if (!ascuns.value) cautare.value = '';
      });
    });

    function comenziAddRow() {
      var tbody = document.getElementById('linii-body');
      // Prima linie de MARFA, nu primul rand: sub ea poate sta un panou de
      // configurare deschis, iar clonarea lui ar scoate un al doilea panou
      // legat de linia gresita.
      var sursa = tbody.querySelector('tr:not(.rand-config)');
      var clone = sursa.cloneNode(true);
      clone.querySelectorAll('input').forEach(function (el) { el.value = ''; });
      clone.querySelectorAll('select').forEach(function (el) { el.selectedIndex = 0; });
      var cutie = clone.querySelector('.rezultate-produs');
      if (cutie) { cutie.innerHTML = ''; cutie.hidden = true; }
      // Nota „în bază: ..." e a liniei copiate, nu a celei noi.
      clone.querySelectorAll('.pret-exact').forEach(function (el) { el.remove(); });
      // La fel furnizorul: lista, nota și ce era scris pe linia veche.
      clone.querySelectorAll('.furnizor-linie').forEach(function (el) {
        el.innerHTML = '';
        ['data-produs', 'data-produs-vechi', 'data-furnizor-vechi', 'data-furnizor-vechi-nume'].forEach(function (a) { el.removeAttribute(a); });
      });
      tbody.appendChild(clone);
      clone.querySelector('.cat-produs').focus();
    }
    function comenziRemoveRow(btn) {
      var tbody = document.getElementById('linii-body');
      // Se numara liniile de marfa. Altfel un panou de configurare deschis ar
      // trece drept „a doua linie” si s-ar putea sterge si ultima.
      if (tbody.querySelectorAll('tr:not(.rand-config)').length <= 1) return;
      var rand = btn.closest('tr');
      var panou = comenziPanou(rand);
      if (panou) panou.remove();
      rand.remove();
    }
  </script>
  <style>
    /* Câmpul de preț e acum text, deci nu mai prinde regula din foaia
       principală pentru câmpurile „number" — de-aia își are lățimea aici.
       Fără ea, un câmp gol s-ar strânge cel mai tare din tot rândul. */
    .lines-table .camp-pret { min-width:100px; }
    .lines-table .pret-exact { font-size:11px; color:var(--text-muted); margin-top:3px; white-space:nowrap; }
    /* Pe laptop, câmpurile unui rând stau pe aceeași linie. Celula de produs
       are sub câmp linkul „configurează un produs nou", deci e mai înaltă, iar
       cu vertical-align:middle din foaia principală cantitatea, UM-ul și prețul
       coborau la mijlocul ei — rândul arăta decalat (poza lui Vali,
       05.11.2026). Sus toate, iar „Șterge" coborât cât să stea în dreptul
       câmpurilor. Pe telefon rândul e cartelă și regula nu se aplică. */
    @media (min-width: 981px) {
      .lines-table td { vertical-align: top; }
      .lines-table th { vertical-align: bottom; }
      .lines-table td[data-eticheta=""] { padding-top: 16px; }
      .lines-table td input, .lines-table td select { height: 32px; box-sizing: border-box; }
    }
    /* Formularul de comandă (form-comanda) e lat de 980 px, nu de 820. Tabelul
       de linii are nevoie de vreo 840 — categorie, produs, cantitate, UM, preț,
       șterge —, iar la 820 ieșea cu 109 px în afara casetei: prețul și
       „Șterge" stăteau pe fundalul paginii, ca în poza lui Vali din 29.10. */
    /* fixed, nu absolute: vezi comentariul din comenziAseaza. left/top/width
       le pune JS-ul din dreptunghiul câmpului. */
    .rezultate-produs { position:fixed; z-index:400; max-height:300px; overflow-y:auto; min-width:240px;
      background:var(--card,#fff); border:1px solid var(--border,#ddd); border-radius:8px; box-shadow:0 6px 18px rgba(0,0,0,.18); }
    .rezultat-produs { display:block; width:100%; text-align:left; padding:6px 10px; border:0; background:none; cursor:pointer; font-size:13px; }
    .rezultat-produs:hover { background:var(--accent-slab,#e8f0fe); }
    .rezultat-cod { color:var(--text-muted); font-variant-numeric:tabular-nums; }
    .rezultat-cat { color:var(--text-muted); font-size:11px; }
    .rezultat-stoc { display:block; font-size:11px; color:var(--text-muted); margin-top:1px; }
    .rezultat-stoc-liber { color:var(--success,#15803d); }
    .rezultat-stoc-ocupat { color:var(--warn,#b45309); }
    .rezultat-stoc-vine { color:var(--primary,#2f5d9c); }
    .rezultat-gol { padding:8px 10px; color:var(--text-muted); font-size:13px; }
    /* Se desparte de rezultate printr-o linie: e o actiune, nu inca un produs
       din lista peste care treci din greseala. */
    .rezultat-nou { display:block; width:100%; text-align:left; padding:8px 10px; border:0;
      border-top:1px solid var(--border,#ddd); background:none; cursor:pointer; font-size:13px;
      color:var(--accent,#1a56db); font-weight:600; }
    .rezultat-nou:hover { background:var(--accent-slab,#e8f0fe); }
    .rezultat-nou[disabled] { opacity:.6; cursor:default; }
    .rezultat-nou-liber { color:var(--text-muted); font-weight:500; }
    /* Al doilea drum spre produs, la vedere pe linie — nu doar ascuns in
       lista de rezultate, unde statea sub patruzeci de produse. */
    .configureaza-linie { display:block; margin-top:4px; padding:0; font-size:12px;
      color:var(--primary,#2f5d9c); font-weight:600; text-align:left; }
    /* Furnizorul liniei, sub produs: lista apare doar când produsul e pe stoc. */
    .furnizor-linie:empty { display:none; }
    .furnizor-linie { margin-top:6px; display:flex; flex-direction:column; gap:3px; }
    .furnizor-camp { display:flex; flex-direction:column; gap:2px; font-size:12px; color:var(--text,#111); font-weight:600; margin:0; }
    .furnizor-camp .steluta { color:var(--danger,#b42318); }
    .furnizor-camp select { width:100%; font-weight:400; }
    .furnizor-nota { font-size:11px; color:var(--text-muted); line-height:1.35; }
    .config-furnizor-nota > span:first-child { font-weight:600; }
    .rezultat-eroare { padding:6px 10px; color:var(--danger,#b42318); font-size:12px; }

    /* Panoul de configurare: stă sub linia lui, în același tabel, ca agentul
       să vadă în același timp cantitatea și prețul deja scrise. */
    .rand-config > td { background:var(--accent-slab,#f4f7fd); padding:10px 12px !important; }
    .config-produs { display:flex; flex-direction:column; gap:10px; }
    .config-sus { display:flex; align-items:end; gap:14px; }
    .config-sus label { display:flex; flex-direction:column; gap:3px; font-size:12px; color:var(--text-muted); }
    .config-campuri { display:grid; grid-template-columns:repeat(auto-fill,minmax(170px,1fr)); gap:8px 12px; }
    .config-camp { display:flex; flex-direction:column; gap:3px; font-size:12px; color:var(--text-muted); }
    .config-camp.obligatoriu > span { font-weight:600; color:var(--text,#111); }
    .config-camp .steluta { color:var(--danger,#b42318); }
    .config-jos { display:flex; align-items:baseline; gap:12px; flex-wrap:wrap; }
    .config-cod { font-family:ui-monospace,Menlo,Consolas,monospace; font-size:17px; font-weight:700; letter-spacing:.5px; }
    .config-den { font-size:13px; }
    .config-avertisment { font-size:12px; color:var(--danger,#b42318); }
    /* Produsul care există deja nu e o greșeală — e exact ce vrem. */
    .config-avertisment.e-vechi { color:var(--text-muted); }
    .config-ia { align-self:start; }
    /* Greutatea nu intra in cod: se vede ca e un ajutor, nu o caracteristica. */
    .config-greutate > span { font-weight:600; }
    .ajutor-greutate { font-weight:400; font-size:10px; color:var(--text-muted); display:block; }

    /* --- comanda pe telefon ------------------------------------------------
     *
     * Șase coloane nu încap pe un ecran de 360 px, iar o comandă luată de pe
     * telefon e exact cazul în care agentul e la client și n-are răbdare să
     * împingă tabelul stânga-dreapta. Deci fiecare linie devine o cartelă:
     * câmpurile unul sub altul, fiecare cu numele lui scris lângă (vine din
     * atributul data-eticheta), fiindcă dispare capul de tabel.
     *
     * Aceeași pagină, același formular, aceleași rute — doar altfel așezate.
     * De-aia nu există o a doua „aplicație de comenzi” de ținut în pas.
     *
     * Pragul e 980 px, nu 760 (29.10.2026). Tabelul cu șase coloane are
     * nevoie de vreo 873 px; între 760 și 960 nu mai încăpea în casetă și
     * ieșea pe lângă ea, cu prețul și „Șterge" pe fundalul paginii. Acum,
     * dacă tabelul nu încape, rândurile devin cartele — pe o fereastră
     * îngustă de laptop la fel ca pe telefon.
     */
    @media (max-width: 980px) {
      /* min-width:0 nu e de prisos: foaia principală dă tabelului
         „min-width:760px”, ca să nu se strivească cele șase coloane pe
         laptop. Fără anularea asta, cartelele s-ar desena cuminți — într-un
         tabel care tot iese 760 px în lățime și tot trebuie împins cu
         degetul. */
      .lines-table, .lines-table tbody, .lines-table tr, .lines-table td {
        display:block; width:100%; min-width:0;
      }
      .lines-table thead { display:none; }
      .lines-table td { min-width:0 !important; border:0; padding:5px 0 !important; }
      /* Cartela nu e o simplă coloană de câmpuri: cantitatea, unitatea și
         prețul sunt scurte și stau pe un singur rând. Altfel o linie ar
         ocupa cinci ecrane de deget, iar o comandă de trei linii ar
         însemna derulat până la capătul lumii. */
      .lines-table tr:not(.rand-config) {
        display:grid; grid-template-columns:1fr 1fr 1fr; gap:0 8px;
        background:var(--surface,#fff); border:1px solid var(--border,#e1e4e9); border-radius:10px;
        padding:10px 12px; margin-bottom:10px;
      }
      .lines-table td[data-eticheta="Categorie"],
      .lines-table td[data-eticheta="Produs"],
      .lines-table td[data-eticheta=""] { grid-column:1 / -1; }
      /* Trei câmpuri pe un rând de 340 px nu încap cu min-width-ul de 110
         pus pentru laptop. */
      .lines-table td input[type="number"], .lines-table .camp-pret { min-width:0; }
      .lines-table .pret-exact { white-space:normal; }
      /* Numele câmpului, deasupra lui. Celula fără etichetă (butonul Șterge)
         n-o scrie — altfel ar rămâne un rând gol deasupra butonului. */
      .lines-table td[data-eticheta]:not([data-eticheta=""])::before {
        content:attr(data-eticheta); display:block; font-size:11px; font-weight:600;
        text-transform:uppercase; letter-spacing:.3px; color:var(--text-muted); margin-bottom:3px;
      }
      .lines-table td input, .lines-table td select { width:100% !important; }
      /* 16px: sub atât, iPhone-ul mărește singur pagina când intri în câmp,
         și pe urmă rămâne mărită. 44px: degetul, nu cursorul. */
      .lines-table td input, .lines-table td select,
      .config-produs input, .config-produs select, .config-produs button {
        min-height:44px; font-size:16px;
      }
      .lines-table td[data-eticheta=""] { padding-top:8px !important; text-align:right; }
      /* Cartela de configurare se lipește de linia ei, nu plutește separat. */
      .rand-config { margin-top:-12px; }
      .rand-config > td { border-radius:0 0 10px 10px; padding:12px !important; }
      .config-sus { flex-direction:column; align-items:stretch; gap:8px; }
      .config-campuri { grid-template-columns:1fr 1fr; }
      .config-ia { align-self:stretch; }
    }
    /* Telefoanele mici: un singur câmp pe rând, altfel „Lungime fără clapetă”
       se rupe în trei rânduri și cartela devine un perete de text. */
    @media (max-width: 430px) {
      .config-campuri { grid-template-columns:1fr; }
    }
  </style>`;
}

// ---------------------------------------------------------------------------
// Data cerută de client și data confirmată de producție, în lista de comenzi.
//
// CEREREA LUI VALI, 30.10.2026: „În comenzi, la agenții de vânzări, să fie și
// coloana cu data solicitată, data confirmată din producție."
//
// Agentul vorbește cu clientul, iar clientul întreabă „când vine?". Până acum
// răspunsul era în trei locuri: termenul cerut pe comandă, termenul confirmat
// pe cererea către producție și data de livrare din registrul producției —
// ultimele două doar în pagina fiecărei comenzi, sau în Producție, unde
// agentul nici nu intră.
//
// „Confirmată de producție" se ia, în ordinea asta:
//   1. data de livrare a comenzii de producție legate de comandă (o mută
//      producția când se reprogramează, deci e cea de azi, nu cea din ziua
//      confirmării); dacă sunt mai multe, cea mai târzie — comanda e gata
//      când e gata ultima bucată;
//   2. termenul confirmat pe cererea către producție, dacă n-a ieșit încă o
//      comandă de producție din ea.
// O dată confirmată DUPĂ cea cerută de client iese pe roșu: agentul trebuie
// să afle asta înaintea clientului, nu de la el.
const dataScurta = (d) => String(d || "").trim().slice(0, 10);
const roScurt = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : d);

function celulaDataCeruta(c) {
  const d = dataScurta(c.data_livrare_ceruta);
  return d ? esc(d) : '<span style="color:var(--text-muted)">—</span>';
}

function celulaDataConfirmata(c) {
  const data = dataScurta(c.prod_data || c.cerere_confirmata);
  const ceruta = dataScurta(c.data_livrare_ceruta);
  const asteapta = Number(c.cereri_asteapta) || 0;
  const refuzate = Number(c.cereri_refuzate) || 0;
  const nr = Number(c.prod_nr) || 0;
  const note = [];
  if (nr > 1) note.push(`cea mai târzie din ${nr} comenzi de producție`);
  if (data && asteapta) note.push(asteapta === 1 ? "încă o cerere neconfirmată" : `încă ${asteapta} cereri neconfirmate`);
  const mic = note.length ? `<br><span style="font-size:11px;color:var(--text-muted)">${esc(note.join(" · "))}</span>` : "";
  if (data) {
    const tarziu = ceruta && data > ceruta;
    return (
      (tarziu
        ? `<span class="badge rosu confirmata-tarziu" title="Producția a confirmat după data cerută de client (${esc(roScurt(ceruta))})">${esc(data)}</span>`
        : esc(data)) + mic
    );
  }
  if (asteapta) return '<span class="badge gri">așteaptă producția</span>';
  if (refuzate) return '<span class="badge rosu">refuzată de producție</span>';
  if (nr) return '<span style="color:var(--text-muted)">în producție, fără dată</span>';
  return '<span style="color:var(--text-muted)">—</span>';
}

// Cererea depozitului către producție sau furnizor, în cuvinte. În tabelul
// comenzii scria „gata" sau „primita", adică numele coloanei din bază.
const STARE_CERERE = {
  ceruta: "cerută, așteaptă răspuns",
  confirmata: "confirmată",
  gata: "gata — de preluat în depozit",
  primita: "intrată în stoc",
  refuzata: "refuzată",
  anulata: "anulată",
};

// Ce are partenerul pentru „Livrare la": adresele lui și persoanele de contact
// (cea de pe fișă și cele trecute la Contacte). null dacă partenerul nu există.
async function livrareLaPartener(partenerId) {
  if (!(partenerId > 0)) return null;
  const p = await db
    .prepare("SELECT id, nume, adresa, localitate, judet, adresa_livrare, livrare_contact, livrare_telefon, persoana_contact, telefon, email FROM parteneri WHERE id = ?")
    .get(partenerId);
  if (!p) return null;
  const contacte = await db
    .prepare("SELECT nume, functie, telefon, email FROM mk_contacte WHERE partener_id = ? AND COALESCE(activ, 1) = 1 ORDER BY id")
    .all(partenerId)
    .catch(() => []);
  const alteAdrese = await require("../lib/adrese-livrare").alePartenerului(partenerId);
  return LL.optiuni(p, contacte, alteAdrese);
}

// Bifa „ține minte adresa asta la client" din „Livrare la": adresa scrisă pe
// comandă intră printre adresele de livrare ale clientului, dacă nu e deja.
// O greșeală aici nu oprește comanda.
async function tineMinteAdresa(corp, partenerId, adresa, userId, om) {
  if (String((corp && corp.livrare_tine_minte) || "") !== "1" || !(partenerId > 0) || !String(adresa || "").trim()) return;
  try {
    const o = await livrareLaPartener(partenerId);
    await require("../lib/adrese-livrare").adauga({
      partenerId,
      // Adresa ținută minte își ia și omul de la livrare scris pe comandă.
      corp: { adresa, contact: om && om.contact, telefon: om && om.telefon },
      existente: o ? o.adrese.map((a) => a.text) : [],
      userId,
    });
  } catch (e) {
    console.error("[comenzi] adresa de livrare nu s-a putut ține minte:", e.message);
  }
}

// „Anulează comanda — marfa revine în stoc": apare cât comanda are marfă ieșită
// din depozit și neplecată (lib/anulare-comanda.js), la cine o poate anula.
async function blocAnulareCuRetur(ctx, comanda) {
  try {
    const AC = require("../lib/anulare-comanda");
    if (!ctx.user || !AC.SE_POATE.includes(String(comanda.status)) || !stari.poateMuta(ctx.user, comanda, "anulata")) return "";
    const p = await AC.plan(comanda.id);
    if (!AC.sePoate(p).ok) return "";
    const partial = p.cevaPlecat || p.cevaFacturat;
    const ce = p.deIntors.length
      ? `Se întorc în stoc ${p.deIntors.length} ${p.deIntors.length === 1 ? "ieșire" : "ieșiri"}: ` +
        p.deIntors.map((i) => `${i.marfa.map((m) => `${Number(m.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${m.um} ${m.text}`.replace(/\s+/g, " ").trim()).join("; ")} (${i.palet_cod || "palet"})`).join(" · ") + "."
      : "Nu e marfă de întors în stoc.";
    return `<details data-anulare-cu-retur style="margin:0 0 12px;max-width:860px">
        <summary style="cursor:pointer;color:var(--danger)">${partial ? "Anulează restul comenzii" : "Anulează comanda"} — marfa nelivrată revine în stoc</summary>
        <form method="post" action="/comenzi/${comanda.id}/anuleaza-cu-retur" class="form" style="margin-top:8px" onsubmit="return confirm('${partial ? "Anulezi restul comenzii" : "Anulezi comanda"}? Marfa ieșită și nelivrată se întoarce în stoc, iar avizele ei se anulează.')">
          <p class="mic" style="margin:0 0 8px">${esc(ce)}${p.raman.length ? " Rămân plecate: " + esc(p.raman.map((x) => `${x.iesire.palet_cod || "palet"} (${x.motiv})`).join("; ")) + "." : ""}
            ${partial ? " Ce s-a livrat sau facturat rămâne așa; comanda se închide ca livrată." : ""}</p>
          <label class="field"><span>De ce se anulează</span><input name="motiv" required minlength="3" maxlength="300"></label>
          <div class="form-actions"><button class="btn danger" type="submit" data-anuleaza-cu-retur>${partial ? "Anulează restul" : "Anulează comanda"}</button></div>
        </form>
      </details>`;
  } catch (e) {
    console.error("[comenzi] blocul de anulare:", e.message);
    return "";
  }
}

// Restul nelivrat al unei comenzi închise (restul anulat / livrată): marfa scoasă pe comandă și
// nefacturată se întoarce în stoc, pe un palet fără loc (lib/anulare-comanda.js, intoarceRestul).
const poateIntoarceRest = (user, comanda) => Boolean(user) && (user.rol === "admin" || require("../lib/auth").poateAccesa(user, "/stocuri/ct-park/intrare") || stari.poateMuta(user, comanda, "anulata"));
async function blocIntoarceRest(ctx, comanda) {
  try {
    if (!(comanda.rest_anulat_la || String(comanda.status) === "livrata") || !poateIntoarceRest(ctx.user, comanda)) return "";
    const p = await require("../lib/anulare-comanda").plan(comanda.id);
    if (!p || !p.rest.length) return "";
    const ce = p.rest.map((r) => `${Number(r.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })} ${r.um} ${r.text} (paletul ${r.iesire.palet_cod || "#" + r.iesire.palet_id}${r.plecat ? ", figurează plecat cu transportul" : ""})`.replace(/\s+/g, " ")).join(" · ");
    return `<div class="detail-box" data-intoarce-rest style="border-left:4px solid var(--warn);margin:0 0 12px;max-width:860px">
        <strong>Marfă scoasă din depozit pe comanda asta și nefacturată:</strong> ${esc(ce)}.
        <div class="mic" style="margin:4px 0 8px">Dacă e încă în depozit, întoarce-o în stoc: intră pe un palet nou, fără loc, cu același lot și preț, iar depozitul îi dă loc din Intrare marfă → „Paleți cu etichetă, fără loc pe raft”. Ce s-a facturat rămâne plecat.</div>
        <form method="post" action="/comenzi/${comanda.id}/intoarce-rest" class="inline-form" onsubmit="return confirm('Marfa asta e în depozit și se întoarce în stoc?')">
          <button class="btn" type="submit" data-intoarce-rest-buton>Întoarce în stoc ce n-a plecat</button>
        </form>
      </div>`;
  } catch (e) {
    console.error("[comenzi] blocul de întoarcere a restului:", e.message);
    return "";
  }
}

// Comanda pentru stoc nu se facturează (lib/comanda-stoc.js).
function refuzDeStoc(ctx, comanda, text, titlu) {
  return send(ctx.res, 200, layout({
    user: ctx.user, title: titlu || "Comandă pentru stoc", active: "/comenzi",
    body: `<h1>Comanda ${esc(comanda.numar || "#" + comanda.id)} ${titlu ? "e de mostre" : "e pentru stoc"}</h1>
      <p ${titlu ? "data-refuz-mostre" : "data-refuz-de-stoc"} style="max-width:680px">${esc(text || CST.REFUZ)}</p>
      <p><a class="btn" href="/comenzi/${comanda.id}">Înapoi la comandă</a></p>`,
  }));
}

function register(router) {
  // Totalul unei comenzi în listă, în moneda ei.
  //
  // Lista scria „lei" la toate comenzile: 1.584,00 € apărea drept 1.584,00 lei
  // (comanda #97, 17.11.2026). Acum comanda în valută își arată suma în
  // moneda ei, cu echivalentul în lei la cursul fixat pe comandă dedesubt.
  // Filtrele și totalul din capul tabelului (lib/filtre-tabel.js) adună lei,
  // deci citesc echivalentul, din data-filtru; comanda fără curs nu se adună.
  const celulaTotal = (c) => {
    const m = String(c.moneda || "RON").toUpperCase();
    if (m === "RON") return money(c.total);
    const lei = Number(c.curs_bnr) > 0 ? BNR.inLei(c.total, m, c.curs_bnr) : null;
    return `<span data-filtru="${lei === null ? "fără curs" : esc(money(lei))}">${esc(sumaIn(c.total, m))}${
      lei === null ? "" : `<br><span style="font-size:11px;color:var(--text-muted)">≈ ${esc(money(lei))}</span>`
    }</span>`;
  };

  router.get("/comenzi", async (ctx) => {
    const per = perioadaDin(ctx.query, "tot");
    // Ordinea implicită (Vali, 18.11.2026): după stadiu — noi, așteaptă marfă,
    // în producție, în stoc depozit, facturate, livrate, anulate — și, în
    // fiecare stadiu, cele mai noi sus. Vezi lib/comenzi-ordine.js.
    const comenzi = await db
      .prepare(
        `SELECT c.*, p.nume AS partener_nume,
                COALESCE((SELECT SUM(cl.cantitate * cl.pret_unitar) FROM comenzi_linii cl WHERE cl.comanda_id = c.id), 0) AS total,
                (SELECT MAX(COALESCE(NULLIF(cp.data_livrare, ''), NULLIF(cp.data_propusa, '')))
                   FROM comenzi_productie cp WHERE cp.comanda_id = c.id AND cp.status <> 'anulata') AS prod_data,
                (SELECT COUNT(*) FROM comenzi_productie cp WHERE cp.comanda_id = c.id AND cp.status <> 'anulata') AS prod_nr,
                (SELECT MAX(NULLIF(a.termen_confirmat, '')) FROM aprovizionari a
                  WHERE a.comanda_id = c.id AND a.sursa = 'productie' AND a.status IN ('confirmata','gata','primita')) AS cerere_confirmata,
                (SELECT COUNT(*) FROM aprovizionari a
                  WHERE a.comanda_id = c.id AND a.sursa = 'productie' AND a.status = 'ceruta') AS cereri_asteapta,
                (SELECT COUNT(*) FROM aprovizionari a
                  WHERE a.comanda_id = c.id AND a.sursa = 'productie' AND a.status = 'refuzata') AS cereri_refuzate
         FROM comenzi c JOIN parteneri p ON p.id = c.partener_id
         WHERE c.data >= ? AND c.data <= ?
         ORDER BY ${require("../lib/comenzi-ordine").sqlRang("c.status")}, c.id DESC`
      )
      .all(per.de, per.la + " 23:59:59");
    // Statusul pe produs (Vali, 27.11.2026; lib/status-linii.js): sub statusul
    // comenzii se spune câte produse au altă stare — „1 din 3 produse: livrată".
    const SL = require("../lib/status-linii");
    const liniiPeComanda = new Map();
    for (const l of await db
      .prepare(
        `SELECT cl.comanda_id, cl.id, cl.status_linie, cl.status_linie_comanda FROM comenzi_linii cl
          WHERE cl.comanda_id IN (SELECT comanda_id FROM comenzi_linii WHERE status_linie IS NOT NULL)`
      )
      .all()
      .catch(() => [])) {
      const k = Number(l.comanda_id);
      (liniiPeComanda.get(k) || liniiPeComanda.set(k, []).get(k)).push(l);
    }
    // Comenzile care așteaptă marfă: când ții mouse-ul pe status apare căsuța cu
    // estimarea de intrare în stoc, pe produs (Vali, 07.12.2026; lib/estimare-intrare.js).
    const EI = require("../lib/estimare-intrare");
    const estimari = await EI.pentruComenzi(comenzi.filter((c) => c.status === "asteapta_marfa").map((c) => c.id)).catch((e) => {
      console.error("[comenzi] estimarea de intrare:", e.message);
      return new Map();
    });
    const celulaStatus = (c) => {
      const r = liniiPeComanda.has(Number(c.id)) ? SL.rezumat(liniiPeComanda.get(Number(c.id)), c) : "";
      // De unde se livrează, cum a hotărât administratorul (lib/indrumare-comanda.js) —
      // doar cât comanda e încă deschisă.
      const IND = require("../lib/indrumare-comanda");
      const spre = IND.varianta(c.indrumare) && !["anulata", "livrata", "facturata", "in_livrare", "livrata_partial"].includes(String(c.status))
        ? `<div data-indrumare-lista="${IND.varianta(c.indrumare)}" style="color:var(--text-muted);font-size:12px;margin-top:2px">${esc(IND.VARIANTE[IND.varianta(c.indrumare)].text)}</div>` : "";
      return EI.invelit(stari.etichetaComenzii(c), estimari.get(Number(c.id)), esc, stari.textComenzii(c)) + spre + (r ? `<div class="mic" data-status-produse style="color:var(--text-muted);font-size:12px;margin-top:2px">${esc(r)}</div>` : "");
    };
    // Marja fiecărei comenzi, cu vorba ei (Vali, 18.11.2026; lib/marja-comanda.js).
    // Dacă liniile nu se pot citi, lista merge mai departe fără coloana asta.
    const MJ = require("../lib/marja-comanda");
    const liniiMarja = new Map();
    for (const l of await db
      .prepare(
        `SELECT cl.comanda_id, cl.cantitate, cl.pret_unitar, cl.um, pr.unitate_masura AS produs_um, pr.cost_reteta, pr.cost_reteta_lipsa, pr.pret_intrare, pr.pret_productie, pr.pret_achizitie
           FROM comenzi_linii cl JOIN comenzi c ON c.id = cl.comanda_id LEFT JOIN produse pr ON pr.id = cl.produs_id
          WHERE c.data >= ? AND c.data <= ?`
      )
      .all(per.de, per.la + " 23:59:59")
      .catch((e) => {
        console.error("[comenzi] marja din listă:", e.message);
        return [];
      })) {
      if (!liniiMarja.has(Number(l.comanda_id))) liniiMarja.set(Number(l.comanda_id), []);
      liniiMarja.get(Number(l.comanda_id)).push(l);
    }
    const celulaMarja = (c) => {
      const moneda = String(c.moneda || "RON").toUpperCase();
      const m = require("../lib/transport-comanda").marjaCuTransport(MJ.marja(liniiMarja.get(Number(c.id)) || [], moneda === "RON" ? 1 : Number(c.curs_bnr) > 0 ? Number(c.curs_bnr) : null), c);
      if (!m.stiuta) return `<span data-marja="necunoscuta" style="font-size:12px;color:var(--text-muted)" title="${esc(m.motiv || "")}">necunoscută</span>`;
      const t = MJ.treapta(m.pct);
      const pct = m.pct.toLocaleString("ro-RO", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
      return `<span data-marja="${t.cheie}" data-filtru="${m.pct.toFixed(1)}"><span class="badge ${t.culoare}">${pct}%</span>
        <div style="font-size:12px;${t.culoare === "rosu" ? "color:var(--danger);font-weight:600" : "color:var(--text-muted)"}">${esc(t.text)}</div>${
          m.faraCost ? `<div style="font-size:11px;color:var(--text-muted)">fără ${m.faraCost === 1 ? "un produs" : m.faraCost + " produse"} fără cost</div>` : ""
        }${
          m.transport
            ? `<div data-marja-transport style="font-size:11px;color:var(--text-muted)" title="Marja fără transport: ${m.transport.pctFara.toFixed(1)}%">cu transport ${m.transport.cost.toLocaleString("ro-RO", { maximumFractionDigits: 2 })} lei${m.transport.refacturat ? ", refacturat +" + require("../lib/transport-comanda").PROCENT + "%" : ""}</div>`
            : ""
        }${
          m.reteteDeVerificat
            ? `<div data-reteta-de-verificat style="font-size:11px;color:var(--warn,#b5760b)" title="Rețeta are o componentă fără preț sau iese mult sub prețul de intrare al produsului. Marja e socotită cu prețul de intrare sau de achiziție, nu cu rețeta.">${m.reteteDeVerificat === 1 ? "o rețetă" : m.reteteDeVerificat + " rețete"} cu componentă fără preț — de verificat</div>`
            : ""
        }</span>`;
    };
    const body = `
      ${estimari.size ? EI.STIL : ""}
      <div class="toolbar"><a href="/comenzi/nou" class="btn">+ Comandă nouă</a></div>
      <form class="filtre perioade" method="get" action="/comenzi">
        <span class="perioade-titlu">Perioada</span>
        ${chipuriPerioada(per.cheie)}
        <span class="perioade-custom">
          <input type="date" name="de_la" value="${esc(per.de)}">
          <span class="perioade-sageata">→</span>
          <input type="date" name="pana_la" value="${esc(per.la)}">
          <button class="chip${per.cheie === "custom" ? " activ" : ""}" type="submit" name="perioada" value="custom">Aplică</button>
        </span>
      </form>
      <p data-ordine-comenzi style="font-size:13px;color:var(--text-muted);margin:6px 0">
        Ordinea: întâi comenzile noi, apoi cele care așteaptă marfă, în producție, în stoc depozit, facturate, livrate și, la urmă, anulate.
        În fiecare stadiu, cele mai noi sus. Un click pe capul unei coloane sortează altfel.
      </p>
      ${table(
        ["Nr.", "Client", "Data", "Data solicitată", "Confirmată de producție", "Status", "Total", "Marjă", "Acțiuni"],
        comenzi.map((c) => [
          `<a href="/comenzi/${c.id}">${esc(c.numar || "#" + c.id)}</a>`,
          esc(c.partener_nume),
          esc(c.data),
          celulaDataCeruta(c),
          celulaDataConfirmata(c),
          celulaStatus(c),
          celulaTotal(c),
          celulaMarja(c),
          actionLinks([{ href: `/comenzi/${c.id}`, label: "Deschide" }]),
        ]),
        // Filtre ca în Excel pe fiecare coloană (Vali, 06.11.2026: „Filtre te
        // rog pe datele din capul de tabel"). Vezi lib/filtre-tabel.js.
        { filtre: "comenzi", cauta: true }
      )}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Comenzi", active: "/comenzi", body }));
  });

  // Formularul de comandă nouă, redat și la deschidere și când salvarea a fost
  // oprită. Ce a scris omul se întoarce cu el: o comandă cu zece linii nu se
  // tastează de două ori pentru că a uitat clientul.
  async function formularComandaNoua(ctx, { eroare, valori, dubla } = {}) {
    const v = valori || {};
    // Toți clienții din bază, nu doar ai agentului: căutarea de mai jos merge pe
    // orice bucată din nume sau din CUI, iar lângă fiecare firmă scrie al cui
    // client e.
    const parteneri = await db
      .prepare("SELECT id, nume, cui, agent_id, termen_plata_zile FROM parteneri WHERE tip != 'furnizor' ORDER BY nume")
      .all();
    const agentiToti = await db.prepare("SELECT id, nume FROM utilizatori ORDER BY nume").all();
    // Produsele unificate (activ = 0) nu mai pot fi alese: altfel codul înghițit
    // ar renaște ca duplicat chiar din formularul de comandă.
    // Fără produsele parcate; cele cu cod vechi fără stoc vin cu eticheta lor (lib/cod-vechi.js).
    const produse = await require("../lib/cod-vechi").pentruAles(
      await db.prepare("SELECT id, cod, denumire, pret_vanzare, categorie, unitate_masura FROM produse WHERE activ = 1 ORDER BY denumire").all()
    );
    // Familiile cu caracteristicile lor, pentru panoul de configurare din
    // fiecare linie. Se citesc o singură dată și se trimit ca date, nu câte un
    // tur la server pentru fiecare linie adăugată.
    const familiiPagina = await familiiPentruFormular();
    // Clienții cu întârzieri la plată: textul apare sub căsuță când îl alegi.
    // Dacă scadențarul nu se poate citi, formularul merge mai departe fără.
    const mentiuni = await require("./scadente").mentiuniClienti().catch(() => null);
    if (parteneri.length === 0 || produse.length === 0) {
      return send(
        ctx.res,
        200,
        layout({ user: ctx.user,
          title: "Comandă nouă",
          active: "/comenzi",
          body: `<p>Adaugă mai întâi cel puțin un <a href="/parteneri/nou">client</a> și un <a href="/produse/nou">produs</a>.</p>`,
        })
      );
    }
    // Alegerea produsului: întâi categoria, apoi căutarea în ea.
    //
    // Până acum fiecare linie avea o listă derulantă cu TOATE produsele —
    // peste patru mii de rânduri — iar butonul „+ Adaugă linie” clona rândul
    // cu tot cu listă. Trei linii pe comandă însemnau douăsprezece mii de
    // elemente în pagină, și oricum nu se putea căuta în ele: lista nativă
    // sare doar la prima literă tastată, deci o folie din mijlocul
    // alfabetului se găsea derulând.
    //
    // Acum produsele se trimit o singură dată, ca date, iar fiecare linie are
    // un filtru de categorie și o căsuță de căutare. Căutarea merge pe cod și
    // pe denumire, fără diacritice, oriunde în text — nu doar la început.
    // Tabelul de linii: aceeași funcție ca la modificarea comenzii.


    // Liniile scrise deja, dacă salvarea a fost oprită. Altfel, un rând gol.
    const linii = Array.isArray(v.linii) && v.linii.length ? v.linii : [{}];

    const body = `
    ${
      eroare
        ? `<p class="alerta" style="max-width:820px;color:var(--danger);border:1px solid var(--danger);border-radius:8px;padding:10px 12px">${esc(eroare)}</p>`
        : ""
    }
    <form method="post" action="/comenzi" class="form form-comanda" style="max-width:980px">
      ${dubla ? `<input type="hidden" name="confirm_dubla" value="" data-confirm-dubla>
      <div data-comanda-dubla="${dubla.id}" role="alertdialog" aria-modal="true" style="position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px">
        <div style="background:#fff;border-radius:10px;max-width:520px;width:100%;padding:20px 22px;box-shadow:0 10px 40px rgba(0,0,0,.35)">
          <h2 style="margin:0 0 8px;color:var(--danger)">Comanda asta a mai fost introdusă</h2>
          <p style="margin:0 0 14px">O comandă identică — același client, aceleași produse și cantități — a fost introdusă
            <strong>${esc(String(dubla.data).slice(0, 10).split("-").reverse().join("."))}${String(dubla.data).length > 15 ? " la " + esc(String(dubla.data).slice(11, 16)) : ""}</strong>${dubla.de ? ` de <strong>${esc(dubla.de)}</strong>` : ""}:
            <a href="/comenzi/${dubla.id}" target="_blank">${esc(dubla.numar || "comanda #" + dubla.id)}</a>.
            Dacă e altă comandă, confirmă și se introduce și cea nouă.</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button class="btn" type="submit" data-dubla-confirma onclick="this.form.querySelector('[data-confirm-dubla]').value='1'">Da, introdu și comanda nouă</button>
            <button class="btn secondary" type="button" data-dubla-renunt onclick="this.closest('[data-comanda-dubla]').remove()">Nu, renunț</button>
          </div>
        </div>
      </div>` : ""}
      <label class="field"><span>Client</span>
        ${cautaClient({
          nume: "client_cautat",
          obligatoriu: true,
          clientNou: true,
          partenerId: v.partener_id,
          valoare: (parteneri.find((p) => String(p.id) === String(v.partener_id)) || {}).nume,
        })}
      </label>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px">
        <label class="field"><span>Număr comandă (opțional)</span><input type="text" name="numar" value="${esc(v.numar || "")}"></label>
        <label class="field"><span>Termen cerut de client</span><input type="date" name="data_livrare_ceruta" value="${esc(v.data_livrare_ceruta || "")}"></label>
        <input type="hidden" name="moneda" value="RON">
        ${TP.camp({ valoare: v.termen_plata_zile, atins: String(v.termen_plata_zile || "").trim() !== "" })}
      </div>
        <fieldset class="field" data-livrare-mod style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
          <legend style="font-size:13px;padding:0 4px">Cum se face livrarea?</legend>
          ${require("../lib/livrare-mod").OPTIUNI.map(
            ([cheie, eticheta]) => `<label style="display:inline-flex;align-items:center;gap:6px;margin:2px 18px 2px 0">
              <input type="radio" name="livrare_mod" value="${cheie}" required${v.livrare_mod === cheie ? " checked" : ""}>
              <span>${eticheta}</span>
            </label>`
          ).join("")}
        </fieldset>
        ${require("../lib/transport-comanda").campuri(v)}
        <label class="field" data-upa style="display:flex;align-items:center;gap:8px;border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
          <input type="checkbox" name="upa" value="1"${Number(v.upa) === 1 ? " checked" : ""} style="width:auto">
          <span>Factura va fi pe <strong>unitate protejată (UPA)</strong> — pleacă pe seria UPA, cu mențiunea ei. Nebifat: seria normală.</span>
        </label>
      <fieldset class="field" style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
        <legend style="font-size:13px;padding:0 4px">Dacă nu e toată marfa pe stoc, clientul acceptă livrare parțială?</legend>
        <label style="display:inline-flex;align-items:center;gap:6px;margin-right:18px">
          <input type="radio" name="livrare_partiala" value="da" required${v.livrare_partiala === "da" ? " checked" : ""}>
          <span>Da — trimitem ce e acum, restul mai târziu</span>
        </label>
        <label style="display:inline-flex;align-items:center;gap:6px">
          <input type="radio" name="livrare_partiala" value="nu" required${v.livrare_partiala === "nu" ? " checked" : ""}>
          <span>Nu — doar comanda completă</span>
        </label>
        <div class="mic" style="color:var(--text-muted);margin-top:6px">
          Întreabă clientul acum, nu peste trei zile. Depozitul nu are voie să trimită jumătate de comandă fără răspunsul ăsta.
        </div>
      </fieldset>
      ${LL.bloc(v, { completeaza: true })}
      ${CST.bloc(v)}
      ${CMO.bloc(v)}
      ${campBranding(v)}

      <label class="field"><span>Observații</span><textarea name="observatii" rows="2">${esc(v.observatii || "")}</textarea></label>

      <h2>Produse comandate</h2>
      <p style="margin:0 0 6px;font-size:13px;color:var(--text-muted);max-width:820px" data-moneda-pe-linii>
        Moneda se alege pe fiecare articol. La euro sau dolari, cursul vine completat cu BNR-ul de azi și îl poți schimba; prețul se trece în lei la cursul de pe rând. Comanda, proforma și factura ies în lei.</p>
      ${blocLinii(produse, linii, { peLinii: true })}

      <div class="form-actions">
        <button type="submit" class="btn">Salvează comanda</button>
        <a href="/comenzi" class="btn secondary">Renunță</a>
      </div>
    </form>
    <datalist id="comenzi-unitati">${UNITATI.map((u) => `<option value="${u}">`).join("")}</datalist>
    ${cautaClientScript(randuriClienti(parteneri, agentiToti, mentiuni))}
    ${TP.scriptCamp(TP.hartaTermene(parteneri))}
    ${scriptCursComanda(await cursuriAzi())}
    ${ML.script(await cursuriAzi())}
    ${lineRowsScript(produse, familiiPagina, Boolean(ctx.user && ctx.user.rol === "admin"), await stocPentruCautare())}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Comandă nouă", active: "/comenzi", body }));
  }

  router.get("/comenzi/nou", async (ctx) => {
    await formularComandaNoua(ctx);
  });

  // ---- Produsul configurat din linia de comandă ---------------------------
  //
  // Două rute, nu una: una se poate chema la fiecare tastă apăsată fiindcă NU
  // scrie nimic, cealaltă scrie și se cheamă o singură dată, la apăsarea
  // butonului. Dacă previzualizarea ar scrie, fiecare cifră tastată la grosime
  // ar lăsa un produs în nomenclator.
  //
  // Amândouă rutele stau ÎNAINTEA lui /comenzi/:id — rutele se potrivesc în
  // ordinea în care sunt scrise, iar altfel „produs-configurat” ar fi citit ca
  // număr de comandă.
  router.post("/comenzi/produs-configurat", async (ctx) => {
    if (!ctx.user) return trimiteJson(ctx, 403, { eroare: "Nu ești autentificat." });
    const CP = require("./cod-produs");
    const corp = ctx.body || {};
    const familieId = Number(corp.familie) || 0;
    if (!familieId) return trimiteJson(ctx, 200, { cod: "", denumire: "", rezumat: "", sePoate: false });
    const alegeri = K.alegeriDin(corp);
    // Fără furnizor: pe comandă el nu face parte din produs (lib/furnizor-linie.js).
    const r = await CP.genereaza(alegeri, familieId, { faraFurnizor: true });
    return trimiteJson(ctx, 200, {
      cod: r.cod || "",
      denumire: r.denumire || "",
      rezumat: K.rezumat(r),
      exista: Boolean(r.exista),
      sePoate: K.sePoateComanda(r),
    });
  });

  router.post("/comenzi/produs-configurat/creeaza", async (ctx) => {
    if (!ctx.user) return trimiteJson(ctx, 403, { eroare: "Nu ești autentificat." });
    const CP = require("./cod-produs");
    const corp = ctx.body || {};
    const familieId = Number(corp.familie) || 0;
    const fam = (await CP.familii()).find((f) => Number(f.id) === familieId);
    if (!fam) return trimiteJson(ctx, 400, { eroare: "Alege familia de produse." });

    const alegeri = K.alegeriDin(corp);
    const nimic = Object.keys(alegeri).length === 0;
    // Aceeași funcție ca la „Produs nou” din nomenclator: găsește produsul
    // dacă există, îl scrie dacă nu. Un produs incomplet nu se scrie niciodată
    // — verificarea e înăuntru, nu aici, ca să nu existe o a doua părere.
    const { r, id } = await CP.produsulAlegerilor(alegeri, familieId, { um: corp.um, faraFurnizor: true });
    if (!id) return trimiteJson(ctx, 400, { eroare: K.motivRefuz(r, fam.nume, nimic) });

    const p = await db
      .prepare("SELECT id, cod, cod_generat, denumire, unitate_masura, pret_vanzare, categorie FROM produse WHERE id = ?")
      .get(id);
    return trimiteJson(ctx, 200, {
      id: Number(id),
      // Codul din fișa produsului, nu cel generat: dacă cineva l-a schimbat în
      // nomenclator, ăla e codul produsului peste tot. Cel generat rămâne doar
      // pentru găsirea produsului după caracteristici.
      cod: p ? p.cod || p.cod_generat || "" : r.cod,
      denumire: p ? p.denumire : r.denumire,
      um: p ? p.unitate_masura || "" : "",
      // Unitatea vine din caracteristici (hârtia: „Cutie (5 topuri)" sau
      // „Top"), deci trece peste ce scrisese agentul pe linie: 10 „cutie" pe
      // produsul „Top" ar fi însemnat 10 topuri vândute la preț de cutie.
      umFix: Boolean(r && r.um),
      pret: p ? Number(p.pret_vanzare || 0) : 0,
      categorie: p ? p.categorie || "" : "",
    });
  });

  // „Livrare la" (Vali, 23.11.2026; lib/livrare-la.js): adresele și persoanele
  // de contact ale clientului ales, cu ce se completează din start. Ruta stă
  // ÎNAINTEA lui /comenzi/:id, din același motiv ca cele de mai sus.
  router.get("/comenzi/livrare-la.json", async (ctx) => {
    if (!ctx.user) return trimiteJson(ctx, 403, { eroare: "Nu ești autentificat." });
    const o = await livrareLaPartener(parseInt(ctx.query.partener, 10) || 0);
    if (!o) return trimiteJson(ctx, 404, { eroare: "Clientul nu există." });
    return trimiteJson(ctx, 200, o);
  });

  // Furnizorii produsului de pe stoc, pentru linia comenzii: cere furnizor,
  // dintre care și cu cât. Ruta stă ÎNAINTEA lui /comenzi/:id, din același
  // motiv ca cele de mai sus.
  router.get("/comenzi/furnizori-stoc", async (ctx) => {
    if (!ctx.user) return trimiteJson(ctx, 403, { eroare: "Nu ești autentificat." });
    const s = await FC.pentruProdus(parseInt(ctx.query.produs, 10) || 0);
    return trimiteJson(ctx, 200, {
      relevant: s.relevant,
      cere: s.cere,
      total: s.total,
      mesaj: s.mesaj,
      optiuni: s.optiuni.map((o) => ({ cheie: o.cheie, nume: o.nume, cantitate: o.cantitate, um: o.um, paleti: o.paleti })),
    });
  });

  router.post("/comenzi", async (ctx) => {
    const { partener_id, numar, observatii } = ctx.body;
    const produsIds = asArray(ctx.body["produs_id[]"]);
    const cantitati = asArray(ctx.body["cantitate[]"]);
    const preturi = asArray(ctx.body["pret_unitar[]"]);
    // Pe o comandă nouă nu există preț „din bază", deci se citește doar ce a
    // tastat omul: cu virgulă sau punct, rotunjit la 4 zecimale. „0,16" e
    // 0,16 lei — nu 16, cum ieșea din câmpul „number" pe un browser în engleză.
    let preturiCitite = preturi.map((p) => PC.pretDinCamp(p));
    // Unitatea e a produsului, nu a formularului (lib/um-produs.js).
    const unitati = await require("../lib/um-produs").peListe(produsIds, asArray(ctx.body["um[]"]));
    const alegeriFurnizor = asArray(ctx.body["furnizor_ales[]"]);
    // Ce vine prin HTTP nu se crede pe cuvânt: o monedă necunoscută ar ajunge
    // scrisă pe comandă și pe factura de după ea.
    const moneda = MONEDE.includes(String(ctx.body.moneda || "")) ? String(ctx.body.moneda) : "RON";
    // Moneda pe fiecare articol (lib/moneda-linie.js): prețurile în valută se
    // trec în lei; comanda e în lei.
    const monedeLinie = asArray(ctx.body["moneda_linie[]"]);
    const cursuriLinie = asArray(ctx.body["curs_linie[]"]);
    const conversie = moneda === "RON"
      ? await ML.inLei({ preturi: preturiCitite, monede: monedeLinie, produse: produsIds, cursAzi: cursAziPentru, cursuri: cursuriLinie })
      : { preturi: preturiCitite, extra: [], eroare: "" };
    preturiCitite = conversie.preturi.length === preturiCitite.length ? conversie.preturi : preturiCitite;

    // ---- clientul e obligatoriu ------------------------------------------
    //
    // Cererea lui Vali. Până acum lista de clienți n-avea rând gol, deci
    // PRIMUL client din alfabet era ales din start: un agent care uita să
    // aleagă nu primea nicio eroare — comanda pleca, corectă în toate privințele
    // în afară de firma pe care era trecută. Iar dacă lipsea de tot
    // (formular trimis din altă parte), inserarea crăpa cu 500, fiindcă
    // partener_id e NOT NULL în bază.
    //
    // Acum lista începe cu „— alege clientul —”, iar aici se verifică din nou:
    // ce vine prin HTTP nu se crede pe cuvânt, oricât de strict ar fi
    // formularul. Ce a scris omul se întoarce cu el, ca să nu retasteze.
    const valori = {
      partener_id,
      numar,
      observatii,
      data_livrare_ceruta: ctx.body.data_livrare_ceruta,
      livrare_partiala: livrare.valid(ctx.body.livrare_partiala),
      upa: String(ctx.body.upa || "") === "1" ? 1 : 0,
      pentru_stoc: String(ctx.body.pentru_stoc || "") === "1" ? "1" : "",
      mostre: String(ctx.body.mostre || "") === "1" ? "1" : "",
      stoc_ca: ctx.body.stoc_ca,
      livrare_mod: require("../lib/livrare-mod").valid(ctx.body.livrare_mod),
      transport_cost: ctx.body.transport_cost,
      transport_refacturat: String(ctx.body.transport_refacturat || "") === "1" ? 1 : 0,
      // „Livrare la", cum a venit din formular: se întoarce cu omul la o eroare.
      livrare_adresa: ctx.body.livrare_adresa,
      livrare_tine_minte: ctx.body.livrare_tine_minte,
      livrare_contact: ctx.body.livrare_contact,
      livrare_telefon: ctx.body.livrare_telefon,
      livrare_email: ctx.body.livrare_email,
      branding: BR.valid(ctx.body.branding),
      moneda,
      curs: moneda === "RON" ? "" : ctx.body.curs,
      termen_plata_zile: ctx.body.termen_plata_zile,
      linii: produsIds.map((id, i) => ({
        produs_id: id,
        cantitate: cantitati[i],
        pret_unitar: preturi[i],
        moneda_linie: monedeLinie[i],
        curs_linie: String(cursuriLinie[i] == null ? "" : cursuriLinie[i]),
        um: unitati[i],
        furnizor_ales: alegeriFurnizor[i] || "",
      })),
    };
    if (conversie.eroare) return await formularComandaNoua(ctx, { eroare: conversie.eroare, valori });
    const idClient = parseInt(partener_id, 10);
    if (!idClient) {
      return await formularComandaNoua(ctx, { eroare: "Alege clientul — o comandă nu poate exista fără el.", valori });
    }
    const client = await db.prepare("SELECT id, termen_plata_zile FROM parteneri WHERE id = ?").get(idClient);
    if (!client) {
      return await formularComandaNoua(ctx, { eroare: "Clientul ales nu mai există în ERP. Alege altul.", valori });
    }
    // Termenul de plată (Vali, 17.11.2026): gol = cel din fișa clientului,
    // copiat acum pe comandă, ca o schimbare ulterioară pe fișă să nu mute
    // comenzile deja plasate. Vezi lib/termen-plata.js.
    const termenCitit = TP.citeste(ctx.body.termen_plata_zile);
    if (!termenCitit.ok) return await formularComandaNoua(ctx, { eroare: termenCitit.eroare, valori });
    const termenPlata = termenCitit.zile !== null ? termenCitit.zile : TP.normal(client.termen_plata_zile);
    // „Livrare la": ce a scris omul; ce n-a venit deloc din formular se ia din
    // ale clientului (lib/livrare-la.js).
    const aleClientului = await livrareLaPartener(idClient);
    const livrareLa = LL.dinFormular(ctx.body, aleClientului ? aleClientului.implicit : {});
    if (!livrareLa.ok) return await formularComandaNoua(ctx, { eroare: livrareLa.eroare, valori });
    // Cursul scris de om (Vali, 17.11.2026): gol = BNR-ul zilei. Vezi lib/curs-comanda.js.
    const cursCitit = moneda === "RON" ? { ok: true, valoare: null } : CC.citeste(ctx.body.curs);
    if (!cursCitit.ok) return await formularComandaNoua(ctx, { eroare: CC.MESAJ_CURS, valori });
    // O comandă fără nicio linie cu cantitate e tot o comandă goală: intră în
    // lista depozitului și nu are ce se potrivi cu stocul.
    if (!produsIds.some((id, i) => Number(cantitati[i] || 0) > 0)) {
      return await formularComandaNoua(ctx, {
        eroare: "Scrie cel puțin o linie cu cantitate — altfel comanda ajunge goală la depozit.",
        valori,
      });
    }

    // O linie cu cantitate, dar fără produs ales.
    //
    // Înainte nu se putea întâmpla: lista derulantă avea mereu ceva selectat.
    // Acum produsul se caută, iar câmpul ascuns rămâne gol până se apasă pe
    // un rezultat — deci se poate scrie o cantitate lângă un produs doar
    // tastat, nu și ales. Fără verificarea asta, inserarea cădea cu 500 pe
    // `produs_id` NOT NULL, iar omul vedea o pagină de eroare în loc să afle
    // că n-a apăsat pe produs.
    const liniiFaraProdus = produsIds.filter((id, i) => Number(cantitati[i] || 0) > 0 && !parseInt(id, 10)).length;
    if (liniiFaraProdus) {
      return await formularComandaNoua(ctx, {
        eroare:
          (liniiFaraProdus === 1
            ? "O linie are cantitate, dar niciun produs ales."
            : `${liniiFaraProdus} linii au cantitate, dar niciun produs ales.`) +
          " Caută produsul și apasă pe el în listă, sau apasă „Produs nou — configurează-l” și completează caracteristicile.",
        valori,
      });
    }

    const preturiRele = liniiCuPretRau(produsIds, cantitati, preturiCitite);
    if (preturiRele) return await formularComandaNoua(ctx, { eroare: preturiRele, valori });
    // Fără preț nu se salvează; mostrele și comanda pentru stocul propriu n-au de ce să aibă.
    if (!valori.mostre && !valori.pentru_stoc && !(await CST.eClientulPropriu(idClient).catch(() => false))) {
      const faraPret = liniiFaraPret(produsIds, cantitati, preturiCitite);
      if (faraPret) return await formularComandaNoua(ctx, { eroare: faraPret, valori });
    }

    // Furnizorul: obligatoriu doar pe liniile al căror produs e pe stoc cu
    // furnizor știut, și doar dintre furnizorii de pe paleți. Lista din
    // formular are `required`, dar ce vine prin HTTP nu se crede pe cuvânt.
    const furnizori = await FC.verificaLinii(
      produsIds.map((id, i) => ({ produs_id: parseInt(id, 10), cantitate: Number(cantitati[i] || 0), alegere: alegeriFurnizor[i] }))
    );
    if (furnizori.eroare) return await formularComandaNoua(ctx, { eroare: furnizori.eroare, valori });

    // Livrarea parțială se întreabă acum, nu după ce depozitul descoperă că
    // lipsește marfă. Radio-urile din formular au `required`, dar ce vine prin
    // HTTP nu se crede pe cuvânt: o comandă trimisă din altă parte ar intra
    // fără răspuns, iar depozitul ar rămâne iar cu întrebarea în brațe.
    if (!valori.livrare_partiala) {
      return await formularComandaNoua(ctx, {
        eroare: "Spune dacă clientul acceptă livrare parțială. Depozitul nu are ce face cu o comandă fără răspunsul ăsta.",
        valori,
      });
    }
    // Cum se face livrarea (Vali, 18.11.2026; lib/livrare-mod.js): se alege acum, la plasare.
    if (!valori.livrare_mod) {
      return await formularComandaNoua(ctx, {
        eroare: "Alege cum se face livrarea: o livrează agentul, o ridică clientul, o trimitem cu transport intern, cu transportator terț, cu Pall-Ex sau cu Sameday.",
        valori,
      });
    }
    // Costul transportului din cotație (Vali, 16.12.2026; lib/transport-comanda.js).
    const transportCitit = require("../lib/transport-comanda").citeste(ctx.body);
    {
      const e = require("../lib/transport-comanda").eroare(valori.livrare_mod, transportCitit);
      if (e) return await formularComandaNoua(ctx, { eroare: e, valori });
    }
    if (!valori.branding) {
      return await formularComandaNoua(ctx, {
        eroare: "Alege dacă produsele sunt cu branding Cash Machine sau nepersonalizate.",
        valori,
      });
    }

    // Clientul cu facturi întârziate NU mai e blocat aici. Până pe 03.11.2026
    // un client roșu primea „Comandă blocată”; Vali: „Nu mai bloca comenzile
    // pentru clienții întârziați, doar menționează că au întârzieri la plată.”
    // Mențiunea apare când e ales clientul în formular și stă pe pagina
    // comenzii cât timp restanța există — vezi `mentiuneIntarziere` din
    // modules/scadente.js.

    // Cursul BNR se ÎNGHEAȚĂ pe comandă, nu se recalculează la fiecare
    // deschidere. Altfel suma în lei s-ar schimba singură în fiecare
    // dimineață, iar o comandă de luna trecută n-ar mai semăna cu nimic din
    // contabilitate. La comenzile în lei nu se scrie nimic.
    const cursAzi = moneda === "RON" ? null : await require("./curs").laZiua(moneda, new Date().toISOString().slice(0, 10));
    const cursComanda = CC.laPlasare({ moneda, scris: cursCitit.valoare, bnr: cursAzi });
    // Datele complete ale clientului (Vali, 09.12.2026; lib/comanda-date-client.js):
    // fără adresă de livrare, persoană de contact, telefon, CUI și J comanda nu se salvează.
    {
      const CDC = require("../lib/comanda-date-client");
      const fisa = await db.prepare("SELECT id, nume, cui, reg_com, tara FROM parteneri WHERE id = ?").get(idClient);
      const deStoc = String(ctx.body.pentru_stoc || "") === "1" || (await CST.eClientulPropriu(idClient));
      const lipsa = CDC.lipsuri({ partener: fisa, livrare: livrareLa.valori, deStoc, livrareMod: valori.livrare_mod });
      if (lipsa.length) return await formularComandaNoua(ctx, { eroare: CDC.mesaj(lipsa, fisa), valori });
    }
    // Aceeași comandă de două ori (Vali, 21.12.2026; lib/comanda-dubla.js): pop-up, și se salvează doar după confirmare.
    if (String(ctx.body.confirm_dubla || "") !== "1") {
      const dubla = await require("../lib/comanda-dubla").gaseste(idClient, valori.linii).catch((e) => { console.error("[comenzi] verificarea comenzii duble:", e.message); return null; });
      if (dubla) return await formularComandaNoua(ctx, { valori, dubla });
    }
    const info = await db
      .prepare(
        `INSERT INTO comenzi (partener_id, numar, observatii, agent_id, data_livrare_ceruta, livrare_partiala, branding, moneda, curs_bnr, curs_bnr_data, termen_plata_zile, curs_manual)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      )
      .run(
        partener_id,
        numar || "",
        observatii || "",
        ctx.user ? ctx.user.id : null,
        String(ctx.body.data_livrare_ceruta || "") || null,
        valori.livrare_partiala,
        valori.branding,
        moneda,
        cursComanda.curs,
        cursComanda.data,
        termenPlata,
        cursComanda.manual
      );
    const comandaId = info.lastInsertRowid;
    // Comandă pentru stoc: bifată, sau făcută pe numele firmei noastre (lib/comanda-stoc.js).
    await CST.marcheaza(comandaId, ctx.body).catch((e) => console.error("[comenzi] pentru stoc:", e.message));
    await CMO.marcheaza(comandaId, ctx.body).catch((e) => console.error("[comenzi] mostre:", e.message));
    // Bifa de unitate protejată: factura făcută din comandă pleacă pe seria UPA (lib/upa.js).
    if (valori.upa) await db.prepare("UPDATE comenzi SET upa = 1 WHERE id = ?").run(comandaId);
    await db.prepare("UPDATE comenzi SET livrare_mod = ? WHERE id = ?").run(valori.livrare_mod, comandaId);
    await require("../lib/transport-comanda").salveaza(comandaId, valori.livrare_mod, transportCitit, ctx.user);
    await db
      .prepare("UPDATE comenzi SET livrare_adresa = ?, livrare_contact = ?, livrare_telefon = ?, livrare_email = ? WHERE id = ?")
      .run(livrareLa.valori.livrare_adresa || null, livrareLa.valori.livrare_contact || null, livrareLa.valori.livrare_telefon || null, livrareLa.valori.livrare_email || null, comandaId);
    await tineMinteAdresa(ctx.body, idClient, livrareLa.valori.livrare_adresa, ctx.user && ctx.user.id, { contact: livrareLa.valori.livrare_contact, telefon: livrareLa.valori.livrare_telefon });

    const insertLinie = db.prepare(
      `INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, um, furnizor_id, furnizor_text, furnizor_sursa)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (let i = 0; i < produsIds.length; i++) {
      const cant = Number(cantitati[i] || 0);
      const produsId = parseInt(produsIds[i], 10);
      if (cant > 0 && produsId) {
        const f = furnizori.deScris[i];
        const ales = f && !f.pastreaza ? f : null;
        await insertLinie.run(
          comandaId,
          produsId,
          cant,
          preturiCitite[i] && preturiCitite[i].ok ? preturiCitite[i].valoare : 0,
          String(unitati[i] || "").trim() || null,
          ales ? ales.furnizor_id || null : null,
          ales ? ales.furnizor_text || null : null,
          ales ? "stoc" : null
        );
      }
    }
    if (moneda === "RON") await scrieMonedeLinii(comandaId, produsIds, cantitati, conversie.extra);

    // Anuntul pe email nu are voie sa strice plasarea comenzii: daca serverul
    // de mail e picat, comanda ramane, iar esecul se vede in istoricul de
    // emailuri, cu motivul scris pe el.
    try {
      await anuntaComandaNoua(comandaId, ctx.user);
    } catch (e) {
      console.error("[comenzi] anunt comanda noua:", e.message);
    }

    // Comanda NU mai pleacă direct în producție. Drumul ei e cel cerut de
    // Vali: intră în lista depozitului („comenzi deschise”), acolo se face
    // potrivirea cu stocul, și abia dacă marfa lipsește depozitul o comandă
    // mai departe — la un terț sau la producție. Vezi modules/warehouse.js.
    // Până acum salvarea nu spunea nimic: pagina se schimba și atât, iar
    // agentul rămânea cu întrebarea „a intrat sau nu?" — cererea lui Vali,
    // 27.10.2026. Mesajul e pe pagina comenzii, nu o alertă: acolo se vede și
    // comanda, deci confirmarea și dovada stau la un loc.
    redirect(ctx.res, `/comenzi/${comandaId}?ok=plasata`);
  });

  router.get("/comenzi/:id", async (ctx) => {
    const comanda = await db
      .prepare(
        `SELECT c.*, p.nume AS partener_nume, p.termen_plata_zile AS partener_termen
           FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?`
      )
      .get(ctx.params.id);
    if (!comanda) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/comenzi", body: "<p>Comandă inexistentă.</p>" }));

    // `cere_furnizor`: produsul e dintr-o familie cu „Furnizor" ales dintr-o
    // listă (lib/furnizor-comanda.js) — acolo se spune și când furnizorul n-a
    // fost ales încă.
    const linii = await db
      .prepare(
        `SELECT cl.*, p.denumire, p.unitate_masura, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod_produs,
                f.nume AS furnizor_nume,
                CASE WHEN EXISTS (SELECT 1 FROM cod_caracteristici cc
                                   WHERE cc.familie_id = p.cod_familie_id AND ${FC.conditieFurnizor("cc")})
                     THEN 1 ELSE 0 END AS cere_furnizor
         FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id
         LEFT JOIN parteneri f ON f.id = cl.furnizor_id
         WHERE cl.comanda_id = ?`
      )
      .all(comanda.id);
    const total = linii.reduce((s, l) => s + l.cantitate * l.pret_unitar, 0);
    const facturi = await db
      .prepare("SELECT id, serie, numar, status FROM (SELECT * FROM facturi WHERE activ = 1) facturi WHERE comanda_id = ? OR id IN (SELECT factura_id FROM facturi_comenzi WHERE comanda_id = ?) ORDER BY id")
      .all(comanda.id, comanda.id);
    const factura = facturi[0] || null;
    // Proformele comenzii și dacă omul are voie să emită una (modules/proforme.js).
    const PFM = require("./proforme");
    const proforme = await PFM.aleComenzii(comanda.id);
    const poateProforma = await PFM.poateEmite(ctx.user, comanda.id).catch(() => false);

    // Cum stă comanda față de stoc — aceeași socoteală pe care o vede și
    // depozitul, ca agentul să nu întrebe pe telefon „a venit marfa?”.
    const warehouse = require("./warehouse");
    let stoc = { linii: [], acoperiteTot: false, acoperitePartial: false };
    try {
      stoc = await warehouse.potrivire(comanda.id);
    } catch (e) {
      console.error("[comenzi] potrivire cu stocul:", e.message);
    }
    const stocPeLinie = new Map(stoc.linii.map((l) => [Number(l.id), l]));
    const rezervareActiva = stoc.linii.find((l) => l.rezervare);
    // Ce a ieșit din depozit pe comandă și ce se poate factura (lib/iesit-comanda.js).
    const iesitDinDepozit = await require("../lib/iesit-comanda").stare(comanda.id).catch(() => null);
    // Livrat cu aviz și rămas de livrat (Vali, 04.12.2026; lib/livrat-aviz.js).
    const livratCuAviz = await require("../lib/livrat-aviz").stare(comanda.id).catch(() => null);
    const aprovizionari = await db
      .prepare(
        `SELECT a.*, p.denumire AS produs, ${require("../lib/um-cerere").SQL_UM} AS um_cerere
           FROM aprovizionari a JOIN produse p ON p.id = a.produs_id
           ${require("../lib/um-cerere").JOIN_UM}
         WHERE a.comanda_id = ? ORDER BY a.id DESC`
      )
      .all(comanda.id);
    // Comenzile de producție din spatele comenzii, cu recepția lor din depozit:
    // agentul vede singur unde e marfa — în lucru, gata, de preluat, preluată.
    const productie = await db
      .prepare(
        `SELECT cp.id, cp.numar, cp.tip_produs, cp.cantitate, cp.um, cp.status, cp.data_livrare, cp.data_finalizare,
                r.id AS receptie_id, r.numar AS receptie_numar, r.stare AS receptie_stare
           FROM comenzi_productie cp
           LEFT JOIN receptii r ON r.id = cp.receptie_id
          WHERE cp.comanda_id = ? ORDER BY cp.id`
      )
      .all(comanda.id)
      .catch(() => []);

    // Fiecare mută bucata lui de drum: producția „în producție” și
    // „finalizat”, depozitul stările de stoc și livrarea, financiarul
    // facturarea. Agentul nu are stările de livrare — el nu vede când pleacă
    // marfa din depozit, deci n-are de unde să știe; își poate anula doar
    // comanda lui. Lista e în lib/comenzi-stari.js.
    const stariDePus = stari.stariPermise(ctx.user, comanda);
    // Statusul pe produs (lib/status-linii.js): coloana apare la comenzile cu
    // mai multe produse; bifele și formularul, doar cui poate muta comanda.
    const SL = require("../lib/status-linii");
    const peProduse = linii.length > 1 && !["ciorna", "anulata"].includes(String(comanda.status));
    const poateStatusLinii = peProduse && stariDePus.length > 0;
    const mesajStatusLinii = ctx.query.status_linii_eroare
      ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(ctx.query.status_linii_eroare))}</div>`
      : ctx.query.status_linii_ok
        ? `<div class="flash" role="status">${esc(String(ctx.query.status_linii_ok))}</div>`
        : "";
    // Ștergerea e doar a adminului. Nu e un pas din flux — e ștergere
    // definitivă din bază, cu linii cu tot. Pentru „comanda nu se mai face”
    // există „anulată”, care lasă urma pe client și motivul scris.
    const potiSterge = ctx.user && ctx.user.rol === "admin";

    // Răspunsul clientului la livrarea parțială. Îl poate schimba agentul
    // comenzii sau un admin — e o informație luată la telefon, nu o decizie
    // a depozitului, deci depozitul n-o rescrie.
    // Cine poate umbla la comandă, și ce s-a umblat până acum.
    const clientFisa = await db
      .prepare("SELECT id, agent_id FROM parteneri WHERE id = ?")
      .get(comanda.partener_id)
      .catch(() => null);
    const potiModifica = IST.poateEdita(ctx.user, comanda, clientFisa);
    const istoric = await citesteIstoric(comanda.id);
    // Acordul producției (lib/acord-productie.js): ce așteaptă și tot istoricul.
    const cereri = await ACP.aleComenzii(comanda.id);
    const preluata = await ACP.preluataInProductie(comanda.id);
    const blocuriAcord = ACP_HTML.peComanda({ user: ctx.user, cereri, preluata, query: ctx.query });

    // Clientul are facturi trecute de scadență? Comanda nu se oprește (Vali,
    // 03.11.2026) — doar se spune, sus, ca să știe oricine se uită pe ea.
    // Se socotește acum, din solduri: un client care a plătit azi nu mai
    // poartă mențiunea azi. Pe o comandă anulată n-are rost.
    let intarziere = null;
    if (comanda.status !== "anulata") {
      try {
        const sc = require("./scadente");
        intarziere = sc.mentiuneIntarziere(await sc.stareClient(comanda.partener_id));
      } catch (e) {
        intarziere = null;
      }
    }
    const vedeScadente = (() => {
      try { return require("../lib/auth").poateAccesa(ctx.user, "/scadente"); } catch (e) { return false; }
    })();
    // Etichetele de produs ale comenzii (Vali, 16.11.2026: „selectezi comanda
    // și faci etichete pentru ea”). Butonul îl vede cine are generatorul de
    // etichete; în paranteză, câte loturi are deja comanda.
    const vedeEtichete = (() => {
      try { return require("../lib/auth").poateAccesa(ctx.user, "/productie/etichete"); } catch (e) { return false; }
    })();
    const loturiEtichete = vedeEtichete ? await require("./etichete-produs").numarLoturiComanda(comanda.id).catch(() => 0) : 0;

    const acceptaPartial = livrare.acceptaPartial(comanda);
    const potiRaspundeLivrare =
      ctx.user && (ctx.user.rol === "admin" || Number(comanda.agent_id) === Number(ctx.user.id) || ctx.user.rol === "vanzari");
    const formLivrare = (etichetaButon) =>
      `<form method="post" action="/comenzi/${comanda.id}/livrare-partiala" class="inline-form" style="gap:6px;margin-top:6px">
         <select name="livrare_partiala">
           <option value="da"${livrare.raspuns(comanda) === "da" ? " selected" : ""}>acceptă livrare parțială</option>
           <option value="nu"${livrare.raspuns(comanda) === "nu" ? " selected" : ""}>doar comanda completă</option>
         </select>
         <button class="btn small" type="submit">${esc(etichetaButon)}</button>
       </form>`;

    // Ce lipsește e deja comandat la un furnizor? (Vali, 14.12.2026)
    const CF = require("../lib/comandat-furnizor");
    const lipsesc = linii.filter((l) => { const st = stocPeLinie.get(Number(l.id)); return st && st.ramas > 0.0001 && st.lipsa > 0.0001 && l.produs_id; }).map((l) => l.produs_id);
    const comandatLaFurnizor = lipsesc.length ? await CF.pentru(lipsesc, { comandaId: comanda.id }).catch((e) => { console.error("[comenzi] comandat la furnizor:", e.message); return new Map(); }) : new Map();
    const veziProcurement = !!(ctx.user && require("../lib/auth").poateAccesa(ctx.user, "/procurement/comenzi"));

    const body = `
      ${baraStatus(comanda, { cuProductie: productie.length > 0 || aprovizionari.some((a) => a.sursa === "productie") })}
      ${CST.banner(comanda)}
      ${CMO.banner(comanda)}
      ${ctx.query.mostre_ok ? `<div class="flash" data-mostre-ok>${esc(String(ctx.query.mostre_ok))}</div>` : ""}
      ${ctx.query.mostre_eroare ? `<div class="flash" data-mostre-eroare style="border-color:var(--danger);color:var(--danger)">${esc(String(ctx.query.mostre_eroare))}</div>` : ""}
      ${CMO.buton(comanda, ctx.user)}
      ${ctx.query.anulare_ok ? `<div class="flash" data-anulare-ok>${esc(String(ctx.query.anulare_ok))}</div>` : ""}
      ${ctx.query.anulare_eroare ? `<div class="flash" data-anulare-eroare style="border-color:var(--danger);color:var(--danger)">${esc(String(ctx.query.anulare_eroare))}</div>` : ""}
      ${comanda.rest_anulat_la ? `<div class="flash" data-rest-anulat>Restul comenzii a fost anulat pe ${esc(String(comanda.rest_anulat_la).slice(0, 10).split("-").reverse().join("."))}${comanda.rest_anulat_de ? " de " + esc(comanda.rest_anulat_de) : ""}${comanda.anulare_motiv ? ": " + esc(comanda.anulare_motiv) : ""}. Ce s-a livrat rămâne livrat.</div>` : ""}
      ${await blocAnulareCuRetur(ctx, comanda)}
      ${await blocIntoarceRest(ctx, comanda)}
      ${
        CST.eDeStoc(comanda) && ctx.user && ctx.user.rol === "admin" && !["anulata", "ciorna", CST.STARE].includes(String(comanda.status))
          ? `<form method="post" action="/comenzi/${comanda.id}/pe-stoc" class="inline-form" style="margin:0 0 10px" onsubmit="return confirm('Marfa comenzii e în depozit? Comanda se închide ca intrată în stoc.')"><button class="btn secondary small" type="submit" data-inchide-pe-stoc>Marfa e în depozit — închide comanda</button></form>`
          : ""
      }
      ${
        ctx.query.eroare_proforma
          ? `<div class="detail-box" data-eroare-proforma style="border-left:4px solid var(--danger,#b42318);max-width:820px;margin-bottom:12px">
               <strong style="color:var(--danger,#b42318)">Proforma nu s-a emis.</strong> ${esc(String(ctx.query.eroare_proforma))}</div>`
          : ""
      }
      ${
        intarziere
          ? `<div class="detail-box intarziere-plata" style="border-left:4px solid var(--danger,#b42318);max-width:820px;margin-bottom:12px">
               <strong style="color:var(--danger,#b42318)">${esc(intarziere)}</strong>
               ${vedeScadente ? `<a href="/scadente" style="margin-left:6px">Vezi scadențele</a>` : ""}
             </div>`
          : ""
      }
      <div class="detail-box">
        <div class="detail-grid">
          <div><div class="k">Client</div>${esc(comanda.partener_nume)}</div>
          <div><div class="k">Data</div>${esc(comanda.data)}</div>
          <div><div class="k">Status</div>${stari.etichetaComenzii(comanda)}</div>
          <div><div class="k">Moneda</div>${esc(comanda.moneda || "RON")}${
            CC.eticheta(comanda) ? `<div style="font-size:12px;color:var(--text-muted)">curs ${esc(CC.eticheta(comanda))}</div>` : ""
          }</div>
          <div><div class="k">Termen de plată</div>${celulaTermenPlata(comanda)}</div>
          <div><div class="k">Livrare parțială</div>${livrare.eticheta(comanda)}${
            potiRaspundeLivrare && comanda.status !== "anulata" && !comanda.factura_id
              ? formLivrare(livrare.raspuns(comanda) ? "Schimbă" : "Răspunde")
              : ""
          }</div>
          <div><div class="k">Branding</div>${BR.eticheta(comanda)}</div>
          <div data-livrare-mod-comanda><div class="k">Livrarea</div>${esc(require("../lib/livrare-mod").text(comanda))}</div>
          ${require("../lib/transport-comanda").text(comanda) ? `<div data-transport-comanda-pagina><div class="k">Transport</div>${esc(require("../lib/transport-comanda").text(comanda))}</div>` : ""}
          <div data-livrare-la-comanda><div class="k">Livrare la</div>${
            LL.randuri(comanda).length
              ? LL.randuri(comanda).map((r) => `<div><span style="color:var(--text-muted);font-size:12px">${esc(r.eticheta)}:</span> ${esc(r.valoare)}</div>`).join("")
              : `<span style="color:var(--text-muted)">nescris${potiModifica ? ` · <a href="/comenzi/${comanda.id}/editare">pune-l</a>` : ""}</span>`
          }</div>
          <div data-indrumare-comanda><div class="k">De unde se livrează</div>${require("../lib/indrumare-comanda").formular(comanda, ctx.user, "")}${
            ctx.query.eroare && !ctx.query.eroare_proforma ? `<div style="color:var(--danger);font-size:13px;margin-top:4px" role="alert">${esc(String(ctx.query.eroare))}</div>` : ""
          }</div>
          <div data-upa-comanda><div class="k">Factura</div>${Number(comanda.upa) === 1 ? '<span class="badge albastru">unitate protejată (UPA)</span>' : "serie normală"}</div>
          <div><div class="k">Observații</div>${esc(comanda.observatii) || "—"}</div>
        </div>
      </div>
      ${
        !livrare.raspuns(comanda) && comanda.status !== "anulata"
          ? `<p style="max-width:820px;color:var(--text-muted);font-size:13px;margin:0 0 12px">
               Comanda asta e de dinainte să întrebăm despre livrarea parțială. Până primește un răspuns,
               depozitul o tratează ca „doar comanda completă” — nu pleacă nimic pe jumătate din greșeală.
             </p>`
          : ""
      }

      ${mesajStatusLinii}
      ${table(
        ["Produs", "Cantitate", "UM", "Preț unitar", "Subtotal", "În stoc acum", "Comandat la furnizor"].concat(peProduse ? ["Status"] : []),
        linii.map((l) => {
          const st = stocPeLinie.get(Number(l.id));
          const stocTxt = !st
            ? "—"
            : st.ramas <= 0.0001
              ? '<span class="badge verde">livrată</span>'
              : st.lipsa <= 0.0001
                ? '<span class="badge verde">tot pe stoc</span>'
                : st.acoperit > 0.0001
                  ? `<span class="badge galben">parțial ${st.acoperit.toLocaleString("ro-RO", { maximumFractionDigits: 3 })}</span>`
                  : '<span class="badge rosu">lipsă</span>';
          return [
            // Codul generat stă sub denumire, nu în locul ei: după el se caută
            // produsul în producție și în depozit, iar denumirea e ce
            // recunoaște clientul la telefon.
            esc(l.denumire) +
              (l.cod_produs ? `<br><span class="mic" style="color:var(--text-muted)">${esc(l.cod_produs)}</span>` : "") +
              FC.randFurnizor(l),
            l.cantitate,
            // Unitatea scrisă pe linie bate pe cea din nomenclator: acolo e
            // unitatea în care ținem produsul, aici cea în care s-a comandat.
            esc(l.um || l.unitate_masura),
            pretIn(l.pret_unitar, comanda.moneda) +
              (String(comanda.moneda || "RON") === "RON" && ML.nota(l) ? `<br><span class="mic" style="color:var(--text-muted)" data-pret-valuta>${esc(ML.nota(l))}</span>` : ""),
            sumaIn(l.cantitate * l.pret_unitar, comanda.moneda),
            stocTxt,
            // Doar unde lipsește marfă: e comandat produsul sau materia lui, și când vine (lib/comandat-furnizor.js).
            st && st.ramas > 0.0001 && st.lipsa > 0.0001 && l.produs_id ? `<span data-comandat-furnizor="${l.id}">${CF.celula(comandatLaFurnizor.get(Number(l.produs_id)), { cuLegatura: veziProcurement })}</span>` : "—",
          ].concat(
            peProduse
              ? [
                  `<span data-status-linie="${l.id}">${poateStatusLinii ? `<label style="display:flex;align-items:center;gap:6px;font-weight:400;margin:0"><input type="checkbox" name="linie" value="${l.id}" form="status-linii" style="width:auto" aria-label="alege produsul"> ` : ""}${stari.eticheta(SL.efectiv(l, comanda))}${poateStatusLinii ? "</label>" : ""}${notaNefacturat(l, comanda)}${
                    SL.areStatusPropriu(l, comanda) && l.status_linie_de
                      ? `<div class="mic" style="color:var(--text-muted);font-size:11px">pus de ${esc(l.status_linie_de)}${l.status_linie_la ? ", " + esc(String(l.status_linie_la).slice(0, 16)) : ""}</div>`
                      : ""
                  }</span>`,
                ]
              : []
          );
        })
      )}
      ${
        poateStatusLinii
          ? `<form id="status-linii" method="post" action="/comenzi/${comanda.id}/status-linii" data-status-linii style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0 10px;font-size:13px">
              <span>Produsele bifate:</span>
              <select name="status" style="width:auto">
                ${stariDePus.map((s) => `<option value="${s}">${esc(stari.PASI_ETICHETE[s] || s.replace(/_/g, " "))}</option>`).join("")}
                <option value="${SL.RESET}">— la fel ca toată comanda —</option>
              </select>
              <button type="submit" class="btn small">Schimbă statusul la produsele bifate</button>
              <span class="mic" style="color:var(--text-muted)">Doar marcaj: nu mișcă stoc și nu emite factură. Când toate produsele au aceeași stare, trece și comanda pe ea.</span>
            </form>`
          : ""
      }
      <div class="totals"><span class="grand">Total: ${esc(sumaIn(total, comanda.moneda))}</span></div>
      ${
        String(comanda.moneda || "RON") !== "RON"
          ? `<p style="margin:2px 0 0;text-align:right;color:var(--text-muted);font-size:13px">${esc(
              CC.explica(total, comanda)
            )}</p>`
          : ""
      }

      ${
        potiModifica
          ? `<p style="margin:10px 0 0"><a class="btn secondary" href="/comenzi/${comanda.id}/editare">Modifică comanda</a></p>`
          : ""
      }

      ${
        comanda.verificata_depozit_la
          ? `<div class="detail-box" style="margin-top:12px">
               <strong>Depozitul a verificat comanda</strong> la ${esc(String(comanda.verificata_depozit_la).slice(0, 16))}
               ${comanda.verificata_depozit_de ? " — " + esc(comanda.verificata_depozit_de) : ""}.
               ${stoc.acoperiteTot ? "Toată marfa e disponibilă." : stoc.acoperitePartial ? "O parte din marfă e disponibilă." : "Marfa nu e pe stoc."}
             </div>`
          : `<p style="color:var(--text-muted);font-size:13px;margin-top:12px">Comanda așteaptă verificarea depozitului.</p>`
      }
      ${
        require("../lib/iesit-comanda").rezumatHtml(iesitDinDepozit, esc) +
        require("../lib/livrat-aviz").html(livratCuAviz, {
          esc, comandaId: comanda.id, bani: (v) => sumaIn(v, comanda.moneda),
          poateFactura: Boolean(iesitDinDepozit && iesitDinDepozit.cevaFacturabil && !comanda.factura_id && comanda.status !== "anulata"),
        }) +
        (ctx.query.rezervare_eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(ctx.query.rezervare_eroare))}</div>` : "") +
        (ctx.query.rezervare_ok ? `<div class="flash" role="status">${esc(String(ctx.query.rezervare_ok))}</div>` : "") +
        (rezervareActiva
          ? `<p class="badge galben" data-rezervat-pana>Stoc rezervat până la ${esc(require("../lib/rezervare-comanda").panaLaText(rezervareActiva.rezervare.expira_la))} inclusiv — după aceea se eliberează singur.</p>`
          : "")
      }
      ${
        aprovizionari.length
          ? `<h2>Aprovizionare cerută</h2>
             ${table(
               ["Produs", "Cantitate", "Sursă", "Termen cerut", "Termen confirmat", "Status"],
               aprovizionari.map((a) => [
                 esc(a.produs),
                 // Cu unitatea cererii (a liniei comenzii), ca să nu se citească altfel.
                 esc([a.cantitate, a.um_cerere].filter((x) => x != null && String(x).trim() !== "").join(" ")),
                 a.sursa === "productie" ? "producție" : "terț",
                 esc(a.termen_cerut || "—"),
                 esc(a.termen_confirmat || "—"),
                 esc(STARE_CERERE[a.status] || a.status),
               ])
             )}`
          : ""
      }
      ${
        productie.length
          ? `<h2>În producție pentru comanda asta</h2>
             ${table(
               ["Comanda de producție", "Produs", "Cantitate", "Stare", "Depozit"],
               productie.map((p) => [
                 `<a href="/productie/${p.id}">${esc(p.numar || "#" + p.id)}</a>`,
                 esc(p.tip_produs || "—"),
                 esc([p.cantitate, p.um].filter(Boolean).join(" ")),
                 stari.eticheta(p.status) + (p.data_finalizare ? `<br><span style="font-size:12px;color:var(--text-muted)">gata pe ${esc(p.data_finalizare)}</span>` : ""),
                 p.receptie_id
                   ? p.receptie_stare === "finalizata"
                     ? '<span class="badge verde">preluată în depozit</span>'
                     : p.receptie_stare === "anulata"
                       ? '<span class="badge gri">recepție anulată</span>'
                       : '<span class="badge galben">de preluat în depozit</span>'
                   : ["finalizata", "facturata"].includes(p.status)
                     ? '<span class="badge galben">la producție</span>'
                     : "—",
               ])
             )}`
          : ""
      }

      ${
        comanda.status === "ciorna"
          ? `<div class="detail-box" style="border-left:4px solid var(--warn,#c07018);max-width:820px;margin-bottom:14px">
               <strong>Comandă citită dintr-un email.</strong>
               ${comanda.email_mesaj_id ? `<a href="/email/${comanda.email_mesaj_id}">Vezi mesajul</a> · ` : ""}
               Liniile de mai jos au fost ghicite din text — verifică-le, pune prețurile, și abia apoi validează.
               Până validezi tu, nu pleacă niciun email către birou sau depozit.
               <form method="post" action="/comenzi/${comanda.id}/valideaza" style="margin-top:10px"
                     onsubmit="return confirm('Comanda devine „nouă” și pleacă anunțul către birou și depozit. Continui?')">
                 <button class="btn" type="submit">Validează și trimite anunțul</button>
               </form>
             </div>`
          : ""
      }
      ${
        stoc.acoperitePartial && !comanda.factura_id && comanda.status !== "anulata"
          ? `<h2>Ce faci cu comanda</h2>
             <div class="toolbar" style="flex-wrap:wrap;gap:8px">
               ${
                 stoc.acoperiteTot
                   ? `<a class="btn" href="/comenzi/${comanda.id}/facturare" data-spre-facturare>${stari.eFacturataPartial(comanda) ? "Facturează restul comenzii" : "Facturează tot"}</a>`
                   : acceptaPartial
                     ? `<a class="btn" href="/comenzi/${comanda.id}/facturare" data-spre-facturare>Facturează parțial ce e în stoc</a>`
                     : `<span style="color:var(--text-muted);font-size:13px;max-width:460px">
                          ${livrare.raspuns(comanda) === "nu" ? "Clientul a cerut comanda completă" : "Nu știm dacă clientul acceptă parțial"} —
                          nu se facturează pe bucăți. Comanda așteaptă marfa, sau schimbi răspunsul mai sus.
                        </span>`
               }
               <form method="post" action="/comenzi/${comanda.id}/decizie" class="inline-form">
                 <input type="hidden" name="decizie" value="astept">
                 <button class="btn secondary" type="submit">Aștept comanda completă</button>
               </form>
               ${require("../lib/rezervare-comanda").formular({ comandaId: comanda.id, inapoi: "crm", esc, activa: rezervareActiva ? rezervareActiva.rezervare.expira_la : null })}
               ${
                 rezervareActiva
                   ? `<form method="post" action="/depozit/comanda/${comanda.id}/elibereaza" class="inline-form">
                        <input type="hidden" name="inapoi" value="crm">
                        <button class="link-btn" type="submit">Renunț la rezervare</button>
                      </form>`
                   : ""
               }
             </div>
             ${comanda.decizie_agent === "astept" ? '<p style="color:var(--text-muted);font-size:13px">Ai ales să aștepți comanda completă.</p>' : ""}`
          : ""
      }

      <h2>Acțiuni</h2>
      ${
        stariDePus.length
          ? `<form method="post" action="/comenzi/${comanda.id}/status" class="form" style="max-width:360px">
              <label class="field"><span>Schimbă status</span>
                <select name="status">
                  ${stariDePus
                    .map((s) => `<option value="${s}" ${s === comanda.status ? "selected" : ""}>${esc(stari.PASI_ETICHETE[s] || s.replace(/_/g, " "))}</option>`)
                    .join("")}
                </select>
              </label>
              <button type="submit" class="btn small">Actualizează status</button>
              <div class="mic" style="color:var(--text-muted);margin-top:4px">Doar pașii care sunt ai tăi. Restul îi mută depozitul, producția sau facturarea.</div>
            </form>`
          : `<p style="color:var(--text-muted);font-size:13px;max-width:520px">
               Pe comanda asta n-ai pași de mutat. Depozitul o verifică pe stoc, producția o face, facturarea o închide —
               iar tu vei putea cere factura când ajunge „în stoc depozit”.
             </p>`
      }

      <div class="toolbar" style="margin-top:14px">
        ${
          facturi.length
            ? facturi
                .map(
                  (f) =>
                    `<a href="/facturi/${f.id}" class="btn secondary">Factura ${esc(f.serie || "")}${esc(String(f.numar || f.id))}${String(f.status) === "ciorna" ? " (ciornă)" : ""}</a>`
                )
                .join(" ") +
              (iesitDinDepozit && iesitDinDepozit.cevaFacturabil && !comanda.factura_id && comanda.status !== "anulata"
                ? ` <a class="btn" href="/comenzi/${comanda.id}/facturare" data-spre-facturare>Facturează ce a mai ieșit</a>`
                : "")
            : poateFactura(comanda)
              ? `<a class="btn" href="/comenzi/${comanda.id}/facturare" data-spre-facturare>Facturează</a>`
              : `<span style="color:var(--text-muted);font-size:13px">Facturarea se deblochează la statusul „în stoc depozit”.</span>`
        }
        ${
          poateProforma && comanda.status !== "anulata" && linii.length
            ? `<form method="post" action="/comenzi/${comanda.id}/proforma" class="inline-form" style="display:inline-flex;gap:6px;align-items:center">${require("../lib/aviz").alegeFirma("cm", { compact: true })}<button type="submit" class="btn secondary" data-emite-proforma>${
                proforme.some((f) => Number(f.anulat) !== 1) ? "Emite proformă din nou" : "Emite proformă"
              }</button></form>`
            : ""
        }
        ${
          // Avizul nu se mai face din comandă, ci doar la livrare (Vali, 16.12.2026). Aici doar se
          // deschid avizele deja emise la ieșirea din depozit, ca să poată fi tipărite din nou.
          (livratCuAviz && livratCuAviz.avize ? livratCuAviz.avize : [])
            .map((a) => `<a class="btn secondary" href="/avize/${Number(a.id)}" target="_blank" data-vezi-aviz="${Number(a.id)}" title="Deschide avizul ca să-l tipărești din nou">Avizul ${esc(a.serie || "")} ${esc(String(a.numar))}</a>`)
            .join(" ")
        }
        <a class="btn secondary" href="/comenzi/${comanda.id}/tipar" target="_blank" data-tipar-comanda>Tipărește comanda</a>
        <a class="btn secondary" href="/comenzi/${comanda.id}/tipar?pdf=1" target="_blank" data-pdf-comanda>Salvează PDF</a>
        ${proforme
          .map(
            (f) =>
              `<a href="/proforme/${f.id}" target="_blank" class="btn secondary" data-proforma="${f.id}">Proforma ${esc(f.serie)} ${esc(String(f.numar))}${Number(f.anulat) === 1 ? " (anulată)" : ""}</a>`
          )
          .join(" ")}
        ${
          vedeEtichete
            ? `<a class="btn secondary" href="/productie/etichete/comanda/${comanda.id}">Etichete produs${
                loturiEtichete ? ` (${loturiEtichete} ${loturiEtichete === 1 ? "lot" : "loturi"})` : ""
              }</a>`
            : ""
        }
        ${
          potiSterge
            ? `<form method="post" action="/comenzi/${comanda.id}/sterge" class="inline-form"
                     onsubmit="return confirm('Ștergi DEFINITIV comanda ${esc(String(comanda.numar || "#" + comanda.id)).replace(/'/g, "")}, cu tot cu linii? Nu se mai poate întoarce. Dacă vrei doar s-o oprești, pune-o pe „anulată”.')">
                 <button type="submit" class="link-btn danger">Șterge comanda</button>
               </form>`
            : ""
        }
      </div>
      ${blocuriAcord.istoric}
      ${
        istoric.length
          ? `<h2>Ce s-a modificat pe comandă</h2>
             <p style="margin:-6px 0 8px;color:var(--text-muted);font-size:13px">
               Cea mai nouă schimbare sus. Rândurile de aici nu se șterg și nu se corectează — asta e tot rostul lor.
             </p>
             ${table(
               ["Când", "Cine", "Ce", "Era", "A rămas"],
               istoric.map((h) => [
                 esc(String(h.la || "").slice(0, 16)),
                 esc(h.utilizator_nume || "—"),
                 esc(h.ce),
                 h.vechi ? esc(h.vechi) : '<span style="color:var(--text-muted)">—</span>',
                 h.nou ? esc(h.nou) : '<span style="color:var(--text-muted)">—</span>',
               ])
             )}`
          : ""
      }
      ${await require("../lib/bon-consum").bloc(ctx.user, comanda, ctx.query)}
      ${await require("../lib/cost-loturi").blocComanda(ctx.user, comanda.id)}
    `;
    // Confirmarea de după salvare. Nu se ține în sesiune și nu se scrie în
    // bază: e un cuvânt pe un ecran, iar dacă omul dă refresh și-l mai vede o
    // dată nu strică nimic — pe când o confirmare pierdută îl face să salveze
    // a doua oară.
    const n = Number(ctx.query.n) || 0;
    const MESAJE = {
      plasata: `Comanda ${comanda.numar || "#" + comanda.id} a fost salvată${
        comanda.partener_nume ? " pentru " + comanda.partener_nume : ""
      }. ${linii.length} ${linii.length === 1 ? "linie" : "linii"}, total ${sumaIn(total, comanda.moneda)}.`,
      modificat: `Salvat. ${n} ${n === 1 ? "schimbare scrisă" : "schimbări scrise"} în istoricul comenzii.`,
      nimic: "N-a fost nimic de schimbat — comanda a rămas cum era.",
      asteapta_productia: `Comanda e preluată în producție: modificarea (${n} ${n === 1 ? "schimbare" : "schimbări"}) NU s-a aplicat încă. A plecat la producție, de revalidat — comanda rămâne cum era până o aprobă.`,
    };
    const flash = MESAJE[String(ctx.query.ok || "")] || null;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Comandă ${comanda.numar || "#" + comanda.id}`, active: "/comenzi", body: blocuriAcord.sus + body, flash }));
  });

  // Validarea unei ciorne născute dintr-un email. O poate apăsa agentul comenzii
  // sau un administrator — nu depozitul, fiindcă nu el a vorbit cu clientul.
  // ---- modificarea unei comenzi ------------------------------------------
  //
  // Cererea lui Vali, 27.10.2026: ownerul clientului poate schimba orice
  // comandă a lui, dar rămâne scris ce s-a umblat, când și de cine.
  //
  // „Orice comandă” chiar înseamnă orice — și cele facturate, și cele
  // anulate. Nu se blochează nimic; se SPUNE ce urmări are, înainte de
  // salvare, și se scrie în istoric după. Vezi `avertismente` din
  // lib/comanda-istoric.js.
  async function formularEditare(ctx, comanda, { eroare, valori } = {}) {
    const client = await db.prepare("SELECT id, nume, agent_id FROM parteneri WHERE id = ?").get(comanda.partener_id);
    const parteneri = await db
      .prepare("SELECT id, nume, cui, agent_id, termen_plata_zile FROM parteneri WHERE tip != 'furnizor' ORDER BY nume")
      .all();
    const agentiToti = await db.prepare("SELECT id, nume FROM utilizatori ORDER BY nume").all();
    const produseToate = await db
      .prepare("SELECT id, cod, denumire, pret_vanzare, categorie, unitate_masura FROM produse WHERE activ = 1 ORDER BY denumire")
      .all();
    const familiiPagina = await familiiPentruFormular();
    const mentiuni = await require("./scadente").mentiuniClienti().catch(() => null);

    const liniiBaza = await db
      .prepare(
        `SELECT cl.produs_id, cl.cantitate, cl.pret_unitar, cl.um, cl.furnizor_id, cl.furnizor_text, f.nume AS furnizor_nume,
                cl.moneda, cl.pret_valuta, cl.curs
           FROM comenzi_linii cl LEFT JOIN parteneri f ON f.id = cl.furnizor_id
          WHERE cl.comanda_id = ? ORDER BY cl.id`
      )
      .all(comanda.id);
    // Fără produsele parcate — în afară de cele deja puse pe comanda asta, care trebuie să se poată salva la loc.
    const produse = await require("../lib/cod-vechi").pentruAles(produseToate, liniiBaza.map((l) => l.produs_id));
    // Furnizorul scris deja pe fiecare produs al comenzii — și după o eroare
    // de salvare, când liniile vin din formular, nu din bază.
    const furnizorVechi = new Map(
      liniiBaza.map((l) => [Number(l.produs_id), { cheie: FL.cheiaLiniei(l), eticheta: FL.eticheta(l, l.furnizor_nume) }])
    );
    const v = valori || {
      partener_id: comanda.partener_id,
      numar: comanda.numar,
      data_livrare_ceruta: comanda.data_livrare_ceruta,
      livrare_partiala: livrare.raspuns(comanda),
      upa: Number(comanda.upa) === 1 ? 1 : 0,
      pentru_stoc: Number(comanda.pentru_stoc) === 1 ? "1" : "",
      mostre: Number(comanda.mostre) === 1 ? "1" : "",
      stoc_ca: comanda.stoc_ca,
      livrare_mod: require("../lib/livrare-mod").valid(comanda.livrare_mod),
      transport_cost: comanda.transport_cost == null ? "" : comanda.transport_cost,
      transport_refacturat: Number(comanda.transport_refacturat) === 1 ? 1 : 0,
      livrare_adresa: comanda.livrare_adresa,
      livrare_contact: comanda.livrare_contact,
      livrare_telefon: comanda.livrare_telefon,
      livrare_email: comanda.livrare_email,
      branding: BR.valid(comanda.branding),
      moneda: comanda.moneda,
      // Cursul de pe comandă, ca număr: câmpul îl scrie cu virgulă.
      curs: Number(comanda.curs_bnr) > 0 ? Number(comanda.curs_bnr) : null,
      termen_plata_zile: TP.normal(comanda.termen_plata_zile),
      observatii: comanda.observatii,
      // Prețul din bază merge și într-un câmp ascuns, neatins de rotunjire:
      // dacă omul nu umblă la preț, la salvare se păstrează exact acesta.
      linii: liniiBaza.map((l) => {
        const inValuta = String(comanda.moneda || "RON") === "RON" && ML.valid(l.moneda) !== "RON" && Number(l.pret_valuta) > 0;
        return inValuta
          ? { ...l, pret_unitar: l.pret_valuta, pret_exact: l.pret_valuta, moneda_linie: ML.valid(l.moneda), curs_linie: Number(l.curs) > 0 ? Number(l.curs) : "" }
          : { ...l, pret_exact: l.pret_unitar, moneda_linie: "RON" };
      }),
    };
    const avert = IST.avertismente(comanda);

    const body = `
      <p style="margin:0 0 10px"><a href="/comenzi/${comanda.id}">← Înapoi la comanda ${esc(
      comanda.numar || "#" + comanda.id
    )}</a></p>
      ${
        eroare
          ? `<p class="alerta" style="max-width:820px;color:var(--danger);border:1px solid var(--danger);border-radius:8px;padding:10px 12px">${esc(eroare)}</p>`
          : ""
      }
      ${
        avert.length
          ? `<div class="detail-box" style="max-width:820px;border-color:var(--warn);background:#fffaf0">
               <strong>Citește asta înainte să salvezi</strong>
               <ul style="margin:6px 0 0;padding-left:18px">${avert.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
             </div>`
          : ""
      }
      <p style="max-width:820px;color:var(--text-muted);font-size:13px">
        Tot ce schimbi aici se scrie în istoricul comenzii, cu numele tău și ora — și rămâne acolo.
      </p>
      <form method="post" action="/comenzi/${comanda.id}/editare" class="form form-comanda" style="max-width:980px">
        <label class="field"><span>Client</span>
          ${cautaClient({
            nume: "client_cautat",
            obligatoriu: true,
            clientNou: true,
            partenerId: v.partener_id,
            valoare: (parteneri.find((p) => String(p.id) === String(v.partener_id)) || {}).nume,
          })}
        </label>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px">
          <label class="field"><span>Număr comandă</span><input type="text" name="numar" value="${esc(v.numar || "")}"></label>
          <label class="field"><span>Termen cerut de client</span><input type="date" name="data_livrare_ceruta" value="${esc(v.data_livrare_ceruta || "")}"></label>
          ${
            // Comenzile vechi, scrise într-o singură valută, rămân cum sunt.
            String(comanda.moneda || "RON") === "RON"
              ? '<input type="hidden" name="moneda" value="RON">'
              : `<label class="field"><span>Moneda</span>
            <select name="moneda">
              ${MONEDE.map((m) => `<option value="${m}"${String(v.moneda || "RON") === m ? " selected" : ""}>${m}</option>`).join("")}
            </select>
          </label>
          ${campCurs(v, true)}`
          }
          ${TP.camp({ valoare: v.termen_plata_zile, atins: true })}
        </div>
        <fieldset class="field" data-livrare-mod style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
          <legend style="font-size:13px;padding:0 4px">Cum se face livrarea?</legend>
          ${require("../lib/livrare-mod").OPTIUNI.map(
            ([cheie, eticheta]) => `<label style="display:inline-flex;align-items:center;gap:6px;margin:2px 18px 2px 0">
              <input type="radio" name="livrare_mod" value="${cheie}"${v.livrare_mod === cheie ? " checked" : ""}>
              <span>${eticheta}</span>
            </label>`
          ).join("")}
        </fieldset>
        ${require("../lib/transport-comanda").campuri(v)}
        <label class="field" data-upa style="display:flex;align-items:center;gap:8px;border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
          <input type="checkbox" name="upa" value="1"${Number(v.upa) === 1 ? " checked" : ""} style="width:auto">
          <span>Factura va fi pe <strong>unitate protejată (UPA)</strong> — pleacă pe seria UPA, cu mențiunea ei. Nebifat: seria normală.</span>
        </label>
        <fieldset class="field" style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
          <legend style="font-size:13px;padding:0 4px">Clientul acceptă livrare parțială?</legend>
          <label style="display:inline-flex;align-items:center;gap:6px;margin-right:18px">
            <input type="radio" name="livrare_partiala" value="da" required${v.livrare_partiala === "da" ? " checked" : ""}>
            <span>Da</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px">
            <input type="radio" name="livrare_partiala" value="nu" required${v.livrare_partiala === "nu" ? " checked" : ""}>
            <span>Nu — doar comanda completă</span>
          </label>
        </fieldset>
        ${LL.bloc(v, { completeaza: false })}
        ${CST.bloc(v)}
      ${CMO.bloc(v)}
        ${campBranding(v)}
        <label class="field"><span>Observații</span><textarea name="observatii" rows="2">${esc(v.observatii || "")}</textarea></label>

        <h2>Produse comandate</h2>
        ${
          String(comanda.moneda || "RON") === "RON"
            ? `<p style="margin:0 0 6px;font-size:13px;color:var(--text-muted);max-width:820px" data-moneda-pe-linii>
                 Moneda se alege pe fiecare articol. Un articol în valută lăsat neatins rămâne cu leii și cursul de la plasare; dacă îi schimbi prețul sau cursul, se trece din nou în lei, la cursul de pe rând.</p>`
            : ""
        }
        ${blocLinii(produse, v.linii, { vechi: furnizorVechi, peLinii: String(comanda.moneda || "RON") === "RON" })}

        <label class="field" style="margin-top:12px"><span>De ce modifici? (intră în istoric)</span>
          <input type="text" name="motiv" maxlength="200" placeholder="ex. clientul a mărit cantitatea la telefon">
        </label>

        <div class="form-actions">
          <button type="submit" class="btn">Salvează modificările</button>
          <a href="/comenzi/${comanda.id}" class="btn secondary">Renunță</a>
        </div>
      </form>
      <datalist id="comenzi-unitati">${UNITATI.map((u) => `<option value="${u}">`).join("")}</datalist>
      ${cautaClientScript(randuriClienti(parteneri, agentiToti, mentiuni))}
      ${TP.scriptCamp(TP.hartaTermene(parteneri))}
      ${scriptCursComanda(await cursuriAzi())}
    ${ML.script(await cursuriAzi())}
      ${lineRowsScript(produse, familiiPagina, Boolean(ctx.user && ctx.user.rol === "admin"), await stocPentruCautare())}`;
    send(
      ctx.res,
      200,
      layout({
        user: ctx.user,
        title: `Modifici comanda ${comanda.numar || "#" + comanda.id}`,
        active: "/comenzi",
        body: ACP_HTML.peFormular({ user: ctx.user, preluata: await ACP.preluataInProductie(comanda.id), asteapta: await ACP.inAsteptare(comanda.id) }) + body,
      })
    );
  }

  async function comandaSiDreptul(ctx) {
    const comanda = await db
      .prepare(`SELECT c.*, p.nume AS partener_nume FROM comenzi c JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?`)
      .get(ctx.params.id);
    if (!comanda) {
      send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/comenzi", body: "<p>Comandă inexistentă.</p>" }));
      return null;
    }
    const client = await db.prepare("SELECT id, agent_id FROM parteneri WHERE id = ?").get(comanda.partener_id);
    if (!IST.poateEdita(ctx.user, comanda, client)) {
      send(
        ctx.res,
        403,
        layout({
          user: ctx.user, title: "Fără drept", active: "/comenzi",
          body: `<h1>Nu poți modifica această comandă</h1>
            <p style="max-width:640px">O comandă o schimbă administratorul, agentul care a plasat-o, sau agentul pe
              al cărui nume stă clientul. Dacă firma ar trebui să fie a ta, cere-i unui administrator să ți-o treacă
              din <a href="/parteneri/${esc(String(comanda.partener_id))}">fișa clientului</a>.</p>
            <a class="btn secondary" href="/comenzi/${esc(String(comanda.id))}">Înapoi la comandă</a>`,
        })
      );
      return null;
    }
    return comanda;
  }

  // ---- foaia comenzii: de tipărit sau de salvat ca PDF ---------------------
  // Vali, 19.11.2026: „la facturi, avize, proforme să poți și salva PDF; orice
  // user care le vede poate" · „și la comenzi, te rog". Aceeași foaie ca
  // proforma (lib/proforma.js), cu titlul „COMANDĂ". O deschide oricine poate
  // deschide pagina comenzii. Liniile fără preț apar cu 0 — comanda se poate
  // scrie și înainte de preț.
  router.get("/comenzi/:id/tipar", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!c) return send(ctx.res, 404, layout({ user: ctx.user, title: "Negăsit", active: "/comenzi", body: "<p>Comandă inexistentă.</p>" }));
    const PF = require("../lib/proforma");
    const AV = require("../lib/aviz");
    const LM = require("../lib/livrare-mod");
    const p = (await db.prepare("SELECT id, nume, cui, reg_com, adresa, judet, localitate, tara, telefon, email, persoana_contact, termen_plata_zile FROM parteneri WHERE id = ?").get(c.partener_id)) || {};
    const linii = (
      await db
        .prepare(
          `SELECT cl.produs_id, cl.cantitate, cl.pret_unitar, cl.um, pr.denumire, pr.unitate_masura, pr.cota_tva,
                  COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod
             FROM comenzi_linii cl JOIN produse pr ON pr.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id`
        )
        .all(c.id)
    )
      .filter((l) => Number(l.cantitate) > 0)
      .map((l) => ({
        produs_id: Number(l.produs_id),
        denumire: String(l.denumire || "").trim(),
        cod: l.cod || null,
        um: String(l.um || l.unitate_masura || "").trim() || null,
        cantitate: Number(l.cantitate),
        pret_unitar: Number(l.pret_unitar) || 0,
        cota_tva: l.cota_tva == null ? 0 : Number(l.cota_tva),
      }));
    const moneda = PF.moneda(c.moneda);
    const curs = moneda !== "RON" && Number(c.curs_bnr) > 0 ? Number(c.curs_bnr) : null;
    const termen = TP.efectiv(c, { termen_plata_zile: p.termen_plata_zile });
    const agent = c.agent_id ? await db.prepare("SELECT nume FROM utilizatori WHERE id = ?").get(c.agent_id).catch(() => null) : null;
    const numar = String(c.numar || "").trim() || "#" + c.id;
    const upa = require("../lib/upa").eUpa(c);
    const doc = {
      serie: "",
      numar,
      data: String(c.data || "").slice(0, 10),
      client_nume: p.nume || "",
      client_cui: p.cui || null,
      client_regcom: String(p.reg_com || "").trim() || null,
      client_adresa: AV.adresaClient(p) || null,
      client_contact: String(p.persoana_contact || "").trim() || null,
      client_telefon: String(p.telefon || "").trim() || null,
      client_email: String(p.email || "").trim() || null,
      moneda,
      curs,
      curs_nota: curs ? (Number(c.curs_manual) === 1 ? "pus pe comandă" : "BNR" + (c.curs_bnr_data ? " din " + AV.dataAviz(c.curs_bnr_data) : "")) : null,
      termen_plata_zile: termen == null ? null : Number(termen),
      livrare: LM.valid(c.livrare_mod) ? LM.text(c) : null,
      data_livrare: String(c.data_livrare_ceruta || "").slice(0, 10) || null,
      observatii: String(c.observatii || "").trim() || null,
      mentiune: upa ? require("../lib/upa").mentiune(p.nume) : null,
      creat_de: (agent && agent.nume) || "",
      anulat: String(c.status) === "anulata" ? 1 : 0,
    };
    const faraPret = linii.filter((l) => !(l.pret_unitar > 0)).length;
    const bara = [
      `<strong>Comanda ${esc(numar)}</strong>`,
      `<button onclick="window.print()">Tipărește</button>`,
      `<button onclick="window.print()" title="În fereastra de tipărire alege „Salvează ca PDF”" data-pdf-comanda>Descarcă PDF</button>`,
      `<a href="/comenzi/${c.id}">Înapoi la comandă</a>`,
    ].join(" ");
    const subsol =
      "Comandă înregistrată în ERP. Nu este document fiscal și nu ține loc de factură." +
      (faraPret ? ` ${faraPret} ${faraPret === 1 ? "poziție e" : "poziții sunt"} încă fără preț.` : "");
    ctx.res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" });
    return ctx.res.end(PF.pagina(doc, linii, { bara, titlu: "COMANDĂ", numeFisier: "Comanda", numarSimplu: true, subsol, textAnulat: "ANULATĂ" }));
  });

  // Comanda plecată fără bifa „mostre" se trece la mostre de aici (Vali, 18.12.2026; lib/comanda-mostre.js).
  router.post("/comenzi/:id/mostre", async (ctx) => {
    const id = Number(ctx.params.id) || 0;
    const r = await CMO.marcheazaDupa({ comandaId: id, vrea: String((ctx.body || {}).mostre || "") === "1", user: ctx.user });
    const text = !r.ok ? r.eroare : r.mostre
      ? "Comanda e de mostre: nu se facturează și apare „mostre”, nu „nefacturată”." + (r.bonuri ? ` ${r.bonuri} ${r.bonuri === 1 ? "ieșire din depozit a devenit" : "ieșiri din depozit au devenit"} bon de consum.` : "")
      : "Comanda nu mai e de mostre: se facturează ca oricare alta.";
    redirect(ctx.res, `/comenzi/${id}?${r.ok ? "mostre_ok" : "mostre_eroare"}=${encodeURIComponent(text)}`);
  });

  router.get("/comenzi/:id/editare", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/");
    const comanda = await comandaSiDreptul(ctx);
    if (!comanda) return;
    await formularEditare(ctx, comanda);
  });

  // Salvarea modificării. E o funcție cu nume ca să poată fi chemată și la
  // aprobarea producției (mai jos), cu formularul ținut în cerere:
  // `ctx.acord` = { validator, eroare } spune că salvarea vine de acolo.
  const editeazaComanda = async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/");
    const comanda = await comandaSiDreptul(ctx);
    if (!comanda) return;

    const b = ctx.body || {};
    const produsIds = asArray(b["produs_id[]"]);
    const cantitati = asArray(b["cantitate[]"]);
    const preturi = asArray(b["pret_unitar[]"]);
    const exacte = asArray(b["pret_exact[]"]);
    // Unitatea e a produsului (lib/um-produs.js); liniile deja scrise pe comandă o păstrează pe a lor.
    const umScrise = new Map(
      (await db.prepare("SELECT produs_id, um FROM comenzi_linii WHERE comanda_id = ? AND COALESCE(um, '') <> ''").all(comanda.id).catch(() => [])).map((l) => [Number(l.produs_id), l.um])
    );
    const unitati = await require("../lib/um-produs").peListe(produsIds, asArray(b["um[]"]), umScrise);
    const alegeriFurnizor = asArray(b["furnizor_ales[]"]);
    const moneda = MONEDE.includes(String(b.moneda || "")) ? String(b.moneda) : "RON";

    // Prețul neatins rămâne exact cel din bază; cel tastat se citește cu
    // virgulă sau punct și se rotunjește la 4 zecimale (lib/pret-camp.js).
    let preturiCitite = produsIds.map((id, i) => PC.pretDeScris(preturi[i], exacte[i]));
    // Moneda pe fiecare articol (lib/moneda-linie.js), doar la comenzile în
    // lei. Linia cu prețul în valută neatins rămâne cu leii și cursul ei.
    const monedeLinie = asArray(b["moneda_linie[]"]);
    const cursuriLinie = asArray(b["curs_linie[]"]);
    const peLiniiMonede = String(comanda.moneda || "RON") === "RON" && moneda === "RON";
    const liniiCuMoneda = peLiniiMonede
      ? await db.prepare("SELECT cl.produs_id, cl.moneda, cl.pret_valuta, cl.curs, cl.pret_unitar, p.denumire FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ?").all(comanda.id)
      : [];
    const monedaVeche = new Map(liniiCuMoneda.map((l) => [Number(l.produs_id), l]));
    const conversie = peLiniiMonede
      ? await ML.inLei({ preturi: preturiCitite, monede: monedeLinie, produse: produsIds, vechi: monedaVeche, cursAzi: cursAziPentru, cursuri: cursuriLinie })
      : { preturi: preturiCitite, extra: [], eroare: "" };
    preturiCitite = conversie.preturi.length === preturiCitite.length ? conversie.preturi : preturiCitite;
    // `i` = rândul din formular: după el se găsește furnizorul verificat mai jos.
    const noi = produsIds
      .map((id, i) => ({
        i,
        produs_id: parseInt(id, 10),
        cantitate: Number(cantitati[i] || 0),
        pret_unitar: preturiCitite[i].ok ? preturiCitite[i].valoare : 0,
        um: String(unitati[i] || "").trim() || null,
      }))
      .filter((l) => l.produs_id && l.cantitate > 0);

    const valori = {
      partener_id: b.partener_id,
      numar: b.numar,
      data_livrare_ceruta: b.data_livrare_ceruta,
      livrare_partiala: livrare.valid(b.livrare_partiala),
      upa: String(b.upa || "") === "1" ? 1 : 0,
      pentru_stoc: String(b.pentru_stoc || "") === "1" ? "1" : "",
      mostre: String(b.mostre || "") === "1" ? "1" : "",
      stoc_ca: b.stoc_ca,
      // Nealeasă la modificare (comandă de dinainte, formular vechi): rămâne ce era.
      livrare_mod: require("../lib/livrare-mod").valid(b.livrare_mod) || require("../lib/livrare-mod").valid(comanda.livrare_mod),
      // Formular vechi, fără câmpul de transport: rămâne ce era pe comandă.
      transport_cost: b.transport_cost === undefined ? (comanda.transport_cost == null ? "" : comanda.transport_cost) : b.transport_cost,
      transport_refacturat: b.transport_cost === undefined ? (Number(comanda.transport_refacturat) === 1 ? 1 : 0) : String(b.transport_refacturat || "") === "1" ? 1 : 0,
      // „Livrare la": ce n-a venit deloc din formular rămâne cum era pe comandă.
      livrare_adresa: b.livrare_adresa === undefined ? comanda.livrare_adresa : b.livrare_adresa,
      livrare_contact: b.livrare_contact === undefined ? comanda.livrare_contact : b.livrare_contact,
      livrare_telefon: b.livrare_telefon === undefined ? comanda.livrare_telefon : b.livrare_telefon,
      livrare_email: b.livrare_email === undefined ? comanda.livrare_email : b.livrare_email,
      branding: BR.valid(b.branding),
      moneda,
      curs: moneda === "RON" ? "" : b.curs,
      termen_plata_zile: b.termen_plata_zile,
      observatii: b.observatii,
      linii: produsIds.map((id, i) => ({
        produs_id: id,
        cantitate: cantitati[i],
        pret_unitar: preturi[i],
        pret_exact: exacte[i],
        moneda_linie: monedeLinie[i],
        curs_linie: String(cursuriLinie[i] == null ? "" : cursuriLinie[i]),
        um: unitati[i],
        furnizor_ales: alegeriFurnizor[i] || "",
      })),
    };
    // La aprobarea producției nu e niciun formular de arătat: se ține minte
    // de ce n-a trecut, iar cererea rămâne în așteptare.
    const opreste = (mesaj) => {
      if (ctx.acord) {
        ctx.acord.eroare = mesaj;
        return undefined;
      }
      return formularEditare(ctx, comanda, { eroare: mesaj, valori });
    };

    if (conversie.eroare) return await opreste(conversie.eroare);
    const idClient = parseInt(b.partener_id, 10);
    if (!idClient) return await opreste("Alege clientul — o comandă nu poate exista fără el.");
    const clientNou = await db.prepare("SELECT id, termen_plata_zile FROM parteneri WHERE id = ?").get(idClient);
    if (!clientNou) {
      return await opreste("Clientul ales nu mai există în ERP. Alege altul.");
    }
    const cursCitit = moneda === "RON" ? { ok: true, valoare: null } : CC.citeste(b.curs);
    if (!cursCitit.ok) return await opreste(CC.MESAJ_CURS);
    const termenCitit = TP.citeste(b.termen_plata_zile);
    if (!termenCitit.ok) return await opreste(termenCitit.eroare);
    const livrareLa = LL.dinFormular(b, comanda);
    if (!livrareLa.ok) return await opreste(livrareLa.eroare);
    const termenPlata = TP.laModificare({
      citit: termenCitit.zile,
      vechi: comanda.termen_plata_zile,
      partenerSchimbat: Number(idClient) !== Number(comanda.partener_id),
      alFisei: clientNou.termen_plata_zile,
    });
    // O comanda golita de linii n-ar mai avea ce cauta nici in depozit, nici
    // pe factura. Daca omul vrea sa renunte la ea, o anuleaza — nu o goleste.
    if (!noi.length) {
      return await opreste(
        "Comanda ar rămâne fără nicio linie. Dacă vrei să renunți la ea, anuleaz-o din pagina comenzii — nu o goli."
      );
    }
    const preturiRele = liniiCuPretRau(produsIds, cantitati, preturiCitite);
    if (preturiRele) return await opreste(preturiRele);
    // Fără preț nu se salvează nici modificarea (Vali, 18.12.2026). Bifa de mostre, dacă formularul n-o are, e cea de pe comandă.
    {
      const eMostre = b.mostre_camp !== undefined ? valori.mostre === "1" : Number(comanda.mostre) === 1;
      const deStoc = valori.pentru_stoc === "1" || Number(comanda.pentru_stoc) === 1 || (await CST.eClientulPropriu(comanda.partener_id).catch(() => false));
      const faraPret = eMostre || deStoc ? "" : liniiFaraPret(produsIds, cantitati, preturiCitite);
      if (faraPret) return await opreste(faraPret);
    }
    if (!valori.livrare_partiala) return await opreste("Spune dacă clientul acceptă livrare parțială.");
    if (!valori.branding) return await opreste("Alege dacă produsele sunt cu branding Cash Machine sau nepersonalizate.");
    const transportCitit = require("../lib/transport-comanda").citeste({ transport_cost: valori.transport_cost, transport_refacturat: valori.transport_refacturat ? "1" : "" });
    {
      const e = require("../lib/transport-comanda").eroare(valori.livrare_mod, transportCitit);
      if (e) return await opreste(e);
    }

    // Cum arăta ÎNAINTE. Se citește acum, nu din formular: formularul poate fi
    // vechi de zece minute, timp în care altcineva a schimbat altceva, iar
    // istoricul ar scrie o diferență față de o stare care n-a existat.
    const inainte = {
      partener_id: comanda.partener_id,
      numar: comanda.numar,
      data_livrare_ceruta: comanda.data_livrare_ceruta,
      livrare_partiala: livrare.raspuns(comanda),
      // În istoric se scrie textul, nu codul: „nespecificat → cu branding Cash Machine".
      branding: BR.text(comanda),
      // Tot ca text: „serie normală → unitate protejată (UPA)".
      upa: require("../lib/upa").eticheta(comanda),
      livrare_mod: require("../lib/livrare-mod").text(comanda),
      transport: require("../lib/transport-comanda").text(comanda),
      livrare_adresa: String(comanda.livrare_adresa || ""),
      livrare_contact: String(comanda.livrare_contact || ""),
      livrare_telefon: String(comanda.livrare_telefon || ""),
      livrare_email: String(comanda.livrare_email || ""),
      moneda: comanda.moneda,
      // În istoric, ca text: „30 de zile → 45 de zile".
      termen_plata_zile: TP.normal(comanda.termen_plata_zile) === null ? "" : TP.zileText(comanda.termen_plata_zile),
      observatii: comanda.observatii,
    };
    const liniiInainte = await db
      .prepare(
        `SELECT cl.produs_id, cl.cantitate, cl.pret_unitar, cl.um, p.denumire,
                cl.furnizor_id, cl.furnizor_text, f.nume AS furnizor_nume
         FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id
         LEFT JOIN parteneri f ON f.id = cl.furnizor_id
         WHERE cl.comanda_id = ? ORDER BY cl.id`
      )
      .all(comanda.id);

    // Furnizorul fiecărei linii. Produsul care era deja pe comandă nu e oprit
    // pentru un furnizor necerut la plasare, iar ce avea scris rămâne.
    const inaintePeProdus = new Map(liniiInainte.map((l) => [Number(l.produs_id), l]));
    const furnizori = await FC.verificaLinii(
      produsIds.map((id, i) => {
        const v = inaintePeProdus.get(parseInt(id, 10));
        return {
          produs_id: parseInt(id, 10),
          cantitate: Number(cantitati[i] || 0),
          alegere: alegeriFurnizor[i],
          existenta: Boolean(v),
          vechi: v ? FL.cheiaLiniei(v) : "",
        };
      })
    );
    if (furnizori.eroare) return await opreste(furnizori.eroare);
    for (const l of noi) {
      const f = furnizori.deScris[l.i];
      l.furnizor = f && !f.pastreaza ? f : null;
    }

    const numeProduselor = new Map(liniiInainte.map((l) => [Number(l.produs_id), l.denumire]));
    for (const l of noi) {
      if (numeProduselor.has(l.produs_id)) continue;
      const p = await db.prepare("SELECT denumire FROM produse WHERE id = ?").get(l.produs_id);
      numeProduselor.set(l.produs_id, p ? p.denumire : "produs #" + l.produs_id);
    }
    const dupa = {
      partener_id: idClient,
      numar: b.numar || "",
      data_livrare_ceruta: String(b.data_livrare_ceruta || "") || null,
      livrare_partiala: valori.livrare_partiala,
      branding: BR.text({ branding: valori.branding }),
      upa: require("../lib/upa").eticheta({ upa: valori.upa }),
      livrare_mod: require("../lib/livrare-mod").text({ livrare_mod: valori.livrare_mod }),
      transport: (() => {
        const s = require("../lib/transport-comanda").deSalvat(valori.livrare_mod, transportCitit);
        return require("../lib/transport-comanda").text({ transport_cost: s.cost, transport_refacturat: s.refacturat });
      })(),
      livrare_adresa: livrareLa.valori.livrare_adresa,
      livrare_contact: livrareLa.valori.livrare_contact,
      livrare_telefon: livrareLa.valori.livrare_telefon,
      livrare_email: livrareLa.valori.livrare_email,
      moneda,
      termen_plata_zile: termenPlata === null ? "" : TP.zileText(termenPlata),
      observatii: b.observatii || "",
    };

    const schimbari = [
      ...IST.diferente(inainte, dupa, IST.ETICHETE),
      ...IST.diferenteLinii(
        liniiInainte,
        noi.map((l) => ({ ...l, denumire: numeProduselor.get(l.produs_id) }))
      ),
    ];
    // Furnizorul ales din stoc intră în istoric ca orice altă schimbare de pe linie.
    for (const l of noi) {
      if (!l.furnizor) continue;
      const v = inaintePeProdus.get(l.produs_id);
      const vechi = v ? FL.eticheta(v, v.furnizor_nume) : "";
      if (vechi === l.furnizor.nume && (!v || Number(v.furnizor_id || 0) === Number(l.furnizor.furnizor_id || 0))) continue;
      schimbari.push({ ce: "Furnizor · " + numeProduselor.get(l.produs_id), vechi, nou: l.furnizor.nume });
    }
    // Clientul schimbat se scrie cu numele, nu cu id-ul: „7 → 12” nu spune
    // nimic peste trei luni.
    for (const s of schimbari) {
      if (s.ce !== "Client") continue;
      const a = await db.prepare("SELECT nume FROM parteneri WHERE id = ?").get(Number(s.vechi)).catch(() => null);
      const c = await db.prepare("SELECT nume FROM parteneri WHERE id = ?").get(Number(s.nou)).catch(() => null);
      if (a) s.vechi = a.nume;
      if (c) s.nou = c.nume;
    }

    // Cursul comenzii (lib/curs-comanda.js). Rămâne cel VECHI dacă nici moneda,
    // nici câmpul de curs n-au fost atinse: o corectură de cantitate pe o
    // comandă de acum trei săptămâni n-are voie să-i schimbe cursul sub mână —
    // ar muta suma în lei fără ca nimeni s-o fi cerut. Se schimbă când omul
    // scrie alt curs (rămâne „pus pe comandă") sau schimbă moneda (BNR-ul zilei).
    const bnrAzi = dupa.moneda === "RON" ? null : await require("./curs").laZiua(dupa.moneda, new Date().toISOString().slice(0, 10));
    // Câmpul de curs a venit gol: omul a șters ce era în el și cere BNR-ul
    // zilei. Un formular care nu trimite câmpul deloc nu cere nimic.
    const cursGolit = dupa.moneda !== "RON" && b.curs !== undefined && String(b.curs).trim() === "";
    const cursNou = CC.laModificare({ comanda, moneda: dupa.moneda, scris: cursCitit.valoare, bnr: bnrAzi, golit: cursGolit });
    const curs = cursNou.curs;
    const cursData = cursNou.data;
    const cursVechiText = CC.eticheta(comanda);
    const cursNouText = CC.eticheta({ moneda: dupa.moneda, curs_bnr: cursNou.curs, curs_bnr_data: cursNou.data, curs_manual: cursNou.manual });
    // Cursul schimbat intră în istoric cu ce era și ce a rămas, și e o
    // schimbare de sine stătătoare: alt curs înseamnă altă sumă în lei.
    // „Curs" = pus de om; „Curs BNR" = luat de la BNR. La trecerea pe lei nu
    // se scrie nimic aici: rândul „Monedă" spune tot.
    if (cursVechiText !== cursNouText && cursNouText) {
      schimbari.push({ ce: cursNou.manual ? "Curs" : "Curs BNR", vechi: cursVechiText, nou: cursNouText });
    }

    // Moneda sau prețul în valută schimbate pe un articol intră în istoric cu
    // ce era și ce a rămas, chiar dacă suma în lei iese la fel.
    if (peLiniiMonede) {
      // Cu tot cu curs: și un curs schimbat de om, la același preț, e o schimbare.
      const scris = (x) => (ML.valid(x.moneda) === "RON" || !(Number(x.pret_valuta) > 0) ? "lei" : ML.nota(x));
      for (let i = 0; i < produsIds.length; i++) {
        const pid = parseInt(produsIds[i], 10);
        const e = conversie.extra[i];
        const v = monedaVeche.get(pid);
        if (!pid || !e || !v || !(Number(cantitati[i] || 0) > 0)) continue;
        const era = scris(v);
        const ramane = scris(e);
        if (era !== ramane) schimbari.push({ ce: "Monedă · " + (v.denumire || "produs #" + pid), vechi: era, nou: ramane });
      }
    }

    if (!schimbari.length) return redirect(ctx.res, `/comenzi/${comanda.id}?ok=nimic`);

    // ACORDUL PRODUCȚIEI (lib/acord-productie.js). Comanda preluată în
    // producție nu se schimbă de aici decât de cine are Producția; ceilalți
    // lasă o cerere, iar comanda rămâne cum era până o aprobă producția.
    const inProductie = ctx.acord ? [] : await ACP.preluataInProductie(comanda.id);
    if (inProductie.length && !ACP.eProductie(ctx.user)) {
      if (await ACP.inAsteptare(comanda.id)) {
        return await opreste("Pe comanda asta e deja o modificare care așteaptă acordul producției. Până nu e aprobată sau respinsă (ori retrasă de cine a cerut-o), nu se poate cere alta.");
      }
      const motivCerere = String(b.motiv || "").slice(0, 200).trim();
      await ACP.cere({ comandaId: comanda.id, user: ctx.user, corp: b, schimbari, motiv: motivCerere });
      console.log(`[comenzi] ${comanda.numar || "#" + comanda.id}: modificare cerută de ${(ctx.user && ctx.user.nume) || "?"}, așteaptă acordul producției (${schimbari.length} schimbări)`);
      return redirect(ctx.res, `/comenzi/${comanda.id}?ok=asteapta_productia&n=${schimbari.length}`);
    }
    // Cine are Producția modifică direct: acordul e al lui, și se scrie.
    if (inProductie.length) {
      schimbari.push({ ce: "Acordul producției", vechi: "", nou: `comandă preluată în producție, modificată direct de ${(ctx.user && ctx.user.nume) || "?"}` });
    }
    if (ctx.acord && ctx.acord.cerere) {
      const z = ctx.acord.cerere;
      schimbari.push({
        ce: "Acordul producției",
        vechi: `cerută de ${z.solicitat_de_nume || "?"} la ${z.solicitat_la || "?"}`,
        nou: `aprobată de ${(ctx.acord.validator && ctx.acord.validator.nume) || "?"} la ${ACP.acum()}`,
      });
    }

    await db
      .prepare(
        `UPDATE comenzi SET partener_id = ?, numar = ?, observatii = ?, data_livrare_ceruta = ?,
           livrare_partiala = ?, branding = ?, moneda = ?, curs_bnr = ?, curs_bnr_data = ?, termen_plata_zile = ?, curs_manual = ? WHERE id = ?`
      )
      .run(dupa.partener_id, dupa.numar, dupa.observatii, dupa.data_livrare_ceruta, dupa.livrare_partiala, valori.branding, dupa.moneda, curs, cursData, termenPlata, cursNou.manual, comanda.id);
    if (valori.livrare_mod !== require("../lib/livrare-mod").valid(comanda.livrare_mod)) await db.prepare("UPDATE comenzi SET livrare_mod = ? WHERE id = ?").run(valori.livrare_mod, comanda.id);
    await require("../lib/transport-comanda").salveaza(comanda.id, valori.livrare_mod, transportCitit, ctx.user);
    await db
      .prepare("UPDATE comenzi SET livrare_adresa = ?, livrare_contact = ?, livrare_telefon = ?, livrare_email = ? WHERE id = ?")
      .run(dupa.livrare_adresa || null, dupa.livrare_contact || null, dupa.livrare_telefon || null, dupa.livrare_email || null, comanda.id);
    await tineMinteAdresa(b, Number(idClient), dupa.livrare_adresa, ctx.user && ctx.user.id, { contact: dupa.livrare_contact, telefon: dupa.livrare_telefon });
    await CST.marcheaza(comanda.id, b).catch((e) => console.error("[comenzi] pentru stoc:", e.message));
    await CMO.marcheaza(comanda.id, b).catch((e) => console.error("[comenzi] mostre:", e.message));
    // Bifa de unitate protejată se poate schimba cât comanda se mai poate modifica.
    if ((Number(comanda.upa) === 1 ? 1 : 0) !== valori.upa) {
      await db.prepare("UPDATE comenzi SET upa = ? WHERE id = ?").run(valori.upa, comanda.id);
      console.log(`[comenzi] ${comanda.numar || "#" + comanda.id}: factura ${valori.upa ? "pe unitate protejată (UPA)" : "pe seria normală"} (${(ctx.user && ctx.user.nume) || "?"})`);
    }

    // Liniile se rescriu, dar `cantitate_livrata` NU se pierde: depozitul a
    // scris acolo ce-a ieșit pe ușă, iar o corectură de preț n-are voie să
    // șteargă asta. De-aia se actualizează rândul existent în loc să se
    // șteargă tot și să se scrie din nou.
    const liniiDinainte = await db.prepare("SELECT id, produs_id, cantitate, um FROM comenzi_linii WHERE comanda_id = ?").all(comanda.id);
    const vechiPeProdus = new Map(liniiDinainte.map((l) => [Number(l.produs_id), Number(l.id)]));
    const cantitateDinainte = new Map(liniiDinainte.map((l) => [Number(l.id), Number(l.cantitate)]));
    // Liniile a căror cantitate se schimbă: producția le urmează, mai jos.
    const cantitatiSchimbate = [];
    const pastrate = new Set();
    for (const l of noi) {
      const idVechi = vechiPeProdus.get(l.produs_id);
      if (idVechi) {
        pastrate.add(idVechi);
        if (Math.abs(Number(cantitateDinainte.get(idVechi)) - Number(l.cantitate)) > 0.0005) {
          cantitatiSchimbate.push({ linieId: idVechi, produsId: l.produs_id, denumire: numeProduselor.get(l.produs_id), um: l.um, veche: cantitateDinainte.get(idVechi), noua: l.cantitate });
        }
        await db
          .prepare("UPDATE comenzi_linii SET cantitate = ?, pret_unitar = ?, um = ? WHERE id = ?")
          .run(l.cantitate, l.pret_unitar, l.um, idVechi);
        // Furnizorul se rescrie doar când s-a ales altul; altfel rămâne ce
        // era — inclusiv cel pus de producție.
        if (l.furnizor) {
          await db
            .prepare("UPDATE comenzi_linii SET furnizor_id = ?, furnizor_text = ?, furnizor_sursa = 'stoc' WHERE id = ?")
            .run(l.furnizor.furnizor_id || null, l.furnizor.furnizor_text || null, idVechi);
        }
      } else {
        await db
          .prepare(
            `INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, um, furnizor_id, furnizor_text, furnizor_sursa)
             VALUES (?,?,?,?,?,?,?,?)`
          )
          .run(
            comanda.id,
            l.produs_id,
            l.cantitate,
            l.pret_unitar,
            l.um,
            l.furnizor ? l.furnizor.furnizor_id || null : null,
            l.furnizor ? l.furnizor.furnizor_text || null : null,
            l.furnizor ? "stoc" : null
          );
      }
    }
    for (const [, idVechi] of vechiPeProdus) {
      if (!pastrate.has(idVechi)) await db.prepare("DELETE FROM comenzi_linii WHERE id = ?").run(idVechi);
    }

    if (peLiniiMonede) await scrieMonedeLinii(comanda.id, produsIds, cantitati, conversie.extra);

    // Cantitatea din producție urmează cantitatea de pe comandă (Vali,
    // 27.11.2026; lib/productie-dupa-modificare.js): cererea către producție
    // și comanda de producție făcută din ea își schimbă cifra cu aceeași
    // diferență. O greșeală aici nu oprește modificarea; se scrie în jurnal.
    if (cantitatiSchimbate.length) {
      try {
        const dinProductie = await require("../lib/productie-dupa-modificare").aplica({ comandaId: comanda.id, linii: cantitatiSchimbate });
        for (const x of dinProductie) schimbari.push(x);
        if (dinProductie.length) console.log(`[comenzi] ${comanda.numar || "#" + comanda.id}: producția după modificare — ${dinProductie.map((x) => `${x.ce}: ${x.vechi} → ${x.nou}`).join("; ").slice(0, 600)}`);
      } catch (e) {
        console.error(`[comenzi] ${comanda.numar || "#" + comanda.id}: cantitatea din producție nu s-a putut actualiza:`, e.message);
        schimbari.push({ ce: "Producție", vechi: "", nou: "cantitatea din producție NU s-a putut actualiza singură — schimb-o de mână pe comanda de producție" });
      }
    }

    const motiv = String(b.motiv || "").slice(0, 200).trim();
    if (motiv) schimbari.push({ ce: "Motivul modificării", vechi: "", nou: motiv });
    await scrieIstoric(comanda.id, ctx.user, schimbari);
    if (ctx.acord) ctx.acord.aplicat = schimbari.length;

    redirect(ctx.res, `/comenzi/${comanda.id}?ok=modificat&n=${schimbari.length}`);
  };
  router.post("/comenzi/:id/editare", editeazaComanda);

  // ---- acordul producției pe o modificare cerută --------------------------
  // Aprobarea aplică modificarea prin editeazaComanda, pe numele celui care a
  // cerut-o și cu formularul lui, pe starea de acum a comenzii.
  const inapoiLaCerere = (ctx, z, mesaj, eroare) => {
    const b = ctx.body || {};
    const tinta = String(b.inapoi || "") === "productie" ? "/productie" : `/comenzi/${z ? z.comanda_id : ""}`;
    return redirect(ctx.res, `${tinta}?${eroare ? "eroare_acord" : "ok_acord"}=${encodeURIComponent(mesaj)}`);
  };
  router.post("/comenzi/modificari/:id/aproba", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const z = await ACP.citeste(ctx.params.id);
    if (!z) return redirect(ctx.res, "/productie");
    if (!ACP.eProductie(ctx.user)) return inapoiLaCerere(ctx, z, "Modificarea o aprobă cineva de la producție.", true);
    if (z.stare !== "asteapta") return inapoiLaCerere(ctx, z, `Cererea e deja ${ACP.STARI[z.stare] || z.stare}.`, true);
    const cel = z.solicitat_de_id ? await db.prepare("SELECT * FROM utilizatori WHERE id = ?").get(z.solicitat_de_id).catch(() => null) : null;
    if (!cel) return inapoiLaCerere(ctx, z, "Cel care a cerut modificarea nu mai e în ERP. Respinge cererea și modifică direct comanda.", true);
    const acord = { validator: ctx.user, cerere: z, eroare: "", aplicat: 0 };
    // Răspunsul salvării nu pleacă la om: îl citim noi.
    const prins = { cod: 0, loc: "" };
    const res = { writeHead: (c, h) => { prins.cod = c; prins.loc = String((h && (h.Location || h.location)) || ""); return res; }, setHeader: () => {}, end: () => {} };
    await editeazaComanda({ user: cel, params: { id: String(z.comanda_id) }, query: {}, body: ACP.corpul(z), res, req: ctx.req, acord });
    const nimic = /ok=nimic/.test(prins.loc);
    if (!acord.aplicat && !nimic) {
      const deCe = acord.eroare || (prins.cod === 403 ? `${z.solicitat_de_nume || "Cel care a cerut-o"} nu mai are drept pe comanda asta.` : "Salvarea n-a trecut.");
      return inapoiLaCerere(ctx, z, `Modificarea nu s-a putut aplica: ${deCe} Cererea a rămas în așteptare.`, true);
    }
    await ACP.inchide(z.id, "aprobata", ctx.user, nimic ? "comanda arăta deja așa" : (ctx.body || {}).raspuns);
    console.log(`[comenzi] modificarea #${z.id} pe comanda ${z.comanda_id} aprobată de ${ctx.user.nume}`);
    // Cel care a cerut-o află pe loc, prin pop-up (lib/anunturi.js).
    await require("../lib/anunturi").despreComanda(z.comanda_id, ctx.user, { doarCatre: z.solicitat_de_id, ce: "modificarea ta a fost aprobată de producție", detaliu: nimic ? "Comanda arăta deja așa, n-a fost nimic de schimbat." : "Schimbările sunt scrise pe comandă.", cheie: "modificare-" + z.id });
    return inapoiLaCerere(ctx, z, nimic ? "Aprobată. Comanda arăta deja așa, n-a fost nimic de schimbat." : `Aprobată și aplicată: ${acord.aplicat} schimbări scrise în istoricul comenzii.`);
  });
  router.post("/comenzi/modificari/:id/respinge", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const z = await ACP.citeste(ctx.params.id);
    if (!z) return redirect(ctx.res, "/productie");
    if (!ACP.eProductie(ctx.user)) return inapoiLaCerere(ctx, z, "Modificarea o respinge cineva de la producție.", true);
    if (z.stare !== "asteapta") return inapoiLaCerere(ctx, z, `Cererea e deja ${ACP.STARI[z.stare] || z.stare}.`, true);
    const motiv = String((ctx.body || {}).raspuns || "").trim();
    if (!motiv) return inapoiLaCerere(ctx, z, "Scrie de ce respingi modificarea — cel care a cerut-o trebuie să știe.", true);
    await ACP.inchide(z.id, "respinsa", ctx.user, motiv);
    await scrieIstoric(z.comanda_id, ctx.user, [{ ce: "Acordul producției", vechi: `modificare cerută de ${z.solicitat_de_nume || "?"} la ${z.solicitat_la || "?"}`, nou: `respinsă: ${motiv}` }]);
    console.log(`[comenzi] modificarea #${z.id} pe comanda ${z.comanda_id} respinsă de ${ctx.user.nume}: ${motiv}`);
    await require("../lib/anunturi").despreComanda(z.comanda_id, ctx.user, { doarCatre: z.solicitat_de_id, ce: "modificarea ta a fost respinsă de producție", detaliu: "Motivul: " + motiv + " Comanda a rămas cum era.", cheie: "modificare-" + z.id });
    return inapoiLaCerere(ctx, z, "Modificarea a fost respinsă. Comanda a rămas cum era.");
  });
  // Cel care a cerut-o (sau administratorul) o poate retrage cât așteaptă.
  router.post("/comenzi/modificari/:id/retrage", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const z = await ACP.citeste(ctx.params.id);
    if (!z) return redirect(ctx.res, "/comenzi");
    const alLui = Number(z.solicitat_de_id) === Number(ctx.user.id);
    if (!alLui && ctx.user.rol !== "admin") return inapoiLaCerere(ctx, z, "Cererea o retrage cel care a făcut-o.", true);
    if (z.stare !== "asteapta") return inapoiLaCerere(ctx, z, `Cererea e deja ${ACP.STARI[z.stare] || z.stare}.`, true);
    await ACP.inchide(z.id, "retrasa", ctx.user, (ctx.body || {}).raspuns);
    return inapoiLaCerere(ctx, z, "Cererea de modificare a fost retrasă.");
  });

  router.post("/comenzi/:id/valideaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/comenzi");
    const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!c) return redirect(ctx.res, "/comenzi");
    if (c.status !== "ciorna") return redirect(ctx.res, `/comenzi/${c.id}`);
    const alLui = Number(c.agent_id) === Number(ctx.user.id);
    if (!alLui && ctx.user.rol !== "admin") return redirect(ctx.res, `/comenzi/${c.id}`);

    await db.prepare("UPDATE comenzi SET status = 'noua' WHERE id = ?").run(c.id);
    await db
      .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(c.partener_id, `Comanda ${c.numar || "#" + c.id}: validată din ciornă`, "Citită dintr-un email și confirmată de agent.", ctx.user.id);
    try {
      await anuntaComandaNoua(c.id, ctx.user);
    } catch (e) {
      console.error("[comenzi] anunt dupa validare:", e.message);
    }
    redirect(ctx.res, `/comenzi/${c.id}`);
  });

  router.post("/comenzi/:id/status", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const nou = String(ctx.body.status || "");
    const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!c) return redirect(ctx.res, "/comenzi");
    // Lista se citește din comandă, nu doar din rol: agentul își mută doar
    // comanda lui. Verificarea e aici, nu doar în `<select>` — altfel un POST
    // trimis de mână ar putea pune orice stare pe orice comandă.
    if (!stari.poateMuta(ctx.user, c, nou)) return redirect(ctx.res, `/comenzi/${ctx.params.id}`);
    await db.prepare("UPDATE comenzi SET status = ? WHERE id = ?").run(nou, c.id);
    await db
      .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(c.partener_id, `Comanda ${c.numar || "#" + c.id}: ${nou.replace(/_/g, " ")}`, null, ctx.user.id);
    // Agentul comenzii află pe loc de orice schimbare de status (lib/anunturi.js).
    if (nou !== c.status) await require("../lib/anunturi").stadiuComanda(c.id, nou, ctx.user);
    redirect(ctx.res, `/comenzi/${ctx.params.id}`);
  });

  // Statusul pe produs (Vali, 27.11.2026; lib/status-linii.js): produsele
  // bifate primesc starea aleasă; comanda rămâne pe a ei până când toate
  // produsele ajung la aceeași stare.
  router.post("/comenzi/:id/status-linii", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const SL = require("../lib/status-linii");
    const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!c) return redirect(ctx.res, "/comenzi");
    const inapoi = (cheie, mesaj) => redirect(ctx.res, `/comenzi/${c.id}?${cheie}=${encodeURIComponent(mesaj)}`);
    const linii = await db
      .prepare("SELECT cl.id, cl.status_linie, cl.status_linie_comanda, p.denumire FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id")
      .all(c.id);
    const b = ctx.body || {};
    const brut = b.linie !== undefined ? b.linie : b["linie[]"];
    const ids = (Array.isArray(brut) ? brut : brut === undefined ? [] : [brut]).map((x) => parseInt(x, 10)).filter((x) => x > 0);
    // Drepturile sunt cele de la statusul comenzii, verificate aici, nu doar în pagină.
    const h = SL.hotaraste({ comanda: c, linii, ids, status: b.status, permise: stari.stariPermise(ctx.user, c) });
    if (!h.ok) return inapoi("status_linii_eroare", h.eroare);
    if (!h.schimbari.length && !h.deScris.length) return inapoi("status_linii_ok", "Produsele bifate aveau deja starea asta.");
    const cine = ctx.user.nume || ctx.user.email || "";
    const cand = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);
    for (const x of h.deScris) {
      await db
        .prepare("UPDATE comenzi_linii SET status_linie = ?, status_linie_comanda = ?, status_linie_la = ?, status_linie_de = ? WHERE id = ? AND comanda_id = ?")
        .run(x.status_linie, x.status_linie_comanda, x.status_linie ? cand : null, x.status_linie ? cine : null, x.id, c.id);
    }
    const istoric = h.schimbari.map((s) => ({ ce: "Status · " + (s.linie.denumire || "produs"), vechi: SL.text(s.vechi), nou: SL.text(s.nou) }));
    let mesaj = `${h.schimbari.length} ${h.schimbari.length === 1 ? "produs trecut" : "produse trecute"} pe „${SL.text(h.schimbari[0] ? h.schimbari[0].nou : c.status)}”.`;
    if (h.comandaPe) {
      // Toate produsele au ajuns la aceeași stare: trece și comanda, iar
      // liniile rămân fără stare proprie.
      await db.prepare("UPDATE comenzi SET status = ? WHERE id = ?").run(h.comandaPe, c.id);
      await db.prepare("UPDATE comenzi_linii SET status_linie = NULL, status_linie_comanda = NULL, status_linie_la = NULL, status_linie_de = NULL WHERE comanda_id = ?").run(c.id);
      istoric.push({ ce: "Status", vechi: SL.text(c.status), nou: SL.text(h.comandaPe) + " — toate produsele au ajuns aici" });
      await db
        .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
        .run(c.partener_id, `Comanda ${c.numar || "#" + c.id}: ${h.comandaPe.replace(/_/g, " ")}`, "Toate produsele au ajuns la starea asta.", ctx.user.id);
      mesaj += ` Toate produsele sunt acum „${SL.text(h.comandaPe)}”, deci a trecut și comanda.`;
    }
    await scrieIstoric(c.id, ctx.user, istoric);
    // Pop-up pentru agentul comenzii: ce produse și pe ce stare (lib/anunturi.js).
    if (h.comandaPe) await require("../lib/anunturi").stadiuComanda(c.id, h.comandaPe, ctx.user, "Toate produsele au ajuns la starea asta.");
    else if (h.schimbari.length) await require("../lib/anunturi").despreComanda(c.id, ctx.user, { ce: `${h.schimbari.length === 1 ? "un produs trecut" : h.schimbari.length + " produse trecute"} pe „${SL.text(h.schimbari[0].nou)}”`, detaliu: h.schimbari.map((s) => s.linie.denumire || "produs").join("; ").slice(0, 400) });
    console.log(`[comenzi] ${c.numar || "#" + c.id}: status pe produse de ${cine} — ${istoric.map((x) => `${x.ce}: ${x.vechi} → ${x.nou}`).join("; ").slice(0, 500)}`);
    return inapoi("status_linii_ok", mesaj);
  });

  // Întrebarea de la facturare (Vali, 04.12.2026): total sau parțial, și ce
  // alte comenzi ale aceluiași client, cu marfă deja ieșită, intră pe aceeași
  // factură. Vezi lib/facturare-comenzi.js. Rutele vechi (`/factureaza`,
  // `/factureaza-partial`) rămân, pentru cine le cheamă direct.
  // faraIesire: facturăm și marfa care n-a ieșit încă din depozit (Vali,
  // 23.12.2026). Doar comanda deschisă anume așa; celelalte comenzi ale
  // clientului intră pe factură ca până acum, pe ce a ieșit din ele.
  const grupuriFacturare = async (comanda, faraIesire) => {
    const FCm = require("../lib/facturare-comenzi");
    const stareP = await require("../lib/iesit-comanda").stare(comanda.id, { faraIesire: Boolean(faraIesire) });
    if (!stareP) return null;
    const alte = stareP.cevaFacturabil ? await FCm.alteComenzi(comanda) : [];
    return [{ comanda, stare: stareP, principala: true }, ...alte.map((a) => ({ comanda: a.comanda, stare: a.stare, principala: false }))];
  };
  // Comanda are deja factură. Găsit pe 08.12.2026: o ciornă făcută pe toată
  // cantitatea, apoi „Înapoi" în browser, cantitatea schimbată la parțial și
  // formularul trimis iar — ERP-ul ducea în tăcere la factura veche, întreagă,
  // care a fost validată și a plecat așa în SmartBill. Acum o spune.
  const dejaFacturata = async (ctx, comanda, aScrisCantitati) => {
    const f = await db.prepare("SELECT id, serie, numar, status, smartbill_serie, smartbill_numar FROM facturi WHERE id = ?").get(comanda.factura_id).catch(() => null);
    if (!f) {
      // Factura a fost ștearsă și comanda a rămas legată de ea: se dezleagă și se ia de la capăt.
      await db.prepare("UPDATE comenzi SET factura_id = NULL WHERE id = ?").run(comanda.id);
      return redirect(ctx.res, `/comenzi/${comanda.id}/facturare`);
    }
    const nume = f.smartbill_numar ? [f.smartbill_serie, f.smartbill_numar].filter(Boolean).join(" ") : [f.serie || "FCT", f.numar].filter(Boolean).join(" ");
    const m = f.status === "ciorna"
      ? `Comanda are deja factura ciornă ${nume}.${aScrisCantitati ? " CANTITĂȚILE SCRISE ACUM NU AU FOST APLICATE: factura de mai jos e cea făcută prima dată." : ""} Ca să schimbi cantitățile (total sau parțial), apasă „Refă ciorna”.`
      : `Comanda e deja facturată cu ${nume}.${aScrisCantitati ? " Cantitățile scrise acum nu au fost aplicate." : ""}`;
    return redirect(ctx.res, `/facturi/${f.id}?mesaj=${encodeURIComponent(m)}`);
  };
  const refuzFacturare = (ctx, comanda, stareP) => {
    const IC = require("../lib/iesit-comanda");
    // Ieșirea din refuz (Vali, 23.12.2026): se poate factura și marfa nescoasă,
    // cu prețul că rămâne blocată ferm pe comanda asta. Doar când chiar e ceva
    // de scos — altfel n-ar avea ce factura nici așa.
    const areDeScos = Boolean(stareP && stareP.deScos.length);
    return send(ctx.res, 200, layout({
      user: ctx.user, title: "Nimic de facturat", active: "/comenzi",
      body: `<div data-refuz-iesire><p style="max-width:720px">${esc(areDeScos ? IC.refuz(stareP) : "Tot ce a ieșit din depozit pe comanda asta e deja facturat.")}</p>
        <a class="btn secondary" href="/stocuri/ct-park/iesire?comanda_id=${comanda.id}">Scoate marfa din depozit</a>
        ${areDeScos ? `<a class="btn secondary" href="/comenzi/${comanda.id}/facturare?fara_iesire=1" data-factureaza-fara-iesire>Facturează marfa care n-a ieșit</a>` : ""}
        <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a>
        ${areDeScos ? `<p style="max-width:720px;color:var(--text-muted);font-size:13px;margin-top:10px" data-explica-fara-iesire>Dacă o facturezi fără s-o scoți, marfa rămâne pe raft dar <b>vândută</b>: nu mai intră în stocul liber al nimănui și se poate scoate doar pe comanda asta, când îi faci și avizul.</p>` : ""}</div>`,
    }));
  };
  // Anularea comenzii cu marfa ieșită din depozit și nelivrată: marfa revine
  // singură în stoc (lib/anulare-comanda.js; Vali, 09.12.2026). O poate face
  // cine poate pune „anulată" pe comandă.
  router.post("/comenzi/:id/anuleaza-cu-retur", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!c) return redirect(ctx.res, "/comenzi");
    if (!stari.poateMuta(ctx.user, c, "anulata")) return redirect(ctx.res, `/comenzi/${c.id}?anulare_eroare=${encodeURIComponent("Nu poți anula comanda asta.")}`);
    const r = await require("../lib/anulare-comanda").anuleaza(c.id, { user: ctx.user, motiv: ctx.body && ctx.body.motiv });
    redirect(ctx.res, `/comenzi/${c.id}?${r.ok ? "anulare_ok" : "anulare_eroare"}=${encodeURIComponent(r.mesaj || "")}`);
  });

  router.post("/comenzi/:id/intoarce-rest", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const c = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!c) return redirect(ctx.res, "/comenzi");
    if (!poateIntoarceRest(ctx.user, c) || !(c.rest_anulat_la || String(c.status) === "livrata")) return redirect(ctx.res, `/comenzi/${c.id}?anulare_eroare=${encodeURIComponent("Nu poți întoarce marfa de pe comanda asta.")}`);
    const r = await require("../lib/anulare-comanda").intoarceRestul(c.id, { user: ctx.user });
    redirect(ctx.res, `/comenzi/${c.id}?${r.ok ? "anulare_ok" : "anulare_eroare"}=${encodeURIComponent(r.mesaj || "")}`);
  });

  // Comanda pentru stoc se închide singură când intră marfa cerută pe ea
  // (lib/stadiu-comanda.js). Butonul e pentru cele rămase pe drum: comenzi mai
  // vechi, marfă intrată fără cerere. Doar administratorul.
  router.post("/comenzi/:id/pe-stoc", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const comanda = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!comanda) return redirect(ctx.res, "/comenzi");
    if (ctx.user.rol === "admin" && CST.eDeStoc(comanda) && !["anulata", "ciorna", CST.STARE].includes(String(comanda.status))) {
      const mutat = await require("../lib/stadiu-comanda").mutaComanda(comanda, CST.STARE, { user: ctx.user, motiv: `Comandă pentru stoc, închisă de ${ctx.user.nume}: marfa e în depozit.` });
      if (mutat) await db.prepare("UPDATE comenzi SET pe_stoc_la = ? WHERE id = ?").run(CST.acumRo(), comanda.id);
    }
    redirect(ctx.res, `/comenzi/${comanda.id}`);
  });

  router.get("/comenzi/:id/facturare", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const comanda = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!comanda) return redirect(ctx.res, "/comenzi");
    if (CST.eDeStoc(comanda)) return refuzDeStoc(ctx, comanda);
    if (CMO.eMostre(comanda)) return refuzDeStoc(ctx, comanda, CMO.REFUZ, "Comanda e de mostre");
    if (comanda.factura_id) return dejaFacturata(ctx, comanda, false);
    if (comanda.status === "anulata" || comanda.status === "ciorna") return redirect(ctx.res, `/comenzi/${comanda.id}`);
    const faraIesire = String(ctx.query.fara_iesire || "") === "1";
    const grupuri = await grupuriFacturare(comanda, faraIesire);
    if (!grupuri || !(grupuri[0].stare.cevaFacturabil || grupuri[0].stare.cevaPosibil)) return refuzFacturare(ctx, comanda, grupuri && grupuri[0].stare);
    // Pagina nu se ține minte în browser: la „Înapoi" după ce factura s-a făcut,
    // formularul vechi nu mai apare ca și cum s-ar mai putea schimba ceva.
    ctx.res.setHeader("Cache-Control", "no-store");
    return send(ctx.res, 200, layout({
      user: ctx.user, title: "Facturează comanda", active: "/comenzi",
      body: (ctx.query.eroare ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(ctx.query.eroare))}</div>` : "") +
        require("../lib/facturare-comenzi").html({ esc, principala: comanda, grupuri, faraIesire, bani: (v, c) => pretIn(v, String(c.moneda || "RON").toUpperCase()), paleti: { tip: await require("../lib/paleti-factura").tipuri(), ales: ctx.query } }),
    }));
  });
  router.post("/comenzi/:id/facturare", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const comanda = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!comanda) return redirect(ctx.res, "/comenzi");
    if (CST.eDeStoc(comanda)) return refuzDeStoc(ctx, comanda);
    if (CMO.eMostre(comanda)) return refuzDeStoc(ctx, comanda, CMO.REFUZ, "Comanda e de mostre");
    if (comanda.factura_id) return dejaFacturata(ctx, comanda, true);
    if (comanda.status === "anulata" || comanda.status === "ciorna") return redirect(ctx.res, `/comenzi/${comanda.id}`);
    const FCm = require("../lib/facturare-comenzi");
    // Câmpul ascuns pus de ecranul deschis cu `?fara_iesire=1`: fără el,
    // facturarea rămâne cum a fost, adică zid în fața mărfii nescoase.
    const faraIesire = String((ctx.body && ctx.body.fara_iesire) || "") === "1";
    const grupuri = await grupuriFacturare(comanda, faraIesire);
    if (!grupuri || !(grupuri[0].stare.cevaFacturabil || grupuri[0].stare.cevaPosibil)) return refuzFacturare(ctx, comanda, grupuri && grupuri[0].stare);
    // Întoarcerea la ecran după o eroare păstrează alegerea, altfel omul ar fi
    // trimis înapoi în refuz și ar crede că s-a stricat ceva.
    const inapoiLaEcran = `/comenzi/${comanda.id}/facturare?${faraIesire ? "fara_iesire=1&" : ""}`;
    const alese = FCm.alege(grupuri, ctx.body || {});
    if (!alese.length) return redirect(ctx.res, `${inapoiLaEcran}eroare=${encodeURIComponent("N-am făcut nicio factură: toate cantitățile sunt 0.")}`);
    // Paleții: îi recuperăm, îi facturăm (și de care) sau fără (Vali, 17.12.2026; lib/paleti-factura.js).
    const PFa = require("../lib/paleti-factura");
    const paleti = PFa.citeste(ctx.body || {});
    const eroarePaleti = PFa.eroare(paleti, paleti.mod === "facturam" ? await PFa.tipuri() : []);
    if (eroarePaleti) {
      const pastrate = Object.entries(ctx.body || {}).filter(([k, v]) => /^paleti_/.test(k) && String(v || "").trim()).map(([k, v]) => `&${k}=${encodeURIComponent(String(v).slice(0, 40))}`).join("");
      return redirect(ctx.res, `${inapoiLaEcran}eroare=${encodeURIComponent(eroarePaleti)}${pastrate}`);
    }
    const azi = new Date().toISOString().slice(0, 10);
    const termen = TP.efectiv(comanda, { termen_plata_zile: await TP.alPartenerului(db, comanda.partener_id) });
    const r = await FCm.emite({ principala: comanda, alese, user: ctx.user, inLei: facturaInLei, scadenta: TP.scadenta(azi, termen) || null, paleti });
    if (!r.ok) return paginaFaraCurs(ctx, r.faraCurs, r.moneda);
    await require("../lib/anunturi").facturaDeValidat({ facturaId: r.facturaId, user: ctx.user });
    redirect(ctx.res, `/facturi/${r.facturaId}?mesaj=${encodeURIComponent("Factură ciornă făcută — " + r.rezumat + ". Verifică înainte de validare cantitățile de mai jos; dacă nu sunt cele dorite, apasă „Refă ciorna”.")}`);
  });

  // „Facturează” — agentul poate apăsa DOAR după ce marfa e în stoc la
  // depozit. Nu emite nimic: naște o factură CIORNĂ, pe care o validează
  // apoi cineva cu drepturi pe facturare. Până la validare nu pleacă nimic
  // în SmartBill și nu se mișcă niciun stoc.
  router.post("/comenzi/:id/factureaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const comanda = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!comanda) return redirect(ctx.res, "/comenzi");
    if (CST.eDeStoc(comanda)) return refuzDeStoc(ctx, comanda);
    if (CMO.eMostre(comanda)) return refuzDeStoc(ctx, comanda, CMO.REFUZ, "Comanda e de mostre");

    if (comanda.factura_id) return redirect(ctx.res, `/facturi/${comanda.factura_id}`);

    if (!poateFactura(comanda)) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Încă nu se poate factura",
          active: "/comenzi",
          body: `<h1>Încă nu se poate factura</h1>
            <p style="max-width:620px">Comanda e în starea <strong>${esc(comanda.status)}</strong>.
              Factura se poate cere abia când marfa ajunge la starea
              <strong>în stoc depozit</strong> — până atunci n-ai ce livra.</p>
            <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a>`,
        })
      );
    }

    // Nu se poate factura nimic până nu iese marfa din depozit (Vali,
    // 02.12.2026; lib/iesit-comanda.js). Factura întreagă cere toată marfa
    // scoasă din CT-Park pe comanda asta; dacă a ieșit doar o parte, omul e
    // trimis la facturarea a ce a ieșit.
    const IC = require("../lib/iesit-comanda");
    const iesit = await IC.stare(comanda.id);
    if (iesit && iesit.linii.length && !iesit.totFacturabil) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Marfa n-a ieșit din depozit",
          active: "/comenzi",
          body: `<div data-refuz-iesire><p style="max-width:720px">${esc(IC.refuz(iesit))}</p>
            ${iesit.cevaFacturabil ? `<form method="post" action="/comenzi/${comanda.id}/factureaza-partial" class="inline-form"><button class="btn" type="submit">Facturează ce a ieșit până acum</button></form>` : ""}
            <a class="btn secondary" href="/stocuri/ct-park/iesire?comanda_id=${comanda.id}">Scoate marfa din depozit</a>
            <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a></div>`,
        })
      );
    }

    const linii = await db
      .prepare(`SELECT cl.*, p.denumire, p.cota_tva FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ?`)
      .all(comanda.id);
    if (!linii.length) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Comandă fără linii",
          active: "/comenzi",
          body: `<h1>Comandă fără linii</h1><p>Nu pot factura o comandă goală.</p>
            <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a>`,
        })
      );
    }

    const inLei = facturaInLei(comanda);
    if (!inLei.ok) return paginaFaraCurs(ctx, comanda, inLei.moneda);

    // Scadența vine din termenul de plată al comenzii (Vali, 17.11.2026) și
    // pleacă în SmartBill ca dueDate. Vezi lib/termen-plata.js.
    const dataFacturii = new Date().toISOString().slice(0, 10);
    const termenFactura = TP.efectiv(comanda, { termen_plata_zile: await TP.alPartenerului(db, comanda.partener_id) });
    const info = await db
      .prepare(
        `INSERT INTO facturi (partener_id, comanda_id, directie, status, creata_de, agent_id, data_emiterii, data_scadenta, observatii, upa) VALUES (?, ?, 'vanzare', 'ciorna', ?, ?, ?, ?, ?, ${Number(comanda.upa) === 1 ? 1 : 0}) RETURNING id`
      )
      .run(
        comanda.partener_id,
        comanda.id,
        ctx.user.id,
        comanda.agent_id || ctx.user.id,
        dataFacturii,
        TP.scadenta(dataFacturii, termenFactura) || null,
        inLei.nota || null
      );
    const facturaId = info.lastInsertRowid;
    const insertLinie = db.prepare(
      "INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const l of linii) {
      await insertLinie.run(facturaId, l.produs_id, l.denumire, l.cantitate, inLei.pret(l.pret_unitar), l.cota_tva);
    }
    await require("../lib/transport-comanda").adaugaPeFactura(facturaId, comanda);
    await db.prepare("UPDATE comenzi SET factura_id = ? WHERE id = ?").run(facturaId, comanda.id);
    await db
      .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(comanda.partener_id, `Factură ciornă din comanda ${comanda.numar || "#" + comanda.id}`, "Așteaptă validare pe modulul de facturare.", ctx.user.id);

    // Cine validează facturile află pe loc că are una nouă (Vali, 03.12.2026:
    // „Gabi să primească și ea pop-up când are facturi noi de aprobat").
    await require("../lib/anunturi").facturaDeValidat({ facturaId, user: ctx.user });
    redirect(ctx.res, `/facturi/${facturaId}`);
  });

  // Decizia agentului după ce depozitul i-a spus ce are: „aștept comanda
  // completă” nu face nimic în stoc, doar o scrie, ca să nu întrebe nimeni
  // peste trei zile de ce stă comanda.
  router.post("/comenzi/:id/decizie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const decizie = String((ctx.body || {}).decizie || "").slice(0, 30);
    await db.prepare("UPDATE comenzi SET decizie_agent = ? WHERE id = ?").run(decizie || null, ctx.params.id);
    const c = await db.prepare("SELECT partener_id, numar, id FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (c) {
      await db
        .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
        .run(c.partener_id, `Comanda ${c.numar || "#" + c.id}: ${decizie === "astept" ? "așteaptă comanda completă" : decizie}`, null, ctx.user.id);
    }
    redirect(ctx.res, `/comenzi/${ctx.params.id}`);
  });

  // Răspunsul la livrarea parțială, dat sau schimbat după plasare.
  //
  // Există pentru comenzile de dinainte de coloana asta și pentru cazul real
  // în care clientul se răzgândește la telefon. Nu-l dă depozitul: el vede
  // răspunsul, nu-l scrie — altfel „clientul acceptă” ar deveni ce-i convine
  // depozitului într-o zi aglomerată.
  //
  // Dacă răspunsul se schimbă în „da” iar comanda stătea pe „așteaptă marfă”
  // cu ceva disponibil, drumul se redeschide singur: trece pe „în stoc
  // depozit” și agentul poate factura partea acoperită. Invers, un „nu” pe o
  // comandă neacoperită integral o trimite înapoi la așteptare.
  router.post("/comenzi/:id/livrare-partiala", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const comanda = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!comanda) return redirect(ctx.res, "/comenzi");
    const potrivit =
      ctx.user.rol === "admin" || ctx.user.rol === "vanzari" || Number(comanda.agent_id) === Number(ctx.user.id);
    if (!potrivit) return redirect(ctx.res, `/comenzi/${comanda.id}`);

    const raspuns = livrare.valid((ctx.body || {}).livrare_partiala);
    if (!raspuns) return redirect(ctx.res, `/comenzi/${comanda.id}`);
    await db.prepare("UPDATE comenzi SET livrare_partiala = ? WHERE id = ?").run(raspuns, comanda.id);

    // Recalculăm starea doar dacă depozitul se uitase deja la stoc. Înainte de
    // verificare n-avem ce muta: comanda e tot „nouă” și așteaptă depozitul.
    if (comanda.verificata_depozit_la && ["asteapta_marfa", "in_stoc_depozit", "confirmata"].includes(comanda.status)) {
      try {
        const { acoperiteTot, acoperitePartial } = await require("./warehouse").potrivire(comanda.id);
        const nou = livrare.statusDupaVerificare({
          acoperiteTot,
          acoperitePartial,
          comanda: { ...comanda, livrare_partiala: raspuns },
        });
        if (nou !== comanda.status) {
          await db.prepare("UPDATE comenzi SET status = ? WHERE id = ?").run(nou, comanda.id);
          await require("../lib/anunturi").stadiuComanda(comanda.id, nou, ctx.user);
        }
      } catch (e) {
        console.error("[comenzi] recalcul status dupa livrare partiala:", e.message);
      }
    }

    await db
      .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(
        comanda.partener_id,
        `Comanda ${comanda.numar || "#" + comanda.id}: ${livrare.text({ livrare_partiala: raspuns })}`,
        null,
        ctx.user.id
      );
    redirect(ctx.res, `/comenzi/${comanda.id}`);
  });

  // Facturare parțială: intră pe factură doar cât e acoperit din stoc acum.
  // Restul rămâne pe comandă, cu „cantitate_livrata” mărită, ca a doua oară
  // să se factureze exact ce a mai rămas.
  router.post("/comenzi/:id/factureaza-partial", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const comanda = await db.prepare("SELECT * FROM comenzi WHERE id = ?").get(ctx.params.id);
    if (!comanda) return redirect(ctx.res, "/comenzi");
    if (CST.eDeStoc(comanda)) return refuzDeStoc(ctx, comanda);
    if (CMO.eMostre(comanda)) return refuzDeStoc(ctx, comanda, CMO.REFUZ, "Comanda e de mostre");
    if (comanda.status === "anulata") return redirect(ctx.res, `/comenzi/${comanda.id}`);

    // Facturabil = ce a ieșit din depozit pe comandă și nu e încă facturat
    // (Vali, 02.12.2026; lib/iesit-comanda.js). Din 04.12.2026 nicio comandă
    // nu mai e scutită, deci drumul vechi (după acoperirea din stoc) rămâne
    // doar pentru comanda pe care socoteala n-a putut-o face.
    const ICp = require("../lib/iesit-comanda");
    const iesitP = await ICp.stare(comanda.id);
    const dupaIesiri = Boolean(iesitP && !iesitP.scutita);
    if (dupaIesiri && !iesitP.cevaFacturabil) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Nimic de facturat",
          active: "/comenzi",
          body: `<div data-refuz-iesire><p style="max-width:720px">${esc(iesitP.deScos.length ? ICp.refuz(iesitP) : "Tot ce a ieșit din depozit pe comanda asta e deja facturat.")}</p>
                 <a class="btn secondary" href="/stocuri/ct-park/iesire?comanda_id=${comanda.id}">Scoate marfa din depozit</a>
                 <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a></div>`,
        })
      );
    }

    // Butonul nu se arată dacă clientul n-a acceptat parțial, dar asta e doar
    // HTML. Regula se ține aici: un POST trimis direct nu are voie să taie
    // comanda în bucăți pe care clientul nu le-a cerut. Marfa deja ieșită din
    // depozit se facturează oricum: a plecat, deci trebuie să aibă factură.
    if (!dupaIesiri && !livrare.acceptaPartial(comanda)) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Livrarea parțială nu e acceptată",
          active: "/comenzi",
          body: `<p style="max-width:620px">
                   ${
                     livrare.raspuns(comanda) === "nu"
                       ? "Clientul a cerut comanda completă, deci nu se facturează pe bucăți."
                       : "Nimeni n-a întrebat clientul dacă acceptă livrare parțială, iar fără răspuns nu pleacă marfă pe jumătate."
                   }
                 </p>
                 <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a>`,
        })
      );
    }

    const { linii: potrivite } = dupaIesiri ? { linii: [] } : await require("./warehouse").potrivire(comanda.id);
    const deFacturat = dupaIesiri
      ? iesitP.linii.filter((l) => l.facturabil > 0.0001).map((l) => ({ id: l.id, produs_id: l.produs_id, denumire: l.denumire, acoperit: l.facturabil, pret_unitar: l.pret_unitar }))
      : potrivite.filter((l) => l.acoperit > 0.0001);
    if (!deFacturat.length) {
      return send(
        ctx.res,
        200,
        layout({
          user: ctx.user,
          title: "Nimic de facturat",
          active: "/comenzi",
          body: `<p style="max-width:620px">Nu e nimic disponibil pe stoc din comanda asta chiar acum.</p>
                 <a class="btn secondary" href="/comenzi/${comanda.id}">Înapoi la comandă</a>`,
        })
      );
    }

    const inLei = facturaInLei(comanda);
    if (!inLei.ok) return paginaFaraCurs(ctx, comanda, inLei.moneda);

    const dataFacturii = new Date().toISOString().slice(0, 10);
    const termenFactura = TP.efectiv(comanda, { termen_plata_zile: await TP.alPartenerului(db, comanda.partener_id) });
    const info = await db
      .prepare(
        `INSERT INTO facturi (partener_id, comanda_id, directie, status, creata_de, agent_id, data_emiterii, observatii, data_scadenta, upa) VALUES (?, ?, 'vanzare', 'ciorna', ?, ?, ?, ?, ?, ${Number(comanda.upa) === 1 ? 1 : 0}) RETURNING id`
      )
      .run(
        comanda.partener_id,
        comanda.id,
        ctx.user.id,
        comanda.agent_id || ctx.user.id,
        dataFacturii,
        "facturare parțială — restul comenzii rămâne deschis" + (inLei.nota ? " · " + inLei.nota : ""),
        TP.scadenta(dataFacturii, termenFactura) || null
      );
    const facturaId = info.lastInsertRowid;
    const insertLinie = db.prepare(
      "INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const l of deFacturat) {
      const cota = await db.prepare("SELECT cota_tva FROM produse WHERE id = ?").get(l.produs_id);
      await insertLinie.run(facturaId, l.produs_id, l.denumire, l.acoperit, inLei.pret(l.pret_unitar), cota ? cota.cota_tva : 21);
      await db
        .prepare("UPDATE comenzi_linii SET cantitate_livrata = COALESCE(cantitate_livrata, 0) + ? WHERE id = ?")
        .run(l.acoperit, l.id);
    }
    // Transportul refacturat intră o singură dată, pe prima factură a comenzii.
    await require("../lib/transport-comanda").adaugaPeFactura(facturaId, comanda);
    // Rezervările comenzii se sting: marfa tocmai a plecat pe factură.
    await db.prepare("UPDATE rezervari_stoc SET stare = 'consumata' WHERE comanda_id = ? AND stare = 'activa'").run(comanda.id);

    const rest = await db
      .prepare("SELECT COALESCE(SUM(cantitate - COALESCE(cantitate_livrata, 0)), 0) AS r FROM comenzi_linii WHERE comanda_id = ?")
      .get(comanda.id);
    if (Number(rest.r || 0) <= 0.0001) {
      // Factura se leagă oricum; starea doar dacă nu e deja mai departe pe
      // drum (plecată sau livrată cu aviz, înaintea facturii).
      await db.prepare("UPDATE comenzi SET factura_id = ? WHERE id = ?").run(facturaId, comanda.id);
      await db
        .prepare("UPDATE comenzi SET status = 'facturata' WHERE id = ? AND status NOT IN ('in_livrare', 'livrata', 'livrata_partial')")
        .run(comanda.id);
    } else {
      await db.prepare("UPDATE comenzi SET decizie_agent = 'facturat_partial' WHERE id = ?").run(comanda.id);
    }
    await db
      .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(
        comanda.partener_id,
        `Facturare parțială din comanda ${comanda.numar || "#" + comanda.id}`,
        "Factură ciornă, așteaptă validare. Restul comenzii rămâne deschis.",
        ctx.user.id
      );
    // Cine validează facturile află pe loc că are una nouă (Vali, 03.12.2026:
    // „Gabi să primească și ea pop-up când are facturi noi de aprobat").
    await require("../lib/anunturi").facturaDeValidat({ facturaId, user: ctx.user });
    redirect(ctx.res, `/facturi/${facturaId}`);
  });

  // Ștergerea unei comenzi — numai adminul.
  //
  // Ruta asta n-a avut NICIO verificare până acum. Butonul se ascundea de
  // cine n-avea voie, dar un POST trimis de mână ștergea definitiv orice
  // comandă, cu linii cu tot, de la orice utilizator logat. Ascunderea unui
  // buton nu e un drept de acces; se vedea abia când cineva nimerea adresa.
  //
  // Nu se șterge în tăcere: înainte de DELETE se scrie în istoricul
  // clientului ce comandă a fost și cine a șters-o. Rândul din `comenzi`
  // dispare, urma rămâne — altfel o comandă de 40.000 de lei se evaporă și
  // peste o lună nu mai știe nimeni că a existat.
  router.post("/comenzi/:id/sterge", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    if (ctx.user.rol !== "admin") return redirect(ctx.res, `/comenzi/${ctx.params.id}`);
    try {
      const c = await db
        .prepare(
          `SELECT c.*, COALESCE((SELECT SUM(cl.cantitate * cl.pret_unitar) FROM comenzi_linii cl WHERE cl.comanda_id = c.id), 0) AS total
           FROM comenzi c WHERE c.id = ?`
        )
        .get(ctx.params.id);
      if (!c) return redirect(ctx.res, "/comenzi");
      await db
        .prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
        .run(
          c.partener_id,
          `Comanda ${c.numar || "#" + c.id} a fost ștearsă`,
          `Ștearsă definitiv de ${ctx.user.nume}. Era pe statusul „${c.status}”, valoare ${sumaIn(c.total, String(c.moneda || "RON").toUpperCase())}.`,
          ctx.user.id
        );
      await db.prepare("DELETE FROM comenzi_linii WHERE comanda_id = ?").run(ctx.params.id);
      await db.prepare("DELETE FROM comenzi WHERE id = ?").run(ctx.params.id);
      redirect(ctx.res, "/comenzi");
    } catch (e) {
      if (e.code === "23503") {
        return send(
          ctx.res,
          409,
          layout({ user: ctx.user,
            title: "Nu se poate șterge",
            active: "/comenzi",
            body: `<p>Această comandă nu poate fi ștearsă pentru că are o factură generată din ea. Șterge mai întâi factura asociată.</p><a href="/comenzi/${ctx.params.id}" class="btn secondary">Înapoi la comandă</a>`,
          })
        );
      }
      throw e;
    }
  });
}

// ---------------------------------------------------------------------------
// Comenzi scrise de ERP, nu de om.
//
// Prima folosire (Vali, 05.11.2026): comanda zilnică Sameday, făcută din
// raportul de consumabile când se urcă ziua — exact comanda pe care o scria
// Gabi de mână în fiecare zi. Scrierea e aceeași cu a formularului (comanda,
// liniile cu UM-ul lor, istoricul), doar fără formular. Anunțul pe email îl
// trimite cine o cheamă, după ce e sigur că a păstrat-o (vezi
// modules/comenzi-zi.js — două urcări în aceeași secundă fac o singură
// comandă, iar cea de-a doua se șterge înainte să anunțe pe cineva).
async function creeazaComandaAutomata(d, user, motiv) {
  const info = await db
    .prepare(
      `INSERT INTO comenzi (partener_id, numar, observatii, agent_id, data_livrare_ceruta, livrare_partiala, moneda, sursa, creata_de)
       VALUES (?, ?, ?, ?, ?, ?, 'RON', ?, ?) RETURNING id`
    )
    .run(
      d.partener_id,
      d.numar || "",
      d.observatii || "",
      d.agent_id || null,
      d.data_livrare_ceruta || null,
      d.livrare_partiala || "da",
      d.sursa || null,
      user && user.id ? user.id : null
    );
  const id = Number(info.lastInsertRowid);
  // Termenul de plată din fișa clientului, copiat pe comandă (lib/termen-plata.js).
  await TP.copiazaPeComanda(db, "comenzi", id);
  for (const l of d.linii || []) {
    await db
      .prepare("INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, um) VALUES (?, ?, ?, ?, ?)")
      .run(id, l.produs_id, l.cantitate, l.pret_unitar, l.um || null);
  }
  await scrieIstoric(id, user, [{ ce: "Comandă creată automat", vechi: "", nou: motiv || "" }]);
  return id;
}

// Comanda făcută automat, scoasă înapoi (a doua urcare a câștigat cursa).
// Nu trece prin istoric: n-a existat pentru nimeni, n-a anunțat pe nimeni.
async function stergeComandaAutomata(id) {
  await db.prepare("DELETE FROM comenzi_istoric WHERE comanda_id = ?").run(id).catch(() => {});
  await db.prepare("DELETE FROM comenzi_linii WHERE comanda_id = ?").run(id);
  await db.prepare("DELETE FROM comenzi WHERE id = ?").run(id);
}

// Liniile unei comenzi automate, puse la zi dintr-un import nou. Ce s-a
// schimbat intră în istoric, linie cu linie, ca la o modificare de mână.
//
// Rândul liniei rămâne ACELAȘI (același id) cât timp produsul e tot pe
// comandă — exact ca la modificarea de mână de mai sus. De id-ul liniei țin
// cererile de aprovizionare din depozit (butonul verde „✓ Comandat”),
// rezervările de stoc și ce s-a livrat deja; o rescriere de la zero le-ar
// rupe legătura și depozitul ar comanda a doua oară.
async function inlocuiesteLiniile(id, linii, user, motiv) {
  const vechi = await db
    .prepare(
      `SELECT cl.id, cl.produs_id, cl.cantitate, cl.pret_unitar, cl.um, p.denumire
         FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id = ? ORDER BY cl.id`
    )
    .all(id);
  const schimbari = IST.diferenteLinii(vechi, linii);
  const pastrate = new Set();
  for (const l of linii) {
    const v = vechi.find((x) => Number(x.produs_id) === Number(l.produs_id) && !pastrate.has(Number(x.id)));
    if (v) {
      pastrate.add(Number(v.id));
      await db
        .prepare("UPDATE comenzi_linii SET cantitate = ?, pret_unitar = ?, um = ? WHERE id = ?")
        .run(l.cantitate, l.pret_unitar, l.um || null, v.id);
    } else {
      await db
        .prepare("INSERT INTO comenzi_linii (comanda_id, produs_id, cantitate, pret_unitar, um) VALUES (?, ?, ?, ?, ?)")
        .run(id, l.produs_id, l.cantitate, l.pret_unitar, l.um || null);
    }
  }
  for (const v of vechi) {
    if (!pastrate.has(Number(v.id))) await db.prepare("DELETE FROM comenzi_linii WHERE id = ?").run(v.id);
  }
  await scrieIstoric(id, user, schimbari.concat([{ ce: "Pusă la zi automat", vechi: "", nou: motiv || "" }]));
  return schimbari.length;
}

// Comanda facturată doar pe o parte (Vali, 22.12.2026: „de ce produsele livrate
// apar din nou pentru facturare?"): produsul rămas nefacturat purta și el
// eticheta „facturată", a comenzii. Acum spune sub ea cât e de fapt facturat.
function notaNefacturat(l, comanda) {
  const stari = require("../lib/comenzi-stari"), SL = require("../lib/status-linii");
  if (!stari.eFacturataPartial(comanda)) return "";
  if (!["facturata", "in_livrare", "livrata", "livrata_partial"].includes(SL.efectiv(l, comanda))) return "";
  const c = Number(l.cantitate) || 0, f = Number(l.cantitate_livrata) || 0;
  if (c - f <= 0.0001) return "";
  const n = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
  return `<div class="mic" data-linie-nefacturata style="color:var(--danger,#b91c1c);font-size:11px;font-weight:600">${f > 0.0001 ? `facturat doar ${n(f)} din ${n(c)}` : "încă nefacturat"}</div>`;
}

module.exports = { register, STATUS_LABEL, creeazaComandaAutomata, stergeComandaAutomata, inlocuiesteLiniile, anuntaComandaNoua };
