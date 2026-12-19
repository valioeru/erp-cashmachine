"use strict";
// REȚETA SCRISĂ PE LOT, NU PE BUCATĂ
//
// Vali, 17.12.2026, cu poza listei de rețete (marje de -61.696%): „prețul de referință ia pe ce se
// vinde de obicei, că așa marja e greșită". Prețul e bun (pe bucată, pe kg); costul e pe alt lot:
// banda de 48×60 are în rețetă 0,5 jumbo și 42 de tuburi — un lot de circa o mie de role; folia de
// 16 kg e scrisă pe rolă și vândută la kg; „10x Sac" e pe pachet. ERP-ul nu are de unde ști sigur
// câte bucăți face o rețetă, deci PROPUNE un număr și omul îl confirmă (sau scrie altul); abia atunci
// cantitățile din rețetă se împart și costul se recalculează.
//
// De unde vine propunerea, în ordine:
//   1. din denumire: „10x …", „… 16 kg" (la produsele ținute în kg), „… 100 buc/set";
//   2. altfel, cea mai apropiată putere a lui zece care aduce costul sub preț (10, 100, 1.000…).
// O propunere se arată doar dacă, împărțit la ea, costul ajunge plauzibil față de preț.
const nr = (v) => Number(v) || 0;

// cost, pret: pe „bucata" de acum; um: unitatea produsului; denumire.
function propune({ cost, pret, um, denumire }) {
  const c = nr(cost), p = nr(pret);
  if (!(c > 0) || !(p > 0) || c <= 3 * p) return null;
  const r = c / p;
  const nume = String(denumire || "");
  const bun = (n) => n > 1 && c / n <= 0.98 * p && c / n >= 0.05 * p;
  const candidati = [];
  let m;
  if ((m = nume.match(/^\s*(\d{1,5})\s*x\b/i))) candidati.push([Number(m[1]), `denumirea începe cu „${m[1]}x”`]);
  if (/^k(g|ilogram)/i.test(String(um || "")) && (m = nume.match(/(\d{1,4}(?:[.,]\d{1,3})?)\s*kg\b/i))) candidati.push([Number(m[1].replace(",", ".")), `rola are ${m[1]} kg, iar produsul se vinde la kg`]);
  if ((m = nume.match(/(\d{1,6})\s*(?:buc|bucati|bucăți|role|pungi|saci|plicuri)\s*\/\s*\w+/i))) candidati.push([Number(m[1]), `denumirea spune „${m[0].trim()}”`]);
  for (const [n, de] of candidati) if (bun(n)) return { n, de, cost: c / n, marja: ((p - c / n) / p) * 100, sigur: true };
  const putere = Math.pow(10, Math.max(1, Math.round(Math.log10(r / 0.7))));
  for (const n of [putere, putere * 10, putere / 10]) if (n >= 10 && bun(n)) return { n, de: `costul e de ${Math.round(r).toLocaleString("ro-RO")} ori prețul`, cost: c / n, marja: ((p - c / n) / p) * 100, sigur: false };
  return { n: null, de: `costul e de ${r.toLocaleString("ro-RO", { maximumFractionDigits: 1 })} ori prețul`, cost: null, marja: null, sigur: false };
}

// Împarte toate cantitățile rețetei la n. Întoarce { ok, randuri } sau { eroare }.
async function imparte(db, produsId, n, user) {
  const N = Number(String(n == null ? "" : n).replace(/\s/g, "").replace(",", "."));
  if (!(N > 1) || N > 1000000) return { eroare: "Scrie pe câte bucăți (sau kg) e scrisă rețeta: un număr mai mare ca 1." };
  const comp = await db.prepare("SELECT id, componenta_id, cantitate FROM retete_componente WHERE produs_id = ?").all(Number(produsId));
  if (!comp.length) return { eroare: "Produsul n-are rețetă." };
  await db.prepare("UPDATE retete_componente SET cantitate = cantitate / ? WHERE produs_id = ?").run(N, Number(produsId));
  const la = new Date().toISOString().slice(0, 19).replace("T", " ");
  await db
    .prepare("INSERT INTO retete_istoric (produs_id, componenta_id, componenta_nume, fel, cantitate_veche, cantitate_noua, sursa, nota, utilizator_id, utilizator_nume, la) VALUES (?, NULL, ?, 'modificat', ?, ?, 'om', ?, ?, ?, ?)")
    .run(Number(produsId), "toată rețeta", N, 1, `rețeta era scrisă pe ${N.toLocaleString("ro-RO")}; toate cantitățile împărțite la ${N.toLocaleString("ro-RO")}`, (user && Number(user.id)) || null, (user && user.nume) || null, la)
    .catch((e) => console.error("[reteta-lot] istoricul:", e.message));
  console.log(`[reteta-lot] rețeta produsului #${produsId} împărțită la ${N} de ${(user && user.nume) || "?"}`);
  return { ok: true, n: N, randuri: comp.length };
}

module.exports = { propune, imparte };
