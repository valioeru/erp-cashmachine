"use strict";
// Datele fără de care o comandă nouă nu se salvează (Vali, 09.12.2026):
// „Să nu poți să finalizezi crearea unei comenzi dacă nu sunt introduse datele
//  complete: client, adresă de livrare, persoană de contact, nr. de telefon,
//  CUI, J."
//
// Fără bază de date. Primește clientul (rândul din `parteneri`) și „Livrare la"
// de pe formular; întoarce ce lipsește, cu vorbele omului.
//
// Scutiri:
//   • comanda pentru stoc (lib/comanda-stoc.js) — n-are client și nu se livrează;
//   • adresa de livrare nu se cere când marfa o ridică clientul;
//   • J-ul (nr. de ordine în registrul comerțului) nu se cere firmelor din afara
//     României — n-au așa ceva.
const unRand = (v) => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const doarCifre = (v) => unRand(v).replace(/\D/g, "");
const eRomania = (tara) => {
  const t = unRand(tara).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return !t || t === "ro" || t === "romania" || t === "rou";
};

function lipsuri({ partener, livrare, deStoc, livrareMod } = {}) {
  if (deStoc) return [];
  const p = partener || {};
  const l = livrare || {};
  const lipsa = [];
  if (!unRand(p.nume)) lipsa.push({ unde: "client", ce: "numele clientului" });
  if (doarCifre(p.cui).length < 1) lipsa.push({ unde: "client", ce: "CUI-ul" });
  if (eRomania(p.tara) && !unRand(p.reg_com)) lipsa.push({ unde: "client", ce: "nr. de ordine în registrul comerțului (J)" });
  if (String(livrareMod || "") !== "client" && !unRand(l.livrare_adresa)) lipsa.push({ unde: "comanda", ce: "adresa de livrare" });
  if (!unRand(l.livrare_contact)) lipsa.push({ unde: "comanda", ce: "persoana de contact" });
  if (doarCifre(l.livrare_telefon).length < 6) lipsa.push({ unde: "comanda", ce: "numărul de telefon" });
  return lipsa;
}

// Mesajul pentru formular; gol dacă nu lipsește nimic.
function mesaj(lista, partener) {
  const l = lista || [];
  if (!l.length) return "";
  const peClient = l.filter((x) => x.unde === "client").map((x) => x.ce);
  const peComanda = l.filter((x) => x.unde === "comanda").map((x) => x.ce);
  const parti = [];
  if (peComanda.length) parti.push(`completează la „Livrare la”: ${peComanda.join(", ")}`);
  if (peClient.length) parti.push(`pe fișa clientului${partener && partener.nume ? " " + unRand(partener.nume) : ""} lipsește: ${peClient.join(", ")} — completează-le acolo (Parteneri → client → Modifică), apoi salvează comanda`);
  return "Comanda nu se poate salva fără datele complete ale clientului: " + parti.join("; ") + ".";
}

module.exports = { lipsuri, mesaj, eRomania };
