-- ============================================================
-- Cs Shield → correos (Supabase ConsumosCS, SQL Editor). Correr DESPUÉS de 01_correos_cola.sql
--
-- Le avisa al supervisor regional del centro del ticket (Central / Oriente / Occidente):
--   1) Ticket nuevo     (llega de Zigo con la sincronización → shield_reports)
--   2) Reasignado       (ticket_responsables_app)  → + el nuevo responsable si tiene correo en shield_contactos
--   3) Pasa a En proceso (ticket_estatus_app)      → + el responsable del proceso si tiene correo
-- Un solo correo por evento con todos en "Para". Si algo falla, NO bloquea Cs Shield (manda alerta).
-- ============================================================

-- 1) Región de un centro (mismos grupos que el resumen ejecutivo de Cs Shield)
create or replace function public.shield_region_de(p_centro text)
returns text language sql immutable as $$
  select case
    when c ~ '(zona 4|\mz4\M|nodus|jutiapa)' then 'Central'
    when c ~ '(quiche|escuintla|chimaltenango|huehuetenango|mazatenango|xela|quetzaltenango)' then 'Occidente'
    when c ~ '(morales|el rancho|rio hondo|coban|peten)' then 'Oriente'
  end
  from (select lower(translate(coalesce(p_centro, ''), 'áéíóúÁÉÍÓÚñÑ', 'aeiouAEIOUnN')) as c) x
$$;

-- 2) A quién le llega por región. Se llena con los supervisores regionales que ya están en aprobadores
--    de garantía (por la región de sus centros). Se puede editar a mano: agregar/quitar correos.
create table if not exists public.shield_correos_region (
  region text not null check (region in ('Central', 'Oriente', 'Occidente', 'TODAS')),
  email  text not null,
  activo boolean not null default true,
  primary key (region, email)
);
alter table public.shield_correos_region enable row level security;

insert into public.shield_correos_region (region, email)
select distinct public.shield_region_de(l.nombre), lower(trim(a.email))
  from public.aprobadores a
  join public.lugares l on l.region_id = a.region_id
 where a.app = 'garantia' and a.tipo = 'regional' and a.activo
   and public.shield_region_de(l.nombre) is not null
on conflict do nothing;

-- 3) Directorio nombre → correo para responsables de Cs Shield (reasignación / "otra persona").
--    Los nombres se comparan sin mayúsculas ni tildes.
create table if not exists public.shield_contactos (
  nombre text primary key,
  email  text not null
);
alter table public.shield_contactos enable row level security;

create or replace function public.shield_norm(p text) returns text language sql immutable as $$
  select regexp_replace(lower(translate(trim(coalesce(p, '')), 'áéíóúÁÉÍÓÚñÑ', 'aeiouAEIOUnN')), '\s+', ' ', 'g')
$$;

create or replace function public.shield_correo_de(p_nombre text) returns text
language sql stable security definer set search_path = public as $$
  select lower(trim(email)) from public.shield_contactos where public.shield_norm(nombre) = public.shield_norm(p_nombre) limit 1
$$;

