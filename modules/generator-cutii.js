"use strict";
// Generatorul de cutii de carton.
//
// CEREREA LUI VALI, 02.12.2026: „un generator de cutii de carton cu branding
// sau fără, diverse modele ce se generează automat funcție de tip carton,
// grosimea acestuia etc. Funcție de asta și de […] lista de prețuri de la
// furnizor […] agenții să poată genera multe tipuri de cutii funcție de o
// descriere liberă și de selectare dimensiuni interioare sau exterioare, cu
// sau fără branding, să se calculeze automat dimensiunile plăcii necesare,
// fișierul de tăiat pe cutter plotter sau pentru matriță și, evident, prețul
// plăcii de carton — astea toate în generator cutii carton, vizibil la toți
// agenții de vânzări și, evident, la administratori."
//
// Pagina stă sub /calculator (pe care agenții îl au deja), lângă calculatorul
// de cost al cutiilor. Desenul vine din lib/cutie-desfasurata.js, prețurile
// din lib/liste-preturi.js. Totul se cere prin adresa paginii (GET), deci un
// agent poate trimite colegului linkul cu exact cutia pe care o vede.
//
// Ce NU face: nu calculează prețul de vânzare al cutiei (manoperă, tipar,
// transport) — pentru asta e „Calculator preț → Cutii carton", spre care
// pagina trimite cu placa și prețul cartonului gata completate.

const db = require("../lib/db");
const CD = require("../lib/cutie-desfasurata");
const LP = require("../lib/liste-preturi");
const SIGLA = require("../lib/sigla");
const { esc, layout, selectorCalculator } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const RUTA = "/calculator/generator-cutii";
const text = (v) => String(v === null || v === undefined ? "" : v).trim();
const numar = (v) => { const x = Number(text(v).replace(",", ".")); return isFinite(x) ? x : 0; };
const nrRo = (v, z) => Number(v).toLocaleString("ro-RO", { minimumFractionDigits: 0, maximumFractionDigits: z === undefined ? 1 : z });
const bani = (v, z) => Number(v).toLocaleString("ro-RO", { minimumFractionDigits: z === undefined ? 2 : z, maximumFractionDigits: z === undefined ? 2 : z });

// Parametrii paginii, curățați. Descrierea liberă, când e trimisă cu butonul
// ei, trece peste câmpuri — dar numai cu ce a înțeles.
function parametri(q) {
  const p = {
    descriere: text(q.descriere).slice(0, 400),
    model: CD.model(q.model) ? text(q.model) : "0201",
    L: numar(q.L), W: numar(q.W), H: numar(q.H),
    tip: text(q.tip) === "exterior" ? "exterior" : "interior",
    carton: CD.carton(q.carton) ? text(q.carton).toUpperCase() : "B",
    grosime: numar(q.grosime),
    branding: text(q.branding) === "1",
    capac: numar(q.capac),
    pret: text(q.pret).slice(0, 12),
    pret_m2: numar(q.pret_m2),
    moneda: LP.MONEDE.includes(text(q.moneda).toUpperCase()) ? text(q.moneda).toUpperCase() : "EUR",
    cantitate: Math.max(0, Math.round(numar(q.cantitate))),
  };
  let inteles = null;
  if (text(q.citeste) === "1" && p.descriere) {
    const d = CD.dinDescriere(p.descriere);
    inteles = d.inteles;
    for (const k of ["L", "W", "H", "tip", "model", "branding"]) if (d[k] !== undefined) p[k] = d[k];
    if (d.carton) { p.carton = d.carton; p.grosime = 0; }
    if (d.grosime) p.grosime = d.grosime;
  }
  if (!(p.grosime > 0)) p.grosime = CD.carton(p.carton).grosime;
  return { p, inteles };
}
const CHEI = ["descriere", "model", "L", "W", "H", "tip", "carton", "grosime", "branding", "capac", "pret", "pret_m2", "moneda", "cantitate"];
function qs(p, plus) {
  const o = Object.assign({}, p, plus || {});
  o.branding = o.branding ? "1" : "";
  return Object.keys(o).filter((k) => (CHEI.includes(k) || (plus && k in plus)) && text(o[k]) !== "" && !(typeof o[k] === "number" && o[k] === 0))
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(o[k])).join("&");
}

