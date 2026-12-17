"use strict";
// Furnizorul pe comandă, partea care citește și scrie în bază.
//
// Regula (Vali, 06.11.2026) și socoteala ei pură sunt în lib/furnizor-linie.js.
// Aici:
//   • ce furnizori are pe stoc un produs (paleții din CT-Park);
//   • verificarea liniilor unei comenzi la salvare;
//   • furnizorul ales în producție, când se alocă materialul, și drumul lui
//     mai departe: pe liniile comenzii clientului și pe paleții produși.
const db = require("./db");
const FL = require("./furnizor-linie");
const { esc } = require("./render");

const nr = (v) => Number(v) || 0;

// Cere produsul furnizor? Doar dacă familia lui are caracteristica „Furnizor"
// aleasă dintr-o listă (azi: Folie stretch) — cea mutată de pe produs pe
// linie. La restul produselor linia rămâne cum era: nu punem un câmp
// obligatoriu nou pe toate comenzile, iar unde furnizorul e scris ca text în
// produs (WBVFOL01) produsul îl spune deja.
// Aceeași condiție și pe pagina comenzii, deci scrisă o singură dată.
const conditieFurnizor = (a) =>
  `${a}.nume ILIKE '%furniz%' AND COALESCE(${a}.fel, 'lista') <> 'text' AND COALESCE(${a}.activ, 1) = 1`;

async function relevant(produsId) {
  const r = await db
    .prepare(
      `SELECT 1 AS x FROM produse p
         JOIN cod_caracteristici c ON c.familie_id = p.cod_familie_id
        WHERE p.id = ? AND ${conditieFurnizor("c")}
        LIMIT 1`
    )
    .get(nr(produsId))
    .catch(() => null);
  return Boolean(r);
}

// Stocul produsului în CT-Park, grupat pe furnizorul paletului. Doar paleții
// încă în depozit și doar liniile cu marfă.
async function stocPeFurnizori(produsId) {
  return db
    .prepare(
      `SELECT p.furnizor_id, f.nume AS furnizor_nume, p.furnizor_text,
              SUM(pl.cantitate) AS cantitate, MAX(pl.um) AS um, COUNT(DISTINCT p.id) AS paleti
         FROM ct_palet_linii pl
         JOIN ct_paleti p ON p.id = pl.palet_id
         LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE pl.produs_id = ? AND p.data_iesire IS NULL AND pl.cantitate > 0
        GROUP BY p.furnizor_id, f.nume, p.furnizor_text`
    )
    .all(nr(produsId))
    .catch(() => []);
}

// Tot ce trebuie formularului pentru linia unui produs.
async function pentruProdus(produsId) {
  const id = nr(produsId);
  const gol = { relevant: false, optiuni: [], nescris: null, cere: false, total: 0, mesaj: "" };
  if (!id || !(await relevant(id))) return gol;
  const s = FL.optiuniDinStoc(await stocPeFurnizori(id));
  return Object.assign({ relevant: true }, s, { mesaj: FL.mesaj(s) });
}

const listaNr = (n) => (n.length === 1 ? `linia ${n[0]}` : `liniile ${n.join(", ")}`);

// Verificarea furnizorilor de pe liniile unei comenzi, la salvare.
//
// `linii` = [{ produs_id, cantitate, alegere, existenta, vechi }], în ordinea
// rândurilor din formular (numărul liniei din mesaj = poziția + 1, ca la preț).
//   alegere   — ce a trimis formularul („p:12", „t:…", „n" sau gol);
//   existenta — produsul era deja pe comandă (la modificare): linia nu se
//               oprește pentru un furnizor pe care nu i l-a cerut nimeni la
//               plasare, iar ce avea scris rămâne;
//   vechi     — cheia furnizorului scris deja pe linie.
//
// Întoarce { eroare, deScris }, cu `deScris` aliniat cu `linii`:
//   null                — nu se scrie nimic despre furnizor;
//   { pastreaza: true } — rămâne ce era;
//   { furnizor_id, furnizor_text, nume } — furnizorul nou, ales din stoc.
async function verificaLinii(linii) {
  const cache = new Map();
  const info = async (id) => {
    if (!cache.has(id)) cache.set(id, await pentruProdus(id));
    return cache.get(id);
  };
  const lipsa = [];
  const dusa = [];
  const deScris = [];
  for (let i = 0; i < (linii || []).length; i++) {
    const l = linii[i] || {};
    const id = nr(l.produs_id);
    if (!id || !(nr(l.cantitate) > 0)) {
      deScris.push(null);
      continue;
    }
    const cheie = String(l.alegere == null ? "" : l.alegere).trim();
    const vechi = String(l.vechi == null ? "" : l.vechi).trim();
    // Neatins la modificare: rămâne exact ce era, chiar dacă între timp
    // paleții acelui furnizor au plecat din depozit.
    if (l.existenta && (!cheie || cheie === vechi)) {
      deScris.push({ pastreaza: true });
      continue;
    }
    const s = await info(id);
    if (!s.relevant) {
      deScris.push(null);
      continue;
    }
    if (!cheie) {
      if (s.cere) lipsa.push(i + 1);
      deScris.push(null);
      continue;
    }
    const o = s.optiuni.find((x) => x.cheie === cheie);
    const ales = o ? FL.citesteAlegerea(cheie) : null;
    if (!ales) {
      dusa.push(i + 1);
      deScris.push(null);
      continue;
    }
    deScris.push(Object.assign(ales, { nume: o.cheie === "n" ? FL.eticheta(ales) : o.nume }));
  }
  const parti = [];
  if (lipsa.length) {
    parti.push(
      `${lipsa.length === 1 ? "Produsul de pe" : "Produsele de pe"} ${listaNr(lipsa)} ${lipsa.length === 1 ? "e" : "sunt"} pe stoc: ` +
        "alege furnizorul, ca depozitul să știe ce paleți scoate."
    );
  }
  if (dusa.length) {
    parti.push(
      `Furnizorul ales pe ${listaNr(dusa)} nu mai are marfa asta pe stoc — poate a plecat între timp. Alege din nou din listă.`
    );
  }
  return { eroare: parti.join(" "), deScris };
}

// ---- Producția --------------------------------------------------------------

