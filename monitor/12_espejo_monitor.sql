-- =====================================================================
-- Monitor en vivo del Espejo CSHP (Supabase kkzo -> SQL Editor -> Run)
-- espejo_ciclos : cada búsqueda de cambios en CSHP (ms, llamadas, freno). El dungeon la grafica.
-- espejo_control: interruptor. Desde el dungeon solo se puede PAUSAR (es público).
--                 Reanudar solo con SQL:  update espejo_control set pausado = false, motivo = null where id = 1;
-- =====================================================================
create table if not exists public.espejo_ciclos (
  id            bigint generated always as identity primary key,
  creado        timestamptz not null default now(),
  pc            text,
  ms            int,           -- ms que tardó CSHP en contestar "qué cambió"
  llamadas      int,           -- llamadas con cambios en ese ciclo
  intervalo_seg int,           -- cada cuánto está buscando (sube solo con el freno)
  freno         boolean not null default false,
  error         text
);
create index if not exists espejo_ciclos_creado on public.espejo_ciclos (creado desc);

create table if not exists public.espejo_control (
  id        int primary key default 1 check (id = 1),
  pausado   boolean not null default false,
  motivo    text,
  cambiado  timestamptz default now()
);
insert into public.espejo_control (id) values (1) on conflict do nothing;

alter table public.espejo_ciclos  enable row level security;
alter table public.espejo_control enable row level security;
drop policy if exists espejo_ciclos_leer on public.espejo_ciclos;
create policy espejo_ciclos_leer on public.espejo_ciclos for select to anon, authenticated using (true);
drop policy if exists espejo_control_leer on public.espejo_control;
create policy espejo_control_leer on public.espejo_control for select to anon, authenticated using (true);

-- Botón "Pausar" del dungeon: solo pausa, nunca reanuda
create or replace function public.espejo_pausar(p_motivo text default null)
returns void language sql security definer set search_path = public as $$
  update public.espejo_control
     set pausado = true, motivo = left(coalesce(nullif(p_motivo, ''), 'Pausado desde el dungeon'), 200), cambiado = now()
   where id = 1;
$$;
revoke all on function public.espejo_pausar(text) from public;
grant execute on function public.espejo_pausar(text) to anon, authenticated;

do $$ begin
  begin alter publication supabase_realtime add table public.espejo_ciclos;  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.espejo_control; exception when duplicate_object then null; end;
end $$;
