export type UserRole = "admin" | "participant" | "super_admin" | "unit_leader" | "parent";

// Chi ha inviato l'iscrizione: l'interessato autenticato, un ospite anonimo
// o un genitore per conto di un figlio collegato.
export type RegistrationSubmittedByMode = "authenticated" | "anonymous" | "parent";
export type GenderRoleCategory =
  | "giovane_uomo"
  | "giovane_donna"
  | "dirigente"
  | "accompagnatore";
export type YouthGroup =
  | "Giovani Uomini"
  | "Giovani Donne"
  | "Dirigente"
  | "Accompagnatore";
export type EventAudience = "congiunta" | "giovane_uomo" | "giovane_donna";
export type EventStatus =
  | "draft"
  | "planned"
  | "confirmed"
  | "registrations_open"
  | "registrations_closed"
  | "completed"
  | "cancelled";
export type RegistrationStatus =
  | "draft"
  | "submitted"
  | "confirmed"
  | "waitlist"
  | "active"
  | "cancelled"
  | "pending_parent_authorization"
  | "rejected_by_parent";

export type ActivityType =
  | "standard"
  | "overnight"
  | "trip"
  | "camp"
  | "multi_day";

// I cinque storici (logistics, wellbeing, kitchen, games, spiritual) oppure
// `c_` più 8–32 caratteri [a-z0-9]: vedi isValidCommitteeId in utils/campGroups.
export type CampCommitteeId = string;
export type CampCommitteeRole = "leader" | "member";
export type CampPatrolRole = "leader" | "supervisor" | "member";

export interface CampCommitteeAssignment {
  id: CampCommitteeId;
  title: string;
  role: CampCommitteeRole;
}

export interface CampPublicMember {
  registrationId: string;
  fullName: string;
  genderRoleCategory: GenderRoleCategory | "";
  unitName: string;
  role: CampCommitteeRole | CampPatrolRole;
}