-- 4) Arma y encola el correo de un evento
create or replace function public.shield_encolar(p_evento text, p_report_id bigint, p_extra jsonb, p_personas text[], p_clave text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  r public.shield_reports%rowtype;
  v_region text;
  v_para text[];
  v_sin_correo text[];
  v_resp text;
begin
  select * into r from public.shield_reports where id = p_report_id;
  if not found then raise exception 'shield_reports % no existe', p_report_id; end if;
  v_region := public.shield_region_de(r.centro);
  select responsable into v_resp from public.ticket_responsables_app where report_id = p_report_id;

  select array_agg(distinct email) into v_para from public.shield_correos_region
   where activo and (region = v_region or region = 'TODAS');
  -- personas del evento (nuevo responsable / responsable del proceso) que tengan correo
  v_para := coalesce(v_para, '{}') || coalesce(array(select public.shield_correo_de(p) from unnest(p_personas) p where public.shield_correo_de(p) is not null), '{}');
  v_sin_correo := array(select p from unnest(p_personas) p where nullif(trim(p), '') is not null and public.shield_correo_de(p) is null);

  if coalesce(array_length(v_para, 1), 0) = 0 then
    perform public.correos_alerta('shield', 'Ticket sin destinatario: centro "' || coalesce(r.centro, '?') || '" sin región o sin supervisor',
      jsonb_build_object('folio', r.folio, 'centro', r.centro, 'evento', p_evento));
    return;
  end if;
  if coalesce(array_length(v_sin_correo, 1), 0) > 0 then
    perform public.correos_alerta('shield', 'Responsable sin correo en shield_contactos: ' || array_to_string(v_sin_correo, ', '),
      jsonb_build_object('folio', r.folio, 'evento', p_evento, 'agregar', 'insert into shield_contactos (nombre, email) values (''<nombre>'', ''<correo>'');'));
  end if;

  perform public.encolar_correo('shield_' || p_evento, v_para,
    jsonb_build_object(
      'folio', r.folio, 'centro', r.centro, 'region', v_region, 'ubicacion', r.ubicacion,
      'tipo', r.tipo, 'criticidad', r.criticidad, 'criticidad_color', r.criticidad_color, 'riesgo', r.riesgo,
      'descripcion', r.descripcion, 'fecha', r.created_at,
      'responsable', coalesce(v_resp, r.responsable), 'ruta', '/shield'
    ) || coalesce(p_extra, '{}'),
    r.folio, p_clave);
end $$;

-- 5) Triggers
-- 5a) Ticket nuevo (la sincronización hace upsert: el INSERT solo pasa con tickets nuevos)
create or replace function public.trg_shield_nuevo_correo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    -- solo tickets abiertos y recientes (evita avalancha si se recarga historial)
    if coalesce(upper(new.estado), '') not in ('CLOSED', 'CANCELLED')
       and coalesce(new.created_at, now()) > now() - interval '3 days' then
      perform public.shield_encolar('nuevo', new.id, '{}', '{}', 'shield_nuevo:' || new.id);
    end if;
  exception when others then
    perform public.correos_alerta('shield', 'No se pudo armar el correo (nuevo): ' || sqlerrm, jsonb_build_object('id', new.id));
  end;
  return new;
end $$;
drop trigger if exists trg_shield_nuevo_correo on public.shield_reports;
create trigger trg_shield_nuevo_correo after insert on public.shield_reports
  for each row execute function public.trg_shield_nuevo_correo();

-- 5b) Reasignado
create or replace function public.trg_shield_reasignado_correo() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_anterior text;
begin
  begin
    if tg_op = 'UPDATE' and public.shield_norm(new.responsable) = public.shield_norm(old.responsable) then return new; end if;
    v_anterior := case when tg_op = 'UPDATE' then old.responsable
                       else (select responsable from public.shield_reports where id = new.report_id) end;
    perform public.shield_encolar('reasignado', new.report_id,
      jsonb_build_object('responsable', new.responsable, 'anterior', v_anterior),
      array[new.responsable],
      'shield_reasignado:' || new.report_id || ':' || md5(coalesce(new.responsable, '') || coalesce(new.updated_at::text, now()::text)));
  exception when others then
    perform public.correos_alerta('shield', 'No se pudo armar el correo (reasignado): ' || sqlerrm, jsonb_build_object('report_id', new.report_id));
  end;
  return new;
end $$;
drop trigger if exists trg_shield_reasignado_correo on public.ticket_responsables_app;
create trigger trg_shield_reasignado_correo after insert or update on public.ticket_responsables_app
  for each row execute function public.trg_shield_reasignado_correo();

-- 5c) Pasa a En proceso
create or replace function public.trg_shield_en_proceso_correo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if new.estatus <> 'EN_PROCESO' or (tg_op = 'UPDATE' and old.estatus = 'EN_PROCESO') then return new; end if;
    perform public.shield_encolar('en_proceso', new.report_id,
      jsonb_build_object('nota', new.nota, 'responsable_proceso', new.responsable_proceso,
                         'responsable_tipo', new.responsable_tipo, 'por', new.updated_by),
      case when new.responsable_tipo = 'EXTERNO' then '{}'::text[] else array[new.responsable_proceso] end,
      'shield_en_proceso:' || new.report_id || ':' || md5(coalesce(new.updated_at::text, now()::text)));
  exception when others then
    perform public.correos_alerta('shield', 'No se pudo armar el correo (en proceso): ' || sqlerrm, jsonb_build_object('report_id', new.report_id));
  end;
  return new;
