"use strict";
// Întrebarea de la facturare: total sau parțial, și ce alte comenzi ale
// aceluiași client intră pe aceeași factură.
//
// CE A CERUT VALI, 04.12.2026:
//   „Din facturare, când facturezi o comandă să te întrebe dacă vrei să
//    facturezi total sau parțial și alte comenzi ale aceluiași client
//    realizate deja."
//
// CE FACE. „Facturează" nu mai naște factura pe loc: deschide o pagină
// (`/comenzi/:id/facturare`) pe care stau
//   – comanda de facturat, cu fiecare produs și cât se poate factura din el
//     acum (ce a ieșit din depozit și nu e încă facturat). Cantitățile vin
//     completate cu tot ce se poate = factură TOTALĂ pe ce e gata; cine vrea
//     PARȚIAL micșorează cantitatea sau scrie 0 pe produsul pe care nu-l vrea;
//   – celelalte comenzi ale aceluiași client care au marfă ieșită din depozit
//     și nefacturată („realizate deja"), fiecare cu bifă. Cele bifate intră pe
//     ACEEAȘI factură, tot cu cantități care se pot micșora.
// Iese o singură factură ciornă, care așteaptă validarea ca oricare alta.
//
// REGULA RĂMÂNE: nu se facturează marfă nescoasă din depozit
// (lib/iesit-comanda.js). Pe pagină nu se poate scrie mai mult decât a ieșit.
//
// CE COMENZI SE POT ADUNA. Același client, același agent (comisionul e pe
// agentul facturii), același fel de factură (UPA sau nu), neanulate, cu ceva
// facturabil. Comanda în valută intră la cursul EI; fără curs, nu intră.
//
// CUM SE ȚINE MINTE. facturi.comanda_id = comanda din care s-a pornit;
// facturi_comenzi = toate comenzile de pe factură. Fiecare comandă își mărește
// `cantitate_livrata` cu ce i s-a facturat; cea facturată până la capăt
// primește factura_id, cea cu rest rămâne deschisă („facturat parțial").
const IC = require("./iesit-comanda");
const db = () => require("./db");

