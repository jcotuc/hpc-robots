---
tipo: regla
id: robot-sin-pendientes
robot: jefe
severidad: baja
motor: no
---
# Robot sin pendientes no es falla

Si un robot no reporta, el [[Jefe]] primero revisa si tenía trabajo pendiente.
- Sin pendientes → no es problema: el robot va a la **cafetería** del dungeon.
- Con pendientes y sin reportar → caído / error.
- Si fallan varios robots a la vez, revisar primero si [[CSHP]] está caído.
- Robots manuales ([[Garantías]], [[Truper]]) nunca se marcan caídos.