end $$;
drop trigger if exists trg_shield_en_proceso_correo on public.ticket_estatus_app;
create trigger trg_shield_en_proceso_correo after insert or update of estatus on public.ticket_estatus_app
  for each row execute function public.trg_shield_en_proceso_correo();

-- 6) Recordatorio diario: tickets con más de 7 días, abiertos en Zigo y PENDIENTES en Cs Shield
--    (sin estatus o en PENDIENTE; no incluye En proceso ni Bloqueada). Un correo por región con la lista.
--    Lo llama el robot de correos en cada corrida; sale una vez al día, de lunes a sábado desde las 7:30.
create or replace function public.shield_encolar_vencidos(p_dias int default 7)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_ahora timestamp := now() at time zone 'America/Guatemala';
  v_hoy   text := to_char(now() at time zone 'America/Guatemala', 'YYYY-MM-DD');
  g record;
  v_para text[];
  v_n int := 0;
begin
  if extract(isodow from v_ahora) = 7 or v_ahora::time < time '07:30' then return 0; end if;
  -- ya se generó hoy
  if exists (select 1 from public.correos_cola where clave like 'shield_vencidos:%:' || v_hoy) then return 0; end if;

  for g in
    select public.shield_region_de(r.centro) as region,
           jsonb_agg(jsonb_build_object(
             'folio', r.folio, 'centro', r.centro, 'ubicacion', r.ubicacion, 'riesgo', r.riesgo,
             'criticidad', r.criticidad, 'criticidad_color', r.criticidad_color,
             'responsable', coalesce(ra.responsable, r.responsable),
             'dias', (v_ahora::date - (r.created_at at time zone 'America/Guatemala')::date),
             'estatus', coalesce(e.estatus, 'PENDIENTE'))
             order by r.created_at) as tickets,
           count(*) as total
      from public.shield_reports r
      left join public.ticket_estatus_app e on e.report_id = r.id
      left join public.ticket_responsables_app ra on ra.report_id = r.id
     where coalesce(upper(r.estado), '') not in ('CLOSED', 'CANCELLED')
       and coalesce(e.estatus, 'PENDIENTE') = 'PENDIENTE'
       and r.created_at < now() - make_interval(days => p_dias)
       and public.shield_region_de(r.centro) is not null
     group by 1
  loop
    select array_agg(distinct email) into v_para from public.shield_correos_region
     where activo and (region = g.region or region = 'TODAS');
    if coalesce(array_length(v_para, 1), 0) = 0 then continue; end if;
    perform public.encolar_correo('shield_vencidos', v_para,
      jsonb_build_object('region', g.region, 'dias', p_dias, 'total', g.total, 'tickets', g.tickets, 'fecha', now(), 'ruta', '/shield'),
      'Vencidos ' || g.region, 'shield_vencidos:' || g.region || ':' || v_hoy);
    v_n := v_n + 1;
  end loop;
  return v_n;
exception when others then
  perform public.correos_alerta('shield', 'No se pudo armar el recordatorio de vencidos: ' || sqlerrm, '{}');
  return 0;
end $$;
revoke execute on function public.shield_encolar_vencidos(int) from public, anon, authenticated;
grant execute on function public.shield_encolar_vencidos(int) to service_role;

-- ------------------------------------------------------------
-- Revisar a quién le llega por región (editar si hace falta):
--   select * from shield_correos_region order by region, email;
--   insert into shield_correos_region (region, email) values ('Oriente', 'correo@hpc.com.gt');
--   update shield_correos_region set activo = false where email = 'correo@hpc.com.gt';
--   insert into shield_correos_region (region, email) values ('TODAS', 'jcotuc@hpc.com.gt');   -- copia de todo
-- ¿Algún centro sin región?
--   select distinct centro, shield_region_de(centro) from shield_reports order by 2 nulls first, 1;
-- Directorio de responsables:
--   insert into shield_contactos (nombre, email) values ('Nombre Apellido', 'correo@hpc.com.gt');
