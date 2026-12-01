---
tipo: robot
carpeta: jefe
centro: Nodus (Zona 6)
pc: HPCLPJCOTUC
tarea: "HPC Jefe, c/3 min, 6–21"
---
# Jefe

Audita a los demás robots y a CSHP (solo lectura). Habla con Joshua por Telegram: solo lo crítico al momento, resumen 7:00 y 18:00.

- Centro: [[Nodus (Zona 6)]]
- PC en PROD: HPCLPJCOTUC
- Tarea: HPC Jefe, c/3 min, 6–21
- Detalle técnico: `jefe\README.md`

## Qué audita
- Robots caídos o con error, y si un robot sin reportar simplemente no tiene pendientes → [[Robot sin pendientes no es falla]]
- [[SKU Bandeja vs CSHP]]
- [[LLM a Logística - Envío]]
- Errores de [[Citas]] al crear llamadas, si [[CSHP]] está caído, correos, [[Truper]], versiones por PC.

## Cómo aprende
- Botones ✅/❌ en Telegram, reglas de Joshua (`jefe_reglas`), notas `/aprende` y esta bóveda.
- IA local (Ollama) solo para el chat libre y para entender instrucciones; los robots no dependen de la IA.
- Solo escala a Joshua lo delicado que no puede resolver.
