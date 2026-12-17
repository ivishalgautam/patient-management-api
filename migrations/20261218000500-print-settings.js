"use strict";
// Per-clinic print settings: letterhead (logo, doctor, registration no.,
// contact lines), signature image, footer, and pre-printed paper margins.

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE public.print_settings (
      clinic_id uuid PRIMARY KEY REFERENCES public.clinics(id) ON DELETE CASCADE,
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      logo_path varchar(255),
      signature_path varchar(255),
      doctor_name varchar(120),
      qualification varchar(160),
      registration_no varchar(60),
      tagline varchar(160),
      phone varchar(40),
      email varchar(120),
      website varchar(120),
      gstin varchar(20),
      footer_text varchar(300),
      accent_color varchar(9) NOT NULL DEFAULT '#0f766e',
      paper varchar(4) NOT NULL DEFAULT 'A4' CHECK (paper IN ('A4', 'A5')),
      preprinted boolean NOT NULL DEFAULT false,
      top_margin_mm smallint NOT NULL DEFAULT 0 CHECK (top_margin_mm BETWEEN 0 AND 120),
      bottom_margin_mm smallint NOT NULL DEFAULT 0 CHECK (bottom_margin_mm BETWEEN 0 AND 80),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS public.print_settings;`);
}
