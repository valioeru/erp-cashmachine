"use strict";
// Listele de prețuri ale unui furnizor — pagina de pe fișa partenerului.
//
// CEREREA LUI VALI, 02.12.2026: „să facem și la partener, dacă e furnizor,
// posibilitatea de a urca o listă de prețuri". Logica stă în
// lib/liste-preturi.js; aici sunt doar pagina și formularele.
//
// Rutele sunt sub /parteneri/:id/preturi, deci le vede cine vede partenerii.

const db = require("../lib/db");
const LP = require("../lib/liste-preturi");
const CD = require("../lib/cutie-desfasurata");
const IU = require("../lib/import-utils");
const { esc, layout } = require("../lib/render");
const { send, redirect } = require("../lib/router");

const eFurnizor = (p) => p && ["furnizor", "ambele"].includes(String(p.tip));
const nrRo = (v, z) => (v === null || v === undefined || v === "" ? "—" : Number(v).toLocaleString("ro-RO", { minimumFractionDigits: 0, maximumFractionDigits: z === undefined ? 2 : z }));
// Prețul cum e scris în listă: două zecimale, până la patru când le are.
const pret = (v) => Number(v).toLocaleString("ro-RO", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

async function partenerul(ctx) {
  const id = parseInt(ctx.params.id, 10);
  if (!(id > 0)) return null;
  return db.prepare("SELECT id, nume, tip FROM parteneri WHERE id = ?").get(id).catch(() => null);
}

// Blocul scurt de pe fișa partenerului (doar la furnizori).
async function blocPeFisa(partener) {
  if (!eFurnizor(partener)) return "";
  const liste = await LP.alePartenerului(partener.id);
  const ce = liste.length
    ? liste.slice(0, 3).map((l) => `${esc(l.nume)} <span style="color:var(--text-muted)">(${Number(l.randuri)} rânduri, din ${esc(String(l.valabil_de_la || "").split("-").reverse().join("."))})</span>`).join(" · ")
    : '<span style="color:var(--text-muted)">nicio listă urcată</span>';
  return `<div id="liste-preturi" data-liste-preturi style="margin-top:12px;font-size:13px">
    <div style="font-weight:600;margin-bottom:4px">Liste de prețuri (${liste.length})</div>
    <div>${ce}</div>
    <div style="margin-top:6px"><a class="btn secondary small" href="/parteneri/${partener.id}/preturi">${liste.length ? "Deschide listele de prețuri" : "+ Urcă o listă de prețuri"}</a></div>
  </div>`;
}

function register(router) {
  router.get("/parteneri/:id/preturi", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await partenerul(ctx);
    if (!p) return redirect(ctx.res, "/parteneri");
    const liste = await LP.alePartenerului(p.id);
    const q = ctx.query || {};
    const mesaj = q.eroare
      ? `<div class="flash flash-rosu" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger);">${esc(q.eroare)}</div>`
      : q.ok === "urcata" ? `<div class="flash" role="status" >Lista e urcată: ${esc(q.randuri || "")} rânduri citite${q.carton ? `, din care ${esc(q.carton)} de carton` : ""}${Number(q.sarite) > 0 ? `; ${esc(q.sarite)} rânduri fără denumire sau fără preț au fost sărite` : ""}.</div>`
      : q.ok === "rand" ? '<div class="flash" role="status" >Rândul e adăugat.</div>'
      : q.ok === "rand_scos" ? '<div class="flash" role="status" >Rândul e scos.</div>'
      : q.ok === "scoasa" ? '<div class="flash" role="status" >Lista e scoasă din folosință.</div>'
      : "";

    let tabele = "";
    for (const l of liste) {
      const linii = await LP.liniile(l.id);
      const randuri = linii.map((x) => `<tr data-linie="${x.id}">
          <td>${esc(x.denumire)}${x.cod ? ` <span style="color:var(--text-muted)">· ${esc(x.cod)}</span>` : ""}${x.observatii ? `<div style="color:var(--text-muted);font-size:12px">${esc(x.observatii)}</div>` : ""}</td>
          <td style="text-align:right;white-space:nowrap">${pret(x.pret)} ${esc(x.moneda || "")}${x.um ? " / " + esc(x.um) : ""}</td>
          <td>${Number(x.e_carton) ? `${esc(x.tip_carton || "carton")}${x.grosime_mm ? " · " + nrRo(x.grosime_mm, 1) + " mm" : ""}${x.lungime_mm ? " · " + nrRo(x.lungime_mm, 0) + "×" + nrRo(x.latime_mm, 0) : ""}` : ""}</td>
          <td style="text-align:right;white-space:nowrap">${Number(x.e_carton) ? (x.pret_m2 ? pret(x.pret_m2) + " " + esc(x.moneda || "") + "/m²" : '<span style="color:#b45309" title="Prețul nu e pe m², pe 1000 m² sau pe placă cu format cunoscut, deci nu se poate aduce la m².">necalculat</span>') : ""}</td>
          <td style="text-align:right"><form method="post" action="/parteneri/${p.id}/preturi/${l.id}/linie/${x.id}/scoate" style="display:inline" onsubmit="return confirm('Scoți rândul ăsta din listă?')"><button class="btn secondary small" type="submit">scoate</button></form></td>
        </tr>`).join("");
      tabele += `<div class="detail-box" data-lista="${l.id}" style="margin-top:14px">
        <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:baseline;justify-content:space-between">
          <div><b>${esc(l.nume)}</b> <span style="color:var(--text-muted)">· valabilă din ${esc(String(l.valabil_de_la || "").split("-").reverse().join("."))} · urcată de ${esc(l.creat_de_nume || "—")} · ${Number(l.randuri)} rânduri, ${Number(l.randuri_carton)} de carton</span></div>
          <div>${l.fisier_nume ? `<a class="btn secondary small" href="/parteneri/${p.id}/preturi/${l.id}/fisier">Fișierul original (${esc(l.fisier_nume)})</a> ` : ""}
            <form method="post" action="/parteneri/${p.id}/preturi/${l.id}/scoate" style="display:inline" onsubmit="return confirm('Scoți lista asta din folosință? Generatorul de cutii nu mai ia prețuri din ea.')"><button class="btn secondary small" type="submit">Scoate lista</button></form></div>
        </div>
        <div style="overflow-x:auto"><table class="table" style="margin-top:8px">
          <thead><tr><th>Denumire</th><th style="text-align:right">Preț</th><th>Carton</th><th style="text-align:right">Preț pe m²</th><th></th></tr></thead>
          <tbody>${randuri || '<tr><td colspan="5" style="color:var(--text-muted)">Niciun rând încă.</td></tr>'}</tbody>
        </table></div>
        <form method="post" action="/parteneri/${p.id}/preturi/${l.id}/linie" style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-top:8px">
          <label class="field" style="margin:0;flex:1;min-width:200px"><span>Denumire</span><input type="text" name="denumire" required maxlength="300" style="width:100%" placeholder="ex. Carton ondulat BC 5 straturi"></label>
          <label class="field" style="margin:0"><span>Tip carton</span><select name="tip_carton"><option value="">— nu e carton / din denumire —</option>${CD.CARTOANE.map((c) => `<option value="${c.cheie}">${esc(c.nume)}</option>`).join("")}</select></label>
          <label class="field" style="margin:0"><span>Preț</span><input type="text" name="pret" required inputmode="decimal" style="width:90px"></label>
          <label class="field" style="margin:0"><span>Monedă</span><select name="moneda">${LP.MONEDE.map((m) => `<option>${m}</option>`).join("")}</select></label>
          <label class="field" style="margin:0"><span>Pe</span><select name="um"><option value="m2">m²</option><option value="1000 m2">1000 m²</option><option value="buc">placă (bucată)</option><option value="kg">kg</option><option value="">altceva</option></select></label>
          <label class="field" style="margin:0"><span>Placă: lungime, mm</span><input type="text" name="lungime" inputmode="numeric" style="width:110px"></label>
          <label class="field" style="margin:0"><span>lățime, mm</span><input type="text" name="latime" inputmode="numeric" style="width:110px"></label>
          <button type="submit" class="btn secondary small">+ Adaugă rând</button>
        </form>
      </div>`;
    }

    const body = `
      <p><a href="/parteneri/${p.id}">← ${esc(p.nume)}</a></p>
      ${mesaj}
      ${eFurnizor(p) ? "" : '<div class="flash" role="status" style="background:#fdf3d7;border-color:#f0dfa6;color:#7a5200;">Partenerul ăsta e trecut doar ca și client. Listele de prețuri sunt pentru furnizori; dacă e și furnizor, schimbă-i tipul din fișă.</div>'}
      <div class="detail-box">
        <div style="font-weight:600;margin-bottom:6px">Urcă o listă de prețuri</div>
        <form method="post" action="/parteneri/${p.id}/preturi" enctype="multipart/form-data" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end">
          <label class="field" style="margin:0"><span>Numele listei</span><input type="text" name="nume" maxlength="120" placeholder="ex. Carton, decembrie 2026" style="width:240px"></label>
          <label class="field" style="margin:0"><span>Valabilă din</span><input type="date" name="valabil_de_la" value="${new Date().toISOString().slice(0, 10)}"></label>
          <label class="field" style="margin:0"><span>Moneda, dacă nu scrie în fișier</span><select name="moneda">${LP.MONEDE.map((m) => `<option>${m}</option>`).join("")}</select></label>
          <label class="field" style="margin:0"><span>Fișierul (Excel sau CSV)</span><input type="file" name="fisier" accept=".xlsx,.xls,.csv,.txt"></label>
          <button type="submit" class="btn">Urcă lista</button>
        </form>
        <div style="color:var(--text-muted);font-size:12px;margin-top:6px">
          Fișierul trebuie să aibă un cap de tabel cu cel puțin „Denumire” și „Preț”. Se mai citesc, dacă există: cod, UM, monedă, grosime, lungime, lățime, format, cantitate minimă, observații.
          Rândurile de carton ondulat sunt recunoscute după denumire (carton, ondulat, CO3/CO5, tip B, C, E, EB, BC) și li se calculează prețul pe m² când prețul e pe m², pe 1000 m² sau pe placă cu format cunoscut.
          Fără fișier se face o listă goală, în care adaugi rândurile de mână. Fișierul original rămâne atașat.
        </div>
      </div>
      ${tabele || '<p style="color:var(--text-muted);margin-top:14px">Nicio listă de prețuri încă.</p>'}
      <p style="margin-top:14px"><a href="/calculator/generator-cutii">Generatorul de cutii de carton</a> ia prețul cartonului din cea mai nouă listă a fiecărui furnizor.</p>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Liste de prețuri — " + p.nume, active: "/parteneri", body }));
  });

  router.post("/parteneri/:id/preturi", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await partenerul(ctx);
    if (!p) return redirect(ctx.res, "/parteneri");
    const b = ctx.body || {};
    const inapoi = (e) => redirect(ctx.res, `/parteneri/${p.id}/preturi?eroare=${encodeURIComponent(e)}`);
    const f = ((b.__files || {}).fisier || [])[0];
    let linii = [], sarite = 0, fisier = null;
    if (f && f.data && f.data.length) {
      if (f.data.length > LP.MAX_FISIER) return inapoi("Fișierul e prea mare (cel mult 8 MB).");
      let rows;
      try { rows = IU.parseFisier(f.filename || "", f.data); } catch (e) { return inapoi(e.message); }
      const r = LP.citeste(rows, String(b.moneda || "EUR").toUpperCase());
      if (!r.ok) return inapoi(r.eroare);
      linii = r.linii; sarite = r.sarite;
      fisier = { nume: f.filename || "lista", tip: f.contentType || f.type || "application/octet-stream", data: f.data };
    }
    const nume = String(b.nume || "").trim() || (fisier ? String(fisier.nume).replace(/\.[a-z0-9]+$/i, "") : "Listă de prețuri");
    await LP.adauga({ partenerId: p.id, nume, valabilDeLa: b.valabil_de_la, fisier, linii, user: ctx.user });
    redirect(ctx.res, `/parteneri/${p.id}/preturi?ok=urcata&randuri=${linii.length}&carton=${linii.filter((l) => l.e_carton).length}&sarite=${sarite}`);
  });

  router.post("/parteneri/:id/preturi/:lista/linie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await partenerul(ctx);
    const lid = parseInt(ctx.params.lista, 10);
    const l = p && (await db.prepare("SELECT id FROM liste_preturi WHERE id = ? AND partener_id = ? AND activa = 1").get(lid, p.id).catch(() => null));
    if (!l) return redirect(ctx.res, "/parteneri");
    const r = LP.dinFormular(ctx.body || {});
    if (!r.ok) return redirect(ctx.res, `/parteneri/${p.id}/preturi?eroare=${encodeURIComponent(r.eroare)}`);
    const n = await db.prepare("SELECT COALESCE(MAX(ordine), 0) AS n FROM liste_preturi_linii WHERE lista_id = ?").get(lid).catch(() => ({ n: 0 }));
    await LP.scrieLinie(lid, r.linie, Number(n.n) + 1);
    redirect(ctx.res, `/parteneri/${p.id}/preturi?ok=rand`);
  });

  router.post("/parteneri/:id/preturi/:lista/linie/:linie/scoate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await partenerul(ctx);
    if (!p) return redirect(ctx.res, "/parteneri");
    await db.prepare("DELETE FROM liste_preturi_linii WHERE id = ? AND lista_id IN (SELECT id FROM liste_preturi WHERE id = ? AND partener_id = ?)")
      .run(parseInt(ctx.params.linie, 10), parseInt(ctx.params.lista, 10), p.id).catch(() => null);
    redirect(ctx.res, `/parteneri/${p.id}/preturi?ok=rand_scos`);
  });

  router.post("/parteneri/:id/preturi/:lista/scoate", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const p = await partenerul(ctx);
    if (!p) return redirect(ctx.res, "/parteneri");
    await LP.scoate(p.id, parseInt(ctx.params.lista, 10)).catch(() => null);
    redirect(ctx.res, `/parteneri/${p.id}/preturi?ok=scoasa`);
  });

  router.get("/parteneri/:id/preturi/:lista/fisier", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const o = await db.prepare("SELECT fisier, fisier_nume, fisier_tip FROM liste_preturi WHERE id = ? AND partener_id = ?")
      .get(parseInt(ctx.params.lista, 10), parseInt(ctx.params.id, 10)).catch(() => null);
    if (!o || !o.fisier) return redirect(ctx.res, `/parteneri/${parseInt(ctx.params.id, 10) || ""}/preturi`);
    const buf = Buffer.from(o.fisier, "base64");
    ctx.res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${String(o.fisier_nume || "lista").replace(/[^\w.\-]/g, "_")}"`,
      "Content-Length": buf.length,
      "X-Content-Type-Options": "nosniff",
    });
    ctx.res.end(buf);
  });
}

module.exports = { register, blocPeFisa, eFurnizor };
