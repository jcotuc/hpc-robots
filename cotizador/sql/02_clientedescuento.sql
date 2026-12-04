-- =====================================================================
-- CLIENTEDESCUENTO en Supabase **ConsumosCS** (fuente: Insumo Cotizador_ClienteDescuento.xlsx de Team BI)
-- Correr completo en ConsumosCS -> SQL Editor (después de 01_cotizador.sql). Lo llena el robot hpc-robots\cotizador
-- =====================================================================

-- 1) TABLA: una fila por cliente (~52,800). Cod_Cliente tal cual viene de SAP.
create table if not exists public.clientedescuento (
  cod_cliente      text primary key,
  cliente          text,                          -- 26 vienen sin nombre
  tipo_cliente     text,                          -- OTROS, CANAL, RUTEO, TELEVENTAS, CADENAS, AKI, ELFARO, CEMACO
  descuento_total  numeric(8,4) not null default 0,   -- fracción: 0.025 = 2.5 %
  en_reporte       boolean not null default true,     -- false = ya no vino en el último Excel
  fecha_reporte    timestamptz,
  actualizado_en   timestamptz not null default now()
);
create index if not exists clientedescuento_tipo_idx   on public.clientedescuento (tipo_cliente);
create index if not exists clientedescuento_nombre_idx on public.clientedescuento (lower(cliente));

-- 2) HISTORIAL: cambios de descuento / tipo / en_reporte
create table if not exists public.clientedescuento_historial (
  id              bigint generated always as identity primary key,
  cod_cliente     text not null references public.clientedescuento(cod_cliente) on delete cascade,
  campo           text not null,
  valor_anterior  text,
  valor_nuevo     text,
  cambiado_en     timestamptz not null default now()
);
create index if not exists clientedescuento_hist_idx on public.clientedescuento_historial (cod_cliente, cambiado_en desc);

create or replace function public.fn_clientedescuento_historial()
returns trigger language plpgsql as $$
begin
  if new.descuento_total is distinct from old.descuento_total then insert into clientedescuento_historial(cod_cliente,campo,valor_anterior,valor_nuevo) values (new.cod_cliente,'descuento_total',old.descuento_total::text,new.descuento_total::text); end if;
  if new.tipo_cliente    is distinct from old.tipo_cliente    then insert into clientedescuento_historial(cod_cliente,campo,valor_anterior,valor_nuevo) values (new.cod_cliente,'tipo_cliente',old.tipo_cliente,new.tipo_cliente); end if;
  if new.en_reporte      is distinct from old.en_reporte      then insert into clientedescuento_historial(cod_cliente,campo,valor_anterior,valor_nuevo) values (new.cod_cliente,'en_reporte',old.en_reporte::text,new.en_reporte::text); end if;
  new.actualizado_en := now();
  return new;
end $$;

drop trigger if exists trg_clientedescuento_historial on public.clientedescuento;
create trigger trg_clientedescuento_historial
  before update on public.clientedescuento
  for each row execute function public.fn_clientedescuento_historial();

-- 3) SEGURIDAD: el robot escribe con service_role. La app (usuarios logueados) solo LEE.
alter table public.clientedescuento           enable row level security;
alter table public.clientedescuento_historial enable row level security;
drop policy if exists clientedescuento_lectura on public.clientedescuento;
create policy clientedescuento_lectura on public.clientedescuento for select to authenticated using (true);

-- 4) LOG: el robot ahora anota de qué archivo es cada corrida
alter table public.cotizador_sync_log add column if not exists fuente text not null default 'cotizador';
