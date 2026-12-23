"use strict";
// Topul de vânzări al lunii, arătat fiecărui om la prima deschidere a ERP-ului
// din zi (Vali, 23.12.2026: „să apară poza cu top vânzări luna curentă, cu unul
// dintre cei 3 oameni de vânzări, când deschizi ERP-ul prima dată într-o zi.
// Tuturor, cu felicitări și un mesaj funny! O dată pe zi, funcție de vânzări,
// iar în ultima zi a lunii cu vânzătorul lunii și artificii, o mică animație,
// iar poza vânzătorului să aibă o coroană regală pe cap doar în ultima zi a
// fiecărei luni").
//
// CUM SE SOCOTEȘTE. Vânzările lunii = valoarea fără TVA a facturilor de vânzare
// emise în luna curentă (fără anulate, ciorne și cele între firmele noastre),
// pe agentul facturii. Intră în top doar oamenii cu rolul „Agent vânzări".
// Dacă luna n-are încă nicio vânzare, nu se arată nimic.
//
// CE SE ARATĂ. Poza, numele, felicitarea și o vorbă în glumă. Sumele NU se
// arată: fereastra o vede toată firma. În ultima zi lucrătoare a lunii (și în
// zilele de după ea, până se termină luna) liderul e „vânzătorul lunii": are
// coroană pe poză și pornesc artificiile.
//
// REGULA GLUMELOR, ca în lib/vorbe.js: se râde cu cel de pe locul întâi, nu de
// ceilalți doi și nu de cum arată cineva. Aceeași vorbă merge la oricine.
const db = () => require("./db");
const P = require("./pontaj"); // zilele: ora României, sărbători, zile lucrătoare

const LUNI = ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"];
const prenume = (nume) => String(nume || "").trim().split(/\s+/)[0] || "";

const VORBE_ZI = [
  "{p} e pe primul loc. Telefonul a cerut deja pauză de masă.",
  "{p} conduce topul. Se zvonește că și clienții sună singuri, de frică să nu rămână pe dinafară.",
  "Azi fruntea topului e {p}. Cafeaua de dimineață a fost, evident, una bună.",
  "{p} e sus. Dacă vezi pe cineva zâmbind la facturi, acum știi de ce.",
  "Primul loc: {p}. Ofertele pleacă mai repede decât se răcește cafeaua.",
  "{p} ține topul. Calculatorul de prețuri a cerut spor de noapte.",
  "{p} e lider. Mai sunt zile în lună, deci cursa rămâne deschisă — spor la toți!",
  "Locul întâi, {p}. Paleții din depozit au început să se salute când trec.",
  "{p} trage topul după sine. Restul echipei e la un telefon distanță de surpriză.",
  "{p} e în frunte. Dacă ofertele ar avea aripi, ar fi zburat deja la clienți.",
  "Topul zilei: {p}. Imprimanta de facturi a cerut și ea o mărire.",
  "{p} e pe val. Luna nu s-a terminat, dar ritmul e de finală.",
];
const VORBE_FINAL = [
  "Luna s-a încheiat, iar coroana merge la {p}. Se poartă cu grijă: nu intră la mașina de spălat.",
  "{p} e vânzătorul lunii! Coroana e pe cap, artificiile sunt din partea casei.",
  "Majestate {p}, luna e a ta. De mâine contorul pornește de la zero, deci bucură-te azi.",
  "Vânzătorul lunii: {p}. Coroana e de împrumut — luna viitoare se joacă din nou.",
];

function ultimaZiLucratoare(luna) {
  const [an, l] = luna.split("-").map(Number);
  let z = new Date(Date.UTC(an, l, 0, 12)).toISOString().slice(0, 10);
  for (let i = 0; i < 10 && !P.eLucratoare(z); i++) z = P.plus(z, -1);
  return z;
}

