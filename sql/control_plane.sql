-- DevControl Plane: Feature Flags & Access Control tables
-- Run in Target Supabase Dashboard -> SQL Editor (also included in backend-dotnet/supabase_setup.sql)

CREATE TABLE IF NOT EXISTS public.system_feature_flags (
  key text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  description text,
  payload jsonb DEFAULT '{}'::jsonb,
  updated_by text,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT system_feature_flags_pkey PRIMARY KEY (key)
);

CREATE TABLE IF NOT EXISTS public.system_access_controls (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  rule_type text NOT NULL,
  target_value text NOT NULL,
  reason text,
  is_active boolean NOT NULL DEFAULT true,
  expires_at timestamp with time zone,
  created_by text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT system_access_controls_pkey PRIMARY KEY (id)
);

INSERT INTO public.system_feature_flags (key, enabled, description) VALUES
  ('maintenance_mode', false, 'When true, returns HTTP 503 on public/authenticated API traffic except health & devcontrol'),
  ('read_only_mode', false, 'When true, blocks mutating API requests (POST/PUT/PATCH/DELETE) for safe DB maintenance'),
  ('registration_enabled', true, 'Controls cadet/user registration endpoint availability'),
  ('lms_enabled', true, 'Controls Digital Learning (LMS) modules and uploads'),
  ('camps_enabled', true, 'Controls Camp discovery, applications, and nominal rolls'),
  ('fallin_enabled', true, 'Controls Regular Fall-in parades and attendance'),
  ('events_enabled', true, 'Controls Unit Events and event attendance'),
  ('profile_edit_enabled', true, 'Controls cadet profile edits and approval workflows'),
  ('audit_logging_enabled', true, 'Controls recording of audit log entries')
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
