-- =====================================================================
-- Espejo CSHP -> Supabase ConsumosCS (buzvogvkfdrlhboyndzy)
-- Copia de SOLO LECTURA de las llamadas de servicio de CSHP.
-- La llena el robot hpc-robots\espejo-cshp (service_role). Las apps solo leen.
-- Correr UNA vez en: Supabase ConsumosCS -> SQL Editor -> Run
-- =====================================================================

-- 1) Llamadas (cabecera = Tbl_LlamadaServ)
create table if not exists public.cshp_llamadas (
  num_documento    text primary key,          -- Llamada WMS (LLS21-..., LLM21-...)
  cod_tipo         int,
  cod_empresa      text,
  doc_sap          text,                       -- Llamada SAP
  fecha            timestamptz,
  fecha_reg        timestamptz,
  fecha_recep      timestamptz,
  fecha_cierre     timestamptz,
  cod_centro       text,                       -- HPCS012...
  cod_status       text,                       -- status ACTUAL
  sku              text,
  articulo         text,
  cantidad         numeric,
  cod_cliente      text,
  cliente_nombre   text,
  nit              text,
  telefono         text,
  origen           text,
  tipo_ingreso     text,
  cod_tipologia    text,
  ubic_tecnico     text,
  reingreso        boolean,
  reclamo_hh       text,
  modo_reparacion  text,
  t_guia_recep     text,
  guia_recep       text,
  t_guia_envio     text,
  guia_envio       text,
  cod_razon_cierre text,
  comentario       text,                       -- trae DPI/direcciones: NUNCA exponer en el tracking
  resolucion       text,
  abierta          boolean generated always as (cod_status is distinct from '-1') stored,
  sincronizado     timestamptz not null default now()
);
create index if not exists cshp_llamadas_centro_status on public.cshp_llamadas (cod_centro, cod_status);
create index if not exists cshp_llamadas_abiertas      on public.cshp_llamadas (cod_centro, cod_status) where abierta;
create index if not exists cshp_llamadas_doc_sap       on public.cshp_llamadas (doc_sap);
create index if not exists cshp_llamadas_fecha         on public.cshp_llamadas (fecha desc);
create index if not exists cshp_llamadas_sku           on public.cshp_llamadas (sku);

-- 2) Historial de status (TblLog_LlamadaServ)
create table if not exists public.cshp_llamadas_log (
  num_documento  text not null,
  idx            int  not null,
  cod_tipo       int,
  tipo_log       int,
  cod_status     text,
  fecha          timestamptz,
  observaciones  text,
  usuario        text,
  sincronizado   timestamptz not null default now(),
  primary key (num_documento, idx)
);
create index if not exists cshp_log_fecha on public.cshp_llamadas_log (fecha desc);

-- 3) Catálogos
create table if not exists public.cshp_status (
  cod_status      text primary key,
  nombre          text,
  status          text,
  siguientes      text,
  cod_status_web  text,
  nombre_web      text                         -- nombre pensado para el cliente (tracking)
);
create table if not exists public.cshp_centros (
  cod_centro text primary key,                 -- sin columnas de passwords, a propósito
  nombre     text,
  direccion  text,
  telefono   text,
  horario    text
);

-- 4) Estado de la sincronización (una fila): la app muestra "actualizado hace X s"
create table if not exists public.cshp_sync_estado (
  id            int primary key default 1 check (id = 1),
  ultima_sync   timestamptz,
  marca_log     text,                          -- última Fecha del log ya copiada (hora CSHP)
  pc            text,
  llamadas      int,
  error         text,
  actualizado   timestamptz default now()
);
insert into public.cshp_sync_estado (id) values (1) on conflict do nothing;

-- 5) Botón "Actualizar": la app pide, el robot atiende en 1-3 s
create table if not exists public.cshp_refrescar (
  id          bigint generated always as identity primary key,
  llamada     text not null,                   -- Llamada WMS o número SAP
  pedido_por  uuid default auth.uid(),
  creado      timestamptz not null default now(),
  atendido    timestamptz,
  resultado   text
);
create index if not exists cshp_refrescar_pend on public.cshp_refrescar (creado) where atendido is null;

-- 6) Conteo de abiertas por centro y status (pantalla de técnicos)
create or replace view public.cshp_conteo_status with (security_invoker = true) as
select l.cod_centro,
       c.nombre                       as centro,
       l.cod_status,
       s.nombre                       as status,
       count(*)                       as llamadas,
       min(l.fecha)                   as mas_antigua,
       round(avg(extract(epoch from now() - l.fecha) / 86400)::numeric, 1) as dias_promedio
