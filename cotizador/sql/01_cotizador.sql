-- =====================================================================
-- COTIZADOR en Supabase **ConsumosCS** (fuente: Insumo Cotizador.xlsx de Team BI, SharePoint)
-- Correr completo en ConsumosCS -> SQL Editor. Lo llena el robot hpc-robots\cotizador
-- =====================================================================

-- 1) TABLA ACTUAL: una fila por SKU (82,056 SKUs, SKU es único)
create table if not exists public.cotizador (
  sku              text primary key,            -- texto: hay SKUs como '3M-0004'
  producto         text not null,
  familia          text,                        -- ~70% viene vacío en el Excel
  descontinuado    boolean not null default false,
  costo            numeric(14,4) not null default 0,
  precio_canal     numeric(14,4),               -- 1,857 SKUs sin precio
  precio_minimo    numeric(14,4),
  precio_cemaco    numeric(14,4),
  descuento_hh     text,                         -- tal cual viene: 'Y' / 'N'
  ctd_disponible   integer not null default 0,
  ctd_despachable  integer not null default 0,
  en_reporte       boolean not null default true,   -- false = el SKU ya no vino en el último Excel
  fecha_reporte    timestamptz,                     -- fecha de creación del Excel que trajo el dato
  actualizado_en   timestamptz not null default now()
);

create index if not exists cotizador_familia_idx   on public.cotizador (familia);
create index if not exists cotizador_producto_idx  on public.cotizador using gin (to_tsvector('spanish', producto));

-- 2) HISTORIAL: un registro por campo que cambió (precios, costo, estado)
--    Precios incluyen IVA.
--    Las cantidades NO se registran aquí (cambian a diario y llenarían la tabla).
create table if not exists public.cotizador_historial (
  id              bigint generated always as identity primary key,
  sku             text not null references public.cotizador(sku) on delete cascade,
  campo           text not null,
  valor_anterior  text,
  valor_nuevo     text,
  cambiado_en     timestamptz not null default now()
);
create index if not exists cotizador_historial_sku_idx on public.cotizador_historial (sku, cambiado_en desc);

-- 3) TRIGGER: llena el historial solo cuando un campo realmente cambia
create or replace function public.fn_cotizador_historial()
returns trigger language plpgsql as $$
begin
  if new.costo         is distinct from old.costo         then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'costo',old.costo::text,new.costo::text); end if;
  if new.precio_canal  is distinct from old.precio_canal  then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'precio_canal',old.precio_canal::text,new.precio_canal::text); end if;
  if new.precio_minimo is distinct from old.precio_minimo then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'precio_minimo',old.precio_minimo::text,new.precio_minimo::text); end if;
  if new.precio_cemaco is distinct from old.precio_cemaco then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'precio_cemaco',old.precio_cemaco::text,new.precio_cemaco::text); end if;
  if new.descontinuado is distinct from old.descontinuado then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'descontinuado',old.descontinuado::text,new.descontinuado::text); end if;
  if new.descuento_hh  is distinct from old.descuento_hh  then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'descuento_hh',old.descuento_hh::text,new.descuento_hh::text); end if;
  if new.en_reporte    is distinct from old.en_reporte    then insert into cotizador_historial(sku,campo,valor_anterior,valor_nuevo) values (new.sku,'en_reporte',old.en_reporte::text,new.en_reporte::text); end if;
  new.actualizado_en := now();
  return new;
end $$;

drop trigger if exists trg_cotizador_historial on public.cotizador;
create trigger trg_cotizador_historial
  before update on public.cotizador
  for each row execute function public.fn_cotizador_historial();

-- 4) SEGURIDAD
--    El robot escribe con la service_role key (se salta RLS).
--    La app NO lee la tabla directo (trae COSTO); lee la vista de abajo.
alter table public.cotizador           enable row level security;
alter table public.cotizador_historial enable row level security;
-- (sin políticas = anon/authenticated no pueden leer ni escribir la tabla base)

-- Vista sin costo para usuarios logueados de la app
create or replace view public.cotizador_vista as
select sku, producto, familia, descontinuado,
       precio_canal, precio_minimo, precio_cemaco, descuento_hh,
       ctd_disponible, ctd_despachable, en_reporte, fecha_reporte, actualizado_en
from public.cotizador;

revoke all on public.cotizador_vista from anon;
grant select on public.cotizador_vista to authenticated;

-- 5) ESTADO DE LA SINCRONIZACIÓN (para el dungeon / saber si el dato está viejo)
create table if not exists public.cotizador_sync_log (
  id             bigint generated always as identity primary key,
  ejecutado_en   timestamptz not null default now(),
  fecha_reporte  timestamptz,
  filas_excel    integer,
  insertados     integer,
  actualizados   integer,
  salieron       integer,
  ok             boolean,
  mensaje        text
);
alter table public.cotizador_sync_log enable row level security;
