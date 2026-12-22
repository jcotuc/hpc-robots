// cshp-sql.mjs — lectura de CSHP (SQL Server SRVHPCDB01) con autenticación de Windows.
// SOLO SELECT. El usuario de Windows no tiene permiso de escritura y este archivo nunca escribe.
import sql from 'mssql/msnodesqlv8.js'

let pool = null

// Prueba el driver del .env y, si no existe en la PC, los que trae Windows / Microsoft (el primero que funcione)
const DRIVERS = ['ODBC Driver 18 for SQL Server', 'ODBC Driver 17 for SQL Server', 'SQL Server Native Client 11.0', 'SQL Server']
export let driverUsado = null

export async function conectar() {
  if (pool) return pool
  const server = process.env.CSHP_SERVIDOR || 'SRVHPCDB01'
  const db = process.env.CSHP_BASE || 'CSHP'
  const lista = [...new Set([process.env.CSHP_ODBC_DRIVER, ...DRIVERS].filter(Boolean))]
  let ultimo
  for (const driver of lista) {
    const extra = driver.startsWith('ODBC Driver 18') ? 'TrustServerCertificate=Yes;' : ''
    try {
      pool = await new sql.ConnectionPool({
        connectionString: `Driver={${driver}};Server=${server};Database=${db};Trusted_Connection=Yes;${extra}`,
        pool: { max: 3, min: 0, idleTimeoutMillis: 60000 },
        requestTimeout: Number(process.env.CSHP_TIMEOUT_SEG || 30) * 1000,   // corta cualquier consulta que se alargue
      }).connect()
      if (driverUsado !== driver && driver !== process.env.CSHP_ODBC_DRIVER) console.log(`   [cshp] usando driver "${driver}" (pon CSHP_ODBC_DRIVER=${driver} en .env)`)
      driverUsado = driver
      return pool
    } catch (e) {
      pool = null; ultimo = e
      if (!/origen de datos|data source name not found|IM002/i.test(String(e?.message))) throw e  // error real (red, permisos): no seguir probando
    }
  }
  throw new Error(`Ningún driver ODBC de SQL Server funcionó (${lista.join(' / ')}): ${ultimo?.message}`)
}

export async function cerrar() { try { await pool?.close() } catch {} pool = null }

// Contramedidas en CADA consulta a CSHP:
//  - MAXDOP 1: nunca usa más de 1 núcleo del servidor (sin paralelismo)
//  - DEADLOCK_PRIORITY LOW: si choca con alguien, pierde el robot, nunca el usuario de CSHP
//  - LOCK_TIMEOUT 3 s: no se queda esperando bloqueos
//  - NOLOCK en las tablas (en cada SELECT) y requestTimeout en la conexión
export const tiempos = []          // ms de cada consulta (el robot los usa para frenar)
async function q(texto, params = {}) {
  const p = await conectar()
  const r = p.request()
  for (const [k, v] of Object.entries(params)) r.input(k, sql.NVarChar(4000), v == null ? null : String(v))
  const t0 = Date.now()
  const res = await r.query(`SET DEADLOCK_PRIORITY LOW; SET LOCK_TIMEOUT 3000;\n${texto}\nOPTION (MAXDOP 1);`)
  tiempos.push(Date.now() - t0); if (tiempos.length > 50) tiempos.shift()
  return res.recordset
}

// Fechas: CONVERT 126 = 'yyyy-mm-ddThh:mi:ss.mmm' en hora de CSHP (Guatemala). Se pasa a ISO con -06:00 en espejo.mjs
const F = (col) => `CONVERT(varchar(23), ${col}, 126)`

