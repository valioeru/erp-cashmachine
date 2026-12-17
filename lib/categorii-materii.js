"use strict";
// CATEGORIILE MATERIILOR PRIME, propuse de ERP și validate de om.
//
// CE A CERUT VALI, 17.12.2026 (după ce genericul din rețete a trecut pe
// categoria produsului): „Putem să facem și noi categorisirea materiilor prime
// într-o pagină de configurare… nu, le sugerezi tu și noi modificăm / validăm."
//
// DE CE. În rețetă se alege o categorie în loc de un produs, iar depozitul dă
// FIFO orice produs din ea (lib/materie-generica.js). Categoriile de azi din
// nomenclator sunt însă prea largi („diverse", „Produse polietilena"): materiile
// care se pot înlocui între ele trebuie să aibă o categorie a lor.
//
// CE FACE. Pentru fiecare materie primă, ERP-ul propune o categorie citită din
// denumire: felul (granulă, regranulat, masterbatch, folie), polimerul (LDPE,
// LLDPE, HDPE, PP…) și, dacă scrie, MFI-ul sau culoarea. Omul o lasă, o schimbă
// sau o șterge și o validează; abia atunci se scrie pe produs
// (`produse.categorie`, cu jurnal, prin lib/stoc-categorii.js). Nimic nu se
// schimbă singur.
//
// CARE SUNT „MATERII PRIME". Produsele active cu gestiunea sau categoria simplă
// „materie primă" și cele care stau pe paleți din categoria „materie primă".
const db = { prepare: (...a) => require("./db").prepare(...a) };

const fara = (t) => String(t == null ? "" : t).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const curat = (t) => String(t == null ? "" : t).replace(/\s+/g, " ").trim();

// Polimerii, de la cel mai specific la cel mai general (LLDPE înaintea lui LDPE, PE la urmă).
const POLIMERI = [
  ["mLLDPE", /\bM[- ]?LLDPE\b|METALOCEN/],
  ["LLDPE", /\bLLDPE\b/],
  ["LDPE", /\bLDPE\b/],
  ["HDPE", /\bHDPE\b/],
  ["MDPE", /\bMDPE\b/],
  ["EVA", /\bEVA\b/],
  ["BOPP", /\bBOPP\b/],
  ["PP", /\bPP\b|POLIPROPILEN/],
  ["PET", /\bPET\b/],
  ["PVC", /\bPVC\b/],
  ["PE", /\bPE\b|POLIETILEN/],
];
const CULORI = [["alb", /\bALB[AE]?\b|\bWHITE\b/], ["negru", /\bNEGR[UA]\b|\bBLACK\b/], ["natur", /\bNATUR(AL)?\b|TRANSPARENT/], ["color", /\bCOLOR\b|COLORAT/]];

// Categoria propusă pentru o denumire, sau "" când denumirea nu spune destul.
function propune(denumire) {
  const t = fara(denumire).toUpperCase().replace(/[_/,;()]+/g, " ");
  if (!curat(t)) return "";
  const polimer = (POLIMERI.find(([, re]) => re.test(t)) || [""])[0];
  const culoare = (CULORI.find(([, re]) => re.test(t)) || [""])[0];
  const mfi = (t.match(/\bMFI\s*[:=]?\s*(\d+(?:[.,]\d+)?)/) || [])[1];
  const regranulat = /REGRAN|RECICLAT|MACINAT|\bDESEU\b|\bSCRAP\b/.test(t);
  const masterbatch = /MASTERBATCH|MASTER BATCH|\bMB\b|COLORANT|\bADITIV\b/.test(t);
  const folie = /FOLIE|\bFILM\b/.test(t);
  const granula = /GRANUL/.test(t);
  if (masterbatch) return curat(`Masterbatch ${culoare === "natur" ? "" : culoare}`);
  if (regranulat) return curat(`Regranulat ${polimer} ${culoare}`);
  if (folie) return polimer ? curat(`Folie ${polimer}`) : "";
  if (polimer) return curat(`Granulă ${polimer}${mfi ? " MFI " + mfi.replace(".", ",") : ""} ${culoare === "natur" ? "" : culoare}`);
  return granula ? "Granulă" : "";
}

