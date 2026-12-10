"use strict";
// MODIFICAREA RECEPȚIEI, CU ISTORIC (Vali, 10.12.2026): „Fă să se poată
// modifica recepția, evident cu salvare cine, ce și când a modificat."
//
// Recepția finalizată era bătută în cuie. Acum se pot schimba, cu motiv scris:
//   • antetul: documentul furnizorului (aviz/factură), data, observațiile;
//   • pe rând: prețul unitar, lotul, explicația și cantitatea primită.
// Fiecare schimbare se scrie în receptii_istoric: ce câmp, ce era, ce e acum,
// cine, când și de ce. Schimbările făcute înainte de finalizare (cantitate,
// lot, stare a mărfii) se scriu și ele.
// Ce urmează după o schimbare pe o recepție finalizată:
//   • prețul nou trece pe paleții făcuți din rând (și pe liniile lor), și pe
//     mișcarea de stoc a recepției;
//   • lotul nou trece pe paleții rândului care aveau lotul vechi sau niciunul;
//   • cantitatea se poate schimba doar cât rândul n-are paleți — după aceea
//     cantitatea o dau paleții (se corectează paletul). Mișcarea de stoc a
//     recepției urmează cantitatea nouă.
const db = require("./db");

const nr = (v) => { const n = Number(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const curat = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n || 300);
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const scris = (v) => (v === null || v === undefined || v === "" ? "" : typeof v === "number" ? String(Math.round(v * 1e6) / 1e6).replace(".", ",") : String(v));
const POATE = (u) => Boolean(u && ["admin", "depozit", "productie", "financiar", "achizitii"].includes(String(u.rol)));
const SURSA_PRET = "preț corectat pe recepție";

async function noteaza(receptieId, linieId, schimbari, user, motiv) {
  const cand = acumRo();
  let n = 0;
  for (const s of schimbari || []) {
    if (scris(s.vechi) === scris(s.nou)) continue;
    await db
      .prepare("INSERT INTO receptii_istoric (receptie_id, linie_id, ce, vechi, nou, motiv, cine, cine_id, cand) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(Number(receptieId), linieId ? Number(linieId) : null, s.ce, scris(s.vechi) || null, scris(s.nou) || null, curat(motiv, 300) || null, (user && user.nume) || null, (user && user.id) || null, cand);
    n++;
  }
  return n;
}

function istoric(receptieId) {
  return db
    .prepare(
      `SELECT h.*, COALESCE(p.denumire, l.produs_text) AS produs FROM receptii_istoric h
         LEFT JOIN receptii_linii l ON l.id = h.linie_id LEFT JOIN produse p ON p.id = l.produs_id
        WHERE h.receptie_id = ? ORDER BY h.id DESC LIMIT 300`
    )
    .all(Number(receptieId) || 0)
    .catch(() => []);
}

// Antetul recepției.
async function modificaAntet(receptieId, corp, user) {
  if (!POATE(user)) return { ok: false, eroare: "Recepția o modifică depozitul, achizițiile sau administratorul." };
  const r = await db.prepare("SELECT * FROM receptii WHERE id = ?").get(Number(receptieId) || 0).catch(() => null);
  if (!r) return { ok: false, eroare: "Recepția nu există." };
  if (r.stare === "anulata") return { ok: false, eroare: "Recepția e anulată." };
  const b = corp || {};
  const motiv = curat(b.motiv_modificare, 300);
  if (motiv.length < 3) return { ok: false, eroare: "Scrie de ce modifici recepția." };
  const doc = curat(b.document_extern, 200) || null;
  const data = /^\d{4}-\d{2}-\d{2}$/.test(String(b.data || "")) ? String(b.data) : r.data;
  const obs = curat(b.observatii, 500) || null;
  const schimbari = [
    { ce: "documentul furnizorului", vechi: r.document_extern, nou: doc },
    { ce: "data", vechi: r.data, nou: data },
    { ce: "observații", vechi: r.observatii, nou: obs },
  ];
  if (!schimbari.some((s) => scris(s.vechi) !== scris(s.nou))) return { ok: false, eroare: "Nu ai schimbat nimic." };
  await db.prepare("UPDATE receptii SET document_extern = ?, data = ?, observatii = ? WHERE id = ?").run(doc, data, obs, r.id);
  const n = await noteaza(r.id, null, schimbari, user, motiv);
  return { ok: true, schimbari: n };
}

// Un rând al unei recepții FINALIZATE.
async function modificaLinie(receptieId, linieId, corp, user) {
  if (!POATE(user)) return { ok: false, eroare: "Recepția o modifică depozitul, achizițiile sau administratorul." };
  const r = await db.prepare("SELECT * FROM receptii WHERE id = ?").get(Number(receptieId) || 0).catch(() => null);
  if (!r) return { ok: false, eroare: "Recepția nu există." };
  if (r.stare !== "finalizata") return { ok: false, eroare: "Rândurile unei recepții nefinalizate se schimbă direct în tabel." };
  const l = await db.prepare("SELECT * FROM receptii_linii WHERE id = ? AND receptie_id = ?").get(Number(linieId) || 0, r.id).catch(() => null);
  if (!l) return { ok: false, eroare: "Rândul nu există." };
  const b = corp || {};
  const motiv = curat(b.motiv_modificare, 300);
  if (motiv.length < 3) return { ok: false, eroare: "Scrie de ce modifici rândul." };

  const paleti = await db.prepare("SELECT id, lot, pret_unitar FROM ct_paleti WHERE receptie_linie_id = ?").all(l.id).catch(() => []);
  let pret = l.pret_unitar == null ? null : Number(l.pret_unitar);
  if (b.pret_unitar !== undefined) {
    const t = String(b.pret_unitar).trim();
    if (t === "") pret = null;
    else { pret = nr(t); if (Number.isNaN(pret) || pret < 0 || pret > 1e7) return { ok: false, eroare: "Prețul trebuie să fie un număr." }; }
  }
  let cantitate = l.cantitate_primita == null ? null : Number(l.cantitate_primita);
  if (b.cantitate_primita !== undefined && String(b.cantitate_primita).trim() !== "") {
    const c = nr(b.cantitate_primita);
    if (Number.isNaN(c) || c < 0 || c > 1e9) return { ok: false, eroare: "Cantitatea trebuie să fie un număr." };
    if (Math.abs(c - Number(cantitate || 0)) > 0.0005) {
      if (paleti.length) return { ok: false, eroare: "Rândul are deja paleți: cantitatea o dau ei. Corectează cantitatea pe palet (Depozit CT-Park → paletul → „Corectează”)." };
      cantitate = c;
    }
  }
  const lot = b.lot === undefined ? l.lot : curat(b.lot, 80) || null;
  const explic = b.motiv === undefined ? l.motiv : curat(b.motiv, 300) || null;
  const schimbari = [
    { ce: "cantitate primită", vechi: l.cantitate_primita == null ? null : Number(l.cantitate_primita), nou: cantitate },
    { ce: "preț unitar", vechi: l.pret_unitar == null ? null : Number(l.pret_unitar), nou: pret },
    { ce: "lot", vechi: l.lot, nou: lot },
    { ce: "explicație", vechi: l.motiv, nou: explic },
  ];
  const diferite = schimbari.filter((s) => scris(s.vechi) !== scris(s.nou));
  if (!diferite.length) return { ok: false, eroare: "Nu ai schimbat nimic." };

  await db.prepare("UPDATE receptii_linii SET cantitate_primita = ?, pret_unitar = ?, lot = ?, motiv = ?, pret_nota = CASE WHEN ? = 1 THEN NULL ELSE pret_nota END WHERE id = ?").run(cantitate, pret, lot, explic, diferite.some((s) => s.ce === "preț unitar") ? 1 : 0, l.id);
  const urmari = [];
  const doc = r.numar || "REC-" + r.id;
  if (diferite.some((s) => s.ce === "preț unitar")) {
    if (paleti.length) {
      await db.prepare("UPDATE ct_paleti SET pret_unitar = ?, pret_sursa = ? WHERE receptie_linie_id = ?").run(pret, `${SURSA_PRET} ${doc}`, l.id);
      await db.prepare("UPDATE ct_palet_linii SET pret_unitar = ?, pret_sursa = ? WHERE palet_id IN (SELECT id FROM ct_paleti WHERE receptie_linie_id = ?) AND (produs_id = ? OR ? IS NULL)").run(pret, `${SURSA_PRET} ${doc}`, l.id, l.produs_id || null, l.produs_id || null).catch(() => null);
      urmari.push(`prețul nou e pe ${paleti.length} ${paleti.length === 1 ? "palet" : "paleți"}`);
    }
    if (l.produs_id) await db.prepare("UPDATE miscari_stoc SET pret_unitar = ? WHERE document_ref = ? AND produs_id = ? AND tip = 'intrare'").run(pret, doc, l.produs_id).catch(() => null);
  }
  if (diferite.some((s) => s.ce === "lot") && paleti.length) {
    const x = await db.prepare("UPDATE ct_paleti SET lot = ? WHERE receptie_linie_id = ? AND (lot IS NULL OR TRIM(lot) = '' OR lot = ? OR lot LIKE 'L______-%')").run(lot, l.id, l.lot || "").catch(() => null);
    await db.prepare("UPDATE ct_palet_linii SET lot = ? WHERE palet_id IN (SELECT id FROM ct_paleti WHERE receptie_linie_id = ? AND lot IS NOT DISTINCT FROM ?)").run(lot, l.id, lot).catch(() => null);
    if (x && x.changes) urmari.push(`lotul nou e pe ${x.changes} ${x.changes === 1 ? "palet" : "paleți"}`);
    // Paletul rămas fără lot primește unul al lui (lib/loturi.js).
    if (!lot) for (const p of paleti) await require("./loturi").asigura(p.id);
  }
  if (diferite.some((s) => s.ce === "cantitate primită") && l.produs_id && (!l.conditie || l.conditie === "bun")) {
    const m = await db.prepare("SELECT id FROM miscari_stoc WHERE document_ref = ? AND produs_id = ? AND tip = 'intrare' ORDER BY id").all(doc, l.produs_id).catch(() => []);
    const f = String(r.destinatie_stoc || "") === "fulfillment" ? await db.prepare("SELECT id FROM ff_miscari WHERE referinta = ? AND produs_id = ? AND fel = 'retur' ORDER BY id").all(doc, l.produs_id).catch(() => []) : [];
    if (f.length === 1) { await db.prepare("UPDATE ff_miscari SET cantitate = ? WHERE id = ?").run(cantitate || 0, f[0].id); urmari.push("stocul de fulfillment urmează cantitatea nouă"); }
    else if (m.length === 1) { await db.prepare("UPDATE miscari_stoc SET cantitate = ? WHERE id = ?").run(cantitate || 0, m[0].id); urmari.push("mișcarea de stoc urmează cantitatea nouă"); }
    else if (m.length > 1 || f.length > 1) urmari.push("produsul apare pe mai multe rânduri ale recepției, deci mișcarea de stoc n-a fost atinsă — verific-o");
  }
  const n = await noteaza(r.id, l.id, schimbari, user, motiv);
  return { ok: true, schimbari: n, urmari };
}

// ---- Pe pagina recepției -------------------------------------------------------
const dataRo = (s) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/); return m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}` : String(s || ""); };

async function bloc(user, r, linii) {
  try {
    if (!r) return "";
    const ist = await istoric(r.id);
    const poate = POATE(user) && r.stare !== "anulata";
    const finalizata = r.stare === "finalizata";
    const cuPaleti = new Map();
    if (poate && finalizata && (linii || []).length) {
      const x = await db.prepare(`SELECT receptie_linie_id AS id, COUNT(*) AS n FROM ct_paleti WHERE receptie_linie_id IN (${linii.map(() => "?").join(",")}) GROUP BY receptie_linie_id`).all(...linii.map((l) => l.id)).catch(() => []);
      for (const p of x) cuPaleti.set(Number(p.id), Number(p.n));
    }
    const camp = (et, nume, val, extra) => `<label style="display:flex;flex-direction:column;gap:3px;font-size:13px">${et}<input name="${nume}" value="${esc(val == null ? "" : val)}" autocomplete="off" ${extra || 'style="width:130px"'}></label>`;
    const forme = poate
      ? `<details data-receptie-modifica style="margin:0 0 10px"><summary style="cursor:pointer;font-weight:600">Modifică recepția</summary>
          <form method="post" action="/depozit/receptie/${r.id}/modifica" class="detail-box" style="margin:8px 0;display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end">
            ${camp("Documentul furnizorului (aviz / factură)", "document_extern", r.document_extern, 'style="width:240px" maxlength="200"')}
            <label style="display:flex;flex-direction:column;gap:3px;font-size:13px">Data<input type="date" name="data" value="${esc(String(r.data || "").slice(0, 10))}"></label>
            ${camp("Observații", "observatii", r.observatii, 'style="width:280px" maxlength="500"')}
            ${camp("De ce modifici (obligatoriu)", "motiv_modificare", "", 'style="width:260px" required minlength="3" maxlength="300"')}
            <button class="btn small" type="submit">Salvează antetul</button>
          </form>
          ${
            finalizata
              ? (linii || [])
                  .map((l) => {
                    const np = cuPaleti.get(Number(l.id)) || 0;
                    return `<form method="post" action="/depozit/receptie/${r.id}/linie/${l.id}/modifica" class="detail-box" data-linie-modifica="${l.id}" style="margin:8px 0">
                      <strong>${esc(l.produs_denumire || l.produs_text || "—")}</strong>
                      <div style="display:flex;flex-wrap:wrap;gap:10px 14px;align-items:flex-end;margin-top:6px">
                        ${camp(`Cantitate primită (${esc(l.um || l.unitate_masura || "")})`, "cantitate_primita", l.cantitate_primita == null ? "" : scris(Number(l.cantitate_primita)), np ? 'style="width:130px" readonly title="Rândul are paleți: cantitatea se corectează pe palet"' : 'style="width:130px" inputmode="decimal"')}
                        ${camp("Preț unitar (lei)", "pret_unitar", l.pret_unitar == null ? "" : scris(Number(l.pret_unitar)), 'style="width:130px" inputmode="decimal"')}
                        ${camp("Lot", "lot", l.lot, 'style="width:150px" maxlength="80"')}
                        ${camp("Explicație pe rând", "motiv", l.motiv, 'style="width:220px" maxlength="300"')}
                        ${camp("De ce modifici (obligatoriu)", "motiv_modificare", "", 'style="width:240px" required minlength="3" maxlength="300"')}
                        <button class="btn small" type="submit">Salvează rândul</button>
                      </div>
                      ${np ? `<div class="mic" style="margin-top:4px;color:var(--text-muted)">Are ${np} ${np === 1 ? "palet" : "paleți"}: prețul și lotul noi trec și pe ei; cantitatea se corectează pe palet.</div>` : ""}
                    </form>`;
                  })
                  .join("")
              : '<p class="mic" style="margin:4px 0">Rândurile se schimbă direct în tabelul de mai sus, cât recepția nu e finalizată; schimbările se scriu în istoric.</p>'
          }
        </details>`
      : "";
    const tabel = ist.length
      ? `<details data-receptie-istoric${ist.length <= 12 ? " open" : ""}><summary style="cursor:pointer;font-weight:600">Istoric modificări (${ist.length})</summary>
          <div class="tabel-scroll"><table class="table" style="margin-top:6px"><thead><tr><th>Când</th><th>Cine</th><th>Unde</th><th>Ce</th><th>Era</th><th>Acum</th><th>De ce</th></tr></thead><tbody>${ist
            .map((h) => `<tr><td>${esc(dataRo(h.cand))}</td><td>${esc(h.cine || "—")}</td><td style="white-space:normal">${h.linie_id ? esc(h.produs || "rând #" + h.linie_id) : "antet"}</td><td>${esc(h.ce || "")}</td><td>${esc(h.vechi || "—")}</td><td><strong>${esc(h.nou || "—")}</strong></td><td style="white-space:normal">${esc(h.motiv || "")}</td></tr>`)
            .join("")}</tbody></table></div></details>`
      : "";
    if (!forme && !tabel) return "";
    return `<div id="modificari" style="margin-top:18px;max-width:1100px">${forme}${tabel}</div>`;
  } catch (e) {
    console.error("[receptie-modificari] blocul:", e.message);
    return "";
  }
}

module.exports = { POATE, noteaza, istoric, modificaAntet, modificaLinie, bloc };
