import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  runTransaction,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QuerySnapshot,
} from "firebase/firestore";

import { db } from "@/services/firebase/app";
import {
  getDocCacheFirst,
  getDocsCacheFirst,
  getDocsCacheThenServer,
} from "@/services/firestore/cacheFirst";
import { runPublicQuery } from "@/services/firestore/publicRest";
import {
  eventFormsService,
  getDefaultEventFormConfig,
} from "@/services/firestore/eventFormsService";
import { organizationService } from "@/services/firestore/organizationService";
import type { ActivityType, Event, EventFormConfig, EventStatus, EventWriteInput } from "@/types";
import { LEGAL_DOC_VERSIONS } from "@/constants/legalDocs";
import { normalizeStandardFieldKeys, removeRoomStandardFieldKeys, type StandardFieldDefinition } from "@/utils/formFields";
import { eventSpansMultipleCalendarDays, sanitizeEventAudience } from "@/utils/events";
import type { ReadAttempt } from "@/utils/guardedRead";
import type { ListReadResult } from "@/utils/listReader";
import { publicRead, type PublicReadOutcome } from "@/utils/publicRead";
import { cachedFetchConfirmed, invalidateCache } from "@/utils/sessionCache";
import { assertEventRevision, getAnnouncementIssues, getPublicationIssues, nextEventRevision } from "@/utils/eventCreation";
import { ANNUNCIATA } from "@/copy/annunciata";
import { slugify } from "@/utils/slugify";
import { LEGACY_DATA_STAKE_ID } from "@/config/app";

/** What «Elimina» of the quick sheet removed, for «Rimetti». */
export interface AnnouncedEventSnapshot {
  activity: Record<string, unknown>;
  form: Record<string, unknown> | null;
  fields: { id: string; data: Record<string, unknown> }[];
}

function nowIso() {
  return new Date().toISOString();
}

function sanitizeStatus(value: unknown): EventStatus {
  switch (value) {
    case "planned":
    case "confirmed":
    case "registrations_open":
    case "registrations_closed":
    case "completed":
    case "cancelled":
      return value;
    default:
      return "draft";
  }
}

function sanitizeActivityType(value: unknown, fallbackOvernight: boolean): ActivityType {
  switch (value) {
    case "overnight":
    case "trip":
    case "camp":
    case "multi_day":
    case "standard":
      return value;
    default:
      return fallbackOvernight ? "overnight" : "standard";
  }
}

function isStrongAuthorizationActivity(activityType: ActivityType) {
  return activityType !== "standard";
}