const SELECT_LLAMADA = `
SELECT ls.Num_Documento, ls.Cod_Tipo, ls.Cod_Empresa, ls.DocSAP,
       ${F('ls.Fecha')} AS Fecha, ${F('ls.FechaReg')} AS FechaReg, ${F('ls.FechaRecep')} AS FechaRecep, ${F('ls.FechaCierre')} AS FechaCierre,
       ls.Cod_Centro, CAST(ls.Cod_Status AS nvarchar(20)) AS Cod_Status, ls.SKU, art.Nombre AS Articulo, ls.Cantidad,
       ls.Cod_ClienteCS, ls.Cod_Socio, COALESCE(NULLIF(ls.Nombre, ''), cl.Nombre) AS ClienteNombre,
       COALESCE(NULLIF(ls.NIT, ''), cl.NIT) AS NIT, COALESCE(NULLIF(ls.Telefono, ''), cl.Telefono) AS Telefono,
       ls.Origen, ls.TipoIngreso, ls.Cod_Tipologia, ls.ID_UbicTecnico, ls.Reingreso, ls.ReclamoHH, ls.ModoReparacion,
       ls.TGuiaRecep, ls.GuiaRecep, ls.TGuiaEnvio, ls.GuiaEnvio, ls.Cod_RazonCierre,
       LEFT(CAST(ls.Comentario AS nvarchar(max)), 2000) AS Comentario,
       LEFT(CAST(ls.Resolucion AS nvarchar(max)), 2000) AS Resolucion
FROM CSHP.dbo.Tbl_LlamadaServ ls WITH (NOLOCK)
OUTER APPLY (SELECT TOP 1 a.Nombre FROM CSHP.dbo.Tbl_Articulo a WITH (NOLOCK) WHERE a.SKU = ls.SKU) art
OUTER APPLY (SELECT TOP 1 c.Nombre, c.NIT, c.Telefono FROM CSHP.dbo.Tbl_ClienteCS c WITH (NOLOCK)
             WHERE c.Cod_Cliente = ls.Cod_ClienteCS AND c.Cod_Empresa = ls.Cod_Empresa) cl`

const SELECT_LOG = `
SELECT lg.Num_Documento, lg.Idx, lg.Cod_Tipo, lg.TipoLog, CAST(lg.Cod_Status AS nvarchar(20)) AS Cod_Status,
       ${F('lg.Fecha')} AS Fecha, LEFT(CAST(lg.Observaciones AS varchar(max)), 1000) AS Observaciones, lg.ID_Usuario
FROM CSHP.dbo.TblLog_LlamadaServ lg WITH (NOLOCK)`

// IN (@p0, @p1...) parametrizado, en lotes (SQL Server acepta hasta ~2100 parámetros)
function enLista(valores, pref) {
  const params = {}; const nombres = valores.map((v, i) => { params[`${pref}${i}`] = v; return `@${pref}${i}` })
  return { lista: nombres.join(','), params }
}

/** Llamadas + su historial completo, buscando por la LLAVE COMPLETA (Cod_Empresa, Cod_Tipo, Num_Documento).
 *  Así SQL Server va directo por la llave primaria (seek) en vez de recorrer los 4.7 M del log. */
export async function llamadasPorClave(claves) {
  if (!claves.length) return { llamadas: [], log: [] }
  const params = {}
  const filas = claves.map((c, i) => { params[`e${i}`] = c.Cod_Empresa; params[`t${i}`] = c.Cod_Tipo; params[`d${i}`] = c.Num_Documento; return `(@e${i}, @t${i}, @d${i})` }).join(',')
  const K = `(VALUES ${filas}) k(e, t, d)`
  const llamadas = await q(`${SELECT_LLAMADA}
      INNER JOIN ${K} ON ls.Cod_Empresa = k.e AND ls.Cod_Tipo = k.t AND ls.Num_Documento = k.d`, params)
  const log = await q(`${SELECT_LOG}
      INNER JOIN ${K} ON lg.Cod_Empresa = k.e AND lg.Cod_Tipo = k.t AND lg.Num_Documento = k.d`, params)
  return { llamadas, log }
}

/** Busca por Llamada WMS o por número SAP (botón Actualizar). Devuelve la llave completa */
export async function buscarLlamadas(textos) {
  if (!textos.length) return []
  const { lista, params } = enLista(textos, 'b')
  return q(`SELECT DISTINCT Cod_Empresa, Cod_Tipo, Num_Documento FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK)
            WHERE Num_Documento IN (${lista}) OR DocSAP IN (${lista})`, params)
}

/** Documentos con movimiento en el log desde la marca (incremental) */
export async function cambiosLog(desde) {
  return q(`SELECT lg.Cod_Empresa, lg.Cod_Tipo, lg.Num_Documento, ${F('MAX(lg.Fecha)')} AS Fecha
            FROM CSHP.dbo.TblLog_LlamadaServ lg WITH (NOLOCK)
            WHERE lg.Fecha > CONVERT(datetime, @desde, 126)
            GROUP BY lg.Cod_Empresa, lg.Cod_Tipo, lg.Num_Documento`, { desde })
}

