"use strict";
// COSTUL PE LOTURI (Vali, 10.12.2026): „Pentru intrări, ieșiri etc. în producție
// sau livrări de materii prime folosește FIFO și ia prețurile de acolo. Și
// calculează, legat de asta, prețul rezultat și ține minte ce lot ai folosit la
// ce comandă. Urmărește prețul astfel calculat pentru lotul rezultat, per
// comandă."
//
// Lotul = paletul de intrare, cu prețul lui (lib/loturi.js). Ieșirile din
// depozit (ct_iesiri) țin paletul și cât a plecat; depozitul scoate FIFO, cei
// mai vechi paleți întâi, deci costul unei ieșiri e cantitatea × prețul lotului
// din care a plecat.
//   • Comanda de PRODUCȚIE: costul materiei = suma ieșirilor legate de ea, minus
//     ce s-a întors în depozit ca neconform. Împărțit la cantitatea produsă dă
//     costul pe unitate al lotului rezultat, care se scrie pe comanda de
//     producție și pe paleții de produs finit intrați din ea (dacă n-au un preț
//     scris de om).
//   • Comanda de CLIENT: loturile livrate și costul lor real, din ieșirile pe
//     comandă; din ele, marja reală.
// Regia (manoperă, energie) nu intră: e costul materiei, pe loturi.
const db = require("./db");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
const rot = (v, z) => { const k = Math.pow(10, z == null ? 2 : z); return Math.round(nr(v) * k) / k; };
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const SURSA = "cost din loturi (FIFO)";

// Ieșirile după o condiție pe ct_iesiri (alias i), desfăcute pe loturi.
async function iesiriPeLoturi(unde, args) {
  const iesiri = await db
    .prepare(
      `SELECT i.id, i.data, i.partiala, i.cost, i.destinatie, i.comanda_id, i.comanda_productie_id, i.rest_inchis_la,
              p.id AS palet_id, p.cod AS palet, p.lot, p.cantitate AS palet_cantitate, p.um, p.pret_unitar, p.pret_sursa, p.data_intrare, p.produs_id,
              COALESCE(pr.denumire, NULLIF(p.produs_text, ''), 'marfă') AS denumire,
              COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), '')) AS furnizor
         FROM ct_iesiri i JOIN ct_paleti p ON p.id = i.palet_id
         LEFT JOIN produse pr ON pr.id = p.produs_id LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE i.intoarsa_la IS NULL AND ${unde}
        ORDER BY i.id`
    )
    .all(...args)
    .catch((e) => { console.error("[cost-loturi] ieșirile:", e.message); return []; });
  if (!iesiri.length) return [];
  const ids = iesiri.map((i) => Number(i.id));
  const semne = ids.map(() => "?").join(",");
  const linii = await db
    .prepare(
      `SELECT il.iesire_id, il.produs_id, il.cantitate, il.um, il.pret_unitar, COALESCE(pr.denumire, NULLIF(il.produs_text, ''), 'marfă') AS denumire, pl.lot
         FROM ct_iesiri_linii il LEFT JOIN produse pr ON pr.id = il.produs_id LEFT JOIN ct_palet_linii pl ON pl.id = il.palet_linie_id
        WHERE il.iesire_id IN (${semne}) ORDER BY il.id`
    )
    .all(...ids)
    .catch(() => []);
  // Ce s-a întors din ieșirile astea ca neconform (lib/neconform.js).
  const intoarse = await db
    .prepare(`SELECT neconform_din_iesire AS iesire_id, SUM(COALESCE(cantitate_intrare, cantitate)) AS cantitate FROM ct_paleti WHERE neconform_din_iesire IN (${semne}) GROUP BY neconform_din_iesire`)
    .all(...ids)
    .catch(() => []);
  const intors = new Map(intoarse.map((x) => [Number(x.iesire_id), nr(x.cantitate)]));
  const peIesire = new Map();
  for (const l of linii) (peIesire.get(Number(l.iesire_id)) || peIesire.set(Number(l.iesire_id), []).get(Number(l.iesire_id))).push(l);
  const out = [];
  for (const i of iesiri) {
    const ll = peIesire.get(Number(i.id)) || [];
    const bucati = ll.length
      ? ll.map((l) => ({ produs_id: l.produs_id, denumire: l.denumire, cantitate: nr(l.cantitate), um: l.um || i.um, pret: nr(l.pret_unitar) > 0 ? nr(l.pret_unitar) : nr(i.pret_unitar) > 0 ? nr(i.pret_unitar) : null, lot: l.lot || i.lot }))
      : [{ produs_id: i.produs_id, denumire: i.denumire, cantitate: nr(i.palet_cantitate), um: i.um, pret: nr(i.pret_unitar) > 0 ? nr(i.pret_unitar) : null, lot: i.lot }];
    let deIntors = intors.get(Number(i.id)) || 0;
    for (const b of bucati) {
      const scazut = Math.min(b.cantitate, deIntors);
      deIntors -= scazut;
      const net = rot(b.cantitate - scazut, 3);
      out.push({
        iesire_id: Number(i.id), data: i.data, palet_id: Number(i.palet_id), palet: i.palet, lot: b.lot || "", furnizor: i.furnizor || "", data_intrare: i.data_intrare,
        produs_id: b.produs_id ? Number(b.produs_id) : null, denumire: b.denumire, um: b.um || "", cantitate: net, intors: rot(scazut, 3),
        pret: b.pret, cost: b.pret === null ? null : rot(net * b.pret, 2), comanda_id: i.comanda_id, comanda_productie_id: i.comanda_productie_id,
        rest_inchis: Boolean(i.rest_inchis_la),
      });
    }
  }
  return out;
}