function mapEvent(
  id: string,
  data: Record<string, unknown>,
  stakeId: string,
): Event {
  const title = typeof data.title === "string" ? data.title : "Attività senza titolo";
  const startDate = typeof data.startDate === "string" ? data.startDate : nowIso();
  const endDate = typeof data.endDate === "string" ? data.endDate : startDate;
  const overnight =
    Boolean(data.overnight) && eventSpansMultipleCalendarDays(startDate, endDate);

  return {
    id,
    activityId: id,
    stakeId,
    title,
    slug: typeof data.slug === "string" ? data.slug : slugify(title),
    description: typeof data.description === "string" ? data.description : "",
    year:
      typeof data.year === "number" ? data.year : new Date(startDate).getFullYear(),
    audience: sanitizeEventAudience(data.audience),
    startDate,
    endDate,
    location: typeof data.location === "string" ? data.location : "",
    program: typeof data.program === "string" ? data.program : "",
    publicNotes: typeof data.publicNotes === "string" ? data.publicNotes : "",
    organizerNotes: typeof data.organizerNotes === "string" ? data.organizerNotes : "",
    menuInfo: typeof data.menuInfo === "string" ? data.menuInfo : "",
    allergiesInfo: typeof data.allergiesInfo === "string" ? data.allergiesInfo : "",
    roomsInfo: overnight && typeof data.roomsInfo === "string" ? data.roomsInfo : "",
    whatToBring: typeof data.whatToBring === "string" ? data.whatToBring : "",
    heroImageUrl: typeof data.heroImageUrl === "string" ? data.heroImageUrl : "",
    heroImagePath: typeof data.heroImagePath === "string" ? data.heroImagePath : "",
    coverImageUrl:
      typeof data.coverImageUrl === "string"
        ? data.coverImageUrl
        : typeof data.heroImageUrl === "string"
          ? data.heroImageUrl
          : "",
    coverImagePath:
      typeof data.coverImagePath === "string"
        ? data.coverImagePath
        : typeof data.heroImagePath === "string"
          ? data.heroImagePath
          : "",
    status: sanitizeStatus(data.status),
    isPublic: data.isPublic === true,
    isVisible: data.isVisible !== false,
    timeToBeDefined: data.timeToBeDefined === true,
    statusBeforeCancel:
      typeof data.statusBeforeCancel === "string" ? sanitizeStatus(data.statusBeforeCancel) : null,
    allowGuestRegistration:
      typeof data.allowGuestRegistration === "boolean" ? data.allowGuestRegistration : true,
    requireLoginForEdit:
      typeof data.requireLoginForEdit === "boolean" ? data.requireLoginForEdit : true,
    registrationOpen:
      typeof data.registrationOpen === "string" ? data.registrationOpen : startDate,
    registrationClose:
      typeof data.registrationClose === "string"
        ? data.registrationClose
        : typeof data.endDate === "string"
          ? data.endDate
          : startDate,
    maxParticipants:
      typeof data.maxParticipants === "number" ? data.maxParticipants : null,
    overnight,
    activityType: sanitizeActivityType(data.activityType, overnight),
    requiresAccount:
      typeof data.requiresAccount === "boolean"
        ? data.requiresAccount
        : isStrongAuthorizationActivity(sanitizeActivityType(data.activityType, overnight)),
    requiresParentAuthorization:
      typeof data.requiresParentAuthorization === "boolean"
        ? data.requiresParentAuthorization
        : isStrongAuthorizationActivity(sanitizeActivityType(data.activityType, overnight)),
    requiresEmergencyContacts:
      typeof data.requiresEmergencyContacts === "boolean"
        ? data.requiresEmergencyContacts
        : isStrongAuthorizationActivity(sanitizeActivityType(data.activityType, overnight)),
    requiresMedicalNotes:
      typeof data.requiresMedicalNotes === "boolean"
        ? data.requiresMedicalNotes
        : isStrongAuthorizationActivity(sanitizeActivityType(data.activityType, overnight)),
    requiresImageConsent:
      typeof data.requiresImageConsent === "boolean"
        ? data.requiresImageConsent
        : data.requiresPhotoRelease === true,
    requiresDocumentUpload: false,
    consentVersionId:
      typeof data.consentVersionId === "string"
        ? data.consentVersionId
        : LEGAL_DOC_VERSIONS.participation,
    privacyNoticeVersionId:
      typeof data.privacyNoticeVersionId === "string"
        ? data.privacyNoticeVersionId
        : LEGAL_DOC_VERSIONS.privacy,
    imageConsentVersionId:
      typeof data.imageConsentVersionId === "string"
        ? data.imageConsentVersionId
        : LEGAL_DOC_VERSIONS.photo,
    templateId: typeof data.templateId === "string" ? data.templateId : null,
    questionsEnabled: data.questionsEnabled === true,
    recordsEnabled: data.recordsEnabled === true,
    recordsCloseAt:
      typeof data.recordsCloseAt === "string" && data.recordsCloseAt
        ? data.recordsCloseAt
        : null,
    recordsGuestEnabled: data.recordsGuestEnabled === true,
    publishedMoments:
      typeof data.publishedMoments === "number" ? data.publishedMoments : 0,
    surveyGuestEnabled: data.surveyGuestEnabled === true,
    requiresParentalConsent: data.requiresParentalConsent === true,
    requiresPhotoRelease: data.requiresPhotoRelease === true,
    createdBy: typeof data.createdBy === "string" ? data.createdBy : "",
    createdAt: typeof data.createdAt === "string" ? data.createdAt : nowIso(),
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : nowIso(),
    statsSummary:
      data.statsSummary && typeof data.statsSummary === "object"
        ? (data.statsSummary as Event["statsSummary"])
        : null,
  };
}

