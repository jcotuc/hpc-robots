-- Precios: tabla angosta (sin JSON) porque TblDet_ListaPrecios tiene 2.6 M filas. ConsumosCS -> SQL Editor -> Run
drop table if exists public.cshp_listas_precios_det;
create table public.cshp_listas_precios_det (
  clave         text primary key,          -- 'Cod_Lista|SKU'
  cod_lista     int  not null,
  sku           text not null,
  precio        numeric not null,
  cod_moneda    text,
  factor        numeric,
  sincronizado  timestamptz not null default now()
);
create index cshp_lpdet_sku   on public.cshp_listas_precios_det (sku);
create index cshp_lpdet_lista on public.cshp_listas_precios_det (cod_lista, sku);
alter table public.cshp_listas_precios_det enable row level security;
create policy cshp_lpdet_leer on public.cshp_listas_precios_det for select to authenticated using (true);