// Materiile prime, cu categoria de acum, propunerea și stocul.
async function lista() {
  const r = await db
    .prepare(
      `SELECT p.id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod, p.unitate_masura, TRIM(COALESCE(p.categorie, '')) AS categorie,
              p.categorie_materie_validata_la AS validata_la, p.categorie_materie_validata_de AS validata_de,
              COALESCE((SELECT SUM(pl.cantitate) FROM ct_palet_linii pl JOIN ct_paleti x ON x.id = pl.palet_id
                         WHERE pl.produs_id = p.id AND x.data_iesire IS NULL AND pl.cantitate > 0), 0) AS stoc,
              (SELECT COUNT(*) FROM retete_componente rc WHERE rc.componenta_id = p.id) AS retete
         FROM produse p
        WHERE COALESCE(p.activ, 1) = 1 AND p.fuzionat_in IS NULL AND COALESCE(p.e_generic, 0) = 0
          AND (LOWER(COALESCE(p.gestiune, '')) LIKE 'materi%prim%' OR LOWER(COALESCE(p.categorie_depozit, '')) LIKE 'materi%prim%'
               OR EXISTS (SELECT 1 FROM ct_paleti x WHERE x.produs_id = p.id AND LOWER(COALESCE(x.categorie, '')) LIKE 'materi%prim%'))
        ORDER BY p.denumire, p.id LIMIT 3000`
    )
    .all()
    .catch((e) => { console.error("[categorii-materii] lista:", e.message); return []; });
  return r.map((p) => {
    const propusa = propune(p.denumire);
    const validata = Boolean(p.validata_la);
    return {
      id: Number(p.id), denumire: p.denumire, cod: p.cod || "", um: p.unitate_masura || "", categorie: p.categorie || "", propusa,
      // Ce stă în căsuță: categoria validată (și cea redeschisă cu „Schimbă") rămâne; altfel propunerea, iar fără propunere categoria de acum.
      deScris: (validata || p.validata_de ? p.categorie : propusa || p.categorie) || "",
      validata, validata_la: p.validata_la || "", validata_de: p.validata_de || "", stoc: Number(p.stoc) || 0, retete: Number(p.retete) || 0,
    };
  });
}

// Categoriile materiilor prime, cu câte produse au și dacă se pot pune într-o rețetă.
function rezumat(materii) {
  const MG = require("./materie-generica");
  const h = new Map();
  for (const m of materii) {
    if (!m.validata || !m.categorie) continue;
    const k = m.categorie.toLowerCase();
    const g = h.get(k) || { categorie: m.categorie, produse: [], stoc: 0 };
    g.produse.push(m); g.stoc += m.stoc;
    h.set(k, g);
  }
  return [...h.values()].map((g) => {
    const v = MG.verificaCategoria(g.categorie, g.produse.map((p) => ({ id: p.id, denumire: p.denumire, unitate_masura: p.um })), 0);
    return { categorie: g.categorie, n: g.produse.length, stoc: g.stoc, um: g.produse[0].um, bun: Boolean(v.ok), motiv: v.ok ? "" : v.eroare };
  }).sort((a, b) => a.categorie.localeCompare(b.categorie, "ro"));
}

// Validarea: `randuri` = [{ id, categorie }] bifate de om. Scrie categoria (cu jurnal) și semnul de validare.
async function valideaza(randuri, user) {
  const SC = require("./stoc-categorii");
  const acum = new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).slice(0, 16);
  let scrise = 0, schimbate = 0;
  for (const r of randuri || []) {
    const id = Number(r.id);
    const cat = SC.curataCategorie(r.categorie);
    if (!id || !cat) continue;
    const p = await db.prepare("SELECT id, categorie FROM produse WHERE id = ? AND COALESCE(activ, 1) = 1 AND fuzionat_in IS NULL").get(id);
    if (!p) continue;
    if (SC.curataCategorie(p.categorie) !== cat) {
      const s = await SC.seteaza(id, { categorie: cat }, user).catch((e) => ({ eroare: e.message }));
      if (s && s.eroare) { console.error(`[categorii-materii] produsul #${id}:`, s.eroare); continue; }
      schimbate++;
    }
    await db.prepare("UPDATE produse SET categorie_materie_validata_la = ?, categorie_materie_validata_de = ? WHERE id = ?").run(acum, (user && user.nume) || null, id);
    scrise++;
  }
  return { scrise, schimbate };
}

// Scoate validarea (categoria rămâne): produsul se întoarce la „de validat".
async function devalideaza(id) {
  // `validata_de` rămâne: semn că materia a mai fost validată, deci în căsuță stă categoria ei, nu propunerea.
  await db.prepare("UPDATE produse SET categorie_materie_validata_la = NULL WHERE id = ?").run(Number(id) || 0);
}

module.exports = { propune, lista, rezumat, valideaza, devalideaza };
