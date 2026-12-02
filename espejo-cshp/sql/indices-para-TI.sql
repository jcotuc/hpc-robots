-- =====================================================================
-- Solicitud a TI / DBA: 2 índices de lectura para CSHP (SRVHPCDB01)
-- Para qué: el robot Espejo (solo lectura) busca "qué cambió en los últimos minutos".
-- Hoy no hay índice por fecha y cada consulta recorre las 4.7 M filas del log (~0.5 s) y 1.2 M llamadas (~1 s).
-- Con estos índices la misma consulta lee solo las filas nuevas (milisegundos) y deja de cargar al servidor.
-- No cambian datos ni la aplicación CSHP. Crear fuera de horario (en Standard Edition bloquean la tabla mientras se crean).
-- =====================================================================
USE CSHP;
GO
CREATE NONCLUSTERED INDEX IX_TblLog_LlamadaServ_Fecha
    ON dbo.TblLog_LlamadaServ (Fecha)
    INCLUDE (Num_Documento);
GO
CREATE NONCLUSTERED INDEX IX_Tbl_LlamadaServ_FechaReg
    ON dbo.Tbl_LlamadaServ (FechaReg)
    INCLUDE (Num_Documento);
GO
