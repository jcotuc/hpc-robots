# Espejo CSHP

Copia las llamadas de servicio de **CSHP (SQL Server `SRVHPCDB01`, solo lectura)** a **Supabase ConsumosCS** para que las apps
(Servicio para Crecer, tracking de clientes) las consulten casi en tiempo real sin tocar CSHP.

| Qué | Cómo |
|---|---|
| Incremental | cada `SYNC_SEG` (10 s): llamadas con movimiento en `TblLog_LlamadaServ` o registradas (`FechaReg`) desde la última marca (relee 2 min hacia atrás) |
| Botón "Actualizar" | la app inserta en `cshp_refrescar` (WMS o SAP) → el robot la trae en 1–3 s |
| Barrido | cada 15 min, cabecera de las abiertas de los últimos 120 días (cambios sin log: DocSAP, guías, técnico) |
| Catálogos | `cshp_status` (con `nombre_web` para clientes) y `cshp_centros` (sin passwords), cada hora |
| Tablas | `cshp_llamadas`, `cshp_llamadas_log`, `cshp_status`, `cshp_centros`, `cshp_sync_estado`, `cshp_refrescar`, vista `cshp_conteo_status`, RPC `cshp_tracking` |

Reglas: en CSHP **solo SELECT** (`WITH (NOLOCK)`, usuario Windows sin permiso de escritura). **Una sola PC en PROD.**
Comentario y observaciones traen DPI/direcciones: solo usuarios con sesión; el tracking (`cshp_tracking`) nunca los devuelve.

## Instalar (PowerShell, sin admin)
```powershell
cd C:\Users\jcotuc\source\repos\hpc-robots\espejo-cshp
npm.cmd install
Copy-Item .env.example .env ; notepad .env     # service_role de ConsumosCS y de kkzo
```
1. Supabase ConsumosCS → SQL Editor → correr `sql\01_espejo_cshp.sql`
2. `npm.cmd run diagnostico` → índices, velocidad, conexión (no escribe)
3. `npm.cmd run carga` → últimos 6 meses + todas las abiertas (si se corta, se vuelve a correr y retoma)
4. `npm.cmd run sync` → prueba 4.5 min a mano; luego `AMBIENTE=prod` y `programar-tarea.cmd` (cada 5 min, 24 h, sin ventana)

Una llamada: `node --env-file=.env espejo.mjs --llamada LLS21-557325`
