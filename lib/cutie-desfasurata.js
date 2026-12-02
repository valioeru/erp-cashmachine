"use strict";
// Desfășurata unei cutii de carton: din model, dimensiuni și grosimea
// cartonului ies placa necesară, liniile de tăiere, bigurile și locul siglei.
//
// CEREREA LUI VALI, 02.12.2026: „un generator de cutii de carton cu branding
// sau fără, diverse modele ce se generează automat funcție de tip carton,
// grosimea acestuia etc. […] să se calculeze automat dimensiunile plăcii
// necesare, fișierul de tăiat pe cutter plotter sau pentru matriță".
//
// Totul e în milimetri. Modulul e pur (fără bază de date, fără pagină): îl
// folosesc pagina generatorului, fișierele de descărcat și testele.
//
// CE ESTE ȘI CE NU ESTE. Adaosurile de aici (cât se adaugă la fiecare panou
// pentru grosimea cartonului, cât e clapa de lipire, cât de late sunt
// crestăturile) sunt cele obișnuite în meserie și ajung pentru o mostră tăiată
// la plotter și pentru o ofertă. Fiecare fabrică de carton și fiecare matrițer
// își are însă adaosurile lui: înainte de matriță, desenul se verifică pe o
// mostră. Pagina spune asta pe față.
//
// O PIESĂ = { nume, latime, inaltime, taieri, biguri, tipar }
//   taieri — contururi închise (liste de puncte [x, y]); primul e conturul
//            plăcii, restul sunt decupaje din interior
//   biguri — segmente [x1, y1, x2, y2] (linii de îndoire, nu se taie)
//   tipar  — locurile siglei: { x, y, latime, inaltime, rotit, cuNume }
// Desenul e văzut dinspre fața tipărită (exteriorul cutiei).

const SIGLA = require("./sigla");

// Tipurile de carton ondulat și grosimea lor obișnuită. Grosimea se poate
// scrie și de mână — de la furnizor la furnizor diferă cu câteva zecimi.
const CARTOANE = [
  { cheie: "E", nume: "E — microondulă, 3 straturi", grosime: 1.5, straturi: 3 },
  { cheie: "B", nume: "B — 3 straturi", grosime: 3, straturi: 3 },
  { cheie: "C", nume: "C — 3 straturi", grosime: 4, straturi: 3 },
  { cheie: "EB", nume: "EB — 5 straturi", grosime: 4.5, straturi: 5 },
  { cheie: "BC", nume: "BC — 5 straturi", grosime: 7, straturi: 5 },
];
const carton = (cheie) => CARTOANE.find((c) => c.cheie === String(cheie || "").toUpperCase()) || null;

// Modelele. `exterior` = cât e cutia pe dinafară mai mare decât pe dinăuntru,
// în grosimi de carton, pe [lungime, lățime, înălțime] (+ `joc` mm la cea
// telescopică, unde capacul trebuie să alunece peste fund).
const MODELE = [
  { cheie: "0201", nume: "Cutie americană cu clape (FEFCO 0201)", scurt: "cu clape", exterior: [2, 2, 4],
    despre: "Cutia obișnuită de transport: patru clape sus și patru jos, care se întâlnesc la mijloc. Se lipește pe o latură." },
  { cheie: "0200", nume: "Cutie fără clape sus (FEFCO 0200)", scurt: "fără clape sus", exterior: [2, 2, 2],
    despre: "Ca cea americană, dar deschisă sus — pentru cutii cu capac separat sau pentru rafturi." },
  { cheie: "0203", nume: "Cutie cu clape suprapuse (FEFCO 0203)", scurt: "clape suprapuse", exterior: [2, 2, 4],
    despre: "Clapele acoperă toată lățimea și se suprapun: fund și capac duble, pentru marfă grea." },
  { cheie: "0427", nume: "Cutie autoformare, tip e-commerce (FEFCO 0427)", scurt: "autoformare", exterior: [4, 3, 2],
    despre: "Se formează fără lipici: pereți laterali dubli, capac prins de spate, cu clapă care intră în față. Se taie cu matriță sau la plotter." },
  { cheie: "tava", nume: "Tavă / capac, cu colțuri lipite", scurt: "tavă", exterior: [2, 2, 1],
    despre: "Fund cu patru pereți și patru clape de lipit la colțuri. Folosită singură (tavă) sau ca jumătate de cutie telescopică." },
  { cheie: "telescopica", nume: "Cutie telescopică: fund + capac (tip FEFCO 0300)", scurt: "telescopică", exterior: [4, 4, 2], joc: 2,
    despre: "Două tăvi: fundul și un capac puțin mai mare, care intră peste el. Sunt două plăci." },
];
const model = (cheie) => MODELE.find((m) => m.cheie === String(cheie || "")) || null;

