-- Motivo del último problema del robot de garantías, para que lo revise un humano en el dashboard.
-- Correr una vez en Supabase kkzo → SQL Editor.
ALTER TABLE garantias_manuales ADD COLUMN IF NOT EXISTS sync_error text;
