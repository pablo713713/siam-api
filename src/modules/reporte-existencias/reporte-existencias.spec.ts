import { reiniciarCacheAlmacenVenta } from '../ventas/almacen-venta';
import { BadRequestException } from '@nestjs/common';
import {
  condicionesFiltro,
  mesesEntre,
  ReporteExistenciasService,
} from './reporte-existencias.service';

describe('condicionesFiltro', () => {
  it('cada palabra en su campo, combinados con AND, sin distinguir mayúsculas', () => {
    const f = condicionesFiltro(
      { cod_fab: 'Taiho', descripcion: 'cojinete  eje' },
      1,
    );
    expect(f.sql).toEqual([
      'pp.COD_FAB LIKE @1 COLLATE SQL_Latin1_General_CP1_CI_AI',
      'p.DESC_PRO LIKE @2 COLLATE SQL_Latin1_General_CP1_CI_AI',
      'p.DESC_PRO LIKE @3 COLLATE SQL_Latin1_General_CP1_CI_AI',
    ]);
    expect(f.params).toEqual(['%Taiho%', '%cojinete%', '%eje%']);
  });
  it('vacío no filtra', () => {
    expect(condicionesFiltro({}, 0)).toEqual({ sql: [], params: [] });
  });
});

describe('ReporteExistenciasService.generar', () => {
  function armar() {
    const llamadas: { sql: string; params: unknown[] }[] = [];
    const dataSource = {
      query: jest.fn((sql: string, params: unknown[] = []) => {
        llamadas.push({ sql, params });
        if (sql.includes('FROM SUCURSAL'))
          return Promise.resolve([
            { codSuc: '00011', nombre: 'TIENDA', virtual: 0 },
            { codSuc: '00012', nombre: 'MZ', virtual: 0 },
            { codSuc: '00013', nombre: 'DEPMZ2', virtual: 0 },
          ]);
        if (sql.includes('CAMBIO_DOLAR_PARALELO'))
          return Promise.resolve([{ tc: 10 }]);
        if (sql.includes('FROM SUC_PRO_PROV sp'))
          return Promise.resolve([
            { idFab: 1, codSuc: '00012', cantidad: 13 },
            { idFab: 1, codSuc: '00013', cantidad: 14 },
          ]);
        return Promise.resolve([
          {
            idFab: 1,
            codFab: 'b113a/std/taiho',
            descripcion: 'COJINETE MITSUB.',
            unidad: 'JGO',
            ciffSus: 3.3,
          },
          {
            idFab: 2,
            codFab: 'b724a/std/taiho',
            descripcion: 'COJINETE TOY.',
            unidad: 'JGO',
            ciffSus: null,
          },
        ]);
      }),
    };
    return {
      service: new ReporteExistenciasService(dataSource as never),
      llamadas,
    };
  }

  it('arma una fila por producto con la cantidad de cada almacén, total y CIFF en Bs', async () => {
    const { service, llamadas } = armar();
    const r = await service.generar('001', {
      cod_fab: 'taiho',
      descripcion: 'cojinete',
      almacenes: ['00013', '00012'],
    });
    // los almacenes quedan en el orden de la lista
    expect(r.almacenes.map((a) => a.codSuc)).toEqual(['00012', '00013']);
    expect(r.filas[0]).toEqual({
      idFab: 1,
      codFab: 'b113a/std/taiho',
      descripcion: 'COJINETE MITSUB.',
      unidad: 'JGO',
      stock: { '00012': 13, '00013': 14 },
      total: 27,
      ciffBs: 33,
    });
    expect(r.filas[1]).toMatchObject({
      stock: { '00012': 0, '00013': 0 },
      total: 0,
      ciffBs: null,
    });
    expect(r.soloConExistencia).toBe(false);
    const prods = llamadas.find((l) => l.sql.includes('TOP ('))!;
    expect(prods.sql).not.toContain('SUC_PRO_PROV');
    const stock = llamadas.find((l) => l.sql.includes('FROM SUC_PRO_PROV sp'))!;
    expect(stock.sql).toContain('sp.COD_SUC IN (@3, @4)');
    expect(stock.params).toEqual([
      '001',
      '%taiho%',
      '%cojinete%',
      '00012',
      '00013',
    ]);
  });

  it('"solo con existencia" filtra en el SQL por TOTAL > 0 en los almacenes elegidos', async () => {
    const { service, llamadas } = armar();
    const r = await service.generar('001', {
      cod_fab: 'taiho',
      almacenes: ['00013', '00012'],
      solo_con_existencia: true,
    });
    expect(r.soloConExistencia).toBe(true);
    const prods = llamadas.find((l) => l.sql.includes('TOP ('))!;
    expect(prods.sql).toContain('sx.COD_SUC IN (@2, @3)) > 0');
    expect(prods.params).toEqual(['001', '%taiho%', '00012', '00013']);
  });

  it('sin filtros no genera (sería todo el catálogo)', async () => {
    const { service } = armar();
    await expect(
      service.generar('001', { almacenes: ['00011'] }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rechaza almacenes de otra empresa', async () => {
    const { service } = armar();
    await expect(
      service.generar('001', { cod_fab: 'x', almacenes: ['99999'] }),
    ).rejects.toThrow('no pertenece');
  });
});

describe('ReporteExistenciasService.guardar', () => {
  it('guarda el MOD AUTO en lotes, sin vacíos', async () => {
    const consultas: { sql: string; params: unknown[] }[] = [];
    const qr = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn((sql: string, params: unknown[] = []) => {
        consultas.push({ sql, params });
        return Promise.resolve(sql.includes('OUTPUT') ? [{ id: 7 }] : []);
      }),
    };
    const dataSource = {
      query: jest.fn(() =>
        Promise.resolve([{ codSuc: '00011', nombre: 'TIENDA', virtual: 0 }]),
      ),
      createQueryRunner: () => qr,
    };
    const service = new ReporteExistenciasService(dataSource as never);
    const mod = Array.from({ length: 1200 }, (_, i) => ({
      id_fab: i + 1,
      mod_auto: i === 5 ? '   ' : 'TOY.  MITSUB.',
    }));
    const r = await service.guardar(
      null,
      {
        nombre: ' Cojinetes taiho ',
        cod_fab: 'taiho',
        almacenes: ['00011'],
        mod_auto: mod,
      },
      '001',
      '0000001',
    );
    expect(r).toEqual({ id: 7, nombre: 'Cojinetes taiho', conModAuto: 1199 });
    const inserts = consultas.filter((c) =>
      c.sql.includes('INSERT INTO SISTEMA_REPORTE_MOD_AUTO'),
    );
    expect(inserts).toHaveLength(3); // 500 + 500 + 199
    expect(inserts[0].params.slice(0, 3)).toEqual([7, 1, 'TOY. MITSUB.']);
    expect(qr.commitTransaction).toHaveBeenCalled();
  });
});

describe('mesesEntre', () => {
  it('meses de calendario del período (inicio y fin incluidos)', () => {
    expect(mesesEntre('2026-06-30', '2026-12-29')).toBe(6);
    expect(mesesEntre('2026-01-01', '2026-12-31')).toBe(12);
    expect(mesesEntre('2026-12-01', '2026-12-15')).toBe(0.49);
  });
});

describe('ReporteExistenciasService.clasificacion', () => {
  function armar(conRegistro = true) {
    const llamadas: { sql: string; params: unknown[] }[] = [];
    const dataSource = {
      query: jest.fn((sql: string, params: unknown[] = []) => {
        llamadas.push({ sql, params });
        if (sql.includes('OBJECT_ID'))
          return Promise.resolve([{ ok: conRegistro ? 1 : null }]);
        if (sql.includes('FROM SUCURSAL s'))
          return Promise.resolve([
            { codSuc: '00011', nombre: 'MOTOR ZONE', virtual: 0 },
            { codSuc: '00013', nombre: 'ROD ZONE', virtual: 0 },
          ]);
        return Promise.resolve([
          { idFab: 1, ventas: 166, ultimaVenta: '2026-12-20T10:00:00' },
          { idFab: 2, ventas: -2, ultimaVenta: null },
        ]);
      }),
    };
    return {
      service: new ReporteExistenciasService(dataSource as never),
      llamadas,
    };
  }

  const dto = {
    cod_fab: 'taiho',
    descripcion: 'cojinete',
    almacenes: ['00011'],
    desde: '2026-06-30',
    hasta: '2026-12-29',
  };

  beforeEach(() => reiniciarCacheAlmacenVenta());

  it('suma ventas, créditos y cambios de MOTOR ZONE y resta devoluciones del período', async () => {
    const { service, llamadas } = armar();
    const r = await service.clasificacion('001', dto);
    expect(r.meses).toBe(6);
    expect(r.codSuc).toBe('00011');
    expect(r.nomSuc).toBe('MOTOR ZONE');
    expect(r.ventas[1]).toEqual({
      ventas: 166,
      ultimaVenta: '2026-12-20T10:00:00',
    });
    const q = llamadas.find((l) => l.sql.includes('WITH prods'))!;
    expect(q.params).toEqual([
      '001',
      '%taiho%',
      '%cojinete%',
      '2026-06-30',
      '2026-12-29',
      '00011',
    ]);
    expect(q.sql).toContain("v.ESTADO IN ('P', 'C', 'D')");
    expect(q.sql).toContain("ISNULL(cr.COD_SUC, '00011') = @5");
    // el contado se filtra por el almacén de la venta, no se asume MOTOR ZONE
    expect(q.sql).toContain('SISTEMA_VENTA_ALMACEN');
    expect(q.sql).toContain('uv.COD_SUC FROM USUARIO uv');
    expect(q.sql).toContain(') = @5');
    expect(q.sql).toContain('FROM DET_DEVOLUCION dd');
    expect(q.sql).toContain('FROM DET_DEVOLUCION_CREDITO ddc');
    expect(q.sql).toContain("r.MOVIMIENTO = 'DEVUELVE'");
    expect(q.sql).toContain("r.MOVIMIENTO = 'LLEVA'");
    expect(q.sql).toContain(
      'v.FECHA >= CAST(@3 AS DATE) AND v.FECHA < DATEADD(DAY, 1, CAST(@4 AS DATE))',
    );
  });

  it('sin el registro de devoluciones usa solo las tablas del sistema anterior', async () => {
    const { service, llamadas } = armar(false);
    await service.clasificacion('001', dto);
    const q = llamadas.find((l) => l.sql.includes('WITH prods'))!;
    expect(q.sql).not.toContain('SISTEMA_DEVOLUCION_REGISTRO');
  });

  it('calcula las ventas de otra sucursal', async () => {
    const { service, llamadas } = armar();
    const r = await service.clasificacion('001', {
      ...dto,
      cod_suc_ventas: '00013',
    });
    expect(r.nomSuc).toBe('ROD ZONE');
    const q = llamadas.find((l) => l.sql.includes('WITH prods'))!;
    expect(q.params.at(-1)).toBe('00013');
  });

  it('rechaza una sucursal de otra empresa', async () => {
    const { service } = armar();
    await expect(
      service.clasificacion('001', { ...dto, cod_suc_ventas: '99999' }),
    ).rejects.toThrow('sucursal');
  });

  it('rechaza un período al revés', async () => {
    const { service } = armar();
    await expect(
      service.clasificacion('001', { ...dto, desde: '2026-12-30' }),
    ).rejects.toThrow('posterior');
  });
});
