"use strict";
// Follow-ups: a dated reminder to call or recall a patient (e.g. "review
// the extraction in 7 days", "6-month cleaning"), shown on the Today page.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE public.follow_ups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
      patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      treatment_id uuid REFERENCES public.treatments(id) ON DELETE SET NULL,
      due_date date NOT NULL,
      reason varchar(200) NOT NULL,
      notes text,
      assigned_to uuid REFERENCES public.users(id) ON DELETE SET NULL,
      status varchar(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
      outcome text,
      done_at timestamptz,
      done_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX follow_ups_due ON public.follow_ups (clinic_id, status, due_date);
    CREATE INDEX follow_ups_patient ON public.follow_ups (patient_id, due_date);
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS public.follow_ups;`);
}