const total = (loturi) => ({
  cost: rot(loturi.reduce((t, l) => t + nr(l.cost), 0), 2),
  faraPret: loturi.filter((l) => l.pret === null && l.cantitate > 0).length,
  loturi: loturi.length,
});

// ---- Comanda de producție ----------------------------------------------------
async function cantitateProdusa(cp) {
  // Ce a intrat în depozit din comanda asta (recepțiile din producție); altfel
  // ce s-a declarat la ultima etapă; altfel cantitatea comenzii.
  const rec = await db
    .prepare("SELECT COALESCE(SUM(rl.cantitate_primita), 0) AS q FROM receptii r JOIN receptii_linii rl ON rl.receptie_id = r.id WHERE r.comanda_productie_id = ? AND r.stare = 'finalizata' AND rl.stare = 'primita'")
    .get(cp.id)
    .catch(() => null);
  if (nr(rec && rec.q) > 0) return { cantitate: nr(rec.q), dinCe: "intrată în depozit" };
  const et = await db
    .prepare("SELECT pas_nr, SUM(COALESCE(cantitate_rezultata, 0)) AS q FROM productie_etape_lucru WHERE comanda_productie_id = ? AND inchis_la IS NOT NULL GROUP BY pas_nr ORDER BY pas_nr DESC LIMIT 1")
    .get(cp.id)
    .catch(() => null);
  if (nr(et && et.q) > 0) return { cantitate: nr(et.q), dinCe: "declarată la ultima etapă" };
  return { cantitate: nr(cp.cantitate), dinCe: "cantitatea comenzii" };
}

async function productie(cpId) {
  const cp = await db.prepare("SELECT id, numar, tip_produs, cantitate, um, produs_id, comanda_id, cost_loturi, cost_loturi_unitar, cost_loturi_la FROM comenzi_productie WHERE id = ?").get(Number(cpId) || 0).catch(() => null);
  if (!cp) return null;
  const loturi = await iesiriPeLoturi("i.comanda_productie_id = ?", [cp.id]);
  const t = total(loturi);
  const q = await cantitateProdusa(cp);
  // Deșeul recuperat, cu prețul lui, se scade (lib/deseu-lot.js).
  const deseu = await require("./deseu-lot").valoare(cp.id);
  const costNet = rot(Math.max(0, t.cost - deseu.total), 2);
  const unitar = costNet > 0 && q.cantitate > 0 ? rot(costNet / q.cantitate, 6) : null;
  return { cp, loturi, materie: t.cost, deseu, cost: costNet, faraPret: t.faraPret, cantitate: q.cantitate, dinCe: q.dinCe, unitar };
}

