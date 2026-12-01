---
tipo: regla
id: un-robot-una-pc
severidad: alta
motor: no
---
# Un robot en PROD en una sola PC

Nunca correr el mismo robot en PROD en dos PCs: duplica trabajo en [[CSHP]].
En otra PC (p. ej. la secundaria `joshu`) solo QA o `--solo-listar`.
