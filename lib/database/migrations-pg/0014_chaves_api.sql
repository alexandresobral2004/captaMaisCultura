CREATE TABLE IF NOT EXISTS "chaves_api" (
  "id" text PRIMARY KEY NOT NULL,
  "nome" text NOT NULL,
  "hash" text NOT NULL UNIQUE,
  "prefixo" text NOT NULL,
  "webhook_url" text,
  "webhook_segredo" text,
  "ativa" boolean DEFAULT true NOT NULL,
  "criada_em" text NOT NULL,
  "ultimo_uso_em" text,
  "revogada_em" text
);
