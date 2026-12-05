import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { isAccountCreationClosed, isGoogleSignInHidden } from "../src/utils/accountCreation.ts";

// Sulla demo (registrazione chiusa) "Crea un account" e Google non si mostrano
// (docs/KIT_DEMO.md, sezione 2, punto 5); in produzione restano.
test("la creazione di account è chiusa solo sullo staging", () => {
  assert.equal(isAccountCreationClosed("staging"), true);
  assert.equal(isAccountCreationClosed("production"), false);
  assert.equal(isAccountCreationClosed(undefined), false);
  assert.equal(isAccountCreationClosed(""), false);
});

test("sullo staging la registrazione si riapre solo con VITE_DEMO_SIGNUP_OPEN=true, Google resta nascosto", () => {
  assert.equal(isAccountCreationClosed("staging", "true"), false);
  assert.equal(isAccountCreationClosed("staging", "false"), true);
  assert.equal(isAccountCreationClosed("staging", "1"), true);
  assert.equal(isGoogleSignInHidden("staging"), true);
  assert.equal(isGoogleSignInHidden("production"), false);
  assert.equal(isGoogleSignInHidden(undefined), false);
});

test("il modulo di accesso nasconde schede e Google quando è chiusa", () => {
  const source = readFileSync(new URL("../src/components/auth/AuthCredentialsForm.tsx", import.meta.url), "utf8");
  assert.match(source, /!compactLogin && !ACCOUNT_CREATION_CLOSED \? <div aria-label=\{ACCEDI\.schede\}/);
  assert.match(source, /\{ACCOUNT_CREATION_CLOSED \|\| GOOGLE_SIGN_IN_HIDDEN \? null : <button\s+className="auth-google-button"/);
  assert.match(source, /compactLogin \|\| ACCOUNT_CREATION_CLOSED \? "login" : initialMode/);
  // Niente frasi che rimandano a Google o a "Crea un account".
  assert.match(source, /const demoLead = ACCOUNT_CREATION_CLOSED \|\| \(GOOGLE_SIGN_IN_HIDDEN && mode === "login"\);/);
  assert.equal((source.match(/demoLead \? ACCEDI\.demoAccountProva : leads\[mode\]/g) || []).length, 2);
  // Tutti e due i bottoni Google (scheda del sito e schermata) e il separatore.
  assert.match(source, /\{ACCOUNT_CREATION_CLOSED \|\| GOOGLE_SIGN_IN_HIDDEN \? null : \(\s+<button className="btn btn-ghost btn-block google"/);
  assert.match(source, /\{ACCOUNT_CREATION_CLOSED \|\| GOOGLE_SIGN_IN_HIDDEN \? null : \(\s+<p className="or">/);
  assert.equal((source.match(/void handleGoogleAuth\(\)/g) || []).length, 2);
  assert.match(source, /!compactLogin && !ACCOUNT_CREATION_CLOSED \? <p className="auth-foot__note">/);
});
