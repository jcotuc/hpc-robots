# CONTEXTO.md — contexto de hpc-robots (léelo antes de tocar nada)

> `CLAUDE.md` solo importa este archivo (`@CONTEXTO.md`) para que Claude Code lo cargue solo. Editar **aquí**.

Dueño: Joshua Cotuc (Supervisor de Proyectos, HPC Guatemala). Respuestas en español, compactas y directas.
Comandos PowerShell con rutas completas (`C:\Users\jcotuc\source\repos\...`), sin instalaciones que pidan admin.

## PCs de Joshua
| PC | Usuario Windows | Repo | Uso |
|---|---|---|---|
| Principal (HPCLPJCOTUC) | `jcotuc` | `C:\Users\jcotuc\source\repos\hpc-robots` | Desarrollo. Desde dic-2026 **no corre robots** (se movieron a PCs dedicadas) |
| PC de bodega (dedicada) | — | `...\source\repos\hpc-robots` | PROD: kardex, solicitud-repuestos, despacho-repuestos, auditor-repuestos (grupo `bodega` de `instalar-pc.ps1`) |
| Secundaria | `joshu` | `C:\Users\joshu\source\repos\hpc-robots` | Revisar código; robots solo en QA / `--solo-listar` |
Usar la ruta de la PC donde se esté trabajando. Mantener sincronizado con `git pull` / `git push`.

