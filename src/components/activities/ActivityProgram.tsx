import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmSheet } from "@/components/ConfirmSheet";
import { useAuth } from "@/hooks/useAuth";
import { momentsService } from "@/services/firestore/momentsService";
import { fillCopy } from "@/copy/parole";
import { MOMENTI, PLAYLIST } from "@/copy/momenti";
import type {
  MomentParticipantRequest,
  MomentsContext,
  ParticipantMoment,
} from "@/types/moments";
import { getAdminActionError } from "@/utils/adminErrors";
import { formatDateTime } from "@/utils/formatters";
import { ProgramAgendaMark } from "./ProgramAgendaMark";
import { SpotifyAttribution } from "@/components/playlist/SpotifyMark";
import { PlaylistMark } from "@/components/playlist/PlaylistMark";
import "@/styles/activity-program.css";

const time = (value: string) =>
  new Intl.DateTimeFormat("it-IT", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
const day = (value: string) =>
  new Intl.DateTimeFormat("it-IT", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(value));

export function ActivityProgram({
  stakeId,
  activityId,
  expectMoments = false,
}: {
  stakeId: string;
  activityId: string;
  // L'attività ha momenti pubblicati (event.publishedMoments): mentre il
  // programma carica si mostra lo skeleton invece di niente.
  expectMoments?: boolean;
}) {
  const { session } = useAuth();
  if (!session || session.isAnonymous) return null;
  const context = `${session.firebaseUser.uid}|${session.profile.role}|${stakeId}|${activityId}`;
  return (
    <ProgramContent
      key={context}
      stakeId={stakeId}
      activityId={activityId}
      expectMoments={expectMoments}
    />
  );
}
function ProgramSkeleton() {
  return (
    <section
      className="surface-panel moments-panel"
      aria-label={MOMENTI.ilProgramma}
    >
      <div className="moments-header">
        <h2>{MOMENTI.ilProgramma}</h2>
        <ProgramAgendaMark />
      </div>
      <span className="sr-only" role="status">
        {MOMENTI.caricoProgramma}
      </span>
      <div className="moment-card moments-skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
    </section>
  );
}
function ProgramContent({
  stakeId,
  activityId,
  expectMoments,
}: {
  stakeId: string;
  activityId: string;
  expectMoments: boolean;
}) {
  const [data, setData] = useState<MomentsContext | null>(null);
  const [personId, setPersonId] = useState("");
  const personLabelId = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ParticipantMoment | null>(null);
  const [, tick] = useState(0);
  const mounted = useRef(true),
    generation = useRef(0),
    pending = useRef<Promise<void> | null>(null);
  const clock = useRef({ server: 0, monotonic: 0 });
  const retry = useRef<MomentParticipantRequest | null>(null);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const result = await momentsService.context(stakeId, activityId);
      if (!mounted.current || request !== generation.current) return;
      clock.current = {
        server: Date.parse(result.serverNow),
        monotonic: performance.now(),
      };
      setData(result);
      setPersonId((previous) =>
        result.people.some((person) => person.registrationId === previous)
          ? previous
          : result.people.length === 1
            ? result.people[0].registrationId
            : "",
      );
    } catch (loadError) {
      if (mounted.current && request === generation.current) {
        if (
          String((loadError as { code?: string }).code).includes(
            "permission-denied",
          )
        )
          setData(null);
        setError(getAdminActionError(loadError, MOMENTI.erroreCarica));
      }
      throw loadError;
    }
  }, [stakeId, activityId]);
  useEffect(() => {
    mounted.current = true;
    void refresh().catch((loadError) => {
      if (mounted.current)
        setError(getAdminActionError(loadError, MOMENTI.erroreCarica));
    });
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, [refresh]);
  useEffect(() => {
    let lastRefresh = 0;
    const focus = () => {
      if (
        document.visibilityState !== "visible" ||
        pending.current ||
        Date.now() - lastRefresh < 5000
      )
        return;
      lastRefresh = Date.now();
      void refresh().catch(() => {});
    };
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    const timer = window.setInterval(() => tick((value) => value + 1), 15_000);
    return () => {
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
      window.clearInterval(timer);
    };
  }, [refresh]);
  function act(moment: ParticipantMoment, action: "join" | "withdraw") {
    if (pending.current || !personId) return;
    setBusy(true);
    setError(null);
    const previousRetry = retry.current;
    const payload: MomentParticipantRequest =
      previousRetry &&
      previousRetry.action === action &&
      previousRetry.momentId === moment.id &&
      previousRetry.registrationId === personId
        ? previousRetry
        : {
            action,
            momentId: moment.id,
            registrationId: personId,
            expectedRevision:
              moment.entries.find((entry) => entry.registrationId === personId)
                ?.revision ?? null,
            requestId: crypto.randomUUID(),
          };
    retry.current = payload;
    const request = (async () => {
      try {
        await momentsService.participate(stakeId, activityId, payload);
        retry.current = null;
        if (mounted.current) {
          setConfirm(null);
          try {
            await refresh();
          } catch {
            if (mounted.current) setError(MOMENTI.salvatoDaRicaricare);
          }
        }
      } catch (actionError) {
        if (!mounted.current) return;
        const code = String((actionError as { code?: string }).code || "");
        if (!/deadline-exceeded|unavailable|internal|unknown/.test(code))
          retry.current = null;
        setError(
          code.includes("deadline-exceeded")
            ? MOMENTI.inCorso
            : getAdminActionError(actionError, MOMENTI.erroreAzione),
        );
        // A callable timeout is not a rollback; the stable entry ID makes a
        // repeated desired action safe after this authoritative reread.
        await refresh().catch(() => {});
      } finally {
        if (mounted.current) setBusy(false);
      }
    })();
    pending.current = request;
    void request.finally(() => {
      if (pending.current === request) pending.current = null;
    });
  }
  if (!data && !error) return expectMoments ? <ProgramSkeleton /> : null;
  if (data?.moments.length === 0 && !error) return null;
  const person = data?.people.find((item) => item.registrationId === personId);
  let previousDay = "";
  return (
    <section
      className="surface-panel moments-panel"
      aria-label={MOMENTI.ilProgramma}
    >
      <div className="moments-header">
        <h2>{MOMENTI.ilProgramma}</h2>
        <ProgramAgendaMark />
      </div>
      {error ? (
        <div className="notice notice--warning" role="alert">
          <p>{error}</p>
          <button
            className="button button--ghost"
            disabled={busy}
            onClick={() => {
              setError(null);
              void refresh().catch((loadError) => {
                if (mounted.current)
                  setError(
                    getAdminActionError(loadError, MOMENTI.erroreCarica),
                  );
              });
            }}
          >
            {MOMENTI.ricarica}
          </button>
        </div>
      ) : null}
      {data && data.people.length > 1 ? (
        <label className="field moments-person">
          <span className="field__label" id={personLabelId}>
            {MOMENTI.scegliPersona}
          </span>
          {/* The wrapping label would add the options to the accessible name. */}
          <select
            aria-labelledby={personLabelId}
            className="input"
            value={personId}
            disabled={busy}
            onChange={(event) => {
              setPersonId(event.target.value);
              setConfirm(null);
              setError(null);
            }}
          >
            <option value="" disabled>
              {MOMENTI.scegliPartecipante}
            </option>
            {data.people.map((item) => (
              <option key={item.registrationId} value={item.registrationId}>
                {item.displayName}
                {item.eligible ? "" : ` · ${MOMENTI.nonAttiva}`}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {data?.people.length === 1 ? (
        <p className="moments-notice">
          {MOMENTI.partecipante}: <strong>{person?.displayName}</strong>
        </p>
      ) : null}
      {data?.moments.map((moment) => {
        const entry = moment.entries.find(
          (item) => item.registrationId === personId,
        );
        // Un momento playlist ha molte proposte per persona: niente "entry".
        if (moment.type === "playlist") {
          // Momento nascosto o chiuso: resta solo la vista privata delle
          // proposte del ragazzo (per rivederle e ritirarle).
          if (
            !moment.playlistView ||
            (moment.restricted && moment.playlistView.mine.length === 0)
          )
            return null;
          const restricted = moment.restricted;
          const heading = day(moment.startsAt),
            showDay = heading !== previousDay;
          previousDay = heading;
          const nowMs =
            clock.current.server + performance.now() - clock.current.monotonic;
          const isOpen =
            !restricted &&
            moment.status === "published" &&
            moment.participation &&
            nowMs >= Date.parse(moment.participation.opensAt) &&
            nowMs < Date.parse(moment.participation.closesAt);
          const songs = moment.playlistView.songs.length;
          // Playlist che l'account ha già: il programma non chiama Spotify e non
          // conosce i brani messi col link, quindi niente conteggio qui.
          const countKnown = moment.playlistView.source !== "existing";
          return (
            <div key={moment.id} className="moments-day">
              {showDay ? <h3>{heading}</h3> : null}
              <article className="moment-card moment-card--signup moment-card--playlist">
                <div className="moment-card__title">
                  <PlaylistMark className="moments-mark moments-mark--card" />
                  <div className="moment-card__body">
                    <span className="moment-card__time">
                      {time(moment.startsAt)}
                    </span>
                    <h4>{moment.title}</h4>
                    <p className="moments-hint">
                      {restricted
                        ? PLAYLIST.cardChiusa
                        : (!countKnown
                            ? ""
                            : (songs === 0
                                ? PLAYLIST.cardNessunaCanzone
                                : songs === 1
                                  ? PLAYLIST.unaCanzone
                                  : fillCopy(PLAYLIST.nCanzoni, {
                                      n: String(songs),
                                    })) + " · ") +
                          (isOpen && moment.participation
                            ? fillCopy(PLAYLIST.cardAperta, {
                                data: formatDateTime(
                                  moment.participation.closesAt,
                                ),
                              })
                            : PLAYLIST.cardChiusa)}
                    </p>
                    {restricted ? null : (
                      <SpotifyAttribution tone="black" label={PLAYLIST.con} />
                    )}
                  </div>
                </div>
                {moment.description && !restricted ? (
                  <p>{moment.description}</p>
                ) : null}
                <Link
                  className="button button--primary"
                  to={`/activities/${activityId}/playlist/${moment.id}`}
                >
                  {isOpen ? PLAYLIST.aggiungi : PLAYLIST.apri}
                </Link>
              </article>
            </div>
          );
        }
        if (moment.restricted && !entry) return null;
        const heading = day(moment.startsAt),
          showDay = heading !== previousDay;
        previousDay = heading;
        const now =
          clock.current.server + performance.now() - clock.current.monotonic;
        const open =
          !moment.restricted &&
          moment.status === "published" &&
          moment.participation &&
          now >= Date.parse(moment.participation.opensAt) &&
          now < Date.parse(moment.participation.closesAt);
        const full =
          moment.capacity !== null && moment.taken >= moment.capacity;
        const changed =
          entry &&
          !moment.restricted &&
          entry.startsAtSnapshot !== moment.startsAt;
        return (
          <div key={moment.id} className="moments-day">
            {showDay ? <h3>{heading}</h3> : null}
            <article
              className={`moment-card${moment.type === "turni" ? " moment-card--signup" : ""}`}
            >
              {entry?.status === "approved" ? (
                <span className="moment-pill moment-pill--joined">
                  {MOMENTI.iscritto}
                </span>
              ) : entry?.status === "withdrawn" ? (
                <span className="moment-pill">
                  {entry.withdrawnReason === "participant"
                    ? MOMENTI.ritirato
                    : person?.eligible
                      ? MOMENTI.ripristinoDaVerificare
                      : MOMENTI.iscrizioneInattiva}
                </span>
              ) : null}
              <div className="moment-card__title">
                <span className="moment-card__time">
                  {time(moment.startsAt)}
                </span>
                <div className="moment-card__body">
                  <h4>{moment.title}</h4>
                  {moment.place ? (
                    <p className="moments-hint">{moment.place}</p>
                  ) : null}
                </div>
              </div>
              {changed ? (
                <p className="moments-hint">{MOMENTI.aggiornato}</p>
              ) : null}
              {moment.description ? <p>{moment.description}</p> : null}
              {moment.restricted ? (
                <p className="moments-hint">{MOMENTI.nonDisponibile}</p>
              ) : null}
              {moment.type === "turni" && !moment.restricted ? (
                <div className="moment-card__count">
                  <strong>
                    {full
                      ? MOMENTI.postiEsauriti
                      : (moment.capacity || 0) - moment.taken === 1
                        ? MOMENTI.unPosto
                        : fillCopy(MOMENTI.postiRimanenti, {
                            posti: String(
                              Math.max(
                                0,
                                (moment.capacity || 0) - moment.taken,
                              ),
                            ),
                          })}
                  </strong>
                  {moment.participation ? (
                    <span className="moments-hint">
                      {now < Date.parse(moment.participation.opensAt)
                        ? fillCopy(MOMENTI.apreIl, {
                            data: formatDateTime(moment.participation.opensAt),
                          })
                        : fillCopy(MOMENTI.chiudeIl, {
                            data: formatDateTime(moment.participation.closesAt),
                          })}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {moment.type === "turni" ? (
                entry?.status === "approved" ? (
                  <button
                    className="button button--secondary"
                    disabled={busy}
                    onClick={() => {
                      setConfirm(moment);
                      setError(null);
                    }}
                  >
                    {MOMENTI.rinuncia}
                  </button>
                ) : !moment.restricted ? (
                  <>
                    <button
                      className="button button--primary"
                      disabled={busy || !person?.eligible || !open || full}
                      onClick={() => act(moment, "join")}
                    >
                      {busy
                        ? MOMENTI.salvataggio
                        : full
                          ? MOMENTI.postiEsauriti
                          : !open
                            ? moment.participation &&
                              now < Date.parse(moment.participation.opensAt)
                              ? MOMENTI.iscrizioniFuture
                              : MOMENTI.iscrizioniChiuse
                            : entry
                              ? MOMENTI.riprendi
                              : MOMENTI.iscriviti}
                    </button>
                    {!person?.eligible ? (
                      <p className="moments-hint">
                        {person
                          ? MOMENTI.iscrizioneInattiva
                          : data.people.length > 1
                            ? MOMENTI.scegliPersona
                            : MOMENTI.iscrizioneNecessaria}
                      </p>
                    ) : null}
                  </>
                ) : null
              ) : null}
            </article>
          </div>
        );
      })}
      {confirm ? (
        <ConfirmSheet
          title={MOMENTI.rinunciaTitolo}
          body={MOMENTI.rinunciaCorpo}
          cancelLabel={MOMENTI.tieniPosto}
          confirmLabel={MOMENTI.rinuncia}
          busy={busy}
          error={error}
          onCancel={() => {
            if (!busy) {
              setConfirm(null);
              setError(null);
            }
          }}
          onConfirm={() => act(confirm, "withdraw")}
        />
      ) : null}
    </section>
  );
}