const nr = (v) => {
  const x = Number(String(v === undefined || v === null ? "" : v).replace(",", ".").replace(/[^0-9.\-]/g, ""));
  return isFinite(x) ? x : 0;
};
const rot = (v, z) => { const p = Math.pow(10, z === undefined ? 1 : z); return Math.round(v * p) / p; };

// Din dimensiunile exterioare în cele interioare (și invers).
function interior(m, ext, t) {
  const j = m.joc || 0;
  return { L: ext.L - m.exterior[0] * t - j, W: ext.W - m.exterior[1] * t - j, H: ext.H - m.exterior[2] * t };
}
function exterior(m, int, t) {
  const j = m.joc || 0;
  return { L: int.L + m.exterior[0] * t + j, W: int.W + m.exterior[1] * t + j, H: int.H + m.exterior[2] * t };
}

// ---------------------------------------------------------------------------
// Locul siglei pe un panou. Sigla cu nume e lată (4,3 : 1) și intră doar pe
// panourile late; pe cele aproape pătrate rămâne semnul singur. Sub 12 mm nu
// se mai tipărește nimic citeț pe carton ondulat, deci nu se pune.
// ---------------------------------------------------------------------------
const RAPORT_LOGO = SIGLA.LATIME_LOGO / 100;
function loculSiglei(px, py, pw, ph, rotit) {
  if (pw <= 0 || ph <= 0) return null;
  let cuNume = pw / ph >= 1.5;
  let inaltime = cuNume ? Math.min((pw * 0.6) / RAPORT_LOGO, ph * 0.3) : Math.min(pw, ph) * 0.4;
  if (cuNume && inaltime < 12) { cuNume = false; inaltime = Math.min(pw, ph) * 0.4; }
  if (inaltime < 12) return null;
  const latime = cuNume ? inaltime * RAPORT_LOGO : inaltime;
  return { x: rot(px + (pw - latime) / 2, 2), y: rot(py + (ph - inaltime) / 2, 2), latime: rot(latime, 2), inaltime: rot(inaltime, 2), rotit: Boolean(rotit), cuNume };
}

// ---------------------------------------------------------------------------
// Cutiile cu clape: 0201, 0200, 0203. `sus` și `jos` = cât din lățimea cutiei
// acoperă o clapă: 0 (fără), 0,5 (se întâlnesc la mijloc), 1 (se suprapun).
// ---------------------------------------------------------------------------
function cuClape(d, t, sus, jos, branding) {
  const { L, W, H } = d;
  const G = t >= 4.5 ? 40 : 30;                       // clapa de lipire
  const s = Math.max(6, t + 2);                       // lățimea crestăturii dintre clape
  const clapa = (f) => (f === 1 ? W : f === 0.5 ? (W + t) / 2 : 0);
  const Fs = clapa(sus), Fj = clapa(jos);
  const Hs = H + (sus ? t : 0) + (jos ? t : 0);       // între cele două biguri orizontale
  // Panourile: lungime, lățime, lungime, lățime. Ultimul e mai scurt cu o
  // grosime, ca să nu împingă în clapa de lipire când cutia se închide.
  const x = [G];
  for (const p of [L + t, W + t, L + t, W]) x.push(x[x.length - 1] + p);
  const y1 = Fs, y2 = Fs + Hs, y3 = Fs + Hs + Fj;
  const c = Math.min(G * 0.3, 10);                    // teșitura clapei de lipire

  const contur = [[x[0], 0]];
  for (let i = 0; i < 4; i++) {
    if (i < 3 && Fs > 0) contur.push([x[i + 1] - s / 2, 0], [x[i + 1] - s / 2, y1], [x[i + 1] + s / 2, y1], [x[i + 1] + s / 2, 0]);
    else if (i === 3) contur.push([x[4], 0]);
  }
  contur.push([x[4], y3]);
  for (let i = 3; i >= 1; i--) {
    if (Fj > 0) contur.push([x[i] + s / 2, y3], [x[i] + s / 2, y2], [x[i] - s / 2, y2], [x[i] - s / 2, y3]);
  }
  contur.push([x[0], y3]);
  if (Fj > 0) contur.push([x[0], y2]);
  contur.push([0, y2 - c], [0, y1 + c]);
  if (Fs > 0) contur.push([x[0], y1]);

  const biguri = [];
  for (let i = 0; i < 4; i++) biguri.push([x[i], y1, x[i], y2]);
  for (let i = 0; i < 4; i++) {
    const st = x[i] + (i > 0 ? s / 2 : 0), dr = x[i + 1] - (i < 3 ? s / 2 : 0);
    if (Fs > 0) biguri.push([st, y1, dr, y1]);
    if (Fj > 0) biguri.push([st, y2, dr, y2]);
  }
  const tipar = [];
  if (branding) for (const i of [0, 2]) { const l = loculSiglei(x[i], y1, x[i + 1] - x[i], Hs, false); if (l) tipar.push(l); }
  return { nume: "Placă", latime: x[4], inaltime: y3, taieri: [contur], biguri, tipar };
}