// Furnizorul scris de om la producție → partenerul din ERP, dacă se poate
// spune sigur care e. Întâi numele exact, apoi literele lui („S.C. WBV GMBH"
// = „WBV GmbH"), ca în codul produsului. Două potriviri = niciuna: rămâne
// scris ca text, nu ghicit.
async function rezolvaFurnizor(b) {
  const id = nr(b && b.furnizor_id);
  if (id) {
    const p = await db.prepare("SELECT id, nume FROM parteneri WHERE id = ?").get(id).catch(() => null);
    if (p) return { furnizor_id: Number(p.id), furnizor_text: null, nume: p.nume };
  }
  const text = String((b && b.furnizor) || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (!text) return { gol: true };
  const fz = await db
    .prepare("SELECT id, nume FROM parteneri WHERE tip IN ('furnizor','ambele') AND COALESCE(TRIM(nume), '') <> ''")
    .all()
    .catch(() => []);
  const exact = fz.filter((p) => String(p.nume).trim().toLowerCase() === text.toLowerCase());
  if (exact.length === 1) return { furnizor_id: Number(exact[0].id), furnizor_text: null, nume: exact[0].nume };
  const { litereText } = require("./cod-produs");
  const cheie = litereText(text);
  const dupaLitere = cheie ? fz.filter((p) => litereText(p.nume) === cheie) : [];
  if (exact.length === 0 && dupaLitere.length === 1) {
    return { furnizor_id: Number(dupaLitere[0].id), furnizor_text: null, nume: dupaLitere[0].nume };
  }
  return { furnizor_id: null, furnizor_text: text, nume: text };
}

// Produsele unei comenzi de producție: cel de pe rândul ei și cele de pe
// linii. După ele se găsesc liniile comenzii clientului.
async function produseleProductiei(cp) {
  const ids = new Set();
  if (nr(cp && cp.produs_id)) ids.add(nr(cp.produs_id));
  const linii = await db
    .prepare("SELECT produs_id FROM comenzi_productie_linii WHERE comanda_id = ? AND produs_id IS NOT NULL")
    .all(nr(cp && cp.id))
    .catch(() => []);
  for (const l of linii) if (nr(l.produs_id)) ids.add(nr(l.produs_id));
  return [...ids];
}

// Liniile comenzii clientului pe care le face producția asta.
async function liniileClientului(cp) {
  if (!nr(cp && cp.comanda_id)) return [];
  const ids = await produseleProductiei(cp);
  if (!ids.length) return [];
  return db
    .prepare(
      `SELECT cl.id, cl.produs_id, cl.furnizor_id, cl.furnizor_text, cl.furnizor_sursa, f.nume AS furnizor_nume,
              pr.denumire
         FROM comenzi_linii cl
         JOIN produse pr ON pr.id = cl.produs_id
         LEFT JOIN parteneri f ON f.id = cl.furnizor_id
        WHERE cl.comanda_id = ? AND cl.produs_id IN (${ids.map(() => "?").join(",")})
        ORDER BY cl.id`
    )
    .all(nr(cp.comanda_id), ...ids)
    .catch(() => []);
}

const areFurnizor = (l) => Boolean(nr(l && l.furnizor_id) || String((l && l.furnizor_text) || "").trim());

// Furnizorul ales în producție, cu drumul lui mai departe.
//
// Pe liniile clientului se scrie doar unde nu era ales nimic, sau unde îl
// pusese tot producția (o corectură ajunge și acolo). Furnizorul ales de
// agent din stoc nu se rescrie: e marfă de pe alți paleți.
async function seteazaLaProductie(cpId, ales, user) {
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { gasita: false };
  const fid = ales && !ales.gol ? ales.furnizor_id || null : null;
  const ftext = ales && !ales.gol ? ales.furnizor_text || null : null;
  const cine = (user && (user.nume || user.email)) || null;
  const cand = new Date().toISOString().slice(0, 16).replace("T", " ");
  await db
    .prepare(
      `UPDATE comenzi_productie SET furnizor_id = ?, furnizor_text = ?, furnizor_ales_la = ?, furnizor_ales_de = ? WHERE id = ?`
    )
    .run(fid, ftext, fid || ftext ? cand : null, fid || ftext ? cine : null, cp.id);

  const numeNou = ales && !ales.gol ? ales.nume || ftext || "" : "";
  let liniiAtinse = 0;
  for (const l of await liniileClientului(cp)) {
    const aiProductiei = String(l.furnizor_sursa || "") === "productie";
    if (areFurnizor(l) && !aiProductiei) continue;
    const vechi = areFurnizor(l) ? FL.eticheta(l, l.furnizor_nume) : "";
    if (vechi === numeNou && nr(l.furnizor_id) === nr(fid)) continue;
    await db
      .prepare("UPDATE comenzi_linii SET furnizor_id = ?, furnizor_text = ?, furnizor_sursa = ? WHERE id = ?")
      .run(fid, ftext, fid || ftext ? "productie" : null, l.id);
    liniiAtinse++;
    // În istoricul comenzii clientului, ca orice altă schimbare de pe ea.
    try {
      await db
        .prepare(
          `INSERT INTO comenzi_istoric (comanda_id, utilizator_id, utilizator_nume, ce, vechi, nou)
           VALUES (?,?,?,?,?,?)`
        )
        .run(
          cp.comanda_id,
          user ? user.id || null : null,
          cine || "",
          "Furnizor · " + (l.denumire || "produs #" + l.produs_id),
          vechi,
          numeNou ? `${numeNou} (din producția ${cp.numar || "#" + cp.id})` : ""
        );
    } catch (e) {
      console.error("[furnizor] istoricul comenzii:", e.message);
    }
  }
  return { gasita: true, liniiAtinse, comandaId: nr(cp.comanda_id) || null };
}

// Furnizorii de pe stocul materialelor din rețeta produselor comenzii de
// producție — ce poate aloca producția chiar acum, de aceea apar întâi.
//
// Și furnizorii de pe stocul materiei prime alese pe comandă (10.11.2026): la
// un produs fără rețetă, materia aleasă e singurul loc din care se știe ce
// material intră în el.
async function sugestiiProductie(cp) {
  const ids = await produseleProductiei(cp);
  // Toate materiile prime ale comenzii (07.12.2026: pot fi mai multe).
  const materii = (await materiileComenzii(cp)).map((m) => nr(m.produs_id)).filter(Boolean);
  if (!ids.length && !materii.length) return [];
  const r = await db
    .prepare(
      `SELECT p.furnizor_id, f.nume AS furnizor_nume, p.furnizor_text,
              SUM(pl.cantitate) AS cantitate, MAX(pl.um) AS um, COUNT(DISTINCT p.id) AS paleti
         FROM ct_palet_linii pl
         JOIN ct_paleti p ON p.id = pl.palet_id
         LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE (pl.produs_id IN (${materii.length ? materii.map(() => "?").join(",") : "0"})
               OR pl.produs_id IN (SELECT rc.componenta_id FROM retete_componente rc
                                    WHERE rc.produs_id IN (${ids.length ? ids.map(() => "?").join(",") : "0"})))
          AND p.data_iesire IS NULL AND pl.cantitate > 0
        GROUP BY p.furnizor_id, f.nume, p.furnizor_text`
    )
    .all(...materii, ...ids)
    .catch(() => []);
  return FL.optiuniDinStoc(r).optiuni.filter((o) => o.cheie !== "n");
}

// ---- Materia primă a comenzii de producție ----------------------------------
//
// CEREREA LUI VALI, 10.11.2026, cu poza comenzii de producție la caseta
// „Furnizorul materialului": „Și să poată alege și materia primă tot de aici."
//
// Materia primă se alege din aceeași casetă cu furnizorul ei: din ce e pe stoc
// în CT-Park (paleții din categoriile „materie primă" și „produse
// intermediare"), din orice alt produs din catalog sau, dacă nu e în catalog,
// scrisă ca text. Dacă materia aleasă e pe stoc de la un singur furnizor, iar
// comanda n-are încă furnizor, îl primește și pe el — de acolo ajunge pe linia
// clientului și pe paleții produși, ca orice furnizor ales în producție.
const CATEGORII_MATERIE = ["materie primă", "produse intermediare"];
const cantText = (v, um) => `${(Number(v) || 0).toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${um ? " " + um : ""}`;

// Ce materie primă e pe stoc în CT-Park, pe produs, cu furnizorii paleților.
async function materiiPeStoc() {
  return db
    .prepare(
      `SELECT pl.produs_id, pr.denumire, COALESCE(NULLIF(TRIM(pr.cod), ''), pr.cod_generat) AS cod,
              SUM(pl.cantitate) AS cantitate, MAX(pl.um) AS um, COUNT(DISTINCT p.id) AS paleti,
              string_agg(DISTINCT COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), '')), ', ') AS furnizori
         FROM ct_palet_linii pl
         JOIN ct_paleti p ON p.id = pl.palet_id
         JOIN produse pr ON pr.id = pl.produs_id
         LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE p.data_iesire IS NULL AND pl.cantitate > 0
          AND LOWER(COALESCE(p.categorie, '')) IN (${CATEGORII_MATERIE.map(() => "?").join(",")})
        GROUP BY pl.produs_id, pr.denumire, pr.cod, pr.cod_generat
        ORDER BY pr.denumire
        LIMIT 600`
    )
    .all(...CATEGORII_MATERIE)
    .catch(() => []);
}

// Stocul din CT-Park al unui produs anume, oricare i-ar fi categoria.
// Materia generică (lib/materie-generica.js) n-are stoc sub numele ei: stocul ei e al produselor care îi țin locul.
async function stoculMateriei(produsId) {
  const id = nr(produsId);
  const grup = ((await require("./materie-generica").desfa([id]).catch(() => new Map())).get(id) || [id]).map(Number).filter(Boolean);
  const r = await db
    .prepare(
      `SELECT COALESCE(SUM(pl.cantitate), 0) AS cantitate, MAX(pl.um) AS um, COUNT(DISTINCT p.id) AS paleti,
              string_agg(DISTINCT COALESCE(f.nume, NULLIF(TRIM(p.furnizor_text), '')), ', ') AS furnizori
         FROM ct_palet_linii pl
         JOIN ct_paleti p ON p.id = pl.palet_id
         LEFT JOIN parteneri f ON f.id = p.furnizor_id
        WHERE pl.produs_id IN (${grup.length ? grup.join(",") : "0"}) AND p.data_iesire IS NULL AND pl.cantitate > 0`
    )
    .get()
    .catch(() => null);
  return { cantitate: nr(r && r.cantitate), um: (r && r.um) || "", paleti: nr(r && r.paleti), furnizori: (r && r.furnizori) || "", generica: grup.length > 1 };
}

// Materialele din rețeta produselor comenzii care sunt acum pe stoc — apar
// întâi, ca butoane: de cele mai multe ori materia primă e una din ele.
async function materiiDinReteta(cp) {
  const ids = await produseleProductiei(cp);
  if (!ids.length) return [];
  return db
    .prepare(
      `SELECT pl.produs_id, pr.denumire, SUM(pl.cantitate) AS cantitate, MAX(pl.um) AS um
         FROM ct_palet_linii pl
         JOIN ct_paleti p ON p.id = pl.palet_id
         JOIN produse pr ON pr.id = pl.produs_id
        WHERE (pl.produs_id IN (SELECT rc.componenta_id FROM retete_componente rc WHERE rc.produs_id IN (${ids.map(() => "?").join(",")}))
               OR pl.produs_id IN (SELECT rv.varianta_id FROM retete_variante rv WHERE rv.produs_id IN (${ids.map(() => "?").join(",")})))
          AND p.data_iesire IS NULL AND pl.cantitate > 0
        GROUP BY pl.produs_id, pr.denumire
        ORDER BY SUM(pl.cantitate) DESC, pr.denumire
        LIMIT 12`
    )
    .all(...ids, ...ids)
    .catch(() => []);
}

// Ce a scris omul → produsul din catalog, dacă se poate spune sigur care e:
// întâi denumirea exactă, apoi codul exact. Două potriviri = niciuna: rămâne
// text, nu ghicit (ca la furnizor).
async function rezolvaMaterie(b) {
  const id = nr(b && b.materie_produs_id);
  if (id) {
    const p = await db.prepare("SELECT id, denumire FROM produse WHERE id = ?").get(id).catch(() => null);
    if (p) return { produs_id: Number(p.id), text: null, nume: p.denumire };
  }
  const text = String((b && b.materie) || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!text) return { gol: true };
  const dupaNume = await db
    .prepare("SELECT id, denumire FROM produse WHERE LOWER(TRIM(denumire)) = LOWER(?) LIMIT 2")
    .all(text)
    .catch(() => []);
  if (dupaNume.length === 1) return { produs_id: Number(dupaNume[0].id), text: null, nume: dupaNume[0].denumire };
  const dupaCod = dupaNume.length
    ? []
    : await db
        .prepare("SELECT id, denumire FROM produse WHERE LOWER(TRIM(cod)) = LOWER(?) OR LOWER(TRIM(cod_generat)) = LOWER(?) LIMIT 2")
        .all(text, text)
        .catch(() => []);
  if (dupaCod.length === 1) return { produs_id: Number(dupaCod[0].id), text: null, nume: dupaCod[0].denumire };
  return { produs_id: null, text, nume: text };
}

// Materia primă scrisă pe comanda de producție: { produs_id, nume, cod }.
async function materiaComenzii(cp) {
  const id = nr(cp && cp.materie_produs_id);
  if (id) {
    const p = await db
      .prepare("SELECT id, denumire, COALESCE(NULLIF(TRIM(cod), ''), cod_generat) AS cod FROM produse WHERE id = ?")
      .get(id)
      .catch(() => null);
    return { produs_id: id, nume: (p && p.denumire) || "produs #" + id, cod: (p && p.cod) || "" };
  }
  return { produs_id: null, nume: String((cp && cp.materie_text) || "").trim(), cod: "" };
}

// ---- Mai multe materii prime pe aceeași comandă -----------------------------
//
// CEREREA LUI VALI, 07.12.2026, cu poza casetei „Materia primă": „să poți băga
// mai multe materii prime când aloci pe comandă în producție".
//
// Prima materie rămâne pe comandă (coloanele materie_*), ca tot ce o citea să
// meargă la fel; următoarele stau în comenzi_productie_materii. Fiecare poate
// avea o cantitate scrisă liber („70%", „500 kg") — e o notă pentru cel de la
// post, nu o mișcare de stoc.
const MAX_CANTITATE_MATERIE = 40;
const cantitateMaterie = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, MAX_CANTITATE_MATERIE);

