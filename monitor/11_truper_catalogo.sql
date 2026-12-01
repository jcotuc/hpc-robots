-- Catálogo Truper en Supabase **ConsumosCS** (no en kkzo): dato del negocio que también pueden usar las apps.
-- Correr en el SQL Editor de ConsumosCS. El robot Truper lo baja cada mes a su PC y el Jefe lo sube aquí.
-- Cualquier PC con el Jefe lo descarga de aquí (ya no hace falta copiar truper\salida\ a mano).
-- Solo service_role (RLS activado sin políticas). Si una app lo necesita: agregar una política de SOLO LECTURA para authenticated.
create table if not exists public.truper_productos (
  codigo             text primary key,
  clave              text,
  nombre             text not null,
  categoria          text,
  marca              text,
  modulo             text,
  pagina             text,
  caracteristicas    jsonb default '[]'::jsonb,
  especificaciones   jsonb default '[]'::jsonb,
  empaque_individual text,
  empaque            jsonb,
  garantia           jsonb default '[]'::jsonb,
  origen             text,
  descargas          jsonb,
  actualizado        timestamptz not null default now()
);
create index if not exists truper_productos_clave on public.truper_productos (clave);
create index if not exists truper_productos_actualizado on public.truper_productos (actualizado);
alter table public.truper_productos enable row level security;
