# Robot Análisis de garantías (fotos duplicadas + IA local)

Analiza cada solicitud **nueva** (`record_status = NUE`) de `garantias_manuales` (Supabase kkzo) y deja el resultado
para que **hpc-garantias** muestre una **sugerencia** a logística: Nota de Crédito / Cambio x Garantía / No aplica / Revisar.
**Nunca cambia el estado de la solicitud**: decide logística con los botones de siempre.

| Qué revisa | Cómo | Resultado en la app |
|---|---|---|
| Foto repetida de otra solicitud (idéntica, filtro, WhatsApp, espejo) | pHash contra todo el historial | ⚠ Revisar + las dos fotos lado a lado |
| Recorte / zoom de una foto anterior | ORB contra fotos del **mismo SKU** | ⚠ Revisar |
| Óxido, desgaste excesivo, pieza rota | IA local (Ollama `qwen2.5vl:7b`), opcional | No aplica |
| Descripción del asesor (óxido, roto, vencido, falta accesorio, vino dañado, pide CXG) | Reglas de texto **en la app** (no en el robot) | No aplica / CXG |

Cortes probados con fotos reales (dic-2026, `pruebas-vision`): trampas sobre la misma foto 783–2379 coincidencias ORB,
tomas nuevas del mismo producto 4–33. No detecta "misma unidad fotografiada otra vez desde otro ángulo" (decisión: lo ve logística).

## Instalar (PowerShell, sin admin) — una sola PC
```powershell
cd C:\Users\jcotuc\source\repos\hpc-robots\analisis-garantias
.\setup.cmd                 # librerías de Python + .env
notepad .env                # anon key de kkzo, modelo de Ollama, token del monitor
ollama pull qwen2.5vl:7b    # solo si se usa la IA (OLLAMA_MODEL vacío = sin IA)
.\correr.cmd --historial    # 1.ª vez: huella de las fotos de los últimos 120 días
.\programar-tarea.cmd       # L–S cada 5 min, 6:00–21:00
```
Antes: correr `sql\03_analisis_fotos.sql` de **hpc-garantias** en Supabase kkzo.

## Correr a mano
| Qué | Cómo |
|---|---|
| Solicitudes nuevas sin analizar | `py analizar.py` |
| Ver qué tomaría (no escribe) | `py analizar.py --listar` |
| Volver a analizar algunas | `py analizar.py --solo 16845,13456` |
| Solo duplicados, sin IA | `py analizar.py --sin-ia` |

Fotos HEIC (iPhone): opcional `py -m pip install --user pillow-heif` **solo en una PC dedicada** (sube Pillow a 13 y rompe streamlit/ttkbootstrap). Sin eso, esas fotos quedan anotadas en `ia_error` y el resto se analiza igual.

Logs en `logs\`, cache de fotos y huellas en `cache\` (se puede borrar; se vuelve a bajar).
Si la IA falla, la solicitud igual queda analizada (duplicados) con el error en `ia_error`.
