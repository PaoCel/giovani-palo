import {
  collection,
  doc,
  getDoc,
  query,
  setDoc,
  where,
  type DocumentData,
  type QuerySnapshot,
} from "firebase/firestore";

import { db } from "@/services/firebase/app";
import { ISCRIZIONE } from "@/copy/iscrizione";
import {
  getDocCacheFirst,
  getDocsCacheFirst,
  getDocsCacheThenServer,
} from "@/services/firestore/cacheFirst";
import { runPublicQuery } from "@/services/firestore/publicRest";
import type {
  OrganizationRegistrationDefaults,
  OrganizationProfile,
  StakeSummary,
  StandardFieldKey,
  StandardFieldOverrides,
} from "@/types";
import { normalizeStandardFieldKeys } from "@/utils/formFields";
import type { ReadAttempt } from "@/utils/guardedRead";
import { publicRead, type PublicReadOutcome } from "@/utils/publicRead";
import { cachedFetchConfirmed } from "@/utils/sessionCache";
import { slugify } from "@/utils/slugify";
import {
  DEFAULT_STAKE_ID,
  DEFAULT_STAKE_NAME,
  LEGACY_DATA_STAKE_ID,
  LEGACY_DATA_STAKE_NAME,
} from "@/config/app";

const allowedStandardFieldKeys = new Set<StandardFieldKey>([
  "birthDate",
  "genderRoleCategory",
  "phone",
  "unitName",
  "city",
  "transportMode",
  "roomPreference1Name",
  "roomPreference2Name",
  "roomNotes",
  "allergies",
  "dietaryNotes",
  "medicalNotes",
  "photoInternalConsent",
  "photoPublicConsent",
]);
const defaultEnabledStandardFields: StandardFieldKey[] = [
  "birthDate",
  "genderRoleCategory",
  "phone",
  "unitName",
];

interface StakeProfileDocument extends StakeSummary {
  publicHomeTitle: string;
  publicHomeSubtitle: string;
  accountHelpText: string;
  codeRecoveryHelpText: string;
  supportContact: string;
  guestRegistrationHint: string;
  minorConsentExampleImageUrl?: string;
  minorConsentExampleImagePath?: string;
  youngMenPresident: string;
  youngMenCounselors: string[];
  youngWomenPresident: string;
  youngWomenCounselors: string[];
  registrationDefaults: OrganizationRegistrationDefaults;
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeStringList(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();

  return value.reduce<string[]>((accumulator, item) => {
    if (typeof item !== "string") {
      return accumulator;
    }

    const normalized = item.trim();

    if (!normalized) {
      return accumulator;
    }

    const key = normalized.toLocaleLowerCase("it-IT");

    if (seen.has(key)) {
      return accumulator;
    }

    seen.add(key);
    accumulator.push(normalized);
    return accumulator;
  }, []);
}

function sanitizeEnabledStandardFields(value: unknown) {
  if (!Array.isArray(value)) {
    return [...defaultEnabledStandardFields];
  }

  const enabledFields = value.reduce<StandardFieldKey[]>((accumulator, item) => {
    if (typeof item !== "string") {
      return accumulator;
    }

    const normalizedKey =
      item === "youthGroup" ? "genderRoleCategory" : (item as StandardFieldKey);

    if (!allowedStandardFieldKeys.has(normalizedKey)) {
      return accumulator;
    }

    accumulator.push(normalizedKey);
    return accumulator;
  }, []);

  return enabledFields.length > 0
    ? normalizeStandardFieldKeys(enabledFields)
    : [...defaultEnabledStandardFields];
}

function getDefaultRegistrationDefaults(): OrganizationRegistrationDefaults {
  return {
    allowGuestRegistration: true,
    requireLoginForEdit: true,
    enabledStandardFields: [...defaultEnabledStandardFields],
    fieldOverrides: {},
  };
}

function normalizeFieldOverrides(value: unknown): StandardFieldOverrides {
  if (!value || typeof value !== "object") {
    return {};
  }

  return Object.entries(value as Record<string, unknown>).reduce<StandardFieldOverrides>(
    (accumulator, [key, entry]) => {
      if (!allowedStandardFieldKeys.has(key as StandardFieldKey)) {
        return accumulator;
      }

      if (!entry || typeof entry !== "object") {
        return accumulator;
      }

      const data = entry as Record<string, unknown>;
      const options = Array.isArray(data.options)
        ? data.options
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean)
        : null;

      // Firestore non accetta undefined: ometto le chiavi vuote anziché
      // settarle a undefined (causava errore "Unsupported field value: undefined").
      const override: StandardFieldOverrides[StandardFieldKey] = {};
      if (typeof data.label === "string" && data.label.trim()) {
        override.label = data.label.trim();
      }
      if (typeof data.helpText === "string" && data.helpText.trim()) {
        override.helpText = data.helpText.trim();
      }
      if (options && options.length > 0) {
        override.options = options;
      }

      accumulator[key as StandardFieldKey] = override;
      return accumulator;
    },
    {},
  );
}