/** Llamadas registradas desde la marca (por si alguna no deja log al crearse) */
export async function nuevasLlamadas(desde) {
  return q(`SELECT Cod_Empresa, Cod_Tipo, Num_Documento FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK)
            WHERE FechaReg > CONVERT(datetime, @desde, 126)`, { desde })
}

/** Barrido de abiertas (cambios de cabecera sin log: DocSAP, guías, técnico...) */
export async function abiertasDesde(desde) {
  return q(`${SELECT_LLAMADA} WHERE CAST(ls.Cod_Status AS nvarchar(20)) <> '-1' AND ls.Fecha >= CONVERT(datetime, @desde, 126)`, { desde })
}

/** Carga inicial por rango de fechas [a, b) */
export async function rango(a, b) {
  const params = { a, b }
  const llamadas = await q(`${SELECT_LLAMADA} WHERE ls.Fecha >= CONVERT(datetime, @a, 126) AND ls.Fecha < CONVERT(datetime, @b, 126)`, params)
  const log = await q(`${SELECT_LOG}
      INNER JOIN CSHP.dbo.Tbl_LlamadaServ ls WITH (NOLOCK) ON ls.Num_Documento = lg.Num_Documento
      WHERE ls.Fecha >= CONVERT(datetime, @a, 126) AND ls.Fecha < CONVERT(datetime, @b, 126)`, params)
  return { llamadas, log }
}

/** Abiertas más viejas que la carga inicial (para no perder llamadas antiguas que siguen abiertas) */
export async function abiertasAntesDe(a) {
  const llamadas = await q(`${SELECT_LLAMADA} WHERE CAST(ls.Cod_Status AS nvarchar(20)) <> '-1' AND ls.Fecha < CONVERT(datetime, @a, 126)`, { a })
  return llamadas
}

export async function marcaLogActual() {
  const r = await q(`SELECT ${F('MAX(Fecha)')} AS Fecha FROM CSHP.dbo.TblLog_LlamadaServ WITH (NOLOCK)`)
  return r[0]?.Fecha
}

export async function catalogos() {
  const status = await q(`SELECT CAST(Cod_Status AS nvarchar(20)) AS Cod_Status, Nombre, CAST(Status AS nvarchar(50)) AS Status,
                                 CAST(SiguientesValid AS nvarchar(500)) AS SiguientesValid,
                                 CAST(Cod_StatusWeb AS nvarchar(50)) AS Cod_StatusWeb, NombreWeb
                          FROM CSHP.dbo.Tbl_StatusLlSrvSAP WITH (NOLOCK)`)
  // Tbl_CentroServicio tiene passwords: se piden SOLO estas columnas
  const centros = await q(`SELECT Cod_Centro, Nombre, CAST(Direccion AS nvarchar(500)) AS Direccion,
                                  CAST(Telefono AS nvarchar(100)) AS Telefono, CAST(Horario AS nvarchar(200)) AS Horario
                           FROM CSHP.dbo.Tbl_CentroServicio WITH (NOLOCK)`)
  return { status, centros }
}

