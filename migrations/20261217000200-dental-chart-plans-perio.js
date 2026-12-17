"use strict";
// 1. Dental chart findings can be turned into a treatment plan: the plan
//    they went into is kept on the finding.
// 2. Periodontal charts: one exam per row, 6 sites per tooth (distal, mid,
//    mesial on the buccal and lingual sides) stored as JSON, so exams can be
//    compared over time.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE public.dental_chart_findings
      ADD COLUMN treatment_plan_id uuid REFERENCES public.treatment_plans(id) ON DELETE SET NULL;

    CREATE TABLE public.perio_charts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      exam_date date NOT NULL DEFAULT current_date,
      teeth jsonb NOT NULL DEFAULT '{}'::jsonb,
      notes text,
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX perio_charts_patient ON public.perio_charts (patient_id, exam_date DESC);
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    DROP TABLE IF EXISTS public.perio_charts;
    ALTER TABLE public.dental_chart_findings DROP COLUMN IF EXISTS treatment_plan_id;
  `);
}
