"use strict";
// Pontaj și concedii — pagina /pontaj (regulile sunt în lib/pontaj.js).
// O vede oricine are cont: e tabelul echipei pe săptămână, după modelul Team
// Today. Fiecare își scrie ziua următoare; concediul se cere aici și îl aprobă
// șeful direct.
const db = require("../lib/db");
const { esc, layout, avatar } = require("../lib/render");
const { send, redirect } = require("../lib/router");
const P = require("../lib/pontaj");
const AN = require("../lib/anunturi");

const text = (v) => String(v == null ? "" : v).trim();
const CALE = "/pontaj";
const inapoi = (ctx, r, extra) =>
  redirect(ctx.res, CALE + "?" + (extra ? extra + "&" : "") + (r && r.ok === false ? "eroare=" + encodeURIComponent(r.eroare) : "ok=" + encodeURIComponent((r && r.mesaj) || "Salvat.")));

const STIL = `<style>
  .pt-card { border:1px solid var(--border); border-radius:12px; padding:16px 18px; margin:0 0 18px; background:var(--surface,#fff); }
  .pt-card h2 { margin:0 0 4px; font-size:17px; }
  .pt-card.atentie { border-color:#f79009; background:#fffaeb; }
  .pt-card.gata { border-color:#abefc6; background:#f6fef9; }
  .pt-alege { display:flex; flex-wrap:wrap; gap:8px; margin:10px 0; }
  .pt-alege label { display:flex; align-items:center; gap:6px; border:1px solid var(--border); border-radius:999px; padding:6px 14px; cursor:pointer; background:#fff; }
  .pt-alege input { margin:0; }
  .pt-rand { display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end; }
  .pt-rand .field { margin:0; }
  .pt-zona { overflow:auto; border:1px solid var(--border); border-radius:12px; }
  table.pt { border-collapse:collapse; width:100%; min-width:860px; }
  table.pt th, table.pt td { border-bottom:1px solid var(--border); padding:8px 8px; text-align:left; vertical-align:top; font-size:13px; }
  table.pt th { background:var(--bg-subtle,#f6f7f9); font-weight:600; white-space:nowrap; }
  table.pt th.azi, table.pt td.azi { background:#f0f9ff; }
  table.pt th.maine { box-shadow:inset 0 -3px 0 #f79009; }
  table.pt td.nelucr, table.pt th.nelucr { background:#fafafa; color:var(--text-muted); }
  table.pt tr.eu td { background:#fcfcfd; }
  table.pt tr.eu td.azi { background:#f0f9ff; }
  .pt-om { display:flex; align-items:center; gap:8px; white-space:nowrap; }
  .pt-chip { display:inline-block; border-radius:8px; padding:3px 8px; font-weight:600; font-size:12px; white-space:nowrap; }
  .pt-ore { display:block; font-size:11px; color:var(--text-muted); margin-top:2px; white-space:nowrap; }
  .pt-nota { display:block; font-size:11px; color:var(--text-muted); max-width:130px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .pt-lipsa { color:#b42318; font-weight:600; font-size:12px; }
  .pt-gol { color:var(--text-muted); }
  .pt-nav { display:flex; gap:10px; align-items:center; margin:0 0 10px; flex-wrap:wrap; }
  .pt-legenda { display:flex; gap:8px; flex-wrap:wrap; margin:10px 0 0; }
  .pt-cereri { display:grid; gap:10px; }
  .pt-cerere { border:1px solid var(--border); border-radius:10px; padding:10px 12px; display:flex; gap:14px; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; }
  @media (max-width:700px) { .pt-card { padding:12px; } }
</style>`;

const chip = (stare, scurt) => {
  const s = P.STARI[stare] || { scurt: stare, culoare: "#475467", fond: "#f2f4f7" };
  return `<span class="pt-chip" style="color:${s.culoare};background:${s.fond}">${esc(scurt || s.scurt)}</span>`;
};
const badgeCerere = (st) =>
  st === "ceruta" ? '<span class="badge galben">așteaptă răspuns</span>'
    : st === "aprobata" ? '<span class="badge verde">aprobată</span>'
      : st === "respinsa" ? '<span class="badge rosu">respinsă</span>'
        : '<span class="badge">retrasă</span>';