/** Diagnóstico: índices, duplicados y cuánto tarda la consulta incremental */
export async function diagnostico() {
  const indices = await q(`
    SELECT t.name AS Tabla, i.name AS Indice, i.type_desc AS Tipo,
           STUFF((SELECT ',' + c.name FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                  WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
                  ORDER BY ic.key_ordinal FOR XML PATH('')), 1, 1, '') AS Columnas
    FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
    WHERE t.name IN ('Tbl_LlamadaServ', 'TblLog_LlamadaServ') AND i.type > 0
    ORDER BY t.name, i.index_id`)
  const dupLlamada = await q(`SELECT COUNT(*) AS n FROM (SELECT Num_Documento FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK)
                              GROUP BY Num_Documento HAVING COUNT(*) > 1) x`)
  const dupLog = await q(`SELECT COUNT(*) AS n FROM (SELECT Num_Documento, Idx FROM CSHP.dbo.TblLog_LlamadaServ WITH (NOLOCK)
                          WHERE Fecha >= DATEADD(DAY, -30, GETDATE()) GROUP BY Num_Documento, Idx HAVING COUNT(*) > 1) x`)
  const abiertas = await q(`SELECT COUNT(*) AS n, ${F('MIN(Fecha)')} AS desde FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK)
                            WHERE CAST(Cod_Status AS nvarchar(20)) <> '-1'`)
  // ¿Toda llamada nueva deja log al crearse? Si sí, no hace falta buscar por FechaReg cada ciclo
  const sinLog = await q(`SELECT COUNT(*) AS n, SUM(CASE WHEN x.tiene IS NULL THEN 1 ELSE 0 END) AS sin_log
                          FROM (SELECT TOP 2000 Cod_Empresa, Cod_Tipo, Num_Documento FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK)
                                ORDER BY FechaReg DESC) ls
                          OUTER APPLY (SELECT TOP 1 1 AS tiene FROM CSHP.dbo.TblLog_LlamadaServ lg WITH (NOLOCK)
                                       WHERE lg.Cod_Empresa = ls.Cod_Empresa AND lg.Cod_Tipo = ls.Cod_Tipo
                                         AND lg.Num_Documento = ls.Num_Documento) x`)
  const t0 = Date.now()
  const hace = new Date(Date.now() - 6 * 3600e3 - 60e3).toISOString().slice(0, 23) // hace 1 min, hora Guatemala
  const cambios = await cambiosLog(hace)
  const msLog = Date.now() - t0
  const t1 = Date.now()
  await nuevasLlamadas(hace)
  const msReg = Date.now() - t1
  return { sinLog: sinLog[0], indices, dupLlamada: dupLlamada[0].n, dupLog: dupLog[0].n, abiertas: abiertas[0], cambios: cambios.length, msLog, msReg }
}

/** Diagnóstico de código de cliente: de dónde sale el HPC###### (solo lectura, liviano) */
export async function diagClientes() {
  const ejemplo = await q(`SELECT Num_Documento, Cod_Socio, Cod_ClienteCS, Nombre, NIT, Cod_Centro, TipoIngreso, Origen
                           FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK) WHERE Num_Documento = @n`, { n: 'LLS21-569520' })
  const recientes = await q(`SELECT Num_Documento, Cod_Socio, Cod_ClienteCS, NIT
                             FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK) WHERE FechaReg >= DATEADD(DAY, -30, GETDATE())`)
  const columnas = await q(`SELECT TABLE_NAME, COLUMN_NAME FROM CSHP.INFORMATION_SCHEMA.COLUMNS
                            WHERE COLUMN_NAME LIKE '%Socio%' OR COLUMN_NAME LIKE '%CardCode%' OR COLUMN_NAME LIKE '%ClienteSAP%' OR COLUMN_NAME LIKE '%CodSAP%'
                            ORDER BY TABLE_NAME`)
  return { ejemplo, recientes, columnas }
}

/** Solo los códigos de cliente, para recompletar sin traer todo (1 recorrido liviano) */
export async function codigosCliente(desde) {
  return q(`SELECT Num_Documento, Cod_Socio, Cod_ClienteCS, CAST(Cod_Status AS nvarchar(20)) AS Cod_Status
            FROM CSHP.dbo.Tbl_LlamadaServ WITH (NOLOCK)
            WHERE Fecha >= CONVERT(datetime, @desde, 126) OR CAST(Cod_Status AS nvarchar(20)) <> '-1'`, { desde })
}

/* ---------- Catálogos completos (artículos, listas de precios) ----------
   Se lee la estructura de la tabla en vivo (columnas y llave primaria) para copiarla completa
   sin adivinar columnas. Binarios (imágenes) se omiten. Solo tablas de esta lista. */
