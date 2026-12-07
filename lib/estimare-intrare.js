"use strict";
// Când intră în stoc marfa unei comenzi care „așteaptă marfă".
//
// CEREREA LUI VALI, 07.12.2026: „la comenzi cu așteaptă marfă să apară ca un
// tip box la mouseover cu estimat de intrare în stoc".
//
// DE UNDE VINE ESTIMAREA, pe fiecare produs al comenzii, în ordinea asta:
//   1. cererea de aprovizionare a comenzii (producție sau furnizor): termenul
//      confirmat, iar dacă nu e confirmat încă, termenul cerut — spus ca atare;
//   2. comanda de producție a comenzii: data de livrare sau data propusă;
//   3. produsul e deja pe stoc cât cere linia: nu se mai așteaptă, nu apare;
//   4. o comandă deschisă la furnizor cu produsul ăsta (nelegată de comandă):
//      data cerută furnizorului;
//   5. nimic din toate: „nu e cerut încă" — fără dată, spus pe față.
// Nu se inventează nicio dată: unde nu scrie una în ERP, nu apare una.
//
// Partea de sus e fără bază de date, ca să se poată verifica într-un test.

const EPS = 0.0001;
const nr = (v) => { const x = Number(v); return isFinite(x) ? x : 0; };
const text = (v) => String(v == null ? "" : v).trim();
const zi = (s) => { const m = text(s).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ""; };
const dataRo = (s) => { const m = zi(s).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };
const cant = (v) => nr(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });

const CERERI_DESCHISE = ["ceruta", "confirmata", "gata"];
const PRODUCTIE_IN_LUCRU = ["noua", "in_productie"];
const PRODUCTIE_GATA = ["finalizata", "facturata"];

// linii     — liniile comenzii: [{ id, produs_id, denumire, cantitate, um }]
// aprov     — cererile comenzii: [{ linie_id, produs_id, sursa, furnizor, termen_cerut, termen_confirmat, status }]
// productie — comenzile de producție ale comenzii: [{ produs_id, status, data_livrare, data_propusa, numar }]
// furnizor  — comenzi deschise la furnizori, pe produs: [{ produs_id, numar, furnizor, data_solicitata, rest }]
// stoc      — Map produs → cât e pe stoc acum
// azi       — „aaaa-ll-zz"
function estimeaza({ linii, aprov, productie, furnizor, stoc, azi }) {
  const randuri = [];
  for (const l of linii || []) {
    const pid = nr(l.produs_id);
    if (!pid) continue;
    const baza = { denumire: text(l.denumire) || "produs #" + pid, cantitate: nr(l.cantitate), um: text(l.um) };
    const cereri = (aprov || []).filter((a) => (nr(a.linie_id) ? nr(a.linie_id) === nr(l.id) : nr(a.produs_id) === pid) && CERERI_DESCHISE.includes(text(a.status)));
    if (cereri.length) {
      // Mai multe cereri pe aceeași linie: contează cea mai târzie.
      const a = cereri.slice().sort((x, y) => (zi(y.termen_confirmat) || zi(y.termen_cerut)).localeCompare(zi(x.termen_confirmat) || zi(x.termen_cerut)))[0];
      const dinProductie = text(a.sursa) === "productie";
      const de = dinProductie ? "din producție" : "de la " + (text(a.furnizor) || "furnizor");
      if (text(a.status) === "gata") randuri.push({ ...baza, sursa: de, data: zi(a.termen_confirmat), sigur: true, nota: "gata, de preluat în depozit" });
      else if (zi(a.termen_confirmat)) randuri.push({ ...baza, sursa: de, data: zi(a.termen_confirmat), sigur: true, nota: "termen confirmat" });
      else randuri.push({ ...baza, sursa: de, data: zi(a.termen_cerut), sigur: false, nota: zi(a.termen_cerut) ? "termen cerut, încă neconfirmat" : "cerut, fără termen" });
      continue;
    }
    const prod = (productie || []).filter((p) => nr(p.produs_id) === pid && text(p.status) !== "anulata");
    const inLucru = prod.filter((p) => PRODUCTIE_IN_LUCRU.includes(text(p.status)));
    if (inLucru.length) {
      const p = inLucru.slice().sort((x, y) => (zi(y.data_livrare) || zi(y.data_propusa)).localeCompare(zi(x.data_livrare) || zi(x.data_propusa)))[0];
      const d = zi(p.data_livrare) || zi(p.data_propusa);
      randuri.push({ ...baza, sursa: "din producție" + (text(p.numar) ? ` (${text(p.numar)})` : ""), data: d, sigur: Boolean(d), nota: d ? "data propusă de producție" : "în producție, fără dată" });
      continue;
    }
    if (prod.some((p) => PRODUCTIE_GATA.includes(text(p.status))) && !((stoc && stoc.get(pid)) >= baza.cantitate - EPS)) {
      randuri.push({ ...baza, sursa: "din producție", data: "", sigur: true, nota: "producție finalizată, de preluat în depozit" });
      continue;
    }
    if (stoc && nr(stoc.get(pid)) >= baza.cantitate - EPS) continue; // e pe stoc: nu se așteaptă
    const laFurnizor = (furnizor || []).filter((f) => nr(f.produs_id) === pid && nr(f.rest) > EPS).sort((x, y) => (zi(x.data_solicitata) || "9999").localeCompare(zi(y.data_solicitata) || "9999"));
    if (laFurnizor.length) {
      const f = laFurnizor[0];
      randuri.push({ ...baza, sursa: `comandă la ${text(f.furnizor) || "furnizor"}${text(f.numar) ? " (" + text(f.numar) + ")" : ""}`, data: zi(f.data_solicitata), sigur: false, nota: zi(f.data_solicitata) ? "data cerută furnizorului" : "comandat, fără dată" });
      continue;
    }
    randuri.push({ ...baza, sursa: "", data: "", sigur: false, nota: "nu e cerut încă nicăieri" });
  }
  const cuData = randuri.filter((r) => r.data);
  const data = cuData.length ? cuData.map((r) => r.data).sort().pop() : "";
  const faraData = randuri.length - cuData.length;
  const toateSigure = cuData.length > 0 && cuData.every((r) => r.sigur);
  const depasit = Boolean(data && azi && data < azi);
  let scurt;
  if (!randuri.length) scurt = "";
  else if (!data) scurt = "fără estimare";
  else scurt = `${toateSigure ? "intră" : "estimat"} ${dataRo(data)}${depasit ? " — depășit" : ""}${faraData ? ` · ${faraData} fără dată` : ""}`;
  return { randuri, data, scurt, depasit, sigur: toateSigure && !faraData };
}

