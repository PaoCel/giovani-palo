// Maggiorenne alla data `now`, da una data di nascita `YYYY-MM-DD`. Una data
// assente o malformata non è maggiorenne. La categoria dichiarata nel profilo o
// nell'iscrizione la scrive chiunque: dove serve distinguere gli adulti si
// controlla anche l'età.
function isAdultByAge(birthDate, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(typeof birthDate === "string" ? birthDate : "");
  if (!match) return false;
  const adultFrom = Date.UTC(Number(match[1]) + 18, Number(match[2]) - 1, Number(match[3]));
  return adultFrom <= Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

// Età compiuta almeno `years` alla data `now`. Data assente o non valida ⇒
// false (trattata come minore): vale per le guardie sull'età di chi agisce.
function isAtLeastAge(birthDate, years, now = new Date()) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(typeof birthDate === "string" ? birthDate : "");
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  return Date.UTC(year + years, month - 1, day) <= Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

module.exports = { isAdultByAge, isAtLeastAge };
