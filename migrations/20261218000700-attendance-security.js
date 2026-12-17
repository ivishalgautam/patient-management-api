"use strict";
// Staff attendance (check in / out), an activity log of changes made through
// the API and of sign-ins, and per-practice sign-in rules (office IPs).

export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    CREATE TABLE public.staff_attendance (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      practice_id uuid NOT NULL REFERENCES public.practices(id) ON DELETE CASCADE,
      clinic_id uuid NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
      work_date date NOT NULL,
      check_in timestamptz NOT NULL,
      check_out timestamptz,
      check_in_ip varchar(64),
      check_out_ip varchar(64),
      note varchar(200),
      edited_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (check_out IS NULL OR check_out >= check_in)
    );
    CREATE UNIQUE INDEX staff_attendance_day ON public.staff_attendance (user_id, clinic_id, work_date);
    CREATE INDEX staff_attendance_month ON public.staff_attendance (practice_id, work_date);

    CREATE TABLE public.activity_log (
      id bigserial PRIMARY KEY,
      practice_id uuid REFERENCES public.practices(id) ON DELETE CASCADE,
      user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
      action varchar(16) NOT NULL,
      area varchar(60) NOT NULL,
      route varchar(200) NOT NULL,
      record_id varchar(64),
      status smallint NOT NULL,
      ip varchar(64),
      user_agent varchar(300),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX activity_log_practice ON public.activity_log (practice_id, created_at DESC);
    CREATE INDEX activity_log_user ON public.activity_log (user_id, created_at DESC);

    CREATE TABLE public.practice_security (
      practice_id uuid PRIMARY KEY REFERENCES public.practices(id) ON DELETE CASCADE,
      allowed_ips text[] NOT NULL DEFAULT '{}',
      updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    DROP TABLE IF EXISTS public.practice_security;
    DROP TABLE IF EXISTS public.activity_log;
    DROP TABLE IF EXISTS public.staff_attendance;
  `);
}
