import { COD_SUC_PRINCIPAL } from '../almacenes/almacenes.constants';

/**
 * ¿De qué almacén salió una venta al contado?
 *
 * La tabla VENTA (legacy) no guarda el almacén y tiene las ventas de TODA la
 * empresa (MAC, SOC, ROD ZONE, MOTOR ZONE…). Regla:
 *  1. Ventas hechas en SIAM: el almacén del que SIAM descontó el stock, anotado en
 *     SISTEMA_VENTA_ALMACEN (bloque 21). Hoy siempre MOTOR ZONE.
 *  2. Ventas del sistema legacy: la sucursal del vendedor (USUARIO.COD_SUC). El
 *     legacy crea un usuario por sucursal (0001301 ROD ZONE, 0001401 DEPÓSITO ROD
 *     ZONE), así que la venta queda ubicada aunque la persona trabaje en varias.
 *
 * Sin el bloque 21 las preventas y confirmadas de SIAM (estados P y C) se asumen de
 * MOTOR ZONE; el legacy cierra sus ventas en D.
 */
export const TABLA_VENTA_ALMACEN = 'SISTEMA_VENTA_ALMACEN';

type Consulta = {
  query: (sql: string, params?: unknown[]) => Promise<{ ok?: number | null }[]>;
};

let hayTabla = false; // se cachea solo cuando existe (el bloque puede ejecutarse después)

export async function conAlmacenVenta(db: Consulta): Promise<boolean> {
  if (hayTabla) return true;
  const r = await db.query(
    `SELECT OBJECT_ID('dbo.${TABLA_VENTA_ALMACEN}', 'U') as ok`,
  );
  hayTabla = !!r[0]?.ok;
  return hayTabla;
}

/** Solo para tests. */
export function reiniciarCacheAlmacenVenta() {
  hayTabla = false;
}

/** Expresión SQL con el COD_SUC del almacén de la venta `${v}` (alias de VENTA). */
export function sqlAlmacenVenta(v: string, conTabla: boolean): string {
  const mz = `'${COD_SUC_PRINCIPAL}'`;
  const delVendedor = `(SELECT uv.COD_SUC FROM USUARIO uv WHERE uv.COD_USU = ${v}.COD_USU)`;
  const siam = conTabla
    ? `(SELECT sva.COD_SUC FROM dbo.${TABLA_VENTA_ALMACEN} sva WHERE sva.COD_VENTA = ${v}.COD_VENTA)`
    : `CASE WHEN ${v}.ESTADO IN ('P', 'C') THEN ${mz} END`;
  // Una preventa (P) es siempre de SIAM, aunque se haya creado antes del bloque 21
  return `COALESCE(${siam}, CASE WHEN ${v}.ESTADO = 'P' THEN ${mz} END, ${delVendedor}, ${mz})`;
}

/** Anota el almacén de una venta hecha en SIAM (dentro de la transacción de la venta). */
export async function registrarAlmacenVenta(
  db: Consulta,
  cod_venta: string,
  cod_suc: string,
) {
  if (!(await conAlmacenVenta(db))) return;
  await db.query(
    `INSERT INTO dbo.${TABLA_VENTA_ALMACEN} (COD_VENTA, COD_SUC) VALUES (@0, @1)`,
    [cod_venta, cod_suc],
  );
}