// Toate materiile comenzii, în ordinea în care au fost puse:
// [{ cheie, produs_id, nume, cod, cantitate, aleasa_la, aleasa_de }]; `cheie`
// e „p" pentru prima (cea de pe comandă) sau id-ul rândului pentru celelalte.
async function materiileComenzii(cp) {
  if (!cp) return [];
  const out = [];
  const prima = await materiaComenzii(cp);
  if (prima.nume) out.push({ cheie: "p", produs_id: prima.produs_id, nume: prima.nume, cod: prima.cod, cantitate: cantitateMaterie(cp.materie_cantitate), aleasa_la: cp.materie_aleasa_la || "", aleasa_de: cp.materie_aleasa_de || "" });
  const rest = await db
    .prepare(
      `SELECT m.id, m.produs_id, m.text, m.cantitate, m.aleasa_la, m.aleasa_de, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
         FROM comenzi_productie_materii m LEFT JOIN produse p ON p.id = m.produs_id
        WHERE m.comanda_productie_id = ? ORDER BY m.id`
    )
    .all(nr(cp.id))
    .catch(() => []);
  for (const m of rest) {
    const nume = nr(m.produs_id) ? m.denumire || "produs #" + nr(m.produs_id) : String(m.text || "").trim();
    if (!nume) continue;
    out.push({ cheie: String(m.id), produs_id: nr(m.produs_id) || null, nume, cod: nr(m.produs_id) ? m.cod || "" : "", cantitate: cantitateMaterie(m.cantitate), aleasa_la: m.aleasa_la || "", aleasa_de: m.aleasa_de || "" });
  }
  return out;
}

