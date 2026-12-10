"use strict";
// Bonul de consum intern de pe comandă (lib/bon-consum.js).
const BC = require("../lib/bon-consum");
const { layout } = require("../lib/render");
const { send, redirect } = require("../lib/router");

function register(router) {
  router.post("/comenzi/:id/bon-consum", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = parseInt(ctx.params.id, 10) || 0;
    const r = await BC.emite(id, ctx.body, ctx.user);
    if (!r.ok) return redirect(ctx.res, `/comenzi/${id}?bon_eroare=${encodeURIComponent(r.eroare)}#bon-consum`);
    redirect(ctx.res, `/comenzi/${id}/bon-consum/${r.id}`);
  });
  router.get("/comenzi/:id/bon-consum/:bid", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const b = await BC.unul(ctx.params.bid);
    if (!b || Number(b.comanda_id) !== (parseInt(ctx.params.id, 10) || 0)) return send(ctx.res, 404, layout({ user: ctx.user, title: "Bon de consum", active: "/comenzi", body: "<p>Bonul nu a fost găsit.</p>" }));
    send(ctx.res, 200, BC.pagina(b));
  });
  router.post("/comenzi/:id/bon-consum/:bid/anuleaza", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const id = parseInt(ctx.params.id, 10) || 0;
    const r = await BC.anuleaza(ctx.params.bid, ctx.user);
    redirect(ctx.res, `/comenzi/${id}${r.ok ? "" : "?bon_eroare=" + encodeURIComponent(r.eroare)}#bon-consum`);
  });
}

module.exports = { register };
