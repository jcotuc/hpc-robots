-- =====================================================================
-- LLAMADAGUIA en Supabase **ConsumosCS** (fuente: Insumo Numero Llamada-Guia.xlsx de Team BI)
-- Correr completo en ConsumosCS -> SQL Editor. Lo llena el robot hpc-robots\cotizador
-- El reporte trae una ventana de fechas (hoy ~sep a la fecha): las llamadas que salen de la ventana
-- quedan con en_reporte = false (no se borran).
-- =====================================================================

-- 1) TABLA: una fila por llamada (Num_Documento único)
create table if not exists public.llamadaguia (
  num_documento   text primary key,             -- LLS21-544768
  fecha           date,
  doc_sap         text,                         -- 1618880
  guia_recepcion  text,                         -- ZG26J00000003 (vacío si aún no tiene guía)
  num_guia        text,                         -- ZG26J00000003-001
  guia_corta      text,                         -- ZG26J00000003
  referencia01    text,                         -- hoy = DocSAP
  referencia02    text,                         -- RH741-000962
  en_reporte      boolean not null default true,
  fecha_reporte   timestamptz,
  actualizado_en  timestamptz not null default now()
);
create index if not exists llamadaguia_doc_sap_idx    on public.llamadaguia (doc_sap);
create index if not exists llamadaguia_guia_corta_idx on public.llamadaguia (guia_corta);
create index if not exists llamadaguia_num_guia_idx   on public.llamadaguia (num_guia);
create index if not exists llamadaguia_fecha_idx      on public.llamadaguia (fecha);

-- 2) HISTORIAL: cuándo se le asignó / cambió la guía
create table if not exists public.llamadaguia_historial (
  id              bigint generated always as identity primary key,
  num_documento   text not null references public.llamadaguia(num_documento) on delete cascade,
  campo           text not null,
  valor_anterior  text,
  valor_nuevo     text,
  cambiado_en     timestamptz not null default now()
);
create index if not exists llamadaguia_hist_idx on public.llamadaguia_historial (num_documento, cambiado_en desc);

create or replace function public.fn_llamadaguia_historial()
returns trigger language plpgsql as $$
begin
  if new.guia_recepcion is distinct from old.guia_recepcion then insert into llamadaguia_historial(num_documento,campo,valor_anterior,valor_nuevo) values (new.num_documento,'guia_recepcion',old.guia_recepcion,new.guia_recepcion); end if;
  if new.num_guia       is distinct from old.num_guia       then insert into llamadaguia_historial(num_documento,campo,valor_anterior,valor_nuevo) values (new.num_documento,'num_guia',old.num_guia,new.num_guia); end if;
  if new.referencia02   is distinct from old.referencia02   then insert into llamadaguia_historial(num_documento,campo,valor_anterior,valor_nuevo) values (new.num_documento,'referencia02',old.referencia02,new.referencia02); end if;
  if new.en_reporte     is distinct from old.en_reporte     then insert into llamadaguia_historial(num_documento,campo,valor_anterior,valor_nuevo) values (new.num_documento,'en_reporte',old.en_reporte::text,new.en_reporte::text); end if;
  new.actualizado_en := now();
  return new;
end $$;

drop trigger if exists trg_llamadaguia_historial on public.llamadaguia;
create trigger trg_llamadaguia_historial
  before update on public.llamadaguia
  for each row execute function public.fn_llamadaguia_historial();

-- 3) SEGURIDAD: el robot escribe con service_role. La app (usuarios logueados) solo LEE.
alter table public.llamadaguia           enable row level security;
alter table public.llamadaguia_historial enable row level security;
drop policy if exists llamadaguia_lectura on public.llamadaguia;
create policy llamadaguia_lectura on public.llamadaguia for select to authenticated using (true);
