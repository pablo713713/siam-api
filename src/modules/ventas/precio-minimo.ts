import { BadRequestException } from '@nestjs/common';

/**
 * Regla de precios de venta (contado, crédito y cambio de producto):
 * - Los precios de la BD están en dólares; en Bs = USD × dólar paralelo vigente.
 * - El precio base del carrito es el precio "Mayor" en Bs redondeado al
 *   siguiente entero (249,90 → 250). Si el producto no tiene Mayor, se usa Lista.
 * - Ese precio base es el mínimo: no se puede vender por debajo.
 * - Los precios se manejan en enteros (el tipo de dato de la BD no cambia).
 */

type Fila = Record<string, unknown>;
type Db = { query: (sql: string, params?: unknown[]) => Promise<Fila[]> };

/** Precio base en Bs (entero hacia arriba). 0 si el producto no tiene precio. */
export function precioBaseBs(
  pmayUsd: unknown,
  plisUsd: unknown,
  tipoCambio: number,
): number {
  const mayor = Number(pmayUsd) || 0;
  const usd = mayor > 0 ? mayor : Number(plisUsd) || 0;
  if (usd <= 0 || !(tipoCambio > 0)) return 0;
  // El épsilon evita que 250,0000001 (error de coma flotante) suba a 251
  return Math.ceil(usd * tipoCambio - 1e-6);
}

export async function dolarParaleloVigente(
  db: Db,
  cod_emp: string,
): Promise<number> {
  const r = await db.query(
    `
    SELECT TOP 1 TIPO_CAMBIO as tc
    FROM CAMBIO_DOLAR_PARALELO
    WHERE COD_EMP = @0
    ORDER BY FECHA DESC
  `,
    [cod_emp],
  );
  const tc = Number(r[0]?.tc);
  if (!(tc > 0)) {
    throw new BadRequestException(
      'No hay dólar paralelo registrado. El administrador debe registrarlo en Tipo de cambio antes de vender.',
    );
  }
  return tc;
}

/** Precio mínimo (base Mayor en Bs) y descripción de cada producto. */
export async function preciosMinimos(
  db: Db,
  cod_emp: string,
  ids: number[],
): Promise<Map<number, { minimo: number; descPro: string }>> {
  const res = new Map<number, { minimo: number; descPro: string }>();
  const unicos = [
    ...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)),
  ];
  if (unicos.length === 0) return res;
  const tc = await dolarParaleloVigente(db, cod_emp);
  // Los IDs son enteros validados: se pueden poner en el IN sin riesgo
  const filas: Fila[] = await db.query(`
    SELECT pp.ID_FAB as idFab, pp.PMAY_PRO as pmay, pp.PLIS_PRO as plis, p.DESC_PRO as descPro
    FROM PROV_PRO pp
    INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
    WHERE pp.ID_FAB IN (${unicos.join(',')})
  `);
  for (const f of filas) {
    res.set(Number(f.idFab), {
      minimo: precioBaseBs(f.pmay, f.plis, tc),
      descPro: typeof f.descPro === 'string' ? f.descPro : '',
    });
  }
  return res;
}

/** Producto cuyo precio quedó por debajo del precio Mayor. */
export interface PrecioBajoMinimo {
  id_fab: number;
  descPro: string;
  precio: number; // precio efectivo (con el descuento global aplicado)
  minimo: number;
}

/** Mensaje de error para un precio bajo el Mayor. */
export function mensajeBajoMinimo(b: PrecioBajoMinimo): string {
  const nombre = b.descPro ? `"${b.descPro}"` : `ID_FAB ${b.id_fab}`;
  const p = b.precio % 1 ? b.precio.toFixed(2) : String(b.precio);
  return `El precio de ${nombre} (Bs ${p}) está por debajo del precio Mayor: el mínimo es Bs ${b.minimo}.`;
}

/**
 * Revisa los precios: deben ser enteros (si no, lanza error) y devuelve los
 * que quedaron por debajo del precio Mayor. `descuentoPct` es el descuento
 * global del documento (se aplica sobre el precio).
 */
export async function preciosBajoMinimo(
  db: Db,
  cod_emp: string,
  items: { id_fab: number; precio: number }[],
  descuentoPct = 0,
): Promise<PrecioBajoMinimo[]> {
  if (items.length === 0) return [];
  const minimos = await preciosMinimos(
    db,
    cod_emp,
    items.map((i) => i.id_fab),
  );
  const bajos: PrecioBajoMinimo[] = [];
  for (const it of items) {
    const precio = Number(it.precio);
    const info = minimos.get(Number(it.id_fab));
    if (!Number.isInteger(precio)) {
      const nombre = info?.descPro
        ? `"${info.descPro}"`
        : `ID_FAB ${it.id_fab}`;
      throw new BadRequestException(
        `El precio de ${nombre} debe ser un número entero (Bs ${precio}).`,
      );
    }
    if (!info || info.minimo <= 0) continue;
    const efectivo = precio * (1 - (Number(descuentoPct) || 0) / 100);
    if (efectivo + 1e-6 < info.minimo) {
      bajos.push({
        id_fab: Number(it.id_fab),
        descPro: info.descPro,
        precio: efectivo,
        minimo: info.minimo,
      });
    }
  }
  return bajos;
}

/**
 * Valida que cada precio sea entero y no esté por debajo del precio Mayor.
 * `descuentoPct` es el descuento global del documento (se aplica sobre el precio).
 */
export async function validarPreciosMinimos(
  db: Db,
  cod_emp: string,
  items: { id_fab: number; precio: number }[],
  descuentoPct = 0,
): Promise<void> {
  const bajos = await preciosBajoMinimo(db, cod_emp, items, descuentoPct);
  if (bajos.length) throw new BadRequestException(mensajeBajoMinimo(bajos[0]));
}
