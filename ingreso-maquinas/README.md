# Robot de ingreso de máquinas de Logística (`ingreso-maquinas\`)

App: **Ingreso de máquinas · Logística** (ConsumosCS, `/ingreso/logistica`, tabla `ing_maquinas`). Centro: **Nodus**. PC: la de robots.

## Qué hace (por cada ingreso `pendiente`)
1. Espejo (`cshp_llamadas`): solo informa status y centro; se detiene si la llamada está cerrada.
2. CSHP → abre la llamada → revisa en **Cambiar Status** (sin Aceptar) que CSHP ofrezca **101 T - En Ruta**. Si no, se detiene sin tocar nada. El status de origen NO se valida por nombre (CSHP muestra "Abrir", la base "Sin Recepción").
3. **Modificar** → si la llamada es de otro centro, cambia **Centro de servicio a HPCS016 (Zona 6)** (`CSHP_CENTRO_DESTINO`; vacío = no cambia) → agrega al final del comentario (no borra lo que trae) → Aceptar → reabre y confirma:
   ```
   INGRESADO POR <PRIMER NOMBRE> <dd-mm-aaaa>
   ACCESORIOS: <accesorios de la app, separados por coma | NINGUNO>
   ```
   Nombre = `perm_usuario_perfil.nombre` de quien registró; fecha = fecha del registro en la app.
4. **Cambiar Status** → **Guía Recepción** = 2 primeros dígitos de la **Fecha** de la llamada (09/04/2024 → `09`) → **101 T - En Ruta** → Aceptar (confirma en el log; nunca duplica). La Fecha se lee antes de tocar nada: si no se encuentra, no cambia la llamada.
5. **Imprimir** (`#FrmLLamadasServ_CmdImprimir`) → PDF de la hoja de diagnóstico → `pdfs\` → SumatraPDF a `IMPRESORA_DIAGNOSTICO`.

Cada paso queda marcado (`comentario_cshp_en`, `status_cshp_en`, `impreso_en`): un reintento sigue donde quedó.
Resultado: `estado` = `hecho` o `error` + `error_motivo`. Lo registrado antes del robot quedó `omitido`.

## Instalar (una vez)
1. Supabase ConsumosCS → SQL Editor → correr `sql\01_ing_robot.sql`.
2. PowerShell:
   ```powershell
   cd C:\Users\jcotuc\source\repos\hpc-robots\ingreso-maquinas
   npm.cmd install
   copy .env.example .env
   notepad .env
   ```
   SumatraPDF: usa el de `..\guias\bin\` si existe; si no, copiar `SumatraPDF.exe` a `ingreso-maquinas\bin\`.

## Probar (PROD, con cuidado)
| Comando | Hace |
|---|---|
| `npm.cmd run listar` | Pendientes de la app. No abre CSHP |
| `npm.cmd run leer -- LLS21-XXXXXX` | Solo lectura: status, centro (y si se puede cambiar en Modificar, sin Aceptar), comentario actual, texto que agregaría y baja el PDF a `pdfs\` (no imprime, no cambia nada) |
| `npm.cmd run una:sin-imprimir -- LLS21-XXXXXX` | Procesa SOLO ese ingreso, visible y lento; guarda el PDF sin imprimir |
| `npm.cmd run una -- LLS21-XXXXXX` | Igual pero imprime |
| `npm.cmd run reimprimir -- LLS21-XXXXXX` | Solo vuelve a imprimir la hoja |
| `npm.cmd run prod` | Todos los pendientes (lo que corre la tarea) |
| `configurar-impresora.cmd` (doble clic) | Lista las impresoras numeradas, eliges una y la guarda en `.env` (`IMPRESORA_DIAGNOSTICO`); opcional: imprime de prueba el último PDF |
| `npm.cmd run vivo` (o doble clic en `monitor.cmd`) | Monitor en vivo: cada corrida de la tarea aparece sola, con totales del día y aviso si pasan >6 min sin corridas en horario |

`una`, `leer` y `reimprimir` no revisan el interruptor. `prod` solo trabaja con `ing_config.robot_activo = true`.

## Producción
- Encender: `update public.ing_config set valor='true', updated_at=now() where clave='robot_activo';`
- Tarea: `programar-tarea.cmd` → "HPC Ingreso Maquinas" c/2 min, L–S 6:00–21:00, sin ventana negra. Quitar: `quitar-tarea.cmd`.
- Reintentar un error: `update public.ing_maquinas set estado='pendiente', error_motivo=null where llamada='LLS21-XXXXXX' and estado='error';`
- Logs: `logs\resumen-AAAA-MM-DD.log` (una línea por ingreso), `logs\detalle-*.log`, capturas de error en `capturas\`.

## Errores típicos
- `CSHP no permite pasar … a 101`: la llamada no está en Abrir (el log muestra qué status sí permite); revisar a mano. No se tocó nada.
- `está cerrada en CSHP`: no se tocó nada.
- Una llamada ya ingresada (pendiente u hecha) no se puede registrar dos veces en la app (índice único).
