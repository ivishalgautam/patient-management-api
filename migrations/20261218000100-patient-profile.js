"use strict";
// Fuller patient profile (Dentee-style) and data import:
// - case_number: the clinic's own patient number (Dentee "CASE891"),
//   unique per practice; imports match on it.
// - Aadhaar, occupation, address, medical alerts, registration date.
// - patient_relations: family links between patients of one practice.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE public.patients
      ADD COLUMN case_number varchar(40),
      ADD COLUMN aadhaar varchar(20),
      ADD COLUMN occupation varchar(120),
      ADD COLUMN address text,
      ADD COLUMN city varchar(120),
      ADD COLUMN state varchar(120),
      ADD COLUMN pincode varchar(12),
      ADD COLUMN medical_alerts text[] NOT NULL DEFAULT '{}',
      ADD COLUMN registered_on date,
      ADD COLUMN imported_at timestamptz;
    CREATE UNIQUE INDEX patients_case_number ON public.patients (practice_id, lower(case_number)) WHERE case_number IS NOT NULL;

    CREATE TABLE public.patient_relations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      related_patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      relation varchar(40) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (patient_id <> related_patient_id),
      UNIQUE (patient_id, related_patient_id)
    );
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    DROP TABLE IF EXISTS public.patient_relations;
    DROP INDEX IF EXISTS public.patients_case_number;
    ALTER TABLE public.patients
      DROP COLUMN IF EXISTS case_number, DROP COLUMN IF EXISTS aadhaar, DROP COLUMN IF EXISTS occupation,
      DROP COLUMN IF EXISTS address, DROP COLUMN IF EXISTS city, DROP COLUMN IF EXISTS state,
      DROP COLUMN IF EXISTS pincode, DROP COLUMN IF EXISTS medical_alerts, DROP COLUMN IF EXISTS registered_on,
      DROP COLUMN IF EXISTS imported_at;
  `);
}
