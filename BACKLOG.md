# Stato operativo e-Boks

[Issue del progetto](https://github.com/gernalix/eboks-scraper/issues)

- La procedura attuale usa gli ID delle due inbox per decidere quali originali esportare. La UI ufficiale gestisce il download. SQLite conserva originali, testo e riassunti.
- L’acquisizione del 2 dicembre 2026 ha coperto il periodo dal 2 giugno al 2 dicembre. `progress.json` conserva le ricevute storiche. Per una nuova richiesta, raccogliere un inventario attuale dalla scheda autenticata.
- Chrome carica Inbox Keepalive dalla directory `extension/inbox-keepalive/` del checkout canonico. La On-Demand UI Probe è uno strumento diagnostico separato.
- I [controlli locali](project-capsule.yaml), la [mappa di architettura](docs/ARCHITECTURE.md) e il [workflow operativo](docs/WORKFLOW.md) descrivono l’esecuzione corrente.
