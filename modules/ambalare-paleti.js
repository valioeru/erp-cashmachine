"use strict";
// Ambalarea pe comandă și etichetele de palet (lib/ambalare-paleti.js).
//   Producție: blocul de pe pagina etapei (modules/etape-lucru.js) trimite aici.
//   Depozit:   /depozit/ambalare/comanda/:id — aceleași etichete, de retipărit,
//              plus ambalarea mărfii luate din stoc, pe liniile comenzii.
const db = require("../lib/db");
const AP = require("../lib/ambalare-paleti");
const { esc, layout, subnavDepozit } = require("../lib/render");
const { send, redirect } = require("../lib/router");

// Cine ajunge pe paginile astea (Depozit, Producție — lib/auth.js) poate scrie ambalarea.
const poate = (u) => Boolean(u);
const numar = (v) => parseInt(v, 10) || 0;

function register(router) {
  // ---- Salvarea ---------------------------------------------------------------
  router.post("/productie/ambalare/:cp", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const cp = numar(ctx.params.cp);
    const b = ctx.body || {};
    const inapoi = /^\/productie\/[\w\/-]*$/.test(String(b.inapoi || "")) ? String(b.inapoi) : `/productie/${cp}`;
    const r = await AP.salveaza({ productie: cp }, b, ctx.user);
    redirect(ctx.res, `${inapoi}?${r.ok ? "ok=" + encodeURIComponent("Ambalarea e salvată: " + r.socoteala.paleti + (r.socoteala.paleti === 1 ? " palet." : " paleți.")) : "eroare=" + encodeURIComponent(r.eroare)}#ambalare`);
  });
  const inapoiLaComanda = (ctx, comandaId, r) =>
    redirect(ctx.res, `/depozit/ambalare/comanda/${comandaId}?${r.ok ? "ok=" + encodeURIComponent("Ambalarea e salvată.") : "eroare=" + encodeURIComponent(r.eroare)}`);
  router.post("/depozit/ambalare/linie/:linie", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const baza = await AP.dinLinie(ctx.params.linie);
    if (!baza) return redirect(ctx.res, "/depozit/de-livrat");
    if (!poate(ctx.user)) return inapoiLaComanda(ctx, baza.comanda_id, { ok: false, eroare: "Ambalarea o scrie depozitul sau producția." });
    inapoiLaComanda(ctx, baza.comanda_id, await AP.salveaza({ linie: baza.comanda_linie_id }, ctx.body, ctx.user));
  });
  router.post("/depozit/ambalare/productie/:cp", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const baza = await AP.dinProductie(ctx.params.cp);
    if (!baza || !baza.comanda_id) return redirect(ctx.res, "/depozit/de-livrat");
    if (!poate(ctx.user)) return inapoiLaComanda(ctx, baza.comanda_id, { ok: false, eroare: "Ambalarea o scrie depozitul sau producția." });
    inapoiLaComanda(ctx, baza.comanda_id, await AP.salveaza({ productie: baza.comanda_productie_id }, ctx.body, ctx.user));
  });

  // ---- Etichetele: aceeași pagină din producție și din depozit -----------------
  const etichete = async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const a = await AP.una(ctx.params.id);
    if (!a) return send(ctx.res, 404, layout({ user: ctx.user, title: "Etichete paleți", active: "/depozit", body: "<p>Ambalarea nu a fost găsită.</p>" }));
    await AP.notaTiparire(a.id);
    send(ctx.res, 200, AP.paginaEtichete(a, (ctx.query || {}).palet));
  };
  router.get("/productie/ambalare/:id/etichete", etichete);
  router.get("/depozit/ambalare/:id/etichete", etichete);

  // ---- Depozit: ambalarea și etichetele unei comenzi ---------------------------
  router.get("/depozit/ambalare/comanda/:id", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = numar(ctx.params.id);
    const c = await db.prepare("SELECT c.id, c.numar, c.status, p.nume AS client FROM comenzi c LEFT JOIN parteneri p ON p.id = c.partener_id WHERE c.id = ?").get(id).catch(() => null);
    if (!c) return redirect(ctx.res, "/depozit/de-livrat");
    const q = ctx.query || {};
    const scrie = poate(ctx.user);
    const linii = await db.prepare("SELECT id FROM comenzi_linii WHERE comanda_id = ? ORDER BY id").all(id).catch(() => []);
    const productii = await db.prepare("SELECT id FROM comenzi_productie WHERE comanda_id = ? AND status <> 'anulata' ORDER BY id").all(id).catch(() => []);
    const avize = await db.prepare("SELECT id, serie, numar FROM avize WHERE comanda_id = ? AND COALESCE(anulat, 0) = 0 ORDER BY id").all(id).catch(() => []);
    const carduri = [];
    for (const p of productii) {
      const baza = await AP.dinProductie(p.id);
      if (!baza) continue;
      const a = await AP.aProductiei(p.id);
      carduri.push(`<div class="detail-box" data-ambalare-productie="${p.id}" style="margin-bottom:14px;border-left:5px solid #2f5d9c">
        <h3 style="margin:0 0 4px;font-size:16px">${esc(baza.produs)} <span class="badge albastru">din producție · ${esc(baza.productie_numar)}</span></h3>
        <p class="mic" style="margin:0 0 8px;color:var(--text-muted)">${AP.cant(baza.cantitate)} ${esc(baza.um)} comandate în producție</p>
        ${a ? AP.tiparire({ a, caleEtichete: `/depozit/ambalare/${a.id}/etichete` }) : '<p style="margin:0 0 8px">Ambalarea nu e scrisă încă.</p>'}
        ${scrie ? `<details${a ? "" : " open"} style="margin-top:10px"><summary style="cursor:pointer">${a ? "Schimbă ambalarea" : "Scrie ambalarea"}</summary><div style="margin-top:8px">${AP.formular({ actiune: `/depozit/ambalare/productie/${p.id}`, baza, a })}</div></details>` : ""}
      </div>`);
    }
    for (const l of linii) {
      const baza = await AP.dinLinie(l.id);
      if (!baza) continue;
      const a = await AP.aLiniei(l.id);
      carduri.push(`<div class="detail-box" data-ambalare-linie="${l.id}" style="margin-bottom:14px">
        <h3 style="margin:0 0 4px;font-size:16px">${esc(baza.produs)} <span class="badge gri">din stoc</span></h3>
        <p class="mic" style="margin:0 0 8px;color:var(--text-muted)">${AP.cant(baza.cantitate)} ${esc(baza.um)} pe comandă — scrie la „Cantitate” cât pleacă din stoc, dacă restul vine din producție</p>
        ${a ? AP.tiparire({ a, caleEtichete: `/depozit/ambalare/${a.id}/etichete` }) : ""}
        ${scrie ? `<details${a ? "" : ""} style="margin-top:10px"><summary style="cursor:pointer">${a ? "Schimbă ambalarea" : "Scrie ambalarea pentru marfa din stoc"}</summary><div style="margin-top:8px">${AP.formular({ actiune: `/depozit/ambalare/linie/${l.id}`, baza, a })}</div></details>` : ""}
      </div>`);
    }
    const body = `
      ${typeof subnavDepozit === "function" ? subnavDepozit("/depozit/de-livrat", ctx.user) : ""}
      <div class="toolbar"><a class="btn secondary" href="/depozit/de-livrat">← De livrat</a></div>
      <h1 style="margin:6px 0 2px">Ambalare și etichete de palet · comanda ${esc(c.numar || "#" + c.id)}</h1>
      <p style="margin:0 0 12px;color:var(--text-muted)">${esc(c.client || "")}</p>
      ${q.ok ? `<div class="flash" role="status">${esc(String(q.ok))}</div>` : ""}
      ${q.eroare ? `<div class="flash" role="alert" style="background:#f8e5e3;border-color:#efc9c4;color:var(--danger)">${esc(String(q.eroare))}</div>` : ""}
      <p style="max-width:860px">Pentru fiecare produs: modul de ambalare, câte intră într-o cutie/bax și câte cutii/baxuri stau pe palet. Iese câte o etichetă pentru fiecare palet, cu „Palet x din y”. Etichetele scrise în producție se pot retipări de aici; pentru marfa luată din stoc, ambalarea se scrie aici.</p>
      ${carduri.join("") || "<p>Comanda nu are produse.</p>"}
      ${avize.length ? `<div class="detail-box" data-ambalare-avize><h3 style="margin:0 0 6px;font-size:16px">Avizele comenzii (A4, pe imprimanta HP)</h3>${avize.map((a) => `<a class="btn small secondary" target="_blank" href="/avize/${a.id}" style="margin-right:8px">Aviz ${esc(a.serie || "")} ${esc(String(a.numar || ""))}</a>`).join("")}</div>` : ""}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: `Ambalare · ${c.numar || "#" + c.id}`, active: "/depozit", body }));
  });
}

module.exports = { register };
