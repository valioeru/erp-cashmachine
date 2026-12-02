"use strict";
// Rezervarea stocului pe o comandă: până la ce dată și ce se arată despre ea.
//
// CEREREA LUI VALI, 02.12.2026: „În comenzi deschise, rezervarea cu «rezervă
// stocul» să întrebe perioada și se introduce data până când se rezervă.
// Rezervarea scoate din stoc automat marfa și o repune la loc dacă se
// anulează rezervarea."
//
// Până acum rezervarea ținea 24 de ore, fără să întrebe nimic. Acum omul
// alege data până la care ține; rezervarea e valabilă toată ziua aceea.
//
// CE ÎNSEAMNĂ „SCOATE DIN STOC". Cât rezervarea e activă, cantitatea ei nu mai
// e liberă pentru nimeni altcineva: alte comenzi n-o mai pot lua la verificarea
// din depozit, iar „Stoc la zi" o arată rezervată pentru comanda ei. Paleții
// din CT-Park NU se mișcă — marfa e fizic pe raft până la livrare, iar
// inventarul trebuie să rămână ce e pe raft. Se pune la loc singură când
// rezervarea e eliberată, când trece data sau când comanda e anulată; când
// comanda pleacă la client, rezervarea se stinge (marfa a ieșit de-adevăratelea).
//
// Modul pur; scrierea în bază e în modules/warehouse.js.

const ZILE_IMPLICIT = 3;      // ce propune căsuța de dată
const ZILE_MAXIM = 90;        // o rezervare mai lungă blochează marfa pe nevăzute

const text = (v) => String(v === null || v === undefined ? "" : v).trim();
// Ziua de azi în România, ca „YYYY-MM-DD".
const aziRo = (acum) => new Date(acum || Date.now()).toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
function plusZile(zi, n) {
  const d = new Date(zi + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const ro = (zi) => text(zi).slice(0, 10).split("-").reverse().join(".");

// Sfârșitul unei zile din România, scris în UTC cum îl ține baza
// („YYYY-MM-DD HH:MM:SS"): 23:59:59 la București e 21:59:59 sau 20:59:59 UTC,
// după cum e iarnă sau vară.
function sfarsitulZilei(zi) {
  for (const ore of [2, 3]) {
    const d = new Date(`${zi}T23:59:59Z`);
    d.setUTCHours(d.getUTCHours() - ore);
    const inRo = d.toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" });
    if (inRo === `${zi} 23:59:59`) return d.toISOString().slice(0, 19).replace("T", " ");
  }
  return `${zi} 21:59:59`;
}

// Data scrisă de om → până când ține rezervarea. Întoarce { ok, zi, expira }
// sau { ok: false, eroare }.
function panaCand(brut, acum) {
  const zi = text(brut).slice(0, 10);
  const azi = aziRo(acum);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(zi) || isNaN(new Date(zi + "T12:00:00Z"))) return { ok: false, eroare: "Alege data până la care rezervi stocul." };
  if (zi < azi) return { ok: false, eroare: "Data până la care rezervi nu poate fi în trecut." };
  if (zi > plusZile(azi, ZILE_MAXIM)) return { ok: false, eroare: `Rezervarea poate ține cel mult ${ZILE_MAXIM} de zile (până la ${ro(plusZile(azi, ZILE_MAXIM))}).` };
  return { ok: true, zi, expira: sfarsitulZilei(zi) };
}

// Ziua (din România) în care expiră o rezervare ținută în UTC.
function ziuaExpirarii(expiraUtc) {
  const d = new Date(text(expiraUtc).replace(" ", "T") + "Z");
  if (isNaN(d)) return text(expiraUtc).slice(0, 10);
  return d.toLocaleDateString("sv-SE", { timeZone: "Europe/Bucharest" });
}
const panaLaText = (expiraUtc) => ro(ziuaExpirarii(expiraUtc));

// Căsuța de dată + butonul, aceleași în Depozit și în Vânzări.
function formular({ comandaId, inapoi, esc, activa, acum }) {
  const azi = aziRo(acum);
  const propus = activa ? ziuaExpirarii(activa) : plusZile(azi, ZILE_IMPLICIT);
  return `<form method="post" action="/depozit/comanda/${Number(comandaId)}/rezerva" class="inline-form" data-rezerva-stoc style="gap:6px;align-items:center">
      ${inapoi ? `<input type="hidden" name="inapoi" value="${esc(inapoi)}">` : ""}
      <label style="font-size:13px;display:inline-flex;gap:6px;align-items:center;margin:0;font-weight:400">până la
        <input type="date" name="pana_la" required min="${azi}" max="${plusZile(azi, ZILE_MAXIM)}" value="${esc(propus < azi ? azi : propus)}" style="width:150px"></label>
      <button class="btn secondary" type="submit">${activa ? "Schimbă data rezervării" : "Rezervă stocul"}</button>
    </form>`;
}

module.exports = { ZILE_IMPLICIT, ZILE_MAXIM, aziRo, plusZile, sfarsitulZilei, panaCand, ziuaExpirarii, panaLaText, formular, ro };