from public.cshp_llamadas l
left join public.cshp_centros c on c.cod_centro = l.cod_centro
left join public.cshp_status  s on s.cod_status = l.cod_status
where l.abierta
group by l.cod_centro, c.nombre, l.cod_status, s.nombre;

-- 7) Seguridad: solo usuarios con sesión en la app leen. anon no ve nada directo.
alter table public.cshp_llamadas     enable row level security;
alter table public.cshp_llamadas_log enable row level security;
alter table public.cshp_status       enable row level security;
alter table public.cshp_centros      enable row level security;
alter table public.cshp_sync_estado  enable row level security;
alter table public.cshp_refrescar    enable row level security;

drop policy if exists cshp_llamadas_leer on public.cshp_llamadas;
create policy cshp_llamadas_leer on public.cshp_llamadas for select to authenticated using (true);
drop policy if exists cshp_log_leer on public.cshp_llamadas_log;
create policy cshp_log_leer on public.cshp_llamadas_log for select to authenticated using (true);
drop policy if exists cshp_status_leer on public.cshp_status;
create policy cshp_status_leer on public.cshp_status for select to authenticated using (true);
drop policy if exists cshp_centros_leer on public.cshp_centros;
create policy cshp_centros_leer on public.cshp_centros for select to authenticated using (true);
drop policy if exists cshp_sync_leer on public.cshp_sync_estado;
create policy cshp_sync_leer on public.cshp_sync_estado for select to authenticated using (true);
drop policy if exists cshp_refrescar_pedir on public.cshp_refrescar;
create policy cshp_refrescar_pedir on public.cshp_refrescar for insert to authenticated with check (true);
drop policy if exists cshp_refrescar_ver on public.cshp_refrescar;
create policy cshp_refrescar_ver on public.cshp_refrescar for select to authenticated using (pedido_por = auth.uid());

-- 8) Realtime: la pantalla se actualiza sola
do $$ begin
  begin alter publication supabase_realtime add table public.cshp_llamadas;    exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.cshp_sync_estado; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.cshp_refrescar;   exception when duplicate_object then null; end;
end $$;

-- 9) Tracking de clientes (fase 3, ya queda listo): llamada + teléfono o NIT.
--    Devuelve SOLO datos seguros (sin comentario, sin DPI, sin observaciones).
create or replace function public.cshp_tracking(p_llamada text, p_dato text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ll   text := upper(trim(coalesce(p_llamada, '')));
  v_dig  text := regexp_replace(coalesce(p_dato, ''), '\D', '', 'g');
  v_nit  text := upper(regexp_replace(coalesce(p_dato, ''), '[^0-9A-Za-z]', '', 'g'));
  r      public.cshp_llamadas;
begin
  if length(v_ll) < 5 or length(v_nit) < 5 then return null; end if;
  select * into r from public.cshp_llamadas l
   where (l.num_documento = v_ll or l.doc_sap = v_ll)
     and (   (length(v_dig) >= 8 and regexp_replace(coalesce(l.telefono, ''), '\D', '', 'g') like '%' || right(v_dig, 8) || '%')
          or upper(regexp_replace(coalesce(l.nit, ''), '[^0-9A-Za-z]', '', 'g')) = v_nit)
   limit 1;
  if not found then return null; end if;
  return json_build_object(
    'llamada',      r.num_documento,
    'llamada_sap',  r.doc_sap,
    'ingreso',      r.fecha,
    'cierre',       r.fecha_cierre,
    'producto',     r.articulo,
    'centro',       (select c.nombre from public.cshp_centros c where c.cod_centro = r.cod_centro),
    'estado',       case when r.cod_status = '-1' then 'Finalizada'
                         else coalesce((select nullif(s.nombre_web, '') from public.cshp_status s where s.cod_status = r.cod_status), 'En proceso') end,
    'historial',    coalesce((
        select json_agg(json_build_object('fecha', h.fecha, 'estado', h.estado) order by h.fecha)
        from (select g.fecha,
                     case when g.cod_status = '-1' then 'Finalizada'
                          else coalesce((select nullif(s.nombre_web, '') from public.cshp_status s where s.cod_status = g.cod_status), 'En proceso') end as estado
              from public.cshp_llamadas_log g where g.num_documento = r.num_documento) h), '[]'::json),
    'actualizado',  (select ultima_sync from public.cshp_sync_estado where id = 1)
  );
end $$;
revoke all on function public.cshp_tracking(text, text) from public;
grant execute on function public.cshp_tracking(text, text) to anon, authenticated;
