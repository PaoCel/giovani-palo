// People an account manages in an activity: its own registration plus the
// children it registered. Shared by the moments context and the playlist code.
const { HttpsError } = require("firebase-functions/v2/https");
const { buildPeople } = require("./recordNight");
const {
  MAX_PEOPLE,
  isMomentRegistrationActive,
  registrationOwnerUid,
} = require("./momentsCore");

// `reader` is a transaction or any object with `get(refOrQuery)`.
async function readPeopleRows(reader, parent, uid) {
  const own = await reader.get(parent.collection("registrations").doc(`user_${uid}`));
  const children = await reader.get(
    parent.collection("registrations").where("parentUid", "==", uid).limit(MAX_PEOPLE + 1),
  );
  if (children.size > MAX_PEOPLE)
    throw new HttpsError(
      "resource-exhausted",
      "Ci sono troppe iscrizioni associate a questo account. Contatta un admin.",
    );
  const rows = new Map();
  for (const snap of [own, ...children.docs])
    if (snap.exists && registrationOwnerUid(snap.id, snap.data()) === uid)
      rows.set(snap.id, { id: snap.id, data: snap.data() });
  if (rows.size > MAX_PEOPLE)
    throw new HttpsError(
      "resource-exhausted",
      "Ci sono troppe iscrizioni associate a questo account. Contatta un admin.",
    );
  return rows;
}
function peopleFromRows(rows, uid) {
  const people = buildPeople(
    rows.get(`user_${uid}`) || null,
    [...rows.values()].filter((row) => row.id !== `user_${uid}`),
  );
  return people.map((person) => ({
    ...person,
    eligible: isMomentRegistrationActive(rows.get(person.registrationId).data),
  }));
}
const plainReader = (db) => ({
  get: (target) => target.get(),
  getAll: (...refs) => (refs.length ? db.getAll(...refs) : Promise.resolve([])),
});

module.exports = { readPeopleRows, peopleFromRows, plainReader };