function mapRegistrationDefaults(value: unknown): OrganizationRegistrationDefaults {
  const fallback = getDefaultRegistrationDefaults();

  if (!value || typeof value !== "object") {
    return fallback;
  }

  const data = value as Record<string, unknown>;

  return {
    allowGuestRegistration:
      typeof data.allowGuestRegistration === "boolean"
        ? data.allowGuestRegistration
        : fallback.allowGuestRegistration,
    requireLoginForEdit:
      typeof data.requireLoginForEdit === "boolean"
        ? data.requireLoginForEdit
        : fallback.requireLoginForEdit,
    enabledStandardFields: sanitizeEnabledStandardFields(data.enabledStandardFields),
    fieldOverrides: normalizeFieldOverrides(data.fieldOverrides),
  };
}

function buildDefaultStakeDocument(name = DEFAULT_STAKE_NAME) {
  const timestamp = nowIso();

  return {
    name,
    slug: slugify(name) || DEFAULT_STAKE_ID,
    isActive: true,
    publicHomeTitle: "Attività giovanili",
    publicHomeSubtitle:
      "Informazioni chiare, iscrizioni veloci e una gestione più ordinata delle attività del palo.",
    accountHelpText:
      "Crea un account per salvare i tuoi dati principali e ritrovare più facilmente le iscrizioni future.",
    codeRecoveryHelpText:
      "Se ti iscrivi senza account, conserva il codice di recupero e il PDF riepilogativo.",
    supportContact: "",
    guestRegistrationHint: ISCRIZIONE.completataSenzaAccount,
    minorConsentExampleImageUrl: "",
    minorConsentExampleImagePath: "",
    youngMenPresident: "",
    youngMenCounselors: [],
    youngWomenPresident: "",
    youngWomenCounselors: [],
    registrationDefaults: getDefaultRegistrationDefaults(),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function mapStakeSummary(id: string, data: Record<string, unknown>): StakeSummary {
  const name =
    typeof data.name === "string" && data.name.trim() ? data.name.trim() : DEFAULT_STAKE_NAME;
  const slug =
    typeof data.slug === "string" && data.slug.trim()
      ? data.slug.trim()
      : slugify(name) || DEFAULT_STAKE_ID;

  return {
    id,
    name,
    slug,
    isActive: data.isActive !== false,
    createdAt: typeof data.createdAt === "string" ? data.createdAt : nowIso(),
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : nowIso(),
  };
}

function mapStakeProfileDocument(id: string, data: Record<string, unknown>): StakeProfileDocument {
  const summary = mapStakeSummary(id, data);
  const defaults = buildDefaultStakeDocument(summary.name);

  return {
    ...summary,
    publicHomeTitle:
      typeof data.publicHomeTitle === "string" && data.publicHomeTitle.trim()
        ? data.publicHomeTitle.trim()
        : defaults.publicHomeTitle,
    publicHomeSubtitle:
      typeof data.publicHomeSubtitle === "string" && data.publicHomeSubtitle.trim()
        ? data.publicHomeSubtitle.trim()
        : defaults.publicHomeSubtitle,
    accountHelpText:
      typeof data.accountHelpText === "string" && data.accountHelpText.trim()
        ? data.accountHelpText.trim()
        : defaults.accountHelpText,
    codeRecoveryHelpText:
      typeof data.codeRecoveryHelpText === "string" && data.codeRecoveryHelpText.trim()
        ? data.codeRecoveryHelpText.trim()
        : defaults.codeRecoveryHelpText,
    supportContact:
      typeof data.supportContact === "string" ? data.supportContact.trim() : defaults.supportContact,
    guestRegistrationHint:
      typeof data.guestRegistrationHint === "string" && data.guestRegistrationHint.trim()
        ? data.guestRegistrationHint.trim()
        : defaults.guestRegistrationHint,
    minorConsentExampleImageUrl:
      typeof data.minorConsentExampleImageUrl === "string"
        ? data.minorConsentExampleImageUrl.trim()
        : "",
    minorConsentExampleImagePath:
      typeof data.minorConsentExampleImagePath === "string"
        ? data.minorConsentExampleImagePath.trim()
        : "",
    youngMenPresident:
      typeof data.youngMenPresident === "string" ? data.youngMenPresident.trim() : "",
    youngMenCounselors: normalizeStringList(data.youngMenCounselors),
    youngWomenPresident:
      typeof data.youngWomenPresident === "string" ? data.youngWomenPresident.trim() : "",
    youngWomenCounselors: normalizeStringList(data.youngWomenCounselors),
    registrationDefaults: mapRegistrationDefaults(data.registrationDefaults),
  };
}

function mapLegacyOrganizationProfile(
  data: Record<string, unknown>,
): Omit<OrganizationProfile, "units"> {
  const name =
    typeof data.stakeName === "string" && data.stakeName.trim()
      ? data.stakeName.trim()
      : LEGACY_DATA_STAKE_NAME;

  return {
    id: LEGACY_DATA_STAKE_ID,
    stakeId: LEGACY_DATA_STAKE_ID,
    stakeName: name,
    stakeSlug: slugify(name) || LEGACY_DATA_STAKE_ID,
    isActive: true,
    publicHomeTitle:
      typeof data.publicHomeTitle === "string" && data.publicHomeTitle.trim()
        ? data.publicHomeTitle.trim()
        : "Attività giovanili",
    publicHomeSubtitle:
      typeof data.publicHomeSubtitle === "string" && data.publicHomeSubtitle.trim()
        ? data.publicHomeSubtitle.trim()
        : buildDefaultStakeDocument(name).publicHomeSubtitle,
    accountHelpText:
      typeof data.accountHelpText === "string" && data.accountHelpText.trim()
        ? data.accountHelpText.trim()
        : buildDefaultStakeDocument(name).accountHelpText,
    codeRecoveryHelpText:
      typeof data.codeRecoveryHelpText === "string" && data.codeRecoveryHelpText.trim()
        ? data.codeRecoveryHelpText.trim()
        : buildDefaultStakeDocument(name).codeRecoveryHelpText,
    supportContact: typeof data.supportContact === "string" ? data.supportContact.trim() : "",
    guestRegistrationHint:
      typeof data.guestRegistrationHint === "string" && data.guestRegistrationHint.trim()
        ? data.guestRegistrationHint.trim()
        : buildDefaultStakeDocument(name).guestRegistrationHint,
    minorConsentExampleImageUrl:
      typeof data.minorConsentExampleImageUrl === "string"
        ? data.minorConsentExampleImageUrl.trim()
        : "",
    minorConsentExampleImagePath:
      typeof data.minorConsentExampleImagePath === "string"
        ? data.minorConsentExampleImagePath.trim()
        : "",
    youngMenPresident:
      typeof data.youngMenPresident === "string" ? data.youngMenPresident.trim() : "",
    youngMenCounselors: normalizeStringList(data.youngMenCounselors),
    youngWomenPresident:
      typeof data.youngWomenPresident === "string" ? data.youngWomenPresident.trim() : "",
    youngWomenCounselors: normalizeStringList(data.youngWomenCounselors),
    registrationDefaults: mapRegistrationDefaults(data.registrationDefaults),
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : nowIso(),
  };
}

async function getLegacyOrganizationProfile() {
  const snapshot = await getDocCacheFirst(doc(db, "settings", "organization"));

  if (!snapshot.exists()) {
    return null;
  }

  const data = (snapshot.data() ?? {}) as Record<string, unknown>;

  return {
    profile: mapLegacyOrganizationProfile(data),
    units: normalizeStringList(data.units),
  };
}

// Pali attivi. Il filtro è scritto una volta sola e vale per la query dell'SDK
// e per quella REST.
const ACTIVE_STAKE_FILTERS = [["isActive", true]] as const;
const ACTIVE_STAKES_KEY = "stakes:active";
const ACTIVE_STAKES_TTL_MS = 10 * 60 * 1000;

interface RawStakeDocument {
  id: string;
  data: Record<string, unknown>;
}

/** Unica mappatura dell'elenco dei pali, per i documenti dell'SDK e per quelli REST. */
function toStakeSummaries(documents: readonly RawStakeDocument[]): StakeSummary[] {
  return documents
    .map((item) => mapStakeSummary(item.id, item.data))
    .sort((left, right) => left.name.localeCompare(right.name, "it-IT"));
}

function activeStakesQuery() {
  return query(
    collection(db, "stakes"),
    ...ACTIVE_STAKE_FILTERS.map(([field, value]) => where(field, "==", value)),
  );
}

function getActiveStakes() {
  return getDocsCacheFirst(activeStakesQuery());
}

function snapshotStakes(snapshot: QuerySnapshot<DocumentData>) {
  return toStakeSummaries(snapshot.docs.map((item) => ({ id: item.id, data: item.data() })));
}

// Senza nessun palo attivo sul server: il profilo precedente al multi-palo,
// oppure il palo di default dell'ambiente.
async function buildStakesWithoutCollection(): Promise<StakeSummary[]> {
  const legacy = await getLegacyOrganizationProfile();

  if (legacy) {
    return [
      {
        id: legacy.profile.id,
        name: legacy.profile.stakeName,
        slug: legacy.profile.stakeSlug,
        isActive: true,
        createdAt: nowIso(),
        updatedAt: legacy.profile.updatedAt,
      },
    ];
  }

  const fallback = buildDefaultStakeDocument();

  return [
    {
      id: DEFAULT_STAKE_ID,
      name: fallback.name,
      slug: fallback.slug,
      isActive: true,
      createdAt: fallback.createdAt,
      updatedAt: fallback.updatedAt,
    },
  ];
}

/** Lettura di sempre, per le pagine che vogliono solo l'elenco. */
async function listActiveStakesChecked() {
  const snapshot = await getActiveStakes();
  const fresh = !snapshot.metadata.fromCache;

  if (!snapshot.empty) {
    return { value: snapshotStakes(snapshot), confirmed: true, fresh };
  }

  // Vuoto dalla cache vuol dire «mai letto» oppure «il server non ha risposto»:
  // l'elenco ricostruito qui sotto serve a chi lo chiede ora, non alla memoria.
  return { value: await buildStakesWithoutCollection(), confirmed: fresh, fresh };
}

/**
 * Strada principale delle pagine pubbliche: l'SDK. I pali rimasti in cache
 * bastano per partire subito, ma solo il server sa se sono tutti: insieme
 * parte la lettura dal server.
 */
async function readActiveStakesFromSdk(): Promise<ReadAttempt<StakeSummary[]>> {
  const { snapshot, server } = await getDocsCacheThenServer(activeStakesQuery());

  if (!server) {
    return activeStakesFromSnapshot(snapshot);
  }

  return {
    kind: "read",
    value: snapshotStakes(snapshot),
    fresh: false,
    server: server.then(activeStakesFromSnapshot),
  };
}

/** Che cosa dice uno snapshot dei pali attivi: «non letto» non è «vuoto». */
async function activeStakesFromSnapshot(
  snapshot: QuerySnapshot<DocumentData>,
): Promise<ReadAttempt<StakeSummary[]>> {
  if (!snapshot.empty) {
    return { kind: "read", value: snapshotStakes(snapshot), fresh: !snapshot.metadata.fromCache };
  }

  if (snapshot.metadata.fromCache) {
    return { kind: "unread" };
  }

  return { kind: "read", value: await buildStakesWithoutCollection(), fresh: true };
}

/** Strada di riserva: stessa query via REST, da visitatore. */
async function readActiveStakesFromRest(signal: AbortSignal): Promise<ReadAttempt<StakeSummary[]>> {
  const documents = await runPublicQuery("", "stakes", ACTIVE_STAKE_FILTERS, signal);

  // Nessun palo attivo: è l'ambiente precedente al multi-palo, che si
  // ricostruisce solo dalla strada principale. La riserva non decide.
  if (documents.length === 0) {
    return { kind: "unread" };
  }

  return { kind: "read", value: toStakeSummaries(documents), fresh: true };
}

export const stakesService = {
  defaultStakeId: DEFAULT_STAKE_ID,

  async listActiveStakes() {
    // Lista quasi statica letta da ogni pagina pubblica: cache di sessione
    // per non ripagare la stessa query a ogni navigazione SPA (le getDocs
    // vanno sempre server-first quando si è online). Un elenco ricostruito
    // perché il server non ha risposto non ci resta.
    return cachedFetchConfirmed(ACTIVE_STAKES_KEY, ACTIVE_STAKES_TTL_MS, listActiveStakesChecked);
  },

  async listActiveStakesUncached() {
    return (await listActiveStakesChecked()).value;
  },

  /**
   * Pali attivi per le pagine pubbliche. Se l'SDK non risponde in circa due
   * secondi legge via REST, e dice «non letto» invece di inventare un elenco
   * quando nessuna delle due strade ha risposto. Stessa memoria di sessione di
   * listActiveStakes.
   */
  readActiveStakes(): Promise<PublicReadOutcome<StakeSummary[]>> {
    return publicRead<StakeSummary[]>({
      key: ACTIVE_STAKES_KEY,
      ttlMs: ACTIVE_STAKES_TTL_MS,
      isEmpty: (stakes) => stakes.length === 0,
      primary: readActiveStakesFromSdk,
      fallback: readActiveStakesFromRest,
      onError: (source, error) => {
        console.warn(`Pali attivi: lettura non riuscita (${source}).`, error);
      },
    });
  },

  activeStakesKey: ACTIVE_STAKES_KEY,

  async getDefaultStake() {
    const stakes = await this.listActiveStakes();
    // Con più pali attivi il default è quello dell'ambiente (DEFAULT_STAKE_ID),
    // non il primo in ordine alfabetico.
    return stakes.find((stake) => stake.id === DEFAULT_STAKE_ID) ?? stakes[0] ?? null;
  },

  async getDefaultStakeId() {
    const stake = await this.getDefaultStake();
    return stake?.id ?? DEFAULT_STAKE_ID;
  },

  async getStakeById(stakeId: string) {
    if (!stakeId) {
      return this.getDefaultStake();
    }

    const snapshot = await getDocCacheFirst(doc(db, "stakes", stakeId));

    if (snapshot.exists()) {
      return mapStakeSummary(snapshot.id, snapshot.data());
    }

    const legacy = await getLegacyOrganizationProfile();

    if (legacy && stakeId === legacy.profile.id) {
      return {
        id: legacy.profile.id,
        name: legacy.profile.stakeName,
        slug: legacy.profile.stakeSlug,
        isActive: legacy.profile.isActive,
        createdAt: nowIso(),
        updatedAt: legacy.profile.updatedAt,
      };
    }

    return null;
  },

  async getStakeProfileById(stakeId: string): Promise<StakeProfileDocument | null> {
    if (!stakeId) {
      const defaultStake = await this.getDefaultStake();

      if (!defaultStake) {
        return null;
      }

      return this.getStakeProfileById(defaultStake.id);
    }

    const snapshot = await getDocCacheFirst(doc(db, "stakes", stakeId));

    if (snapshot.exists()) {
      return mapStakeProfileDocument(snapshot.id, snapshot.data());
    }

    const legacy = await getLegacyOrganizationProfile();

    if (legacy && stakeId === legacy.profile.id) {
      return {
        id: legacy.profile.id,
        name: legacy.profile.stakeName,
        slug: legacy.profile.stakeSlug,
        isActive: legacy.profile.isActive,
        publicHomeTitle: legacy.profile.publicHomeTitle,
        publicHomeSubtitle: legacy.profile.publicHomeSubtitle,
        accountHelpText: legacy.profile.accountHelpText,
        codeRecoveryHelpText: legacy.profile.codeRecoveryHelpText,
        supportContact: legacy.profile.supportContact,
        guestRegistrationHint: legacy.profile.guestRegistrationHint,
        minorConsentExampleImageUrl: legacy.profile.minorConsentExampleImageUrl || "",
        minorConsentExampleImagePath: legacy.profile.minorConsentExampleImagePath || "",
        youngMenPresident: legacy.profile.youngMenPresident,
        youngMenCounselors: legacy.profile.youngMenCounselors,
        youngWomenPresident: legacy.profile.youngWomenPresident,
        youngWomenCounselors: legacy.profile.youngWomenCounselors,
        registrationDefaults: legacy.profile.registrationDefaults,
        createdAt: nowIso(),
        updatedAt: legacy.profile.updatedAt,
      };
    }

    return null;
  },

  async getStakeBySlug(slug: string) {
    const stakes = await this.listActiveStakes();
    return stakes.find((stake) => stake.slug === slug) ?? null;
  },

  async getLegacyProfile() {
    return getLegacyOrganizationProfile();
  },

  async upsertStake(
    stakeId: string,
    input: {
      stakeName: string;
      stakeSlug?: string;
      isActive?: boolean;
      publicHomeTitle: string;
      publicHomeSubtitle: string;
      accountHelpText: string;
      codeRecoveryHelpText: string;
      supportContact: string;
      guestRegistrationHint: string;
      minorConsentExampleImageUrl?: string;
      minorConsentExampleImagePath?: string;
      youngMenPresident: string;
      youngMenCounselors: string[];
      youngWomenPresident: string;
      youngWomenCounselors: string[];
      registrationDefaults: OrganizationRegistrationDefaults;
    },
  ) {
    const reference = doc(db, "stakes", stakeId || DEFAULT_STAKE_ID);
    const existingSnapshot = await getDoc(reference);
    const existingData = existingSnapshot.exists()
      ? (existingSnapshot.data() as Record<string, unknown>)
      : buildDefaultStakeDocument(input.stakeName);
    const createdAt =
      typeof existingData.createdAt === "string" ? existingData.createdAt : nowIso();
    const payload = {
      name: input.stakeName.trim() || DEFAULT_STAKE_NAME,
      slug: input.stakeSlug?.trim() || slugify(input.stakeName) || DEFAULT_STAKE_ID,
      isActive: input.isActive ?? true,
      publicHomeTitle: input.publicHomeTitle.trim() || "Attività giovanili",
      publicHomeSubtitle: input.publicHomeSubtitle.trim(),
      accountHelpText: input.accountHelpText.trim(),
      codeRecoveryHelpText: input.codeRecoveryHelpText.trim(),
      supportContact: input.supportContact.trim(),
      guestRegistrationHint: input.guestRegistrationHint.trim(),
      minorConsentExampleImageUrl: input.minorConsentExampleImageUrl?.trim() || "",
      minorConsentExampleImagePath: input.minorConsentExampleImagePath?.trim() || "",
      youngMenPresident: input.youngMenPresident.trim(),
      youngMenCounselors: normalizeStringList(input.youngMenCounselors),
      youngWomenPresident: input.youngWomenPresident.trim(),
      youngWomenCounselors: normalizeStringList(input.youngWomenCounselors),
      registrationDefaults: {
        allowGuestRegistration: input.registrationDefaults.allowGuestRegistration,
        requireLoginForEdit: input.registrationDefaults.requireLoginForEdit,
        enabledStandardFields: sanitizeEnabledStandardFields(
          input.registrationDefaults.enabledStandardFields,
        ),
        fieldOverrides: normalizeFieldOverrides(input.registrationDefaults.fieldOverrides),
      },
      createdAt,
      updatedAt: nowIso(),
    };

    await setDoc(reference, payload, { merge: true });
    return mapStakeSummary(reference.id, payload);
  },
};
