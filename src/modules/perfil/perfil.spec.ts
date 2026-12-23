import { BadRequestException, HttpException } from '@nestjs/common';
import { PerfilService } from './perfil.service';
import type { EntradaAuditoria } from '../auditoria/auditoria.service';

describe('PerfilService.cambiarContrasena', () => {
  function armar(claveGuardada = 'vieja') {
    const updates: unknown[][] = [];
    const qr = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn((sql: string, params: unknown[] = []) => {
        if (sql.startsWith('UPDATE USUARIO')) updates.push(params);
        return Promise.resolve([]);
      }),
    };
    const dataSource = {
      query: jest.fn(() => Promise.resolve([{ clave: claveGuardada }])),
      createQueryRunner: () => qr,
    };
    const auditoria = {
      registrar: jest
        .fn<Promise<void>, [EntradaAuditoria, unknown?]>()
        .mockResolvedValue(undefined),
    };
    const service = new PerfilService(dataSource as never, auditoria as never);
    return { service, updates, auditoria };
  }

  it('con la contraseña actual correcta la cambia y lo registra sin guardar la clave', async () => {
    const { service, updates, auditoria } = armar();
    await service.cambiarContrasena('0000002', {
      actual: 'vieja',
      nueva: 'nueva123',
    });
    expect(updates).toEqual([['nueva123', '0000002']]);
    const entrada = auditoria.registrar.mock.calls[0][0];
    expect(entrada).toMatchObject({
      modulo: 'USUARIO',
      accion: 'CAMBIAR_CLAVE',
      cod_usu: '0000002',
    });
    expect(JSON.stringify(entrada)).not.toContain('nueva123');
    expect(JSON.stringify(entrada)).not.toContain('vieja');
  });

  it('rechaza si la actual no coincide', async () => {
    const { service, updates } = armar();
    await expect(
      service.cambiarContrasena('0000002', { actual: 'otra', nueva: 'x123' }),
    ).rejects.toThrow('La contraseña actual no es correcta');
    expect(updates).toHaveLength(0);
  });

  it('rechaza una nueva igual a la actual', async () => {
    const { service } = armar();
    await expect(
      service.cambiarContrasena('0000002', { actual: 'vieja', nueva: 'vieja' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('tras 5 intentos fallidos bloquea unos minutos', async () => {
    const { service } = armar();
    for (let i = 0; i < 5; i++) {
      await expect(
        service.cambiarContrasena('0000002', { actual: 'mal', nueva: 'x123' }),
      ).rejects.toThrow('La contraseña actual no es correcta');
    }
    await expect(
      service.cambiarContrasena('0000002', { actual: 'vieja', nueva: 'x123' }),
    ).rejects.toThrow(HttpException);
    await expect(
      service.cambiarContrasena('0000002', { actual: 'vieja', nueva: 'x123' }),
    ).rejects.toThrow('Demasiados intentos');
  });
});
