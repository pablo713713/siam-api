import { ForbiddenException } from '@nestjs/common';
import { KardexAccesoService } from './kardex-acceso.service';

describe('KardexAccesoService', () => {
  const nombres: Record<string, string> = {
    '00011': 'MOTOR ZONE',
    '00005': 'ALMACEN II',
    '00006': 'ALMACEN III',
  };
  const db = {
    query: jest.fn((sql: string, params: string[] = []) => {
      if (sql.includes('OBJECT_ID')) return Promise.resolve([{ ok: 1 }]);
      if (sql.includes('FROM SISTEMA_USUARIO_KARDEX')) {
        // 0000123 tiene asignado ALMACEN II y un almacén no habilitado
        return Promise.resolve(
          params[0] === '0000123'
            ? [{ codSuc: '00005' }, { codSuc: '99999' }]
            : [],
        );
      }
      if (sql.includes('FROM SUCURSAL'))
        return Promise.resolve(
          params.map((c) => ({ codSuc: c, nomSuc: nombres[c] ?? c })),
        );
      return Promise.resolve([]);
    }),
  };
  const svc = new KardexAccesoService(db as never);
  const user = (cod_usu: string, roles: string[]) =>
    ({ cod_usu, roles }) as never;

  it('el Administrador ve todos los almacenes habilitados sin asignación', async () => {
    const r = await svc.permitidos(user('0000001', ['Administrador']));
    expect(r.map((a) => a.codSuc)).toEqual(
      expect.arrayContaining(['00011', '00005']),
    );
  });

  it('con Acceso al Kardex ve solo sus almacenes asignados y habilitados', async () => {
    const r = await svc.permitidos(user('0000123', ['Acceso al Kardex']));
    expect(r.map((a) => a.codSuc)).toEqual(['00005']);
  });

  it('sin el rol no ve ninguno, aunque tenga almacenes asignados', async () => {
    await expect(
      svc.permitidos(user('0000123', ['Vendedor', 'Encargado de Almacen'])),
    ).resolves.toEqual([]);
  });

  it('rechaza un almacén no asignado', async () => {
    await expect(
      svc.exigir(user('0000123', ['Acceso al Kardex']), '00011'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.exigir(user('0000123', ['Acceso al Kardex']), '00005'),
    ).resolves.toBeUndefined();
  });
});
