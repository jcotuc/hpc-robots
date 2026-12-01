---
tipo: regla
id: llm-logistica-envio
robot: jefe
severidad: media
motor: no
---
# LLM a Logística - Envío

Las llamadas LLM21 con guía de envío y las de Cemaco (guía OPE-) deben pasar a **Logística - Envío** (status 106).
- El [[Jefe]] lo audita en [[CSHP]] (solo lectura) desde `AUDITAR_DESDE` (solo llamadas nuevas, no pasadas).
- Va al **resumen diario**, no como alerta individual.
- Solo es crítica cuando fue el robot quien pasó la llamada sin regla (`llm:robot_regla`).
