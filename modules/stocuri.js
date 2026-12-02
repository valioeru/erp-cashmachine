"use strict";
const db = require("../lib/db");
const { SUB_STOC } = require("../lib/stoc");
const STOC = require("../lib/stoc");
const { registerCrud } = require("../lib/crud");
const { esc, money, layout, table, actionLinks, pretLei } = require("../lib/render");
const { send, redirect } = require("../lib/router");
// Prețul scris în lei sau în valută, cu cursul lui (Vali, 17.11.2026).
const PV = require("../lib/pret-valuta");

function register(router) {
  // Gestiune depozite (CRUD generic)
  registerCrud(router, {
    path: "/depozite",
    table: "depozite",
    title: "Depozite",
    singular: "depozit",
    fields: [
      { name: "denumire", label: "Denumire depozit", required: true },
      { name: "locatie", label: "Locație" },
      // Vali, 02.12.2026: gestiunile cu piese de barcă etc. nu se mai văd în
      // stocuri. De aici se ascunde sau se arată la loc oricare (lib/stoc.js).
      { name: "ascuns", label: "În paginile de stoc", type: "select", options: [{ value: "0", label: "se vede" }, { value: "1", label: "ascunsă (piese de barcă etc.)" }] },
    ],
  });

  router.get("/stocuri", async (ctx) => {
    // Lista de stoc are mii de randuri, cate unul pe produs si depozit. Fara
    // filtre, singura cale sa afli cat ai dintr-o marfa era Ctrl+F in pagina —
    // si aia merge doar pe ce a apucat sa se incarce. Vali, 26.10.2026:
    // „search pe o marfa plus filtre pe depozite etc".
    const cauta = String(ctx.query.q || "").trim();
    const depozitId = parseInt(ctx.query.depozit, 10) || 0;
    const doarAlerta = String(ctx.query.alerta || "") === "1";
    // Gestiunile ascunse (depozite.ascuns) nu apar decât la cerere: cu
    // „arată și gestiunile ascunse" sau când e aleasă chiar una dintre ele.
    const cuAscunse = String(ctx.query.ascunse || "") === "1";

    const unde = [];
    const args = [];
    if (cauta) {
      unde.push("(p.denumire ILIKE ? OR p.cod ILIKE ?)");
      args.push(`%${cauta}%`, `%${cauta}%`);
    }
    if (depozitId) {
      unde.push("d.id = ?");
      args.push(depozitId);
    }
    // „Sub stoc minim" se filtreaza in SQL, nu dupa ce s-au adus randurile:
    // altfel ar fi aratat doar alertele dintre primele cateva mii de randuri.
    if (doarAlerta) unde.push("COALESCE(s.stoc, 0) <= COALESCE(p.stoc_minim, 0)");
    if (!cuAscunse && !depozitId) unde.push(STOC.VIZIBIL);
    const clauza = unde.length ? "WHERE " + unde.join(" AND ") : "";

    const stocCurent = await db
      .prepare(
        `SELECT p.id AS produs_id, p.denumire, p.cod, p.unitate_masura, p.stoc_minim, d.denumire AS depozit,
                COALESCE(s.stoc, 0) AS stoc
         FROM ${SUB_STOC} s
         JOIN produse p ON p.id = s.produs_id
         JOIN depozite d ON d.id = s.depozit_id
         ${clauza}
         ORDER BY p.denumire
         LIMIT 2000`
      )
      .all(...args);

    const toateDepozitele = await db.prepare("SELECT id, denumire, COALESCE(ascuns, 0) AS ascuns FROM depozite ORDER BY denumire").all();
    const ascunse = toateDepozitele.filter((d) => Number(d.ascuns) === 1);
    const depozite = toateDepozitele.filter((d) => cuAscunse || Number(d.ascuns) !== 1 || Number(d.id) === depozitId);

    // Mișcările urmează aceleași filtre: dacă te uiți la o marfă, vrei să vezi
    // mișcările ei, nu ultimele 40 din toată firma.
    const undeM = [];
    const argsM = [];
    if (cauta) {
      undeM.push("(p.denumire ILIKE ? OR p.cod ILIKE ?)");
      argsM.push(`%${cauta}%`, `%${cauta}%`);
    }
    if (depozitId) {
      undeM.push("d.id = ?");
      argsM.push(depozitId);
    }
    if (!cuAscunse && !depozitId) undeM.push(STOC.VIZIBIL);
    const miscari = await db
      .prepare(
        `SELECT m.*, p.denumire AS produs, d.denumire AS depozit
         FROM miscari_stoc m
         JOIN produse p ON p.id = m.produs_id
         JOIN depozite d ON d.id = m.depozit_id
         ${undeM.length ? "WHERE " + undeM.join(" AND ") : ""}
         ORDER BY m.id DESC LIMIT 40`
      )
      .all(...argsM);

    const totalStoc = stocCurent.reduce((s, r) => s + Number(r.stoc || 0), 0);
    const subMinim = stocCurent.filter((r) => Number(r.stoc) <= Number(r.stoc_minim || 0)).length;
    const filtre = `
      <form class="filtre" method="get" action="/stocuri">
        <input type="search" name="q" value="${esc(cauta)}" autofocus
               style="min-width:260px;flex:1 1 320px" placeholder="Caută o marfă după denumire sau cod…">
        <select name="depozit" onchange="this.form.submit()">
          <option value="">Toate depozitele</option>
          ${depozite
            .map((d) => `<option value="${d.id}"${depozitId === Number(d.id) ? " selected" : ""}>${esc(d.denumire)}</option>`)
            .join("")}
        </select>
        <label style="display:flex;align-items:center;gap:6px;font-size:13px">
          <input type="checkbox" name="alerta" value="1"${doarAlerta ? " checked" : ""} onchange="this.form.submit()">
          doar sub stoc minim
        </label>
        <button class="btn small" type="submit">Caută</button>
        ${cuAscunse ? '<input type="hidden" name="ascunse" value="1">' : ""}
        ${cauta || depozitId || doarAlerta ? `<a class="link-btn" href="/stocuri">Șterge filtrele</a>` : ""}
      </form>
      ${ascunse.length
        ? `<p data-gestiuni-ascunse style="margin:-4px 0 8px;font-size:12px;color:var(--text-muted)">${cuAscunse
            ? `Se văd și gestiunile ascunse: ${esc(ascunse.map((d) => d.denumire).join(", "))}. <a href="/stocuri">Ascunde-le la loc</a>`
            : `${ascunse.length === 1 ? "O gestiune e ascunsă" : ascunse.length + " gestiuni sunt ascunse"} din stocuri (${esc(ascunse.map((d) => d.denumire).join(", "))}). <a href="/stocuri?ascunse=1">Arată-le</a> · se schimbă din <a href="/depozite">Depozite</a>.`}</p>`
        : ""}
      <p style="margin:-6px 0 10px;font-size:13px;color:var(--text-muted)">
        ${stocCurent.length}${stocCurent.length === 2000 ? "+" : ""}
        ${stocCurent.length === 1 ? "rând" : "rânduri"},
        ${totalStoc.toLocaleString("ro-RO", { maximumFractionDigits: 3 })} bucăți în total,
        ${subMinim} sub stoc minim.
      </p>`;

    const body = `
      <div class="toolbar">
        <a href="/stocuri/miscare/nou" class="btn">+ Mișcare de stoc</a>
        <a href="/depozite" class="btn secondary">Gestionează depozite</a>
      </div>
      <h2>Stoc curent pe depozite</h2>
      ${filtre}
      ${table(
        ["Produs", "Depozit", "Cantitate", "UM", "Alertă"],
        stocCurent.map((r) => [
          esc(r.denumire),
          esc(r.depozit),
          r.stoc,
          esc(r.unitate_masura),
          Number(r.stoc) <= Number(r.stoc_minim || 0)
            ? '<span class="badge rosu">sub stoc minim</span>'
            : '<span class="badge verde">ok</span>',
        ])
      )}
      <h2>Ultimele mișcări de stoc${cauta || depozitId ? " — pentru ce ai filtrat" : ""}</h2>
      ${table(
        ["Data", "Produs", "Depozit", "Tip", "Cantitate", "Preț unitar", "Document", "Acțiuni"],
        miscari.map((m) => [
          esc(m.data),
          esc(m.produs),
          esc(m.depozit),
          m.tip === "intrare" ? '<span class="badge verde">intrare</span>' : '<span class="badge rosu">ieșire</span>',
          m.cantitate,
          pretLei(m.pret_unitar),
          esc(m.document_ref),
          actionLinks([
            { href: `/stocuri/miscare/${m.id}/sterge`, label: "Șterge", method: "post", danger: true, confirm: "Ștergi această mișcare de stoc?" },
          ]),
        ])
      )}
    `;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Stocuri & inventar", active: "/stocuri", body }));
  });

  router.get("/stocuri/miscare/nou", async (ctx) => {
    // Fără produsele parcate; cele cu cod vechi fără stoc poartă eticheta în denumire (lib/cod-vechi.js).
    const produse = (await require("../lib/cod-vechi").pentruAles(await db.prepare("SELECT id, denumire FROM produse WHERE activ = 1 ORDER BY denumire").all())).map((p) => Object.assign(p, { denumire: require("../lib/cod-vechi").cuEticheta(p.denumire, p) }));
    const depozite = await db.prepare("SELECT id, denumire FROM depozite ORDER BY denumire").all();
    if (produse.length === 0 || depozite.length === 0) {
      return send(
        ctx.res,
        200,
        layout({ user: ctx.user,
          title: "Mișcare de stoc nouă",
          active: "/stocuri",
          body: `<p>Adaugă mai întâi cel puțin un <a href="/produse/nou">produs</a> și un <a href="/depozite/nou">depozit</a>.</p>`,
        })
      );
    }
    const body = `<form method="post" action="/stocuri/miscare" class="form">
      <label class="field"><span>Produs</span>
        <select name="produs_id" required>${produse.map((p) => `<option value="${p.id}">${esc(p.denumire)}</option>`).join("")}</select>
      </label>
      <label class="field"><span>Depozit</span>
        <select name="depozit_id" required>${depozite.map((d) => `<option value="${d.id}">${esc(d.denumire)}</option>`).join("")}</select>
      </label>
      <label class="field"><span>Tip mișcare</span>
        <select name="tip" required><option value="intrare">Intrare (achiziție / recepție)</option><option value="iesire">Ieșire (vânzare / consum)</option></select>
      </label>
      <label class="field"><span>Cantitate</span><input type="number" step="0.01" name="cantitate" required></label>
      <label class="field"><span>Preț unitar (<span data-pv-um>lei</span>)</span><input type="text" inputmode="decimal" name="pret_unitar" data-pv-pret autocomplete="off"></label>
      ${PV.camp(ctx.query || {}, { eticheta: "Prețul e scris în" })}
      <label class="field"><span>Document referință</span><input type="text" name="document_ref" placeholder="ex: NIR 123 / Factură 456"></label>
      <label class="field"><span>Observații</span><textarea name="observatii" rows="2"></textarea></label>
      <div class="form-actions">
        <button type="submit" class="btn">Salvează mișcarea</button>
        <a href="/stocuri" class="btn secondary">Renunță</a>
      </div>
    </form>
    ${PV.script(await PV.bnrAzi(require("./curs").laZiua))}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Mișcare de stoc nouă", active: "/stocuri", body: (ctx.query && ctx.query.eroare ? `<div class="flash flash-rosu" role="alert">${esc(String(ctx.query.eroare))}</div>` : "") + body }));
  });

  router.post("/stocuri/miscare", async (ctx) => {
    const { produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, observatii } = ctx.body;
    // Prețul se poate scrie și în valută (lib/pret-valuta.js): în mișcare
    // rămâne în lei, la cursul ales, iar observațiile țin minte din ce s-a făcut.
    const scris = Number(String(pret_unitar || "").trim().replace(",", "."));
    const pret = Number.isFinite(scris) && scris > 0 ? scris : 0;
    const valuta = pret > 0 ? await PV.dinFormular(ctx.body, require("./curs").laZiua) : PV.LEI;
    if (!valuta.ok) return redirect(ctx.res, `/stocuri/miscare/nou?eroare=${encodeURIComponent(valuta.eroare)}`);
    const nota = pret > 0 ? PV.nota(pret, valuta) : "";
    await db
      .prepare(
        `INSERT INTO miscari_stoc (produs_id, depozit_id, tip, cantitate, pret_unitar, document_ref, observatii)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(produs_id, depozit_id, tip, Number(cantitate || 0), pret > 0 ? PV.inLei(pret, valuta) : 0, document_ref || "", [String(observatii || "").trim(), nota ? "preț: " + nota : ""].filter(Boolean).join(" · "));
    redirect(ctx.res, "/stocuri");
  });

  router.post("/stocuri/miscare/:id/sterge", async (ctx) => {
    await db.prepare("DELETE FROM miscari_stoc WHERE id = ?").run(ctx.params.id);
    redirect(ctx.res, "/stocuri");
  });
}

module.exports = { register };
