import type { User } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

import { db } from "@/services/firebase/app";
import { getDocCacheFirst, getDocsCacheFirst } from "@/services/firestore/cacheFirst";
import { organizationService } from "@/services/firestore/organizationService";
import { stakesService } from "@/services/firestore/stakesService";
import type { GenderRoleCategory, UserProfile, UserRole } from "@/types";
import { getGenderRoleCategory, getYouthGroupLabel } from "@/utils/profile";
import { getStoredPublicStakeId } from "@/utils/stakeSelection";

function nowIso() {
  return new Date().toISOString();
}

function sanitizeRole(value: unknown): UserRole {
  if (
    value === "admin" ||
    value === "super_admin" ||
    value === "unit_leader" ||
    value === "parent"
  ) {
    return value;
  }

  return "participant";
}

function buildDisplayName(user: User) {
  return user.displayName?.trim() || user.email?.split("@")[0] || "";
}

function splitFullName(value: string) {
  const trimmed = value.trim();

  if (!trimmed) {
    return { firstName: "", lastName: "" };
  }

  const parts = trimmed.split(/\s+/);

  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

function mapUserProfile(uid: string, data: Record<string, unknown>): UserProfile {
  const fullName =
    typeof data.fullName === "string" && data.fullName.trim() ? data.fullName.trim() : "";
  const names = splitFullName(fullName);
  const genderRoleCategory = getGenderRoleCategory(
    typeof data.genderRoleCategory === "string"
      ? data.genderRoleCategory
      : typeof data.youthGroup === "string"
        ? data.youthGroup
        : "",
  );

  return {
    id: uid,
    firstName:
      typeof data.firstName === "string" && data.firstName.trim()
        ? data.firstName.trim()
        : names.firstName,
    lastName:
      typeof data.lastName === "string" && data.lastName.trim()
        ? data.lastName.trim()
        : names.lastName,
    fullName,
    email: typeof data.email === "string" ? data.email : null,
    phone: typeof data.phone === "string" ? data.phone : "",
    role: sanitizeRole(data.role),
    city: typeof data.city === "string" ? data.city : "",
    birthDate: typeof data.birthDate === "string" ? data.birthDate : "",
    genderRoleCategory,
    youthGroup: getYouthGroupLabel(genderRoleCategory),
    unitId: typeof data.unitId === "string" ? data.unitId : "",
    unitName: typeof data.unitName === "string" ? data.unitName : "",
    stakeId: typeof data.stakeId === "string" ? data.stakeId : "",
    stakeSlug: typeof data.stakeSlug === "string" ? data.stakeSlug : "",
    stakeName: typeof data.stakeName === "string" ? data.stakeName : "",
    mustChangePassword: Boolean(data.mustChangePassword),
    createdAt: typeof data.createdAt === "string" ? data.createdAt : nowIso(),
    updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : nowIso(),
    lastLoginAt: typeof data.lastLoginAt === "string" ? data.lastLoginAt : nowIso(),
  };
}

async function getPreferredStake() {
  const storedStakeId = getStoredPublicStakeId();

  if (storedStakeId) {
    const storedStake = await stakesService.getStakeById(storedStakeId);

    if (storedStake) {
      return storedStake;
    }
  }

  return stakesService.getDefaultStake();
}

export const usersService = {
  async ensureProfileForUser(user: User): Promise<UserProfile> {
    if (user.isAnonymous) {
      const storedStakeId = getStoredPublicStakeId();

      return {
        id: user.uid,
        firstName: "",
        lastName: "",
        fullName: "",
        email: null,
        phone: "",
        role: "participant",
        city: "",
        birthDate: "",
        genderRoleCategory: "",
        youthGroup: "",
        unitId: "",
        unitName: "",
        stakeId: storedStakeId || stakesService.defaultStakeId,
        stakeSlug: "",
        stakeName: "",
        mustChangePassword: false,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        lastLoginAt: nowIso(),
      };
    }

    const reference = doc(db, "users", user.uid);
    const snapshot = await getDoc(reference);
    const lastLoginAt = nowIso();

    if (!snapshot.exists()) {
      const preferredStake = await getPreferredStake();
      const displayName = buildDisplayName(user);
      const names = splitFullName(displayName);
      const payload = {
        firstName: names.firstName,
        lastName: names.lastName,
        fullName: displayName,
        email: user.email,
        phone: "",
        role: "participant" as const,
        city: "",
        birthDate: "",
        genderRoleCategory: "",
        unitId: "",
        unitName: "",
        stakeId: preferredStake?.id || "",
        stakeSlug: preferredStake?.slug || "",
        stakeName: preferredStake?.name || "",
        mustChangePassword: false,
        createdAt: lastLoginAt,
        updatedAt: lastLoginAt,
        lastLoginAt,
      };

      // Race con propagazione token Auth dopo signup: a volte il primo
      // setDoc parte prima che le rules vedano request.auth.uid e ritorna
      // permission-denied. Forzo refresh token + retry una volta.
      try {
        await setDoc(reference, payload);
      } catch (firstError) {
        const code =
          firstError && typeof firstError === "object" && "code" in firstError
            ? (firstError as { code?: string }).code
            : null;
        if (code === "permission-denied") {
          try {
            await user.getIdToken(true);
          } catch (tokenError) {
            // Non blocco sul refresh: ritento comunque.
            void tokenError;
          }
          await new Promise((resolve) => setTimeout(resolve, 600));
          try {
            await setDoc(reference, payload);
          } catch (retryError) {
            const retryCode =
              retryError && typeof retryError === "object" && "code" in retryError
                ? (retryError as { code?: string }).code
                : null;
            if (retryCode === "permission-denied") {
              await new Promise((resolve) => setTimeout(resolve, 800));
              const recoveredSnapshot = await getDoc(reference);
              if (recoveredSnapshot.exists()) {
                return mapUserProfile(user.uid, recoveredSnapshot.data());
              }
            }
            throw retryError;
          }
        } else {
          throw firstError;
        }
      }
      return mapUserProfile(user.uid, payload);
    }

    const storedData = snapshot.data();
    const profile = mapUserProfile(user.uid, storedData);
    const fullName = profile.fullName || buildDisplayName(user);
    const names = splitFullName(fullName);

    // Ruolo e cambio password si scrivono solo se mancano (documenti vecchi):
    // riscriverli con il valore letto qui cancellava un cambio appena fatto
    // da un'altra scrittura. All'accesso partono due letture (l'accesso e
    // l'osservatore della sessione) e la seconda rimetteva `participant` sopra
    // il `parent` scelto con "Iscrivo mio figlio" (2026-10-19).
    await setDoc(
      reference,
      {
        firstName: profile.firstName || names.firstName,
        lastName: profile.lastName || names.lastName,
        fullName,
        email: user.email ?? profile.email,
        phone: profile.phone,
        ...(typeof storedData.role === "string" ? {} : { role: profile.role }),
        city: profile.city,
        birthDate: profile.birthDate,
        genderRoleCategory: profile.genderRoleCategory,
        unitId: profile.unitId,
        unitName: profile.unitName,
        stakeId: profile.stakeId,
        stakeSlug: profile.stakeSlug,
        stakeName: profile.stakeName,
        ...(typeof storedData.mustChangePassword === "boolean"
          ? {}
          : { mustChangePassword: profile.mustChangePassword }),
        createdAt: profile.createdAt,
        updatedAt: lastLoginAt,
        lastLoginAt,
      },
      { merge: true },
    );

    return {
      ...profile,
      firstName: profile.firstName || names.firstName,
      lastName: profile.lastName || names.lastName,
      fullName,
      email: user.email ?? profile.email,
      city: profile.city,
      updatedAt: lastLoginAt,
      lastLoginAt,
    };
  },

  async getProfile(uid: string) {
    // Cache-first: dopo una mutazione il documento locale riflette già la
    // scrittura, quindi i `return this.getProfile()` post-update restano corretti.
    const snapshot = await getDocCacheFirst(doc(db, "users", uid));

    if (!snapshot.exists()) {
      return null;
    }

    return mapUserProfile(snapshot.id, snapshot.data());
  },

  observeProfile(uid: string, callback: (profile: UserProfile | null) => void) {
    return onSnapshot(
      doc(db, "users", uid),
      (snapshot) => {
        callback(snapshot.exists() ? mapUserProfile(snapshot.id, snapshot.data()) : null);
      },
      () => {
        // Listener interrotto (logout / rete): ignoro, la sessione corrente resta valida.
      },
    );
  },

  async listStakeUsers(stakeId: string) {
    if (!stakeId) {
      return [];
    }

    const snapshot = await getDocsCacheFirst(
      query(collection(db, "users"), where("stakeId", "==", stakeId)),
    );

    return snapshot.docs
      .map((item) => mapUserProfile(item.id, item.data()))
      .sort((left, right) => left.fullName.localeCompare(right.fullName, "it-IT"));
  },

  // Query vincolata per unità: le rules autorizzano i dirigenti di unità solo
  // su list filtrate con where('unitId' ==), non sull'intero palo.
  async listUnitYouth(stakeId: string, unitId: string) {
    if (!stakeId || !unitId) {
      return [];
    }

    const snapshot = await getDocsCacheFirst(
      query(
        collection(db, "users"),
        where("stakeId", "==", stakeId),
        where("unitId", "==", unitId),
      ),
    );

    return snapshot.docs
      .map((item) => mapUserProfile(item.id, item.data()))
      .filter(
        (u) => u.genderRoleCategory === "giovane_uomo" || u.genderRoleCategory === "giovane_donna",
      )
      .sort((left, right) => left.fullName.localeCompare(right.fullName, "it-IT"));
  },

  async assignAdminRole(stakeId: string, uid: string) {
    const reference = doc(db, "users", uid);
    const snapshot = await getDoc(reference);

    if (!snapshot.exists()) {
      throw new Error("Utente non trovato.");
    }

    const profile = mapUserProfile(snapshot.id, snapshot.data());

    if (profile.stakeId !== stakeId) {
      throw new Error("Puoi assegnare admin solo agli utenti del tuo palo.");
    }

    if (profile.role === "super_admin") {
      throw new Error("Il ruolo super admin non può essere modificato da questa schermata.");
    }

    if (profile.role === "admin") {
      return profile;
    }

    await updateDoc(reference, {
      role: "admin",
      updatedAt: nowIso(),
    });

    return this.getProfile(uid);
  },

  async syncProfileFromRegistration(
    uid: string,
    input: {
      fullName: string;
      email: string;
      phone?: string;
      stakeId: string;
      unitName?: string;
      unitId?: string;
      birthDate?: string;
      genderRoleCategory?: GenderRoleCategory | "";
      // Il comune scritto nel modulo (Paolo, 2026-12-05): finisce nel
      // profilo, così la prossima attività lo propone già compilato.
      city?: string;
    },
  ) {
    const reference = doc(db, "users", uid);
    const snapshot = await getDoc(reference);

    if (!snapshot.exists()) {
      return;
    }

    const currentProfile = mapUserProfile(snapshot.id, snapshot.data());

    let resolvedUnit = null;
    if (input.unitName?.trim()) {
      resolvedUnit = await organizationService.assertManagedUnit(input.stakeId, input.unitName);
    }

    const names = splitFullName(input.fullName);
    const stake = await stakesService.getStakeById(input.stakeId);

    await updateDoc(reference, {
      firstName: names.firstName,
      lastName: names.lastName,
      fullName: input.fullName.trim(),
      email: input.email.trim(),
      phone:
        typeof input.phone === "string" && input.phone.trim()
          ? input.phone.trim()
          : currentProfile.phone,
      city:
        typeof input.city === "string" && input.city.trim()
          ? input.city.trim()
          : currentProfile.city,
      birthDate: input.birthDate ?? "",
      genderRoleCategory: input.genderRoleCategory ?? "",
      unitId: input.unitId ?? resolvedUnit?.id ?? currentProfile.unitId ?? "",
      unitName: resolvedUnit?.name ?? input.unitName ?? "",
      stakeId: input.stakeId,
      stakeSlug: stake?.slug ?? "",
      updatedAt: nowIso(),
      lastLoginAt: nowIso(),
    });
  },

  async updateProfile(
    uid: string,
    input: {
      firstName: string;
      lastName: string;
      stakeId: string;
      unitName: string;
      birthDate: string;
      genderRoleCategory: GenderRoleCategory;
      // Account nuovo nato da genitore che partecipa lui ("Hai meno di 18
      // anni? Sei tu a partecipare"): il ruolo cambia nella stessa scrittura.
      role?: "participant";
    },
  ) {
    const reference = doc(db, "users", uid);
    const snapshot = await getDoc(reference);

    if (!snapshot.exists()) {
      throw new Error("Profilo utente non trovato.");
    }

    const currentProfile = mapUserProfile(snapshot.id, snapshot.data());
    const normalizedUnitName = input.unitName.trim();
    let matchedUnit = null;

    if (normalizedUnitName) {
      try {
        matchedUnit = await organizationService.assertManagedUnit(
          input.stakeId,
          normalizedUnitName,
        );
      } catch (error) {
        if (currentProfile.role !== "admin" && currentProfile.role !== "super_admin") {
          throw error;
        }
      }
    }

    const stake = await stakesService.getStakeById(input.stakeId);
    const fullName = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();

    await updateDoc(reference, {
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      fullName,
      unitId: matchedUnit?.id ?? currentProfile.unitId,
      unitName: normalizedUnitName,
      birthDate: input.birthDate,
      genderRoleCategory: input.genderRoleCategory,
      stakeId: input.stakeId,
      stakeSlug: stake?.slug ?? "",
      ...(input.role && currentProfile.role === "parent" ? { role: input.role } : {}),
      updatedAt: nowIso(),
      lastLoginAt: nowIso(),
    });

    return this.getProfile(uid);
  },

  async updateParentProfile(
    uid: string,
    input: {
      firstName: string;
      lastName: string;
      stakeId: string;
      unitName: string;
      city: string;
    },
  ) {
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const city = input.city.trim();
    const unitName = input.unitName.trim();

    if (!firstName || !lastName) {
      throw new Error("Inserisci nome e cognome.");
    }

    if (!unitName) {
      throw new Error("Seleziona il tuo rione o ramo.");
    }

    if (!city) {
      throw new Error("Indica il comune di riferimento.");
    }

    const reference = doc(db, "users", uid);
    const snapshot = await getDoc(reference);

    if (!snapshot.exists()) {
      throw new Error("Profilo utente non trovato.");
    }

    const matchedUnit = await organizationService.assertManagedUnit(input.stakeId, unitName);
    const stake = await stakesService.getStakeById(input.stakeId);
    const fullName = `${firstName} ${lastName}`.trim();

    await updateDoc(reference, {
      firstName,
      lastName,
      fullName,
      role: "parent",
      city,
      unitId: matchedUnit?.id ?? "",
      unitName: matchedUnit?.name ?? unitName,
      stakeId: input.stakeId,
      stakeSlug: stake?.slug ?? "",
      stakeName: stake?.name ?? "",
      birthDate: "",
      genderRoleCategory: "",
      updatedAt: nowIso(),
      lastLoginAt: nowIso(),
    });

    return this.getProfile(uid);
  },

  async completeMustChangePassword(uid: string) {
    await updateDoc(doc(db, "users", uid), {
      mustChangePassword: false,
      updatedAt: nowIso(),
    });
  },

  // Scambio self-service participant <-> parent: le rules consentono solo
  // questa coppia di ruoli, gli altri restano gestiti dagli admin.
  async setOwnAccountType(uid: string, role: "participant" | "parent") {
    await updateDoc(doc(db, "users", uid), {
      role,
      updatedAt: nowIso(),
    });

    return this.getProfile(uid);
  },

  async updateBasicProfile(uid: string, input: { firstName: string; lastName: string }) {
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();

    if (!firstName) {
      throw new Error("Il nome è obbligatorio.");
    }

    await updateDoc(doc(db, "users", uid), {
      firstName,
      lastName,
      fullName: `${firstName} ${lastName}`.trim(),
      updatedAt: nowIso(),
    });

    return this.getProfile(uid);
  },
};
