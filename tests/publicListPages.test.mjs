import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { page } from "./support/fakePublicPage.mjs";
import { CATALOGO } from "../src/copy/catalogo.ts";
import { HOME } from "../src/copy/home.ts";

// Cosa scrivono home e /activities in ogni stato dell'elenco: durante l'attesa
// e dopo una lettura non riuscita mai «nessuna attività», «0 attività» o spazio
// bianco (tasks/gugd-caricamento.md).
//
// Comando: node --test tests/publicListPages.test.mjs

register("./support/aliasLoader.mjs", import.meta.url);
const fake = new URL("./support/fakePublicPage.mjs", import.meta.url).href;
register("./support/mockLoader.mjs", import.meta.url, {
  data: {
    mocks: [
      "@/components/publicSite/PublicStakeProvider",
      "@/hooks/usePublishedActivities",
      "@/hooks/useAuth",
    ].map((specifier) => ({ specifier, to: fake })),
  },
});

const { HomePage } = await import("../src/pages/public/HomePage.tsx");
const { ActivitiesPage } = await import("../src/pages/public/ActivitiesPage.tsx");
const { PublicSiteLayout } = await import("../src/components/publicSite/PublicSiteLayout.tsx");

const PAGES = [
  ["home", HomePage, "/"],
  ["catalogo", ActivitiesPage, "/activities"],
];

// Ogni frase che dice «non c'è niente».
const EMPTY_CLAIMS = [
  CATALOGO.vuotoInProgramma,
  CATALOGO.vuotoFiltri,
  CATALOGO.vuotoPaloTesto,
  HOME.vuotoPalo.split("{")[0],
].map((text) => renderToStaticMarkup(createElement("i", null, text)).slice(3, -4));

function render(Component, path, list, stake = {}) {
  page.list = { events: [], loading: false, unread: false, partial: false, retry: () => {}, ...list };
  page.stake = {
    stakes: [{ id: "milano", name: "Milano" }],
    stakeId: "milano",
    stakeName: "Milano",
    stakesUnread: false,
    selectStake: () => {},
    ...stake,
  };
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, createElement(Component)));
  // Il blocco vuoto del catalogo è sempre nella pagina, nascosto quando non vale.
  return html.replace(/<div class="empty" hidden="">.*?<\/div>/gs, "");
}

const claims = (html) => [...EMPTY_CLAIMS.filter((text) => html.includes(text)), ...(/>0 attivit/.test(html) ? ["0 attività"] : [])];

const event = {
  id: "a",
  stakeId: "milano",
  title: "Festa sintetica",
  slug: "festa",
  status: "registrations_open",
  activityType: "standard",
  audience: "congiunta",
  isPublic: true,
  isVisible: true,
  location: "Sala",
  startDate: "2099-02-20T17:00:00.000Z",
  endDate: "2099-02-20T21:00:00.000Z",
  registrationOpen: "2026-10-01T08:00:00.000Z",
  registrationClose: "2099-02-18T20:00:00.000Z",
};

