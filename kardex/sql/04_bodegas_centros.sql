-- =====================================================================
-- Bodegas de los centros de servicio (fuente: tabla de bodegas WMS/SAP de Joshua, nov-2026)
-- Correr DESPUÉS de 03_inventario_centros.sql. Se puede re-correr.
-- Fuera a propósito: Zona 5 (B008), Técnicos Zona 5 (B003), Reu (B020), Tienda (B011),
-- Bodega CDG (B001), Importaciones CS (B031) y todas las bodegas de técnicos (TB...).
-- Centro = nombre del catálogo compartido de 14 centros (el mismo del dungeon).
-- =====================================================================
ALTER TABLE public.inv_bodegas ADD COLUMN IF NOT EXISTS bodega_sap int;
ALTER TABLE public.inv_bodegas ADD COLUMN IF NOT EXISTS ubicacion_puerta text;   -- puerta de entrada (destino de Consignación Talleres AKI)
ALTER TABLE public.inv_bodegas ADD COLUMN IF NOT EXISTS ubicacion_bodega text;   -- primera ubicación de la bodega

INSERT INTO public.inv_bodegas (codigo, bodega_sap, nombre, centro, tipo, activa, ubicacion_puerta, ubicacion_bodega) VALUES
  ('B801', NULL, 'Nodus · Zona 6',   'Nodus',         'centro', true, NULL,            NULL),
  ('B018',  18, 'CS. Petén',        'Petén',         'centro', true, 'TOCS.001.01',   'A01.001.01'),
  ('B019',  19, 'C.S Xela',         'Xela',          'centro', true, 'TOCS.002.01',   'E01.001.01'),
  ('B022',  22, 'Mazate',           'Mazatenango',   'centro', true, 'TOCS.005.01',   'R01.001.01'),
  ('B024',  24, 'Chimal',           'Chimaltenango', 'centro', true, 'TOCS.006.01',   'F01.001.01'),
  ('B026',  26, 'Cobán',            'Cobán',         'centro', true, 'C01.001.01',    'C01.001.01'),
  ('B028',  28, 'Jutiapa',          'Jutiapa',       'centro', true, 'T0CS.07.01.02', 'J01.001.01'),
  ('B030',  30, 'Escuintla',        'Escuintla',     'centro', true, 'T0CS.08.01.02', 'D01.001.01'),
  ('B033',  33, 'Quiché',           'Quiché',        'centro', true, 'T0CS.09.01.01', 'G01.001.01'),
  ('B035',  35, 'Río Hondo',        'Río Hondo',     'centro', true, 'T0CS.10.01.01', 'H01.001.01'),
  ('B038',  38, 'Zona 4',           'Zona 4',        'centro', true, 'T0CS.11.01.01', 'L01.001.01'),
  ('B040',  40, 'Huehue',           'Huehuetenango', 'centro', true, 'T0CS.12.01.01', 'K01.001.01'),
  ('B042',  42, 'El Rancho',        'El Rancho',     'centro', true, 'T0CS.13.01.01', 'M01.001.01'),
  ('B044',  44, 'Morales',          'Morales',       'centro', true, 'T0CS.14.01.01', 'N01.001.01')
ON CONFLICT (codigo) DO UPDATE SET
  bodega_sap = EXCLUDED.bodega_sap, nombre = EXCLUDED.nombre, centro = EXCLUDED.centro, tipo = 'centro',
  activa = true, ubicacion_puerta = EXCLUDED.ubicacion_puerta, ubicacion_bodega = EXCLUDED.ubicacion_bodega;

-- Las que no se cargan quedan registradas como inactivas (el robot igual las ve y cuenta)
INSERT INTO public.inv_bodegas (codigo, nombre, tipo, activa) VALUES
  ('B008', 'Zona 5', 'otra', false), ('B003', 'Técnicos Zona 5', 'tecnico', false), ('B020', 'CS. Reu', 'otra', false),
  ('B011', 'Tienda', 'otra', false), ('B001', 'Bodega CDG', 'otra', false), ('B031', 'Importaciones CS', 'otra', false)
ON CONFLICT (codigo) DO UPDATE SET nombre = EXCLUDED.nombre, tipo = EXCLUDED.tipo, activa = false;
UPDATE public.inv_bodegas SET tipo = 'tecnico', activa = false
 WHERE codigo IN ('B015','B016','B017','B021','B023','B025','B027','B029','B032','B034','B041','B043');

-- Revisión rápida
SELECT codigo, bodega_sap, nombre, centro, activa, ubicacion_puerta FROM public.inv_bodegas ORDER BY activa DESC, codigo;