// Toate într-un rând, pentru fișa de lot: „Granulă A (cod) — 70% + Granulă B".
async function materiileText(cp) {
  return (await materiileComenzii(cp)).map((m) => m.nume + (m.cod ? ` (${m.cod})` : "") + (m.cantitate ? ` — ${m.cantitate}` : "")).join(" + ");
}

// „500 kg" + „300 kg" → „800 kg"; fără cantitate dinainte → cea nouă; unități
// diferite sau text liber („70%") → „70% + 300 kg". null = nu încape în câmp.
function adunaCantitati(veche, noua) {
  const desface = (t) => { const m = String(t || "").trim().match(/^(\d+(?:[.,]\d+)?)\s*([A-Za-zăâîșțĂÂÎȘȚ]{0,6})\.?$/); return m ? { numar: Number(m[1].replace(",", ".")), um: (m[2] || "").toLowerCase() } : null; };
  const v = String(veche || "").trim(), n = String(noua || "").trim();
  if (!v) return n;
  const a = desface(v), b = desface(n);
  if (a && b && (a.um === b.um || !a.um || !b.um)) {
    const total = Math.round((a.numar + b.numar) * 1000) / 1000;
    return `${String(total).replace(".", ",")}${a.um || b.um ? " " + (a.um || b.um) : ""}`;
  }
  const lipit = `${v} + ${n}`;
  return lipit.length <= MAX_CANTITATE_MATERIE ? lipit : null;
}

const aceeasiMaterie = (m, ales) => (ales.produs_id ? nr(m.produs_id) === nr(ales.produs_id) : !m.produs_id && m.nume.toLowerCase() === String(ales.text || "").toLowerCase());