export interface CampManualLeader {
  id: string;
  fullName: string;
  linkedRegistrationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampCommitteePlan {
  id: CampCommitteeId;
  title: string;
  emoji: string;
  responsibilities: string;
  leaderRegistrationIds: string[];
  manualLeaderIds: string[];
  memberRegistrationIds: string[];
  publicMembers: CampPublicMember[];
  updatedAt: string;
}

export interface CampPatrolPlan {
  id: string;
  name: string;
  leaderRegistrationId: string;
  supervisorRegistrationIds: string[];
  manualSupervisorIds: string[];
  memberRegistrationIds: string[];
  publicMembers: CampPublicMember[];
  updatedAt: string;
}

// Riga dell'elenco nomi per assegnare (callable campManagementStaff, azione
// `roster`): niente date di nascita, risposte, contatti o dati sanitari.
export interface CampRosterEntry {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  genderRoleCategory: GenderRoleCategory | "";
  unitName: string;
  registrationStatus: RegistrationStatus;
  status: "active" | "cancelled";
}

export interface CampManagementPlan {
  groupLabel: "pattuglia" | "gruppo" | "compagnia" | "team" | "squadra";
  committees: CampCommitteePlan[];
  patrols: CampPatrolPlan[];
  manualLeaders: CampManualLeader[];
  updatedAt: string;
}

export type ParentAuthorizationStatus =
  | "not_required"
  | "pending_request"
  | "pending_parent_authorization"
  | "email_sent"
  | "authorized"
  | "rejected_by_parent"
  | "expired"
  | "revoked"
  | "email_error";

export type PhotoConsentDecision =
  | "not_answered"
  | "accepted"
  | "refused"
  | "revoked";

export type ParentAuthorizationTokenStatus =
  | "pending"
  | "used"
  | "invalidated"
  | "expired";
export type RegistrationAttemptStatus = "started" | "succeeded" | "failed";
export type RegistrationAttemptStep =
  | "submit_started"
  | "registration_saved"
  | "recovery_saved"
  | "completed"
  | "pdf_generated"
  | "submit_failed"
  | "pdf_failed";
export type CustomFieldType = "shortText" | "longText" | "select" | "checkbox";
export type StandardFieldKey =
  | "birthDate"
  | "youthGroup"
  | "genderRoleCategory"
  | "phone"
  | "unitName"
  | "city"
  | "transportMode"
  | "roomPreference1Name"
  | "roomPreference2Name"
  | "roomNotes"
  | "allergies"
  | "dietaryNotes"
  | "medicalNotes"
  | "photoInternalConsent"
  | "photoPublicConsent"
  | "parentConfirmed";
export type RoomPreferenceKey = "roomPreference1Name" | "roomPreference2Name";
export type RoomPreferenceMatchStatus = "matched" | "unmatched";

export interface StandardFieldOverride {
  label?: string;
  helpText?: string;
  options?: string[];
}

export type StandardFieldOverrides = Partial<
  Record<StandardFieldKey, StandardFieldOverride>
>;

export type RegistrationAnswerValue = string | boolean | number | string[] | null;
export type RegistrationAnswers = Record<string, RegistrationAnswerValue>;

export interface RoomPreferenceMatch {
  key: RoomPreferenceKey;
  rawValue: string;
  normalizedValue: string;
  matchedRegistrationId: string | null;
  matchedFullName: string | null;
  matchedCategory: GenderRoleCategory | "";
  score: number | null;
  status: RoomPreferenceMatchStatus;
  updatedAt: string;
}

export type RoomPreferenceMatches = Partial<
  Record<RoomPreferenceKey, RoomPreferenceMatch | null>
>;

export interface StakeSummary {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Unit {
  id: string;
  stakeId: string;
  name: string;
  type: "rione" | "ramo";
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserProfile {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string | null;
  phone: string;
  role: UserRole;
  city: string;
  birthDate: string;
  genderRoleCategory: GenderRoleCategory | "";
  youthGroup: YouthGroup | "";
  unitId: string;
  unitName: string;
  stakeId: string;
  stakeSlug: string;
  stakeName: string;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string;
}

export interface OrganizationRegistrationDefaults {
  allowGuestRegistration: boolean;
  requireLoginForEdit: boolean;
  enabledStandardFields: StandardFieldKey[];
  fieldOverrides?: StandardFieldOverrides;
}

export type StakeRegistrationDefaults = OrganizationRegistrationDefaults;

export interface OrganizationProfile {
  id: string;
  stakeId: string;
  stakeName: string;
  stakeSlug: string;
  isActive: boolean;
  publicHomeTitle: string;
  publicHomeSubtitle: string;
  accountHelpText: string;
  codeRecoveryHelpText: string;
  units: string[];
  youngMenPresident: string;
  youngMenCounselors: string[];
  youngWomenPresident: string;
  youngWomenCounselors: string[];
  supportContact: string;
  guestRegistrationHint: string;
  minorConsentExampleImageUrl?: string;
  minorConsentExampleImagePath?: string;
  unitOptions?: Unit[];
  registrationDefaults: OrganizationRegistrationDefaults;
  updatedAt: string;
}

export interface EventStatsSummary {
  totalRegistrations?: number;
  confirmedRegistrations?: number;
  cancelledRegistrations?: number;
  totalActiveRegistrations?: number;
  totalCancelledRegistrations?: number;
  submittedByMode?: {
    authenticated: number;
    anonymous: number;
  };
}

export interface Event {
  id: string;
  activityId?: string;
  stakeId: string;
  title: string;
  slug: string;
  description: string;
  year: number;
  audience: EventAudience;
  startDate: string;
  endDate: string;
  location: string;
  program: string;
  publicNotes: string;
  organizerNotes: string;
  menuInfo: string;
  allergiesInfo: string;
  roomsInfo: string;
  whatToBring: string;
  heroImageUrl: string;
  heroImagePath: string;
  coverImageUrl?: string;
  coverImagePath?: string;
  status: EventStatus;
  isPublic: boolean;
  isVisible: boolean;
  // Settimo incremento (docs/ATTIVITA_MODULARI.md): ora non ancora decisa.
  // startDate alle 00:00, endDate alle 23:59; la fine non si mostra mai,
  // l'inizio solo se diverso da 00:00. Assente sulle attività di prima = false.
  timeToBeDefined?: boolean;
  // Scritto da «Annulla attività», riletto da «Riapri».
  statusBeforeCancel?: EventStatus | null;
  allowGuestRegistration: boolean;
  requireLoginForEdit: boolean;
  registrationOpen: string;
  registrationClose: string;
  registrationOpenAt?: string;
  registrationCloseAt?: string;
  maxParticipants: number | null;
  overnight: boolean;
  activityType?: ActivityType;
  requiresAccount?: boolean;
  requiresParentAuthorization?: boolean;
  requiresEmergencyContacts?: boolean;
  requiresMedicalNotes?: boolean;
  requiresImageConsent?: boolean;
  requiresDocumentUpload?: boolean;
  consentVersionId?: string;
  privacyNoticeVersionId?: string;
  imageConsentVersionId?: string;
  templateId: string | null;
  questionsEnabled: boolean;
  // Notte dei Record (docs/NOTTE_DEI_RECORD.md). `recordsCloseAt` null = le
  // iscrizioni ai record chiudono a `startDate`.
  recordsEnabled?: boolean;
  recordsCloseAt?: string | null;
  // Richieste senza account (docs/NOTTE_DEI_RECORD_SENZA_ACCOUNT.md): chiude solo
  // l'invio, spento di default. Il client lo legge dal contesto pubblico.
  recordsGuestEnabled?: boolean;
  // Momenti del programma pubblicati (scritto da momentsAdmin): serve solo a
  // mostrare lo skeleton del programma mentre carica.
  publishedMoments?: number;
  surveyGuestEnabled?: boolean;
  requiresParentalConsent: boolean;
  requiresPhotoRelease: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  statsSummary?: EventStatsSummary | null;
}

export interface CustomField {
  id: string;
  key: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  helpText?: string;
  options?: string[];
  order?: number;
  presetOrigin?: string;
  visibilityRules?: Record<string, unknown> | null;
}

export interface EventFormConfig {
  allowGuestRegistration: boolean;
  requireLoginForEdit: boolean;
  enabledStandardFields: StandardFieldKey[];
  customFields: CustomField[];
  templateId?: string | null;
}

export interface Registration {
  id: string;
  eventId: string;
  activityId: string;
  stakeId: string;
  userId: string | null;
  anonymousAuthUid?: string | null;
  anonymousUid: string | null;
  anonymousTokenId: string | null;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  phone: string;
  birthDate: string;
  genderRoleCategory: GenderRoleCategory | "";
  youthGroup: YouthGroup | "";
  unitId: string;
  unitName?: string;
  unitNameSnapshot: string;
  answers: RegistrationAnswers;
  roomPreferenceMatches: RoomPreferenceMatches;
  accessCode: string | null;
  recoveryCode: string | null;
  participatingDays?: string[];
  recoveryPdfGenerated: boolean;
  parentConsentDocumentName: string | null;
  parentConsentDocumentUrl: string | null;
  parentConsentDocumentPath: string | null;
  parentConsentUploadedAt: string | null;
  consentSignatureUrl: string | null;
  consentSignaturePath: string | null;
  consentSignatureSetAt: string | null;
  parentIdDocumentName: string | null;
  parentIdDocumentUrl: string | null;
  parentIdDocumentPath: string | null;
  parentIdUploadedAt: string | null;
  parentAuthorization?: ParentAuthorizationState | null;
  linkedLaterToUserId: string | null;
  // Iscrizione gestita da un account genitore per un figlio collegato.
  parentUid?: string | null;
  childId?: string | null;
  status?: "active" | "cancelled";
  registrationStatus: RegistrationStatus;
  submittedByMode: RegistrationSubmittedByMode;
  assignedRoomId: string | null;
  // Nome della stanza comunicata al partecipante: lo scrive solo la callable
  // roomManagementSave quando l'admin pubblica il piano stanze.
  assignedRoomName: string | null;
  assignedTempleShiftId: string | null;
  assignedServiceTeamIds: string[];
  assignedPatrolId: string | null;
  assignedPatrolName: string | null;
  assignedPatrolRole: CampPatrolRole | null;
  assignedCommittees: CampCommitteeAssignment[];
  // Admin che ha aggiunto l'iscrizione a mano (solo `manual_`, dal 2026-10-20).
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string | null;
}

export interface RegistrationAttemptLog {
  id: string;
  stakeId: string;
  eventId: string;
  eventTitle: string;
  registrationId: string | null;
  userId: string | null;
  anonymousUid: string | null;
  submittedByMode: "authenticated" | "anonymous";
  fullName: string;
  email: string;
  phone: string;
  status: RegistrationAttemptStatus;
  lastStep: RegistrationAttemptStep;
  route: string;
  displayMode: "browser" | "standalone" | "unknown";
  online: boolean;
  userAgent: string;
  registrationStatus: RegistrationStatus | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  failedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminEventWorkspace {
  event: Event;
  formConfig: EventFormConfig;
  registrations: Registration[];
}

export interface RegistrationLookup {
  userId: string | null;
  anonymousAuthUid?: string | null;
  anonymousUid?: string | null;
  // Valorizzati quando un genitore iscrive un figlio collegato.
  parentUid?: string | null;
  childId?: string | null;
}

// Profilo figlio gestito da un account genitore.
// Documenti in users/{parentUid}/children/{childId}.
export interface ChildProfile {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  birthDate: string;
  genderRoleCategory: GenderRoleCategory | "";
  unitId: string;
  unitName: string;
  stakeId: string;
  createdAt: string;
  updatedAt: string;
}

export interface EventWriteInput {
  title: string;
  description: string;
  year: number;
  audience: EventAudience;
  startDate: string;
  endDate: string;
  location: string;
  program: string;
  publicNotes?: string;
  organizerNotes?: string;
  menuInfo?: string;
  allergiesInfo?: string;
  roomsInfo?: string;
  whatToBring?: string;
  heroImageUrl: string;
  heroImagePath?: string;
  coverImageUrl?: string;
  coverImagePath?: string;
  status: EventStatus;
  isPublic: boolean;
  isVisible?: boolean;
  // Assente = il salvataggio non tocca il valore già scritto.
  timeToBeDefined?: boolean;
  registrationOpen: string;
  registrationClose: string;
  registrationOpenAt?: string;
  registrationCloseAt?: string;
  maxParticipants: number | null;
  overnight: boolean;
  activityType?: ActivityType;
  requiresAccount?: boolean;
  requiresParentAuthorization?: boolean;
  requiresEmergencyContacts?: boolean;
  requiresMedicalNotes?: boolean;
  requiresImageConsent?: boolean;
  requiresDocumentUpload?: boolean;
  consentVersionId?: string;
  privacyNoticeVersionId?: string;
  imageConsentVersionId?: string;
  templateId?: string | null;
  allowGuestRegistration?: boolean;
  requireLoginForEdit?: boolean;
  questionsEnabled?: boolean;
  // Assenti = il salvataggio non tocca il valore già scritto sull'attività.
  recordsEnabled?: boolean;
  recordsCloseAt?: string | null;
  recordsGuestEnabled?: boolean;
  requiresParentalConsent?: boolean;
  requiresPhotoRelease?: boolean;
}

export type QuestionStatus = "active" | "hidden";

export interface Question {
  id: string;
  eventId: string;
  stakeId: string;
  registrationId: string;
  authorUserId: string | null;
  authorAnonymousUid: string | null;
  authorName: string | null;
  text: string;
  isAnonymous: boolean;
  status: QuestionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface QuestionWriteInput {
  text: string;
  isAnonymous: boolean;
}

export type SurveyQuestionType = "rating" | "open" | "fields";

export interface SurveyQuestion {
  id: string;
  eventId: string;
  stakeId: string;
  text: string;
  type: SurveyQuestionType;
  fieldCount: number;
  order: number;
  status: "active" | "hidden";
  createdAt: string;
  updatedAt: string;
}

export interface SurveyQuestionWriteInput {
  text: string;
  type: SurveyQuestionType;
  fieldCount?: number;
  order?: number;
  status?: "active" | "hidden";
}

export type SurveyAnswerValue = number | string | string[];

export interface SurveyAnswerEntry {
  type: SurveyQuestionType;
  value: SurveyAnswerValue;
}

export interface SurveyResponse {
  id: string;
  eventId: string;
  stakeId: string;
  isDraft: boolean;
  category: GenderRoleCategory | "";
  answers: Record<string, SurveyAnswerEntry>;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RegistrationWriteInput {
  firstName?: string;
  lastName?: string;
  fullName: string;
  email: string;
  phone: string;
  birthDate?: string;
  genderRoleCategory?: GenderRoleCategory | "";
  unitId?: string;
  unitName?: string;
  answers: RegistrationAnswers;
  accessCode?: string | null;
  status?: "active" | "cancelled";
  registrationStatus: RegistrationStatus;
  participatingDays?: string[];
  // Bozze di domande caminetto raccolte inline prima del submit. La parent
  // page le crea via questionsService dopo aver salvato la registrazione.
  pendingQuestions?: PendingQuestionDraft[];
}

export interface PendingQuestionDraft {
  text: string;
  isAnonymous: boolean;
}

export interface Room {
  id: string;
  eventId: string;
  name: string;
  capacity: number;
  notes?: string;
}

export interface TempleShift {
  id: string;
  eventId: string;
  title: string;
  startTime: string;
  endTime: string;
  location: string;
}

export interface ServiceTeam {
  id: string;
  eventId: string;
  name: string;
  description: string;
}

export interface MenuItem {
  id: string;
  eventId: string;
  title: string;
  description: string;
}

export interface Alert {
  id: string;
  type?: "registration_created";
  stakeId?: string;
  eventId?: string;
  registrationId?: string | null;
  eventTitle?: string;
  participantName?: string;
  submittedByMode?: RegistrationSubmittedByMode;
  title: string;
  message: string;
  severity: "info" | "warning" | "critical" | "success";
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
  readBy?: string[];
}

export type PushPermissionState =
  | "default"
  | "denied"
  | "granted"
  | "unsupported";

export interface AdminPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    auth: string;
    p256dh: string;
  };
}

export interface AdminPushDevice {
  id: string;
  stakeId: string;
  userId: string;
  userName: string;
  role: "admin" | "super_admin";
  permission: PushPermissionState;
  subscription: AdminPushSubscription | null;
  userAgent: string;
  platform: string;
  isStandalone: boolean;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  lastDeliveredAt?: string | null;
  lastError?: string | null;
}

export type SupportEventKind =
  | "registration_submit_started"
  | "registration_submit_succeeded"
  | "registration_submit_failed"
  | "anonymous_recovery_started"
  | "anonymous_recovery_succeeded"
  | "anonymous_recovery_failed";

export type SupportEventSeverity = "info" | "warning" | "error";

export interface SupportEvent {
  id: string;
  stakeId: string;
  eventId: string | null;
  eventTitle: string;
  registrationId: string | null;
  kind: SupportEventKind;
  severity: SupportEventSeverity;
  route: string;
  actorUid: string;
  actorMode: "authenticated" | "anonymous";
  fullName: string;
  email: string;
  phone: string;
  message: string;
  errorCode: string;
  registrationStatus: RegistrationStatus | "";
  isStandalone: boolean;
  isOnline: boolean;
  createdAt: string;
}

export interface ParentAuthorizationConsents {
  isParentOrGuardian: boolean;
  authorizesParticipation: boolean;
  confirmsDataAccuracy: boolean;
  authorizesEmergencyContact: boolean;
  readPrivacyNotice: boolean;
}

export interface ParentAuthorizationLegalVersions {
  participation: string;
  privacy: string;
  photo: string;
}

export interface ParentAuthorizationState {
  status: ParentAuthorizationStatus;
  tokenId: string | null;
  parentFirstName: string;
  parentLastName: string;
  parentEmail: string;
  parentPhone: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  allergies: string;
  medications: string;
  medicalNotes: string;
  dietaryNotes: string;
  emailSentAt: string | null;
  emailLastError: string | null;
  emailRetryCount: number;
  emailProvider: "brevo" | "simulated" | null;
  brevoMessageId: string | null;
  authorizedAt: string | null;
  rejectedAt: string | null;
  expiresAt: string | null;
  /** Ultimo "Autorizza ora" dall'account genitore; null dopo ogni nuova mail. */
  selfTokenIssuedAt?: string | null;
  legalVersions: ParentAuthorizationLegalVersions | null;
  consents: ParentAuthorizationConsents | null;
  photoConsent: PhotoConsentDecision;
  socialPublicationConsent: PhotoConsentDecision;
  /** Versione del testo mostrato accanto alle due domande (assente nelle firme vecchie). */
  consentTextVersion?: string;
  /** Ultima volta che le due scelte sono state date o cambiate. */
  consentUpdatedAt?: string;
  /** Quando è partita la mail "Completa le scelte su foto e social". */
  consentCompletionRequestedAt?: string | null;
  signatureUrl: string | null;
  signaturePath: string | null;
  signatureSource?: "new" | "reused" | "legacy_typed";
  pdfUrl: string | null;
  pdfPath: string | null;
  conductPdfPath?: string | null;
  auditPdfPath?: string | null;
  signedCopyEmailSentAt?: string | null;
  signedCopyEmailMessageId?: string | null;
  signedCopyEmailLastError?: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ParentAuthorizationToken {
  id: string;
  tokenHash: string;
  stakeId: string;
  activityId: string;
  registrationId: string;
  parentEmail: string;
  participantName: string;
  activityTitle: string;
  activityStartDate: string;
  activityEndDate: string;
  status: ParentAuthorizationTokenStatus;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  invalidatedAt: string | null;
  createdByUserId: string | null;
  createdByMode: "admin" | "system" | "self";
}

export type ConsentAuditEvent =
  | "authorization_requested"
  | "email_sent"
  | "email_failed"
  | "email_resent"
  | "token_invalidated"
  | "token_issued_in_app"
  | "parent_opened_link"
  | "parent_authorized"
  | "parent_rejected"
  | "token_expired"
  | "consent_revoked"
  | "consent_updated"
  | "consent_completion_requested";

/**
 * Compito per gli admin dopo la revoca di un consenso:
 * `stakes/{stakeId}/activities/{activityId}/consentTasks/{id}`. Lo crea la
 * callable `parentConsentUpdate`; l'admin cambia solo `status`, `doneAt`,
 * `doneByUid` (rules).
 */
export type ConsentTaskKind = "photo_consent_revoked" | "social_consent_revoked";

export interface ConsentTask {
  id: string;
  stakeId: string;
  activityId: string;
  registrationId: string;
  participantName: string;
  kind: ConsentTaskKind;
  title: string;
  status: "todo" | "done";
  createdAt: string;
  doneAt: string | null;
  doneByUid: string | null;
}

export interface ConsentAuditLog {
  id: string;
  stakeId: string;
  activityId: string;
  registrationId: string;
  tokenId: string | null;
  event: ConsentAuditEvent;
  parentEmail: string | null;
  parentName: string | null;
  parentPhone: string | null;
  legalVersions: ParentAuthorizationLegalVersions | null;
  consents: ParentAuthorizationConsents | null;
  photoConsent: PhotoConsentDecision | null;
  socialPublicationConsent: PhotoConsentDecision | null;
  previousPhotoConsent?: PhotoConsentDecision | null;
  previousSocialPublicationConsent?: PhotoConsentDecision | null;
  consentTextVersion?: string | null;
  consentVia?: "signature" | "family" | "link" | null;
  signaturePath: string | null;
  pdfPath: string | null;
  auditPdfPath?: string | null;
  emailProvider: "brevo" | "simulated" | null;
  brevoMessageId: string | null;
  emailErrorCode: string | null;
  emailErrorMessage: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  actorUserId: string | null;
  createdAt: string;
}

// Notte dei Record (docs/NOTTE_DEI_RECORD.md). Record e tentativi li scrive
// solo la callable: il client li legge. Gli elenchi di valori stanno anche in
// functions/lib/recordNight.js e in src/utils/recordNight.ts.
export type RecordNightCategory =
  | "resistenza"
  | "velocita"
  | "precisione"
  | "equilibrio"
  | "mente"
  | "fantasia";

export type RecordNightMeasure =
  | "count_in_time"
  | "count_streak"
  | "longest_time"
  | "fastest_time"
  | "distance"
  | "other";

// `hidden` = tolto dall'admin. Agli altri si mostra solo `open` con iscritti.
export type RecordNightRecordStatus = "open" | "hidden";
export type RecordNightEntryKind = "proposal" | "challenge";
export type RecordNightEntryStatus = "pending" | "approved" | "rejected" | "withdrawn";

export interface RecordNightRecord {
  // Staff-confirmed result. Absent on records that were not played.
  result?: { winnerName: string; value: number } | null;
  id: string;
  title: string;
  category: RecordNightCategory;
  measure: RecordNightMeasure;
  // Solo per `count_in_time` (10-60 secondi), altrimenti null.
  durationSeconds: number | null;
  notes: string;
  // Tentativi `approved`, mantenuto dal server nella stessa transazione.
  challengerCount: number;
  // "Idea dello staff": si vede a tutti anche a zero iscritti.
  featured: boolean;
  status: RecordNightRecordStatus;
  // Tentativo la cui approvazione ha creato il record (null se creato da un
  // admin con "Nuovo record"). Annullare quell'approvazione a record vuoto lo
  // nasconde.
  createdFromEntryId: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

// Chi ha ritirato un tentativo: il titolare, lo staff (anche nascondendo il
// record) o il sistema (iscrizione all'attività annullata o cancellata).
export type RecordNightWithdrawnBy = "self" | "staff" | "system";

export interface RecordNightEntry {
  id: string;
  // Iscrizione all'attività: `user_<uid>` o `child_...`, mai `guest_`.
  registrationId: string;
  // Account che gestisce il tentativo: la persona stessa (`user_`) o il genitore
  // (`child_`). Lo vede e lo modifica solo lui, oltre allo staff.
  ownerUid: string | null;
  participantName: string;
  kind: RecordNightEntryKind;
  // Solo `proposal`: parole del ragazzo, mai modificate dopo l'approvazione.
  proposedText: string | null;
  proposedMeasure: RecordNightMeasure | null;
  proposedDurationSeconds: number | null;
  proposedNeeds: string;
  // Null finché la proposta è in attesa o rifiutata.
  recordId: string | null;
  status: RecordNightEntryStatus;
  // Per "Annulla" dopo il ritiro; null se il ritiro è d'ufficio o dello staff.
  statusBeforeWithdraw: "pending" | "approved" | null;
  withdrawnBy: RecordNightWithdrawnBy | null;
  // Ritirato perché lo staff ha nascosto il record: tornerà `approved` se il
  // record viene mostrato di nuovo e limite e unicità lo consentono.
  withdrawnWithRecordHide: boolean;
  rejectionReason: string;
  createdByAdmin: boolean;
  // Tentativo nato dal collegamento di una richiesta senza account: id della
  // richiesta e flag per l'etichetta "Da una richiesta senza account". Assenti
  // (o null/false) sugli altri tentativi.
  sourceRequestId?: string | null;
  fromGuestRequest?: boolean;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
}

// ---------------------------------------------------------------------------
// Richieste senza account (docs/NOTTE_DEI_RECORD_SENZA_ACCOUNT.md)
// ---------------------------------------------------------------------------
// Le richieste stanno in `recordRequests`, chiusa ai client: passano solo dalle
// callable `recordNightGuest` (telefono) e `recordNightAdmin` (staff).

export type RecordNightRequestKind = "proposal" | "challenge";

// Stato della richiesta vista dallo staff.
export type RecordNightRequestStatus = "open" | "linked" | "rejected" | "withdrawn";

// Stato mostrato a chi l'ha inviata (`mine`), derivato dalla richiesta e dal
// tentativo collegato. Mai dati dell'iscrizione.
export type RecordNightGuestState =
  | "received"
  | "withdrawn"
  | "not_linked"
  | "pending"
  | "approved"
  | "rejected"
  | "removed";

export interface RecordNightGuestUnit {
  id: string;
  name: string;
}

// Record dell'elenco pubblico: solo ciò che scrive lo staff. Mai conteggi,
// nomi o note.
export interface RecordNightPublicRecord {
  id: string;
  title: string;
  category: RecordNightCategory;
  measure: RecordNightMeasure;
  durationSeconds: number | null;
}

// Contesto pubblico (`context`, senza login).
export interface RecordNightGuestContext {
  // Modulo acceso e finestra aperta (a prescindere dall'interruttore).
  open: boolean;
  closeAt: string | null;
  // Modulo acceso, finestra aperta e interruttore "Richieste senza account" acceso.
  intakeOpen: boolean;
  units: RecordNightGuestUnit[];
  // Vuoto finché l'interruttore è spento.
  records: RecordNightPublicRecord[];
}

// Una richiesta vista da chi l'ha inviata (`mine`).
export interface RecordNightGuestRequest {
  requestId: string;
  kind: RecordNightRequestKind;
  firstName: string;
  lastName: string;
  unitName: string;
  // Solo proposta.
  text: string | null;
  measure: RecordNightMeasure | null;
  durationSeconds: number | null;
  needs: string;
  // Solo sfida. Il titolo è null quando non è più pubblico (record nascosto o
  // senza sfidanti, interruttore spento): la pagina non ne inventa uno.
  recordId: string | null;
  recordTitle: string | null;
  state: RecordNightGuestState;
  // Solo `rejected` ("Non accettata"): il motivo scritto per il ragazzo.
  reason: string;
  createdAt: string;
  // Ritiro e ripristino da questo telefono, con finestra aperta.
  canWithdraw: boolean;
  canRestore: boolean;
}

export interface RecordNightGuestMine {
  open: boolean;
  closeAt: string | null;
  requests: RecordNightGuestRequest[];
}

export type RecordNightRegistrationType = "user" | "child" | "manual";

// Abbinamento proposto dal server allo staff: un indizio calcolato dal nome, non
// una prova (`linkRequest` rilegge tutto).
export interface RecordNightRequestSuggestion {
  registrationId: string;
  name: string;
  unitName: string;
  type: RecordNightRegistrationType;
  activeEntries: number;
  alreadyOnRecord: boolean;
}

// Una richiesta vista dallo staff (`listRequests` e risultati delle azioni).
export interface RecordNightStaffRequest {
  id: string;
  status: RecordNightRequestStatus;
  kind: RecordNightRequestKind;
  firstName: string;
  lastName: string;
  unitId: string;
  unitName: string;
  personKey: string;
  proposedText: string | null;
  proposedMeasure: RecordNightMeasure | null;
  proposedDurationSeconds: number | null;
  proposedNeeds: string;
  recordId: string | null;
  // Solo sfida, solo in `listRequests`.
  recordTitle: string | null;
  recordStatus: RecordNightRecordStatus | null;
  // Nota interna: non passa mai al telefono.
  staffNote: string;
  linkedRegistrationId: string | null;
  linkedEntryId: string | null;
  linkedBy: string | null;
  linkedAt: string | null;
  // Solo `linked` in `listRequests`: stato del tentativo collegato e chi l'ha
  // ritirato (se ritirato). Assenti o null sulle altre richieste, e null se il
  // tentativo non esiste più.
  entryStatus?: RecordNightEntryStatus | null;
  withdrawnBy?: RecordNightWithdrawnBy | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // Solo `open` in `listRequests` (negli esiti delle azioni sono vuoti): id delle
  // altre richieste con lo stesso nome e unità, e fino a 3 abbinamenti.
  duplicates: string[];
  suggestions: RecordNightRequestSuggestion[];
}
