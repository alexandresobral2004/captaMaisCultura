CREATE TABLE IF NOT EXISTS "frontier_http_cache" (
  "url_hash" text PRIMARY KEY NOT NULL,
  "url_canonica" text NOT NULL,
  "etag" text,
  "last_modified" text,
  "content_type" text,
  "content_length" integer,
  "ultimo_status" integer,
  "atualizado_em" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "editais_assinaturas" (
  "edital_id" text PRIMARY KEY NOT NULL,
  "shingle_k" integer DEFAULT 5 NOT NULL,
  "assinatura_minhash" text NOT NULL,
  "bandas_lsh" text NOT NULL,
  "criado_em" text
);
