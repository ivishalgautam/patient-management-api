"use strict";
// Consent forms: practice templates, and per-patient consents signed on a
// tablet in the clinic or remotely by link (typed name + drawn signature).

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE public.consent_templates (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      name varchar(120) NOT NULL,
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX consent_templates_name ON public.consent_templates (practice_id, lower(name));

    CREATE TABLE public.patient_consents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
      patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
      treatment_id uuid REFERENCES public.treatments(id) ON DELETE SET NULL,
      template_id uuid REFERENCES public.consent_templates(id) ON DELETE SET NULL,
      title varchar(160) NOT NULL,
      body text NOT NULL,
      status varchar(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'signed', 'cancelled')),
      token_hash varchar(64) NOT NULL UNIQUE,
      signed_name varchar(120),
      signer_relation varchar(40),
      signature text,
      signed_at timestamptz,
      signed_ip varchar(64),
      expires_at timestamptz NOT NULL,
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX patient_consents_patient ON public.patient_consents (patient_id, created_at DESC);
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS public.patient_consents; DROP TABLE IF EXISTS public.consent_templates;`);
}
