-- Agrega Último Costo (lista 5) AL FINAL de la vista cshp_precios (no cambia tablas ni columnas existentes).
-- BASE: cshp_listas_precios_det.precio guarda el valor de CSHP tal cual = SIN IVA (validado: pantalla CSHP = crudo x 1.12).
create or replace view public.cshp_precios with (security_invoker = true) as
select a.sku,
       a.nombre,
       a.datos->>'Cod_Grupo'                                                  as cod_grupo,
       round(max(d.precio) filter (where d.cod_lista = 2)  * 1.12, 2)          as precio_sugerido,
       round(max(d.precio) filter (where d.cod_lista = 6)  * 1.12, 2)          as precio_minimo,
       round(max(d.precio) filter (where d.cod_lista = 31) * 1.12, 2)          as precio_canal,
       round(max(d.precio) filter (where d.cod_lista = 3)  * 1.12, 2)          as precio_nasa,
       max(d.precio) filter (where d.cod_lista = 2)                            as sugerido_sin_iva,
       max(d.precio) filter (where d.cod_lista = 6)                            as minimo_sin_iva,
       max(d.precio) filter (where d.cod_lista = 31)                           as canal_sin_iva,
       max(d.precio) filter (where d.cod_lista = 3)                            as nasa_sin_iva,
       max(d.sincronizado)                                                     as actualizado,
       round(max(d.precio) filter (where d.cod_lista = 5) * 1.12, 2)           as ultimo_costo,          -- CON IVA (lo que muestra CSHP / factura)
       max(d.precio) filter (where d.cod_lista = 5)                            as ultimo_costo_sin_iva   -- tal cual de CSHP
from public.cshp_articulos a
join public.cshp_listas_precios_det d on d.sku = a.sku
group by a.sku, a.nombre, a.datos->>'Cod_Grupo';
