"use strict";
// Unitatea de măsură pe rândul de rețetă.
//
// CE A CERUT VALI, 17.12.2026: „La rețete să poți alege și unitatea de măsură
// și să poți introduce inclusiv cu virgulă, kg spre exemplu."
//
// CE ERA. Cantitatea din rețetă se scria doar în unitatea produsului-componentă
// (kg, dacă granula e ținută în kg), iar câmpul era de tip număr: în unele
// browsere „0,85" era refuzat.
//
// CE E ACUM. Cantitatea se scrie cu virgulă sau cu punct („0,85", „1.250,5")
// și, dacă vrei, în altă unitate din aceeași familie: 850 g pentru o materie
// ținută în kg, 35 cm pentru una ținută în m. Unitatea se alege din listă sau
// se scrie lângă număr („850 g", „0,85kg").
//
// CUM SE ȚINE. `retete_componente.cantitate` rămâne în unitatea produsului —
// toate socotelile (cost, necesar, FIFO) merg ca până acum. Ce a scris omul
// stă alături (`cantitate_scrisa`, `um_scrisa`), ca rețeta să arate cum a fost
// scrisă. Între familii diferite (kg ↔ buc, m ↔ kg) nu se transformă nimic:
// ERP-ul nu știe câte grame are o bucată, deci refuză și spune de ce.
//
// „ml" e la noi METRU LINIAR (folii, benzi), nu mililitru.
const fara = (t) => String(t == null ? "" : t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/\.$/, "");

// familie → { unitate: câte unități de bază }
const FAMILII = {
  masa: { g: 0.001, kg: 1, t: 1000 },
  lungime: { mm: 0.001, cm: 0.01, m: 1, km: 1000 },
  bucati: { buc: 1, mie: 1000 },
  volum: { l: 1 },
};
const ALIAS = {
  g: "g", gr: "g", gram: "g", grame: "g", kg: "kg", kilogram: "kg", kilograme: "kg", kgs: "kg", t: "t", to: "t", tona: "t", tone: "t",
  mm: "mm", cm: "cm", m: "m", ml: "m", metru: "m", metri: "m", "metru liniar": "m", "metri liniari": "m", km: "km",
  buc: "buc", bucata: "buc", bucati: "buc", pcs: "buc", pc: "buc", mie: "mie", mii: "mie",
  l: "l", litru: "l", litri: "l",
};
const ETICHETE = { g: "g", kg: "kg", t: "t", mm: "mm", cm: "cm", m: "m", km: "km", buc: "buc", mie: "mie (1.000 buc)", l: "l" };

const norm = (um) => ALIAS[fara(um)] || "";
const familia = (um) => { const u = norm(um); return u ? Object.keys(FAMILII).find((f) => u in FAMILII[f]) || "" : ""; };

// „0,85", „1.250,5", „1250.5", „850 g", „0,85kg" → { numar, um } ; um = "" când nu e scrisă. null la prostii.
function citeste(text) {
  const s = String(text == null ? "" : text).trim();
  const m = /^([0-9][0-9.,\s]*)\s*([a-zA-ZăâîșțĂÂÎȘȚ. ]*)$/.exec(s);
  if (!m) return null;
  let n = m[1].replace(/\s/g, "");
  if (n.includes(",")) n = n.replace(/\./g, "").replace(",", ".");
  const numar = Number(n);
  if (!Number.isFinite(numar)) return null;
  return { numar, um: m[2].trim() };
}

// Unitățile din care se poate alege pentru un produs ținut în `umProdus`: familia lui; necunoscută → nimic.
function optiuni(umProdus) {
  const f = familia(umProdus);
  return f ? Object.keys(FAMILII[f]).map((u) => ({ um: u, eticheta: ETICHETE[u] })) : [];
}
// Toate, pentru formularul în care produsul încă nu e ales.
const TOATE = ["g", "kg", "t", "mm", "cm", "m", "buc", "mie", "l"].map((u) => ({ um: u, eticheta: ETICHETE[u] }));

