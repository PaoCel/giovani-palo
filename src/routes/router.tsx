import { Suspense, lazy, type ComponentType, type ReactNode } from "react";
import { createBrowserRouter, Navigate, useParams } from "react-router-dom";
import { getSurveyHref } from "@/utils/surveyLinks";

import { AppLoader } from "@/components/AppLoader";
import { RouteErrorPanel } from "@/components/RouteErrorPanel";
import { AdminLayout } from "@/layouts/AdminLayout";
import { FamilyLayout } from "@/layouts/FamilyLayout";
import { PublicSiteLayout } from "@/components/publicSite/PublicSiteLayout";
import { PublicLayout } from "@/layouts/PublicLayout";
import { UnitLeaderLayout } from "@/layouts/UnitLeaderLayout";
import { UserLayout } from "@/layouts/UserLayout";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { ActivitiesPage } from "@/pages/public/ActivitiesPage";
import { ActivityDetailPage } from "@/pages/public/ActivityDetailPage";
import { HomePage } from "@/pages/public/HomePage";
import { LoginPage } from "@/pages/auth/LoginPage";
import { AdminRoute, CampRoute, FamilyRoute, ProtectedRoute, UnitLeaderRoute } from "@/routes/guards";

// Le pagine pubbliche "calde" (home, lista attività, dettaglio, login)
// restano nel bundle principale per il primo paint istantaneo. Tutto il
// resto — aree autenticate e flussi secondari — viene caricato on demand.
function lazyPage(
  loader: () => Promise<Record<string, unknown>>,
  name: string,
): ReactNode {
  const Component = lazy(async () => {
    const module = await loader();
    return { default: module[name] as ComponentType };
  });

  return (
    <Suspense fallback={<AppLoader />}>
      <Component />
    </Suspense>
  );
}

function LegacyActivityGalleryRedirect() {
  const { eventId = "" } = useParams();
  return <Navigate replace to={`/activities/${eventId}/foto`} />;
}

function LegacySurveyRedirect() {
  const { eventId = "" } = useParams();
  return <Navigate replace to={getSurveyHref(eventId)} />;
}