// Scrie costul pe comanda de producție și pe paleții de produs finit intrați
// din ea. Un preț scris de om pe palet nu se atinge.
async function scrieProductie(cpId) {
  const r = await productie(cpId);
  if (!r) return null;
  await db
    .prepare("UPDATE comenzi_productie SET cost_loturi = ?, cost_loturi_unitar = ?, cost_loturi_cantitate = ?, cost_loturi_la = ? WHERE id = ?")
    .run(r.loturi.length ? r.cost : null, r.unitar, r.loturi.length ? r.cantitate : null, acumRo(), r.cp.id)
    .catch((e) => console.error("[cost-loturi] comanda de producție:", e.message));
  let paleti = 0;
  if (r.unitar && !r.faraPret) {
    const lista = await db
      .prepare(
        `SELECT p.id FROM ct_paleti p JOIN receptii rc ON rc.id = p.receptie_id
          WHERE rc.comanda_productie_id = ?
            AND (p.pret_unitar IS NULL OR p.pret_unitar = 0 OR p.pret_sursa LIKE ?
                 -- prețul luat automat de pe fișa produsului e o estimare: costul real pe loturi îl înlocuiește
                 OR p.pret_sursa LIKE 'costul din rețetă%' OR p.pret_sursa LIKE 'costul de producție de pe produs%' OR p.pret_sursa LIKE 'preț de achiziție de pe produs%' OR p.pret_sursa LIKE 'estimat:%')`
      )
      .all(r.cp.id, SURSA + "%")
      .catch(() => []);
    const sursa = `${SURSA}, comanda ${r.cp.numar || "#" + r.cp.id}`;
    for (const p of lista) {
      await db.prepare("UPDATE ct_paleti SET pret_unitar = ?, pret_sursa = ? WHERE id = ?").run(r.unitar, sursa, p.id);
      await db.prepare("UPDATE ct_palet_linii SET pret_unitar = ?, pret_sursa = ? WHERE palet_id = ? AND (pret_unitar IS NULL OR pret_unitar = 0 OR pret_sursa LIKE ? OR pret_sursa LIKE 'costul din rețetă%' OR pret_sursa LIKE 'costul de producție de pe produs%' OR pret_sursa LIKE 'preț de achiziție de pe produs%' OR pret_sursa LIKE 'estimat:%')").run(r.unitar, sursa, p.id, SURSA + "%").catch(() => null);
      paleti++;
    }
  }
  return Object.assign(r, { paletiActualizati: paleti });
}

// ---- Comanda de client -------------------------------------------------------
async function comanda(comandaId) {
  const id = Number(comandaId) || 0;
  const loturi = await iesiriPeLoturi("i.comanda_id = ? AND i.destinatie = 'comanda'", [id]);
  const t = total(loturi);
  const v = await db
    .prepare("SELECT COALESCE(SUM(l.cantitate * l.pret_unitar), 0) AS comandat FROM comenzi_linii l WHERE l.comanda_id = ?")
    .get(id)
    .catch(() => null);
  // Vânzarea aferentă mărfii ieșite: cantitatea ieșită din fiecare produs × prețul liniei.
  const linii = await db.prepare("SELECT produs_id, cantitate, pret_unitar FROM comenzi_linii WHERE comanda_id = ?").all(id).catch(() => []);
  const pretPe = new Map();
  for (const l of linii) if (l.produs_id && !pretPe.has(Number(l.produs_id))) pretPe.set(Number(l.produs_id), nr(l.pret_unitar));
  let vanzare = 0, acoperite = 0;
  for (const l of loturi) {
    if (l.produs_id && pretPe.has(l.produs_id) && l.pret !== null) { vanzare += l.cantitate * pretPe.get(l.produs_id); acoperite++; }
  }
  const costAcoperit = rot(loturi.filter((l) => l.produs_id && pretPe.has(l.produs_id) && l.pret !== null).reduce((s, l) => s + nr(l.cost), 0), 2);
  const marja = vanzare > 0 && acoperite ? rot(((vanzare - costAcoperit) / vanzare) * 100, 1) : null;
  return { loturi, cost: t.cost, faraPret: t.faraPret, comandat: rot(v && v.comandat, 2), vanzare: rot(vanzare, 2), costAcoperit, marja };
}