// Agenții de vânzări, în ordinea vânzărilor lunii (fără TVA).
async function clasament(luna) {
  const [an, l] = luna.split("-").map(Number);
  const deLa = luna + "-01";
  const panaLa = new Date(Date.UTC(an, l, 1, 12)).toISOString().slice(0, 10);
  const r = await db().prepare(
    `SELECT u.id, u.nume, u.poza, COALESCE(SUM(fl.cantitate * fl.pret_unitar), 0) AS net
       FROM utilizatori u
       LEFT JOIN facturi f ON f.agent_id = u.id AND f.directie = 'vanzare' AND f.status NOT IN ('anulata', 'ciorna', 'necunoscut')
        AND COALESCE(f.intercompany, 0) = 0 AND COALESCE(f.activ, 1) = 1 AND f.data_emiterii >= ? AND f.data_emiterii < ?
       LEFT JOIN facturi_linii fl ON fl.factura_id = f.id
      WHERE u.activ = 1 AND u.rol = 'vanzari'
      GROUP BY u.id, u.nume, u.poza
      ORDER BY net DESC, u.nume`
  ).all(deLa, panaLa).catch(() => []);
  return r.map((x) => ({ id: Number(x.id), nume: x.nume, poza: x.poza || "", net: Number(x.net) || 0 }));
}

// Ce se arată azi: liderul, vorba, și dacă e ziua coroanei.
async function alZilei(moment, fortatFinal) {
  const zi = P.acumRo(moment).zi;
  const luna = zi.slice(0, 7);
  const top = await clasament(luna);
  const lider = top[0];
  if (!lider || !(lider.net > 0)) return null;
  const final = fortatFinal === undefined ? zi >= ultimaZiLucratoare(luna) : Boolean(fortatFinal);
  const vorbe = final ? VORBE_FINAL : VORBE_ZI;
  // Aceeași vorbă pentru toată lumea în ziua respectivă, alta a doua zi.
  const nrZi = Math.floor(Date.parse(zi + "T12:00:00Z") / 86400000);
  const p = prenume(lider.nume);
  return {
    zi, final,
    luna: LUNI[Number(luna.slice(5)) - 1] + " " + luna.slice(0, 4),
    nume: lider.nume, poza: lider.poza,
    titlu: final ? "Vânzătorul lunii " + LUNI[Number(luna.slice(5)) - 1] : "Locul 1 la vânzări în " + LUNI[Number(luna.slice(5)) - 1],
    felicitare: final ? `Felicitări, ${p}! Cele mai mari vânzări din toată luna.` : `Felicitări, ${p}! Cele mai mari vânzări de până azi.`,
    mesaj: vorbe[nrZi % vorbe.length].replace(/\{p\}/g, p),
  };
}

async function aVazut(userId, zi) {
  return Boolean(await db().prepare("SELECT 1 AS da FROM top_vanzari_vazut WHERE utilizator_id = ? AND zi = ?").get(Number(userId), zi).catch(() => null));
}
async function vazut(userId, zi) {
  await db().prepare("INSERT INTO top_vanzari_vazut (utilizator_id, zi, la) VALUES (?, ?, ?) ON CONFLICT (utilizator_id, zi) DO NOTHING")
    .run(Number(userId), zi, new Date().toISOString().slice(0, 19).replace("T", " ")).catch(() => null);
}