## Qué es
Repo maestro de los robots que trabajan contra **CSHP** (`https://taller.hpc.com.gt/CSHP`, QA: `tallerqa`) con Playwright,
más el **dungeon** (dashboard pixel-art en Vercel: https://hpc-robots-monitor.vercel.app/, `?demo` = datos simulados)
y el **Jefe** (robot auditor). Node ESM, `.env` por carpeta (`node --env-file=.env`), tareas de Windows (`schtasks`).

## Robots, PCs y tareas
| Carpeta | Hace | PC donde corre en PROD | Tarea | Supabase |
|---|---|---|---|---|
| `citas\` | Crea llamadas desde hpc-citas | HPCLPJCOTUC (Joshua) | HPC Citas CSHP, c/5 min, 6–22 | kkzo |
| `digitadores\` | Digita llamadas en estado Garantía de la Bandeja | HPCLPJCOTUC (**solo una PC**: `registro.json` es local) | HPC Digitadores CSHP, c/3 min, 6–22 | ConsumosCS |
| `correos\` | Envía correos de `correos_cola` (Outlook/M365) | HPCLPJCOTUC | HPC Correos, c/2 min | ConsumosCS |
| `jefe\` | Audita a los robots (ver abajo) | HPCLPJCOTUC | HPC Jefe, **c/3 min**, 6–21 | kkzo + ConsumosCS |
| `guias\` | Status 106 + imprime guía y diagnóstico | HPCPCLOGISTICA (token) | HPC Guias CSHP, c/3 min | solo monitor |
| `garantias\` | Garantías manuales NDC → llamada (HPCS016) + TLS - NC Autorizada | **una sola PC** (la que tenga la tarea) | manual (`correr.cmd [solicitudes]`) o HPC Garantias, L–S c/10 min 7–19 (`programar-tarea.cmd`); corrida detenida → `.pausa-garantias` hasta correr a mano | kkzo |
| `analisis-garantias\` | Analiza solicitudes NUE de hpc-garantias: fotos repetidas (pHash todo el historial + ORB mismo SKU) y óxido/desgaste/roto con Ollama (`qwen2.5vl:7b`, opcional). Escribe `ia_*` en `garantias_manuales` + `garantias_fotos`; la app arma la sugerencia (con reglas de texto) y **logística decide**. Python | por definir (una sola PC, con Ollama si usa IA) | HPC Analisis Garantias, L–S c/5 min 6–21 | kkzo |
| `espejo-cshp\` | Copia llamadas de CSHP (SQL `SRVHPCDB01`, solo lectura, Windows auth) a ConsumosCS `cshp_*` c/10 s + botón Actualizar | HPCLPJCOTUC | HPC Espejo CSHP, c/5 min 24 h (cada corrida ~4.5 min) | ConsumosCS |
| `truper\` | Catálogo Truper → Excel/CSV/JSON (sin precios, sin CSHP) | HPCLPJCOTUC | HPC Truper, **día 1 de cada mes 2:00**, 2–3 h | solo monitor |
| `cotizador\` | Excel de Team BI (OneDrive) → `cotizador` + `clientedescuento` + `llamadaguia` | HPCLPJCOTUC | HPC Cotizador, c/10 min 6:40–21:00 | ConsumosCS |
| `ingreso-maquinas\` | Ingreso de máquinas de Logística (app ConsumosCS `/ingreso/logistica`, `ing_maquinas`): comentario INGRESADO POR + ACCESORIOS, Abrir → 101 T - En Ruta, imprime hoja de diagnóstico (`CmdImprimir`) | PC de robots (pruebas con usuario jcotuc) | HPC Ingreso Maquinas, c/2 min, 6–21 | ConsumosCS |
| `mimo\` | MiMo (quitado del dungeon) | — | — | kkzo |
| `shared\` | Código común (`monitor.mjs`) | — | — | — |
| `monitor\` | Dungeon (dashboard) + SQL del monitor | Vercel | — | kkzo |
| `kardex\` | KardexWmsSap → `rep_kardex_*` (Nodus CS/KB) + inventario de los 14 centros (`inv_*`); pausa a los robots de su PC | PC de bodega | HPC Kardex, L–S 6:30, 12:30, 17:30 | ConsumosCS |
| `solicitud-repuestos\` | App /repuestos → CSHP: técnico + repuestos en la llamada, lee número SAP | PC de bodega | HPC Solicitud Repuestos, c/1 min, 6–22 | ConsumosCS |
| `despacho-repuestos\` | Líneas pickeadas → HH.aspx (SAP + ubicación + cantidad) | PC de bodega | HPC Despacho Repuestos, c/1 min, 6–22 | ConsumosCS |
| `auditor-repuestos\` | App vs CSHP (solo lectura), trabas y resumen 18:00 por correo | PC de bodega | HPC Auditor Repuestos, c/1 min, 6–22 | ConsumosCS |
> Columna "PC": desde dic-2026 los robots salieron de HPCLPJCOTUC. Para los que no son de bodega puede estar desactualizada: confirmar con `/salud` en Telegram.
**Nunca correr el mismo robot en PROD en dos PCs** (duplica trabajo en CSHP). En otra PC usar solo QA / `--solo-listar`.

## Flujo de cada robot (detalle en el README.md de cada carpeta)
- **guias**: busca en CSHP llamadas de HPCS016 en status 106 → Cambiar Status → imprime guía (`IMPRESORA_GUIA`) y diagnóstico (`IMPRESORA_DIAGNOSTICO`) sin diálogo (`--kiosk-printing`, cambia la impresora predeterminada y la restaura). Si falla después de cambiar status, se detiene y queda en `registro.json` (nunca reprocesa sola).
- **digitadores**: Bandeja (ConsumosCS) en estado Garantía → en CSHP: resolución + tipología (101 Reparación / 123 Mantenimiento) → status 108 con el técnico → Facturar → solo LLS (o LLM con guía "ENVIO" / Cemaco con OPE-) status 106 Logística - Envío. Bien → digitada; si no → pendiente con motivo. Técnico se empata contra `llamadas_tecnicos` (catálogo de reparación). Switch "Robot digita Garantía" en Administración (etiquetera_config). Ejecuta órdenes del Jefe (cambiar SKU misma familia).
- **citas**: equipos de hpc-citas en Pendiente → busca cliente por teléfono (8 dígitos) o lo crea → crea llamada en Centro de Servicio Zona 4 (`CITA <ID>: <falla>`) → log tipo 1 → guarda número → Completado. Si no puede: Revisar. Nunca crea dos veces.
- **correos**: triggers de ConsumosCS meten filas en `correos_cola` → envía con el Outlook clásico de la PC (`CORREO_MODO=outlook`, sin Azure). Flujos: autoconsumos (solicitud/aprobado/rechazado), garantías/NC, y alertas del Jefe (`jefe_alerta`). QA redirige todo a `REDIRIGIR_A`.
- **garantias** (`garantias\sync-garantias.mjs`): `garantias_manuales` (kkzo) NDC + sync_status pending → crea llamada (Logística, Cliente SAP, **solo HPCS016**, Garantía Herr Manual) → status TLS - NC Autorizada. Manual (`correr.cmd [solicitudes]`, `--solo`). Único código del robot (se quitó de hpc-garantias en dic-2026). Antes de guardar valida que el Número sea nuevo, cliente/SKU en pantalla y que ningún otro ticket lo tenga; si falla tras Aceptar → `needs_review`, nunca reintenta solo (dic-2026: ~140 tickets con números repetidos/ajenos, limpiados contra CSHP). Causa raíz: CSHP llena el Número aunque no guarde. Con `CONSUMOSCS_KEY` confirma cada llamada en el **espejo** (`cshp_refrescar` + `cshp_llamadas`). Motivos de revisión en `garantias_manuales.sync_error` (se ven en el dashboard). Cambio a 110 igual que Digitadores: Tab después de Observaciones (si no, el postback se come el Aceptar) y confirmar renglón nuevo en el log; luego el espejo debe mostrar cliente+SKU+110, si no → `needs_review` (7-dic-2026).
- **truper** (`truper\scraper.mjs`): baja el Catálogo Vigente de truper.com/CatVigente (~682 páginas, ~4,807 módulos, ~15,191 productos) solo con HTTP + cheerio (sin navegador, sin IA) → `salida\truper_catalogo.xlsx` (Productos + Especificaciones), `.csv`, `.json`. No trae precios (solo están en imágenes). Lista `codigos.json` + `cache\` se renuevan si tienen >20 días (`DIAS_REFRESCO`); una corrida cortada retoma (`correr.cmd`), `--nuevo` = desde cero; fichas con error no se cachean y se reintentan. Ritmo: `CONCURRENCY`=3, `DELAY_MS`=800 (subir/bajar si da 403/429). Prueba: `npm run prueba` (20 productos, no reporta). Si salen fichas vacías → Truper cambió el HTML: revisar `parseFicha()`.
- **mimo**: kiosko MiMo → crea llamada en Zona 4 → T - En Ruta. Fuera del dungeon por ahora.
- Apps en repos aparte: hpc-citas, hpc-mimo, hpc-garantias (Next.js), ConsumosCS (Bandeja/autoconsumos). Aquí solo van los robots.

## Supabase
- **kkzo** `https://kkzovradqpptmsaakqlb.supabase.co`: citas, MiMo, garantias_manuales, y el monitor:
  `robot_status` (PK robot+pc, columna `centro`), `robot_eventos`, vista `robot_resumen_hoy`, `robot_tokens` + RPC `robot_reportar`,
  `robot_carga`, `jefe_hallazgos` (causa, accion, evidencia, aprendido, patrones), `jefe_aprendizaje` (memoria del Jefe).
  SQL en `monitor\01..07_*.sql` (ya corridos hasta 06; 07 = investigación del Jefe).
- **ConsumosCS** `https://buzvogvkfdrlhboyndzy.supabase.co`: Bandeja (`llamadas_actualizaciones`, `llamadas_centros`, `llamadas_tecnicos`,
  `llamadas_estados`…), `correos_cola`, `jefe_ordenes`, `etiquetera_config` (robot_garantia_activo).
- El dashboard usa solo la **anon key** (pública). **Nunca** poner service_role/sb_secret en `monitor\index.html` ni en git
  (GitHub push protection ya lo bloqueó una vez).

## Monitor (`shared\monitor.mjs`)
`crearMonitor(robot, { intervaloSeg, activo, pc, centro })` → trabajando / ok / revisar / error / fin / linea / flush. Solo reporta en PROD.
Modo A: service_role de kkzo (PC de Joshua). Modo B: anon key + `MONITOR_TOKEN` (otras PCs; `nuevo-token-robot.ps1` genera token, Supabase guarda el SHA-256).
Digitadores reporta **un cuarto por centro**: pc = `HPCLPJCOTUC · <centro>`, centro de cada llamada desde la Bandeja
(`Zona 6` de la Bandeja = nivel **Nodus**; mapa `CENTRO_DUNGEON` en `digitadores\digitar-garantia.mjs` y `jefe\revisar.mjs`).

## Dungeon (`monitor\index.html`, Vercel Root Directory = `monitor`)
14 centros = niveles (Nodus·Z6, Zona 4, Chimaltenango, Quiché, Escuintla, Río Hondo, Xela, Cobán, Huehuetenango, Mazatenango, Petén, Jutiapa, El Rancho, Morales; **no hay Zona 5**).
Además el nivel **Común** (`COMUN` en `index.html`) para robots que no son de un centro de servicio: hoy solo Catálogo Truper (cuarto con estante → compu → hoja de Excel que se llena con el avance).
Citas en Zona 4; guías, digitadores, correos, garantías en Nodus; truper en Común. Jefe al centro (oficina global), cafetería = robots sin trabajo.
**Vistas** (botones arriba o `?vista=`): `dungeon`, `nave`, `corporativo` (Oficinas), `taller` (Taller de Servicio). Solo cambian ambientación, Jefe y diálogos (`VISTAS` en `index.html`); se recuerda en el navegador.
Cada cuarto muestra arriba a la derecha su productividad de hoy (OK / ERR / PEND) y cada robot la dice en sus globos (`DICE`); cada robot tiene su accesorio (`look` en `ROBOTS`).
Digitadores (`grupo: true`) = **un solo cuarto** con un puesto por centro; con un centro elegido solo se ve su puesto.
Estados: trabajando / esperando / durmiendo / error / caído / sin datos / libre. Robots manuales (`manual: true`: garantías, truper) nunca "caídos".
El Jefe camina (nunca se teletransporta); señala la alerta 2 min y luego **sale a investigar** al cuarto, dice la causa y regresa a informar.

## Jefe (`jefe\revisar.mjs` + `jefe\investigar.mjs` + `jefe\cshp.mjs`)
Revisa: CSHP, carga (pendientes reales por robot y por centro), garantías, truper, robots caídos/error, citas, correos, digitadores, SKU.
Robots manuales en `MANUALES` de `revisar.mjs` (garantias, truper): no se marcan caídos por no reportar.
- Truper (severidad media, sin correo): `truper:pendiente` (catálogo del mes sin bajar desde el día 3), `truper:detenido` (>`TRUPER_DETENIDO_MIN`=30 min sin avance), `truper:error` (>2 % fichas con error o >5 % sin nombre).
- SKU Bandeja ≠ CSHP: misma familia → orden `cambiar_sku` en `jefe_ordenes` (Digitadores la ejecuta); otra familia → alerta.
- LLM21/LLS digitadas: audita en CSHP (solo lectura) si pasaron a Logística - Envío cuando debían (envío/Cemaco con OPE-). `AUDITAR_DESDE` en .env.
- Alertas ALTAS → correo a Joshua vía `correos_cola` (tipo `jefe_alerta`). En CSHP **solo lee**.
- Investiga cada hallazgo (reglas, sin IA): causa probable, evidencia, qué hacer; aprende en `jefe_aprendizaje` (veces, hora típica, minutos en resolverse; ≥3 = RECURRENTE).
- Watchdog: cada corrida se cierra sola a los 2.5 min. QA: `node --env-file=.env revisar.mjs --qa` (no escribe nada).

## Cosas a saber
- `.env`, `registro.json`, `centros-dungeon.json`, `auditadas.json`, `logs\`, `capturas\` NO van a git (truper además: `salida\`, `cache\`, `codigos.json`, `.truper.lock`).
- Al agregar un robot nuevo: actualizar este archivo, el `README.md` raíz, `ROBOTS` en `monitor\index.html` y `NOMBRES` (y `MANUALES` si aplica) en `jefe\revisar.mjs`.
- La app de garantías (enum `sync_status_enum`) no tiene `rejected`: filtrar estados en código, no en la URL.
- `garantias_manuales` es escribible con anon key (RLS pendiente de revisar). El dashboard es público y muestra correos en la bitácora.
- Pendientes: hpc-garantias "NDC masiva" no guarda `ia_sugerencia` (solo la decisión una por una, dic-2026), riesgos de envío duplicado en correos, RLS de garantias_manuales, privacidad del dashboard, archivar repos viejos.
- Cambios en `shared\` llegan a todas las PCs con `git pull`: probar en QA antes del push.

## Hacia dónde va (Jefe 2.0) — meta: que el Jefe sea independiente, sin depender de Claude ni de IA externa
1. Telegram: alertas al celular, comandos (/estado, /alertas, /hoy, /aprendido) y botones para confirmar o corregir la causa. Bot solo responde al chat de Joshua; token en `jefe\.env`. Recibir mensajes idealmente con una función en Supabase (contesta aunque la PC esté apagada).
2. Línea base de lo normal por robot / hora / centro y detección de anomalías.
3. Confianza por regla (sube/baja con las confirmaciones) y autonomía que se gana: acciones seguras repetidas se aprueban N veces y luego las hace solo; si falla, vuelve a pedir permiso.
4. Reporte semanal de lo aprendido. Errores no reconocidos se agrupan y se le preguntan a Joshua (una etiqueta = lo reconoce para siempre).

## Estándar: tareas programadas SIN ventana negra
Toda tarea programada corre `wscript.exe //B //Nologo "<carpeta>\correr-oculto.vbs"` (abre `correr.cmd` oculto y espera a que termine; copiar el .vbs de `jefe\`).
`correr.cmd` nunca lleva `pause` (oculto se quedaría esperando para siempre). Excepción: robots que se corren a mano con doble clic (garantias) se ven, para leer el resultado.
Robot nuevo = `correr.cmd` + `correr-oculto.vbs` + `programar-tarea` que use el .vbs. Después de cambiarlo, volver a correr su `programar-tarea` en la PC.

## Jefe en Telegram (`jefe\telegram.mjs`)
- `.env` del Jefe: `TELEGRAM_TOKEN` (de @BotFather) y `TELEGRAM_CHAT_ID` (solo ese chat habla con el Jefe; `node --env-file=.env telegram.mjs --chat` lo muestra). Con Telegram configurado el Jefe YA NO manda correos.
- Solo lo crítico (severidad `alta`) llega al momento, con botones Visto / Silenciar 24 h / ✅ causa correcta / ❌ no fue eso (→ Joshua escribe la causa real y queda en `jefe_aprendizaje.causa_joshua`, que el Jefe usa desde entonces).
- Resumen 7:00 y 18:00 (L–S) con trabajo del día, pendientes, alertas y Logística. Comandos /estado /alertas /hoy /aprendido; se contestan en la siguiente vuelta (≤3 min).
- Conversación SIN IA (palabras clave + sinónimos): estado/pendientes/alertas/por qué/hoy por robot o centro, y un número de llamada (Bandeja + eventos + auditoría). Reglas de Joshua en `jefe_reglas` (`cuando … → causa: … → hacer: … → nivel: crítico|atención|ignorar`): el Jefe repite lo que entendió, la prueba con las alertas de 30 días y solo la guarda si Joshua confirma; en cada ronda cambia el nivel / ignora / pone la causa de las alertas que coinciden.
- Conversación AL INSTANTE: `jefe\escucha.mjs` (tarea "HPC Jefe Telegram", `programar-escucha.cmd`) escucha Telegram todo el tiempo (long polling) y despierta al cerebro apenas hay cola. Si está caída (sin señal en 3 min), el Jefe contesta en su ronda. `jefe\contexto-telegram.mjs` = lo que comparten revisar.mjs y escucha.mjs.
- Chat libre (PRUEBA, `/libre` en Telegram): `jefe\conocimiento.mjs` busca (BM25, sin internet) en el catálogo Truper, en la documentación de todos los robots (CONTEXTO.md + README.md) y en las notas de Joshua (`/aprende`); la IA local (`OLLAMA_MODEL_CHAT`, p. ej. qwen2.5:7b) responde solo con eso. `/investiga <llamada o robot>`: Bandeja + eventos + logs de esta PC + CSHP con `jefe\cshp.mjs` (SOLO LECTURA). El modelo NO se re-entrena: aprende por notas, reglas y ✅/❌.
- IA LOCAL (sin internet): `jefe\cerebro.mjs` + Ollama en la PC del Jefe (`OLLAMA_MODEL` en `.env`, vacío = sin IA). Lo que el Jefe no entiende lo deja en `jefe\cerebro\cola\`; la tarea "HPC Jefe Cerebro" (cada 2 min, `programar-cerebro.cmd`) lo piensa con contexto compacto y contesta por Telegram; si es una instrucción la convierte en regla y Joshua la confirma (botón `ri+`). La IA nunca guarda nada sola. Los robots no dependen de la IA (solo el Jefe).
- Auditoría LLM a Logística: ya no abre una alerta por llamada; va al resumen. Solo `llm:robot_regla` (el ROBOT pasó sin regla) es crítica.

## Versiones y salud (fase 0, 30-nov-2026)
- `shared/version.mjs` lee el commit de git de la PC (sin abrir git). `shared/monitor.mjs` lo manda en `robot_status.version` y borra `logs\*.log` de más de 30 días (una vez al día).
- `jefe/versiones.mjs` compara esa versión contra el último commit que tocó la carpeta del robot o `shared/` en origin/main (git fetch 1×hora, sin pedir contraseña).
- El Jefe abre un hallazgo **media** `version:<robot>|<pc>` si una PC corre código viejo (va al resumen, no es crítico). Kardex (Python) y garantías no reportan versión.
- Telegram `/salud`: cada robot, su PC, último reporte y si está al día; lista filas viejas (+7 días) para limpiar.

## Bóveda de Obsidian (`boveda\`, 30-nov-2026)
Eje central del ecosistema: lógica de negocio, reglas, centros, robots, fuentes (CSHP, Supabase, Power BI, Truper), decisiones y pendientes. Inicio: `boveda\Inicio.md`.
- Se abre en Obsidian como bóveda (`C:\Users\jcotuc\source\repos\hpc-robots\boveda`) y se versiona con git. `.obsidian/workspace*.json` no va a git.
- `jefe\conocimiento.mjs` indexa todas las notas (menos `plantillas\`) para el chat libre: lo que Joshua escribe ahí lo usa el Jefe al instante.
- `reglas\` lleva frontmatter (`id`, `robot`, `severidad`, `motor`). Hoy son conocimiento; `motor: si` las activará cuando el motor de reglas lea la bóveda (fase 2.3).
- No confundir con `jefe\cerebro\` (cola local de la IA, no va a git).

## Catálogo Truper en Supabase (1-dic-2026)
- Tabla `truper_productos` en **ConsumosCS** (`monitor/11_truper_catalogo.sql`, RLS sin políticas: solo service_role; dato del negocio, las apps lo pueden usar).
- `jefe/conocimiento.mjs → sincronizarCatalogo()`: si la PC tiene `truper\salida\truper_productos.json` (corre el robot Truper) lo **sube** cuando cambia; si no, lo **baja** a `jefe\conocimiento\catalogo.json`.
- escucha.mjs lo revisa al arrancar y cada hora. Manual: `node --env-file=.env cerebro.mjs --catalogo`.

## Espejo CSHP (`espejo-cshp\`, 1-dic-2026)
- Primer robot que lee CSHP por **SQL** (los demás usan la web). Usuario `CADENA\jcotuc`: db_datareader, sin escritura. Escribir en CSHP sigue siendo SOLO por la web (robots Playwright).
- ConsumosCS: `cshp_llamadas`, `cshp_llamadas_log`, `cshp_status`, `cshp_centros`, `cshp_sync_estado` (marca del log), `cshp_refrescar` (botón Actualizar), vista `cshp_conteo_status`, RPC `cshp_tracking(llamada, teléfono|NIT)` para clientes (anon, sin comentario).
- Roadmap: 1) espejo · 2) pantalla técnicos en Servicio para Crecer · 3) tracking clientes · 4) cola de acciones (crear llamada / cambiar status) que ejecutan robots Playwright.
- Lo usa también **hpc-garantias** (dic-2026, desde el servidor con `CONSUMOSCS_SERVICE_KEY` en Vercel): nombres de SKU (`cotizador`) y cliente (`clientedescuento`) en el formulario, validación de cada NDC contra `cshp_llamadas`/`cshp_llamadas_log` (110 + "Solicitud #N") y status real en "Mis llamadas". El robot de garantías confirma cada llamada nueva en el espejo.
- Contramedidas (2-dic-2026, tras caída del taller el 1-dic ~11:00, causa sin confirmar): MAXDOP 1, DEADLOCK_PRIORITY LOW, LOCK_TIMEOUT 3 s, NOLOCK, timeout 30 s, freno (>5 s duplica intervalo; 3 seguidas = pausa), horario 6–21, carga inicial bloqueada 6–20 h, SYNC_SEG=300, barrido 30 días.
- Pausar: archivo `hpc-robots\.pausa-espejo`, `cshp_sync_estado.pausado` (ConsumosCS) o `espejo_control.pausado` (kkzo, botón ⏸ del dungeon; reanudar solo por SQL).
- `cod_cliente` = `Cod_Socio` de CSHP (código comercial/socio SAP: HPC, HPT, HPCN, HPTV, HPR…), coincide 100 % con `clientedescuento` (la app de Llamadas lo usa para el precio cliente de canjes). `cod_cliente_cs` = HPCS interno de CSHP; `cod_socio` = valor original. Diagnóstico: `--diag-clientes`; recompletar: `--recompletar-clientes --forzar`.
- Catálogos (1 vez al día, 6–8 h): `Tbl_Articulo`→`cshp_articulos`, `Tbl_ListaPrecios`→`cshp_listas_precios`, `TblDet_ListaPrecios`→`cshp_listas_precios_det` (clave `Cod_Lista|SKU`, solo precio>0, listas de `PRECIOS_LISTAS`=2,3,5,6,31, sube solo cambios vs `precios-cache.json`).
- IVA (validado 22-dic-2026, `--validar-precios`): `precio` = valor de CSHP **SIN IVA**; la pantalla de CSHP muestra crudo × 1.12 (13472 lista 5: 15.3578 × 1.12 = 17.20). Vista `cshp_precios`: `precio_*` y `ultimo_costo` CON IVA; `*_sin_iva` sin IVA. Lista 5 = Último Costo (sensible).
- Monitor en vivo: cada ciclo → `espejo_ciclos` (kkzo, `monitor/12_espejo_monitor.sql`); el dungeon (nivel Común, sala `espejo`) grafica ms por ciclo (verde <3 s, ámbar <5 s, rojo freno/error) y la tarjeta muestra promedio/máx/frenos.

## Mover robots de PC: `instalar-pc.ps1` (raíz del repo)
- PC nueva: `.\instalar-pc.ps1 -Robots a,b,c` (git pull, npm/pip, Playwright, revisa .env, Outlook, Ollama, RAM) → en la anterior `-Apagar` → en la nueva `-Programar`.
- Los `.env` se copian a mano (no van en git). Kardex, Solicitud y Despacho van juntos (comparten la pausa de Kardex).
- PC de **bodega** (dedicada): grupo `bodega` en `instalar-pc.ps1` = kardex, solicitud-repuestos, despacho-repuestos, auditor-repuestos. Robot nuevo de bodega → agregarlo a `$GRUPOS`.
- Monitor en vivo de bodega: `monitor-bodega.cmd` (raíz) → `shared/ver-bodega.mjs`: estado de Solicitud/Despacho/Auditor + pausa de Kardex + lo que hacen, leyendo los logs de esa PC.
- Monitor en vivo de garantías: `monitor-garantias.cmd` (raíz) → `shared/ver-garantias.mjs`: estado de la tarea (trabajando / al día / sin correr / ⏸ pausa con motivo), NC de hoy, cola y Revisar en la app (kkzo, solo lectura) y lo que hizo, leyendo `garantias\logs` de esa PC.

## Cotizador (`cotizador\`, 2-dic-2026)
- Fuente: `Insumo Cotizador.xlsx` que genera Team BI con su query (usuario `reportesbi`, hoy 1×día 6:30; BI puede subir la frecuencia). Joshua NO tiene acceso a esa base.
- SharePoint `TeamBI153 › Fuentes de Información › Centro de Servicio › Insumo Cotizador` → acceso directo en OneDrive: `C:\Users\jcotuc\OneDrive - HPC\Team BI - Insumo Cotizador\Insumo Cotizador.xlsx` (`EXCEL_RUTA`). Sin Azure.
- Solo sube SKUs nuevos/cambiados (`foto.json` local); los que ya no vienen → `en_reporte=false`. ~82 mil SKUs (SKU = llave, texto). Precios con IVA; DescuentoHH tal cual (Y/N).
- ConsumosCS: `cotizador`, `cotizador_historial` (trigger: costo, precios, descontinuado, descuento_hh, en_reporte; cantidades NO), `cotizador_sync_log`, vista `cotizador_vista` (sin costo, `authenticated`). SQL: `cotizador\sql\01_cotizador.sql`.
- 2.º archivo (mismo robot, misma carpeta): `Insumo Cotizador_ClienteDescuento.xlsx` → `clientedescuento` (~52.8 mil clientes: cod_cliente tal cual SAP, cliente, tipo_cliente, descuento_total en fracción 0.025 = 2.5 %). Historial `clientedescuento_historial`; lectura para `authenticated`. SQL `cotizador\sql\02_clientedescuento.sql`. La lógica de descuento la hace Joshua en Lovable. Fuentes independientes: si una falla, la otra sigue; foto/estado propios (`*-clientedescuento.json`).
- 3.er archivo: `Insumo Numero Llamada-Guia.xlsx` → `llamadaguia` (num_documento llave, fecha, doc_sap, guia_recepcion, num_guia, guia_corta, referencia01/02; ventana desde ~sep). Historial `llamadaguia_historial` (asignación/cambio de guía); lectura `authenticated`. SQL `cotizador\sql\03_llamadaguia.sql`.
- Excel con más de `VIEJO_HORAS` (30) sin actualizarse → robot en ERROR → el Jefe avisa. Si BI cambia columnas, el robot se detiene sin subir nada.
