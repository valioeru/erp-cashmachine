"use strict";
// Pontaj și concedii — pagina /pontaj (regulile sunt în lib/pontaj.js).
// O vede oricine are cont: e tabelul echipei pe săptămână, după modelul Team
// Today. Fiecare își scrie activitățile zilei următoare; concediul se cere aici
// și îl aprobă șeful direct. Oamenii fără cont îi pontează șeful lor.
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
  .pt-blocat { border:2px solid #b42318; background:#fef3f2; color:#7a271a; border-radius:12px; padding:14px 18px; margin:0 0 16px; font-weight:600; }
  .pt-alege { display:flex; flex-wrap:wrap; gap:8px; margin:10px 0; }
  .pt-alege label { display:flex; align-items:center; gap:6px; border:1px solid var(--border); border-radius:999px; padding:6px 14px; cursor:pointer; background:#fff; }
  .pt-alege input { margin:0; }
  .pt-rand { display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end; }
  .pt-rand .field { margin:0; }
  .pt-act { display:flex; gap:12px; flex-wrap:wrap; align-items:center; justify-content:space-between; border:1px solid var(--border); border-radius:10px; padding:8px 12px; background:#fff; }
  .pt-act.acum { border-color:#175cd3; box-shadow:0 0 0 2px #d1e9ff; }
  .pt-acts { display:grid; gap:8px; margin:10px 0 14px; }
  .pt-zona { overflow:auto; border:1px solid var(--border); border-radius:12px; }
  table.pt { border-collapse:collapse; width:100%; min-width:860px; }
  table.pt th, table.pt td { border-bottom:1px solid var(--border); padding:8px 8px; text-align:left; vertical-align:top; font-size:13px; }
  table.pt th { background:var(--bg-subtle,#f6f7f9); font-weight:600; white-space:nowrap; }
  table.pt th.azi, table.pt td.azi { background:#f0f9ff; }
  table.pt th.maine { box-shadow:inset 0 -3px 0 #f79009; }
  table.pt td.nelucr, table.pt th.nelucr { background:#fafafa; color:var(--text-muted); }
  table.pt tr.eu td { background:#fcfcfd; }
  table.pt tr.eu td.azi { background:#f0f9ff; }
  table.pt tr.despartitor td { background:var(--bg-subtle,#f6f7f9); font-weight:600; font-size:12px; color:var(--text-muted); }
  .pt-om { display:flex; align-items:center; gap:8px; white-space:nowrap; }
  .pt-chip { display:inline-block; border-radius:8px; padding:3px 8px; font-weight:600; font-size:12px; white-space:nowrap; }
  .pt-bucata { display:block; margin:0 0 5px; }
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

// Formularul unei activități: omul, ziua, unde, orele și ce se face.
// `deSchimbat` = activitatea care se editează (altfel se adaugă una nouă).
function formular({ zi, om, alegeri, ultim, deSchimbat, stari, sapt }) {
  const r = deSchimbat;
  const stare = (r && r.stare) || (ultim && stari.includes(ultim.stare) && ultim.stare) || "birou";
  // O activitate nouă pornește de unde s-a terminat ultima din zi.
  const d1 = (r && r.de_la) || (ultim && ultim.zi === zi && ultim.pana_la) || (ultim && ultim.de_la) || "08:00";
  const d2 = (r && r.pana_la) || (ultim && ultim.zi === zi ? "" : ultim && ultim.pana_la) || (ultim && ultim.zi === zi ? "" : "16:30");
  return `
    <form method="post" action="${CALE}/scrie" data-form-pontaj>
      ${r ? `<input type="hidden" name="id" value="${r.id}">` : ""}
      <input type="hidden" name="s" value="${esc(sapt)}">
      <div class="pt-rand">
        ${alegeri.length > 1
          ? `<label class="field"><span>Pentru</span><select name="om" data-alege-om>${alegeri.map((u) => `<option value="${u.cheie}"${u.cheie === om.cheie ? " selected" : ""}>${esc(u.nume)}${u.faraCont ? " (fără cont)" : ""}</option>`).join("")}</select></label>`
          : `<input type="hidden" name="om" value="${om.cheie}">`}
        <label class="field"><span>Ziua</span><input type="date" name="zi" value="${esc(zi)}" required data-alege-zi></label>
        ${r ? "" : `<label class="field"><span>Aceeași activitate până la (opțional)</span><input type="date" name="pana" value=""></label>`}
      </div>
      <div class="pt-alege">
        ${stari.map((s) => `<label><input type="radio" name="stare" value="${s}"${s === stare ? " checked" : ""}> ${esc(P.STARI[s].eticheta)}</label>`).join("")}
      </div>
      <div class="pt-rand">
        <label class="field"><span>De la</span><input type="time" name="de_la" value="${esc(d1)}"></label>
        <label class="field"><span>Până la</span><input type="time" name="pana_la" value="${esc(d2)}"></label>
        <label class="field" style="flex:1;min-width:220px"><span>Activitatea: ce faci</span><input name="nota" maxlength="200" value="${esc((r && r.nota) || "")}" placeholder="ex. ofertare clienți, vizită la client în Ploiești, inventar raft B"></label>
        <button class="btn" type="submit">${r ? "Salvează schimbarea" : "Adaugă activitatea"}</button>
        ${r ? `<a class="btn secondary" href="${CALE}?s=${esc(sapt)}&zi=${esc(zi)}&om=${om.cheie}">Renunță</a>` : ""}
      </div>
    </form>
    <script>(function(){var f=document.querySelector("[data-form-pontaj]");if(!f)return;
      // Schimbi omul sau ziua: pagina arată activitățile de acolo.
      function mergi(){var o=f.querySelector("[name=om]"),z=f.querySelector("[name=zi]");if(z.value)location.href="${CALE}?zi="+z.value+"&om="+o.value;}
      var o=f.querySelector("[data-alege-om]");if(o)o.addEventListener("change",mergi);
      ${r ? "" : 'var z=f.querySelector("[data-alege-zi]");if(z)z.addEventListener("change",mergi);'}
    })();</script>`;
}

function register(router) {
  router.get(CALE, async (ctx) => {
    const user = ctx.user;
    const o = await P.obligatia(user);
    const azi = o.azi;
    const maine = o.ziUrmatoare;
    const toti = await P.oameni();
    const pePontaj = toti.filter((u) => u.mod !== "fara");
    const eu = pePontaj.find((u) => P.eEl(user, u));
    const ai = (om) => P.raspundeDe(user, om);
    const aiMei = pePontaj.filter((u) => !P.eEl(user, u) && ai(u));
    const alegeri = (eu ? [eu] : []).concat(aiMei);
    const numeleLui = (id) => (toti.find((u) => u.tip === "u" && u.id === Number(id)) || {}).nume || "";

    // Ziua și omul din cardul de sus.
    const om = alegeri.find((u) => u.cheie === text(ctx.query.om)) || alegeri[0] || null;
    const ziAleasa = P.eZi(ctx.query.zi) ? ctx.query.zi : o.blocat ? o.ziCeruta : maine;
    const sapt = P.luni(P.eZi(ctx.query.s) ? ctx.query.s : ziAleasa);
    const zile = [0, 1, 2, 3, 4, 5, 6].map((i) => P.plus(sapt, i));
    const randuri = await P.peInterval(zile[0] < maine ? zile[0] : maine, zile[6] > maine ? zile[6] : maine);
    const pe = new Map();
    randuri.forEach((r) => { const k = P.cheiaRandului(r) + "|" + r.zi; if (!pe.has(k)) pe.set(k, []); pe.get(k).push(r); });
    const ale = (u, zi) => pe.get(u.cheie + "|" + zi) || [];
    const cereri = await P.concedii({ deLa: azi });

    // 0. ERP-ul închis până se completează.
    const blocaj = o.blocat
      ? `<div class="pt-blocat" data-blocat="${esc(o.ziCeruta)}">ERP-ul e închis pentru tine până completezi pontajul pentru ${esc(P.ziLunga(o.ziCeruta))}. Adaugă cel puțin o activitate pe ziua aceea și totul se deschide la loc.</div>`
      : o.avertizare
        ? `<div class="pt-blocat" style="border-color:#f79009;background:#fffaeb;color:#93370d" data-avertizare>Completează pontajul pentru ${esc(P.ziLunga(maine))} până la ${P.ORA_BLOCARE}:00. După aceea ERP-ul rămâne închis până îl completezi.</div>`
        : "";

    // 1. Cardul zilei: activitățile ei și formularul.
    let sus = "";
    if (om) {
      const alMeu = P.eEl(user, om);
      const sef = ai(om);
      const aleZilei = await P.aleZilei(om, ziAleasa);
      const concediu = aleZilei.find((r) => r.concediu_id);
      const deSchimbat = Number(ctx.query.act) ? aleZilei.find((r) => Number(r.id) === Number(ctx.query.act) && !r.concediu_id) : null;
      const ultim = aleZilei.filter((r) => !r.concediu_id && r.de_la).slice(-1)[0] ||
        (await db.prepare(`SELECT * FROM pontaj WHERE ${om.tip === "a" ? "angajat_id" : "utilizator_id"} = ? AND concediu_id IS NULL AND de_la IS NOT NULL ORDER BY zi DESC, id DESC LIMIT 1`).get(om.id).catch(() => null));
      const potScrie = (alMeu && ziAleasa >= azi) || sef;
      const totalOre = Math.round(aleZilei.reduce((s, r) => s + P.ore(r.de_la, r.pana_la), 0) * 100) / 100;
      const lipsaMaine = eu && eu.mod === "obligatoriu" && o.lipsa;
      const titlu = alMeu
        ? ziAleasa === maine
          ? (aleZilei.length ? `Pontajul tău pentru ${esc(P.ziLunga(maine))}` : `Completează pontajul pentru ${esc(P.ziLunga(maine))}`)
          : `Pontajul tău pentru ${esc(P.ziLunga(ziAleasa))}`
        : `Pontajul lui ${esc(om.nume)} pentru ${esc(P.ziLunga(ziAleasa))}`;
      const sub = alMeu
        ? eu.mod === "optional"
          ? "Pentru tine pontajul nu e obligatoriu: completezi când vrei, nimic nu se blochează."
          : `Se scrie zilnic, pentru ziua următoare. Între ${P.ORA_AVERTIZARE}:00 și ${P.ORA_BLOCARE}:00 e ultimul termen; după ${P.ORA_BLOCARE}:00, fără pontaj, ERP-ul rămâne închis până îl completezi.`
        : om.faraCont ? "Nu are cont în ERP: pontajul i-l scrii tu, inclusiv concediul." : "Ești șeful lui direct (sau administrator): îi poți scrie sau îndrepta pontajul.";
      const lista = aleZilei.length
        ? `<div class="pt-acts" data-activitati="${aleZilei.length}">${aleZilei.map((r) => `
            <div class="pt-act${deSchimbat && Number(deSchimbat.id) === Number(r.id) ? " acum" : ""}" data-activitate="${r.id}">
              <div>${chip(r.stare)} ${r.de_la ? `<strong>${esc(r.de_la)}–${esc(r.pana_la)}</strong> <span style="color:var(--text-muted)">(${P.ore(r.de_la, r.pana_la)} h)</span>` : ""} ${r.nota ? " · " + esc(r.nota) : ""}</div>
              <div style="display:flex;gap:10px;align-items:center">
                ${r.concediu_id ? '<span style="font-size:12px;color:var(--text-muted)">din cererea de concediu</span>' : potScrie ? `
                  <a class="btn small secondary" href="${CALE}?s=${sapt}&zi=${ziAleasa}&om=${om.cheie}&act=${r.id}">Schimbă</a>
                  <form method="post" action="${CALE}/activitate/${r.id}/scoate" class="inline-form"><input type="hidden" name="s" value="${sapt}"><button class="link-btn danger" type="submit">Scoate</button></form>` : ""}
              </div>
            </div>`).join("")}
            ${totalOre ? `<div style="font-size:12px;color:var(--text-muted)">Total pe zi: <strong>${totalOre} ore</strong></div>` : ""}
          </div>`
        : `<p data-activitati="0" style="margin:10px 0;color:var(--text-muted)">Nicio activitate scrisă pe ziua asta.</p>`;
      const stari = sef ? Object.keys(P.STARI).filter((s) => om.faraCont || P.STARI_PROPRII.includes(s)) : P.STARI_PROPRII;
      sus = `<div class="pt-card ${alMeu && eu.mod === "obligatoriu" ? (lipsaMaine ? "atentie" : "gata") : ""}" data-pontaj-maine="${esc(maine)}" data-lipsa="${lipsaMaine ? 1 : 0}" data-om-ales="${om.cheie}">
        <h2>${titlu}</h2>
        <p style="margin:0 0 6px;color:var(--text-muted)">${sub}</p>
        ${lista}
        ${concediu
          ? `<p>Ziua e concediu aprobat. Dacă se lucrează totuși, retrage cererea din lista de mai jos.</p>`
          : !potScrie
            ? `<p style="color:var(--text-muted)">Zilele trecute le mai schimbă doar șeful direct sau administratorul.</p>`
            : `<h3 style="margin:6px 0 0;font-size:14px">${deSchimbat ? "Schimbă activitatea" : aleZilei.length ? "Adaugă încă o activitate" : "Adaugă o activitate"}</h3>` +
              formular({ zi: ziAleasa, om, alegeri, ultim, deSchimbat, stari, sapt })}
        ${om.tip === "u" ? `<p style="margin:10px 0 0;font-size:12px;color:var(--text-muted)">Concediul nu se scrie aici: se cere mai jos, la „Cerere de concediu”, și îl aprobă șeful direct${alMeu && eu.sefId ? " (" + esc(numeleLui(eu.sefId)) + ")" : ""}.</p>` : ""}
      </div>`;
    }

    // 2. Cine n-a completat pentru ziua următoare (îl vede șeful și adminul).
    let necompletat = "";
    const fara = pePontaj.filter((u) => u.mod === "obligatoriu" && !ale(u, maine).length && (P.eAdmin(user) || ai(u)));
    if (fara.length)
      necompletat = `<p data-necompletat="${fara.length}" style="margin:0 0 14px"><span class="badge galben">${fara.length} fără pontaj pentru ${esc(P.ziRo(maine))}</span> ${fara.map((u) => esc(u.nume)).join(", ")}</p>`;

    // 3. Tabelul săptămânii.
    const cap = zile.map((z) => {
      const srb = P.sarbatoare(z);
      const cls = [z === azi ? "azi" : "", z === maine ? "maine" : "", !P.eLucratoare(z) ? "nelucr" : ""].filter(Boolean).join(" ");
      return `<th class="${cls}" title="${esc(srb)}">${esc(P.NUME_ZI[P.ziuaSapt(z)])}<br><span style="font-weight:400">${esc(z.slice(8, 10) + "." + z.slice(5, 7))}${srb ? " · " + esc(srb) : ""}</span></th>`;
    }).join("");
    const rang = (u) => (P.eEl(user, u) ? 0 : u.tip === "u" ? 1 : 2);
    const ordonati = pePontaj.slice().sort((a, b) => rang(a) - rang(b) || String(a.nume).localeCompare(String(b.nume), "ro"));
    let pusDespartitor = false;
    const linii = ordonati.map((u) => {
      const alMeu = P.eEl(user, u);
      const sef = ai(u);
      const celule = zile.map((z) => {
        const rz = ale(u, z);
        const cls = [z === azi ? "azi" : "", !P.eLucratoare(z) ? "nelucr" : ""].filter(Boolean).join(" ");
        let ce;
        if (rz.length) {
          ce = rz.map((r) => {
            // Medicalul îl văd ca atare doar omul, șeful lui și administratorul.
            const st = r.stare === "medical" && !alMeu && !sef ? "concediu" : r.stare;
            return `<span class="pt-bucata">${chip(st)}${r.de_la ? `<span class="pt-ore">${esc(r.de_la)}–${esc(r.pana_la)}</span>` : ""}${r.nota && !r.concediu_id ? `<span class="pt-nota" title="${esc(r.nota)}">${esc(r.nota)}</span>` : ""}</span>`;
          }).join("");
          const h = Math.round(rz.reduce((s, r) => s + P.ore(r.de_la, r.pana_la), 0) * 100) / 100;
          if (rz.length > 1 && h) ce += `<span class="pt-ore"><strong>${h} h</strong></span>`;
        } else if (P.eLucratoare(z) && z === maine && u.mod === "obligatoriu") ce = '<span class="pt-lipsa">necompletat</span>';
        else ce = '<span class="pt-gol">—</span>';
        const seScrie = (alMeu && z >= azi) || sef;
        return `<td class="${cls}">${seScrie ? `<a href="${CALE}?s=${sapt}&zi=${z}&om=${u.cheie}" style="text-decoration:none;color:inherit;display:block" title="Vezi, adaugă sau schimbă activitățile zilei">${ce}</a>` : ce}</td>`;
      }).join("");
      const sub = u.faraCont
        ? [u.functie, u.sefId ? "pontat de " + numeleLui(u.sefId) : ""].filter(Boolean).join(" · ")
        : [u.sefId ? "șef direct: " + numeleLui(u.sefId) : "", u.mod === "optional" ? "opțional" : ""].filter(Boolean).join(" · ");
      const despartitor = u.faraCont && !pusDespartitor ? ((pusDespartitor = true), `<tr class="despartitor"><td colspan="8">Fără cont în ERP — îi pontează șeful lor sau administratorul</td></tr>`) : "";
      return `${despartitor}<tr class="${alMeu ? "eu" : ""}" data-om="${u.cheie}"><td><span class="pt-om">${avatar(u, 26)}<span><strong>${esc(u.nume)}</strong>${alMeu ? " (tu)" : ""}${sub ? `<br><span style="font-size:11px;color:var(--text-muted)">${esc(sub)}</span>` : ""}</span></span></td>${celule}</tr>`;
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
    const omulCererii = (c) => toti.find((u) => u.cheie === "u" + c.utilizator_id);
    const deAprobat = cereri.filter((c) => c.stare === "ceruta" && ai(omulCererii(c)));
    const aleMele = cereri.filter((c) => Number(c.utilizator_id) === Number(user.id));
    const aleEchipei = cereri.filter((c) => c.stare === "aprobata" && Number(c.utilizator_id) !== Number(user.id));
    const randCerere = (c, { cuOm, aprob, retrag }) => `
      <div class="pt-cerere" data-cerere="${c.id}">
        <div>
          ${cuOm ? `<strong>${esc(c.om)}</strong> · ` : ""}${esc(cuOm && c.tip === "medical" && !ai(omulCererii(c)) ? "Concediu" : P.TIPURI_CONCEDIU[c.tip] || c.tip)}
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
        <p style="margin:0 0 10px;color:var(--text-muted)">Cererea ajunge la ${esc(eu.sefId ? numeleLui(eu.sefId) || "șeful direct" : "administrator")}. După aprobare, zilele intră singure în pontaj.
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
      ${aleEchipei.length ? `<div class="pt-card"><h2>Concedii aprobate care urmează</h2><div class="pt-cereri" style="margin-top:10px">${aleEchipei.map((c) => randCerere(c, { cuOm: true, aprob: false, retrag: ai(omulCererii(c)) })).join("")}</div></div>` : ""}`;

    const eroare = text(ctx.query.eroare), ok = text(ctx.query.ok);
    const body = `${STIL}
      ${blocaj}
      ${eroare ? `<p class="badge rosu" style="display:inline-block;margin-bottom:12px" data-eroare>${esc(eroare)}</p>` : ""}
      ${ok ? `<p class="badge verde" style="display:inline-block;margin-bottom:12px" data-ok>${esc(ok)}</p>` : ""}
      ${sus}${necompletat}${tabel}
      <div style="height:22px"></div>
      ${concediiHtml}`;
    send(ctx.res, 200, layout({ user, title: "Pontaj și concedii", active: CALE, body }));
  });

  const undeInapoi = (b, zi, om) => [P.eZi(text(b.s)) ? "s=" + text(b.s) : "", P.eZi(zi) ? "zi=" + zi : "", om ? "om=" + om.cheie : ""].filter(Boolean).join("&");

  router.post(`${CALE}/scrie`, async (ctx) => {
    const b = ctx.body || {};
    const lista = await P.oameni();
    const om = lista.find((u) => u.mod !== "fara" && u.cheie === (text(b.om) || "u" + ctx.user.id));
    const r = await P.scrie({ user: ctx.user, om, id: Number(b.id) || 0, zi: text(b.zi), pana: text(b.pana), stare: text(b.stare), deLa: text(b.de_la), panaLa: text(b.pana_la), nota: b.nota });
    P.uita(ctx.user.id);
    if (om && om.tip === "u") P.uita(om.id);
    if (r.ok)
      r.mesaj = r.schimbata ? `Activitatea din ${P.ziLunga(r.zile[0])} e schimbată.`
        : r.zile.length === 1 ? `Activitate adăugată pe ${P.ziLunga(r.zile[0])}. Poți adăuga încă una.`
          : `Activitate adăugată pe ${r.zile.length} zile (${P.ziRo(r.zile[0])} – ${P.ziRo(r.zile[r.zile.length - 1])}).` + (r.sarite.length ? ` ${r.sarite.length} zile au rămas neatinse (concediu sau ore deja ocupate).` : "");
    const lucreazaLa = !r.ok && Number(b.id) ? "&act=" + Number(b.id) : "";
    inapoi(ctx, r, undeInapoi(b, text(b.zi), om) + lucreazaLa);
  });

  // „scoate", nu „șterge": rutele cu „sterge” sunt doar ale administratorului.
  router.post(`${CALE}/activitate/:id/scoate`, async (ctx) => {
    const r = await P.scoate({ user: ctx.user, id: ctx.params.id });
    P.uita(ctx.user.id);
    if (r.ok && r.om && r.om.tip === "u") P.uita(r.om.id);
    if (r.ok) r.mesaj = `Activitatea din ${P.ziLunga(r.rand.zi)} a fost scoasă.`;
    inapoi(ctx, r, r.ok ? undeInapoi(ctx.body || {}, r.rand.zi, r.om) : "");
  });

  router.post(`${CALE}/concediu`, async (ctx) => {
    const b = ctx.body || {};
    const lista = await P.oameni();
    const om = lista.find((u) => u.mod !== "fara" && u.cheie === (text(b.om) || "u" + ctx.user.id));
    const r = await P.cere({ user: ctx.user, om, tip: text(b.tip), deLa: text(b.de_la), panaLa: text(b.pana_la), motiv: b.motiv, inlocuitor: b.inlocuitor });
    if (r.ok) {
      // Cererea ajunge la șeful direct; fără șef cu cont, la administratori.
      const catre = r.sefId ? [r.sefId] : lista.filter((u) => u.tip === "u" && u.rol === "admin" && u.id !== Number(ctx.user.id)).map((u) => u.id);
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
    const r = await P.raspunde({ user: ctx.user, id: ctx.params.id, aproba, raspuns: (ctx.body || {}).raspuns });
    if (r.ok) {
      const c = r.cerere;
      P.uita(c.utilizator_id);
      await AN.pune({
        utilizatorId: c.utilizator_id, deLa: ctx.user.id, cheie: "concediu-raspuns-" + c.id,
        titlu: aproba ? `Concediul ${P.ziRo(c.de_la)} – ${P.ziRo(c.pana_la)} e aprobat` : `Concediul ${P.ziRo(c.de_la)} – ${P.ziRo(c.pana_la)} a fost respins`,
        mesaj: aproba ? `Aprobat de ${ctx.user.nume}. Zilele sunt trecute în pontaj.` : `Respins de ${ctx.user.nume}: ${text((ctx.body || {}).raspuns)}`,
        legatura: CALE, etichetaLegatura: "Vezi pontajul",
      }).catch(() => 0);
      r.mesaj = aproba ? `Cererea lui ${(r.om && r.om.nume) || "colegului"} e aprobată; zilele sunt în pontaj.` : "Cererea a fost respinsă; omul e anunțat.";
    }
    inapoi(ctx, r);
  };
  router.post(`${CALE}/concediu/:id/aproba`, raspuns(true));
  router.post(`${CALE}/concediu/:id/respinge`, raspuns(false));

  router.post(`${CALE}/concediu/:id/retrage`, async (ctx) => {
    const r = await P.retrage({ user: ctx.user, id: ctx.params.id });
    if (r.ok) {
      const c = r.cerere;
      P.uita(c.utilizator_id);
      // Dacă o retrage altcineva, omul află; dacă o retrage omul, află șeful.
      const catre = Number(c.utilizator_id) !== Number(ctx.user.id) ? [Number(c.utilizator_id)] : r.om && r.om.sefId ? [r.om.sefId] : [];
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
    const oameni = (await P.oameni()).filter((u) => u.mod !== "fara" && (P.eEl(ctx.user, u) || P.raspundeDe(ctx.user, u)));
    const randuri = await P.peInterval(prima, ultima);
    const lucratoare = P.zileLucratoare(prima, ultima);
    const panaAzi = lucratoare.filter((z) => z <= azi).length;
    const stari = Object.keys(P.STARI);
    const linii = oameni.map((u) => {
      const ale = randuri.filter((r) => P.cheiaRandului(r) === u.cheie);
      const zilePe = {}; let h = 0;
      ale.forEach((r) => { (zilePe[r.stare] = zilePe[r.stare] || new Set()).add(r.zi); h += P.ore(r.de_la, r.pana_la); });
      const scrise = new Set(ale.map((r) => r.zi));
      const lipsa = lucratoare.filter((z) => z <= azi && !scrise.has(z)).length;
      return `<tr data-om="${u.cheie}"><td><strong>${esc(u.nume)}</strong>${u.faraCont ? ' <span style="font-size:11px;color:var(--text-muted)">fără cont</span>' : ""}</td>${stari.map((s) => `<td style="text-align:right">${zilePe[s] ? zilePe[s].size : ""}</td>`).join("")}<td style="text-align:right"><strong>${Math.round(h * 100) / 100 || ""}</strong></td><td style="text-align:right">${lipsa ? `<span class="pt-lipsa">${lipsa}</span>` : ""}</td></tr>`;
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
      <p style="font-size:12px;color:var(--text-muted)">Zile pe fiecare fel (o zi cu două feluri de activități se numără la amândouă) și orele scrise. „Zile necompletate” = zile lucrătoare până azi fără nimic scris.</p>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Pontaj pe lună", active: CALE, body }));
  });

  // Echipa: cine completează, cine e șeful direct, cine îi pontează pe cei fără cont. Doar adminul.
  router.get(`${CALE}/echipa`, async (ctx) => {
    if (!P.eAdmin(ctx.user)) return redirect(ctx.res, CALE);
    const toti = await P.oameni();
    const cuCont = toti.filter((u) => u.tip === "u");
    const faraCont = toti.filter((u) => u.tip === "a");
    const nume = (id) => (cuCont.find((x) => x.id === Number(id)) || {}).nume || "";
    const optiuni = (ales, fara) => cuCont.filter((x) => x.id !== fara).map((x) => `<option value="${x.id}"${Number(ales) === x.id ? " selected" : ""}>${esc(x.nume)}</option>`).join("");
    const liniiU = cuCont.map((u) => `<tr data-om="${u.cheie}"><td><strong>${esc(u.nume)}</strong></td>
        <td><select name="sef_${u.id}"><option value="">${!u.sefAles && u.sefId ? "din organigramă: " + esc(nume(u.sefId)) : "— administratorii —"}</option>${optiuni(u.sefAles, u.id)}</select></td>
        <td><select name="mod_${u.id}">
          <option value="0"${u.mod === "obligatoriu" ? " selected" : ""}>obligatoriu (fără el, ERP-ul se închide după ${P.ORA_BLOCARE}:00)</option>
          <option value="2"${u.mod === "optional" ? " selected" : ""}>opțional (apare, dar nu e obligat)</option>
          <option value="1"${u.mod === "fara" ? " selected" : ""}>fără pontaj (cont comun, nu apare)</option></select></td></tr>`).join("");
    const liniiA = faraCont.map((u) => `<tr data-om="${u.cheie}"><td><strong>${esc(u.nume)}</strong>${u.functie || u.firma ? `<br><span style="font-size:11px;color:var(--text-muted)">${esc([u.functie, u.firma].filter(Boolean).join(" · "))}</span>` : ""}</td>
        <td><select name="pontatde_${u.id}"><option value="">— administratorii —</option>${optiuni(u.sefId, 0)}</select></td>
        <td><label><input type="checkbox" name="afara_${u.id}" value="1"${u.mod === "fara" ? " checked" : ""}> fără pontaj (nu apare)</label></td></tr>`).join("");
    const body = `${STIL}
      ${text(ctx.query.ok) ? `<p class="badge verde" style="display:inline-block;margin-bottom:12px">${esc(ctx.query.ok)}</p>` : ""}
      <form method="post" action="${CALE}/echipa" data-form-echipa>
        <h2 style="font-size:16px">Oamenii cu cont</h2>
        <p style="max-width:780px;color:var(--text-muted)">Șeful direct aprobă cererile de concediu ale omului și îi poate scrie sau îndrepta pontajul. Unde nu e ales nimeni, se ia cel de deasupra lui din organigramă (dacă are cont), altfel cererile ajung la administratori.</p>
        <div class="pt-zona"><table class="pt" style="min-width:640px"><thead><tr><th>Om</th><th>Șef direct</th><th>Pontajul lui</th></tr></thead><tbody>${liniiU}</tbody></table></div>
        <h2 style="font-size:16px;margin-top:22px">Angajații fără cont în ERP (${faraCont.length})</h2>
        <p style="max-width:780px;color:var(--text-muted)">Vin din Financiar → Angajați. Nu au cum să-și scrie singuri pontajul: îl scrie cel ales la „pontat de” (șeful de schimb) sau administratorul, inclusiv concediile. Cine apare de două ori (are și cont, sub alt nume) se bifează „fără pontaj”.</p>
        <div class="pt-zona"><table class="pt" style="min-width:640px"><thead><tr><th>Om</th><th>Pontat de</th><th>Pontaj</th></tr></thead><tbody>${liniiA || '<tr><td colspan="3">Toți angajații activi au cont.</td></tr>'}</tbody></table></div>
        <p><button class="btn" type="submit">Salvează</button> <a class="btn secondary" href="${CALE}">Înapoi</a></p>
      </form>`;
    send(ctx.res, 200, layout({ user: ctx.user, title: "Pontaj · echipa și șefii direcți", active: CALE, body }));
  });

  router.post(`${CALE}/echipa`, async (ctx) => {
    if (!P.eAdmin(ctx.user)) return redirect(ctx.res, CALE);
    const b = ctx.body || {};
    const toti = await P.oameni();
    const ids = new Set(toti.filter((u) => u.tip === "u").map((u) => u.id));
    for (const u of toti) {
      if (u.tip === "u") {
        // Un formular vechi, fără câmpul omului, nu-i schimbă nimic.
        if (b["mod_" + u.id] === undefined) continue;
        const sef = Number(b["sef_" + u.id]) || null;
        const mod = [0, 1, 2].includes(Number(b["mod_" + u.id])) ? Number(b["mod_" + u.id]) : 0;
        await db.prepare("UPDATE utilizatori SET sef_id = ?, fara_pontaj = ? WHERE id = ?").run(sef && ids.has(sef) && sef !== u.id ? sef : null, mod, u.id);
      } else {
        if (b["pontatde_" + u.id] === undefined) continue;
        const cine = Number(b["pontatde_" + u.id]) || null;
        await db.prepare("UPDATE angajati SET pontat_de = ?, fara_pontaj = ? WHERE id = ?").run(cine && ids.has(cine) ? cine : null, b["afara_" + u.id] ? 1 : 0, u.id);
      }
    }
    P.uita(null);
    redirect(ctx.res, `${CALE}/echipa?ok=` + encodeURIComponent("Salvat."));
  });
}

module.exports = { register };
