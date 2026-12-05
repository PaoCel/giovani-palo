// Sullo staging (demo.gugditalia.it) la registrazione Firebase Auth è chiusa:
// gli account li crea solo il seed (docs/MULTI_PALO_DEMO.md). "Crea un account"
// e "Continua con Google" lì fallirebbero, quindi non si mostrano
// (docs/KIT_DEMO.md, sezione 2, punto 5). In produzione `VITE_APP_ENV` non è
// "staging" e Vite elimina il ramo.
//
// Per un collaudo con la registrazione riaperta su Identity Platform,
// `VITE_DEMO_SIGNUP_OPEN=true` in `.env.staging` rimostra "Crea un account"
// (solo email: Google sullo staging non è attivo e resta nascosto).
export function isAccountCreationClosed(appEnv: string | undefined, signupOpen?: string): boolean {
  return appEnv === "staging" && signupOpen !== "true";
}

export function isGoogleSignInHidden(appEnv: string | undefined): boolean {
  return appEnv === "staging";
}

export const ACCOUNT_CREATION_CLOSED = isAccountCreationClosed(
  import.meta.env?.VITE_APP_ENV,
  import.meta.env?.VITE_DEMO_SIGNUP_OPEN,
);
export const GOOGLE_SIGN_IN_HIDDEN = isGoogleSignInHidden(import.meta.env?.VITE_APP_ENV);
