// Shared harness of the playlist emulator tests. Admin SDK is used ONLY to seed
// synthetic fixtures (users, registrations, the Spotify connection); every
// business operation goes through the documented handlers.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { createFakeSpotify, tid } from "./fakeSpotify.mjs";

export function createHarness(prefix) {
  const projectId = process.env.GCLOUD_PROJECT || "";
  assert.match(projectId, /^demo-[a-z0-9-]+$/u, "Serve un progetto demo-* esplicito");
  for (const key of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"])
    assert.match(process.env[key] || "", /^127\.0\.0\.1:[1-9]\d{0,4}$/u, `${key}: solo emulatore loopback`);
  const require = createRequire(import.meta.url);
  const { initializeApp, deleteApp } = require("firebase-admin/app");
  const { getFirestore, Timestamp } = require("firebase-admin/firestore");
  const { getAuth } = require("firebase-admin/auth");
  const app = initializeApp({ projectId }, `${prefix}-${randomUUID()}`);
  const db = getFirestore(app), auth = getAuth(app);
  const lib = require("../../lib/activityMoments.js");
  const sync = require("../../lib/playlistSync.js");
  const { createSpotifyConnectHandler } = require("../../lib/spotifyConnect.js");
  const { createSearchLimiter } = require("../../lib/playlistMoments.js");
  const { SpotifyError } = require("../../lib/spotifyClient.js");

  const NOW = new Date("2030-01-01T12:00:00.000Z");
  const h = { projectId, db, auth, Timestamp, lib, sync, SpotifyError, NOW, tid, require };
  h.currentTime = NOW;
  h.clock = () => new Date(h.currentTime);
  h.setTime = (iso) => { h.currentTime = new Date(iso); };
  h.fake = createFakeSpotify();
  h.fake.now = () => h.clock().getTime();
  h.runId = randomUUID().slice(0, 10);
  h.stakeId = `qa-${prefix}-${h.runId}`;
  h.actors = {};
  let sequence = 0;
  h.requestId = () => randomUUID();
  h.makeHandlers = (extra = {}) => {
    h.adminHandler = lib.createPlaylistAdminHandler({ db, clock: h.clock, spotify: h.fake });
    h.participantHandler = lib.createPlaylistParticipantHandler({ db, clock: h.clock, spotify: h.fake, ...extra });
    // The info/turni callables: no Spotify at all.
    h.momentsAdminHandler = lib.createMomentsAdminHandler({ db, clock: h.clock });
    h.momentsParticipantHandler = lib.createMomentsParticipantHandler({ db, clock: h.clock });
    h.connectHandler = createSpotifyConnectHandler({ db, clock: h.clock, spotify: h.fake, redirectUri: () => "https://gugditalia.it/admin/spotify" });
  };
  h.makeHandlers();
  h.createSearchLimiter = createSearchLimiter;
  const request = (actor, data) => ({
    auth: actor ? { uid: actor.uid, token: { firebase: { sign_in_provider: actor.anonymous ? "anonymous" : "password" } } } : undefined,
    data: JSON.parse(JSON.stringify(data)),
  });
  h.admin = (actor, activityId, data, stake = h.stakeId) => h.adminHandler(request(actor, { stakeId: stake, activityId, ...data }));
  h.participate = (actor, activityId, data, stake = h.stakeId) => h.participantHandler(request(actor, { stakeId: stake, activityId, ...data }));
  h.connect = (actor, data, stake = h.stakeId) => h.connectHandler(request(actor, { stakeId: stake, ...data }));

  h.denied = async (promise, codes, reason) => {
    await assert.rejects(promise, (error) => {
      assert.ok((Array.isArray(codes) ? codes : [codes]).includes(error.code), `codice inatteso: ${error.code} (${error.message})`);
      if (reason) assert.equal(error.details?.reason, reason, `reason inatteso: ${error.details?.reason}`);
      return true;
    });
  };
  h.actor = async (name, { role = "participant", birthDate, stake = h.stakeId } = {}) => {
    const user = await auth.createUser({ uid: `qa-pl-${name}-${h.runId}`, email: `${name}-${h.runId}@example.invalid`, password: "qa-only-password-12345" });
    await db.doc(`users/${user.uid}`).set({ role, stakeId: stake, unitId: "qa-unit", fullName: `Persona sintetica ${name}`, genderRoleCategory: "dirigente", ...(birthDate ? { birthDate } : {}) });
    h.actors[name] = { uid: user.uid, role, stake, email: user.email };
    return h.actors[name];
  };
  h.activity = async () => {
    const id = `activity-${++sequence}-${h.runId}`;
    const ref = db.doc(`stakes/${h.stakeId}/activities/${id}`);
    await ref.set({ title: "Attività sintetica", activityType: "standard", isPublic: true, isVisible: true, status: "registrations_open", startDate: "2030-01-04T00:00:00+01:00", endDate: "2030-01-05T23:00:00+01:00" });
    return { id, ref, moment: (m) => ref.collection("moments").doc(m) };
  };
  h.enroll = async (a, who, extra = {}) => {
    const id = extra.id || `user_${who.uid}`;
    const data = { userId: who.uid, firstName: "Persona", lastName: who.uid.split("-")[2], registrationStatus: "confirmed", ...extra };
    delete data.id;
    await a.ref.collection("registrations").doc(id).set(data);
    return id;
  };
  h.enrollChild = async (a, parent, childId, extra = {}) => {
    const id = `child_${parent.uid}_${childId}`;
    await a.ref.collection("registrations").doc(id).set({ parentUid: parent.uid, firstName: `Figlio${childId}`, lastName: "Sintetico", registrationStatus: "confirmed", ...extra });
    return id;
  };
  h.seedConnection = async (overrides = {}) => {
    await db.doc(`stakes/${h.stakeId}/integrations/spotify`).set({
      status: "connected", epoch: 1, accountId: h.fake.account.id, accountName: h.fake.account.displayName, scopes: h.fake.scopes,
      authorizedAt: Timestamp.fromDate(NOW), refreshTokenEnc: h.fake.encryptRefreshToken(h.fake.refreshToken, h.stakeId), connectedBy: "seed", candidate: null, updatedAt: Timestamp.fromDate(NOW), ...overrides,
    });
  };
  // A published playlist moment with its Spotify playlist created.
  h.playlistMoment = async (a, fields = {}) => {
    const payload = { action: "save", momentId: `moment-${randomUUID()}`, requestId: h.requestId(), expectedRevision: null, fields: { type: "playlist", title: "Playlist del galà", startsAt: "2030-01-04T15:00:00+01:00", ...fields } };
    const saved = await h.admin(h.actors.admin, a.id, payload);
    const published = await h.admin(h.actors.admin, a.id, { action: "publish", momentId: saved.moment.id, requestId: h.requestId(), expectedRevision: saved.moment.revision });
    return published.moment;
  };
  h.momentData = async (a, m) => (await a.moment(m.id).get()).data();
  h.stateData = async (a, m) => (await a.moment(m.id).collection("playlistState").doc("sync").get()).data() || {};
  h.legacyAdmin = (actor, activityId, data, stake = h.stakeId) => h.momentsAdminHandler(request(actor, { stakeId: stake, activityId, ...data }));
  h.legacyParticipate = (actor, activityId, data, stake = h.stakeId) => h.momentsParticipantHandler(request(actor, { stakeId: stake, activityId, ...data }));
  h.song = async (a, m, trackId) => (await a.moment(m.id).collection("songs").doc(trackId).get()).data();
  h.entry = async (a, m, id) => (await a.moment(m.id).collection("entries").doc(id).get()).data();
  h.propose = (who, a, m, registrationId, trackId, extra = {}) =>
    h.participate(who, a.id, { action: "proposeSong", momentId: m.id, registrationId, trackId, requestId: h.requestId(), ...extra });
  h.requestText = (who, a, m, registrationId, title = "Titolo", artist = "Cantante", extra = {}) =>
    h.participate(who, a.id, { action: "requestSong", momentId: m.id, registrationId, title, artist, requestId: h.requestId(), ...extra });
  h.moderate = async (a, m, action, trackId) => {
    const song = await h.song(a, m, trackId);
    return h.admin(h.actors.admin, a.id, { action, momentId: m.id, trackId, expectedRevision: song.revision, requestId: h.requestId() });
  };
  h.runSync = (a, m, extra = {}) => sync.syncPlaylistMoment({ db, spotify: h.fake, momentRef: a.moment(m.id), clock: h.clock, force: true, ...extra });
  h.close = async () => {
    await db.recursiveDelete(db.doc(`stakes/${h.stakeId}`));
    for (const actor of Object.values(h.actors)) {
      await db.doc(`users/${actor.uid}`).delete();
      await auth.deleteUser(actor.uid).catch((e) => { if (e.code !== "auth/user-not-found") throw e; });
    }
    await deleteApp(app);
  };
  return h;
}
