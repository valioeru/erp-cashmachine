"use strict";
// FILTRUL ZONEI FINANCIARE (Vali, 14.12.2026): „în toată zona de financiar fă
// și filtru Warehouse / Cash Machine și cumulat, pe orice pagină, astfel ca să
// pot vedea doar pe o firmă sau alta. La perioadă, implicit e anul curent."
//
// Un singur loc care citește filtrul din adresă și desenează formularul, ca
// fiecare pagină să arate și să se poarte la fel: firma (0 = cumulat) și
// perioada, din oficiu 1 ianuarie – 31 decembrie a anului curent.
const db = require("./db");

const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const eZi = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

function anulCurent(azi) {
  const an = String(azi || new Date().toISOString()).slice(0, 4);
  return { de: `${an}-01-01`, la: `${an}-12-31` };
}

async function firme() {
  return db.prepare("SELECT id, nume FROM firme WHERE COALESCE(in_grup, 1) = 1 ORDER BY implicita DESC, id").all().catch(() => []);
}

// { firma, firmaNume, de, la, firme, implicit } — `firma` 0 înseamnă cumulat.
function lunaCurenta(azi) {
  const z = /^\d{4}-\d{2}-\d{2}/.test(String(azi || "")) ? String(azi).slice(0, 10) : new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 10);
  const [a, l] = z.split("-").map(Number);
  const ultima = new Date(Date.UTC(a, l, 0)).getUTCDate();
  return { de: `${z.slice(0, 7)}-01`, la: `${z.slice(0, 7)}-${String(ultima).padStart(2, "0")}` };
}

// `opt.implicit = "luna"`: fără perioadă aleasă, pagina pornește pe LUNA în curs, nu pe an
// (Vali, 14.12.2026, la Note contabile: „fă implicit filtru pe luna în curs").
async function citeste(query, azi, opt) {
  const q = query || {};
  const lista = await firme();
  const an = opt && opt.implicit === "luna" ? lunaCurenta(azi) : anulCurent(azi);
  // `opt.faraCumulat` (Vali, 15.12.2026, la Note contabile: „nu mai lăsa și toate firmele cumulat; doar câte o firmă,
  // cu Cash Machine implicit"): fără firmă aleasă se ia firma implicită, iar lista nu mai are „Cumulat".
  const faraCumulat = !!(opt && opt.faraCumulat);
  const f = lista.find((x) => Number(x.id) === Number(q.firma)) || (faraCumulat ? lista[0] : undefined);
  let de = eZi(q.de) ? q.de : an.de, la = eZi(q.la) ? q.la : an.la;
  if (de > la) [de, la] = [la, de];
  return { firma: f ? Number(f.id) : 0, firmaNume: f ? f.nume : "Cumulat", de, la, firme: lista, faraCumulat, implicit: !f && !eZi(q.de) && !eZi(q.la) };
}

// Formularul. `pastreaza` = alte câmpuri din adresă care rămân (filtrele paginii).
function html(actiune, f, pastreaza, inPlus) {
  const ascunse = Object.entries(pastreaza || {}).filter(([, v]) => v != null && v !== "").map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  return `<form method="get" action="${esc(actiune)}" class="filtre" data-filtru-financiar style="display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center">
    ${ascunse}
    <label>Firma <select name="firma" onchange="this.form.submit()">
      ${f.faraCumulat ? "" : '<option value="">Cumulat (toate firmele)</option>'}
      ${f.firme.map((x) => `<option value="${x.id}"${f.firma === Number(x.id) ? " selected" : ""}>${esc(x.nume)}</option>`).join("")}
    </select></label>
    <label>de la <input type="date" name="de" value="${f.de}"></label>
    <label>până la <input type="date" name="la" value="${f.la}"></label>
    ${inPlus || ""}
    <button class="btn secondary" type="submit">Arată</button>
  </form>`;
}

// Bucata de adresă care duce filtrul mai departe pe o legătură.
function coada(f) {
  return `firma=${f.firma || ""}&de=${f.de}&la=${f.la}`;
}

module.exports = { citeste, html, coada, anulCurent, firme };
