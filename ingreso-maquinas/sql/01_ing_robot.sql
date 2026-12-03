-- Robot de ingreso de máquinas de Logística (hpc-robots/ingreso-maquinas) · Supabase ConsumosCS
-- Correr en Supabase → SQL Editor del proyecto ConsumosCS (buzvogvkfdrlhboyndzy). Se puede volver a correr.
--
-- Agrega a ing_maquinas (página /ingreso/logistica) lo que necesita el robot:
--   estado        pendiente → hecho | error   (omitido = registrado antes del robot, ya se hizo a mano)
--   pasos hechos  comentario_cshp_en, status_cshp_en, impreso_en: un reintento sigue donde quedó y nunca repite un paso
--   reserva       robot_tomado_por / robot_tomado_en: dos corridas no toman el mismo ingreso
--   cod_centro    centro de la llamada (espejo cshp_llamadas), para escalar a otros centros
-- Interruptor del robot: ing_config.robot_activo (arranca APAGADO).

alter table public.ing_maquinas
  add column if not exists estado text not null default 'pendiente',
  add column if not exists error_motivo text,
  add column if not exists cod_centro text,
  add column if not exists robot_tomado_por text,
  add column if not exists robot_tomado_en timestamptz,
  add column if not exists robot_intentos integer not null default 0,
  add column if not exists comentario_cshp_en timestamptz,
  add column if not exists status_cshp_en timestamptz,
  add column if not exists impreso_en timestamptz,
  add column if not exists procesado_en timestamptz;

-- Solo la primera vez: lo registrado antes del robot ya se hizo a mano en CSHP → omitido (el robot no lo toca)
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ing_maquinas_estado_chk') then
    update public.ing_maquinas
       set estado = 'omitido', error_motivo = 'Registrado antes del robot (se hizo a mano en CSHP)'
     where estado = 'pendiente';
    alter table public.ing_maquinas
      add constraint ing_maquinas_estado_chk check (estado in ('pendiente', 'hecho', 'error', 'omitido'));
  end if;
end $$;

-- Al crear desde la app: siempre entra como pendiente (el usuario no puede marcarlo hecho) + centro desde el espejo
create or replace function public.ing_maquinas_al_crear() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    new.estado := 'pendiente';
    new.error_motivo := null;
    new.robot_tomado_por := null;
    new.robot_tomado_en := null;
    new.robot_intentos := 0;
    new.comentario_cshp_en := null;
    new.status_cshp_en := null;
    new.impreso_en := null;
    new.procesado_en := null;
  end if;
  new.llamada := upper(btrim(new.llamada));
  if new.cod_centro is null then
    select l.cod_centro into new.cod_centro from public.cshp_llamadas l where l.num_documento = new.llamada limit 1;
  end if;
  return new;
end $$;
revoke all on function public.ing_maquinas_al_crear() from public, anon, authenticated;
drop trigger if exists ing_maquinas_al_crear on public.ing_maquinas;
create trigger ing_maquinas_al_crear before insert on public.ing_maquinas
  for each row execute function public.ing_maquinas_al_crear();

-- Una misma llamada no se ingresa dos veces (mientras esté pendiente o ya hecha)
create unique index if not exists ing_maquinas_llamada_uidx
  on public.ing_maquinas (llamada) where estado in ('pendiente', 'hecho');
create index if not exists ing_maquinas_pendientes_idx
  on public.ing_maquinas (created_at) where estado = 'pendiente';

-- Interruptor del robot (solo service_role: sin políticas RLS)
create table if not exists public.ing_config (
  clave text primary key,
  valor jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.ing_config enable row level security;
revoke all on public.ing_config from anon, authenticated;
grant all on public.ing_config to service_role;
insert into public.ing_config (clave, valor) values ('robot_activo', 'false') on conflict (clave) do nothing;

-- ── Comandos útiles ─────────────────────────────────────────────────────────
-- Encender / apagar:   update public.ing_config set valor = 'true',  updated_at = now() where clave = 'robot_activo';
--                      update public.ing_config set valor = 'false', updated_at = now() where clave = 'robot_activo';
-- Reintentar uno:      update public.ing_maquinas set estado = 'pendiente', error_motivo = null where llamada = 'LLS21-XXXXXX' and estado = 'error';
-- Ver cómo van:        select llamada, estado, error_motivo, comentario_cshp_en, status_cshp_en, impreso_en, created_at
--                        from public.ing_maquinas order by created_at desc limit 30;