// Fereastra, pusă de layout pe orice pagină a omului autentificat. Întreabă
// serverul o dată pe zi (își ține minte ziua și în browser, ca să nu întrebe
// la fiecare pagină). „?top=proba" și „?top=final" o arată oricând, de probă.
function inPagina() {
  return `
<style>
  .topv-fundal { position:fixed; inset:0; z-index:400; background:rgba(16,24,40,.62); display:flex; align-items:center; justify-content:center; padding:16px; }
  .topv-cutie { position:relative; background:#fff; border-radius:18px; max-width:440px; width:100%; padding:30px 26px 22px; text-align:center; box-shadow:0 24px 60px rgba(0,0,0,.35); animation:topv-intra .45s cubic-bezier(.2,1.3,.4,1); }
  @keyframes topv-intra { from { transform:scale(.7) translateY(30px); opacity:0; } to { transform:none; opacity:1; } }
  .topv-sus { font-size:12px; letter-spacing:.12em; text-transform:uppercase; color:#b54708; font-weight:700; }
  .topv-titlu { font-size:22px; font-weight:800; margin:4px 0 16px; color:#101828; }
  .topv-poza-rama { position:relative; width:168px; height:168px; margin:10px auto 14px; }
  .topv-poza-rama.cu-coroana { margin-top:84px; }
  .topv-poza { width:168px; height:168px; border-radius:50%; object-fit:cover; border:5px solid #fdb022; box-shadow:0 8px 24px rgba(181,71,8,.3); background:#f2f4f7; display:flex; align-items:center; justify-content:center; font-size:60px; font-weight:800; color:#b54708; }
  .topv-coroana { position:absolute; left:50%; top:-62px; width:124px; transform:translateX(-50%) rotate(-7deg); filter:drop-shadow(0 4px 6px rgba(0,0,0,.3)); animation:topv-coroana 1s .35s cubic-bezier(.3,1.6,.5,1) both; }
  @keyframes topv-coroana { from { top:-220px; opacity:0; transform:translateX(-50%) rotate(-40deg); } to { top:-62px; opacity:1; transform:translateX(-50%) rotate(-7deg); } }
  .topv-loc { position:absolute; right:-4px; bottom:2px; background:#fdb022; color:#fff; font-weight:800; border-radius:50%; width:44px; height:44px; line-height:44px; font-size:20px; border:3px solid #fff; }
  .topv-nume { font-size:24px; font-weight:800; color:#101828; }
  .topv-felicitare { font-size:15px; margin:6px 0 10px; color:#344054; }
  .topv-mesaj { font-size:15px; background:#fffaeb; border-radius:12px; padding:12px 14px; color:#7a2e0e; margin:0 0 18px; }
  .topv-artificii { position:fixed; inset:0; z-index:401; pointer-events:none; }
  .topv-cutie .btn { position:relative; z-index:402; }
</style>
<script>
(function () {
  var proba = (location.search.match(/[?&]top=(proba|final)/) || [])[1] || "";
  var azi = new Date().toISOString().slice(0, 10);
  try { if (!proba && localStorage.getItem("topv-zi") === azi) return; } catch (e) {}
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  var COROANA = '<svg class="topv-coroana" viewBox="0 0 124 84" aria-hidden="true"><defs><linearGradient id="topv-aur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe17a"/><stop offset="1" stop-color="#e59f0b"/></linearGradient></defs>' +
    '<path d="M8 70 L2 20 L32 44 L62 6 L92 44 L122 20 L116 70 Z" fill="url(#topv-aur)" stroke="#b45309" stroke-width="3" stroke-linejoin="round"/>' +
    '<rect x="8" y="66" width="108" height="14" rx="4" fill="#f59e0b" stroke="#b45309" stroke-width="3"/>' +
    '<circle cx="2" cy="19" r="6" fill="#ef4444" stroke="#b45309" stroke-width="2"/><circle cx="62" cy="7" r="7" fill="#3b82f6" stroke="#b45309" stroke-width="2"/><circle cx="122" cy="19" r="6" fill="#ef4444" stroke="#b45309" stroke-width="2"/>' +
    '<circle cx="34" cy="73" r="4" fill="#10b981"/><circle cx="62" cy="73" r="4" fill="#ef4444"/><circle cx="90" cy="73" r="4" fill="#3b82f6"/></svg>';
  function artificii() {
    var c = document.createElement("canvas"); c.className = "topv-artificii"; document.body.appendChild(c);
    var x = c.getContext("2d"), W, H, bucati = [], pornit = Date.now(), DURATA = 9000;
    function masoara() { W = c.width = innerWidth; H = c.height = innerHeight; } masoara(); addEventListener("resize", masoara);
    var CULORI = ["#fdb022", "#f04438", "#2e90fa", "#12b76a", "#ee46bc", "#ffffff", "#ffe17a"];
    function explozie() {
      var cx = W * (0.15 + Math.random() * 0.7), cy = H * (0.12 + Math.random() * 0.4), col = CULORI[Math.floor(Math.random() * CULORI.length)], n = 46 + Math.floor(Math.random() * 30);
      for (var i = 0; i < n; i++) { var a = (Math.PI * 2 * i) / n, v = 2 + Math.random() * 4.2; bucati.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, viata: 1, col: Math.random() < 0.2 ? "#fff" : col }); }
    }
    var ultima = 0;
    function pas() {
      var t = Date.now() - pornit;
      x.clearRect(0, 0, W, H);
      if (t < DURATA - 1800 && t - ultima > 420) { explozie(); if (Math.random() < 0.5) explozie(); ultima = t; }
      bucati = bucati.filter(function (b) { return b.viata > 0.02; });
      bucati.forEach(function (b) {
        b.x += b.vx; b.y += b.vy; b.vy += 0.045; b.vx *= 0.985; b.vy *= 0.985; b.viata -= 0.012;
        x.globalAlpha = Math.max(0, b.viata); x.fillStyle = b.col; x.beginPath(); x.arc(b.x, b.y, 2.6, 0, 6.3); x.fill();
      });
      x.globalAlpha = 1;
      if (t < DURATA || bucati.length) requestAnimationFrame(pas); else c.remove();
    }
    explozie(); explozie(); pas();
    return c;
  }
  function arata(d) {
    var f = document.createElement("div"); f.className = "topv-fundal"; f.setAttribute("data-top-vanzari", d.final ? "final" : "zi");
    var initiale = String(d.nume || "").split(/\\s+/).map(function (w) { return w.charAt(0); }).join("").slice(0, 2).toUpperCase();
    var poza = d.poza ? '<img class="topv-poza" src="' + esc(d.poza) + '" alt="' + esc(d.nume) + '">' : '<div class="topv-poza">' + esc(initiale) + "</div>";
    f.innerHTML = '<div class="topv-cutie" role="dialog" aria-label="Topul de vânzări">' +
      '<div class="topv-sus">' + (d.final ? "🏆 " : "⭐ ") + esc(d.luna) + "</div>" +
      '<div class="topv-titlu">' + esc(d.titlu) + "</div>" +
      '<div class="topv-poza-rama' + (d.final ? " cu-coroana" : "") + '">' + (d.final ? COROANA : "") + poza + '<span class="topv-loc">1</span></div>' +
      '<div class="topv-nume">' + esc(d.nume) + "</div>" +
      '<div class="topv-felicitare">' + esc(d.felicitare) + "</div>" +
      '<div class="topv-mesaj">' + esc(d.mesaj) + "</div>" +
      '<button type="button" class="btn" data-topv-inchide>' + (d.final ? "Trăiască vânzătorul lunii!" : "Bravo! La treabă") + "</button></div>";
    document.body.appendChild(f);
    var foc = d.final && !(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) ? artificii() : null;
    function inchide() {
      f.remove(); if (foc) foc.remove();
      try { localStorage.setItem("topv-zi", azi); } catch (e) {}
      if (!proba) fetch("/top-vanzari/vazut", { method: "POST", credentials: "same-origin" }).catch(function () {});
    }
    f.querySelector("[data-topv-inchide]").addEventListener("click", inchide);
    f.addEventListener("click", function (e) { if (e.target === f) inchide(); });
    document.addEventListener("keydown", function esc2(e) { if (e.key === "Escape") { inchide(); document.removeEventListener("keydown", esc2); } });
  }
  setTimeout(function () {
    fetch("/top-vanzari/azi.json" + (proba ? "?proba=" + proba : ""), { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) return;
        if (!d.arata) { try { if (!proba && d.zi) localStorage.setItem("topv-zi", azi); } catch (e) {} return; }
        arata(d);
      })
      .catch(function () {});
  }, 700);
})();
</script>`;
}

module.exports = { clasament, alZilei, aVazut, vazut, inPagina, ultimaZiLucratoare, VORBE_ZI, VORBE_FINAL };
