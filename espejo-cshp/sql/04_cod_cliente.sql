-- cod_cliente = código comercial HPC###### (el de clientedescuento). Se agregan columnas, no se renombra nada.
-- ConsumosCS -> SQL Editor -> Run
alter table public.cshp_llamadas add column if not exists cod_cliente_cs text;   -- código interno CSHP (HPCS######)
alter table public.cshp_llamadas add column if not exists cod_socio      text;   -- Cod_Socio de CSHP tal cual
create index if not exists cshp_llamadas_cod_cliente on public.cshp_llamadas (cod_cliente);