export const router = createBrowserRouter([
  {
    path: "/sondaggio/:surveySlug",
    element: lazyPage(() => import("@/pages/public/SurveyPage"), "SurveyPage"),
    errorElement: <RouteErrorPanel />,
  },
  // Certificato della Notte dei Record da stampare: senza shell, così in
  // stampa esce solo il foglio.
  {
    path: "/modulo-record",
    element: lazyPage(
      () => import("@/pages/public/RecordCertificatePage"),
      "RecordCertificatePage",
    ),
    errorElement: <RouteErrorPanel />,
  },
  // Pagina genitore standalone, senza shell pubblico (no nav, no header app).
  // Aperta da magic link Brevo: il genitore non deve essere distratto dal sito.
  {
    path: "/parent-confirm/:token",
    element: lazyPage(() => import("@/pages/public/ParentConfirmPage"), "ParentConfirmPage"),
    errorElement: <RouteErrorPanel />,
  },
  // Scelte su foto e social dal link della mail con la copia firmata (nessuna firma).
  {
    path: "/parent-consent/:token",
    element: lazyPage(() => import("@/pages/public/ParentConsentPage"), "ParentConsentPage"),
    errorElement: <RouteErrorPanel />,
  },
  {
    element: <PublicSiteLayout />,
    errorElement: <RouteErrorPanel />,
    children: [
      { path: "/", element: <HomePage /> },
      { path: "/activities", element: <ActivitiesPage /> },
      { path: "/login", element: <LoginPage /> },
    ],
  },
  {
    element: <PublicLayout />,
    errorElement: <RouteErrorPanel />,
    children: [
      { path: "/activities/:eventId", element: <ActivityDetailPage /> },
      {
        path: "/activities/:eventId/register",
        element: lazyPage(
          () => import("@/pages/public/ActivityRegisterPage"),
          "ActivityRegisterPage",
        ),
      },
      // Notte dei Record: pagina pubblica (gli stati di accesso li gestisce la
      // pagina) e indirizzo corto da condividere su WhatsApp.
      {
        path: "/activities/:eventId/record",
        element: lazyPage(() => import("@/pages/public/RecordNightPage"), "RecordNightPage"),
      },
      // Gestione delle proposte per chi organizza la serata (admin, dirigenti,
      // accompagnatori): l'accesso lo decide la pagina con il server.
      {
        path: "/activities/:eventId/record/gestisci",
        element: lazyPage(
          () => import("@/pages/public/RecordNightManagePage"),
          "RecordNightManagePage",
        ),
      },
      {
        path: "/record",
        element: lazyPage(
          () => import("@/pages/public/RecordNightShortcutPage"),
          "RecordNightShortcutPage",
        ),
      },
      {
        path: "/privacy",
        element: lazyPage(() => import("@/pages/public/PrivacyPage"), "PrivacyPage"),
      },
      {
        path: "/privacy/photos",
        element: lazyPage(() => import("@/pages/public/PhotoConsentPage"), "PhotoConsentPage"),
      },
      {
        path: "/password-reset",
        element: lazyPage(() => import("@/pages/auth/PasswordResetPage"), "PasswordResetPage"),
      },
      { path: "/sondaggi", element: <Navigate replace to="/me/sondaggi" /> },
      { path: "/sondaggi/:eventId", element: <LegacySurveyRedirect /> },
      { path: "/galleria", element: <Navigate replace to="/me" /> },
      { path: "/galleria/:galleryId", element: <Navigate replace to="/me" /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
  {
    element: <ProtectedRoute />,
    errorElement: <RouteErrorPanel />,
    children: [
      {
        path: "/me",
        element: <UserLayout />,
        children: [
          {
            index: true,
            element: lazyPage(() => import("@/pages/me/MeDashboardPage"), "MeDashboardPage"),
          },
          {
            path: "calendar",
            element: lazyPage(() => import("@/pages/me/MyCalendarPage"), "MyCalendarPage"),
          },
          {
            path: "activities",
            element: lazyPage(() => import("@/pages/me/MyActivitiesPage"), "MyActivitiesPage"),
          },
          {
            path: "activities/:eventId",
            element: lazyPage(
              () => import("@/pages/me/MyActivityDetailPage"),
              "MyActivityDetailPage",
            ),
          },
          {
            path: "activities/:eventId/edit",
            element: lazyPage(
              () => import("@/pages/me/MyActivityEditPage"),
              "MyActivityEditPage",
            ),
          },
          // Vecchio indirizzo della galleria in sola lettura: ora è la galleria
          // condivisa dell'attività, uguale per tutti i ruoli.
          { path: "galleria/per-attivita/:eventId", element: <LegacyActivityGalleryRedirect /> },
          {
            path: "sondaggi",
            element: lazyPage(() => import("@/pages/me/SurveyHubPage"), "SurveyHubPage"),
          },
          {
            path: "sondaggi/:eventId",
            element: lazyPage(() => import("@/pages/me/SurveyAnswerPage"), "SurveyAnswerPage"),
          },
          {
            path: "profile",
            element: lazyPage(() => import("@/pages/me/MyProfilePage"), "MyProfilePage"),
          },
        ],
      },
    ],
  },
  {
    // Area campeggio condivisa: raggiungibile da tutti i ruoli autenticati.
    element: <CampRoute />,
    errorElement: <RouteErrorPanel />,
    children: [
      {
        path: "/campeggio",
        element: lazyPage(() => import("@/pages/camp/CampIndexPage"), "CampIndexPage"),
      },
      {
        path: "/campeggio/:eventId",
        element: lazyPage(() => import("@/pages/camp/CampHubPage"), "CampHubPage"),
      },
      // Foto e video dell'attività: per tutti i ruoli con un account (le rules
      // limitano ai membri del palo). docs/GALLERIA_ATTIVITA.md
      {
        path: "/activities/:eventId/foto",
        element: lazyPage(
          () => import("@/pages/activity/ActivityMediaPage"),
          "ActivityMediaPage",
        ),
      },
      // Playlist Spotify di un momento del programma: ragazzo e genitore.
      // docs/PLAYLIST_SPOTIFY.md
      {
        path: "/activities/:eventId/playlist/:momentId",
        element: lazyPage(() => import("@/pages/activity/PlaylistPage"), "PlaylistPage"),
      },
    ],
  },
  {
    element: <FamilyRoute />,
    errorElement: <RouteErrorPanel />,
    children: [
      {
        path: "/family",
        element: <FamilyLayout />,
        children: [
          {
            index: true,
            element: lazyPage(
              () => import("@/pages/family/FamilyDashboardPage"),
              "FamilyDashboardPage",
            ),
          },
          { path: "activities", element: <Navigate replace to="/activities" /> },
          {
            path: "profile",
            element: lazyPage(
              () => import("@/pages/family/FamilyProfilePage"),
              "FamilyProfilePage",
            ),
          },
        ],
      },
    ],
  },
  {
    element: <UnitLeaderRoute />,
    errorElement: <RouteErrorPanel />,
    children: [
      {
        path: "/unit",
        element: <UnitLeaderLayout />,
        children: [
          {
            index: true,
            element: lazyPage(
              () => import("@/pages/unit/UnitDashboardPage"),
              "UnitDashboardPage",
            ),
          },
          {
            path: "activities/:eventId",
            element: lazyPage(() => import("@/pages/unit/UnitActivityPage"), "UnitActivityPage"),
          },
          {
            path: "persone",
            element: lazyPage(() => import("@/pages/unit/UnitPeoplePage"), "UnitPeoplePage"),
          },
        ],
      },
    ],
  },
  {
    element: <AdminRoute />,
    errorElement: <RouteErrorPanel />,
    children: [
      {
        path: "/admin",
        element: <AdminLayout />,
        children: [
          {
            index: true,
            element: lazyPage(
              () => import("@/pages/admin/AdminDashboardPage"),
              "AdminDashboardPage",
            ),
          },
          // Ritorno dall'autorizzazione di Spotify (docs/PLAYLIST_SPOTIFY.md).
          {
            path: "spotify",
            element: lazyPage(
              () => import("@/pages/admin/AdminSpotifyReturnPage"),
              "AdminSpotifyReturnPage",
            ),
          },
          {
            path: "calendar",
            element: lazyPage(
              () => import("@/pages/admin/AdminCalendarPage"),
              "AdminCalendarPage",
            ),
          },
          {
            path: "events",
            element: lazyPage(() => import("@/pages/admin/AdminEventsPage"), "AdminEventsPage"),
          },
          {
            path: "events/new",
            element: lazyPage(() => import("@/pages/admin/AdminEventsPage"), "AdminEventsPage"),
          },
          ...[
            "events/:eventId",
            "events/:eventId/form-builder",
            "events/:eventId/committees",
            "events/:eventId/comitati",
            "events/:eventId/registrations",
            "events/:eventId/consents",
            "events/:eventId/rooms",
            "events/:eventId/questions",
            "events/:eventId/stats",
            "events/:eventId/surveys",
            "events/:eventId/sondaggi",
            "events/:eventId/gallery",
            "events/:eventId/galleria",
          ].map((path) => ({
            path,
            element: lazyPage(
              () => import("@/pages/admin/AdminEventDetailPage"),
              "AdminEventDetailPage",
            ),
          })),
          {
            path: "registrations",
            element: lazyPage(() => import("@/pages/admin/AdminStatsPage"), "AdminStatsPage"),
          },
          {
            path: "stats",
            element: lazyPage(() => import("@/pages/admin/AdminStatsPage"), "AdminStatsPage"),
          },
          {
            path: "feed",
            element: lazyPage(() => import("@/pages/admin/AdminFeedPage"), "AdminFeedPage"),
          },
          {
            path: "galleries",
            element: lazyPage(
              () => import("@/pages/admin/AdminGalleriesPage"),
              "AdminGalleriesPage",
            ),
          },
          {
            path: "galleries/:galleryId",
            element: lazyPage(
              () => import("@/pages/admin/AdminGalleryDetailPage"),
              "AdminGalleryDetailPage",
            ),
          },
          {
            path: "persone",
            element: lazyPage(() => import("@/pages/admin/AdminPeoplePage"), "AdminPeoplePage"),
          },
          {
            path: "settings",
            element: lazyPage(
              () => import("@/pages/admin/AdminSettingsPage"),
              "AdminSettingsPage",
            ),
          },
        ],
      },
    ],
  },
]);