// Căsuța care apare când ții mouse-ul pe status (sau apeși pe el, pe telefon).
function cutie(e, esc) {
  if (!e || !e.randuri.length) return "";
  const rand = (r) => `<div class="ei-rand"><b>${esc(r.denumire)}</b> — ${esc(cant(r.cantitate))} ${esc(r.um)}<br>
      <span class="ei-cand${r.data ? "" : " ei-fara"}">${r.data ? esc(dataRo(r.data)) : "fără dată"}</span>${r.sursa ? " · " + esc(r.sursa) : ""}${r.nota ? ` <span class="ei-nota">(${esc(r.nota)})</span>` : ""}</div>`;
  return `<span class="ei-cutie" role="tooltip" data-estimare-intrare>
    <span class="ei-titlu">Estimat intrare în stoc${e.data ? ": " + esc(dataRo(e.data)) : ""}${e.depasit ? ' <span class="ei-fara">— termen depășit</span>' : ""}</span>
    ${e.randuri.map(rand).join("")}
  </span>`;
}

const STIL = `<style>
  .ei { position:relative; display:inline-block; cursor:help; outline:none; }
  .ei-cutie { display:none; position:fixed; z-index:60; width:max-content; max-width:min(360px, calc(100vw - 16px));
    background:var(--surface,#fff); color:var(--text,#1c2430); border:1px solid var(--border,#d6dbe3); border-radius:8px;
    box-shadow:0 8px 24px rgba(0,0,0,.16); padding:10px 12px; font-size:12.5px; line-height:1.4; text-align:left; white-space:normal; font-weight:400; }
  .ei:hover .ei-cutie, .ei:focus .ei-cutie, .ei:focus-within .ei-cutie { display:block; }
  .ei-titlu { display:block; font-weight:700; margin-bottom:6px; }
  .ei-rand { padding:5px 0; border-top:1px solid var(--border,#e6e9ef); }
  .ei-cand { font-weight:700; }
  .ei-fara { color:var(--danger,#b42318); font-weight:700; }
  .ei-nota { color:var(--text-muted,#667085); }
  .ei-scurt { color:var(--text-muted,#667085); font-size:12px; margin-top:2px; }
  .ei-scurt.ei-depasit { color:var(--danger,#b42318); }
</style>
<script>
(function () {
  // Căsuța stă „fixed", ca să nu fie tăiată de tabelul care se derulează; locul
  // i se pune aici: sub status, sau deasupra când jos nu mai e loc.
  function asaza(el) {
    var c = el.querySelector(".ei-cutie");
    if (!c) return;
    var r = el.getBoundingClientRect();
    c.style.left = "0px"; c.style.top = "0px";
    var w = c.offsetWidth, h = c.offsetHeight;
    var x = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    var jos = r.bottom + 6;
    var y = jos + h > window.innerHeight - 8 && r.top - 6 - h > 8 ? r.top - 6 - h : jos;
    c.style.left = x + "px"; c.style.top = y + "px";
  }
  function pe(e) { var el = e.target && e.target.closest ? e.target.closest(".ei") : null; if (el) asaza(el); }
  document.addEventListener("mouseover", pe);
  document.addEventListener("focusin", pe);
  // La derulare căsuța deschisă cu apăsare se închide, ca să nu rămână în aer.
  window.addEventListener("scroll", function () { var a = document.activeElement; if (a && a.classList && a.classList.contains("ei")) a.blur(); }, true);
})();
</script>`;

