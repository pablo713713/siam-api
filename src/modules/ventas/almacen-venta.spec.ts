import {
  conAlmacenVenta,
  registrarAlmacenVenta,
  reiniciarCacheAlmacenVenta,
  sqlAlmacenVenta,
} from './almacen-venta';

describe('almacén de una venta', () => {
  beforeEach(() => reiniciarCacheAlmacenVenta());

  it('con el bloque 21: primero lo anotado por SIAM, luego la sucursal del vendedor', () => {
    const sql = sqlAlmacenVenta('v', true);
    expect(sql).toMatch(
      /^COALESCE\(\(SELECT sva\.COD_SUC FROM dbo\.SISTEMA_VENTA_ALMACEN sva WHERE sva\.COD_VENTA = v\.COD_VENTA\)/,
    );
    expect(sql).toContain("CASE WHEN v.ESTADO = 'P' THEN '00011' END");
    expect(sql).toContain(
      '(SELECT uv.COD_SUC FROM USUARIO uv WHERE uv.COD_USU = v.COD_USU)',
    );
    expect(sql.trim().endsWith("'00011')")).toBe(true);
  });

  it('sin el bloque 21: las ventas de SIAM (P y C) son de MOTOR ZONE', () => {
    const sql = sqlAlmacenVenta('x', false);
    expect(sql).toContain("CASE WHEN x.ESTADO IN ('P', 'C') THEN '00011' END");
    expect(sql).not.toContain('SISTEMA_VENTA_ALMACEN');
  });

  it('anota la venta solo si existe la tabla', async () => {
    const sinTabla = { query: jest.fn().mockResolvedValue([{ ok: null }]) };
    await registrarAlmacenVenta(sinTabla, 'V1', '00011');
    expect(sinTabla.query).toHaveBeenCalledTimes(1);

    const conTabla = { query: jest.fn().mockResolvedValue([{ ok: 1 }]) };
    await registrarAlmacenVenta(conTabla, 'V2', '00011');
    expect(conTabla.query).toHaveBeenLastCalledWith(
      'INSERT INTO dbo.SISTEMA_VENTA_ALMACEN (COD_VENTA, COD_SUC) VALUES (@0, @1)',
      ['V2', '00011'],
    );
    // una vez que existe, no vuelve a preguntar
    expect(await conAlmacenVenta(sinTabla)).toBe(true);
  });
});