// Formularul zilei: stările ca butoane rotunde, orele, nota și „până la".
function formularZi({ zi, rand, ultim, omId, cuOm, oameni }) {
  const stare = (rand && P.STARI_PROPRII.includes(rand.stare) && rand.stare) || (ultim && P.STARI_PROPRII.includes(ultim.stare) && ultim.stare) || "birou";
  const d1 = (rand && rand.de_la) || (ultim && ultim.de_la) || "08:00";
  const d2 = (rand && rand.pana_la) || (ultim && ultim.pana_la) || "16:30";
  return `
    <form method="post" action="${CALE}/scrie" data-form-pontaj>
      <div class="pt-rand">
        ${cuOm ? `<label class="field"><span>Pentru</span><select name="om">${oameni.map((u) => `<option value="${u.id}"${Number(u.id) === Number(omId) ? " selected" : ""}>${esc(u.nume)}</option>`).join("")}</select></label>` : ""}
        <label class="field"><span>Ziua</span><input type="date" name="zi" value="${esc(zi)}" required></label>
        <label class="field"><span>La fel până la (opțional)</span><input type="date" name="pana" value=""></label>
      </div>
      <div class="pt-alege">
        ${P.STARI_PROPRII.map((s) => `<label><input type="radio" name="stare" value="${s}"${s === stare ? " checked" : ""}> ${esc(P.STARI[s].eticheta)}</label>`).join("")}
      </div>
      <div class="pt-rand">
        <label class="field"><span>De la</span><input type="time" name="de_la" value="${esc(d1)}"></label>
        <label class="field"><span>Până la</span><input type="time" name="pana_la" value="${esc(d2)}"></label>
        <label class="field" style="flex:1;min-width:200px"><span>Notă (opțional)</span><input name="nota" maxlength="200" value="${esc((rand && !rand.concediu_id && rand.nota) || "")}" placeholder="ex. la client în Ploiești, schimbul 2"></label>
        <button class="btn" type="submit">Salvează pontajul</button>
      </div>
    </form>`;
}

