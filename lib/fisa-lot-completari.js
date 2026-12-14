"use strict";
// FIȘA DE LOT SE COMPLETEAZĂ SINGURĂ (Vali, 14.12.2026): „Să populezi automat
// câmpurile la generare fișă de lot cu ce a fost selectat."
//
// Fișa avea rubrici pe care ERP-ul le știa deja, dar le lăsa goale: lotul
// materiei prime, documentul cu care a intrat, furnizorul, destinatarul,
// ambalarea. Omul le copia de mână de pe ecran pe hârtie — sau nu le copia.
//
// Aici se adună doar ce e ALES sau ÎNREGISTRAT pe comandă. Nimic inventat:
//   • lotul materiei — întâi ce a ieșit deja din depozit pe comanda asta de
//     producție (ct_iesiri.comanda_productie_id); dacă n-a ieșit nimic încă,
//     paleții cei mai vechi de pe stoc din materia aleasă (FIFO), cât acoperă
//     cantitatea scrisă pe comandă, marcați „FIFO" ca să se vadă că e propunere;
//   • documentul de intrare — recepția paleților respectivi;
//   • furnizorul — al acelorași paleți, doar dacă pe comandă nu e ales altul;
//   • destinatarul — clientul comenzii;
//   • ambalarea — ce s-a scris la „Ambalare pe paleți" pentru comandă.
// Coloana „Actual" rămâne goală: acolo scrie omul ce a găsit la post.
const db = require("./db");

const nr = (v) => Number(v) || 0;
const MAX_LOTURI = 4;

// „120", „120 kg", „1.200,5" → număr; „70%" sau text → 0 (nu știm cât).
function cantitateNumar(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s || /%/.test(s)) return 0;
  const m = s.match(/^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?/);
  if (!m) return 0;
  return Number(m[1].replace(/\./g, "") + (m[2] ? "." + m[2] : "")) || 0;
}

const SQL_PALET = `SELECT p.id, p.cod, COALESCE(NULLIF(TRIM(pl.lot), ''), NULLIF(TRIM(p.lot), '')) AS lot, p.data_intrare,
                          pl.cantitate, pl.um, pl.produs_id,
                          COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), ''), fr.nume) AS furnizor,
                          r.numar AS receptie_numar, NULLIF(TRIM(r.document_extern), '') AS document_extern
                     FROM ct_palet_linii pl
                     JOIN ct_paleti p ON p.id = pl.palet_id
                     LEFT JOIN parteneri f ON f.id = p.furnizor_id
                     LEFT JOIN receptii r ON r.id = p.receptie_id
                     LEFT JOIN parteneri fr ON fr.id = r.partener_id`;

// Paleții din care se ia materia: { paleti: [...], sursa: "iesit" | "fifo" | "" }.
async function paletiiMateriei(cp, materii) {
  const ids = [...new Set((materii || []).map((m) => nr(m.produs_id)).filter(Boolean))];
  if (!ids.length) return { paleti: [], sursa: "" };
  const semne = ids.map(() => "?").join(",");

  const iesiti = await db
    .prepare(
      `${SQL_PALET}
        WHERE pl.produs_id IN (${semne})
          AND p.id IN (SELECT i.palet_id FROM ct_iesiri i WHERE i.comanda_productie_id = ? AND i.intoarsa_la IS NULL)
        ORDER BY p.data_intrare, p.id`
    )
    .all(...ids, nr(cp.id))
    .catch(() => []);
  if (iesiti.length) return { paleti: iesiti, sursa: "iesit" };

  const out = [];
  for (const m of materii || []) {
    const pid = nr(m.produs_id);
    if (!pid) continue;
    const peStoc = await db
      .prepare(
        `${SQL_PALET}
          WHERE pl.produs_id = ? AND p.data_iesire IS NULL AND pl.cantitate > 0 AND COALESCE(p.neconform, 0) = 0
          ORDER BY p.data_intrare, p.id
          LIMIT 40`
      )
      .all(pid)
      .catch(() => []);
    // Cât acoperă cantitatea scrisă; fără cantitate, doar cel mai vechi palet.
    const tinta = cantitateNumar(m.cantitate);
    let adunat = 0;
    for (const p of peStoc) {
      out.push(p);
      adunat += nr(p.cantitate);
      if (!tinta || adunat >= tinta) break;
    }
  }
  return { paleti: out, sursa: out.length ? "fifo" : "" };
}

const unice = (lista) => [...new Set(lista.map((x) => String(x || "").trim()).filter(Boolean))];
const scurt = (lista) => (lista.length > MAX_LOTURI ? lista.slice(0, MAX_LOTURI).join(", ") + ` +${lista.length - MAX_LOTURI}` : lista.join(", "));

// Ambalarea scrisă pentru comandă (lib/ambalare-paleti.js), cea mai nouă.
async function ambalarea(cp) {
  const r = await db
    .prepare(
      `SELECT buc_pe_cutie, cutii_pe_palet, cutii_total, paleti FROM ambalari_paleti
        WHERE comanda_productie_id = ? OR (? > 0 AND comanda_id = ?)
        ORDER BY (comanda_productie_id = ?) DESC, id DESC LIMIT 1`
    )
    .get(nr(cp.id), nr(cp.comanda_id), nr(cp.comanda_id), nr(cp.id))
    .catch(() => null);
  return r || null;
}

// Întoarce { completari: [{ denumire, valoare, unitate }], furnizor, sursa }.
// `completari` au numele rubricilor de pe fișă (lib/fisa-lot.js) și intră doar
// în coloana „Specified" a operațiilor.
async function completari(cp, materii) {
  const out = [];
  if (!cp) return { completari: out, furnizor: "", sursa: "" };
  const { paleti, sursa } = await paletiiMateriei(cp, materii);

  const loturi = unice(paleti.map((p) => p.lot || p.cod));
  if (loturi.length) out.push({ denumire: "Supplier material lot", valoare: scurt(loturi) + (sursa === "fifo" ? " (FIFO)" : ""), unitate: "" });

  const documente = unice(paleti.map((p) => p.document_extern || p.receptie_numar));
  if (documente.length) out.push({ denumire: "Delivery note / invoice", valoare: scurt(documente), unitate: "" });

  const client = String(cp.partener_nume || cp.client_text || "").trim();
  if (client) out.push({ denumire: "Consignee", valoare: client, unitate: "" });

  const amb = await ambalarea(cp);
  if (amb) {
    if (nr(amb.buc_pe_cutie) > 0) out.push({ denumire: "Pcs / box", valoare: String(nr(amb.buc_pe_cutie)), unitate: "" });
    if (nr(amb.cutii_total) > 0) out.push({ denumire: "No. of parcels", valoare: String(nr(amb.cutii_total)), unitate: "" });
  }

  const furnizori = unice(paleti.map((p) => p.furnizor));
  return { completari: out, furnizor: furnizori.length === 1 ? furnizori[0] : "", sursa };
}

module.exports = { completari, paletiiMateriei, cantitateNumar };