// ---------------------------------------------------------------------------
// Tava: fund + patru pereți; clapele de lipit de la colțuri țin de pereții de
// sus și de jos din desen (cei lungi) și se lipesc pe dinăuntrul celor scurți.
// `siglaPe` = "perete" (tavă folosită singură) sau "fund" (capacul cutiei
// telescopice, unde fundul tăvii e fața de sus a capacului).
// ---------------------------------------------------------------------------
function tava(d, t, branding, siglaPe, nume) {
  const { L, W, H } = d;
  const Lb = L + t, Wb = W + t;                       // fundul, între biguri
  const h = H + t / 2;                                // peretele
  const g = Math.max(8, Math.min(h - 2, 30));         // clapa de colț
  const e = Math.max(1, Math.min(t, 3));              // jocul dintre clapă și peretele vecin
  const c = Math.min(g * 0.3, 8);
  const xa = h, xb = h + Lb, ya = h, yb = h + Wb, T = 2 * h + Wb;
  const contur = [
    [xa - g, c], [xa, 0], [xb, 0], [xb + g, c], [xb + g, ya - e], [xb, ya - e], [xb, ya],
    [xb + h, ya], [xb + h, yb], [xb, yb], [xb, yb + e], [xb + g, yb + e], [xb + g, T - c],
    [xb, T], [xa, T], [xa - g, T - c], [xa - g, yb + e], [xa, yb + e], [xa, yb],
    [0, yb], [0, ya], [xa, ya], [xa, ya - e], [xa - g, ya - e],
  ];
  const biguri = [
    [xa, ya, xb, ya], [xa, yb, xb, yb], [xa, ya, xa, yb], [xb, ya, xb, yb],
    [xa, 0, xa, ya - e], [xb, 0, xb, ya - e], [xa, yb + e, xa, T], [xb, yb + e, xb, T],
  ];
  const tipar = [];
  if (branding) {
    // Pe peretele de jos din desen, marginea liberă (susul peretelui) e în
    // jos: sigla stă răsturnată în desen ca să iasă dreaptă pe cutie.
    const l = siglaPe === "fund" ? loculSiglei(xa, ya, Lb, Wb, false) : loculSiglei(xa, yb, Lb, h, true);
    if (l) tipar.push(l);
  }
  return { nume: nume || "Placă", latime: xb + h, inaltime: T, taieri: [contur], biguri, tipar };
}

