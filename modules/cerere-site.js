"use strict";
// Ruta prin care site-ul cashmachine.ro trimite cererile din formular.
// Tot ce face stă în lib/cerere-site.js.
const db = require("../lib/db");
const cerere = require("../lib/cerere-site");

function register(router) {
  router.post("/api/cerere-site", async (ctx) => {
    const raspunde = (cod, obj) => {
      ctx.res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8" });
      ctx.res.end(JSON.stringify(obj));
    };
    if (!cerere.cheieBuna(ctx.req.headers["x-cheie-site"])) return raspunde(403, { ok: false, eroare: "refuzat" });
    try {
      const r = await cerere.primeste(db, ctx.body || {});
      return raspunde(r.ok ? 200 : 400, r.ok ? { ok: true, task: r.task } : r);
    } catch (e) {
      console.error("[cerere-site]", e.message);
      return raspunde(500, { ok: false, eroare: "nu s-a putut scrie" });
    }
  });
}

module.exports = { register };