// ---- Pe pagină ---------------------------------------------------------------
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (v, z) => (v === null || v === undefined ? "—" : nr(v).toLocaleString("ro-RO", { minimumFractionDigits: z == null ? 2 : 0, maximumFractionDigits: z == null ? 2 : z }));
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]}` : ""; };

function tabelLoturi(loturi, cuPret) {
  return `<div class="tabel-scroll"><table class="table" data-loturi><thead><tr><th>Lot</th><th>Palet</th><th>Marfă</th><th>Intrat</th><th>Scos</th><th>Cantitate</th>${cuPret === false ? "" : "<th>Preț lot</th><th>Cost</th>"}</tr></thead><tbody>${loturi
    .map(
      (l) => `<tr><td><strong>${esc(l.lot || "—")}</strong></td><td><a href="/stocuri/ct-park/palet/${l.palet_id}">${esc(l.palet || "#" + l.palet_id)}</a></td>
        <td style="white-space:normal">${esc(l.denumire)}${l.furnizor ? `<div class="mic" style="color:var(--text-muted)">${esc(l.furnizor)}</div>` : ""}</td>
        <td>${dataRo(l.data_intrare)}</td><td>${dataRo(l.data)}</td>
        <td>${num(l.cantitate, 3)} ${esc(l.um)}${l.intors ? `<div class="mic" style="color:var(--text-muted)">fără ${num(l.intors, 3)} întoarse neconforme</div>` : ""}</td>
        ${cuPret === false ? "" : `<td>${l.pret === null ? '<span class="badge galben">fără preț</span>' : num(l.pret, 4) + " lei"}</td><td>${l.cost === null ? "—" : "<b>" + num(l.cost) + "</b> lei"}</td>`}</tr>`
    )
    .join("")}</tbody></table></div>`;
}

// Blocul de pe pagina comenzii de producție.
// Prețurile le văd administratorul și financiarul; ceilalți văd loturile (trasabilitatea).
async function blocProductie(cpId, user) {
  try {
    const r = await scrieProductie(cpId);
    if (!r) return "";
    const um = esc(r.cp.um || "");
    const cuPret = Boolean(user && ["admin", "financiar"].includes(String(user.rol)));
    if (!cuPret) {
      return `<div class="detail-box" id="cost-loturi" data-cost-loturi style="margin-top:16px">
      <h3 style="margin:0 0 4px;font-size:16px">Loturile de materie folosite</h3>
      ${r.loturi.length ? tabelLoturi(r.loturi, false) : '<p class="mic" style="margin:0">Nicio ieșire din depozit nu e legată încă de comanda asta. La ieșirea cu destinația „Producție” se alege comanda de producție.</p>'}
    </div>`;
    }
    return `<div class="detail-box" id="cost-loturi" data-cost-loturi style="margin-top:16px">
      <h3 style="margin:0 0 4px;font-size:16px">Cost pe loturi (FIFO)</h3>
      ${
        r.loturi.length
          ? `<p style="margin:0 0 8px">Materie intrată: <strong>${num(r.materie)} lei</strong> din ${r.loturi.length} ${r.loturi.length === 1 ? "lot" : "loturi"}${r.deseu.total > 0 ? ` − deșeu recuperat <strong data-deseu-scazut>${num(r.deseu.total)} lei</strong> = <strong>${num(r.cost)} lei</strong>` : ""} · produs: <strong>${num(r.cantitate, 3)} ${um}</strong> <span class="mic" style="color:var(--text-muted)">(${esc(r.dinCe)})</span>
               · cost pe unitate al lotului rezultat: ${r.unitar === null ? "—" : `<strong data-cost-unitar>${num(r.unitar, 4)} lei/${um || "unitate"}</strong>`}
               ${r.faraPret ? ` <span class="badge galben">${r.faraPret} ${r.faraPret === 1 ? "lot fără preț" : "loturi fără preț"} — costul e incomplet</span>` : ""}
               ${r.paletiActualizati ? ` <span class="badge verde">scris pe ${r.paletiActualizati} ${r.paletiActualizati === 1 ? "palet" : "paleți"} de produs finit</span>` : ""}</p>
             ${tabelLoturi(r.loturi)}
             ${r.deseu.randuri.length ? `<p style="margin:10px 0 4px"><strong>Deșeu intrat în stoc ca lot</strong></p><table class="table" data-deseu-loturi><thead><tr><th>Etapa</th><th>Lot</th><th>Palet</th><th>Cantitate</th><th>Preț</th><th>Valoare</th></tr></thead><tbody>${r.deseu.randuri.map((d) => `<tr><td>${d.pas_nr}. ${esc(d.operatie || "")}</td><td><strong>${esc(d.lot || "")}</strong></td><td><a href="/stocuri/ct-park/palet/${d.palet_id}">${esc(d.palet || "#" + d.palet_id)}</a></td><td>${num(d.cantitate, 3)} ${esc(d.um)}</td><td>${num(d.pret, 4)} lei</td><td><b>${num(d.valoare)}</b> lei</td></tr>`).join("")}</tbody></table>` : ""}`
          : `<p class="mic" style="margin:0">Nicio ieșire din depozit nu e legată încă de comanda asta. La Depozit → Ieșire marfă, cu destinația „Producție”, se alege comanda de producție; de acolo se adună loturile și prețurile lor.</p>`
      }
      <p class="mic" style="margin:8px 0 0;color:var(--text-muted)">Costul materiei, pe loturile scoase din depozit (cele mai vechi întâi), fără regie. Se recalculează la fiecare deschidere a paginii.</p>
    </div>`;
  } catch (e) {
    console.error("[cost-loturi] blocul de producție:", e.message);
    return "";
  }
}

// Blocul de pe pagina comenzii de client (doar pentru cine vede costuri).
async function blocComanda(user, comandaId) {
  try {
    if (!user || !["admin", "financiar"].includes(String(user.rol))) return "";
    const r = await comanda(comandaId);
    if (!r.loturi.length) return "";
    return `<div class="detail-box" id="cost-loturi" data-cost-loturi-comanda style="margin-top:18px;max-width:1000px">
      <h3 style="margin:0 0 4px;font-size:16px">Loturi livrate și cost real</h3>
      <p style="margin:0 0 8px">Cost marfă ieșită: <strong>${num(r.cost)} lei</strong>${r.vanzare > 0 ? ` · vânzare aferentă: <strong>${num(r.vanzare)}</strong> · marjă reală pe ce a ieșit: <strong data-marja-reala>${r.marja === null ? "—" : String(r.marja).replace(".", ",") + "%"}</strong>` : ""}
        ${r.faraPret ? ` <span class="badge galben">${r.faraPret} ${r.faraPret === 1 ? "lot fără preț" : "loturi fără preț"}</span>` : ""}</p>
      ${tabelLoturi(r.loturi)}
      <p class="mic" style="margin:8px 0 0;color:var(--text-muted)">Din ieșirile din depozit pe comanda asta: fiecare cu lotul și prețul paletului din care a plecat. Prețurile comenzii sunt în moneda ei, fără TVA; se vede doar de administrator și financiar.</p>
    </div>`;
  } catch (e) {
    console.error("[cost-loturi] blocul comenzii:", e.message);
    return "";
  }
}

module.exports = { SURSA, iesiriPeLoturi, productie, scrieProductie, comanda, blocProductie, blocComanda, tabelLoturi };
