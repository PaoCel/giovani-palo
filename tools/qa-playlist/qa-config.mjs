// Costanti del collaudo playlist. SOLO emulatori e finto Spotify: nessuno di
// questi valori è un segreto vero (password, chiave e secret sono inventati).
import { createHash } from "node:crypto";

export const QA_PROJECT = "demo-room-planner";
export const QA_STAKE = "palo-demo";
export const QA_ACTIVITY = "gran-gala";
export const QA_MOMENT = "playlist-gala";
export const QA_PASSWORD = "QaPlaylist-2026!";
export const QA_FAKE_ACCOUNT = { id: "claudio.c", displayName: "Claudio C." };
// Chiave AES (32 byte, hex) e secret del client: inventati, solo per il collaudo.
export const QA_TOKEN_KEY = createHash("sha256").update("gugd-qa-playlist-token-key").digest("hex");
export const QA_CLIENT_SECRET = "qa-fake-client-secret";
export const FAKE_SPOTIFY_URL = "http://127.0.0.1:8790";
export const FAKE_REFRESH_TOKEN = `FAKE-RT-${QA_FAKE_ACCOUNT.id}`;
