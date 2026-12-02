"use strict";
// Anunțurile pop-up ale omului autentificat (lib/anunturi.js): pagina le cere
// de aici și tot aici spune că au fost văzute. Fiecare își vede doar pe ale lui.

const AN = require("../lib/anunturi");

function json(res, cod, obiect) {
  const corp = JSON.stringify(obiect);
  res.writeHead(cod, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(corp) });
  res.end(corp);
}

const { esc, layout } = require("../lib/render");
const { send, redirect } = require("../lib/router");

function register(router) {
  router.get("/anunturi/ale-mele", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { anunturi: [] });
    // Cu pop-up-urile oprite pagina nu mai primește nimic de arătat, doar
    // numărul de necitite pentru semnul din meniu.
    const popup = await AN.vreaPopup(ctx.user.id);
    const r = popup ? await AN.nevazute(ctx.user.id) : [];
    json(ctx.res, 200, {
      popup,
      necitite: await AN.cateNevazute(ctx.user.id),
      anunturi: r.map((a) => ({ id: Number(a.id), titlu: a.titlu, mesaj: a.mesaj || "", legatura: AN.legaturaBuna(a.legatura), eticheta_legatura: a.eticheta_legatura || "", creat_la: a.creat_la || "" })),
    });
  });

  router.post("/anunturi/:id/vazut", async (ctx) => {
    if (!ctx.user) return json(ctx.res, 401, { ok: false });
    await AN.vazut(ctx.user.id, parseInt(ctx.params.id, 10)).catch(() => null);
    json(ctx.res, 200, { ok: true });
  });

  // Pagina „Notificări": toate, una sub alta, cu data și ora, cele noi sus și
  // însemnate; istoricul rămâne. De aici se pornesc și se opresc pop-up-urile.
  router.get("/notificari", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const popup = await AN.vreaPopup(ctx.user.id);
    const lista = await AN.toate(ctx.user.id, 300);
    const noi = lista.filter((a) => !a.vazut_la).length;
    const q = ctx.query || {};
    const mesaj = q.ok === "popup_da" ? "Pop-up-urile sunt pornite: mesajele noi îți apar peste pagină."
      : q.ok === "popup_nu" ? "Pop-up-urile sunt oprite: mesajele noi se adună aici, iar lângă „Notificări”, sus, vezi câte sunt necitite."
      : q.ok === "vazute" ? "Toate notificările sunt marcate ca văzute." : "";
    const randuri = lista.map((a) => {
      const l = AN.legaturaBuna(a.legatura);
      return `<tr data-notificare="${Number(a.id)}"${a.vazut_la ? "" : ' data-noua style="background:#f0f7ff"'}>
        <td style="white-space:nowrap;vertical-align:top">${esc(AN.oraRo(a.creat_la))}${a.vazut_la ? "" : ' <span style="background:#1f5fbf;color:#fff;border-radius:8px;font-size:11px;padding:1px 7px;margin-left:4px">nouă</span>'}</td>
        <td style="vertical-align:top"><div style="font-weight:600">${esc(a.titlu)}</div>${a.mesaj ? `<div style="color:var(--text-muted);margin-top:2px">${esc(a.mesaj)}</div>` : ""}</td>
        <td style="vertical-align:top;white-space:nowrap">${esc(a.de_la_nume || "—")}</td>
        <td style="vertical-align:top;white-space:nowrap;text-align:right">${l ? `<a class="btn secondary small" href="${esc(l)}">${esc(a.eticheta_legatura || "Deschide")}</a>` : ""}</td>
      </tr>`;
    }).join("");
    const body = `
      ${mesaj ? `<div class="flash" role="status">${esc(mesaj)}</div>` : ""}
      <div class="detail-box" data-preferinta-popup="${popup ? "da" : "nu"}">
        <form method="post" action="/notificari/popup" style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin:0">
          <label style="display:flex;gap:8px;align-items:center;font-weight:600;margin:0;cursor:pointer">
            <input type="checkbox" name="popup" value="1"${popup ? " checked" : ""} onchange="this.form.submit()" style="width:18px;height:18px">
            Vreau și pop-up-uri (mesajul îmi apare peste pagină, pe loc)
          </label>
          <noscript><button type="submit" class="btn secondary small">Salvează</button></noscript>
        </form>
        <div style="color:var(--text-muted);font-size:13px;margin-top:6px">${popup
          ? "Dacă sunt prea multe, scoate bifa: nu mai sare nimic peste pagină, iar mesajele se adună aici."
          : "Pop-up-urile sunt oprite. Mesajele noi le găsești aici; lângă „Notificări”, sus, vezi câte sunt necitite."}</div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center;margin:14px 0 8px">
        <div data-notificari-rezumat>${lista.length ? `${lista.length} ${lista.length === 1 ? "notificare" : "notificări"}${noi ? `, din care <b>${noi}</b> ${noi === 1 ? "nouă" : "noi"}` : ", toate văzute"}${lista.length === 300 ? " (ultimele 300)" : ""}` : ""}</div>
        ${noi ? `<form method="post" action="/notificari/vazute" style="margin:0"><button type="submit" class="btn secondary small">Marchează-le pe toate ca văzute</button></form>` : ""}
      </div>
      ${lista.length
        ? `<div style="overflow-x:auto"><table class="table"><thead><tr><th>Data și ora</th><th>Ce s-a întâmplat</th><th>De la</th><th></th></tr></thead><tbody>${randuri}</tbody></table></div>`
        : '<p style="color:var(--text-muted)">Nicio notificare încă. Aici apar validările de facturi, aprobările, schimbările de status pe comenzile tale și celelalte mesaje care te privesc.</p>'}`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Notificări", active: "/notificari", body }));
  });

  router.post("/notificari/popup", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    const da = String((ctx.body || {}).popup || "") === "1";
    await AN.punePopup(ctx.user.id, da);
    redirect(ctx.res, "/notificari?ok=" + (da ? "popup_da" : "popup_nu"));
  });

  router.post("/notificari/vazute", async (ctx) => {
    if (!ctx.user) return redirect(ctx.res, "/login");
    await AN.vazuteToate(ctx.user.id);
    redirect(ctx.res, "/notificari?ok=vazute");
  });
}

module.exports = { register };
