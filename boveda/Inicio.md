# Cerebro HPC Robots

Bóveda de Obsidian del ecosistema **hpc-robots**: lógica de negocio, centros, robots, fuentes de datos, decisiones y pendientes.
El Jefe la lee para responder en Telegram (`/libre`). Lo técnico de cada robot sigue en `CONTEXTO.md` y en el `README.md` de su carpeta.

## Mapa
- Centros: [[Centros de servicio]] · [[Nodus (Zona 6)]] · [[Zona 4]]
- Robots: [[Jefe]] · [[Digitadores]] · [[Guías]] · [[Citas]] · [[Correos]] · [[Garantías]] · [[Truper]] · [[Kardex]]
- Reglas: [[SKU Bandeja vs CSHP]] · [[LLM a Logística - Envío]] · [[Robot sin pendientes no es falla]] · [[Un robot en PROD en una sola PC]] · [[Robots solo leen o escriben lo que les toca]]
- Fuentes: [[CSHP]] · [[Supabase]] · [[Power BI - Cotizador]] · [[Catálogo Truper]]
- Plan: [[Plan en 3 fases]] · Pendientes: [[Robot cotizador]]
- [[Glosario]]

## Cómo se usa
1. Abrir en Obsidian: *Abrir carpeta como bóveda* → `C:\Users\jcotuc\source\repos\hpc-robots\boveda`.
2. Nota nueva = copiar una de `plantillas/`.
3. Se versiona con git como el resto del repo (`git add boveda` → commit → push).
4. Una regla nueva se escribe en `reglas/` con su frontmatter. Hoy el Jefe la **lee como conocimiento**; cuando el motor lea `reglas/` (fase 2.3) el campo `motor: si` la activa.