// Statusul cu căsuța lui. `eticheta` e insigna deja desenată.
// `filtru` = valoarea pe care o văd filtrele de pe coloană (lib/filtre-tabel.js),
// ca textul căsuței să nu ajungă în lista de filtrare.
function invelit(eticheta, e, esc, filtru) {
  if (!e || !e.randuri.length) return eticheta;
  return `<span class="ei" tabindex="0" data-cu-estimare${filtru ? ` data-filtru="${esc(filtru)}"` : ""}>${eticheta}${cutie(e, esc)}</span><div class="ei-scurt${e.depasit ? " ei-depasit" : ""}" data-estimare-scurt>${esc(e.scurt)}</div>`;
}

// Estimările pentru mai multe comenzi deodată: Map comandă → estimare.
async function pentruComenzi(ids, { azi } = {}) {
  const db = require("./db");
  const out = new Map();
  const curate = [...new Set((ids || []).map(Number).filter((x) => x > 0))];
  if (!curate.length) return out;
  const semne = curate.map(() => "?").join(",");
  const linii = await db.prepare(
    `SELECT cl.id, cl.comanda_id, cl.produs_id, cl.cantitate, COALESCE(NULLIF(TRIM(cl.um), ''), p.unitate_masura) AS um, p.denumire
       FROM comenzi_linii cl JOIN produse p ON p.id = cl.produs_id WHERE cl.comanda_id IN (${semne}) ORDER BY cl.id`
  ).all(...curate);
  const aprov = await db.prepare(
    `SELECT a.comanda_id, a.linie_id, a.produs_id, a.sursa, a.termen_cerut, a.termen_confirmat, a.status, f.nume AS furnizor
       FROM aprovizionari a LEFT JOIN parteneri f ON f.id = a.furnizor_id WHERE a.comanda_id IN (${semne})`
  ).all(...curate);
  const productie = await db.prepare(
    `SELECT comanda_id, produs_id, status, data_livrare, data_propusa, numar FROM comenzi_productie WHERE comanda_id IN (${semne})`
  ).all(...curate).catch(() => []);
  const pids = [...new Set(linii.map((l) => Number(l.produs_id)).filter(Boolean))];
  const furnizor = pids.length
    ? await db.prepare(
        `SELECT l.produs_id, c.numar, c.data_solicitata, f.nume AS furnizor, (l.cantitate - COALESCE(l.cantitate_primita, 0)) AS rest
           FROM comenzi_furnizor_linii l JOIN comenzi_furnizor c ON c.id = l.comanda_id LEFT JOIN parteneri f ON f.id = c.furnizor_id
          WHERE c.status IN ('trimisa', 'confirmata', 'partial') AND l.produs_id IN (${pids.map(() => "?").join(",")})`
      ).all(...pids).catch(() => [])
    : [];
  const stoc = await require("../modules/warehouse").stocPeProduse().catch(() => new Map());
  const ziua = azi || new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
  for (const id of curate) {
    out.set(id, estimeaza({
      linii: linii.filter((l) => Number(l.comanda_id) === id),
      aprov: aprov.filter((a) => Number(a.comanda_id) === id),
      productie: productie.filter((p) => Number(p.comanda_id) === id),
      furnizor, stoc, azi: ziua,
    }));
  }
  return out;
}

module.exports = { estimeaza, cutie, invelit, pentruComenzi, STIL, dataRo };