// Adaugă o materie primă. Prima merge pe comandă (cu furnizorul ei, ca până
// acum); următoarele, în tabelul lor. Aceeași materie nu intră de două ori.
// Întoarce { gasita, adaugata, eroare, furnizorPus }.
async function adaugaMaterie(cpId, ales, user, cantitate) {
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { gasita: false };
  if (!ales || ales.gol) return { gasita: true, adaugata: false, eroare: "Scrie sau alege materia primă." };
  const avute = await materiileComenzii(cp);
  const cat = cantitateMaterie(String(cantitate == null ? "" : cantitate).replace(/^\s*\+\s*/, ""));
  // SUPLIMENTARE (Vali, 14.12.2026, cu poza casetei: „să poți suplimenta cantitatea
  // cerută"). Aceeași materie pusă a doua oară, cu o cantitate, nu mai e refuzată:
  // cantitatea se adună la cea cerută („500 kg" + „300 kg" = „800 kg"), iar depozitul
  // vede din nou comanda la „De dat în producție", cu restul de dat.
  const aceeasi = avute.find((m) => aceeasiMaterie(m, ales));
  if (aceeasi) {
    if (!cat) return { gasita: true, adaugata: false, eroare: `„${ales.nume}” e deja printre materiile prime ale comenzii. Ca să ceri mai mult, scrie cât mai trebuie (ex. 300 kg) și apasă „Suplimentează”.` };
    const noua = adunaCantitati(aceeasi.cantitate, cat);
    if (!noua) return { gasita: true, adaugata: false, eroare: `Cantitatea „${aceeasi.cantitate} + ${cat}” e prea lungă. Scrie totalul într-o singură unitate (ex. 800 kg).` };
    if (aceeasi.cheie === "p") await db.prepare("UPDATE comenzi_productie SET materie_cantitate = ? WHERE id = ?").run(noua, cp.id);
    else await db.prepare("UPDATE comenzi_productie_materii SET cantitate = ? WHERE id = ? AND comanda_productie_id = ?").run(noua, nr(aceeasi.cheie), cp.id);
    return { gasita: true, adaugata: false, suplimentata: true, cantitate: noua, inainte: aceeasi.cantitate, nume: aceeasi.nume };
  }
  if (!avute.length) {
    const r = await seteazaMaterie(cp.id, ales, user);
    await db.prepare("UPDATE comenzi_productie SET materie_cantitate = ? WHERE id = ?").run(cat || null, cp.id);
    return { gasita: true, adaugata: true, furnizorPus: r.furnizorPus };
  }
  const cine = (user && (user.nume || user.email)) || null;
  const cand = new Date().toISOString().slice(0, 16).replace("T", " ");
  await db
    .prepare("INSERT INTO comenzi_productie_materii (comanda_productie_id, produs_id, text, cantitate, aleasa_la, aleasa_de) VALUES (?, ?, ?, ?, ?, ?)")
    .run(cp.id, ales.produs_id || null, ales.produs_id ? null : ales.text || null, cat || null, cand, cine);
  return { gasita: true, adaugata: true, furnizorPus: "" };
}

// Scoate o materie. Dacă se scoate prima și mai sunt altele, următoarea îi ia
// locul pe comandă — „prima" nu rămâne niciodată goală cât mai e vreuna.
async function scoateMaterie(cpId, cheie) {
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { gasita: false };
  if (String(cheie) !== "p") {
    await db.prepare("DELETE FROM comenzi_productie_materii WHERE id = ? AND comanda_productie_id = ?").run(nr(cheie), cp.id);
    return { gasita: true };
  }
  const urm = await db.prepare("SELECT * FROM comenzi_productie_materii WHERE comanda_productie_id = ? ORDER BY id LIMIT 1").get(cp.id).catch(() => null);
  if (urm) {
    await db
      .prepare("UPDATE comenzi_productie SET materie_produs_id = ?, materie_text = ?, materie_cantitate = ?, materie_aleasa_la = ?, materie_aleasa_de = ? WHERE id = ?")
      .run(urm.produs_id || null, urm.produs_id ? null : urm.text || null, urm.cantitate || null, urm.aleasa_la || null, urm.aleasa_de || null, cp.id);
    await db.prepare("DELETE FROM comenzi_productie_materii WHERE id = ?").run(urm.id);
  } else {
    await db
      .prepare("UPDATE comenzi_productie SET materie_produs_id = NULL, materie_text = NULL, materie_cantitate = NULL, materie_aleasa_la = NULL, materie_aleasa_de = NULL WHERE id = ?")
      .run(cp.id);
  }
  return { gasita: true };
}

// Numele furnizorului ales pe comanda de producție (sau „").
async function furnizorulComenzii(cp) {
  if (nr(cp && cp.furnizor_id)) {
    const f = await db.prepare("SELECT nume FROM parteneri WHERE id = ?").get(nr(cp.furnizor_id)).catch(() => null);
    return (f && f.nume) || "furnizor #" + nr(cp.furnizor_id);
  }
  return String((cp && cp.furnizor_text) || "").trim();
}

// Scrie materia primă pe comandă. Întoarce { gasita, furnizorPus }.
async function seteazaMaterie(cpId, ales, user) {
  const cp = await db.prepare("SELECT * FROM comenzi_productie WHERE id = ?").get(nr(cpId));
  if (!cp) return { gasita: false };
  const pid = ales && !ales.gol ? ales.produs_id || null : null;
  const text = ales && !ales.gol && !pid ? ales.text || null : null;
  const cine = (user && (user.nume || user.email)) || null;
  const cand = new Date().toISOString().slice(0, 16).replace("T", " ");
  await db
    .prepare("UPDATE comenzi_productie SET materie_produs_id = ?, materie_text = ?, materie_aleasa_la = ?, materie_aleasa_de = ? WHERE id = ?")
    .run(pid, text, pid || text ? cand : null, pid || text ? cine : null, cp.id);

  // Furnizorul vine singur doar când nu e nimic de ales: comanda n-are încă
  // furnizor, iar materia e pe stoc de la unul singur, fără paleți nescriși.
  let furnizorPus = "";
  if (pid && !nr(cp.furnizor_id) && !String(cp.furnizor_text || "").trim()) {
    const s = FL.optiuniDinStoc(await stocPeFurnizori(pid));
    const stiuti = s.optiuni.filter((o) => o.cheie !== "n");
    if (stiuti.length === 1 && !s.nescris) {
      const a = FL.citesteAlegerea(stiuti[0].cheie);
      if (a) {
        await seteazaLaProductie(cp.id, { furnizor_id: a.furnizor_id, furnizor_text: a.furnizor_text, nume: stiuti[0].nume }, user);
        furnizorPus = stiuti[0].nume;
      }
    }
  }
  return { gasita: true, furnizorPus };
}

