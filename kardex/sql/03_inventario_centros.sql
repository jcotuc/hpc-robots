-- =====================================================================
-- Inventario de TODOS los centros desde Kardex (Supabase ConsumosCS, SQL Editor; se puede re-correr)
-- NO toca rep_existencias (Nodus, solicitudes de técnicos, KB, cuarentena): eso sigue igual.
--  inv_bodegas     catálogo: el robot registra solo cada código que ve en WMS; tú eliges cuáles se cargan (activa)
--  inv_existencias foto por bodega + SKU + ubicación (la misma ubicación puede existir en varias bodegas)
--  inv_kardex_aplicar(carga) reemplaza la foto de cada bodega activa con lo que trajo Kardex
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.inv_bodegas (
  codigo text PRIMARY KEY,                 -- código WMS, ej. B801
  nombre text,                             -- ej. "Nodus · Zona 6"
  centro text,                             -- centro de servicio (catálogo de 14), null si no es de un centro
  tipo text CHECK (tipo IN ('centro','tecnico','otra')),
  activa boolean NOT NULL DEFAULT false,   -- true = se carga su inventario
  filas_vistas int,                        -- filas en la última lectura de Kardex
  filas_aplicadas int,                     -- filas en la última foto aplicada
  visto_en timestamptz,
  aplicado_en timestamptz,
  notas text
);
INSERT INTO public.inv_bodegas (codigo, nombre, centro, tipo, activa)
VALUES ('B801', 'Nodus · Zona 6', 'Nodus', 'centro', true)
ON CONFLICT (codigo) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.inv_existencias (
  bodega text NOT NULL REFERENCES public.inv_bodegas(codigo),
  sku text NOT NULL,
  ubicacion text NOT NULL,
  descripcion text,
  existencia numeric NOT NULL,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bodega, sku, ubicacion)
);
CREATE INDEX IF NOT EXISTS inv_existencias_sku ON public.inv_existencias (sku);

GRANT ALL ON public.inv_bodegas, public.inv_existencias TO service_role;
GRANT SELECT ON public.inv_bodegas, public.inv_existencias TO authenticated;
ALTER TABLE public.inv_bodegas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inv_existencias ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inv_bodegas_ver ON public.inv_bodegas;
CREATE POLICY inv_bodegas_ver ON public.inv_bodegas FOR SELECT TO authenticated USING (public.rep_es_bodega(auth.uid()));
DROP POLICY IF EXISTS inv_existencias_ver ON public.inv_existencias;
CREATE POLICY inv_existencias_ver ON public.inv_existencias FOR SELECT TO authenticated USING (public.rep_es_bodega(auth.uid()));

-- Vista para la app: existencias con el nombre y centro de la bodega
CREATE OR REPLACE VIEW public.inv_existencias_v WITH (security_invoker = true) AS
SELECT e.bodega, b.nombre AS bodega_nombre, b.centro, e.sku, e.descripcion, e.ubicacion, e.existencia, e.actualizado_en
  FROM public.inv_existencias e JOIN public.inv_bodegas b ON b.codigo = e.bodega;
GRANT SELECT ON public.inv_existencias_v TO authenticated, service_role;

-- El robot registra qué bodegas vio y cuántas filas trajo cada una (las nuevas quedan inactivas)
CREATE OR REPLACE FUNCTION public.inv_registrar_bodegas(_conteo jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' THEN RAISE EXCEPTION 'Solo el robot'; END IF;
  INSERT INTO public.inv_bodegas (codigo, filas_vistas, visto_en)
  SELECT upper(btrim(k)), (v #>> '{}')::int, now() FROM jsonb_each(_conteo) AS j(k, v)
   WHERE btrim(k) <> ''
  ON CONFLICT (codigo) DO UPDATE SET filas_vistas = EXCLUDED.filas_vistas, visto_en = now();
END $$;

-- Reemplaza la foto de cada bodega activa con la carga. Seguridad por bodega:
-- si trae menos de kardex_min_pct % de las filas de su foto anterior, esa bodega NO se toca.
CREATE OR REPLACE FUNCTION public.inv_kardex_aplicar(_carga_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_min_pct numeric := coalesce((SELECT (valor #>> '{}')::numeric FROM public.rep_config WHERE clave = 'kardex_min_pct'), 80);
  b record; v_n int; v_res jsonb := '[]'::jsonb; v_estado text;
BEGIN
  IF coalesce(auth.role(),'') <> 'service_role' THEN RAISE EXCEPTION 'Solo el robot'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('inv_kardex_aplicar'));
  IF NOT EXISTS (SELECT 1 FROM public.rep_kardex_cargas WHERE id = _carga_id AND origen = 'kardex') THEN
    RAISE EXCEPTION 'La carga % no existe o no viene de Kardex', _carga_id;
  END IF;

  FOR b IN SELECT * FROM public.inv_bodegas WHERE activa ORDER BY codigo LOOP
    SELECT count(*) INTO v_n FROM (
      SELECT 1 FROM public.rep_kardex_existencias
       WHERE carga_id = _carga_id AND upper(btrim(coalesce(bodega,''))) = b.codigo
       GROUP BY upper(btrim(sku)), upper(btrim(ubicacion))) t;
    IF v_n = 0 OR (coalesce(b.filas_aplicadas, 0) > 0 AND v_n < b.filas_aplicadas * v_min_pct / 100.0) THEN
      v_estado := 'omitida';
    ELSE
      DELETE FROM public.inv_existencias WHERE bodega = b.codigo;
      INSERT INTO public.inv_existencias (bodega, sku, ubicacion, descripcion, existencia, actualizado_en)
      SELECT b.codigo, upper(btrim(sku)), upper(btrim(ubicacion)), max(descripcion), sum(existencia), now()
        FROM public.rep_kardex_existencias
       WHERE carga_id = _carga_id AND upper(btrim(coalesce(bodega,''))) = b.codigo
       GROUP BY 2, 3;
      UPDATE public.inv_bodegas SET filas_aplicadas = v_n, aplicado_en = now() WHERE codigo = b.codigo;
      v_estado := 'aplicada';
    END IF;
    v_res := v_res || jsonb_build_object('bodega', b.codigo, 'nombre', b.nombre, 'filas', v_n,
                                         'anterior', b.filas_aplicadas, 'estado', v_estado);
  END LOOP;
  RETURN jsonb_build_object('bodegas', v_res,
    'aplicadas', (SELECT count(*) FROM jsonb_array_elements(v_res) x WHERE x->>'estado' = 'aplicada'),
    'omitidas',  (SELECT count(*) FROM jsonb_array_elements(v_res) x WHERE x->>'estado' = 'omitida'));
END $$;

REVOKE ALL ON FUNCTION public.inv_registrar_bodegas(jsonb), public.inv_kardex_aplicar(bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inv_registrar_bodegas(jsonb), public.inv_kardex_aplicar(bigint) TO service_role;