function normalizeEventInput(input: EventWriteInput) {
  const title = input.title.trim();
  const activityType = sanitizeActivityType(
    input.activityType,
    input.overnight ?? false,
  );
  const isStrong = isStrongAuthorizationActivity(activityType);
  const overnight =
    isStrong && eventSpansMultipleCalendarDays(input.startDate, input.endDate);

  return {
    title,
    slug: slugify(title),
    description: input.description.trim(),
    year: input.year,
    audience: sanitizeEventAudience(input.audience),
    startDate: input.startDate,
    endDate: input.endDate,
    location: input.location.trim(),
    program: input.program.trim(),
    publicNotes: (input.publicNotes ?? "").trim(),
    organizerNotes: (input.organizerNotes ?? "").trim(),
    menuInfo: (input.menuInfo ?? "").trim(),
    allergiesInfo: (input.allergiesInfo ?? "").trim(),
    roomsInfo: overnight ? (input.roomsInfo ?? "").trim() : "",
    whatToBring: (input.whatToBring ?? "").trim(),
    heroImageUrl: input.heroImageUrl.trim(),
    heroImagePath: (input.heroImagePath ?? "").trim(),
    coverImageUrl: (input.coverImageUrl ?? input.heroImageUrl).trim(),
    coverImagePath: (input.coverImagePath ?? input.heroImagePath ?? "").trim(),
    status: input.status,
    isPublic: input.isPublic,
    isVisible: input.isVisible ?? input.isPublic,
    ...(input.timeToBeDefined !== undefined ? { timeToBeDefined: input.timeToBeDefined } : {}),
    allowGuestRegistration: input.allowGuestRegistration ?? true,
    requireLoginForEdit: input.requireLoginForEdit ?? true,
    registrationOpen: input.registrationOpen,
    registrationClose: input.registrationClose,
    maxParticipants: input.maxParticipants,
    overnight,
    activityType,
    requiresAccount: input.requiresAccount ?? isStrong,
    requiresParentAuthorization: input.requiresParentAuthorization ?? isStrong,
    requiresEmergencyContacts: input.requiresEmergencyContacts ?? isStrong,
    requiresMedicalNotes: input.requiresMedicalNotes ?? isStrong,
    requiresImageConsent:
      input.requiresImageConsent ?? (input.requiresPhotoRelease ?? false),
    requiresDocumentUpload: false,
    consentVersionId: input.consentVersionId ?? LEGAL_DOC_VERSIONS.participation,
    privacyNoticeVersionId:
      input.privacyNoticeVersionId ?? LEGAL_DOC_VERSIONS.privacy,
    imageConsentVersionId: input.imageConsentVersionId ?? LEGAL_DOC_VERSIONS.photo,
    templateId: (input.templateId ?? "").trim() || null,
    questionsEnabled: input.questionsEnabled ?? false,
    // Notte dei Record: scritti solo se l'editor li passa. Un valore assente non
    // deve riportare a false/null ciò che l'attività ha già (e Firestore rifiuta
    // `undefined`).
    ...(input.recordsEnabled !== undefined
      ? { recordsEnabled: input.recordsEnabled }
      : {}),
    ...(input.recordsCloseAt !== undefined
      ? { recordsCloseAt: input.recordsCloseAt }
      : {}),
    // Richieste senza account: spento di default, ma solo se l'editor lo passa
    // (un salvataggio che non lo conosce non deve spegnere l'interruttore).
    ...(input.recordsGuestEnabled !== undefined
      ? { recordsGuestEnabled: input.recordsGuestEnabled }
      : {}),
    requiresParentalConsent: input.requiresParentalConsent ?? false,
    requiresPhotoRelease: input.requiresPhotoRelease ?? false,
  };
}

function getActivityCollection(stakeId: string) {
  return collection(db, "stakes", stakeId, "activities");
}

async function getLegacyEventById(eventId: string) {
  const snapshot = await getDocCacheFirst(doc(db, "events", eventId));

  if (!snapshot.exists()) {
    return null;
  }

  return mapEvent(snapshot.id, snapshot.data(), LEGACY_DATA_STAKE_ID);
}

// Elenco pubblico di un palo. Il filtro è scritto una volta sola e vale per la
// query dell'SDK e per quella REST: è quello che le rules chiedono a chi non è
// dello staff (firestore.rules, isPublicActivityListDoc).
const PUBLIC_ACTIVITY_FILTERS = [
  ["isPublic", true],
  ["isVisible", true],
] as const;
const PUBLIC_EVENTS_TTL_MS = 60 * 1000;

function publicEventsKey(stakeId: string) {
  return `events:public:${stakeId}`;
}

interface RawEventDocument {
  id: string;
  data: Record<string, unknown>;
}

/**
 * Unica mappatura dell'elenco pubblico: stessa conversione, stessa esclusione
 * delle bozze e stesso ordine per i documenti dell'SDK e per quelli REST.
 */
function toPublicEvents(documents: readonly RawEventDocument[], stakeId: string): Event[] {
  return documents
    .map((document) => mapEvent(document.id, document.data, stakeId))
    .filter((event) => event.isVisible)
    .filter((event) => event.isPublic)
    .filter((event) => event.status !== "draft")
    .sort((left, right) => left.startDate.localeCompare(right.startDate));
}

function snapshotDocuments(snapshot: QuerySnapshot<DocumentData>): RawEventDocument[] {
  return snapshot.docs.map((document) => ({ id: document.id, data: document.data() }));
}

function publicActivitiesQuery(stakeId: string) {
  return query(
    getActivityCollection(stakeId),
    ...PUBLIC_ACTIVITY_FILTERS.map(([field, value]) => where(field, "==", value)),
  );
}

function getPublicActivities(stakeId: string) {
  return getDocsCacheFirst(publicActivitiesQuery(stakeId));
}

// Dati precedenti al multi-palo. Le rules li lasciano elencare solo allo staff
// del palo storico: per tutti gli altri questa query viene rifiutata.
function getLegacyPublicEvents() {
  return getDocsCacheFirst(query(collection(db, "events"), where("isPublic", "==", true)));
}