// Caseta „Furnizorul materialului" — pe pagina comenzii de producție și pe
// necesarul de materie primă, același formular.
async function casetaProductie(cp, { inapoi, poateScrie, eroareMaterie, okMaterie } = {}) {
  const ales = nr(cp.furnizor_id)
    ? await db.prepare("SELECT nume FROM parteneri WHERE id = ?").get(nr(cp.furnizor_id)).catch(() => null)
    : null;
  const numeAles = nr(cp.furnizor_id) ? (ales && ales.nume) || "furnizor #" + nr(cp.furnizor_id) : String(cp.furnizor_text || "").trim();
  const linii = await liniileClientului(cp);
  const asteapta = linii.filter((l) => !areFurnizor(l));
  const sugestii = poateScrie ? await sugestiiProductie(cp) : [];
  const furnizori = poateScrie
    ? await db
        .prepare("SELECT nume FROM parteneri WHERE tip IN ('furnizor','ambele') AND COALESCE(TRIM(nume), '') <> '' ORDER BY nume LIMIT 3000")
        .all()
        .catch(() => [])
    : [];
  const ret = esc(inapoi || `/productie/${cp.id}`);
  const cant = (o) => `${Number(o.cantitate).toLocaleString("ro-RO", { maximumFractionDigits: 3 })}${o.um ? " " + esc(o.um) : ""}`;

  // Materia primă (10.11.2026), în aceeași casetă: se alege tot de aici.
  // De la 07.12.2026 pot fi mai multe: se adaugă una câte una și se scot la fel.
  const materii = await materiileComenzii(cp);
  for (const m of materii) m.stoc = m.produs_id ? await stoculMateriei(m.produs_id) : null;
  const puse = new Set(materii.map((m) => nr(m.produs_id)).filter(Boolean));
  // Ce propune ERP-ul să se ceară din depozit: ultimul consum la același produs + 10%, sau estimare din rețetă (lib/necesar-sugerat.js).
  const propuneri = poateScrie ? (await require("./necesar-sugerat").pentru(cp).catch((e) => { console.error("[furnizor-comanda] propunerea de materie:", e.message); return []; })).filter((s) => !(s.grup || [s.produs_id]).some((id) => puse.has(nr(id)))) : [];
  for (const s of propuneri) {
    s.stoc = await stoculMateriei(s.produs_id);
    for (const v of s.variante || []) v.stoc = await stoculMateriei(v.produs_id);
  }
  const propuse = new Set(propuneri.flatMap((s) => (s.grup || [s.produs_id]).map(nr)));
  const dinReteta = poateScrie ? (await materiiDinReteta(cp)).filter((m) => !puse.has(nr(m.produs_id)) && !propuse.has(nr(m.produs_id))) : [];
  const peStoc = poateScrie ? await materiiPeStoc() : [];
  const blocMaterie = `
      <div class="caseta-materie">
        <h2 style="font-size:15px;margin:0 0 6px">Materia primă${materii.length > 1 ? ` — ${materii.length}` : ""}</h2>
        ${okMaterie ? `<p class="badge verde" data-ok-materie style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 6px">${esc(String(okMaterie))}</p>` : ""}
        ${eroareMaterie ? `<p class="badge rosu" data-eroare-materie style="display:inline-block;white-space:normal;line-height:1.5;margin:0 0 6px">${esc(String(eroareMaterie))}</p>` : ""}
        ${
          materii.length
            ? materii
                .map(
                  (m) => `<div data-materie-rand="${esc(m.cheie)}" style="display:flex;flex-wrap:wrap;gap:4px 12px;align-items:flex-start;justify-content:space-between;padding:6px 0;border-top:1px solid var(--border,#e6e9ef)">
              <div style="min-width:0;flex:1">
                <p style="margin:0 0 2px"><strong>${m.produs_id ? `<a href="/produse/${m.produs_id}">${esc(m.nume)}</a>` : esc(m.nume)}</strong>${m.cod ? ` <span class="mic">· ${esc(m.cod)}</span>` : ""}${
                    m.cantitate ? ` <span class="badge albastru" data-materie-cantitate>${esc(m.cantitate)}</span>` : ""
                  }${
                    m.aleasa_de || m.aleasa_la
                      ? ` <span class="mic">· aleasă${m.aleasa_de ? " de " + esc(m.aleasa_de) : ""}${m.aleasa_la ? " la " + esc(m.aleasa_la) : ""}</span>`
                      : ""
                  }</p>
                <p class="mic" style="margin:0">${
                  !m.produs_id
                    ? "Scrisă ca text: nu e un produs din catalog, deci nu i se vede stocul."
                    : m.stoc.cantitate > 0
                      ? `Pe stoc în CT-Park: ${esc(cantText(m.stoc.cantitate, m.stoc.um))} pe ${m.stoc.paleti} ${m.stoc.paleti === 1 ? "palet" : "paleți"}${m.stoc.furnizori ? ` (${esc(m.stoc.furnizori)})` : ""}.`
                      : "Nu e pe stoc în CT-Park acum."
                }</p>
              </div>
              ${
                poateScrie
                  ? `<form method="post" action="/productie/${cp.id}/materie" class="inline-form" style="gap:4px" data-suplimenteaza-materie="${esc(m.cheie)}">
                       <input type="hidden" name="inapoi" value="${ret}">
                       ${m.produs_id ? `<input type="hidden" name="materie_produs_id" value="${nr(m.produs_id)}">` : `<input type="hidden" name="materie" value="${esc(m.nume)}">`}
                       <input name="cantitate" maxlength="${MAX_CANTITATE_MATERIE}" required placeholder="+ cât: 300 kg" autocomplete="off" style="width:120px" aria-label="Cât mai ceri din ${esc(m.nume)}">
                       <button class="btn small" type="submit" title="Adună la cantitatea cerută; depozitul vede restul de dat">Suplimentează</button>
                     </form>`
                  : ""
              }
              ${
                poateScrie
                  ? `<form method="post" action="/productie/${cp.id}/materie/${esc(m.cheie)}/scoate" class="inline-form" onsubmit="return confirm('Scoți materia asta de pe comandă?')">
                       <input type="hidden" name="inapoi" value="${ret}">
                       <button class="btn small secondary" type="submit">Scoate</button>
                     </form>`
                  : ""
              }
            </div>`
                )
                .join("") + '<div style="height:8px"></div>'
            : `<p class="mic" style="margin:0 0 8px">Nealeasă. O alegi de aici: din ce e pe stoc în CT-Park sau din orice produs din catalog. Poți pune mai multe, una câte una.</p>`
        }
        ${
          poateScrie
            ? `${
                propuneri.length
                  ? `<div data-materie-propusa style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin:0 0 10px">
                       <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
                         <strong style="font-size:13.5px">De cerut din depozit, după rețetă</strong>
                         ${propuneri.some((s) => s.cantitate) ? `<form method="post" action="/productie/${cp.id}/materie-propuse" class="inline-form"><input type="hidden" name="inapoi" value="${ret}"><button class="btn small" type="submit" data-cere-tot>Cere tot ce e propus</button></form>` : ""}
                         <span class="mic">cu 10% peste ce s-a folosit ultima dată; la produs fără istoric, estimare din rețetă${propuneri.some((x) => x.variante) ? ". Unde rețeta are variante, „Cere tot” ia varianta folosită ultima dată (sau pe cea de bază); alta se alege din listă și se cere de pe rândul ei" : ""}</span>
                       </div>
                       ${propuneri
                         .map(
                           (s) => `<form method="post" action="/productie/${cp.id}/materie" class="inline-form" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:4px 0" data-propunere="${nr(s.produs_id)}">
                             <input type="hidden" name="inapoi" value="${ret}">
                             ${
                               s.variante
                                 ? `<span style="flex:1 1 100%;min-width:200px" data-variante>
                                      <span class="mic"${s.categorie ? " data-materie-din-categorie" : ""}>${s.categorie ? `Categoria <strong>${esc(s.categorie)}</strong> — ${s.deAles ? `<b style="color:#b3261e" data-de-ales>alege tu materia</b> (${esc(s.motivAles)})` : "pe stoc e o singură materie, propusă mai jos; poți alege alta"}:` : `Variante pentru <strong>${esc(s.baza.denumire)}</strong> — alege care se cere:`}</span>
                                      <select name="materie_produs_id" style="width:100%;margin-top:2px" onchange="var o=this.options[this.selectedIndex];this.form.querySelector('input[name=cantitate]').value=o.getAttribute('data-cantitate')||'';var d=this.form.querySelector('[data-de-ce]');if(d)d.textContent=o.getAttribute('data-de-ce')||''">${s.variante
                                        .map(
                                          (v) =>
                                            `<option value="${nr(v.produs_id)}" data-cantitate="${esc(v.cantitate)}" data-de-ce="${esc(v.de_ce + (v.stoc && v.stoc.cantitate > 0 ? " · pe stoc " + cantText(v.stoc.cantitate, v.stoc.um) : " · nu e pe stoc"))}"${nr(v.produs_id) === nr(s.produs_id) ? " selected" : ""}>${esc(v.denumire)}${v.cod ? " · " + esc(v.cod) : ""}${v.de_baza ? " (de bază)" : ""}${v.sursa === "istoric" ? " — folosită ultima dată" : ""}${v.stoc && v.stoc.cantitate > 0 ? " · pe stoc " + esc(cantText(v.stoc.cantitate, v.stoc.um)) : " · nu e pe stoc"}</option>`
                                        )
                                        .join("")}</select></span>`
                                 : `<input type="hidden" name="materie_produs_id" value="${nr(s.produs_id)}">`
                             }
                             ${
                               s.variante
                                 ? `<span style="flex:1 1 260px;min-width:200px" class="mic" data-de-ce>${esc(s.de_ce)}${s.stoc && s.stoc.cantitate > 0 ? ` · pe stoc ${esc(cantText(s.stoc.cantitate, s.stoc.um))}` : " · nu e pe stoc"}</span>`
                                 : `<span style="flex:1 1 260px;min-width:200px"><strong>${esc(s.denumire)}</strong>${s.cod ? ` <span class="mic">${esc(s.cod)}</span>` : ""}
                               <span class="badge ${s.sursa === "istoric" ? "verde" : s.sursa === "estimare" ? "galben" : "gri"}">${s.sursa === "istoric" ? "din istoric" : s.sursa === "estimare" ? "estimare" : "fără cantitate"}</span>${s.in_reteta ? "" : ' <span class="badge gri">nu e în rețetă</span>'}
                               <br><span class="mic">${esc(s.de_ce)}${s.stoc && s.stoc.cantitate > 0 ? ` · pe stoc ${esc(cantText(s.stoc.cantitate, s.stoc.um))}` : " · <b style=\"color:#b3261e\">nu e pe stoc</b>"}</span></span>`
                             }
                             <input name="cantitate" maxlength="${MAX_CANTITATE_MATERIE}" value="${esc(s.cantitate)}" placeholder="cât" style="width:130px" aria-label="Cantitatea de cerut">
                             <button class="btn small secondary" type="submit">Cere</button>
                           </form>`
                         )
                         .join("")}
                     </div>`
                  : ""
              }${
                dinReteta.length
                  ? `<div class="materie-sugestii" style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px">
                       <span class="mic" style="align-self:center">Din rețetă, pe stoc:</span>
                       ${dinReteta
                         .map(
                           (m) => `<form method="post" action="/productie/${cp.id}/materie" class="inline-form">
                             <input type="hidden" name="inapoi" value="${ret}">
                             <input type="hidden" name="materie_produs_id" value="${nr(m.produs_id)}">
                             <button class="btn small secondary" type="submit">${esc(m.denumire)} <span class="mic">· ${esc(cantText(m.cantitate, m.um))}</span></button>
                           </form>`
                         )
                         .join("")}
                     </div>`
                  : ""
              }
              <form method="post" action="/productie/${cp.id}/materie" class="inline-form" style="gap:6px;flex-wrap:wrap">
                <input type="hidden" name="inapoi" value="${ret}">
                <input name="materie" list="materii-productie-${cp.id}" value="" placeholder="${materii.length ? "caută încă o materie primă…" : "caută materia primă…"}"
                       autocomplete="off" style="min-width:320px" aria-label="Materia primă">
                <input name="cantitate" maxlength="${MAX_CANTITATE_MATERIE}" placeholder="cât (opțional): 70%, 500 kg" autocomplete="off" style="width:190px" aria-label="Cantitatea de materie primă">
                <datalist id="materii-productie-${cp.id}">${peStoc
                  .map(
                    (m) =>
                      `<option value="${esc(m.denumire)}" label="${esc(
                        `${cantText(m.cantitate, m.um)} pe stoc${m.furnizori ? " · " + m.furnizori : ""}${m.cod ? " · " + m.cod : ""}`
                      )}">`
                  )
                  .join("")}</datalist>
                <button class="btn small" type="submit">${materii.length ? "+ Adaugă încă o materie primă" : "Salvează materia primă"}</button>
              </form>
              <p class="mic" style="margin:6px 0 0">În listă e materia primă de pe stocul CT-Park, cu cât e și de la cine. Poți scrie și alt produs din catalog (denumirea sau codul); ce nu e în catalog rămâne text. La prima materie, dacă e pe stoc de la un singur furnizor, se completează și furnizorul. Pe o comandă pot fi mai multe materii prime: le adaugi una câte una și le scoți cu „Scoate”.</p>`
            : ""
        }
      </div>`;
  return `
    <div class="detail-box caseta-furnizor" style="margin-top:12px">
      ${blocMaterie}
      <h2 style="font-size:15px;margin:14px 0 6px">Furnizorul materialului</h2>
      ${
        numeAles
          ? `<p style="margin:0 0 8px"><strong>${esc(numeAles)}</strong>${
              cp.furnizor_ales_de || cp.furnizor_ales_la
                ? ` <span class="mic">· ales${cp.furnizor_ales_de ? " de " + esc(cp.furnizor_ales_de) : ""}${cp.furnizor_ales_la ? " la " + esc(cp.furnizor_ales_la) : ""}</span>`
                : ""
            }</p>`
          : `<p class="mic" style="margin:0 0 8px">Încă neales. Îl alegi când aloci materialul: ajunge pe comanda clientului și pe paleții care ies din producția asta.</p>`
      }
      ${
        asteapta.length
          ? `<p class="mic" style="margin:0 0 8px;color:var(--warn,#b45309)">Comanda clientului așteaptă furnizorul pe ${asteapta
              .map((l) => `„${esc(l.denumire || "")}"`)
              .join(", ")}.</p>`
          : ""
      }
      ${
        poateScrie
          ? `${
              sugestii.length
                ? `<div class="furnizor-sugestii" style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px">
                     <span class="mic" style="align-self:center">Pe stoc, în materialele rețetei:</span>
                     ${sugestii
                       .map(
                         (o) => `<form method="post" action="/productie/${cp.id}/furnizor" class="inline-form">
                           <input type="hidden" name="inapoi" value="${ret}">
                           ${o.cheie.startsWith("p:") ? `<input type="hidden" name="furnizor_id" value="${esc(o.cheie.slice(2))}">` : ""}
                           <input type="hidden" name="furnizor" value="${esc(o.nume)}">
                           <button class="btn small secondary" type="submit">${esc(o.nume)} <span class="mic">· ${cant(o)}</span></button>
                         </form>`
                       )
                       .join("")}
                   </div>`
                : ""
            }
            <form method="post" action="/productie/${cp.id}/furnizor" class="inline-form" style="gap:6px;flex-wrap:wrap">
              <input type="hidden" name="inapoi" value="${ret}">
              <input name="furnizor" list="furnizori-productie-${cp.id}" value="${esc(numeAles)}" placeholder="caută furnizorul…"
                     autocomplete="off" style="min-width:260px" aria-label="Furnizorul materialului">
              <datalist id="furnizori-productie-${cp.id}">${furnizori.map((f) => `<option value="${esc(f.nume)}">`).join("")}</datalist>
              <button class="btn small" type="submit">${numeAles ? "Schimbă furnizorul" : "Salvează furnizorul"}</button>
            </form>
            <p class="mic" style="margin:6px 0 0">Gol și salvat = fără furnizor. Un nume care nu e în Parteneri rămâne scris ca text.</p>`
          : ""
      }
    </div>`;
}

