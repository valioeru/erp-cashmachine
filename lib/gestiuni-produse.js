"use strict";
// Gestiunile produselor (Vali, 18.12.2026): „să poți introduce gestiuni noi și să poți muta
// un cod/articol de pe o gestiune pe alta" — pagina cu lista gestiunilor, Produse → Gestiuni.
//
// CE E O GESTIUNE AICI. Gestiunea din contabilitate în care stă produsul: textul din
// `produse.gestiune` (Marfă, Materii prime, Produse finite…). Până acum exista doar ca text
// scris pe fișa fiecărui produs: o gestiune nouă apărea abia când o scria cineva pe un produs,
// iar mutarea se făcea produs cu produs. Nu e depozitul fizic (CT-Park) și nu mută stoc.
//
// CUM SE ȚINE.
//   • gestiuni_produse — gestiunile adăugate de mână, ca una nouă să existe și înainte să aibă
//     produse. Lista paginii = tabelul ăsta + ce scrie deja pe produse.
//   • gestiuni_mutari  — urma fiecărei mutări: produsul, din ce gestiune, în care, cine, când.
// Mutarea schimbă doar `produse.gestiune`. Tot ce citește gestiunea produsului (categoriile de
// materii prime, notele contabile, filtrele din Produse) vede valoarea nouă de îndată.
const db = () => require("./db");
const FARA = "__fara__";        // „fără gestiune", în filtre
const LIMITA = 500;
const acumRo = () => new Date().toLocaleString("sv-SE", { timeZone: "Europe/Bucharest" }).replace("T", " ").slice(0, 19);
const curat = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, 80);
const cheie = (s) => curat(s).toLowerCase();
// Produsele care contează: active și neunificate în alt cod.
const VII = "p.activ = 1 AND p.fuzionat_in IS NULL";

// Cine adaugă gestiuni și mută coduri: administratorul, financiarul și gestionarul.
const poate = (u) => Boolean(u && ["admin", "financiar", "depozit"].includes(String(u.rol)));

// Lista: fiecare gestiune o singură dată (fără deosebire de litere mari/mici), cu câte produse are.
// `pe`  — [{ gestiune, n }] din produse; `adaugate` — [{ nume }] din gestiuni_produse.
function aduna(pe, adaugate) {
  const h = new Map();
  for (const r of pe || []) {
    const nume = curat(r.gestiune);
    if (!nume) continue;
    const x = h.get(cheie(nume)) || { nume, produse: 0, scrieri: [] };
    x.produse += Number(r.n) || 0;
    x.scrieri.push(String(r.gestiune));
    h.set(cheie(nume), x);
  }
  for (const r of adaugate || []) {
    const nume = curat(r.nume);
    if (nume && !h.has(cheie(nume))) h.set(cheie(nume), { nume, produse: 0, scrieri: [] });
  }
  return [...h.values()].sort((a, b) => a.nume.localeCompare(b.nume, "ro"));
}

async function lista() {
  const pe = await db().prepare(`SELECT p.gestiune, COUNT(*) AS n FROM produse p WHERE ${VII} AND TRIM(COALESCE(p.gestiune, '')) <> '' GROUP BY p.gestiune`).all();
  const adaugate = await db().prepare("SELECT nume FROM gestiuni_produse ORDER BY nume").all().catch(() => []);
  const fara = await db().prepare(`SELECT COUNT(*) AS n FROM produse p WHERE ${VII} AND TRIM(COALESCE(p.gestiune, '')) = ''`).get();
  return { gestiuni: aduna(pe, adaugate), fara: Number((fara && fara.n) || 0) };
}

async function adauga(nume, user) {
  if (!poate(user)) return { ok: false, eroare: "Gestiuni noi adaugă administratorul, financiarul sau gestionarul." };
  const n = curat(nume);
  if (n.length < 2) return { ok: false, eroare: "Scrie numele gestiunii." };
  const { gestiuni } = await lista();
  const exista = gestiuni.find((g) => cheie(g.nume) === cheie(n));
  if (exista) return { ok: false, eroare: `Gestiunea „${exista.nume}” există deja.` };
  await db().prepare("INSERT INTO gestiuni_produse (nume, creata_de, creata_la) VALUES (?, ?, ?)").run(n, (user && user.nume) || null, acumRo());
  return { ok: true, nume: n };
}

