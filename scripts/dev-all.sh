#!/bin/sh
# Sobe o site (next dev) e o worker de buscas juntos, para testar localmente.
# Ctrl+C encerra os dois: o trap mata o grupo de processos ao sair.
trap 'kill 0' EXIT INT TERM

WORKER_SEM_AGENDADOR=1 npx tsx scripts/worker.ts &
npx next dev
