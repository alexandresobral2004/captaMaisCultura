CREATE TABLE "itens_baixados" (
	"id" serial PRIMARY KEY NOT NULL,
	"edital_id" text NOT NULL,
	"job_id" text,
	"portal" text,
	"titulo" text,
	"url_origem" text,
	"url_documento" text,
	"dominio" text,
	"fonte" text,
	"formato" text,
	"tipo_item" text NOT NULL,
	"tipo_confianca" real,
	"tipo_motivo" text,
	"tamanho_bytes" integer,
	"hash_sha256" text,
	"chave_armazenamento" text,
	"cabecalho" text,
	"palavras_chave" text,
	"decisao_documento" text,
	"motivo_documento" text,
	"status_validacao" text DEFAULT 'pendente' NOT NULL,
	"validado_por" text,
	"validado_em" text,
	"motivo_validacao" text,
	"padrao_id" text,
	"criado_em" text,
	"atualizado_em" text
);
--> statement-breakpoint
CREATE INDEX "idx_itens_baixados_status_criado" ON "itens_baixados" USING btree ("status_validacao","criado_em");--> statement-breakpoint
CREATE INDEX "idx_itens_baixados_tipo_item" ON "itens_baixados" USING btree ("tipo_item");--> statement-breakpoint
CREATE INDEX "idx_itens_baixados_dominio" ON "itens_baixados" USING btree ("dominio");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_itens_baixados_edital_hash" ON "itens_baixados" USING btree ("edital_id","hash_sha256");