// ---------------------------------------------------------------------------
// Cutia autoformare (0427). De sus în jos, în desen: clapa capacului, capacul,
// peretele din spate, fundul, peretele din față. De o parte și de alta a
// fundului: peretele lateral și dublura lui, care se întoarce peste urechile
// pereților din față și din spate și se prinde cu două limbi în fund.
// ---------------------------------------------------------------------------
function autoformare(d, t, branding) {
  const { L, W, H } = d;
  const Hs = H + t;                                   // peretele, între biguri
  const Lb = L + 4 * t;                               // fundul: pe fiecare parte, o ureche și o dublură
  const Wb = W + t;                                   // loc pentru clapa capacului, în față
  const dublura = Math.max(10, Hs - t - 1);
  const tk = Math.max(15, Math.min(Hs - 2 * t, 45));  // clapa capacului
  const f = Math.max(10, Math.min(Hs - t - 2, 60));   // clapele laterale ale capacului
  const u = Math.max(10, Math.min(Wb / 2 - 5, Math.max(30, Hs)));   // urechile
  const m = Math.min(8, tk * 0.3, f * 0.3);           // teșituri
  const lw = Math.max(12, Math.min(30, Wb * 0.2));    // lățimea limbii
  const lh = t + 3;                                   // cât iese limba

  const xb = dublura + lh;                            // marginea dublurii din stânga (limbile ies până la 0)
  const xc = xb + 2 * t, xd = xc + Hs, xe = xd + Lb, xf = xe + Hs, xg = xf + 2 * t, xh = xg + dublura;
  const y1 = tk, y2 = y1 + Wb, y3 = y2 + Hs, y4 = y3 + Wb, y5 = y4 + Hs;
  const limbi = [y3 + Wb * 0.28, y3 + Wb * 0.72];

  // Jumătatea din dreapta a conturului, de sus în jos.
  const dr = [
    [xe - m, 0], [xe, y1],
    [xe + f, y1 + m], [xe + f, y2 - 2 - m], [xe, y2 - 2],
    [xe, y2 + 1], [xe + u, y2 + 1 + m], [xe + u, y3 - 2], [xe, y3 - 2],
    [xe, y3], [xf, y3], [xg, y3 + t], [xh, y3 + t],
  ];
  for (const yl of limbi) dr.push([xh, yl - lw / 2], [xh + lh, yl - lw / 2 + 2], [xh + lh, yl + lw / 2 - 2], [xh, yl + lw / 2]);
  dr.push(
    [xh, y4 - t], [xg, y4 - t], [xf, y4], [xe, y4],
    [xe, y4 + 2], [xe + u, y4 + 2], [xe + u, y5 - m], [xe, y5 - 1], [xe, y5]
  );
  const latime = xh + lh;
  const oglinda = (p) => [latime - p[0], p[1]];
  const contur = dr.concat(dr.slice().reverse().map(oglinda));

  // Fantele din fund, în care intră limbile dublurilor.
  const fante = [];
  for (const yl of limbi) {
    const f1 = [[xe - 2 * t - 0.5, yl - lw / 2 - 0.5], [xe - t, yl - lw / 2 - 0.5], [xe - t, yl + lw / 2 + 0.5], [xe - 2 * t - 0.5, yl + lw / 2 + 0.5]];
    fante.push(f1, f1.map(oglinda).reverse());
  }
  const biguri = [
    [xd, y1, xe, y1], [xd, y2, xe, y2], [xd, y3, xe, y3], [xd, y4, xe, y4],
    [xd, y1, xd, y5], [xe, y1, xe, y5],
    [xc, y3 + t, xc, y4 - t], [xb, y3 + t, xb, y4 - t], [xf, y3 + t, xf, y4 - t], [xg, y3 + t, xg, y4 - t],
  ];
  const tipar = [];
  if (branding) {
    // Capacul se citește cu fața cutiei spre tine; în desen, fața capacului e
    // în sus, deci sigla stă răsturnată.
    const l = loculSiglei(xd, y1, Lb, Wb, true);
    if (l) tipar.push(l);
  }
  return { nume: "Placă", latime, inaltime: y5, taieri: [contur].concat(fante), biguri, tipar };
}

