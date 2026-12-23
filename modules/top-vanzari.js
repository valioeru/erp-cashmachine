"use strict";
// Topul de vânzări al zilei, pentru fereastra de la prima deschidere a ERP-ului
// (lib/top-vanzari.js). Două rute: ce se arată azi și „am văzut".
const T = require("../lib/top-vanzari");

function json(res, cod, obiect) {
  const corp = JSON.stringify(obiect);
  res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(corp) });
  res.end(corp);
}

function register(router) {
  router.get("/top-vanzari/azi.json", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { arata: false });
    // „?proba=proba" / „?proba=final": fereastra de probă, oricând, fără să se noteze ca văzută.
    const proba = ["proba", "final"].includes(String(ctx.query.proba || "")) ? String(ctx.query.proba) : "";
    const d = await T.alZilei(undefined, proba ? proba === "final" : undefined).catch(() => null);
    if (!d) return json(ctx.res, 200, { arata: false, zi: null });
    if (!proba && (await T.aVazut(ctx.user.id, d.zi))) return json(ctx.res, 200, { arata: false, zi: d.zi });
    json(ctx.res, 200, Object.assign({ arata: true }, d));
  });

  router.post("/top-vanzari/vazut", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { ok: false });
    const zi = require("../lib/pontaj").aziRo();
    await T.vazut(ctx.user.id, zi);
    json(ctx.res, 200, { ok: true });
  });
}

module.exports = { register };
