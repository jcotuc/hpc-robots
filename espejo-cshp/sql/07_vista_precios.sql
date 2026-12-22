-- Vista lista para Lovable: 1 fila por SKU con los precios CON IVA (x 1.12) y SIN IVA.
-- Fuente: CSHP (tablas cshp_*). NO toca ni lee la tabla cotizador. ConsumosCS -> SQL Editor -> Run
create or replace view public.cshp_precios with (security_invoker = true) as
select a.sku,
       a.nombre,
       a.datos->>'Cod_Grupo'                                                  as cod_grupo,
       round(max(d.precio) filter (where d.cod_lista = 2)  * 1.12, 2)          as precio_sugerido,   -- 05 Sugerido de Venta
       round(max(d.precio) filter (where d.cod_lista = 6)  * 1.12, 2)          as precio_minimo,     -- 04 Mínimo de Venta
       round(max(d.precio) filter (where d.cod_lista = 31) * 1.12, 2)          as precio_canal,      -- Canal Ferretero
       round(max(d.precio) filter (where d.cod_lista = 3)  * 1.12, 2)          as precio_nasa,       -- Canal NASA (= Cemaco / AKI)
       max(d.precio) filter (where d.cod_lista = 2)                            as sugerido_sin_iva,
       max(d.precio) filter (where d.cod_lista = 6)                            as minimo_sin_iva,
       max(d.precio) filter (where d.cod_lista = 31)                           as canal_sin_iva,
       max(d.precio) filter (where d.cod_lista = 3)                            as nasa_sin_iva,
       max(d.sincronizado)                                                     as actualizado
from public.cshp_articulos a
join public.cshp_listas_precios_det d on d.sku = a.sku
group by a.sku, a.nombre, a.datos->>'Cod_Grupo';
