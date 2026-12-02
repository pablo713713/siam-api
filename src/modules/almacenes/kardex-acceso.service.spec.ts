import { ForbiddenException } from '@nestjs/common';
import { KardexAccesoService } from './kardex-acceso.service';

describe('KardexAccesoService', () => {
  // Kardex habilitado en la empresa 001: MOTOR ZONE y ALMACEN II
  const habilitados = [
    { codSuc: '00011', nomSuc: 'MOTOR ZONE' },
    { codSuc: '00005', nomSuc: 'ALMACEN II' },
  ];
  const config = {
    habilitados: jest.fn((cod_emp: string) =>
      Promise.resolve(cod_emp === '001' ? habilitados : []),
    ),
    codigos: jest.fn((cod_emp: string) =>
      Promise.resolve(cod_emp === '001' ? ['00011', '00005'] : []),
    ),
  };
  const db = {
    query: jest.fn((sql: string, params: string[] = []) => {
      if (sql.includes('OBJECT_ID')) return Promise.resolve([{ ok: 1 }]);
      if (sql.includes('FROM SISTEMA_USUARIO_KARDEX')) {
        // 0000123 tiene asignado ALMACEN II y uno sin kardex habilitado
        return Promise.resolve(
          params[0] === '0000123'
            ? [{ codSuc: '00005' }, { codSuc: '00006' }]
            : [],
        );
      }
      return Promise.resolve([]);
    }),
  };
  const svc = new KardexAccesoService(db as never, config as never);
  const user = (cod_usu: string, roles: string[], cod_emp = '001') =>
    ({ cod_usu, roles, cod_emp }) as never;

  it('el Administrador ve todos los almacenes con kardex habilitado de su empresa', async () => {
    const r = await svc.permitidos(user('0000001', ['Administrador']));
    expect(r.map((a) => a.codSuc)).toEqual(['00011', '00005']);
  });

  it('un Administrador de otra empresa no ve los almacenes de la 001', async () => {
    await expect(
      svc.permitidos(user('0000009', ['Administrador'], '002')),
    ).resolves.toEqual([]);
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
