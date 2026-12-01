---
tipo: fuente
---
# CSHP

Sistema de llamadas de servicio. PROD `https://taller.hpc.com.gt/CSHP` · QA `tallerqa`.
- Los robots lo usan por la web con Playwright; el [[Jefe]] lo lee por la web (no por SQL).
- Permite el mismo usuario en varias pestañas.
- Riesgo: si cambia la pantalla se rompen los selectores → canario a las 6:00 (fase 1.5).