export const TABLAS_CATALOGO = ['Tbl_Articulo', 'Tbl_ListaPrecios', 'TblDet_ListaPrecios']
const OMITIR_TIPOS = ['image', 'varbinary', 'binary', 'timestamp', 'rowversion', 'geography', 'geometry', 'hierarchyid', 'sql_variant', 'xml']
const tablaOk = (t) => { if (!TABLAS_CATALOGO.includes(t)) throw new Error(`Tabla no permitida: ${t}`); return t }
export async function tablaMeta(tabla) {
  tablaOk(tabla)
  const columnas = await q(`SELECT COLUMN_NAME AS col, DATA_TYPE AS tipo FROM CSHP.INFORMATION_SCHEMA.COLUMNS
                            WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = @t ORDER BY ORDINAL_POSITION`, { t: tabla })
  const pk = await q(`SELECT c.name AS col FROM CSHP.sys.indexes i
                      JOIN CSHP.sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                      JOIN CSHP.sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                      WHERE i.object_id = OBJECT_ID('CSHP.dbo.' + @t) AND i.is_primary_key = 1 ORDER BY ic.key_ordinal`, { t: tabla })
  const total = await q(`SELECT COUNT(*) AS n FROM CSHP.dbo.[${tabla}] WITH (NOLOCK)`)
  return { columnas, pk: pk.map((x) => x.col), total: total[0].n }
}
export async function tablaFilas(tabla, columnas, top = null) {
  tablaOk(tabla)
  const sel = columnas.filter((c) => !OMITIR_TIPOS.includes(c.tipo)).map((c) =>
    ['text', 'ntext'].includes(c.tipo) ? `LEFT(CAST([${c.col}] AS nvarchar(max)), 2000) AS [${c.col}]`
      : ['datetime', 'datetime2', 'smalldatetime', 'date'].includes(c.tipo) ? `CONVERT(varchar(23), [${c.col}], 126) AS [${c.col}]`
      : `[${c.col}]`).join(', ')
  return q(`SELECT ${top ? `TOP ${Number(top)} ` : ''}${sel} FROM CSHP.dbo.[${tabla}] WITH (NOLOCK)`)
}

/* ---------- Precios (TblDet_ListaPrecios: 2.6 M filas = 32 listas x 82 mil SKU, sin llave primaria) ----------
   Solo se leen precios > 0 y las listas elegidas; columnas angostas (sin JSON). */
export async function preciosResumen() {
  return q(`SELECT d.Cod_Lista, MAX(l.Nombre) AS Lista, COUNT(*) AS total, SUM(CASE WHEN d.Precio > 0 THEN 1 ELSE 0 END) AS con_precio
            FROM CSHP.dbo.TblDet_ListaPrecios d WITH (NOLOCK)
            LEFT JOIN CSHP.dbo.Tbl_ListaPrecios l WITH (NOLOCK) ON l.Cod_Lista = d.Cod_Lista
            GROUP BY d.Cod_Lista ORDER BY d.Cod_Lista`)
}
export async function precios(listas = []) {
  const ids = listas.map(Number).filter(Number.isInteger)
  return q(`SELECT SKU, Cod_Lista, Precio, Cod_Moneda, Factor FROM CSHP.dbo.TblDet_ListaPrecios WITH (NOLOCK)
            WHERE Precio > 0 ${ids.length ? `AND Cod_Lista IN (${ids.join(',')})` : ''}`)
}

/* ---------- Diagnóstico de IVA (12 %) en las listas de precios ----------
   1) Redondez: un precio puesto "a mano" CON IVA suele ser entero (150.00); si la lista está SIN IVA,
      el entero aparece al multiplicar x 1.12 (133.93 x 1.12 = 150.00).
   2) Contra lo cobrado: compara el precio de las líneas de llamadas (TblDet_LlamadaServ) con la lista. */
