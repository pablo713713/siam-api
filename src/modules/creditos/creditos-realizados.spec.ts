import { CreditosService } from './creditos.service';

describe('CreditosService.findRealizados', () => {
  function armar() {
    const llamadas: { sql: string; params: unknown[] }[] = [];
    const dataSource = {
      query: jest.fn((sql: string, params: unknown[] = []) => {
        llamadas.push({ sql, params });
        if (sql.includes('COUNT_BIG')) return Promise.resolve([{ total: 450 }]);
        return Promise.resolve([
          {
            codCre: '0000002260001',
            total: '1560',
            totalDevuelto: null,
            totalPagado: '1560',
            nroPagos: 2,
          },
        ]);
      }),
    };
    const service = new CreditosService(
      dataSource as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, llamadas };
  }

  it('por defecto: solo pagados (C y CD), últimos 200', async () => {
    const { service, llamadas } = armar();
    const r = await service.findRealizados('001');
    const [lista] = llamadas;
    expect(lista.sql).toContain("c.ESTADO IN ('C', 'CD')");
    expect(lista.sql).toContain('OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY');
    expect(lista.params).toEqual(['001', 0, 200]);
    expect(r.meta).toEqual({ total: 450, page: 1, limit: 200, totalPages: 3 });
    expect(r.data[0]).toMatchObject({
      total: 1560,
      totalDevuelto: 0,
      totalPagado: 1560,
    });
  });

  it('ordena por la fecha en que se terminó de pagar', async () => {
    const { service, llamadas } = armar();
    await service.findRealizados('001');
    expect(llamadas[0].sql).toContain(
      'COALESCE(pag.ULTIMO_PAGO, ud.ULTIMA_DEV, c.FEC_INICIO)',
    );
    expect(llamadas[0].sql).toContain('ORDER BY fc.F DESC');
  });

  it('con rango de fechas filtra por la fecha de pago', async () => {
    const { service, llamadas } = armar();
    await service.findRealizados('001', {
      fecha: '2026-12-01',
      fechaFin: '2026-12-15',
      page: 2,
    });
    const [lista, cuenta] = llamadas;
    expect(lista.sql).toContain('fc.F >= @1 AND fc.F < DATEADD(DAY, 1, @2)');
    expect(lista.params).toEqual(['001', '2026-12-01', '2026-12-15', 200, 200]);
    expect(cuenta.params).toEqual(['001', '2026-12-01', '2026-12-15']);
  });

  it('ignora fechas mal escritas', async () => {
    const { service, llamadas } = armar();
    await service.findRealizados('001', { fecha: "1'; DROP" });
    expect(llamadas[0].params).toEqual(['001', 0, 200]);
  });
});
