---
tipo: regla
id: sku-bandeja-cshp
robot: jefe
severidad: alta
motor: no
---
# SKU Bandeja vs CSHP

**Cuando** el SKU de la Bandeja no es el mismo que el de la llamada en CSHP:
- **Misma familia** → el [[Jefe]] ordena el cambio (`cambiar_sku` en `jefe_ordenes`) y [[Digitadores]] lo ejecuta.
- **Distinta familia** → alerta, no se corrige solo.

Familia = familia del centro de servicio (ver [[Power BI - Cotizador]]), **no** la categoría del [[Catálogo Truper]].
