-- Contramedidas del Espejo (ConsumosCS -> SQL Editor -> Run)
-- pausado = true  -> el robot deja de tocar CSHP en su siguiente ciclo (interruptor remoto)
alter table public.cshp_sync_estado add column if not exists pausado       boolean not null default false;
alter table public.cshp_sync_estado add column if not exists ms_ultimo     int;      -- ms que tardó en CSHP la última búsqueda
alter table public.cshp_sync_estado add column if not exists intervalo_seg int;      -- cada cuánto está buscando (sube solo si CSHP va lento)
-- Apagar:   update public.cshp_sync_estado set pausado = true  where id = 1;
-- Encender: update public.cshp_sync_estado set pausado = false where id = 1;