// ---------------------------------------------------------------------------
// Punctul de intrare. `o` = { model, L, W, H, tip: "interior"|"exterior",
// grosime, branding, capac } (capac = înălțimea capacului, la telescopică).
// Întoarce { ok, eroare?, model, grosime, interior, exterior, piese, note }.
// ---------------------------------------------------------------------------
const MINIM = 20, MAXIM = 3000;
function genereaza(o) {
  const m = model(o && o.model);
  if (!m) return { ok: false, eroare: "Alege un model de cutie." };
  const t = nr(o.grosime);
  if (!(t >= 0.5 && t <= 15)) return { ok: false, eroare: "Grosimea cartonului trebuie să fie între 0,5 și 15 mm." };
  const date = { L: nr(o.L), W: nr(o.W), H: nr(o.H) };
  if (!(date.L > 0 && date.W > 0 && date.H > 0)) return { ok: false, eroare: "Scrie cele trei dimensiuni: lungime, lățime și înălțime." };
  const eExterior = String(o.tip) === "exterior";
  const int = eExterior ? interior(m, date, t) : date;
  if (!(int.L >= MINIM && int.W >= MINIM && int.H >= 10)) {
    return { ok: false, eroare: eExterior
      ? "Cu grosimea asta de carton, din dimensiunile exterioare nu mai rămâne loc înăuntru. Verifică dimensiunile."
      : `Cutia e prea mică: lungimea și lățimea de cel puțin ${MINIM} mm, înălțimea de cel puțin 10 mm.` };
  }
  if (Math.max(int.L, int.W, int.H) > MAXIM) return { ok: false, eroare: `Cea mai mare dimensiune admisă e ${MAXIM} mm.` };
  const note = [];
  // Prin convenție, lungimea e latura mare a deschiderii. Nu le întoarcem noi:
  // doar spunem, fiindcă la cutiile cu clape contează pe ce latură stau clapele.
  if (int.W > int.L) note.push("Lățimea e mai mare decât lungimea. De obicei lungimea e latura mare a deschiderii; dacă le-ai scris invers, clapele ies mai lungi decât trebuie.");
  const branding = Boolean(o.branding);
  let piese;
  if (m.cheie === "0201") piese = [cuClape(int, t, 0.5, 0.5, branding)];
  else if (m.cheie === "0200") piese = [cuClape(int, t, 0, 0.5, branding)];
  else if (m.cheie === "0203") piese = [cuClape(int, t, 1, 1, branding)];
  else if (m.cheie === "0427") {
    piese = [autoformare(int, t, branding)];
    if (int.H > int.W) note.push("La cutia autoformare, înălțimea e de obicei mai mică decât lățimea; la o cutie atât de înaltă, urechile și clapele ies scurte față de pereți.");
  } else if (m.cheie === "tava") piese = [tava(int, t, branding, "perete")];
  else {
    const hc = nr(o.capac) > 0 ? Math.min(nr(o.capac), int.H) : int.H;
    const j = m.joc || 0;
    piese = [
      tava(int, t, false, "perete", "Fund"),
      tava({ L: int.L + 2 * t + j, W: int.W + 2 * t + j, H: hc }, t, branding, "fund", "Capac"),
    ];
  }
  if (branding && !piese.some((p) => p.tipar.length)) note.push("Panoul e prea mic pentru siglă (sub 12 mm înălțime): desenul a ieșit fără tipar.");
  for (const p of piese) {
    p.latime = rot(p.latime); p.inaltime = rot(p.inaltime);
    p.taieri = p.taieri.map((c) => c.map(([x, y]) => [rot(x, 2), rot(y, 2)]));
    p.biguri = p.biguri.map((b) => b.map((v) => rot(v, 2)));
    p.arie = rot((p.latime * p.inaltime) / 1e6, 4);                       // m², placa dreptunghiulară
  }
  const r3 = (x) => ({ L: rot(x.L), W: rot(x.W), H: rot(x.H) });
  return { ok: true, model: m, grosime: t, interior: r3(int), exterior: r3(exterior(m, int, t)), piese, note, branding };
}

// ---------------------------------------------------------------------------
// Câte plăci de cutie ies dintr-o placă a furnizorului: pe rânduri și coloane,
// în picioare sau culcat (fără întrepătrunderi — așa taie și fabrica).
// ---------------------------------------------------------------------------
function incadrare(piesa, placaL, placaW) {
  const a = nr(placaL), b = nr(placaW);
  if (!(a > 0 && b > 0)) return { bucati: 0 };
  const pe = (l, w) => Math.floor(a / l) * Math.floor(b / w);
  const drept = pe(piesa.latime, piesa.inaltime), culcat = pe(piesa.inaltime, piesa.latime);
  const bucati = Math.max(drept, culcat);
  return { bucati, culcat: culcat > drept, pierdere: bucati ? rot(1 - (bucati * piesa.latime * piesa.inaltime) / (a * b), 4) : 1 };
}

