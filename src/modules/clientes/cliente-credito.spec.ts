import { BadRequestException } from '@nestjs/common';
import { ClientesService } from './clientes.service';

/**
 * Gestión de clientes → Configuraciones: "Compras a crédito" y su tope.
 * El tope se guarda en el perfil (CLIENTE_EXTENSION.limite_credito) y en
 * CLIENTE.CREDITO_MAXIMO, para que el cupo y el sistema anterior coincidan.
 */
describe('ClientesService.updateExtension — compras a crédito', () => {
  function armar(maximoAntes = 3000) {
    const queries: { sql: string; params: unknown[] }[] = [];
    const guardados: Record<string, unknown>[] = [];
    const query = jest.fn((sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT 1 as ok')) return Promise.resolve([{ ok: 1 }]);
      if (sql.includes('SELECT CREDITO_MAXIMO'))
        return Promise.resolve([{ m: maximoAntes }]);
      return Promise.resolve([]);
    });
    const manager = {
      query,
      transaction: jest.fn((fn: (m: unknown) => unknown) =>
        fn({
          save: (e: Record<string, unknown>) => {
            guardados.push({ ...e });
            return Promise.resolve(e);
          },
          query,
        }),
      ),
    };
    const repoCliente = {
      manager,
      findOne: jest.fn().mockResolvedValue({ cod_cli: 5 }),
    };
    const repoExt = {
      findOne: jest.fn().mockResolvedValue({
        cod_cli: 5,
        acepta_devoluciones: true,
        limite_credito: 0,
      }),
      create: jest.fn((e: Record<string, unknown>) => e),
    };
    const auditoria = {
      registrarSeguro: jest.fn().mockResolvedValue(undefined),
    };
    const svc = new ClientesService(
      repoCliente as never,
      repoExt as never,
      auditoria as never,
    );
    const updates = () =>
      queries.filter((q) =>
        q.sql.includes('UPDATE CLIENTE SET CREDITO_MAXIMO'),
      );
    return { svc, guardados, updates, auditoria };
  }

  it('habilitar con tope: se guarda en el perfil y en CREDITO_MAXIMO', async () => {
    const { svc, guardados, updates } = armar();
    await svc.updateExtension(
      5,
      { credito_habilitado: true, limite_credito: 5000 },
      '001',
      '0000001',
    );
    expect(guardados[0].limite_credito).toBe(5000);
    expect(updates()[0].params).toEqual([5000, 5]);
  });

  it('quitar el crédito deja los dos en 0 (ya no vale el del sistema anterior)', async () => {
    const { svc, guardados, updates, auditoria } = armar(3000);
    await svc.updateExtension(
      5,
      { credito_habilitado: false, limite_credito: 5000 },
      '001',
      '0000001',
    );
    expect(guardados[0].limite_credito).toBe(0);
    expect(updates()[0].params).toEqual([0, 5]);
    const entrada = (
      auditoria.registrarSeguro.mock.calls[0] as [{ descripcion: string }]
    )[0];
    expect(entrada.descripcion).toContain('crédito deshabilitado');
  });

  it('habilitar sin tope es un error', async () => {
    const { svc } = armar();
    await expect(
      svc.updateExtension(
        5,
        { credito_habilitado: true, limite_credito: 0 },
        '001',
        '0000001',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('sin credito_habilitado no toca CREDITO_MAXIMO', async () => {
    const { svc, updates } = armar();
    await svc.updateExtension(
      5,
      { acepta_devoluciones: false },
      '001',
      '0000001',
    );
    expect(updates()).toHaveLength(0);
  });
});
