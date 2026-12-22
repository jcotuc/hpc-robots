-- Catálogos de CSHP -> ConsumosCS (los llena el Espejo 1 vez al día). ConsumosCS -> SQL Editor -> Run
-- clave = llave primaria de CSHP · datos = todas las columnas de la tabla tal cual (jsonb)
create table if not exists public.cshp_articulos (            -- Tbl_Articulo
  clave text primary key, sku text, nombre text, datos jsonb, sincronizado timestamptz not null default now());
create index if not exists cshp_articulos_sku    on public.cshp_articulos (sku);
create index if not exists cshp_articulos_nombre on public.cshp_articulos (lower(nombre));

create table if not exists public.cshp_listas_precios (       -- Tbl_ListaPrecios
  clave text primary key, cod_lista text, nombre text, datos jsonb, sincronizado timestamptz not null default now());

create table if not exists public.cshp_listas_precios_det (   -- TblDet_ListaPrecios
  clave text primary key, cod_lista text, sku text, precio numeric, datos jsonb, sincronizado timestamptz not null default now());
create index if not exists cshp_lpdet_sku   on public.cshp_listas_precios_det (sku);
create index if not exists cshp_lpdet_lista on public.cshp_listas_precios_det (cod_lista, sku);

alter table public.cshp_articulos          enable row level security;
alter table public.cshp_listas_precios     enable row level security;
alter table public.cshp_listas_precios_det enable row level security;
drop policy if exists cshp_articulos_leer on public.cshp_articulos;
create policy cshp_articulos_leer on public.cshp_articulos for select to authenticated using (true);
drop policy if exists cshp_lp_leer on public.cshp_listas_precios;
create policy cshp_lp_leer on public.cshp_listas_precios for select to authenticated using (true);
drop policy if exists cshp_lpdet_leer on public.cshp_listas_precios_det;
create policy cshp_lpdet_leer on public.cshp_listas_precios_det for select to authenticated using (true);