// Un elenco vuoto è una risposta solo se arriva dal server. Vuoto dalla cache
// vuol dire «mai letto» oppure «il server non ha risposto» (dopo 10 secondi
// l'SDK ripiega sulla cache senza errore): non si conserva e non si mostra
// come «nessuna attività».
function isUnreadSnapshot(snapshot: QuerySnapshot<DocumentData>) {
  return snapshot.empty && snapshot.metadata.fromCache;
}

function isPermissionDenied(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "permission-denied"
  );
}

/** Lettura di sempre, per le pagine che vogliono solo l'elenco. */
async function listPublicEventsChecked(stakeId: string) {
  const snapshot = await getPublicActivities(stakeId);

  if (snapshot.empty && stakeId === LEGACY_DATA_STAKE_ID) {
    const legacySnapshot = await getLegacyPublicEvents();

    return {
      value: toPublicEvents(snapshotDocuments(legacySnapshot), LEGACY_DATA_STAKE_ID),
      confirmed: !isUnreadSnapshot(snapshot) && !isUnreadSnapshot(legacySnapshot),
      fresh: !snapshot.metadata.fromCache && !legacySnapshot.metadata.fromCache,
    };
  }

  return {
    value: toPublicEvents(snapshotDocuments(snapshot), stakeId),
    confirmed: !isUnreadSnapshot(snapshot),
    fresh: !snapshot.metadata.fromCache,
  };
}

/**
 * Strada principale di home e catalogo: l'SDK. I documenti rimasti in cache si
 * mostrano subito, ma possono essere solo una parte di quelli pubblicati (una
 * sola attività aperta dal suo link, quelle di una visita di settimane fa):
 * insieme parte la lettura dal server, ed è quella a dire che cosa c'è.
 */
async function readPublicEventsFromSdk(stakeId: string): Promise<ReadAttempt<Event[]>> {
  const { snapshot, server } = await getDocsCacheThenServer(publicActivitiesQuery(stakeId));

  if (!server) {
    return publicEventsFromSnapshot(stakeId, snapshot);
  }

  return {
    kind: "read",
    value: toPublicEvents(snapshotDocuments(snapshot), stakeId),
    fresh: false,
    server: server.then((fresh) => publicEventsFromSnapshot(stakeId, fresh)),
  };
}

/** Che cosa dice uno snapshot dell'elenco pubblico: «non letto» non è «vuoto». */
async function publicEventsFromSnapshot(
  stakeId: string,
  snapshot: QuerySnapshot<DocumentData>,
): Promise<ReadAttempt<Event[]>> {
  if (isUnreadSnapshot(snapshot)) {
    return { kind: "unread" };
  }

  if (!snapshot.empty || stakeId !== LEGACY_DATA_STAKE_ID) {
    return {
      kind: "read",
      value: toPublicEvents(snapshotDocuments(snapshot), stakeId),
      fresh: !snapshot.metadata.fromCache,
    };
  }

  // Il server dice che il palo storico non ha attività pubbliche: restano i
  // dati precedenti al multi-palo.
  try {
    const legacySnapshot = await getLegacyPublicEvents();

    if (isUnreadSnapshot(legacySnapshot)) {
      return { kind: "unread" };
    }

    return {
      kind: "read",
      value: toPublicEvents(snapshotDocuments(legacySnapshot), LEGACY_DATA_STAKE_ID),
      fresh: !legacySnapshot.metadata.fromCache,
    };
  } catch (error) {
    // Chi non può elencarli non ne ha: il vuoto del server resta la risposta.
    if (isPermissionDenied(error)) {
      return { kind: "read", value: [], fresh: true };
    }

    throw error;
  }
}

/** Strada di riserva: stessa query via REST, da visitatore. */
async function readPublicEventsFromRest(
  stakeId: string,
  signal: AbortSignal,
): Promise<ReadAttempt<Event[]>> {
  const documents = await runPublicQuery(
    `/stakes/${encodeURIComponent(stakeId)}`,
    "activities",
    PUBLIC_ACTIVITY_FILTERS,
    signal,
  );

  // Il palo storico può avere ancora i dati precedenti al multi-palo, che un
  // visitatore non può elencare: un vuoto da qui non basta a dire che non c'è
  // niente. Lo dice la strada principale.
  if (documents.length === 0 && stakeId === LEGACY_DATA_STAKE_ID) {
    return { kind: "unread" };
  }

  return { kind: "read", value: toPublicEvents(documents, stakeId), fresh: true };
}

function mergeStakeEvents(lists: readonly (readonly Event[])[]) {
  const seen = new Set<string>();
  const events: Event[] = [];

  for (const list of lists) {
    for (const event of list) {
      const key = `${event.stakeId}:${event.id}`;

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      events.push(event);
    }
  }

  return events.sort((left, right) => left.startDate.localeCompare(right.startDate));
}