export async function diagIva() {
  const redondez = await q(`SELECT d.Cod_Lista, MAX(l.Nombre) AS Lista, COUNT(*) AS precios,
           CAST(100.0 * SUM(CASE WHEN d.Precio = ROUND(d.Precio, 0) THEN 1 ELSE 0 END) / COUNT(*) AS decimal(5,1)) AS pct_entero_tal_cual,
           CAST(100.0 * SUM(CASE WHEN ROUND(d.Precio * 1.12, 2) = ROUND(d.Precio * 1.12, 0) THEN 1 ELSE 0 END) / COUNT(*) AS decimal(5,1)) AS pct_entero_x112,
           CAST(100.0 * SUM(CASE WHEN ROUND(d.Precio / 1.12, 2) = ROUND(d.Precio / 1.12, 0) THEN 1 ELSE 0 END) / COUNT(*) AS decimal(5,1)) AS pct_entero_div112
    FROM CSHP.dbo.TblDet_ListaPrecios d WITH (NOLOCK)
    LEFT JOIN CSHP.dbo.Tbl_ListaPrecios l WITH (NOLOCK) ON l.Cod_Lista = d.Cod_Lista
    WHERE d.Precio > 0 GROUP BY d.Cod_Lista HAVING COUNT(*) > 1000 ORDER BY d.Cod_Lista`)
  const cobrado = await q(`SELECT TOP 15 x.SKU, x.Precio AS precio_llamada, x.PrecioBase AS preciobase_llamada,
           s.Precio AS lista_sugerido, m.Precio AS lista_minimo,
           CAST(x.Precio / NULLIF(s.Precio, 0) AS decimal(6,3)) AS llamada_vs_sugerido
    FROM (SELECT TOP 3000 SKU, Precio, PrecioBase FROM CSHP.dbo.TblDet_LlamadaServ WITH (NOLOCK)
          WHERE Precio > 0 AND FechaOp >= DATEADD(DAY, -30, GETDATE())) x
    JOIN CSHP.dbo.TblDet_ListaPrecios s WITH (NOLOCK) ON s.SKU = x.SKU AND s.Cod_Lista = 2 AND s.Precio > 0
    LEFT JOIN CSHP.dbo.TblDet_ListaPrecios m WITH (NOLOCK) ON m.SKU = x.SKU AND m.Cod_Lista = 6`)
  const razones = await q(`SELECT TOP 8 CAST(ROUND(x.Precio / s.Precio, 2) AS decimal(6,2)) AS precio_llamada_div_sugerido, COUNT(*) AS lineas
    FROM (SELECT TOP 3000 SKU, Precio FROM CSHP.dbo.TblDet_LlamadaServ WITH (NOLOCK)
          WHERE Precio > 0 AND FechaOp >= DATEADD(DAY, -30, GETDATE())) x
    JOIN CSHP.dbo.TblDet_ListaPrecios s WITH (NOLOCK) ON s.SKU = x.SKU AND s.Cod_Lista = 2 AND s.Precio > 0
    GROUP BY CAST(ROUND(x.Precio / s.Precio, 2) AS decimal(6,2)) ORDER BY COUNT(*) DESC`)
  return { redondez, cobrado, razones }
}

/** Todas las listas de precios de un SKU (para comparar contra Power BI / cotizador) */
export async function preciosDeSku(sku) {
  return q(`SELECT d.Cod_Lista, l.Nombre AS Lista, d.Precio, d.Cod_Moneda, d.Factor
            FROM CSHP.dbo.TblDet_ListaPrecios d WITH (NOLOCK)
            LEFT JOIN CSHP.dbo.Tbl_ListaPrecios l WITH (NOLOCK) ON l.Cod_Lista = d.Cod_Lista
            WHERE d.SKU = @sku ORDER BY d.Cod_Lista`, { sku })
}

/** Último Costo (5) y Costo Promedio (10) de todos los SKU, para comparar contra el costo de Power BI */
export async function costosCshp() {
  return q(`SELECT SKU, Cod_Lista, Precio FROM CSHP.dbo.TblDet_ListaPrecios WITH (NOLOCK) WHERE Cod_Lista IN (5, 10) AND Precio > 0`)
}

/** Validación: precios crudos de CSHP para unos SKU y conteo por lista (precio > 0) */
export async function preciosCrudos(skus, listas) {
  const { lista, params } = enLista(skus, 's')
  const ids = listas.map(Number).filter(Number.isInteger)
  return q(`SELECT SKU, Cod_Lista, Precio FROM CSHP.dbo.TblDet_ListaPrecios WITH (NOLOCK)
            WHERE SKU IN (${lista}) AND Cod_Lista IN (${ids.join(',')}) ORDER BY SKU, Cod_Lista`, params)
}
export async function conteoPorLista(listas) {
  const ids = listas.map(Number).filter(Number.isInteger)
  return q(`SELECT Cod_Lista, COUNT(*) AS n FROM CSHP.dbo.TblDet_ListaPrecios WITH (NOLOCK)
            WHERE Precio > 0 AND Cod_Lista IN (${ids.join(',')}) GROUP BY Cod_Lista ORDER BY Cod_Lista`)
}