const EPS = IC.EPS;
const cant = (v) => Number(v).toLocaleString("ro-RO", { maximumFractionDigits: 3 });
const rot = (v) => Math.round(v * 1e6) / 1e6;
// „1.250,5", „1250.5", „12,5" → număr; gol sau prostie → null.
function numar(v) {
  if (v === null || v === undefined) return null;
  let s = String(v).trim().replace(/\s/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
const numeComanda = (c) => String((c && c.numar) || "").trim() || "#" + (c && c.id);

// Celelalte comenzi ale clientului care au ceva de facturat acum.
async function alteComenzi(comanda) {
  const r = await db().prepare(
    `SELECT c.* FROM comenzi c
      WHERE c.partener_id = ? AND c.id <> ? AND c.status NOT IN ('anulata', 'ciorna') AND c.factura_id IS NULL
        AND COALESCE(c.mostre, 0) = 0
        AND COALESCE(c.agent_id, 0) = ? AND COALESCE(c.upa, 0) = ?
        AND EXISTS (SELECT 1 FROM comenzi_linii cl WHERE cl.comanda_id = c.id AND COALESCE(cl.cantitate_livrata, 0) < cl.cantitate - 0.0001)
      ORDER BY c.id LIMIT 60`
  ).all(comanda.partener_id, comanda.id, Number(comanda.agent_id) || 0, Number(comanda.upa) === 1 ? 1 : 0);
  const out = [];
  for (const c of r) {
    const s = await IC.stare(c.id).catch(() => null);
    if (s && s.cevaFacturabil) out.push({ comanda: c, stare: s });
  }
  return out;
}

// Ce a ales omul, fără bază de date.
//   grupuri — [{ comanda, stare, principala }]
//   body    — c_<comandaId> = bifa comenzii (principala intră oricum),
//             q_<linieId>   = cantitatea; lipsă = tot ce se poate
// Întoarce [{ comanda, stare, linii: [{ id, produs_id, denumire, cantitate, pret_unitar }], cuRest }]
// doar pentru comenzile din care chiar se facturează ceva.
function alege(grupuri, body) {
  const b = body || {};
  const out = [];
  for (const g of grupuri || []) {
    if (!g.principala && !b["c_" + g.comanda.id]) continue;
    const linii = [];
    let rest = 0;
    for (const l of g.stare.linii) {
      let q = 0;
      // `maxim`: cât se poate scrie cel mult (lib/iesit-comanda.js). La marfa
      // de depozit e cât a ieșit; la cea fără aviz se propune 0, dar se poate scrie.
      const maxim = l.maxim === undefined ? l.facturabil : l.maxim;
      if (maxim > EPS) {
        const scris = numar(b["q_" + l.id]);
        q = scris === null ? l.facturabil : rot(Math.min(maxim, Math.max(0, scris)));
      }
      if (q > EPS) linii.push({ id: l.id, produs_id: l.produs_id, denumire: l.denumire, cantitate: q, pret_unitar: l.pret_unitar });
      rest += Math.max(0, l.comandat - l.facturat - q);
    }
    if (linii.length) out.push({ comanda: g.comanda, stare: g.stare, linii, cuRest: rest > EPS });
  }
  return out;
}

// Naște factura ciornă din ce s-a ales.
//   inLei(comanda) — { ok, nota, pret(p) }, cursul comenzii (modules/comenzi.js)
//   scadenta       — data scadenței, socotită pe comanda principală
//   paleti         — răspunsul la întrebarea despre paleți (lib/paleti-factura.js), trecut prin eroare()
async function emite({ principala, alese, user, inLei, scadenta, paleti }) {
  const d = db();
  const curs = new Map();
  for (const a of alese) {
    const x = inLei(a.comanda);
    if (!x.ok) return { ok: false, faraCurs: a.comanda, moneda: x.moneda };
    curs.set(a.comanda.id, x);
  }
  const partial = alese.some((a) => a.cuRest);
  const note = [];
  if (alese.length > 1) note.push("Comenzi: " + alese.map((a) => numeComanda(a.comanda)).join(", "));
  if (partial) note.push("facturare parțială — restul comenzii rămâne deschis");
  for (const x of new Set([...curs.values()].map((v) => v.nota).filter(Boolean))) note.push(x);
  const azi = new Date().toISOString().slice(0, 10);
  const info = await d.prepare(
    `INSERT INTO facturi (partener_id, comanda_id, directie, status, creata_de, agent_id, data_emiterii, observatii, data_scadenta, upa) VALUES (?, ?, 'vanzare', 'ciorna', ?, ?, ?, ?, ?, ${Number(principala.upa) === 1 ? 1 : 0}) RETURNING id`
  ).run(principala.partener_id, principala.id, user.id, principala.agent_id || user.id, azi, note.join(" · ") || null, scadenta || null);
  const facturaId = info.lastInsertRowid;
  for (const a of alese) {
    const x = curs.get(a.comanda.id);
    for (const l of a.linii) {
      const cota = await d.prepare("SELECT cota_tva FROM produse WHERE id = ?").get(l.produs_id);
      await d.prepare("INSERT INTO facturi_linii (factura_id, produs_id, denumire, cantitate, pret_unitar, cota_tva, comanda_linie_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(facturaId, l.produs_id, l.denumire, l.cantitate, x.pret(l.pret_unitar), cota ? cota.cota_tva : 21, l.id);
      await d.prepare("UPDATE comenzi_linii SET cantitate_livrata = COALESCE(cantitate_livrata, 0) + ? WHERE id = ?").run(l.cantitate, l.id);
    }
    await d.prepare("INSERT INTO facturi_comenzi (factura_id, comanda_id, status_inainte) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(facturaId, a.comanda.id, a.comanda.status || null);
    // Transportul refacturat clientului (lib/transport-comanda.js), o dată pe comandă.
    await require("./transport-comanda").adaugaPeFactura(facturaId, a.comanda);
    // Rezervările obișnuite se sting: marfa a plecat pe factură.
    await d.prepare("UPDATE rezervari_stoc SET stare = 'consumata' WHERE comanda_id = ? AND stare = 'activa'").run(a.comanda.id);
    // MARFA FACTURATĂ DAR NESCOASĂ DIN DEPOZIT (Vali, 23.12.2026) rămâne pe raft,
    // dar nu mai e a nimănui altcuiva: se pune rezervarea fermă „vândută"
    // (lib/vandut-rezervat.js). Se socotește din starea comenzii RECITITĂ acum,
    // după ce cantitate_livrata a crescut mai sus, deci iese exact facturat − ieșit.
    // Dacă tot ce s-a facturat ieșise deja, nu se rezervă nimic.
    try {
      const dupa = await IC.stare(a.comanda.id);
      if (dupa) await require("./vandut-rezervat").pune(a.comanda.id, dupa.linii, user);
    } catch (e) {
      // Rezervarea fermă nu are voie să pice factura; se vede la următoarea potrivire cu depozitul.
    }
    if (!a.cuRest) {
      await d.prepare("UPDATE comenzi SET factura_id = ? WHERE id = ?").run(facturaId, a.comanda.id);
      await d.prepare("UPDATE comenzi SET status = 'facturata' WHERE id = ? AND status NOT IN ('in_livrare', 'livrata', 'livrata_partial')").run(a.comanda.id);
    } else {
      await d.prepare("UPDATE comenzi SET decizie_agent = 'facturat_partial' WHERE id = ?").run(a.comanda.id);
    }
    await d.prepare("INSERT INTO interactiuni (partener_id, tip, subiect, descriere, utilizator_id) VALUES (?, 'comanda', ?, ?, ?)")
      .run(a.comanda.partener_id, `${a.cuRest ? "Facturare parțială" : "Factură ciornă"} din comanda ${numeComanda(a.comanda)}`,
        "Așteaptă validare pe modulul de facturare." + (a.cuRest ? " Restul comenzii rămâne deschis." : "") + (alese.length > 1 ? " Pe aceeași factură: " + alese.map((z) => numeComanda(z.comanda)).join(", ") + "." : ""), user.id);
  }
  // Paleții: răspunsul rămâne pe factură; cei facturați intră pe rânduri separate.
  let rezumatPaleti = "";
  if (paleti && paleti.mod) {
    const PF = require("./paleti-factura");
    const v = await PF.adaugaPeFactura(facturaId, principala, paleti, user);
    rezumatPaleti = paleti.mod === "facturam" ? ` · paleți facturați: ${v.toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} lei` : " · " + PF.MODURI[paleti.mod].toLowerCase();
  }
  return { ok: true, facturaId, partial, rezumat: rezumat(alese) + rezumatPaleti };
}

// Ce s-a pus pe factură, într-o frază, ca omul să vadă pe loc dacă a ieșit
// totală sau parțială (08.12.2026: o factură făcută pe tot, apoi „corectată"
// din butonul Înapoi al browserului, a plecat întreagă în SmartBill).
function rezumat(alese) {
  return alese.map((a) => {
    const t = a.linii.map((l) => {
      const s = a.stare.linii.find((x) => x.id === l.id) || {};
      const ramas = Math.max(0, rot((s.comandat || 0) - (s.facturat || 0) - l.cantitate));
      return `${cant(l.cantitate)} ${s.um || ""} ${l.denumire}`.replace(/\s+/g, " ").trim() + (ramas > EPS ? ` (din ${cant(s.comandat)}; rămân ${cant(ramas)})` : "");
    }).join("; ");
    return `${a.cuRest ? "PARȚIAL" : "TOT"} din comanda ${numeComanda(a.comanda)}: ${t}`;
  }).join(" · ");
}

// Desface o factură făcută din comenzi: ce a pus ea pe „facturat" se scade la
// loc, iar comenzile ei redevin facturabile. Se cheamă la ștergerea, refacerea
// sau anularea facturii. Până pe 08.12.2026 nu exista: ștergerea unei ciorne
// lăsa comanda „facturată", cu legătură către o factură care nu mai era.
// `pastreazaLegatura` (la anulare): factura anulată rămâne în istoric cu comanda
// ei scrisă pe ea; cine o șterge după aceea nu mai desface a doua oară.
async function desfa(facturaId, { pastreazaLegatura = false } = {}) {
  const d = db();
  const f = await d.prepare("SELECT * FROM facturi WHERE id = ?").get(Number(facturaId));
  if (!f) return { ok: false };
  const comenzi = await comenzileFacturii(f);
  if (!comenzi.length) return { ok: true, comenzi: [] };
  const linii = await d.prepare("SELECT * FROM facturi_linii WHERE factura_id = ? ORDER BY id").all(f.id);
  for (const l of linii) {
    // Pe ciorna modificată de mână, rândul ține minte cât din el vine din
    // comenzi (cantitate_comenzi; lib/facturare-perioada.js). Atât se dă înapoi.
    let ramas = l.cantitate_comenzi === null || l.cantitate_comenzi === undefined ? Number(l.cantitate) || 0 : Number(l.cantitate_comenzi) || 0;
    // Rândul știe din ce linie de comandă vine; cele vechi se potrivesc după produs.
    const tinte = Number(l.comanda_linie_id) > 0
      ? await d.prepare("SELECT id, cantitate_livrata FROM comenzi_linii WHERE id = ?").all(Number(l.comanda_linie_id))
      : await d.prepare(`SELECT id, cantitate_livrata FROM comenzi_linii WHERE produs_id = ? AND comanda_id IN (${comenzi.map(() => "?").join(",")}) AND COALESCE(cantitate_livrata, 0) > 0 ORDER BY id`).all(l.produs_id, ...comenzi);
    for (const t of tinte) {
      if (ramas <= EPS) break;
      const scad = Math.min(ramas, Number(t.cantitate_livrata) || 0);
      if (scad <= EPS) continue;
      await d.prepare("UPDATE comenzi_linii SET cantitate_livrata = GREATEST(0, COALESCE(cantitate_livrata, 0) - ?) WHERE id = ?").run(scad, t.id);
      ramas = rot(ramas - scad);
    }
  }
  for (const cid of comenzi) {
    const c = await d.prepare("SELECT id, status, factura_id, decizie_agent FROM comenzi WHERE id = ?").get(cid);
    if (!c) continue;
    const leg = await d.prepare("SELECT status_inainte FROM facturi_comenzi WHERE factura_id = ? AND comanda_id = ?").get(f.id, cid).catch(() => null);
    if (Number(c.factura_id) === Number(f.id)) await d.prepare("UPDATE comenzi SET factura_id = NULL WHERE id = ?").run(cid);
    // Transportul refacturat se poate pune din nou pe factura următoare.
    await d.prepare("UPDATE comenzi SET transport_factura_id = NULL WHERE id = ? AND transport_factura_id = ?").run(cid, f.id).catch(() => null);
    // Semnul „facturată" cade doar dacă nu i-a rămas comenzii altă factură validată.
    await d.prepare(
      `UPDATE comenzi SET facturata_la = NULL
        WHERE id = ? AND facturata_la IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM facturi x WHERE x.id <> ? AND COALESCE(x.activ, 1) = 1 AND x.directie = 'vanzare'
                             AND (x.comanda_id = comenzi.id OR EXISTS (SELECT 1 FROM facturi_comenzi fc WHERE fc.factura_id = x.id AND fc.comanda_id = comenzi.id))
                             AND (x.status IN ('emisa', 'platita', 'platita_partial') OR (x.status = 'ciorna' AND COALESCE(x.smartbill_numar, '') <> '')))`
    ).run(cid, f.id);
    if (String(c.status) === "facturata") {
      const inapoi = leg && leg.status_inainte && !["facturata", "anulata", "ciorna"].includes(leg.status_inainte) ? leg.status_inainte : "in_stoc_depozit";
      await d.prepare("UPDATE comenzi SET status = ? WHERE id = ?").run(inapoi, cid);
    }
    // „Facturat parțial" rămâne doar dacă mai e ceva facturat pe comandă.
    const mai = await d.prepare("SELECT COUNT(*) AS n FROM comenzi_linii WHERE comanda_id = ? AND COALESCE(cantitate_livrata, 0) > 0.0001").get(cid);
    if (c.decizie_agent === "facturat_partial" && !(Number(mai && mai.n) > 0)) await d.prepare("UPDATE comenzi SET decizie_agent = NULL WHERE id = ?").run(cid);
  }
  if (!pastreazaLegatura) {
    await require("./paleti-factura").uita(f.id);
    await d.prepare("DELETE FROM facturi_comenzi WHERE factura_id = ?").run(f.id);
    await d.prepare("UPDATE facturi SET comanda_id = NULL WHERE id = ?").run(f.id);
  }
  return { ok: true, comenzi };
}

// Comenzile unei facturi: cele din facturi_comenzi, plus comanda ei „de bază"
// (facturile de dinainte de 04.12.2026 au doar comanda_id).
async function comenzileFacturii(factura) {
  if (!factura) return [];
  const r = await db().prepare("SELECT comanda_id FROM facturi_comenzi WHERE factura_id = ?").all(factura.id).catch(() => []);
  const ids = new Set(r.map((x) => Number(x.comanda_id)));
  if (Number(factura.comanda_id) > 0) ids.add(Number(factura.comanda_id));
  return [...ids];
}

// Pagina cu întrebarea.
// faraIesire — ecranul deschis anume ca să se factureze marfa care n-a ieșit din
// depozit (Vali, 23.12.2026). Se spune limpede ce se întâmplă cu ea, pentru că
// prețul alegerii e că rămâne blocată ferm pe comanda asta (lib/vandut-rezervat.js).
function html({ esc, principala, grupuri, bani, paleti, faraIesire }) {
  const td = 'style="padding:3px 12px;text-align:right;white-space:nowrap"';
  const tabel = (g) => `<table style="border-collapse:collapse;margin:6px 0 4px">
      <tr style="color:var(--text-muted);font-size:13px"><td style="padding:3px 12px 3px 0">Produs</td><td ${td}>Comandat</td><td ${td}>Ieșit din depozit</td><td ${td}>Facturat</td><td ${td}>Se poate factura</td><td style="padding:3px 0 3px 12px">Facturez acum</td></tr>
      ${g.stare.linii.map((l) => `<tr${l.comandat - l.facturat <= EPS ? ' data-deja-facturat style="opacity:.55"' : ""}><td style="padding:3px 12px 3px 0">${esc(l.denumire)}${l.iesitCa ? `<div style="font-size:12px;color:var(--text-muted)" data-iesit-ca>a ieșit ca: ${esc(l.iesitCa)}</div>` : ""}</td>
        <td ${td}>${cant(l.comandat)} ${esc(l.um)}</td>
        <td ${td}>${l.cere ? cant(l.iesit) + (l.altaUnitate ? " *" : "") : l.avizat !== null && l.avizat !== undefined ? `${cant(l.avizat)} <span style="color:var(--text-muted);font-size:11px">pe aviz</span>` : "—"}</td>
        <td ${td}>${cant(l.facturat)}</td>
        <td ${td}>${cant(l.facturabil)}</td>
        <td style="padding:3px 0 3px 12px">${(l.maxim === undefined ? l.facturabil : l.maxim) > EPS
          ? `<input name="q_${Number(l.id)}" value="${esc(String(l.facturabil).replace(".", ","))}" inputmode="decimal" style="width:110px;text-align:right" data-cantitate>${l.facturabil <= EPS ? ` <span style="color:var(--danger,#b91c1c);font-size:12px" data-fara-aviz>n-a plecat pe niciun aviz — scrie cantitatea doar dacă o facturezi totuși</span>` : ""} <span style="color:var(--text-muted);font-size:12px">${bani ? esc(bani(l.pret_unitar, g.comanda)) + " / " + esc(l.um || "buc") : ""}</span>`
          : `<span style="color:var(--text-muted);font-size:12px">${l.comandat - l.facturat <= EPS ? "deja facturat — nu se mai facturează" : "n-a ieșit din depozit"}</span>`}</td></tr>`).join("")}
    </table>`;
  const p = grupuri.find((g) => g.principala);
  const alte = grupuri.filter((g) => !g.principala);
  const totP = p.stare.totFacturabil;
  return `<h1>Facturează comanda ${esc(numeComanda(principala))}</h1>
    <form method="post" action="/comenzi/${Number(principala.id)}/facturare" data-intrebare-facturare style="max-width:980px">
      ${faraIesire ? `<input type="hidden" name="fara_iesire" value="1">
      <div data-fara-iesire style="border:1px solid #efc9c4;background:#f8e5e3;color:var(--danger,#b91c1c);border-radius:8px;padding:10px 12px;margin-bottom:12px">
        <b>Facturezi marfă care n-a ieșit din depozit.</b>
        Cât o facturezi așa, rămâne pe raft dar <b>vândută</b>: nu mai intră în stocul liber al nimănui și se poate scoate doar pe comanda asta, când îi faci și avizul de livrare.
        Nu expiră și nu se eliberează din butonul obișnuit de depozit — se desface doar dacă stornezi factura sau anulezi comanda.
      </div>` : ""}
      <h2 style="margin-bottom:2px">Total sau parțial?</h2>
      <p style="color:var(--text-muted);font-size:13px;margin:0 0 4px">
        ${faraIesire
          ? "Lasă cantitățile cum sunt pentru factura <b>totală</b>; pentru <b>parțial</b>, micșorează cantitatea sau scrie 0 la produsul pe care nu-l facturezi acum. Coloana „Ieșit din depozit” arată cât a plecat până acum — restul rămâne vândut pe raft."
          : totP
          ? "Toată marfa comenzii a ieșit din depozit. Lasă cantitățile cum sunt pentru factura <b>totală</b>; pentru <b>parțial</b>, micșorează cantitatea sau scrie 0 la produsul pe care nu-l facturezi acum."
          : p.stare.deScos.length
            ? "Din comandă a ieșit din depozit doar o parte, deci acum se poate face doar factură <b>parțială</b>, pe ce a ieșit. Poți micșora și tu cantitățile. Restul rămâne pe comandă."
            : "A rămas de facturat doar marfa care n-a plecat pe niciun aviz. Scrie cantitatea la produsul pe care îl facturezi acum; ce lași pe 0 rămâne pe comandă."}
        ${p.stare.linii.some((l) => l.facturat > EPS) ? `<br><span data-partea-facturata>O parte din comandă e deja facturată: produsele scrise cu gri nu se mai facturează a doua oară, aici intră doar restul.</span>` : ""}
      </p>
      ${tabel(p)}
      ${alte.length
        ? `<h2 style="margin:18px 0 2px">Alte comenzi ale clientului, gata de facturat</h2>
           <p style="color:var(--text-muted);font-size:13px;margin:0 0 6px">Au marfă ieșită din depozit și nefacturată. Bifează-le pe cele care intră pe aceeași factură.</p>
           ${alte.map((g) => `<div style="border:1px solid var(--border,#e5e7eb);border-radius:8px;padding:8px 12px;margin-bottom:8px" data-alta-comanda="${Number(g.comanda.id)}">
               <label style="font-weight:600"><input type="checkbox" name="c_${Number(g.comanda.id)}" value="1"> Comanda ${esc(numeComanda(g.comanda))}</label>
               <span style="color:var(--text-muted);font-size:13px"> · ${esc(String(g.comanda.data || "").slice(0, 10))} · ${g.stare.totFacturabil ? "se poate factura toată" : "se poate factura parțial"} · <a href="/comenzi/${Number(g.comanda.id)}" target="_blank">deschide</a></span>
               ${tabel(g)}</div>`).join("")}`
        : `<p style="color:var(--text-muted);font-size:13px;margin-top:14px" data-fara-alte-comenzi>Clientul n-are alte comenzi cu marfă ieșită din depozit și nefacturată.</p>`}
      ${grupuri.some((g) => g.stare.linii.some((l) => l.altaUnitate)) ? `<p style="color:var(--text-muted);font-size:12px">* a ieșit în altă unitate decât cea de pe comandă; produsul e socotit ieșit întreg.</p>` : ""}
      ${paleti ? require("./paleti-factura").campuri({ esc, tip: paleti.tip, ales: paleti.ales }) : ""}
      <div class="toolbar" style="margin-top:12px;gap:8px">
        <button class="btn" type="submit" data-fa-factura>Fă factura ciornă</button>
        <a class="btn secondary" href="/comenzi/${Number(principala.id)}">Renunță</a>
      </div>
      <p style="color:var(--text-muted);font-size:12px">Iese o singură factură ciornă, care așteaptă validarea. ${faraIesire ? "Nu se poate factura mai mult decât s-a comandat; ce facturezi și n-a ieșit rămâne vândut și blocat pe comanda asta." : "Nu se poate factura mai mult decât a ieșit din depozit."}</p>
    </form>`;
}

module.exports = { alteComenzi, alege, emite, desfa, rezumat, comenzileFacturii, html, numar, numeComanda, EPS };
