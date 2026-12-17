"use strict";
// Full dental chart (Dentee-style): one row per finding on one tooth
// (FDI numbering, permanent 11-48 and primary 51-85), e.g. caries on the
// mesial + occlusal surfaces of 36, a root canal on 46, 18 missing.
// Findings are never edited into history: a treated finding is resolved
// (resolved_on) and stays on record; delete is for mistakes.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE public.dental_chart_findings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      tooth smallint NOT NULL CHECK (tooth BETWEEN 11 AND 85),
      category varchar(30) NOT NULL,
      finding varchar(40) NOT NULL,
      surfaces text[] NOT NULL DEFAULT '{}',
      note text,
      recorded_on date NOT NULL DEFAULT current_date,
      resolved_on date,
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX dental_chart_findings_patient ON public.dental_chart_findings (patient_id, tooth);
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS public.dental_chart_findings`);
}