// ---------------------------------------------------------------------------
// Sigla, ca linii drepte (pentru DXF): conturul din lib/sigla.js, cu curbele
// împărțite în segmente. Doar comenzile pe care le are conturul: M H V L Q A Z.
// ---------------------------------------------------------------------------
function conturInLinii(d, pasi) {
  const n = pasi || 6;
  const buc = String(d).match(/[MHVLQAZ]|-?\d*\.?\d+(?:e-?\d+)?/gi) || [];
  const contururi = [];
  let cur = null, x = 0, y = 0, i = 0, cmd = "";
  const num = () => Number(buc[i++]);
  while (i < buc.length) {
    if (/[MHVLQAZ]/i.test(buc[i])) cmd = buc[i++].toUpperCase();
    if (cmd === "M") { x = num(); y = num(); cur = [[x, y]]; contururi.push(cur); cmd = "L"; }
    else if (cmd === "L") { x = num(); y = num(); cur.push([x, y]); }
    else if (cmd === "H") { x = num(); cur.push([x, y]); }
    else if (cmd === "V") { y = num(); cur.push([x, y]); }
    else if (cmd === "Q") {
      const cx = num(), cy = num(), ex = num(), ey = num();
      for (let k = 1; k <= n; k++) { const s = k / n, r = 1 - s; cur.push([r * r * x + 2 * r * s * cx + s * s * ex, r * r * y + 2 * r * s * cy + s * s * ey]); }
      x = ex; y = ey;
    } else if (cmd === "A") {
      // Arc de cerc (rx = ry), cum are sigla la colțuri.
      const rx = num(); num(); num(); const mare = num(), sens = num(), ex = num(), ey = num();
      const dx = (x - ex) / 2, dy = (y - ey) / 2, dist = Math.hypot(dx, dy);
      const r = Math.max(rx, dist);
      const hh = Math.sqrt(Math.max(0, r * r - dist * dist));
      const semn = mare === sens ? -1 : 1;
      const mx = (x + ex) / 2, my = (y + ey) / 2;
      const cx = mx + (semn * hh * dy) / (dist || 1), cy = my - (semn * hh * dx) / (dist || 1);
      let a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ey - cy, ex - cx);
      if (sens && a1 < a0) a1 += 2 * Math.PI;
      if (!sens && a1 > a0) a1 -= 2 * Math.PI;
      for (let k = 1; k <= n; k++) { const a = a0 + ((a1 - a0) * k) / n; cur.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
      x = ex; y = ey;
    } else if (cmd === "Z") { if (cur && cur.length) { x = cur[0][0]; y = cur[0][1]; } }
    else i++;
  }
  return contururi.filter((c) => c.length > 1);
}
// Contururile siglei, așezate pe placă la locul din `l`.
function siglaPePlaca(l) {
  const s = l.inaltime / 100;
  const cont = conturInLinii(SIGLA.SEMN).concat(l.cuNume ? conturInLinii(SIGLA.NUME) : []);
  const lat = l.cuNume ? SIGLA.LATIME_LOGO : 100;
  return cont.map((c) => c.map(([x, y]) => (l.rotit ? [l.x + (lat - x) * s, l.y + (100 - y) * s] : [l.x + x * s, l.y + y * s])));
}

