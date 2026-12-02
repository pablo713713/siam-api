import { precioBaseBs, validarPreciosMinimos } from './precio-minimo';

describe('precioBaseBs', () => {
  it('usa el precio Mayor y redondea hacia arriba', () => {
    // Ejemplo del requerimiento: Mayor 249,90 Bs → base 250
    expect(precioBaseBs(249.9 / 6.96, 271.6 / 6.96, 6.96)).toBe(250);
  });
  it('no sube un entero exacto por error de coma flotante', () => {
    expect(precioBaseBs(0.1 * 3, 1, 10)).toBe(3);
  });
  it('usa Lista si no hay Mayor', () => {
    expect(precioBaseBs(0, 10, 6.96)).toBe(70);
  });
  it('devuelve 0 sin precio', () => {
    expect(precioBaseBs(null, null, 6.96)).toBe(0);
  });
});

describe('validarPreciosMinimos', () => {
  const db = {
    query: (sql: string) =>
      Promise.resolve(
        sql.includes('CAMBIO_DOLAR_PARALELO')
          ? [{ tc: 10 }]
          : [{ idFab: 5, pmay: 24.99, plis: 27.16, descPro: 'AMORTIGUADOR' }],
      ),
  };
  it('acepta el precio base y mayores', async () => {
    await expect(
      validarPreciosMinimos(db, '01', [{ id_fab: 5, precio: 250 }]),
    ).resolves.toBeUndefined();
    await expect(
      validarPreciosMinimos(db, '01', [{ id_fab: 5, precio: 300 }]),
    ).resolves.toBeUndefined();
  });
  it('rechaza por debajo del Mayor', async () => {
    await expect(
      validarPreciosMinimos(db, '01', [{ id_fab: 5, precio: 249 }]),
    ).rejects.toThrow('mínimo es Bs 250');
  });
  it('rechaza decimales', async () => {
    await expect(
      validarPreciosMinimos(db, '01', [{ id_fab: 5, precio: 250.5 }]),
    ).rejects.toThrow('entero');
  });
  it('considera el descuento global', async () => {
    await expect(
      validarPreciosMinimos(db, '01', [{ id_fab: 5, precio: 260 }], 10),
    ).rejects.toThrow('mínimo');
  });
});
