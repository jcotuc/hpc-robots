# Robot de garantías manuales (NDC)

Toma de `garantias_manuales` (Supabase kkzo) las garantías **NDC** con `sync_status = pending`, crea la llamada en CSHP
y la pasa a **TLS - NC Autorizada**, en el mismo orden que la grabación manual (5-dic-2026):
menú Operaciones Taller → Llamadas de Servicio → Nueva → **Centro HPCS016** → Cliente SAP → cliente → SKU → cantidad →
tipología **102** (Garantía Herr Manual) → comentario → **Llamada Logística al final** → Aceptar →
Cambiar Status **110** con Observaciones `Solicitud #N`.
Se corre **a mano** (`correr.cmd`) o con la tarea programada **HPC Garantias** (`programar-tarea.cmd`, L–S c/10 min 7:00–19:00). **Solo en una PC.**

## Instalar (PowerShell, sin admin)
```powershell
cd C:\Users\oscar.lopez\source\repos\hpc-robots\garantias
.\setup.cmd          # npm install + Chromium + .env
notepad .env         # usuario CSHP, anon key de Supabase, token del monitor
```

## Correr
| Qué | Cómo |
|---|---|
| Producción, todas las NDC pendientes (segundo plano) | doble clic en `correr.cmd` o `npm.cmd run prod` |
| Producción, solo algunas solicitudes | `.\correr.cmd 16845,13456,13457` |
| Ver qué tomaría, sin tocar CSHP | `npm.cmd run listar` |
| QA (navegador visible) | `npm.cmd run qa` |
| Ver el navegador en producción (diagnóstico) | `node --env-file=.env sync-garantias.mjs --prod --visible --solo 12345` |
| Pausar sin dejar nada a medias | `Ctrl+C` una vez en la ventana, o doble clic en `parar.cmd` (también para la tarea oculta) |
| Monitor en vivo (ventana) | doble clic en `monitor-garantias.cmd` (raíz del repo) |
| Programar (L–S, c/10 min, 7:00–19:00) | `.\programar-tarea.cmd` · quitar: `.\quitar-tarea.cmd` |

**Tarea programada** (`correr-oculto.vbs` → `correr-programado.cmd`, navegador oculto, todas las pendientes en cada corrida).
Si una corrida se **detiene** (ticket a Revisar), se crea `.pausa-garantias` y la tarea **no vuelve a correr** hasta que
alguien revise el dashboard y corra `correr.cmd` a mano (eso quita la pausa). Así un problema de CSHP no manda un ticket a Revisar cada 10 min.

Log en `logs\AAAA-MM-DD.log`, capturas de error en `capturas\`.

## Datos incorrectos (10-dic-2026)
Antes de abrir CSHP valida el **cliente** (`clientedescuento`) y el **SKU** (`cotizador`) en ConsumosCS. Si no existen
(p. ej. `HPC0019`, `HPC0004328`), la solicitud va a Revisar con "Datos incorrectos: …" sin tocar CSHP, **no cuenta como falla
y no detiene la corrida**. Lo mismo si CSHP borra el cliente/SKU del formulario. Las solicitudes importadas de SharePoint
no pasan por la validación del formulario: de ahí vienen.

## Eficiencia y reintentos (9-dic-2026)
- **Una sola sesión de CSHP** para toda la corrida (se renueva tras un error o cada 25 solicitudes).
- **Confirmación en lote** contra el espejo al final (una sola espera para todas), no una espera por solicitud.
- **No se detiene por una solicitud**: sigue con las demás. Solo se detiene (y deja `.pausa-garantias`) si falla el login o hay 3 errores seguidos.
- **Reintenta las incompletas sin duplicar**:
  - Aceptar no guardó (CSHP muestra un número ajeno) → el espejo confirma que no se creó → Aceptar otra vez (1 vez). Si el espejo no puede confirmarlo en ese momento, se revisa **al final de la corrida**: si no existe se vuelve a crear; si existe se completa.
  - La llamada se creó pero no quedó el 110 → se abre la llamada y se reintenta el 110 (antes pregunta al espejo si ya quedó).
  - Si aun así no se puede, queda en Revisar con su motivo (y con su número si la llamada sí existe).

## Protecciones (dic-2026)
Se agregaron tras encontrar ~140 tickets con números de llamada repetidos o de otros clientes.
1. **Candado** `.sync.lock`: nunca dos corridas a la vez.
2. **`--solo`**: solo las solicitudes indicadas; si llega otra, aborta sin tocar CSHP.
3. **Antes de guardar el número**: el formulario nuevo debe venir sin número; después de Aceptar el número debe ser
   nuevo, tener formato `LLxxx-nnnnnn`, mostrar en pantalla el mismo cliente y SKU del ticket, y **ningún otro ticket** de la app puede tenerlo.
4. **CSHP llena el campo Número aunque NO guarde la llamada** (así nacieron los números repetidos y ajenos).
   Por eso el número solo se guarda en la app **después** de que el cambio de status a **110** funcionó sobre la misma
   pantalla, justo después de Aceptar (como en la grabación). Si la ventana de status no aparece → `needs_review` y se detiene.
5. **Sesión nueva de CSHP por ticket** y espera a que terminen los postbacks (UpdatePanel) antes de cada paso.
6. Si algo falla **después de Aceptar**, o no pasa a NC Autorizada → `needs_review`, **no reintenta** y **detiene la corrida**
   (los que faltan siguen en `pending` sin tocar). Antes de Aceptar → reintenta hasta 3 veces y luego `cancelled`.
7. Solo centro **HPCS016**; si CSHP lo cambia, se detiene.
8. **Espejo de CSHP como fuente de la verdad** (opcional, `CONSUMOSCS_KEY` en `.env`): después del status 110 pide la llamada
   al espejo (`cshp_refrescar`) y la compara por SQL. Otro cliente/SKU → `needs_review` y se detiene. Si el espejo no responde
   en `ESPEJO_ESPERA_SEG` (60 s) guarda el número con aviso en `sync_error` y el dashboard la valida.

SQL una sola vez: `sql\01_needs_review.sql` (agrega `needs_review` y `cancelled` al enum; si falta, el robot usa `duplicated`)
y `sql\02_sync_error.sql` (columna `sync_error`: el motivo de cada problema, visible en el dashboard de hpc-garantias para revisión humana).

## Dungeon
Reporta en producción como robot `garantias` (centro Nodus). Sin NDC pendientes → cafetería.
Con NDC pendientes y sin correrlo → el Jefe avisa "hay que correr Garantías". `needs_review` → aparece como "revisar".
