"use strict";
// Comenzile PENTRU STOC (Vali, 09.12.2026): „Comenzile pentru stoc nu mai fac
// facturi etc.; merg în depozit ca produs finit sau materie primă pentru rețete."
//
// O comandă pentru stoc n-are client în spate: marfa se face sau se cumpără ca
// să stea în depozit. E pentru stoc comanda cu `comenzi.pentru_stoc = 1`:
//   • bifată așa pe formular, sau
//   • făcută pe numele firmei înseși (clientul are CUI-ul firmei implicite) —
//     așa se scriau până acum, de pildă comanda #91, pe CASH MACHINE S.R.L.
//
// Ce se schimbă pentru ea:
//   • nu se facturează și nu primește proformă;
//   • nu apare la depozit la „De livrat” și nu se poate alege la ieșirea
//     mărfii spre client;
//   • stocul existent NU o „acoperă”: scopul ei e să aducă marfă în plus, deci
//     rămâne „așteaptă marfă” / „în producție” până intră marfa cerută pe ea;
//   • când toate cererile ei (producție sau furnizor) au intrat în depozit,
//     se închide singură ca „intrată în stoc” (starea `pe_stoc`). Marfa e
//     stoc liber, cu categoria aleasă pe comandă: produse finite sau materie
//     primă (pentru rețete).
const db = require("./db");

const STARE = "pe_stoc";
const CA = ["produse finite", "materie primă"];
const CA_TEXT = { "produse finite": "produs finit", "materie primă": "materie primă pentru rețete" };
const REFUZ = "Comanda e pentru stoc: nu se facturează și nu primește proformă. Marfa ei intră în depozit.";
const DESCHISE = ["ceruta", "confirmata", "gata"];

const doarCifre = (v) => String(v == null ? "" : v).replace(/\D/g, "");
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 19);

function eDeStoc(c) {
  return Boolean(c && Number(c.pentru_stoc) === 1);
}
function ca(c) {
  const v = String((c && c.stoc_ca) || "").trim();
  return CA.includes(v) ? v : CA[0];
}

// Clientul e chiar firma noastră?
async function eClientulPropriu(partenerId) {
  if (!(Number(partenerId) > 0)) return false;
  const p = await db.prepare("SELECT cui FROM parteneri WHERE id = ?").get(Number(partenerId)).catch(() => null);
  const cui = doarCifre(p && p.cui);
  if (cui.length < 4) return false;
  const firme = await db.prepare("SELECT cui FROM firme WHERE implicita = 1").all().catch(() => []);
  return firme.some((f) => doarCifre(f.cui) === cui);
}

// După salvarea comenzii: scrie dacă e pentru stoc și cum intră marfa.
// `corp` = formularul; fără câmpul `pentru_stoc_camp` (comandă făcută de ERP,
// pagină veche) bifa nu se atinge — hotărăște doar clientul.
async function marcheaza(comandaId, corp) {
  const id = Number(comandaId) || 0;
  if (!id) return false;
  const c = await db.prepare("SELECT id, partener_id, pentru_stoc, stoc_ca FROM comenzi WHERE id = ?").get(id).catch(() => null);
  if (!c) return false;
  const b = corp || {};
  const propriu = await eClientulPropriu(c.partener_id);
  const bifat = b.pentru_stoc_camp !== undefined ? String(b.pentru_stoc || "") === "1" : Number(c.pentru_stoc) === 1;
  const deStoc = propriu || bifat ? 1 : 0;
  const cum = CA.includes(String(b.stoc_ca || "").trim()) ? String(b.stoc_ca).trim() : ca(c);
  await db.prepare("UPDATE comenzi SET pentru_stoc = ?, stoc_ca = ? WHERE id = ?").run(deStoc, deStoc ? cum : null, id);
  return deStoc === 1;
}

// Cum stă marfa cerută pe comandă: câte cereri sunt deschise, câte au intrat.
async function cereri(comandaId) {
  const r = await db.prepare("SELECT status, COUNT(*) AS n FROM aprovizionari WHERE comanda_id = ? GROUP BY status").all(Number(comandaId)).catch(() => []);
  let deschise = 0;
  let intrate = 0;
  for (const x of r) {
    if (DESCHISE.includes(String(x.status))) deschise += Number(x.n);
    if (String(x.status) === "primita") intrate += Number(x.n);
  }
  return { deschise, intrate };
}

// Marfa a intrat în depozit pe o comandă pentru stoc. Întoarce starea în care
// trebuie să fie comanda: „pe_stoc” când nu mai are nimic de primit, altfel null
// (rămâne cum e).
async function stareDupaIntrare(comandaId) {
  const s = await cereri(comandaId);
  return s.intrate > 0 && s.deschise === 0 ? STARE : null;
}

// Categoria simplă cu care intră în depozit marfa unei cereri (gol = cum era).
async function categoriaCererii(aprovizionareId) {
  if (!(Number(aprovizionareId) > 0)) return "";
  const c = await db
    .prepare("SELECT c.pentru_stoc, c.stoc_ca FROM aprovizionari a JOIN comenzi c ON c.id = a.comanda_id WHERE a.id = ?")
    .get(Number(aprovizionareId))
    .catch(() => null);
  return eDeStoc(c) ? ca(c) : "";
}

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Blocul din formularul comenzii.
function bloc(valori) {
  const v = valori || {};
  const bifat = String(v.pentru_stoc || "") === "1";
  const cum = CA.includes(String(v.stoc_ca || "").trim()) ? String(v.stoc_ca).trim() : CA[0];
  return `<fieldset class="field" data-comanda-stoc style="border:1px solid var(--border,#ddd);border-radius:8px;padding:10px 12px">
      <legend style="font-size:13px;padding:0 4px">Comandă pentru stoc</legend>
      <input type="hidden" name="pentru_stoc_camp" value="1">
      <label style="display:flex;align-items:center;gap:8px;font-weight:400">
        <input type="checkbox" name="pentru_stoc" value="1"${bifat ? " checked" : ""} style="width:auto">
        Marfa nu pleacă la un client: se face sau se cumpără ca să intre în depozit. Nu se facturează.
      </label>
      <label class="field" style="margin-top:8px;max-width:420px"><span>Intră în depozit ca</span>
        <select name="stoc_ca">${CA.map((x) => `<option value="${esc(x)}"${x === cum ? " selected" : ""}>${esc(CA_TEXT[x])}</option>`).join("")}</select>
      </label>
      <div class="mic" style="color:var(--text-muted)">Comanda făcută pe numele firmei noastre e socotită pentru stoc și fără bifă.</div>
    </fieldset>`;
}

// Rândul de pe pagina comenzii.
function banner(c) {
  if (!eDeStoc(c)) return "";
  return `<div class="flash" data-comanda-de-stoc style="margin:10px 0">
      <strong>Comandă pentru stoc.</strong> Nu se facturează și nu se livrează unui client: marfa ei intră în depozit ca
      <strong>${esc(CA_TEXT[ca(c)])}</strong>${c.status === STARE ? `, iar comanda s-a închis${c.pe_stoc_la ? " pe " + esc(String(c.pe_stoc_la).slice(0, 10).split("-").reverse().join(".")) : ""}` : ""}.
    </div>`;
}

module.exports = { STARE, CA, CA_TEXT, REFUZ, eDeStoc, ca, eClientulPropriu, marcheaza, cereri, stareDupaIntrare, categoriaCererii, bloc, banner, acumRo };