// Prețul cartonului pentru o piesă: după aria plăcii ei și, când furnizorul
// vinde plăci de format fix, după câte piese ies dintr-o placă de-a lui.
function pretPiesa(piesa, sursa) {
  if (!sursa || !(sursa.pret_m2 > 0)) return null;
  const r = { net: piesa.arie * sursa.pret_m2 };
  if (sursa.lungime_mm > 0 && sursa.latime_mm > 0) {
    const inc = CD.incadrare(piesa, sursa.lungime_mm, sursa.latime_mm);
    r.format = { l: sursa.lungime_mm, w: sursa.latime_mm, bucati: inc.bucati, pierdere: inc.pierdere };
    if (inc.bucati > 0) r.dinPlaca = ((sursa.lungime_mm * sursa.latime_mm) / 1e6) * sursa.pret_m2 / inc.bucati;
  }
  r.cost = r.dinPlaca !== undefined ? r.dinPlaca : r.net;
  return r;
}

async function cursul(moneda) {
  if (moneda === "RON") return { valoare: 1 };
  return require("./curs").laZiua(moneda).catch(() => ({ valoare: 0 }));
}

// De unde se ia prețul: rândul ales, prețul scris de mână sau, fără nicio
// alegere, cel mai ieftin rând de același tip de carton din listele furnizorilor.
async function sursaPret(p, cartoane) {
  if (p.pret === "manual") return p.pret_m2 > 0 ? { pret_m2: p.pret_m2, moneda: p.moneda, eticheta: "preț scris de mână" } : null;
  const eticheta = (c) => `${c.furnizor} — ${c.denumire}`;
  if (/^\d+$/.test(p.pret)) {
    const c = cartoane.find((x) => Number(x.id) === Number(p.pret));
    if (c) return Object.assign({}, c, { eticheta: eticheta(c) });
  }
  let bun = null, bunLei = Infinity;
  for (const c of cartoane.filter((x) => String(x.tip_carton || "") === p.carton)) {
    const k = await cursul(c.moneda);
    const lei = Number(c.pret_m2) * (Number(k.valoare) || 1);
    if (lei < bunLei) { bun = c; bunLei = lei; }
  }
  return bun ? Object.assign({}, bun, { eticheta: eticheta(bun), automat: true }) : null;
}

const LEGENDA = `<span style="white-space:nowrap"><span style="display:inline-block;width:22px;border-top:2px solid ${CD.CULOARE.taiere};vertical-align:middle"></span> tăiere</span>
  <span style="white-space:nowrap;margin-left:12px"><span style="display:inline-block;width:22px;border-top:2px dashed ${CD.CULOARE.big};vertical-align:middle"></span> big (îndoire)</span>
  <span style="white-space:nowrap;margin-left:12px"><span style="display:inline-block;width:12px;height:12px;background:#000;vertical-align:middle"></span> tipar</span>`;
const NOTA_MOSTRA = "Adaosurile pentru grosimea cartonului, clapa de lipire și crestăturile sunt cele obișnuite; fiecare fabrică și fiecare matrițer le are pe ale lui. Înainte de matriță, desenul se verifică pe o mostră tăiată la plotter.";

function numeFisier(r, piesa, ext) {
  const d = r.interior;
  return `cutie-${r.model.cheie}-${d.L}x${d.W}x${d.H}-${String(r.grosime).replace(".", "_")}mm${r.piese.length > 1 ? "-" + piesa.nume.toLowerCase() : ""}.${ext}`.replace(/[^\w.\-]/g, "_");
}

