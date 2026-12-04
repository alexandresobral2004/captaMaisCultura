CREATE TABLE "links_bloqueados" (
	"id" serial PRIMARY KEY NOT NULL,
	"chave" text NOT NULL,
	"url_original" text NOT NULL,
	"dominio" text NOT NULL,
	"edital_id" text,
	"titulo" text,
	"motivo" text,
	"criado_por" text,
	"etapa_liberou" text,
	"diagnostico" text,
	"sugestao" text,
	"ativo" boolean DEFAULT true NOT NULL,
	"criado_em" text,
	"atualizado_em" text
);
--> statement-breakpoint
CREATE TABLE "padroes_edital" (
	"id" serial PRIMARY KEY NOT NULL,
	"orgao" text DEFAULT '' NOT NULL,
	"dominio" text NOT NULL,
	"tipo_item" text NOT NULL,
	"regex_url" text,
	"regex_cabecalho" text,
	"palavras_obrigatorias" text,
	"palavras_proibidas" text,
	"origem" text DEFAULT 'gerado' NOT NULL,
	"modo" text DEFAULT 'observar' NOT NULL,
	"ativo" boolean DEFAULT false NOT NULL,
	"amostras" integer DEFAULT 0 NOT NULL,
	"acertos" integer DEFAULT 0 NOT NULL,
	"falsos_positivos" integer DEFAULT 0 NOT NULL,
	"recall" real,
	"avaliado_em" text,
	"criado_em" text,
	"atualizado_em" text
);
--> statement-breakpoint
ALTER TABLE "editais" ADD COLUMN "validacao_edital" text;--> statement-breakpoint
ALTER TABLE "editais" ADD COLUMN "validacao_edital_por" text;--> statement-breakpoint
ALTER TABLE "editais" ADD COLUMN "validacao_edital_em" text;--> statement-breakpoint
ALTER TABLE "editais" ADD COLUMN "validacao_edital_motivo" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_links_bloqueados_chave" ON "links_bloqueados" USING btree ("chave");--> statement-breakpoint
CREATE INDEX "idx_links_bloqueados_dominio_ativo" ON "links_bloqueados" USING btree ("dominio","ativo");--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_padroes_edital_orgao_dominio_tipo_origem" ON "padroes_edital" USING btree ("orgao","dominio","tipo_item","origem");--> statement-breakpoint
CREATE INDEX "idx_padroes_edital_ativo_dominio" ON "padroes_edital" USING btree ("ativo","dominio");--> statement-breakpoint
CREATE INDEX "idx_editais_validacao_edital" ON "editais" USING btree ("validacao_edital");