// Rândul „furnizor: …" de sub produs — pe comanda clientului și în depozit,
// unde spune de pe ce paleți se scoate. `cere_furnizor` vine din interogare:
// la produsele fără caracteristica „Furnizor" nu se scrie nimic dacă n-are.
function randFurnizor(l) {
  if (!l) return "";
  const nume = FL.eticheta(l, l.furnizor_nume);
  if (nume) {
    const s = FL.sursa(l.furnizor_sursa);
    return `<div class="mic furnizor-pe-linie" style="margin-top:2px">furnizor: <b>${esc(nume)}</b>${
      s ? ` <span style="color:var(--text-muted)">· ${esc(s)}</span>` : ""
    }</div>`;
  }
  if (Number(l.cere_furnizor) === 1) {
    return `<div class="mic furnizor-pe-linie" style="margin-top:2px;color:var(--text-muted)">furnizor: încă neales — se alege în producție, la alocarea materialului</div>`;
  }
  return "";
}

// ---- Recepția ---------------------------------------------------------------

// De la cine e marfa dintr-o recepție: furnizorul ei, sau — la cea venită din
// producție — furnizorul ales acolo pentru material.
async function furnizorReceptiei(r) {
  if (!r) return { furnizor_id: null, furnizor_text: null, nume: "" };
  if (String(r.sursa || "") === "furnizor" && nr(r.partener_id)) {
    const p = await db.prepare("SELECT nume FROM parteneri WHERE id = ?").get(nr(r.partener_id)).catch(() => null);
    return { furnizor_id: nr(r.partener_id), furnizor_text: null, nume: (p && p.nume) || "" };
  }
  if (nr(r.comanda_productie_id)) {
    const cp = await db
      .prepare(
        `SELECT cp.furnizor_id, cp.furnizor_text, f.nume FROM comenzi_productie cp
           LEFT JOIN parteneri f ON f.id = cp.furnizor_id WHERE cp.id = ?`
      )
      .get(nr(r.comanda_productie_id))
      .catch(() => null);
    if (cp && (nr(cp.furnizor_id) || String(cp.furnizor_text || "").trim())) {
      return {
        furnizor_id: nr(cp.furnizor_id) || null,
        furnizor_text: nr(cp.furnizor_id) ? null : String(cp.furnizor_text).trim(),
        nume: cp.nume || String(cp.furnizor_text || "").trim(),
      };
    }
  }
  return { furnizor_id: null, furnizor_text: null, nume: "" };
}

module.exports = {
  conditieFurnizor,
  relevant,
  stocPeFurnizori,
  pentruProdus,
  verificaLinii,
  rezolvaFurnizor,
  produseleProductiei,
  liniileClientului,
  seteazaLaProductie,
  sugestiiProductie,
  CATEGORII_MATERIE,
  materiiPeStoc,
  stoculMateriei,
  materiiDinReteta,
  rezolvaMaterie,
  materiaComenzii,
  materiileComenzii,
  materiileText,
  adaugaMaterie,
  scoateMaterie,
  furnizorulComenzii,
  seteazaMaterie,
  casetaProductie,
  randFurnizor,
  furnizorReceptiei,
};