// ---------------------------------------------------------------------------
// SVG. Culorile sunt cele cu care lucrează plotterele și matrițerii: roșu =
// tăiere, albastru = big, negru = tipar. Fiecare pe stratul lui (<g id>).
//   opt.cote     — cu dimensiunile scrise pe margine (pentru pagină, nu pentru plotter)
//   opt.latimePx — lățimea pe ecran; fără ea, fișierul e în milimetri reali
// ---------------------------------------------------------------------------
const CULOARE = { taiere: "#e2231a", big: "#1f5fbf", tipar: "#000000" };
const f2 = (v) => String(rot(v, 2));
function svg(piesa, opt) {
  const o = opt || {};
  const mrg = o.cote ? Math.max(piesa.latime, piesa.inaltime) * 0.06 + 6 : 2;
  const W = piesa.latime + 2 * mrg, H = piesa.inaltime + 2 * mrg;
  const gros = o.cote ? Math.max(piesa.latime, piesa.inaltime) / 500 : 0.35;
  const taieri = piesa.taieri.map((c) => "M" + c.map((p) => f2(p[0]) + " " + f2(p[1])).join("L") + "Z").join(" ");
  const biguri = piesa.biguri.map((b) => `M${f2(b[0])} ${f2(b[1])}L${f2(b[2])} ${f2(b[3])}`).join(" ");
  const tipar = piesa.tipar.map((l) => {
    const s = l.inaltime / 100, lat = l.cuNume ? SIGLA.LATIME_LOGO : 100;
    const tr = l.rotit
      ? `translate(${f2(l.x + lat * s)} ${f2(l.y + l.inaltime)}) rotate(180) scale(${rot(s, 5)})`
      : `translate(${f2(l.x)} ${f2(l.y)}) scale(${rot(s, 5)})`;
    return `<g transform="${tr}"><path fill-rule="evenodd" d="${SIGLA.SEMN}"/>${l.cuNume ? `<path d="${SIGLA.NUME}"/>` : ""}</g>`;
  }).join("");
  let cote = "";
  if (o.cote) {
    const fs = Math.max(piesa.latime, piesa.inaltime) / 45;
    cote = `<g id="cote" fill="#555" font-family="Arial, sans-serif" font-size="${f2(fs)}" text-anchor="middle">` +
      `<text x="${f2(piesa.latime / 2)}" y="${f2(-fs * 0.6)}">${f2(piesa.latime)} mm</text>` +
      `<text transform="translate(${f2(-fs * 0.6)} ${f2(piesa.inaltime / 2)}) rotate(-90)">${f2(piesa.inaltime)} mm</text></g>`;
  }
  const marime = o.latimePx ? `width="${o.latimePx}" style="max-width:100%;height:auto"` : `width="${f2(W)}mm" height="${f2(H)}mm"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f2(-mrg)} ${f2(-mrg)} ${f2(W)} ${f2(H)}" ${marime} role="img" aria-label="Desfășurata cutiei">` +
    (o.cote ? `<rect x="${f2(-mrg)}" y="${f2(-mrg)}" width="${f2(W)}" height="${f2(H)}" fill="#fff"/>` : "") +
    `<g id="tipar" fill="${CULOARE.tipar}">${tipar}</g>` +
    `<g id="big" fill="none" stroke="${CULOARE.big}" stroke-width="${f2(gros)}" stroke-dasharray="${f2(gros * 6)} ${f2(gros * 4)}"><path d="${biguri}"/></g>` +
    `<g id="taiere" fill="none" stroke="${CULOARE.taiere}" stroke-width="${f2(gros)}" stroke-linejoin="round"><path d="${taieri}"/></g>` +
    cote + `</svg>`;
}

// ---------------------------------------------------------------------------
// DXF (R12, text): îl deschid programele de plotter, AutoCAD, ArtiosCAD,
// Illustrator, Inkscape. Trei straturi: TAIERE (roșu), BIG (albastru), TIPAR
// (negru). În DXF axa Y urcă, deci desenul se întoarce pe verticală.
// ---------------------------------------------------------------------------
function dxf(piesa) {
  const Y = (y) => f2(piesa.inaltime - y);
  const linii = [];
  const linie = (strat, a, b) => linii.push("0", "LINE", "8", strat, "10", f2(a[0]), "20", Y(a[1]), "30", "0", "11", f2(b[0]), "21", Y(b[1]), "31", "0");
  const inchis = (strat, c) => { for (let i = 0; i < c.length; i++) linie(strat, c[i], c[(i + 1) % c.length]); };
  for (const c of piesa.taieri) inchis("TAIERE", c);
  for (const b of piesa.biguri) linie("BIG", [b[0], b[1]], [b[2], b[3]]);
  for (const l of piesa.tipar) for (const c of siglaPePlaca(l)) inchis("TIPAR", c);
  const strat = (nume, culoare, tip) => ["0", "LAYER", "2", nume, "70", "0", "62", String(culoare), "6", tip];
  return [
    "0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1009",
    "9", "$EXTMIN", "10", "0", "20", "0", "30", "0", "9", "$EXTMAX", "10", f2(piesa.latime), "20", f2(piesa.inaltime), "30", "0", "0", "ENDSEC",
    "0", "SECTION", "2", "TABLES",
    "0", "TABLE", "2", "LTYPE", "70", "1", "0", "LTYPE", "2", "CONTINUOUS", "70", "0", "3", "Solid line", "72", "65", "73", "0", "40", "0.0", "0", "ENDTAB",
    "0", "TABLE", "2", "LAYER", "70", "3",
    ...strat("TAIERE", 1, "CONTINUOUS"), ...strat("BIG", 5, "CONTINUOUS"), ...strat("TIPAR", 7, "CONTINUOUS"),
    "0", "ENDTAB", "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES", ...linii, "0", "ENDSEC", "0", "EOF", "",
  ].join("\r\n");
}

