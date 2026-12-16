import { ConflictException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { ClientesService } from './clientes.service';
import { Cliente } from './entities/cliente.entity';
import { ClienteExtension } from './entities/cliente-extension.entity';
import { AuditoriaService } from '../auditoria/auditoria.service';

/** Servicio con la BD simulada: responde según el texto de cada consulta. */
function armar(opciones: { duplicado?: boolean } = {}) {
  const updates: { sql: string; params: unknown[] }[] = [];
  const query = jest.fn((sql: string) => {
    if (sql.includes('SELECT 1 as ok') && sql.includes('INNER JOIN SUCURSAL'))
      return Promise.resolve([{ ok: 1 }]);
    if (sql.includes('FROM CLIENTE WHERE cod_cli')) {
      return Promise.resolve([
        {
          nom_cli: 'JUAN',
          ape_cli: 'PEREZ',
          razon_social: 'NINGUNO',
          domicilio: 'NINGUNO',
        },
      ]);
    }
    if (sql.includes('SELECT TOP 1 c.cod_cli')) {
      return Promise.resolve(
        opciones.duplicado ? [{ codCli: 99, nom: 'ANA', ape: 'ROJAS' }] : [],
      );
    }
    if (sql.includes('CLIENTE_CONSIGNACION'))
      return Promise.resolve([{ ok: 1 }]);
    return Promise.resolve([]);
  });
  const qr = {
    connect: jest.fn(),
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    rollbackTransaction: jest.fn(),
    release: jest.fn(),
    query: jest.fn((sql: string, params: unknown[]) => {
      updates.push({ sql, params });
      return Promise.resolve([]);
    }),
  };
  const manager = { query, connection: { createQueryRunner: () => qr } };
  const repoCliente = { manager } as unknown as Repository<Cliente>;
  const repoExt = {} as Repository<ClienteExtension>;
  const auditoria = {
    registrar: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditoriaService;
  return {
    svc: new ClientesService(repoCliente, repoExt, auditoria),
    updates,
    auditoria,
    qr,
  };
}

describe('ClientesService.update (editar datos del cliente)', () => {
  it('actualiza solo los campos enviados, con los vacíos legacy', async () => {
    const { svc, updates, auditoria } = armar();
    await svc.update(
      4512,
      { telefono: '4412345', domicilio: '', ciudad: 'Cochabamba' },
      '001',
      '0000001',
    );
    const upd = updates.find((u) => u.sql.startsWith('UPDATE CLIENTE'))!;
    expect(upd.sql).toContain('TEL_DOM = @1');
    expect(upd.sql).toContain('DOMICILIO = @3');
    expect(upd.sql).not.toContain('NOM_CLI');
    expect(upd.params).toEqual([
      4512,
      '4412345',
      '4412345',
      'NINGUNO',
      'Cochabamba',
    ]);
    expect(
      (
        auditoria.registrar as jest.Mock<
          Promise<void>,
          [Record<string, unknown>]
        >
      ).mock.calls[0][0],
    ).toMatchObject({
      modulo: 'CLIENTE',
      accion: 'EDITAR',
      documento: '4512',
    });
  });

  it('razón social vacía vuelve a nombre y apellido', async () => {
    const { svc, updates } = armar();
    await svc.update(4512, { razon_social: '' }, '001', '0000001');
    expect(updates[0].params).toEqual([4512, 'JUAN PEREZ']);
  });

  it('no deja repetir el CI/NIT de otro cliente', async () => {
    const { svc, qr } = armar({ duplicado: true });
    await expect(
      svc.update(4512, { num_ci_nit: '123' }, '001', '0000001'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(qr.query).not.toHaveBeenCalled();
  });

  it('sin cambios no escribe nada', async () => {
    const { svc, qr } = armar();
    await expect(svc.update(4512, {}, '001', '0000001')).resolves.toMatchObject(
      { message: 'No hay cambios para guardar' },
    );
    expect(qr.query).not.toHaveBeenCalled();
  });
});