// ---------------------------------------------------------------------------
// Lista cutiilor generate (Vali, 02.12.2026: „odată ce cineva a generat un
// anume model, rămâne în listă și poți și căuta acolo după o anume denumire;
// denumirile sunt libere"). Orice cutie generată se ține minte singură, o
// singură dată: aceeași cutie (model, dimensiuni, carton, grosime, branding)
// cerută din nou nu face al doilea rând, doar urcă în capul listei.
// Denumirea e a oamenilor: pornește de la descrierea liberă sau de la un nume
// făcut din cutie și o poate schimba oricine, oricând.
// ---------------------------------------------------------------------------
const rezumatCutie = (p, r) => `${r.model.scurt}, ${r.interior.L}×${r.interior.W}×${r.interior.H} mm interior, carton ${p.carton} ${nrRo(r.grosime)} mm, ${r.branding ? "cu" : "fără"} branding; placă ${r.piese.map((x) => `${nrRo(x.latime)}×${nrRo(x.inaltime)}`).join(" + ")} mm`;
const cheieCutie = (p, r) => [r.model.cheie, r.interior.L, r.interior.W, r.interior.H, r.grosime, p.carton, r.branding ? 1 : 0, r.piese.length > 1 ? r.piese[1].inaltime : ""].join("|");
// Parametrii cutiei, fără ce ține de o ofertă anume (preț, cantitate).
const qsCutie = (p) => qs(Object.assign({}, p, { pret: "", pret_m2: 0, moneda: "", cantitate: 0 }));
async function tineMinte(p, r, user) {
  try {
    const cheie = cheieCutie(p, r), acum = new Date().toISOString();
    const e = await db.prepare("SELECT id, nume FROM cutii_generate WHERE cheie = ? AND activa = 1 ORDER BY id LIMIT 1").get(cheie);
    if (e) {
      await db.prepare("UPDATE cutii_generate SET ultima_la = ? WHERE id = ?").run(acum, e.id);
      return { id: Number(e.id), nume: e.nume, noua: false };
    }
    const nume = p.descriere.slice(0, 120) || `Cutie ${r.model.scurt} ${r.interior.L}×${r.interior.W}×${r.interior.H}, carton ${p.carton}${r.branding ? ", cu branding" : ""}`;
    const ins = await db.prepare("INSERT INTO cutii_generate (nume, parametri, rezumat, cheie, creat_de, creat_la, ultima_la, activa) VALUES (?, ?, ?, ?, ?, ?, ?, 1) RETURNING id")
      .get(nume, qsCutie(p), rezumatCutie(p, r), cheie, user.id, acum, acum);
    return { id: Number(ins.id), nume, noua: true };
  } catch (e) {
    console.error("[generator-cutii] nu am putut ține minte cutia:", e.message);
    return null;
  }
}
const pentruLike = (s) => "%" + text(s).toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) + "%";

