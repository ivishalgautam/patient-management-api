"use strict";
// Prescription helpers: the practice's medicine list (with the usual dose,
// so picking a medicine fills the row) and saved prescription templates.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE public.medicines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      name varchar(160) NOT NULL,
      composition varchar(255),
      form varchar(40),
      dosage varchar(60),
      frequency varchar(20),
      tablet_amount smallint,
      duration smallint,
      notes varchar(255),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX medicines_name ON public.medicines (practice_id, lower(name));

    CREATE TABLE public.prescription_templates (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      name varchar(120) NOT NULL,
      items jsonb NOT NULL,
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX prescription_templates_name ON public.prescription_templates (practice_id, lower(name));
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS public.prescription_templates; DROP TABLE IF EXISTS public.medicines;`);
}
