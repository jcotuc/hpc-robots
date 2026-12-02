-- =====================================================================
-- Tracking de clientes: nombres amigables por status (ConsumosCS -> SQL Editor -> Run)
-- El robot actualiza cshp_status pero NO toca nombre_cliente (el upsert solo escribe sus columnas).
-- Revisar/ajustar los textos con el equipo antes de publicar /tracking.
-- =====================================================================
alter table public.cshp_status add column if not exists nombre_cliente text;

update public.cshp_status s set nombre_cliente = m.txt
from (values
  ('-3',  'Recibido'),
  ('-2',  'Recibido'),
  ('1',   'En revisión técnica'),
  ('101', 'En camino al centro de servicio'),
  ('102', 'Esperando repuesto'),
  ('103', 'Preparando cotización'),
  ('104', 'Pendiente de tu autorización'),
  ('105', 'Esperando repuesto'),
  ('106', 'En camino de regreso'),
  ('107', 'Listo para entregar'),
  ('108', 'Finalizando reparación'),
  ('109', 'En revisión técnica'),
  ('110', 'Resuelto por garantía'),
  ('111', 'En revisión de garantía'),
  ('112', 'En revisión de garantía'),
  ('113', 'En proceso'),
  ('114', 'En reparación'),
  ('115', 'En reparación'),
  ('116', 'Cotización no aceptada'),
  ('117', 'Cotización lista, te contactaremos'),
  ('118', 'Autorización no aceptada'),
  ('2',   'Listo para entregar'),
  ('3',   'Devolución autorizada'),
  ('4',   'Resuelto por garantía'),
  ('5',   'En revisión técnica'),
  ('6',   'En proceso'),
  ('7',   'Reparado'),
  ('8',   'Listo para entregar'),
  ('-1',  'Finalizada')
) as m(cod, txt)
where s.cod_status = m.cod;

-- La función usa: nombre_cliente -> nombre_web -> 'En proceso'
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
    'llamada',     r.num_documento,
    'llamada_sap', r.doc_sap,
    'ingreso',     r.fecha,
    'cierre',      r.fecha_cierre,
    'producto',    r.articulo,
    'centro',      (select c.nombre from public.cshp_centros c where c.cod_centro = r.cod_centro),
    'estado',      (select coalesce(nullif(s.nombre_cliente, ''), nullif(s.nombre_web, ''), 'En proceso')
                    from public.cshp_status s where s.cod_status = r.cod_status),
    'historial',   coalesce((
        select json_agg(json_build_object('fecha', g.fecha,
                 'estado', coalesce((select coalesce(nullif(s.nombre_cliente, ''), nullif(s.nombre_web, ''))
                                     from public.cshp_status s where s.cod_status = g.cod_status), 'En proceso'))
               order by g.fecha)
        from public.cshp_llamadas_log g where g.num_documento = r.num_documento), '[]'::json),
    'actualizado', (select ultima_sync from public.cshp_sync_estado where id = 1)
  );
end $$;
revoke all on function public.cshp_tracking(text, text) from public;
grant execute on function public.cshp_tracking(text, text) to anon, authenticated;
