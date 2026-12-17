"use strict";
// Treatment plan discounts and patient approval.
// - treatment_plans.discount: amount knocked off; total_cost stays the
//   amount charged (so every balance calculation is unchanged).
// - plan_approvals: a link sent to the patient listing plan items; they
//   approve (typing their name) or decline. Items record when approved.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE public.treatment_plans
      ADD COLUMN discount integer NOT NULL DEFAULT 0 CHECK (discount >= 0),
      ADD COLUMN approved_at timestamptz,
      ADD COLUMN approval_id uuid;

    CREATE TABLE public.plan_approvals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
      patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      token_hash varchar(64) NOT NULL UNIQUE,
      plan_ids uuid[] NOT NULL,
      total integer NOT NULL,
      discount integer NOT NULL DEFAULT 0,
      message text,
      status varchar(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
      signed_name varchar(120),
      decline_reason text,
      responded_at timestamptz,
      response_ip varchar(64),
      expires_at timestamptz NOT NULL,
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX plan_approvals_patient ON public.plan_approvals (patient_id, created_at DESC);
    ALTER TABLE public.treatment_plans
      ADD CONSTRAINT treatment_plans_approval_fk FOREIGN KEY (approval_id) REFERENCES public.plan_approvals(id) ON DELETE SET NULL;
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE public.treatment_plans DROP CONSTRAINT IF EXISTS treatment_plans_approval_fk;
    DROP TABLE IF EXISTS public.plan_approvals;
    ALTER TABLE public.treatment_plans DROP COLUMN IF EXISTS discount, DROP COLUMN IF EXISTS approved_at, DROP COLUMN IF EXISTS approval_id;
  `);
}