// Cantitatea scrisă de om, dusă în unitatea produsului.
//   text      — ce e în căsuța de cantitate („0,85" sau „850 g")
//   umAleasa  — unitatea din listă ("" = unitatea produsului); cea scrisă lângă număr o bate
//   umProdus  — unitatea produsului-componentă
// Întoarce { ok, cantitate, cantitate_scrisa, um_scrisa } (um_scrisa = null când e chiar unitatea produsului) sau { ok: false, eroare }.
function inUnitateaProdusului(text, umAleasa, umProdus) {
  const c = citeste(text);
  if (!c || !(c.numar > 0)) return { ok: false, eroare: "Scrie o cantitate mai mare ca zero, cu virgulă sau cu punct (de exemplu 0,85)." };
  if (c.numar > 1e9) return { ok: false, eroare: "Cantitatea e prea mare." };
  const ceruta = c.um || String(umAleasa || "").trim();
  if (!ceruta) return { ok: true, cantitate: c.numar, cantitate_scrisa: null, um_scrisa: null };
  const u = norm(ceruta), up = norm(umProdus);
  if (!u) return { ok: false, eroare: `Nu cunosc unitatea „${ceruta}”. Alege una din listă: g, kg, t, mm, cm, m, buc.` };
  if (u === up || fara(ceruta) === fara(umProdus)) return { ok: true, cantitate: c.numar, cantitate_scrisa: null, um_scrisa: null };
  const f = familia(u);
  if (!up || familia(up) !== f) {
    return { ok: false, eroare: `Nu pot trece ${ETICHETE[u] ? u : ceruta} în ${String(umProdus || "").trim() || "unitatea produsului"}: componenta e ținută în „${String(umProdus || "").trim() || "—"}”. Scrie cantitatea în unitatea ei sau într-una înrudită${optiuni(umProdus).length ? " (" + optiuni(umProdus).map((o) => o.um).join(", ") + ")" : ""}.` };
  }
  const cantitate = Math.round(((c.numar * FAMILII[f][u]) / FAMILII[f][up]) * 1e9) / 1e9;
  if (!(cantitate > 0)) return { ok: false, eroare: "Cantitatea iese zero în unitatea produsului." };
  return { ok: true, cantitate, cantitate_scrisa: c.numar, um_scrisa: u };
}

// <select> cu unitățile. `ales` = unitatea de arătat aleasă; `umProdus` dat → doar familia lui.
function select({ nume, umProdus, ales, esc }) {
  const lista = umProdus === undefined ? TOATE : optiuni(umProdus);
  const a = norm(ales);
  const prima = umProdus === undefined ? "unitatea produsului" : String(umProdus || "").trim() || "unitatea produsului";
  if (umProdus !== undefined && !lista.length) return `<span style="font-size:12px;color:var(--text-muted)" data-um-fixa>${esc(prima)}</span>`;
  const up = norm(umProdus);
  return `<select name="${nume}" aria-label="Unitatea de măsură" data-um-reteta style="width:auto"><option value="">${esc(prima)}</option>${lista
    .filter((o) => o.um !== up)
    .map((o) => `<option value="${o.um}"${o.um === a ? " selected" : ""}>${esc(o.eticheta)}</option>`)
    .join("")}</select>`;
}

// Scrie pe rând ce a scris omul (sau șterge, când e chiar unitatea produsului).
async function tineMinte(db, produsId, componentaId, r) {
  await db.prepare("UPDATE retete_componente SET cantitate_scrisa = ?, um_scrisa = ? WHERE produs_id = ? AND componenta_id = ?").run(r.um_scrisa ? r.cantitate_scrisa : null, r.um_scrisa || null, Number(produsId), Number(componentaId));
}

// Unitatea componentei alese în formular: un produs („123") sau o categorie („cat:Nume").
async function umComponentei(db, ales) {
  const v = String(ales == null ? "" : ales);
  if (/^cat:/.test(v)) {
    const l = await require("./materie-generica").produseleCategoriei(v.slice(4));
    return l.length ? l[0].unitate_masura || "" : "";
  }
  const p = Number(v) ? await db.prepare("SELECT unitate_masura FROM produse WHERE id = ?").get(Number(v)) : null;
  return p ? p.unitate_masura || "" : "";
}
// La fel ca tineMinte, pentru rândul pus pe o categorie (componenta lui o alege ERP-ul).
async function tineMinteCategorie(db, produsId, categorie, r) {
  await db.prepare("UPDATE retete_componente SET cantitate_scrisa = ?, um_scrisa = ? WHERE produs_id = ? AND LOWER(TRIM(categorie)) = LOWER(TRIM(?))").run(r.um_scrisa ? r.cantitate_scrisa : null, r.um_scrisa || null, Number(produsId), String(categorie));
}
// Cum se arată cantitatea unui rând: „850 g" (cu „= 0,85 kg" alături) sau doar cantitatea în unitatea produsului.
function arata(rand, umProdus) {
  const f = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 9 });
  if (rand && rand.um_scrisa && rand.cantitate_scrisa != null) return { text: `${f(rand.cantitate_scrisa)} ${rand.um_scrisa}`, egal: `= ${f(rand.cantitate)} ${String(umProdus || "").trim()}`.trim() };
  return { text: f(rand ? rand.cantitate : 0), egal: "" };
}

module.exports = { umComponentei, tineMinteCategorie, arata, norm, familia, citeste, optiuni, TOATE, inUnitateaProdusului, select, tineMinte, ETICHETE };
