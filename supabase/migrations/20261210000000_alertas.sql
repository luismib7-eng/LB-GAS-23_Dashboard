-- =====================================================================
-- LB GAS 23 · Alertas por correo para suscriptores
-- ---------------------------------------------------------------------
-- Se ejecuta DESPUÉS de 20261209000000_saas_base.sql. Idempotente.
-- Mismo modelo de seguridad: el navegador solo LEE lo suyo; las escrituras
-- pasan por /api/alertas (configuración) y /api/interno/alertas (envíos).
-- =====================================================================

-- Qué estaciones vigila cada cuenta y con qué sensibilidad.
create table if not exists public.alertas_config (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  activo            boolean not null default true,
  -- Permisos CNE de las estaciones a vigilar; el servidor recorta a las
  -- estaciones contratadas.
  permisos          text[] not null default '{}',
  -- Cambio mínimo (en pesos por litro) de un competidor para avisar.
  umbral            numeric(4,2) not null default 0.10 check (umbral >= 0.01 and umbral <= 5),
  -- Copiar el correo a los usuarios adicionales de la cuenta.
  incluir_miembros  boolean not null default false,
  actualizado       timestamptz not null default now()
);

-- Un correo por cuenta y por corte, como máximo. La restricción única es la
-- idempotencia: si el trabajo diario corre dos veces, el segundo no reenvía.
create table if not exists public.alertas_envios (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  fecha_corte    date not null,
  estado         text not null check (estado in ('enviando','enviado','fallido','sin_novedad')),
  destinatarios  text[] not null default '{}',
  resumen        jsonb,
  error          text,
  creado         timestamptz not null default now(),
  unique (user_id, fecha_corte)
);
create index if not exists alertas_envios_user_idx on public.alertas_envios (user_id, fecha_corte desc);

drop trigger if exists alertas_config_actualizado on public.alertas_config;
create trigger alertas_config_actualizado before update on public.alertas_config
  for each row execute function public.tocar_actualizado();

alter table public.alertas_config enable row level security;
alter table public.alertas_envios enable row level security;

drop policy if exists "alertas propias: lectura" on public.alertas_config;
create policy "alertas propias: lectura" on public.alertas_config
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "envios propios: lectura" on public.alertas_envios;
create policy "envios propios: lectura" on public.alertas_envios
  for select to authenticated using (user_id = auth.uid());

revoke insert, update, delete on public.alertas_config, public.alertas_envios from anon, authenticated;
