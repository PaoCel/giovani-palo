import { useId } from "react";

import { ActivityScene } from "@/components/activities/ActivityScene";
import { Icon } from "@/components/ui";
import { ANNUNCIATA } from "@/copy/annunciata";
import { MOMENTI } from "@/copy/momenti";
import type { Event } from "@/types";
import { formatDateTime } from "@/utils/formatters";
import { getRegistrationCountdown } from "@/utils/publicEventState";

import "@/styles/registerFlow.css";

interface RegisterFlowSummaryProps {
  event: Event;
  eventDates: string;
  // Solo con le iscrizioni aperte: chiusura e conto alla rovescia.
  registrationsOpen: boolean;
}

// Colonna a destra dei passi dell'iscrizione, solo da 1024 px: l'attività
// resta in vista come nella card «Iscrizione» del dettaglio. Sotto i 1024 px
// non si vede (il telefono ha già la riga dell'attività nell'intestazione).
export function RegisterFlowSummary({ event, eventDates, registrationsOpen }: RegisterFlowSummaryProps) {
  const titleId = useId();
  const location = event.location.trim();
  const countdown = registrationsOpen ? getRegistrationCountdown(event.registrationClose) : null;

  return (
    <aside aria-labelledby={titleId} className="flow-summary">
      <div className="flow-summary__card">
        <div
          className="flow-summary__media"
          style={event.heroImageUrl ? { backgroundImage: `url(${event.heroImageUrl})` } : undefined}
        >
          {event.heroImageUrl ? null : <ActivityScene className="flow-summary__scene" />}
        </div>
        <div className="flow-summary__body">
          <h2 className="flow-summary__title" id={titleId}>{event.title}</h2>
          <div className="flow-summary__meta">
            <p>
              <Icon name="calendar" />
              <span>{eventDates}</span>
            </p>
            <p>
              <Icon name="map-pin" />
              <span>{location || ANNUNCIATA.luogoDaDefinire}</span>
            </p>
            {countdown ? (
              <p className="flow-summary__countdown">
                <Icon name="clock" />
                <span>{countdown}</span>
              </p>
            ) : null}
          </div>
          {registrationsOpen && !countdown && event.registrationClose ? (
            <dl className="flow-summary__facts">
              <div>
                <dt>{MOMENTI.chiusura}</dt>
                <dd>{formatDateTime(event.registrationClose)}</dd>
              </div>
            </dl>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
