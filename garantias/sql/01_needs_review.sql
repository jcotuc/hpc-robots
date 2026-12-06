-- Robot de garantías: estado "needs_review" (Revisar) para tickets que NO deben reintentarse solos.
-- Lo usa sync-garantias.mjs cuando una llamada pudo crearse en CSHP pero algo no cuadró
-- (número repetido, número que no cambió, cliente/SKU distinto en pantalla, no se pudo guardar en Supabase).
-- Correr una vez en Supabase kkzo → SQL Editor.
ALTER TYPE sync_status_enum ADD VALUE IF NOT EXISTS 'needs_review';
ALTER TYPE sync_status_enum ADD VALUE IF NOT EXISTS 'cancelled';