/**
 * Elenco di più pali da mostrare. Finché un palo uscito dalla cache aspetta il
 * server l'elenco è provvisorio (`pending`). Alla fine un palo non letto, o
 * rimasto senza risposta del server, lo lascia `partial`; e se non c'è niente
 * da mostrare l'esito è «non letto», mai «nessuna attività».
 */
function mergeStakeOutcomes(
  outcomes: readonly PublicReadOutcome<Event[]>[],
): ListReadResult<Event[]> {
  const events = mergeStakeEvents(
    outcomes.flatMap((outcome) => (outcome.status === "unread" ? [] : [outcome.value])),
  );

  if (outcomes.some((outcome) => outcome.status === "unconfirmed" && outcome.confirmation)) {
    return {
      status: "read",
      value: events,
      pending: Promise.all(
        outcomes.map((outcome) =>
          outcome.status === "unconfirmed" && outcome.confirmation ? outcome.confirmation : outcome,
        ),
      ).then(mergeStakeOutcomes),
    };
  }

  const partial = outcomes.some((outcome) => outcome.status !== "read");

  if (partial && events.length === 0) {
    return { status: "unread" };
  }

  return { status: "read", value: events, partial };
}

export const eventsService = {
  async listAllEvents(stakeId: string) {
    const snapshot = await getDocsCacheFirst(getActivityCollection(stakeId));

    if (snapshot.empty && stakeId === LEGACY_DATA_STAKE_ID) {
      const legacySnapshot = await getDocsCacheFirst(collection(db, "events"));
      return legacySnapshot.docs
        .map((item) => mapEvent(item.id, item.data(), LEGACY_DATA_STAKE_ID))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    }

    return snapshot.docs
      .map((document) => mapEvent(document.id, document.data(), stakeId))
      .sort((left, right) => left.startDate.localeCompare(right.startDate));
  },

  async listPublicEvents(stakeId: string) {
    // Cache breve di sessione: la lista pubblica viene richiesta da home,
    // catalogo e dettaglio nella stessa navigazione. Gli admin invalidano
    // alla scrittura (vedi createEvent/updateEvent/deleteEvent). Un vuoto non
    // confermato dal server non ci resta.
    return cachedFetchConfirmed(publicEventsKey(stakeId), PUBLIC_EVENTS_TTL_MS, () =>
      listPublicEventsChecked(stakeId),
    );
  },

  async listPublicEventsUncached(stakeId: string) {
    return (await listPublicEventsChecked(stakeId)).value;
  },

  // «Tutta Italia»: le attività pubbliche di ogni palo attivo, in parallelo.
  // Ogni lista resta nella cache di listPublicEvents.
  async listPublicEventsForStakes(stakeIds: readonly string[]) {
    if (stakeIds.length === 0) {
      return [];
    }

    return mergeStakeEvents(
      await Promise.all(stakeIds.map((stakeId) => this.listPublicEvents(stakeId))),
    );
  },

  /**
   * Elenco pubblico di un palo per home e catalogo. Se l'SDK non risponde in
   * circa due secondi legge via REST, e dice «non letto» invece di un elenco
   * vuoto quando nessuna delle due strade ha risposto. Stessa memoria di
   * sessione di listPublicEvents.
   */
  readPublicEvents(stakeId: string): Promise<PublicReadOutcome<Event[]>> {
    return publicRead<Event[]>({
      key: publicEventsKey(stakeId),
      ttlMs: PUBLIC_EVENTS_TTL_MS,
      isEmpty: (events) => events.length === 0,
      primary: () => readPublicEventsFromSdk(stakeId),
      fallback: (signal) => readPublicEventsFromRest(stakeId, signal),
      onError: (source, error) => {
        console.warn(`Attività pubbliche di ${stakeId}: lettura non riuscita (${source}).`, error);
      },
    });
  },

  /** Chiavi di memoria da tenere d'occhio per gli arrivi tardivi di questi pali. */
  publicEventsKeys(stakeIds: readonly string[]) {
    return stakeIds.map(publicEventsKey);
  },

  /**
   * «Tutta Italia» per home e catalogo. Un palo che non risponde non ferma gli
   * altri: l'elenco arriva `partial`. Se non c'è niente da mostrare e manca
   * anche un solo palo, l'esito è «non letto», mai «nessuna attività». Con la
   * cache del dispositivo l'elenco arriva subito e `pending` porta la risposta
   * del server.
   */
  async readPublicEventsForStakes(stakeIds: readonly string[]): Promise<ListReadResult<Event[]>> {
    return mergeStakeOutcomes(
      await Promise.all(stakeIds.map((stakeId) => this.readPublicEvents(stakeId))),
    );
  },

  async getEventById(stakeId: string, eventId: string, serverOnly = false) {
    // Display reads may use cache; editing and conflict recovery must reread
    // the server revision, including updates committed in another context.
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    const snapshot = serverOnly ? await getDocFromServer(reference) : await getDocCacheFirst(reference);

    if (snapshot.exists()) {
      return mapEvent(snapshot.id, snapshot.data(), stakeId);
    }

    if (stakeId === LEGACY_DATA_STAKE_ID) {
      return getLegacyEventById(eventId);
    }

    return null;
  },

  async getPublicEventById(stakeId: string, eventId: string) {
    const event = await this.getEventById(stakeId, eventId);

    if (!event || !event.isPublic || event.status === "draft") {
      return null;
    }

    return event;
  },

  async createEvent(stakeId: string, input: EventWriteInput, createdBy: string, eventId?: string) {
    const eventReference = eventId ? doc(getActivityCollection(stakeId), eventId) : doc(getActivityCollection(stakeId));
    const timestamp = nowIso();
    const data = normalizeEventInput(input);
    const organization = await organizationService.getProfile(stakeId);
    const event: Event = {
      id: eventReference.id,
      activityId: eventReference.id,
      stakeId,
      ...data,
      createdBy,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const batch = writeBatch(db);
    batch.set(eventReference, {
      ...data,
      activityId: eventReference.id,
      createdBy,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    invalidateCache("events:public");

    await eventFormsService.saveFormConfig(
      stakeId,
      eventReference.id,
      {
        ...getDefaultEventFormConfig(organization.registrationDefaults),
        allowGuestRegistration:
          input.allowGuestRegistration ??
          organization.registrationDefaults.allowGuestRegistration,
        requireLoginForEdit:
          input.requireLoginForEdit ??
          organization.registrationDefaults.requireLoginForEdit,
        enabledStandardFields: normalizeStandardFieldKeys(
          (
            data.overnight
              ? getDefaultEventFormConfig(organization.registrationDefaults).enabledStandardFields
              : removeRoomStandardFieldKeys(
                  getDefaultEventFormConfig(organization.registrationDefaults).enabledStandardFields,
                )
          ).concat(data.audience !== "congiunta" ? ["genderRoleCategory"] : []),
        ),
      },
      undefined,
      { batch, updatedAt: timestamp },
    );
    await batch.commit();

    return event;
  },

  /**
   * Activity and form in one transaction against the seen revision. With
   * `form` (step Iscrizioni of the wizard) its fields replace the saved ones;
   * without it the saved form is kept.
   */
  async updateEvent(stakeId: string, eventId: string, input: EventWriteInput, expectedUpdatedAt?: string, form?: {
    enabledStandardFields?: EventFormConfig["enabledStandardFields"];
    customFields?: EventFormConfig["customFields"];
    // The stake's labels of the standard fields: without them every save
    // would rewrite the form with the factory labels.
    standardFieldDefinitions?: StandardFieldDefinition[];
  }) {
    const data = normalizeEventInput(input);
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    const savedFormConfig = await eventFormsService.getFormConfig(stakeId, eventId, true);
    const currentFormConfig = {
      ...savedFormConfig,
      enabledStandardFields: form?.enabledStandardFields ?? savedFormConfig.enabledStandardFields,
      customFields: form?.customFields ?? savedFormConfig.customFields,
    };
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists()) throw new Error("Attività non disponibile.");
      const previousRevision = snapshot.data().updatedAt;
      assertEventRevision(previousRevision, expectedUpdatedAt);
      const updatedAt = nextEventRevision(typeof previousRevision === "string" ? previousRevision : undefined);
      await eventFormsService.saveFormConfig(stakeId, eventId, {
        ...currentFormConfig,
        allowGuestRegistration:
          input.allowGuestRegistration ?? currentFormConfig.allowGuestRegistration,
        requireLoginForEdit:
          input.requireLoginForEdit ?? currentFormConfig.requireLoginForEdit,
        enabledStandardFields: normalizeStandardFieldKeys(
          (
            data.overnight
              ? currentFormConfig.enabledStandardFields
              : removeRoomStandardFieldKeys(currentFormConfig.enabledStandardFields)
          ).concat(data.audience !== "congiunta" ? ["genderRoleCategory"] : []),
        ),
      }, form?.standardFieldDefinitions, { batch: transaction, updatedAt });
      transaction.update(reference, { ...data, updatedAt });
    });
    invalidateCache("events:public");
    const saved = await getDoc(reference);
    return saved.exists() ? mapEvent(saved.id, saved.data(), stakeId) : null;
  },

  async updateEventStatus(stakeId: string, eventId: string, status: EventStatus) {
    await updateDoc(doc(db, "stakes", stakeId, "activities", eventId), {
      status,
      updatedAt: nowIso(),
    });
    invalidateCache("events:public");

    return this.getEventById(stakeId, eventId);
  },

  async publishEvent(stakeId: string, eventId: string, expectedUpdatedAt?: string) {
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists()) throw new Error("Attività non disponibile.");
      const event = mapEvent(snapshot.id, snapshot.data(), stakeId);
      // A repeated acknowledgement is harmless; another admin's edits must
      // be reviewed before making them public. An announced activity
      // (status planned) is public but not open yet: «Apri le iscrizioni».
      if (event.isPublic && event.status !== "planned") return;
      assertEventRevision(snapshot.data().updatedAt, expectedUpdatedAt);
      const issues = getPublicationIssues(event);
      if (issues.length) throw new Error(issues.join(" "));
      transaction.update(reference, {
        status: "registrations_open", isPublic: true, isVisible: true, updatedAt: nextEventRevision(event.updatedAt),
      });
    });
    invalidateCache("events:public");
    return this.getEventById(stakeId, eventId, true);
  },

  /**
   * «Togli dal catalogo» (docs/ATTIVITA_MODULARI.md, contract written before
   * the code): back to draft, nobody but staff sees it, registrations,
   * authorizations and signatures stay. Only the activity document changes.
   */
  async unpublishEvent(stakeId: string, eventId: string, expectedUpdatedAt?: string) {
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists()) throw new Error("Attività non disponibile.");
      const event = mapEvent(snapshot.id, snapshot.data(), stakeId);
      // A repeated tap or a retry after a timeout changes nothing.
      if (!event.isPublic) return;
      assertEventRevision(snapshot.data().updatedAt, expectedUpdatedAt);
      transaction.update(reference, {
        status: "draft", isPublic: false, isVisible: false, updatedAt: nextEventRevision(event.updatedAt),
      });
    });
    invalidateCache("events:public");
    return this.getEventById(stakeId, eventId, true);
  },

  /**
   * «Annuncia» (settimo incremento, docs/ATTIVITA_MODULARI.md): from a draft,
   * or back from open registrations only without active registrations.
   * Status planned + public + visible: everybody sees it, the rules refuse
   * every new registration (`activityAcceptsRegistrations`). Idempotent.
   */
  async announceEvent(stakeId: string, eventId: string, expectedUpdatedAt?: string) {
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    // A web transaction reads documents, not queries: the registrations are
    // counted just before. Once the transaction commits the rules refuse new
    // ones, so the window is the round trip.
    const countActive = async () => {
      const registrations = await getDocs(collection(reference, "registrations"));
      return registrations.docs.filter((item) => {
        const status = item.data().registrationStatus;
        return status !== "cancelled" && status !== "rejected_by_parent";
      }).length;
    };
    const active = await countActive();
    let fromOpen = false;
    let announcedRevision = "";
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists()) throw new Error("Attività non disponibile.");
      const event = mapEvent(snapshot.id, snapshot.data(), stakeId);
      if (event.status === "planned" && event.isPublic && event.isVisible) return;
      assertEventRevision(snapshot.data().updatedAt, expectedUpdatedAt);
      const issues = getAnnouncementIssues(event);
      if (issues.length) throw new Error(issues.join(" "));
      if (event.isPublic && active > 0) throw new Error(ANNUNCIATA.annunciaConIscritti);
      fromOpen = event.isPublic && event.status === "registrations_open";
      announcedRevision = nextEventRevision(event.updatedAt);
      transaction.update(reference, {
        status: "planned", isPublic: true, isVisible: true, updatedAt: announcedRevision,
      });
    });
    // A web transaction cannot run a query. From open registrations, recount
    // after the commit: a registration committed before it is visible now,
    // one arriving after it is refused by the rules. If one slipped in,
    // registrations open again, at the revision just written.
    if (fromOpen && (await countActive()) > 0) {
      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(reference);
        if (!snapshot.exists() || snapshot.data().updatedAt !== announcedRevision) return;
        transaction.update(reference, {
          status: "registrations_open", updatedAt: nextEventRevision(announcedRevision),
        });
      });
      invalidateCache("events:public");
      throw new Error(ANNUNCIATA.annunciaConIscritti);
    }
    invalidateCache("events:public");
    return this.getEventById(stakeId, eventId, true);
  },

  /**
   * «Elimina» on a row of the quick sheet: only while the activity is still
   * announced, at the revision the sheet saw, and without registrations.
   * Otherwise nothing is written and the sheet sends to the activity page.
   * Activity, form settings and form fields go in one transaction.
   */
  async deleteAnnouncedEvent(stakeId: string, eventId: string, expectedUpdatedAt: string): Promise<AnnouncedEventSnapshot | null> {
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    const formReference = doc(reference, "config", "form");
    const [fields, registrations] = await Promise.all([
      getDocs(collection(reference, "formFields")),
      getDocs(collection(reference, "registrations")),
    ]);
    if (!registrations.empty) throw new Error(ANNUNCIATA.cambiataNelFrattempo);
    const removed = await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      // Already gone (a retry after a timeout): nothing to do.
      if (!snapshot.exists()) return null;
      const data = snapshot.data();
      if (data.status !== "planned" || data.updatedAt !== expectedUpdatedAt) {
        throw new Error(ANNUNCIATA.cambiataNelFrattempo);
      }
      const form = await transaction.get(formReference);
      for (const field of fields.docs) transaction.delete(field.ref);
      transaction.delete(formReference);
      transaction.delete(reference);
      // Everything «Rimetti» needs to write back the same activity.
      return {
        activity: data,
        form: form.exists() ? form.data() : null,
        fields: fields.docs.map((field) => ({ id: field.id, data: field.data() })),
      } satisfies AnnouncedEventSnapshot;
    });
    invalidateCache("events:public");
    return removed;
  },

  /** «Rimetti»: the same id, activity, form settings and form fields as before Elimina. */
  async restoreAnnouncedEvent(stakeId: string, eventId: string, snapshot: AnnouncedEventSnapshot) {
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    const previous = snapshot.activity.updatedAt;
    const updatedAt = nextEventRevision(typeof previous === "string" ? previous : undefined);
    const batch = writeBatch(db);
    // Il contatore dei momenti pubblicati non torna con lo snapshot: Elimina ha
    // già cancellato i momenti (lo riscrive solo momentsAdmin).
    const activity = { ...snapshot.activity };
    delete activity.publishedMoments;
    batch.set(reference, { ...activity, updatedAt });
    if (snapshot.form) batch.set(doc(reference, "config", "form"), snapshot.form);
    for (const field of snapshot.fields) batch.set(doc(reference, "formFields", field.id), field.data);
    await batch.commit();
    invalidateCache("events:public");
    return this.getEventById(stakeId, eventId, true);
  },

  /** Annulla / Riapri from «Gestisci», against the seen revision. */
  async setEventCancelled(stakeId: string, eventId: string, cancelled: boolean, expectedUpdatedAt?: string) {
    const reference = doc(db, "stakes", stakeId, "activities", eventId);
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(reference);
      if (!snapshot.exists()) throw new Error("Attività non disponibile.");
      const event = mapEvent(snapshot.id, snapshot.data(), stakeId);
      if ((event.status === "cancelled") === cancelled) return;
      assertEventRevision(snapshot.data().updatedAt, expectedUpdatedAt);
      // Riapri gives back the status before Annulla: an announced activity
      // goes back announced. Without the field (cancelled before the seventh
      // increment) a public activity reopens registrations as before.
      const reopened: EventStatus = !event.isPublic
        ? "draft"
        : event.statusBeforeCancel === "planned"
          ? "planned"
          : "registrations_open";
      transaction.update(reference, cancelled
        ? { status: "cancelled", statusBeforeCancel: event.status, updatedAt: nextEventRevision(event.updatedAt) }
        : { status: reopened, statusBeforeCancel: null, updatedAt: nextEventRevision(event.updatedAt) });
    });
    invalidateCache("events:public");
    return this.getEventById(stakeId, eventId, true);
  },

  async deleteEvent(stakeId: string, eventId: string) {
    const formConfigReference = doc(
      db,
      "stakes",
      stakeId,
      "activities",
      eventId,
      "config",
      "form",
    );
    const formFieldsSnapshot = await getDocs(
      collection(db, "stakes", stakeId, "activities", eventId, "formFields"),
    );
    const registrationsSnapshot = await getDocs(
      collection(db, "stakes", stakeId, "activities", eventId, "registrations"),
    );
    // Le domande vivono in subcollection sotto le iscrizioni: senza questa
    // query resterebbero documenti orfani dopo la cancellazione.
    const questionsSnapshot = await getDocs(
      query(
        collectionGroup(db, "questions"),
        where("stakeId", "==", stakeId),
        where("eventId", "==", eventId),
      ),
    );

    // Cancellazione in batch (max 500 operazioni per batch) invece di una
    // richiesta sequenziale per documento.
    const references = [
      ...questionsSnapshot.docs.map((d) => d.ref),
      ...formFieldsSnapshot.docs.map((d) => d.ref),
      ...registrationsSnapshot.docs.map((d) => d.ref),
    ];

    for (let start = 0; start < references.length; start += 450) {
      const batch = writeBatch(db);
      for (const reference of references.slice(start, start + 450)) {
        batch.delete(reference);
      }
      await batch.commit();
    }

    await deleteDoc(formConfigReference).catch(() => undefined);
    await deleteDoc(doc(db, "stakes", stakeId, "activities", eventId));
    invalidateCache("events:public");
  },
};