for (const [name, Component, path] of PAGES) {
  test(`${name}: in attesa c'è lo scheletro, nascosto ai lettori di schermo, e il testo di stato`, () => {
    const html = render(Component, path, { loading: true });

    assert.deepEqual(claims(html), []);
    assert.match(html, /<li aria-hidden="true" class="skel"/);
    assert.match(html, /aria-busy="true"/);
    assert.ok(html.includes(CATALOGO.caricamento));
    assert.ok(!html.includes(CATALOGO.riprova));
  });

  test(`${name}: lettura non riuscita, avviso con «Riprova» e nessun «nessuna attività»`, () => {
    for (const stake of [{}, { stakesUnread: true, stakes: [], stakeName: "" }, { stakeId: "", stakeName: "" }]) {
      const html = render(Component, path, { unread: true }, stake);

      assert.deepEqual(claims(html), []);
      assert.match(html, /role="alert"/);
      assert.ok(html.includes(CATALOGO.nonLettoTitolo));
      assert.ok(html.includes(`>${CATALOGO.riprova}</button>`));
      assert.ok(!html.includes('class="skel"'));
    }
  });

  test(`${name}: elenco parziale senza righe da mostrare vale «non letto»`, () => {
    const past = { ...event, startDate: "2020-01-01T10:00:00.000Z", endDate: "2020-01-01T12:00:00.000Z", status: "completed" };
    const html = render(Component, path, { partial: true, events: [past] }, { stakeId: "", stakeName: "" });

    assert.deepEqual(claims(html), []);
    assert.ok(html.includes(CATALOGO.nonLettoTitolo));
  });

  test(`${name}: elenco parziale con righe, si vedono le righe e «Riprova»`, () => {
    const html = render(Component, path, { partial: true, events: [event] }, { stakeId: "", stakeName: "" });

    assert.ok(html.includes(event.title));
    assert.ok(html.includes(CATALOGO.nonLettoTesto.slice(0, 15)));
    assert.ok(html.includes(`>${CATALOGO.riprova}</button>`));
    assert.ok(!html.includes(CATALOGO.nonLettoTitolo));
  });

  test(`${name}: vuoto letto dal server, qui «nessuna attività» si dice`, () => {
    const html = render(Component, path, {});

    assert.ok(EMPTY_CLAIMS.some((text) => html.includes(text)), "il messaggio di elenco vuoto è visibile");
    assert.ok(!html.includes(CATALOGO.riprova));
  });

  // In cache c'è solo un'attività passata e il server non ha ancora risposto.
  test(`${name}: elenco dalla cache senza niente in programma, ancora scheletro e nessun «nessuna attività»`, () => {
    const past = { ...event, startDate: "2020-01-01T10:00:00.000Z", endDate: "2020-01-01T12:00:00.000Z", status: "completed" };
    for (const events of [[past], []]) {
      const html = render(Component, path, { provisional: true, events });

      assert.deepEqual(claims(html), []);
      assert.match(html, /<li aria-hidden="true" class="skel"/);
      assert.match(html, /aria-busy="true"/);
      assert.ok(html.includes(CATALOGO.caricamento));
      assert.ok(!html.includes(CATALOGO.riprova));
      assert.ok(!html.includes(past.title));
    }
  });

  test(`${name}: elenco dalla cache con attività in programma, si vedono subito, senza scheletro né avvisi`, () => {
    const html = render(Component, path, { provisional: true, events: [event] });

    assert.ok(html.includes(event.title));
    assert.ok(!html.includes('class="skel"'));
    assert.ok(!html.includes(CATALOGO.riprova));
    assert.deepEqual(claims(html), []);
  });

  test(`${name}: mentre il server risponde ancora, l'attesa vince sull'avviso di elenco incompleto`, () => {
    const html = render(Component, path, { provisional: true, partial: true }, { stakeId: "", stakeName: "" });

    assert.match(html, /<li aria-hidden="true" class="skel"/);
    assert.ok(!html.includes(CATALOGO.riprova));
    assert.deepEqual(claims(html), []);
  });
}

test("home: «Riprova» nella card è un pulsante vero, lo stesso del catalogo", () => {
  const button = `<button class="btn btn-ghost btn-small" type="button">${CATALOGO.riprova}</button>`;

  for (const [, Component, path] of PAGES) {
    assert.ok(render(Component, path, { unread: true }).includes(button));
    assert.ok(render(Component, path, { partial: true, events: [event] }).includes(button));
  }
});

// Il palo scelto non è nell'elenco e il nome non si sa: se il server non ha
// confermato i pali non si sta più caricando niente, è «il tuo palo».
test("palo scelto non in elenco: «Il tuo palo» se i pali sono rimasti senza conferma, «caricamento» mentre arrivano", () => {
  const unknown = { stakeId: "torino", stakeName: "" };
  const places = [
    ["home", HomePage, "/", (name) => [`<small>${name}</small>`]],
    ["catalogo", ActivitiesPage, "/activities", (name) => [`<p class="sub">${name}</p>`, `<option value="torino" selected="">${name}</option>`]],
    ["cornice", PublicSiteLayout, "/", (name) => [`<option value="torino" selected="">${name}</option>`]],
  ];

  for (const [name, Component, path, expected] of places) {
    for (const [stake, shown, hidden] of [
      [{ stakesPartial: true }, HOME.paloTuo, CATALOGO.caricamento],
      [{ stakesPartial: false }, CATALOGO.caricamento, HOME.paloTuo],
    ]) {
      const html = render(Component, path, { events: [event] }, { ...unknown, ...stake });

      for (const piece of expected(shown)) assert.ok(html.includes(piece), `${name}: manca ${piece}`);
      for (const piece of expected(hidden)) assert.ok(!html.includes(piece), `${name}: non deve esserci ${piece}`);
    }
  }
});
