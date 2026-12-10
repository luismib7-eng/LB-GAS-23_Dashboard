-- =====================================================================
-- LB GAS 23 · Monitor de Precios — esquema base del SaaS
-- ---------------------------------------------------------------------
-- Se ejecuta UNA vez en el SQL Editor de Supabase (o con `supabase db push`).
-- Es idempotente: se puede volver a correr sin duplicar nada.
--
-- Modelo de seguridad
--   · RLS activado en las cuatro tablas.
--   · El navegador (rol `authenticated`) SOLO LEE lo suyo. No hay una sola
--     política de INSERT/UPDATE/DELETE para clientes: toda escritura pasa por
--     las funciones del servidor (/api/*), que usan la service role key y
--     validan antes de escribir. Así un usuario no puede darse acceso a sí
--     mismo editando su fila desde la consola del navegador.
--   · `stripe_events` no tiene políticas: invisible para cualquier cliente.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- profiles: una fila por usuario de Supabase Auth
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id                 uuid primary key references auth.users(id) on delete cascade,
  email              text,
  nombre             text,
  telefono           text,
  empresa            text,
  tipo_usuario       text check (tipo_usuario in ('dueno','supervisor','distribuidor','otro')),
  -- Datos para CFDI 4.0 (la emisión es la fase 2: docs/FASE2-CFDI.md)
  rfc                text check (rfc is null or rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
  razon_social       text,
  regimen_fiscal     text check (regimen_fiscal is null or regimen_fiscal ~ '^[0-9]{3}$'),
  cp_fiscal          text check (cp_fiscal is null or cp_fiscal ~ '^[0-9]{5}$'),
  uso_cfdi           text check (uso_cfdi is null or uso_cfdi ~ '^[A-Z]{1,2}[0-9]{2}$'),
  requiere_factura   boolean not null default true,
  -- Entidades elegidas para el recorte de datos en autoservicio
  estados            text[] not null default '{}',
  estados_cambiados  timestamptz,           -- último cambio de entidades (límite de rotación)
  stripe_customer_id text unique,
  prueba_usada       boolean not null default false,
  creado             timestamptz not null default now(),
  actualizado        timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- subscriptions: derechos de acceso. Una fila por origen:
--   stripe   → suscripción mensual recurrente (la escribe el webhook)
--   anual    → un pago único anual (tarjeta o SPEI); una fila por pago
--   cortesia → acceso manual (clientes actuales, p. ej. ENERSO)
--   prueba   → prueba gratis sin tarjeta, una por usuario
-- ---------------------------------------------------------------------
create table if not exists public.subscriptions (
  id                          uuid primary key default gen_random_uuid(),
  user_id                     uuid not null references auth.users(id) on delete cascade,
  origen                      text not null check (origen in ('stripe','anual','cortesia','prueba')),
  -- stripe: el status de Stripe tal cual (active, trialing, past_due, canceled, unpaid, ...)
  -- anual/cortesia/prueba: activa | pendiente_pago | vencida | cancelada | fallida | expirada
  estado                      text not null,
  periodo                     text check (periodo in ('mensual','anual')),
  estaciones                  integer not null default 1 check (estaciones between 1 and 999),
  inicio                      timestamptz,
  fin                         timestamptz,              -- null en cortesía = sin vencimiento
  cancelar_al_final           boolean not null default false,
  -- Alcance de datos. null en `estados` = usa profiles.estados.
  alcance_nacional            boolean not null default false,
  estados                     text[],
  radio_km                    numeric(5,1) not null default 5 check (radio_km > 0 and radio_km <= 100),
  max_usuarios                integer check (max_usuarios is null or max_usuarios >= 1),
  -- Stripe
  stripe_subscription_id      text unique,
  stripe_checkout_session_id  text unique,
  stripe_price_id             text,
  ultimo_error_pago           text,
  -- Administración
  etiqueta                    text,
  notas                       text,
  creado                      timestamptz not null default now(),
  actualizado                 timestamptz not null default now()
);

create index if not exists subscriptions_user_idx on public.subscriptions (user_id);
-- Una sola prueba gratis por usuario: el segundo INSERT falla aunque lleguen
-- dos clics al mismo tiempo.
create unique index if not exists subscriptions_una_prueba
  on public.subscriptions (user_id) where origen = 'prueba';

-- ---------------------------------------------------------------------
-- miembros: usuarios adicionales que comparten el acceso de un titular
-- ---------------------------------------------------------------------
create table if not exists public.miembros (
  titular_id  uuid not null references auth.users(id) on delete cascade,
  email       text not null,
  user_id     uuid references auth.users(id) on delete cascade,
  creado      timestamptz not null default now(),
  primary key (titular_id, email)
);
create index if not exists miembros_user_idx on public.miembros (user_id);
create index if not exists miembros_email_idx on public.miembros (lower(email));

-- ---------------------------------------------------------------------
-- stripe_events: bitácora de webhooks para idempotencia
-- ---------------------------------------------------------------------
create table if not exists public.stripe_events (
  id          text primary key,            -- evt_...
  tipo        text not null,
  recibido    timestamptz not null default now(),
  procesado   timestamptz,
  intentos    integer not null default 1,
  error       text
);

-- ---------------------------------------------------------------------
-- Marcas de tiempo
-- ---------------------------------------------------------------------
create or replace function public.tocar_actualizado() returns trigger
language plpgsql as $$
begin
  new.actualizado := now();
  return new;
end $$;

drop trigger if exists profiles_actualizado on public.profiles;
create trigger profiles_actualizado before update on public.profiles
  for each row execute function public.tocar_actualizado();

drop trigger if exists subscriptions_actualizado on public.subscriptions;
create trigger subscriptions_actualizado before update on public.subscriptions
  for each row execute function public.tocar_actualizado();

-- ---------------------------------------------------------------------
-- Alta automática del perfil y enlace de invitaciones pendientes
-- ---------------------------------------------------------------------
create or replace function public.al_crear_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email) values (new.id, new.email)
  on conflict (id) do nothing;
  update public.miembros set user_id = new.id
   where user_id is null and lower(email) = lower(new.email);
  return new;
end $$;

drop trigger if exists al_crear_usuario on auth.users;
create trigger al_crear_usuario after insert on auth.users
  for each row execute function public.al_crear_usuario();

-- Perfiles de usuarios que ya existían antes de correr esta migración.
insert into public.profiles (id, email)
select u.id, u.email from auth.users u
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- Búsqueda de usuario por correo, solo para el servidor y los scripts
-- ---------------------------------------------------------------------
create or replace function public.usuario_por_correo(p_email text)
returns uuid language sql security definer set search_path = public, auth stable as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1
$$;
revoke all on function public.usuario_por_correo(text) from public, anon, authenticated;
grant execute on function public.usuario_por_correo(text) to service_role;

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.profiles      enable row level security;
alter table public.subscriptions enable row level security;
alter table public.miembros      enable row level security;
alter table public.stripe_events enable row level security;

drop policy if exists "perfil propio: lectura" on public.profiles;
create policy "perfil propio: lectura" on public.profiles
  for select to authenticated using (id = auth.uid());

drop policy if exists "suscripciones propias: lectura" on public.subscriptions;
create policy "suscripciones propias: lectura" on public.subscriptions
  for select to authenticated using (user_id = auth.uid());

drop policy if exists "miembros: lectura de titular y miembro" on public.miembros;
create policy "miembros: lectura de titular y miembro" on public.miembros
  for select to authenticated using (titular_id = auth.uid() or user_id = auth.uid());

-- Sin políticas de escritura para `authenticated` ni `anon`, a propósito.
-- Además se retiran los privilegios de escritura, por si alguien agrega una
-- política permisiva por error más adelante.
revoke insert, update, delete on public.profiles, public.subscriptions,
  public.miembros, public.stripe_events from anon, authenticated;
revoke select on public.stripe_events from anon, authenticated;
