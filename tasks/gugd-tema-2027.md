---
id: gugd-tema-2027
title: "Tema 2027 «Gioisci in Cristo» su tutta l'app"
status: needs-paolo
impact: 2
urgency: 3
effort: M
delivery: deploy
surface: [web]
source: paolo
opened: 2026-12-30
started_at: 2026-12-30
touched: 2026-12-30
due: 2027-01-16
blocked_by: ["conferma di Paolo: pubblicare in produzione"]
branch: task/gugd-tema-2027
worktree: .claude/worktrees/gugd-tema-2027
session: a64eb0ce-bdef-4b63-922d-f6518db3e4ff
stopped_at: "Tema completo sul branch, collaudato e rivisto; manca solo la pubblicazione"
next: "Con la conferma: merge in main, build, deploy del solo hosting (SW v57), controllo del bundle su gugditalia.it e web.app, poi rimuovere worktree e branch"
verified: "30/12: tsc e build verdi, suite client 2023 verdi e 9 saltati; 46 schermate a 390 e 46 a 1440 prima degli ultimi ritocchi agli stati informativi, quelli visti a parte, tutti i ruoli sugli emulatori, nessuno sbordo; playlist chiara e scura, Stanze e creazione rapida viste a parte; review di un altro modello PASS WITH CONCERNS, rilievi corretti; bundle online uguale alla build di main. Non visti: Safari iOS, firma del genitore con un link valido"
links: ["https://www.churchofjesuschrist.org/callings/youth/2027-youth-theme?lang=ita"]
done_at:
---

## Contesto

Paolo, 30 dicembre 2026: l'app va portata al tema dei giovani 2027, che ricorda «bianco e verde». Ricordava anche una versione già pronta e non attivata: cercata su GitHub (rami, PR, registro dei push), nei checkout di mini e Air, nelle sessioni locali di Claude, Codex, Grok e Cursor, nelle anteprime Firebase Hosting e negli artifact, non c'è. Da qui non si vedono Cursor cloud e grok.com.

Fonte ufficiale: «Gioisci in Cristo», Filippesi 4:4. Il logo è il Tempio di Salt Lake a linee nere su arco grigio chiaro, con porta e angelo Moroni dorati: il verde non fa parte del logo.

Procedura: `docs/REDESIGN_BRIEF.md`, «Tema dell'anno».

## Fatto quando

- palette scelta da Paolo sui mockup renderizzati
- `yearTheme.css`, logo, `theme-color`, manifest, testi e link della home sul 2027; nessun riferimento al 2026 rimasto nelle pagine pubbliche
- test del tema verdi, contrasti AA, review di un altro modello
- aree con login viste a 390 e 1440 sugli emulatori
- in produzione solo con conferma di Paolo

## Decisioni

- 30/12, Paolo: palette A, verde profondo e oro; logo italiano dal pacchetto ufficiale.
- I toni di stato (`--info-*` e gli altri) sono usciti dal tema: col verde «informazione» era uguale a «successo».
- Tolti i link ad album e poster: per il 2027 l'album sta sulla pagina del tema, il poster ufficiale trovato è solo quello modificabile per FSY.

## Da fare dopo la pubblicazione

- togliere `public/theme-2026/` al rilascio successivo
- il kit di collaudo semina un piano stanze senza `lockedIds` e la scheda Stanze si rompe solo lì: il server scrive sempre quel campo

## Mockup

`.claude/mockups/tema-2027/` nel checkout principale del mini (fuori da git): `tavola.png` con le tre palette, `collaudo-390.png` e `collaudo-1440.png` con tutti i ruoli.