// Produsele unei gestiuni și/sau după cod ori denumire. Fără niciun filtru nu întoarce nimic:
// tot nomenclatorul nu are ce căuta într-o listă de bifat.
async function produse({ gestiune, q } = {}) {
  const g = String(gestiune == null ? "" : gestiune);
  const text = curat(q);
  if (!g && text.length < 2) return { randuri: [], taiat: false, faraFiltru: true };
  const unde = [VII], args = [];
  if (g === FARA) unde.push("TRIM(COALESCE(p.gestiune, '')) = ''");
  else if (g) { unde.push("LOWER(TRIM(REGEXP_REPLACE(COALESCE(p.gestiune, ''), '\\s+', ' ', 'g'))) = ?"); args.push(cheie(g)); }
  if (text.length >= 2) {
    unde.push("(LOWER(p.denumire) LIKE ? OR LOWER(COALESCE(p.cod, '')) LIKE ? OR LOWER(COALESCE(p.cod_generat, '')) LIKE ?)");
    const t = "%" + text.toLowerCase().replace(/[%_]/g, "") + "%";
    args.push(t, t, t);
  }
  const r = await db().prepare(
    `SELECT p.id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod, p.gestiune, p.categorie
       FROM produse p WHERE ${unde.join(" AND ")} ORDER BY p.denumire LIMIT ${LIMITA + 1}`
  ).all(...args);
  return { randuri: r.slice(0, LIMITA), taiat: r.length > LIMITA, faraFiltru: false };
}

// Mută produsele bifate în gestiunea aleasă. Gestiunea trebuie să existe în listă (una nouă se
// adaugă întâi). Produsele aflate deja acolo se sar. Întoarce câte s-au mutat.
async function muta({ ids, in: catre, user } = {}) {
  if (!poate(user)) return { ok: false, eroare: "Coduri mută administratorul, financiarul sau gestionarul." };
  const alese = [...new Set((Array.isArray(ids) ? ids : String(ids == null ? "" : ids).split(",")).map((x) => parseInt(x, 10)).filter((x) => x > 0))];
  if (!alese.length) return { ok: false, eroare: "Bifează produsele pe care le muți." };
  const { gestiuni } = await lista();
  const g = gestiuni.find((x) => cheie(x.nume) === cheie(catre));
  if (!g) return { ok: false, eroare: "Alege gestiunea în care se mută. Dacă e una nouă, adaug-o întâi în listă." };
  const pr = await db().prepare(`SELECT p.id, p.gestiune FROM produse p WHERE ${VII} AND p.id IN (${alese.join(",")})`).all();
  const deMutat = pr.filter((p) => curat(p.gestiune) !== g.nume);
  const cand = acumRo(), cine = (user && user.nume) || null;
  for (const p of deMutat) {
    await db().prepare("UPDATE produse SET gestiune = ? WHERE id = ?").run(g.nume, p.id);
    await db().prepare("INSERT INTO gestiuni_mutari (produs_id, din, in_gestiune, mutat_de, mutat_la) VALUES (?, ?, ?, ?, ?)").run(p.id, curat(p.gestiune) || null, g.nume, cine, cand);
  }
  if (deMutat.length) console.log(`[gestiuni] ${deMutat.length} ${deMutat.length === 1 ? "produs mutat" : "produse mutate"} în „${g.nume}” de ${cine || "?"}`);
  return { ok: true, mutate: deMutat.length, sarite: pr.length - deMutat.length, in: g.nume };
}

function mutari(cate) {
  return db().prepare(
    `SELECT m.mutat_la, m.mutat_de, m.din, m.in_gestiune, p.id AS produs_id, p.denumire, COALESCE(NULLIF(TRIM(p.cod), ''), p.cod_generat) AS cod
       FROM gestiuni_mutari m JOIN produse p ON p.id = m.produs_id ORDER BY m.id DESC LIMIT ${Math.min(200, Math.max(1, Number(cate) || 30))}`
  ).all().catch(() => []);
}

module.exports = { FARA, LIMITA, curat, poate, aduna, lista, adauga, produse, muta, mutari };
