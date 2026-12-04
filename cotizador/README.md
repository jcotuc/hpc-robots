# Cotizador

Sube **Insumo Cotizador.xlsx** (Team BI, SharePoint `TeamBI153 › Fuentes de Información › Centro de Servicio › Insumo Cotizador`)
a **Supabase ConsumosCS** para el módulo de cotizador. BI lo regenera con su query (hoy 1×día, 6:30 am; pueden subir la frecuencia).

| Qué | Cómo |
|---|---|
| Fuente | Acceso directo de OneDrive a la carpeta de BI → `EXCEL_RUTA` (sin Azure, sin acceso a la base de BI) |
| Ritmo | tarea "HPC Cotizador" cada 10 min 6:40–21:00; si el archivo no cambió sale al instante |
| Carga | solo SKUs nuevos/cambiados (foto local `foto.json`); los que ya no vienen → `en_reporte = false` |
| Seguridad de lectura | copia temporal del Excel; no lo lee si se modificó hace < `ESPERA_SEG` (BI escribiendo) |
| 2.º archivo | `Insumo Cotizador_ClienteDescuento.xlsx` (misma carpeta, o `EXCEL_CLIENTES_RUTA`) → `clientedescuento` + `clientedescuento_historial`. SQL `sql\02_clientedescuento.sql` |
| 3.er archivo | `Insumo Numero Llamada-Guia.xlsx` (o `EXCEL_GUIAS_RUTA`) → `llamadaguia` + `llamadaguia_historial`. SQL `sql\03_llamadaguia.sql` |
| Tablas | `cotizador` (1 fila por SKU), `cotizador_historial` (trigger: costo, precios, descontinuado, descuento_hh, en_reporte), `cotizador_sync_log`, vista `cotizador_vista` (sin costo, para `authenticated`) |

Si BI cambia columnas, el robot se detiene con error (no sube datos malos). Precios incluyen IVA. DescuentoHH se guarda tal cual (Y/N).
Si el Excel lleva más de `VIEJO_HORAS` (30) sin actualizarse, el robot queda en ERROR en el dungeon y el Jefe avisa (tarea de BI caída u OneDrive sin sincronizar).

## Instalar (PowerShell, sin admin)
```powershell
cd C:\Users\jcotuc\source\repos\hpc-robots\cotizador
npm.cmd install
Copy-Item .env.example .env ; notepad .env     # EXCEL_RUTA + service_role de ConsumosCS y kkzo
```
1. ConsumosCS → SQL Editor → correr `sql\01_cotizador.sql`
2. `npm.cmd run prueba` → lee el Excel y dice qué haría (no escribe)
3. `npm.cmd run sync` → primera carga (~82 mil SKUs); luego `AMBIENTE=prod` y `programar-tarea.cmd`

`npm.cmd run completo` = vuelve a subir todo (p. ej. en una PC nueva o si se borró la tabla).