function register(router) {
  router.get(CALE, async (ctx) => {
    const user = ctx.user;
    const acum = P.acumRo();
    const azi = acum.zi;
    const maine = P.urmatoareaLucratoare(azi);
    const sapt = P.luni(P.eZi(ctx.query.s) ? ctx.query.s : maine);
    const zile = [0, 1, 2, 3, 4, 5, 6].map((i) => P.plus(sapt, i));
    const toti = await P.utilizatori();
    const harta = await P.sefi(toti);
    const oameni = toti.filter((u) => !Number(u.fara_pontaj));
    const eu = oameni.find((u) => Number(u.id) === Number(user.id));
    const ai = (omId) => P.raspundeDe(user, omId, harta);
    const aiMei = oameni.filter((u) => Number(u.id) !== Number(user.id) && ai(u.id));
    const randuri = await P.peInterval(zile[0] < maine ? zile[0] : maine, zile[6] > maine ? zile[6] : maine);
    const cheie = (om, zi) => om + "|" + zi;
    const pe = new Map(randuri.map((r) => [cheie(r.utilizator_id, r.zi), r]));
    const cereri = await P.concedii({ deLa: azi });

    // 1. Ziua următoare — cardul de sus.
    const ziAleasa = P.eZi(ctx.query.zi) ? ctx.query.zi : maine;
    const omAles = Number(ctx.query.om) && ai(Number(ctx.query.om)) ? Number(ctx.query.om) : Number(user.id);
    let sus = "";
    if (eu || aiMei.length) {
      const pentruMine = omAles === Number(user.id) && eu;
      const randAles = await db.prepare("SELECT * FROM pontaj WHERE utilizator_id = ? AND zi = ?").get(omAles, ziAleasa).catch(() => null);
      const ultim = await db.prepare("SELECT * FROM pontaj WHERE utilizator_id = ? AND concediu_id IS NULL ORDER BY zi DESC LIMIT 1").get(omAles).catch(() => null);
      const randMaine = eu ? pe.get(cheie(user.id, maine)) : null;
      const lipsa = eu && !randMaine;
      const titlu = !eu
        ? "Pontajul echipei tale"
        : lipsa
          ? `Completează pontajul pentru ${esc(P.ziLunga(maine))}`
          : `Pontajul pentru ${esc(P.ziLunga(maine))} e completat`;
      const sub = !eu
        ? "Tu nu ai pontaj de completat. Poți scrie sau îndrepta pontajul oamenilor tăi."
        : lipsa
          ? "Se scrie zilnic, pentru ziua următoare: unde ești și între ce ore."
          : `${chip(randMaine.stare)} ${randMaine.de_la ? esc(randMaine.de_la + "–" + randMaine.pana_la) : ""} · îl poți schimba mai jos sau poți completa și zilele care urmează.`;
      const blocat = pentruMine && randAles && randAles.concediu_id;
      sus = `<div class="pt-card ${eu ? (lipsa ? "atentie" : "gata") : ""}" data-pontaj-maine="${esc(maine)}" data-lipsa="${lipsa ? 1 : 0}">
        <h2>${titlu}</h2>
        <p style="margin:0 0 6px;color:var(--text-muted)">${sub}</p>
        ${blocat
          ? `<p>În ${esc(P.ziLunga(ziAleasa))} ai concediu aprobat. Dacă vii totuși la lucru, retrage cererea din lista de mai jos.</p>`
          : formularZi({ zi: ziAleasa, rand: randAles, ultim, omId: omAles, cuOm: aiMei.length > 0, oameni: (eu ? [eu] : []).concat(aiMei) })}
        <p style="margin:10px 0 0;font-size:12px;color:var(--text-muted)">Concediul nu se scrie aici: se cere mai jos, la „Cerere de concediu”, și îl aprobă șeful direct${
          eu && harta[Number(user.id)] ? " (" + esc((toti.find((u) => Number(u.id) === harta[Number(user.id)]) || {}).nume || "") + ")" : ""
        }.</p>
      </div>`;
    }

    // 2. Cine n-a completat pentru ziua următoare (îl vede șeful și adminul).
    let necompletat = "";
    const fara = oameni.filter((u) => !pe.get(cheie(u.id, maine)) && (P.eAdmin(user) || ai(u.id)));
    if (fara.length && (P.eAdmin(user) || aiMei.length))
      necompletat = `<p data-necompletat="${fara.length}" style="margin:0 0 14px"><span class="badge galben">${fara.length} fără pontaj pentru ${esc(P.ziRo(maine))}</span> ${fara.map((u) => esc(u.nume)).join(", ")}</p>`;

    // 3. Tabelul săptămânii.
    const cap = zile.map((z) => {
      const srb = P.sarbatoare(z);
      const cls = [z === azi ? "azi" : "", z === maine ? "maine" : "", !P.eLucratoare(z) ? "nelucr" : ""].filter(Boolean).join(" ");
      return `<th class="${cls}" title="${esc(srb)}">${esc(P.NUME_ZI[P.ziuaSapt(z)])}<br><span style="font-weight:400">${esc(z.slice(8, 10) + "." + z.slice(5, 7))}${srb ? " · " + esc(srb) : ""}</span></th>`;
    }).join("");
    const ordonati = oameni.slice().sort((a, b) => (Number(b.id) === Number(user.id)) - (Number(a.id) === Number(user.id)) || String(a.nume).localeCompare(String(b.nume), "ro"));
    const linii = ordonati.map((u) => {
      const alMeu = Number(u.id) === Number(user.id);
      const potScrie = alMeu || ai(u.id);
      const sef = harta[Number(u.id)] ? (toti.find((x) => Number(x.id) === harta[Number(u.id)]) || {}).nume : "";
      const celule = zile.map((z) => {
        const r = pe.get(cheie(u.id, z));
        const cls = [z === azi ? "azi" : "", !P.eLucratoare(z) ? "nelucr" : ""].filter(Boolean).join(" ");
        let ce;
        if (r) {
          // Medicalul îl văd ca atare doar omul, șeful lui și administratorul.
          const st = r.stare === "medical" && !potScrie ? "concediu" : r.stare;
          ce = chip(st) + (r.de_la ? `<span class="pt-ore">${esc(r.de_la)}–${esc(r.pana_la)} · ${P.ore(r.de_la, r.pana_la)} h</span>` : "") +
            (r.nota && !r.concediu_id ? `<span class="pt-nota" title="${esc(r.nota)}">${esc(r.nota)}</span>` : "");
        } else if (!P.eLucratoare(z)) ce = '<span class="pt-gol">—</span>';
        else if (z === maine) ce = '<span class="pt-lipsa">necompletat</span>';
        else ce = '<span class="pt-gol">—</span>';
        const seScrie = potScrie && (z >= azi || ai(u.id)) && !(r && r.concediu_id);
        return `<td class="${cls}">${seScrie ? `<a href="${CALE}?s=${sapt}&zi=${z}${alMeu ? "" : "&om=" + u.id}" style="text-decoration:none;color:inherit" title="Scrie sau schimbă ziua">${ce}</a>` : ce}</td>`;
      }).join("");
      return `<tr class="${alMeu ? "eu" : ""}" data-om="${u.id}"><td><span class="pt-om">${avatar(u, 26)}<span><strong>${esc(u.nume)}</strong>${alMeu ? " (tu)" : ""}${sef ? `<br><span style="font-size:11px;color:var(--text-muted)">șef direct: ${esc(sef)}</span>` : ""}</span></span></td>${celule}</tr>`;
    }).join("");
    const tabel = `
      <div class="pt-nav">
        <a class="btn small secondary" href="${CALE}?s=${P.plus(sapt, -7)}">← săptămâna dinainte</a>
        <strong>${esc(P.ziRo(zile[0]))} – ${esc(P.ziRo(zile[6]))}</strong>
        <a class="btn small secondary" href="${CALE}?s=${P.plus(sapt, 7)}">săptămâna următoare →</a>
        <a class="btn small secondary" href="${CALE}">azi</a>
        <a class="btn small secondary" href="${CALE}/luna">Pe lună</a>
        ${P.eAdmin(user) ? `<a class="btn small secondary" href="${CALE}/echipa">Echipa și șefii direcți</a>` : ""}
      </div>
      <div class="pt-zona"><table class="pt" data-tabel-pontaj><thead><tr><th>Om</th>${cap}</tr></thead><tbody>${linii || '<tr><td colspan="8">Niciun om pe pontaj.</td></tr>'}</tbody></table></div>
      <div class="pt-legenda">${Object.keys(P.STARI).map((s) => chip(s, P.STARI[s].eticheta)).join("")}</div>`;

    // 4. Concedii: de aprobat, ale mele, formularul.
    const deAprobat = cereri.filter((c) => c.stare === "ceruta" && ai(c.utilizator_id) && (Number(c.utilizator_id) !== Number(user.id) || P.eAdmin(user)));
    const aleMele = cereri.filter((c) => Number(c.utilizator_id) === Number(user.id));
    const aleEchipei = cereri.filter((c) => c.stare === "aprobata" && Number(c.utilizator_id) !== Number(user.id));
    const randCerere = (c, { cuOm, aprob, retrag }) => `
      <div class="pt-cerere" data-cerere="${c.id}">
        <div>
          ${cuOm ? `<strong>${esc(c.om)}</strong> · ` : ""}${esc(cuOm && c.tip === "medical" && !ai(c.utilizator_id) ? "Concediu" : P.TIPURI_CONCEDIU[c.tip] || c.tip)}
          · <strong>${esc(P.ziRo(c.de_la))}${c.pana_la !== c.de_la ? " – " + esc(P.ziRo(c.pana_la)) : ""}</strong> · ${Number(c.zile)} ${Number(c.zile) === 1 ? "zi lucrătoare" : "zile lucrătoare"}
          ${badgeCerere(c.stare)}
          ${(aprob || retrag) && c.motiv ? `<br><span style="font-size:12px;color:var(--text-muted)">Motiv: ${esc(c.motiv)}</span>` : ""}
          ${c.inlocuitor ? `<br><span style="font-size:12px;color:var(--text-muted)">Îl înlocuiește: ${esc(c.inlocuitor)}</span>` : ""}
          ${c.raspuns_de && c.stare !== "ceruta" && (aprob || retrag) ? `<br><span style="font-size:12px;color:var(--text-muted)">${esc(c.stare === "retrasa" ? "retrasă de" : "răspuns de la")} ${esc(c.raspuns_de)}${c.raspuns ? ": " + esc(c.raspuns) : ""}</span>` : ""}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-start">
          ${aprob ? `<form method="post" action="${CALE}/concediu/${c.id}/aproba" class="inline-form"><button class="btn small" type="submit">Aprobă</button></form>
            <details><summary style="cursor:pointer;font-size:13px">Respinge</summary>
              <form method="post" action="${CALE}/concediu/${c.id}/respinge" style="margin-top:6px;display:grid;gap:6px">
                <input name="raspuns" required maxlength="300" placeholder="De ce (îl vede omul)">
                <button class="btn small secondary" type="submit">Respinge cererea</button>
              </form></details>` : ""}
          ${retrag && ["ceruta", "aprobata"].includes(c.stare) ? `<form method="post" action="${CALE}/concediu/${c.id}/retrage" class="inline-form"><button class="link-btn danger" type="submit">Retrage cererea</button></form>` : ""}
        </div>
      </div>`;
    const an = Number(azi.slice(0, 4));
    const odihna = await P.zileOdihna(an);
    const concediiHtml = `
      ${deAprobat.length ? `<div class="pt-card atentie" data-de-aprobat="${deAprobat.length}"><h2>Cereri de concediu de aprobat (${deAprobat.length})</h2>
        <div class="pt-cereri" style="margin-top:10px">${deAprobat.map((c) => randCerere(c, { cuOm: true, aprob: true, retrag: false })).join("")}</div></div>` : ""}
      ${eu ? `<div class="pt-card"><h2>Cerere de concediu</h2>
        <p style="margin:0 0 10px;color:var(--text-muted)">Cererea ajunge la ${esc(harta[Number(user.id)] ? (toti.find((u) => Number(u.id) === harta[Number(user.id)]) || {}).nume || "șeful direct" : "administrator")}. După aprobare, zilele intră singure în pontaj.
          În ${an} ai ${odihna[Number(user.id)] || 0} zile de concediu de odihnă aprobate.</p>
        <form method="post" action="${CALE}/concediu" data-form-concediu>
          <div class="pt-rand">
            <label class="field"><span>Felul</span><select name="tip">${Object.keys(P.TIPURI_CONCEDIU).map((t) => `<option value="${t}">${esc(P.TIPURI_CONCEDIU[t])}</option>`).join("")}</select></label>
            <label class="field"><span>Prima zi</span><input type="date" name="de_la" required min="${esc(P.plus(azi, -30))}"></label>
            <label class="field"><span>Ultima zi</span><input type="date" name="pana_la" required></label>
            <label class="field"><span>Cine te înlocuiește (opțional)</span><input name="inlocuitor" maxlength="120"></label>
            <label class="field" style="flex:1;min-width:200px"><span>Motiv / observații (opțional, le vede doar șeful)</span><input name="motiv" maxlength="500"></label>
            <button class="btn" type="submit">Trimite cererea</button>
          </div>
        </form>
        ${aleMele.length ? `<h3 style="margin:16px 0 8px;font-size:14px">Cererile mele</h3><div class="pt-cereri">${aleMele.map((c) => randCerere(c, { cuOm: false, aprob: false, retrag: true })).join("")}</div>` : ""}
      </div>` : ""}
      ${aleEchipei.length ? `<div class="pt-card"><h2>Concedii aprobate care urmează</h2><div class="pt-cereri" style="margin-top:10px">${aleEchipei.map((c) => randCerere(c, { cuOm: true, aprob: false, retrag: ai(c.utilizator_id) })).join("")}</div></div>` : ""}`;

    const eroare = text(ctx.query.eroare), ok = text(ctx.query.ok);
    const body = `${STIL}
      ${eroare ? `<p class="badge rosu" style="display:inline-block;margin-bottom:12px" data-eroare>${esc(eroare)}</p>` : ""}
      ${ok ? `<p class="badge verde" style="display:inline-block;margin-bottom:12px" data-ok>${esc(ok)}</p>` : ""}
      ${sus}${necompletat}${tabel}
      <div style="height:22px"></div>
      ${concediiHtml}`;
    send(ctx.res, 200, layout({ user, title: "Pontaj și concedii", active: CALE, body }));
  });

  router.post(`${CALE}/scrie`, async (ctx) => {
    const b = ctx.body || {};
    const harta = await P.sefi();
    const om = Number(b.om) || Number(ctx.user.id);
    const r = await P.scrie({ user: ctx.user, omId: om, zi: text(b.zi), pana: text(b.pana), stare: text(b.stare), deLa: text(b.de_la), panaLa: text(b.pana_la), nota: b.nota, harta });
    P.uitaReamintirea(om);
    if (r.ok) r.mesaj = r.zile.length === 1 ? `Pontajul pentru ${P.ziLunga(r.zile[0])} e salvat.` : `Pontaj salvat pentru ${r.zile.length} zile (${P.ziRo(r.zile[0])} – ${P.ziRo(r.zile[r.zile.length - 1])}).` + (r.sarite.length ? ` ${r.sarite.length} zile de concediu aprobat au rămas neatinse.` : "");
    inapoi(ctx, r, P.eZi(text(b.zi)) ? "s=" + P.luni(text(b.zi)) : "");
  });

  router.post(`${CALE}/concediu`, async (ctx) => {
    const b = ctx.body || {};
    const toti = await P.utilizatori();
    const harta = await P.sefi(toti);
    const r = await P.cere({ user: ctx.user, omId: Number(b.om) || Number(ctx.user.id), tip: text(b.tip), deLa: text(b.de_la), panaLa: text(b.pana_la), motiv: b.motiv, inlocuitor: b.inlocuitor, harta });
    if (r.ok) {
      // Cererea ajunge la șeful direct; fără șef cu cont, la administratori.
      const catre = r.sefId ? [r.sefId] : toti.filter((u) => u.rol === "admin" && Number(u.id) !== Number(ctx.user.id)).map((u) => Number(u.id));
      for (const id of catre)
        await AN.pune({
          utilizatorId: id, deLa: ctx.user.id, cheie: "concediu-" + r.id,
          titlu: `${ctx.user.nume} cere concediu: ${P.ziRo(text(b.de_la))} – ${P.ziRo(text(b.pana_la))}`,
          mesaj: `${P.TIPURI_CONCEDIU[text(b.tip)]}, ${r.zile} ${r.zile === 1 ? "zi lucrătoare" : "zile lucrătoare"}. Aprobă sau respinge din pagina de pontaj.`,
          legatura: CALE, etichetaLegatura: "Deschide cererea",
        }).catch(() => 0);
      r.mesaj = `Cererea a plecat (${r.zile} ${r.zile === 1 ? "zi lucrătoare" : "zile lucrătoare"}). Primești o notificare când are răspuns.`;
    }
    inapoi(ctx, r);
  });

  const raspuns = (aproba) => async (ctx) => {
    const harta = await P.sefi();
    const r = await P.raspunde({ user: ctx.user, id: ctx.params.id, aproba, raspuns: (ctx.body || {}).raspuns, harta });
    if (r.ok) {
      const c = r.cerere;
      P.uitaReamintirea(c.utilizator_id);
      await AN.pune({
        utilizatorId: c.utilizator_id, deLa: ctx.user.id, cheie: "concediu-raspuns-" + c.id,
        titlu: aproba ? `Concediul ${P.ziRo(c.de_la)} – ${P.ziRo(c.pana_la)} e aprobat` : `Concediul ${P.ziRo(c.de_la)} – ${P.ziRo(c.pana_la)} a fost respins`,
        mesaj: aproba ? `Aprobat de ${ctx.user.nume}. Zilele sunt trecute în pontaj.` : `Respins de ${ctx.user.nume}: ${text((ctx.body || {}).raspuns)}`,
        legatura: CALE, etichetaLegatura: "Vezi pontajul",
      }).catch(() => 0);
      const om = await db.prepare("SELECT nume FROM utilizatori WHERE id = ?").get(c.utilizator_id).catch(() => null);
      r.mesaj = aproba ? `Cererea lui ${(om && om.nume) || "colegului"} e aprobată; zilele sunt în pontaj.` : "Cererea a fost respinsă; omul e anunțat.";
    }
    inapoi(ctx, r);
  };
  router.post(`${CALE}/concediu/:id/aproba`, raspuns(true));
  router.post(`${CALE}/concediu/:id/respinge`, raspuns(false));

  router.post(`${CALE}/concediu/:id/retrage`, async (ctx) => {
    const toti = await P.utilizatori();
    const harta = await P.sefi(toti);
    const r = await P.retrage({ user: ctx.user, id: ctx.params.id, harta });
    if (r.ok) {
      const c = r.cerere;
      // Dacă era aprobată sau o retrage altcineva, cealaltă parte află.
      const catre = Number(c.utilizator_id) !== Number(ctx.user.id) ? [Number(c.utilizator_id)] : harta[Number(c.utilizator_id)] ? [harta[Number(c.utilizator_id)]] : [];
      for (const id of catre)
        await AN.pune({ utilizatorId: id, deLa: ctx.user.id, cheie: "concediu-retras-" + c.id, titlu: `Cerere de concediu retrasă: ${P.ziRo(c.de_la)} – ${P.ziRo(c.pana_la)}`, mesaj: `Retrasă de ${ctx.user.nume}. Zilele au ieșit din pontaj.`, legatura: CALE, etichetaLegatura: "Vezi pontajul" }).catch(() => 0);
      r.mesaj = "Cererea a fost retrasă; zilele ei au ieșit din pontaj.";
    }
    inapoi(ctx, r);
  });

  // Pe lună: câte zile din fiecare fel și câte ore, pe om. Omul își vede
  // rândul lui; șeful pe ai lui; administratorul pe toți.
  router.get(`${CALE}/luna`, async (ctx) => {
    const azi = P.aziRo();
    const l = /^\d{4}-\d{2}$/.test(text(ctx.query.l)) ? text(ctx.query.l) : azi.slice(0, 7);
    const prima = l + "-01";
    const ultima = P.plus(P.plus(prima, 32).slice(0, 7) + "-01", -1);
    const toti = await P.utilizatori();
    const harta = await P.sefi(toti);
    const oameni = toti.filter((u) => !Number(u.fara_pontaj) && (Number(u.id) === Number(ctx.user.id) || P.raspundeDe(ctx.user, u.id, harta)));
    const randuri = await P.peInterval(prima, ultima);
    const lucratoare = P.zileLucratoare(prima, ultima);
    const panaAzi = lucratoare.filter((z) => z <= azi).length;
    const stari = Object.keys(P.STARI);
    const linii = oameni.map((u) => {
      const ale = randuri.filter((r) => Number(r.utilizator_id) === Number(u.id));
      const n = {}; let h = 0;
      ale.forEach((r) => { n[r.stare] = (n[r.stare] || 0) + 1; h += P.ore(r.de_la, r.pana_la); });
      const scrise = new Set(ale.map((r) => r.zi));
      const lipsa = lucratoare.filter((z) => z <= azi && !scrise.has(z)).length;
      return `<tr data-om="${u.id}"><td><strong>${esc(u.nume)}</strong></td>${stari.map((s) => `<td style="text-align:right">${n[s] || ""}</td>`).join("")}<td style="text-align:right"><strong>${Math.round(h * 100) / 100 || ""}</strong></td><td style="text-align:right">${lipsa ? `<span class="pt-lipsa">${lipsa}</span>` : ""}</td></tr>`;
    }).join("");
    const lunaInainte = P.plus(prima, -1).slice(0, 7), lunaDupa = P.plus(ultima, 1).slice(0, 7);
    const body = `${STIL}
      <div class="pt-nav">
        <a class="btn small secondary" href="${CALE}/luna?l=${lunaInainte}">← ${lunaInainte.slice(5)}.${lunaInainte.slice(0, 4)}</a>
        <strong>${l.slice(5)}.${l.slice(0, 4)}</strong> · ${lucratoare.length} zile lucrătoare, ${panaAzi} până azi
        <a class="btn small secondary" href="${CALE}/luna?l=${lunaDupa}">${lunaDupa.slice(5)}.${lunaDupa.slice(0, 4)} →</a>
        <a class="btn small secondary" href="${CALE}">Înapoi la săptămână</a>
      </div>
      <div class="pt-zona"><table class="pt" data-tabel-luna><thead><tr><th>Om</th>${stari.map((s) => `<th style="text-align:right">${esc(P.STARI[s].scurt)}</th>`).join("")}<th style="text-align:right">Ore</th><th style="text-align:right">Zile necompletate</th></tr></thead>
        <tbody>${linii || '<tr><td colspan="9">Nimic de arătat.</td></tr>'}</tbody></table></div>
      <p style="font-size:12px;color:var(--text-muted)">Zile, pe fel, și orele scrise în pontaj. „Zile necompletate” = zile lucrătoare până azi fără nimic scris.</p>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Pontaj pe lună", active: CALE, body }));
  });

  // Echipa: cine e pe pontaj și cine e șeful direct al fiecăruia. Doar adminul.
  router.get(`${CALE}/echipa`, async (ctx) => {
    if (!P.eAdmin(ctx.user)) return redirect(ctx.res, CALE);
    const toti = await P.utilizatori();
    const harta = await P.sefi(toti);
    const linii = toti.map((u) => {
      const dinOrg = !Number(u.sef_id) && harta[Number(u.id)] ? (toti.find((x) => Number(x.id) === harta[Number(u.id)]) || {}).nume : "";
      return `<tr><td><strong>${esc(u.nume)}</strong></td>
        <td><select name="sef_${u.id}"><option value="">${dinOrg ? "din organigramă: " + esc(dinOrg) : "— administratorii —"}</option>${toti.filter((x) => Number(x.id) !== Number(u.id)).map((x) => `<option value="${x.id}"${Number(u.sef_id) === Number(x.id) ? " selected" : ""}>${esc(x.nume)}</option>`).join("")}</select></td>
        <td><label><input type="checkbox" name="fara_${u.id}" value="1"${Number(u.fara_pontaj) ? " checked" : ""}> fără pontaj</label></td></tr>`;
    }).join("");
    const body = `${STIL}
      ${text(ctx.query.ok) ? `<p class="badge verde" style="display:inline-block;margin-bottom:12px">${esc(ctx.query.ok)}</p>` : ""}
      <p style="max-width:760px;color:var(--text-muted)">Șeful direct aprobă cererile de concediu ale omului și îi poate scrie sau îndrepta pontajul. Unde nu e ales nimeni, se ia cel de deasupra lui din organigramă (dacă are cont), altfel cererile ajung la administratori. „Fără pontaj” scoate contul din tabel și din reamintiri.</p>
      <form method="post" action="${CALE}/echipa" data-form-echipa>
        <div class="pt-zona"><table class="pt" style="min-width:560px"><thead><tr><th>Om</th><th>Șef direct</th><th>Pontaj</th></tr></thead><tbody>${linii}</tbody></table></div>
        <p><button class="btn" type="submit">Salvează</button> <a class="btn secondary" href="${CALE}">Înapoi</a></p>
      </form>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Pontaj · echipa și șefii direcți", active: CALE, body }));
  });

  router.post(`${CALE}/echipa`, async (ctx) => {
    if (!P.eAdmin(ctx.user)) return redirect(ctx.res, CALE);
    const b = ctx.body || {};
    const toti = await P.utilizatori();
    const ids = new Set(toti.map((u) => Number(u.id)));
    for (const u of toti) {
      const sef = Number(b["sef_" + u.id]) || null;
      await db.prepare("UPDATE utilizatori SET sef_id = ?, fara_pontaj = ? WHERE id = ?").run(sef && ids.has(sef) && sef !== Number(u.id) ? sef : null, b["fara_" + u.id] ? 1 : 0, u.id);
      P.uitaReamintirea(u.id);
    }
    redirect(ctx.res, `${CALE}/echipa?ok=` + encodeURIComponent("Salvat."));
  });
}

module.exports = { register };