function register(router) {
  router.get("/calculator/generator-cutii", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const q = ctx.query || {};
    const { p, inteles } = parametri(q);
    const cerut = p.L > 0 || p.W > 0 || p.H > 0;
    const r = cerut ? CD.genereaza(p) : null;
    const cartoane = await LP.cartoane();
    // Cutia generată intră singură în listă (sau urcă în capul ei).
    const tinuta = r && r.ok ? await tineMinte(p, r, ctx.user) : null;
    const cauta = text(q.cauta).slice(0, 80);
    const salvate = await db.prepare(
      `SELECT c.id, c.nume, c.parametri, c.rezumat, c.creat_la, c.ultima_la, c.creat_de, u.nume AS autor
         FROM cutii_generate c LEFT JOIN utilizatori u ON u.id = c.creat_de
        WHERE c.activa = 1 AND (? = '' OR LOWER(c.nume) LIKE ? OR LOWER(COALESCE(c.rezumat, '')) LIKE ?)
        ORDER BY COALESCE(c.ultima_la, c.creat_la) DESC, c.id DESC LIMIT 100`
    ).all(cauta, pentruLike(cauta), pentruLike(cauta)).catch(() => []);
    const cateInTotal = Number(((await db.prepare("SELECT COUNT(*) AS n FROM cutii_generate WHERE activa = 1").get().catch(() => null)) || {}).n || 0);

    const camp = (nume, eticheta, val, extra) => `<label class="field" style="margin:0"><span>${eticheta}</span><input type="text" inputmode="decimal" name="${nume}" value="${esc(val || "")}" ${extra || ""}></label>`;
    const formular = `
      <form method="get" action="${RUTA}" class="detail-box" data-generator-cutii>
        <label class="field" style="margin:0 0 10px"><span>Descriere liberă</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input type="text" name="descriere" value="${esc(p.descriere)}" maxlength="400" style="flex:1;min-width:240px" placeholder="ex. cutie autoformare 300x200x80 interior, carton E, cu brand">
            <button type="submit" name="citeste" value="1" class="btn secondary">Citește descrierea</button>
          </div>
        </label>
        ${inteles ? `<div class="flash" role="status" data-inteles style="margin:0 0 10px">${inteles.length ? "Am înțeles: " + esc(inteles.join(", ")) + ". Ce nu scria în descriere a rămas cum era mai jos." : "N-am înțeles nimic din descriere. Scrie dimensiunile ca 300x200x150 și, dacă vrei, modelul, cartonul și „cu brand”."}</div>` : ""}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:end">
          <label class="field" style="margin:0;grid-column:span 2"><span>Model</span><select name="model">${CD.MODELE.map((m) => `<option value="${m.cheie}"${m.cheie === p.model ? " selected" : ""}>${esc(m.nume)}</option>`).join("")}</select></label>
          ${camp("L", "Lungime, mm", p.L || "", "required")}
          ${camp("W", "Lățime, mm", p.W || "", "required")}
          ${camp("H", "Înălțime, mm", p.H || "", "required")}
          <label class="field" style="margin:0"><span>Dimensiunile sunt</span><select name="tip"><option value="interior"${p.tip === "interior" ? " selected" : ""}>interioare</option><option value="exterior"${p.tip === "exterior" ? " selected" : ""}>exterioare</option></select></label>
          <label class="field" style="margin:0"><span>Carton</span><select name="carton" onchange="var g={${CD.CARTOANE.map((c) => `${c.cheie}:${c.grosime}`).join(",")}};this.form.grosime.value=String(g[this.value]).replace('.',',')">${CD.CARTOANE.map((c) => `<option value="${c.cheie}"${c.cheie === p.carton ? " selected" : ""}>${esc(c.nume)}</option>`).join("")}</select></label>
          ${camp("grosime", "Grosime carton, mm", String(p.grosime).replace(".", ","))}
          <label class="field" style="margin:0"><span>Branding</span><select name="branding"><option value="">fără</option><option value="1"${p.branding ? " selected" : ""}>cu sigla Cash Machine</option></select></label>
          ${camp("capac", "Înălțime capac, mm (telescopică)", p.capac || "", 'placeholder="cât fundul"')}
          ${camp("cantitate", "Cantitate, cutii", p.cantitate || "", 'inputmode="numeric"')}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;align-items:end;margin-top:10px">
          <label class="field" style="margin:0;grid-column:span 2"><span>Prețul cartonului</span><select name="pret">
            <option value="">cel mai ieftin de același tip, din listele furnizorilor</option>
            ${cartoane.map((c) => `<option value="${c.id}"${String(c.id) === p.pret ? " selected" : ""}>${esc(c.furnizor)} — ${esc(String(c.denumire).slice(0, 60))} — ${bani(c.pret_m2, 4)} ${esc(c.moneda)}/m²${c.lungime_mm ? ` (placă ${nrRo(c.lungime_mm, 0)}×${nrRo(c.latime_mm, 0)})` : ""}</option>`).join("")}
            <option value="manual"${p.pret === "manual" ? " selected" : ""}>scris de mână →</option>
          </select></label>
          ${camp("pret_m2", "Preț de mână, pe m²", p.pret_m2 ? String(p.pret_m2).replace(".", ",") : "")}
          <label class="field" style="margin:0"><span>Monedă</span><select name="moneda">${LP.MONEDE.map((m) => `<option${m === p.moneda ? " selected" : ""}>${m}</option>`).join("")}</select></label>
          <button type="submit" class="btn">Generează cutia</button>
        </div>
        <div style="color:var(--text-muted);font-size:12px;margin-top:8px">${esc((CD.model(p.model) || {}).despre || "")} Listele de prețuri se urcă de pe fișa furnizorului (Parteneri → furnizorul → „Liste de prețuri”).</div>
      </form>`;

    let rezultat = "";
    if (r && !r.ok) rezultat = `<div class="flash flash-rosu" role="alert" data-eroare style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger);">${esc(r.eroare)}</div>`;
    if (r && r.ok) {
      const sursa = await sursaPret(p, cartoane);
      const curs = sursa ? await cursul(sursa.moneda) : null;
      const inLei = (v) => (sursa && sursa.moneda !== "RON" && curs && curs.valoare > 0 ? ` <span style="color:var(--text-muted)">(${bani(v * curs.valoare)} lei)</span>` : "");
      const preturi = r.piese.map((x) => pretPiesa(x, sursa));
      const total = sursa ? preturi.reduce((s, x) => s + x.cost, 0) : 0;
      const arieTotal = r.piese.reduce((s, x) => s + x.arie, 0);
      const baza = qs(p);
      const piese = r.piese.map((x, i) => {
        const pr = preturi[i];
        return `<div class="detail-box" data-piesa="${i}" style="margin-top:14px">
          <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:baseline">
            <div><b>${r.piese.length > 1 ? esc(x.nume) + " — " : ""}placă de ${nrRo(x.latime)} × ${nrRo(x.inaltime)} mm</b> <span style="color:var(--text-muted)">· ${nrRo(x.arie, 4)} m²</span></div>
            <div><a class="btn secondary small" href="${RUTA}/fisier?${esc(baza)}&amp;piesa=${i}&amp;format=dxf" data-descarca="dxf">Descarcă DXF</a>
              <a class="btn secondary small" href="${RUTA}/fisier?${esc(baza)}&amp;piesa=${i}&amp;format=svg" data-descarca="svg">Descarcă SVG</a></div>
          </div>
          ${pr ? `<div data-pret-piesa style="margin-top:6px">Carton: <b>${bani(pr.cost, 4)} ${esc(sursa.moneda)}</b>${inLei(pr.cost)} pe bucată
              ${pr.format ? (pr.format.bucati > 0
                ? ` — din placa furnizorului de ${nrRo(pr.format.l, 0)} × ${nrRo(pr.format.w, 0)} mm ies <b>${pr.format.bucati}</b> ${pr.format.bucati === 1 ? "bucată" : "bucăți"}, cu ${nrRo(pr.format.pierdere * 100, 0)}% pierdere (pe arie netă ar fi ${bani(pr.net, 4)} ${esc(sursa.moneda)})`
                : ` — <span style="color:#b91c1c">placa nu încape în formatul furnizorului (${nrRo(pr.format.l, 0)} × ${nrRo(pr.format.w, 0)} mm)</span>; prețul e socotit pe arie`) : " — socotit pe aria plăcii"}.</div>` : ""}
          <div style="margin-top:10px;overflow-x:auto">${CD.svg(x, { cote: true, latimePx: 900 })}</div>
        </div>`;
      }).join("");
      const calcCost = sursa && sursa.moneda === "EUR" && r.piese.length === 1
        ? ` · <a href="/calculator/cutii?placa_lung=${Math.round(Math.max(r.piese[0].latime, r.piese[0].inaltime))}&amp;placa_lat=${Math.round(Math.min(r.piese[0].latime, r.piese[0].inaltime))}&amp;pret_carton=${Math.round(sursa.pret_m2 * 1000 * 100) / 100}">Calculează costul complet al cutiei (manoperă, tipar, transport)</a>` : "";
      rezultat = `
        <div class="detail-box" data-rezultat style="margin-top:14px">
          <div style="font-size:16px;font-weight:600">${esc(r.model.nume)}${r.branding ? " · cu branding" : " · fără branding"}</div>
          <div class="detail-grid" style="margin-top:8px">
            <div><div class="k">Interior</div><span data-interior>${nrRo(r.interior.L)} × ${nrRo(r.interior.W)} × ${nrRo(r.interior.H)} mm</span></div>
            <div><div class="k">Exterior (aproximativ)</div><span data-exterior>${nrRo(r.exterior.L)} × ${nrRo(r.exterior.W)} × ${nrRo(r.exterior.H)} mm</span></div>
            <div><div class="k">Carton</div>${esc(p.carton)} · ${nrRo(r.grosime)} mm</div>
            <div><div class="k">${r.piese.length > 1 ? "Plăci necesare" : "Placa necesară"}</div><span data-placa>${r.piese.map((x) => `${nrRo(x.latime)} × ${nrRo(x.inaltime)} mm`).join(" + ")}</span> · ${nrRo(arieTotal, 4)} m²</div>
          </div>
          <div data-pret style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border,#e5e7eb)">
            ${sursa
              ? `<div><span class="k">Prețul cartonului pe cutie</span> <b style="font-size:18px">${bani(total, 4)} ${esc(sursa.moneda)}</b>${inLei(total)}
                   ${p.cantitate > 0 ? ` · pentru ${nrRo(p.cantitate, 0)} cutii: <b>${bani(total * p.cantitate)} ${esc(sursa.moneda)}</b>${inLei(total * p.cantitate)}, ${nrRo(arieTotal * p.cantitate, 1)} m² de carton` : ""}</div>
                 <div style="color:var(--text-muted);font-size:13px;margin-top:4px">Din: ${esc(sursa.eticheta)} — ${bani(sursa.pret_m2, 4)} ${esc(sursa.moneda)}/m²${sursa.automat ? " (cel mai ieftin rând de carton " + esc(p.carton) + ")" : ""}${sursa.valabil_de_la ? ", listă valabilă din " + esc(String(sursa.valabil_de_la).split("-").reverse().join(".")) : ""}${sursa.moneda !== "RON" && curs && curs.valoare > 0 ? `; curs ${bani(curs.valoare, 4)} lei/${esc(sursa.moneda)}` : ""}${sursa.cantitate_minima ? `; comandă minimă ${nrRo(sursa.cantitate_minima, 0)}` : ""}. E doar cartonul, fără tăiere, tipar, lipire și transport${calcCost}.</div>`
              : `<div class="flash" role="status" style="background:#fdf3d7;border-color:#f0dfa6;color:#7a5200;margin:0">Niciun preț pentru carton ${esc(p.carton)}: nu e niciun rând de tipul ăsta în listele furnizorilor. Alege un rând din listă, scrie prețul de mână sau urcă lista furnizorului de pe fișa lui.</div>`}
          </div>
          ${r.note.map((n) => `<div class="flash" role="status" style="background:#fdf3d7;border-color:#f0dfa6;color:#7a5200;margin:10px 0 0">${esc(n)}</div>`).join("")}
          <div style="margin-top:10px;font-size:13px">${LEGENDA}</div>
          <div style="color:var(--text-muted);font-size:12px;margin-top:6px">${esc(NOTA_MOSTRA)} În fișiere, straturile se numesc TAIERE, BIG și TIPAR; măsurile sunt în milimetri, la scara 1:1.</div>
          ${tinuta ? `<div style="color:var(--text-muted);font-size:12px;margin-top:8px">${tinuta.noua ? "Cutia a intrat în lista de jos" : "Cutia era deja în lista de jos"}, cu denumirea de mai jos. Denumirea e liberă: schimb-o cum vrei, ca s-o găsești la căutare.</div>` : ""}
          <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <a class="btn secondary" href="${RUTA}/fisa?${esc(baza)}" target="_blank" rel="noopener" data-fisa>Fișa cutiei, de tipărit sau salvat ca PDF</a>
            ${tinuta ? `<form method="post" action="${RUTA}/salvate/${tinuta.id}/nume" style="display:flex;gap:6px;align-items:center;margin:0" data-denumire-cutie>
              <input type="hidden" name="inapoi" value="${esc(baza)}">
              <label class="field" style="margin:0"><input type="text" name="nume" maxlength="120" value="${esc(tinuta.nume)}" style="width:300px" aria-label="Denumirea cutiei"></label>
              <button type="submit" class="btn secondary">Schimbă denumirea</button>
            </form>` : ""}
          </div>
        </div>
        ${piese}`;
    }

    const eAdmin = ctx.user.rol === "admin";
    const dataRo = (s) => text(s).slice(0, 10).split("-").reverse().join(".");
    const lista = cateInTotal ? `
      <div class="detail-box" style="margin-top:18px" id="cutii-generate" data-salvate>
        <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:6px">
          <div style="font-weight:600">Cutii generate (${cateInTotal})</div>
          <form method="get" action="${RUTA}#cutii-generate" style="display:flex;gap:6px;align-items:center;margin:0" data-cauta-cutii>
            <label class="field" style="margin:0"><input type="search" name="cauta" value="${esc(cauta)}" maxlength="80" placeholder="caută după denumire sau dimensiuni" style="width:260px" aria-label="Caută în cutiile generate"></label>
            <button type="submit" class="btn secondary small">Caută</button>
            ${cauta ? `<a href="${RUTA}#cutii-generate">toate</a>` : ""}
          </form>
        </div>
        ${salvate.length ? `<div style="overflow-x:auto"><table class="table"><thead><tr><th>Denumire</th><th>Cutia</th><th>Generată de</th><th></th></tr></thead><tbody>
        ${salvate.map((c) => `<tr data-cutie="${c.id}"><td>
            <form method="post" action="${RUTA}/salvate/${c.id}/nume" style="display:flex;gap:6px;align-items:center;margin:0">
              <input type="hidden" name="cauta" value="${esc(cauta)}">
              <label class="field" style="margin:0;flex:1"><input type="text" name="nume" maxlength="120" value="${esc(c.nume)}" style="min-width:220px;width:100%" aria-label="Denumirea cutiei"></label>
              <button type="submit" class="btn secondary small" title="Schimbă denumirea">✓</button>
            </form></td>
          <td><a href="${RUTA}?${esc(c.parametri)}">${esc(c.rezumat || "deschide")}</a></td>
          <td style="white-space:nowrap">${esc(c.autor || "—")} · ${esc(dataRo(c.creat_la))}${c.ultima_la && dataRo(c.ultima_la) !== dataRo(c.creat_la) ? `<div style="color:var(--text-muted);font-size:12px">ultima oară ${esc(dataRo(c.ultima_la))}</div>` : ""}</td>
          <td style="text-align:right">${eAdmin || Number(c.creat_de) === Number(ctx.user.id) ? `<form method="post" action="${RUTA}/salvate/${c.id}/scoate" style="display:inline" onsubmit="return confirm('Scoți cutia asta din listă?')"><button class="btn secondary small" type="submit">scoate</button></form>` : ""}</td></tr>`).join("")}
        </tbody></table></div>${salvate.length === 100 ? '<div style="color:var(--text-muted);font-size:12px;margin-top:6px">Sunt arătate ultimele 100. Caută după denumire ca s-o găsești pe cea veche.</div>' : ""}`
        : `<p style="color:var(--text-muted)" data-nimic-gasit>Nicio cutie cu „${esc(cauta)}” în denumire sau în descriere.</p>`}
      </div>` : "";
    const mesaj = q.salvat === "1" ? '<div class="flash" role="status" >Denumirea e schimbată.</div>' : q.salvat === "0" ? '<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger);">Denumirea nu poate rămâne goală.</div>' : "";

    const body = `
      ${selectorCalculator(RUTA)}
      <p style="color:var(--text-muted);max-width:900px">Alegi modelul, dimensiunile și cartonul — sau scrii pe scurt ce vrea clientul — și primești placa necesară, desenul de tăiat pentru cutter plotter sau matriță și prețul cartonului din lista furnizorului.</p>
      ${mesaj}${formular}${rezultat}${lista}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Generator cutii carton", active: RUTA, body }));
  });

  // Fișierul de tăiat: SVG (milimetri reali) sau DXF.
  router.get("/calculator/generator-cutii/fisier", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const { p } = parametri(Object.assign({}, ctx.query, { citeste: "" }));
    const r = CD.genereaza(p);
    if (!r.ok) return redirect(ctx.res, RUTA + "?" + qs(p));
    const piesa = r.piese[Math.max(0, Math.min(r.piese.length - 1, parseInt(ctx.query.piesa, 10) || 0))];
    const eDxf = text(ctx.query.format) === "dxf";
    const continut = eDxf ? CD.dxf(piesa) : '<?xml version="1.0" encoding="UTF-8"?>\n' + CD.svg(piesa);
    const buf = Buffer.from(continut, "utf8");
    ctx.res.writeHead(200, {
      "Content-Type": eDxf ? "application/dxf" : "image/svg+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${numeFisier(r, piesa, eDxf ? "dxf" : "svg")}"`,
      "Content-Length": buf.length,
      "Cache-Control": "no-store",
    });
    ctx.res.end(buf);
  });

  // Fișa cutiei: o pagină curată, de tipărit sau de salvat ca PDF și trimis
  // clientului ori matrițerului. Fără prețuri — prețul cartonului e al nostru.
  router.get("/calculator/generator-cutii/fisa", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const { p } = parametri(Object.assign({}, ctx.query, { citeste: "" }));
    const r = CD.genereaza(p);
    if (!r.ok) return redirect(ctx.res, RUTA + "?" + qs(p));
    const azi = new Date().toISOString().slice(0, 10).split("-").reverse().join(".");
    const html = `<!doctype html><html lang="ro"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Fișa cutiei ${esc(r.model.cheie)} ${r.interior.L}×${r.interior.W}×${r.interior.H}</title>
      <style>
        @page { size: A4 landscape; margin: 10mm; }
        body { font: 12px Arial, Helvetica, sans-serif; color: #111; margin: 16px; }
        .cap { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #000; padding-bottom: 8px; }
        table { border-collapse: collapse; margin-top: 10px; } td { padding: 3px 14px 3px 0; vertical-align: top; } td.k { color: #555; }
        .piesa { margin-top: 12px; page-break-inside: avoid; } .piesa svg { width: 100%; height: auto; max-height: 150mm; }
        .nota { color: #555; font-size: 10.5px; margin-top: 8px; }
        .bara { margin-bottom: 12px; } @media print { .bara { display: none; } body { margin: 0; } }
      </style></head><body>
      <div class="bara"><button onclick="window.print()">Tipărește / salvează ca PDF</button></div>
      <div class="cap">${SIGLA.logo({ culoare: "#000", inaltime: 34 })}<div style="text-align:right"><b>Fișa cutiei</b><br>${esc(azi)}</div></div>
      <table>
        <tr><td class="k">Model</td><td><b>${esc(r.model.nume)}</b></td></tr>
        ${p.descriere ? `<tr><td class="k">Descriere</td><td>${esc(p.descriere)}</td></tr>` : ""}
        <tr><td class="k">Dimensiuni interioare</td><td>${nrRo(r.interior.L)} × ${nrRo(r.interior.W)} × ${nrRo(r.interior.H)} mm (lungime × lățime × înălțime)</td></tr>
        <tr><td class="k">Dimensiuni exterioare</td><td>aprox. ${nrRo(r.exterior.L)} × ${nrRo(r.exterior.W)} × ${nrRo(r.exterior.H)} mm</td></tr>
        <tr><td class="k">Carton</td><td>${esc(CD.carton(p.carton).nume)}, ${nrRo(r.grosime)} mm</td></tr>
        <tr><td class="k">Branding</td><td>${r.branding ? "cu sigla Cash Machine" : "fără"}</td></tr>
        <tr><td class="k">${r.piese.length > 1 ? "Plăci" : "Placă"}</td><td>${r.piese.map((x) => `${r.piese.length > 1 ? esc(x.nume) + ": " : ""}${nrRo(x.latime)} × ${nrRo(x.inaltime)} mm (${nrRo(x.arie, 4)} m²)`).join("; ")}</td></tr>
        ${p.cantitate > 0 ? `<tr><td class="k">Cantitate</td><td>${nrRo(p.cantitate, 0)} cutii</td></tr>` : ""}
      </table>
      ${r.piese.map((x) => `<div class="piesa">${r.piese.length > 1 ? `<b>${esc(x.nume)}</b>` : ""}${CD.svg(x, { cote: true, latimePx: 1000 })}</div>`).join("")}
      <div style="margin-top:8px">${LEGENDA}</div>
      <div class="nota">${esc(NOTA_MOSTRA)} Desenul e văzut dinspre fața tipărită (exteriorul cutiei).</div>
      </body></html>`;
    send(ctx.res, 200, html);
  });

  // Denumirea e liberă și o poate schimba oricine vede generatorul.
  router.post("/calculator/generator-cutii/salvate/:id/nume", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = ctx.body || {};
    const id = parseInt(ctx.params.id, 10);
    const nume = text(b.nume).slice(0, 120);
    // Înapoi de unde a venit: la cutia deschisă sau la listă, cu căutarea ei.
    let inapoi = "";
    if (text(b.inapoi)) { const brut = {}; for (const [k, v] of new URLSearchParams(text(b.inapoi))) brut[k] = v; inapoi = qs(parametri(Object.assign(brut, { citeste: "" })).p) + "&"; }
    else if (text(b.cauta)) inapoi = "cauta=" + encodeURIComponent(text(b.cauta).slice(0, 80)) + "&";
    if (nume) await db.prepare("UPDATE cutii_generate SET nume = ? WHERE id = ? AND activa = 1").run(nume, id).catch(() => null);
    redirect(ctx.res, `${RUTA}?${inapoi}salvat=${nume ? 1 : 0}${text(b.inapoi) ? "" : "#cutii-generate"}`);
  });

  router.post("/calculator/generator-cutii/salvate/:id/scoate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = parseInt(ctx.params.id, 10);
    const c = await db.prepare("SELECT id, creat_de FROM cutii_generate WHERE id = ?").get(id).catch(() => null);
    if (c && (ctx.user.rol === "admin" || Number(c.creat_de) === Number(ctx.user.id))) {
      await db.prepare("UPDATE cutii_generate SET activa = 0 WHERE id = ?").run(id).catch(() => null);
    }
    redirect(ctx.res, RUTA);
  });
}

module.exports = { register, parametri, qs, pretPiesa, sursaPret, tineMinte, cheieCutie, RUTA };
