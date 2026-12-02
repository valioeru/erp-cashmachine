"use strict";
// Anunțurile pop-up ale omului autentificat (lib/anunturi.js): pagina le cere
// de aici și tot aici spune că au fost văzute. Fiecare își vede doar pe ale lui.

const AN = require("../lib/anunturi");

function json(res, cod, obiect) {
  const corp = JSON.stringify(obiect);
  res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(corp) });
  res.end(corp);
}

function register(router) {
  router.get("/anunturi/ale-mele", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { anunturi: [] });
    const r = await AN.nevazute(ctx.user.id);
    json(ctx.res, 200, { anunturi: r.map((a) => ({ id: Number(a.id), titlu: a.titlu, mesaj: a.mesaj || "", legatura: AN.legaturaBuna(a.legatura), eticheta_legatura: a.eticheta_legatura || "", creat_la: a.creat_la || "" })) });
  });

  router.post("/anunturi/:id/vazut", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { ok: false });
    await AN.vazut(ctx.user.id, parseInt(ctx.params.id, 10)).catch(() => null);
    json(ctx.res, 200, { ok: true });
  });
}

module.exports = { register };