// ---------------------------------------------------------------------------
// Descrierea liberă: „cutie 300x200x150 interior, carton BC, cu brand".
// Întoarce doar ce a înțeles; restul rămâne cum era în formular.
// ---------------------------------------------------------------------------
function dinDescriere(text) {
  const brut = String(text || "");
  const s = " " + brut.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ") + " ";
  const r = {};
  const inteles = [];
  // Dimensiunile: trei numere legate cu x, ×, * sau „pe".
  const dm = s.match(/(\d+(?:[.,]\d+)?)\s*(mm|cm|m)?\s*(?:x|×|\*|pe)\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m)?\s*(?:x|×|\*|pe)\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|m)?/);
  if (dm) {
    const um = dm[6] || dm[4] || dm[2] || "mm";
    const k = um === "cm" ? 10 : um === "m" ? 1000 : 1;
    r.L = rot(nr(dm[1]) * k); r.W = rot(nr(dm[3]) * k); r.H = rot(nr(dm[5]) * k);
    inteles.push(`dimensiuni ${r.L} × ${r.W} × ${r.H} mm`);
  }
  if (/\bexter/.test(s) || /\bpe dinafara\b/.test(s) || /\bgabarit/.test(s)) { r.tip = "exterior"; inteles.push("exterioare"); }
  else if (/\binter/.test(s) || /\bpe dinauntru\b/.test(s) || /\butil/.test(s)) { r.tip = "interior"; inteles.push("interioare"); }
  // Modelul: codul FEFCO scris pe față bate orice cuvânt.
  const cod = s.match(/\b(0201|0200|0203|0427)\b/);
  if (cod) r.model = cod[1];
  else if (/telescop|capac si fund|fund si capac|cu capac separat/.test(s)) r.model = "telescopica";
  else if (/autoform|e-?commerce|ecomm|mailer|pizza|curier|fara lipi/.test(s)) r.model = "0427";
  else if (/\btav[aei]\b|\bcapac\b/.test(s)) r.model = "tava";
  else if (/fara clape|fara capac|deschisa sus/.test(s)) r.model = "0200";
  else if (/suprapus/.test(s)) r.model = "0203";
  else if (/american|cu clape|clape/.test(s)) r.model = "0201";
  if (r.model) inteles.push("model " + model(r.model).scurt);
  // Cartonul: tipul de ondulă sau numărul de straturi.
  const onda = s.match(/\b(?:onda|ondul[a-z]*|carton|tip|co)\s*(bc|eb|b|c|e)\b/) || s.match(/\b(bc|eb)\b/);
  if (onda) r.carton = onda[1].toUpperCase();
  else if (/micro\s*ondul/.test(s)) r.carton = "E";
  else if (/\b(5|cinci)\s*straturi\b|\bco\s*5\b|\bdublu\s*ondul/.test(s)) r.carton = "BC";
  else if (/\b(3|trei)\s*straturi\b|\bco\s*3\b/.test(s)) r.carton = "B";
  if (r.carton) inteles.push("carton " + r.carton);
  const gr = s.match(/grosime(?:a)?\s*(?:de\s*)?(\d+(?:[.,]\d+)?)\s*mm/) || s.match(/(\d+(?:[.,]\d+)?)\s*mm\s*grosime/);
  if (gr) { r.grosime = nr(gr[1]); inteles.push("grosime " + String(r.grosime).replace(".", ",") + " mm"); }
  if (/fara (brand|sigla|logo|print|tipar|imprim)|neutr|neimprim|simpla\b/.test(s)) { r.branding = false; inteles.push("fără branding"); }
  else if (/brand|sigla|logo|personaliz|imprimat|cu print|tiparit/.test(s)) { r.branding = true; inteles.push("cu branding"); }
  r.inteles = inteles;
  return r;
}

module.exports = { CARTOANE, MODELE, CULOARE, carton, model, interior, exterior, genereaza, incadrare, svg, dxf, dinDescriere, conturInLinii, siglaPePlaca, loculSiglei };
