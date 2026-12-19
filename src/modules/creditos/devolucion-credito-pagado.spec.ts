import { BadRequestException } from '@nestjs/common';
import { CreditosService } from './creditos.service';
import type { CreateDevolucionCreditoDto } from './dto/create-devolucion-credito.dto';

/**
 * Devolución sobre un crédito: si está activo se descuenta del saldo; si ya
 * está pagado (C / CD), lo devuelto se entrega en efectivo. Firma el rol Créditos.
 */
describe('CreditosService.registrarDevolucion — créditos pagados', () => {
  function armar(estado: string, saldo: number) {
    const updates: unknown[][] = [];
    const queryRunner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn((sql: string, params: unknown[] = []) => {
        if (sql.includes('OBJECT_ID')) return Promise.resolve([{ ok: 1 }]);
        if (sql.includes('INSERT INTO DEVOLUCION_CREDITO'))
          return Promise.resolve([{ COD_DEVC: 7 }]);
        if (sql.includes('SISTEMA_DEVOLUCION_REGISTRO'))
          return Promise.resolve([{ fecha: '2026-12-19', hora: '10:00:00' }]);
        if (sql.includes('UPDATE CREDITO')) updates.push(params);
        return Promise.resolve([]);
      }),
    };
    const dataSource = {
      query: jest.fn((sql: string) => {
        if (sql.includes('FROM CREDITO c'))
          return Promise.resolve([
            {
              SALDO: saldo,
              ESTADO: estado,
              COD_EMP: '001',
              DESCUENTO: 0,
              COD_CLI: 3,
            },
          ]);
        if (sql.includes('FROM SUCURSAL')) return Promise.resolve([{ ok: 1 }]);
        if (sql.includes('FROM DET_CREDITO dc'))
          return Promise.resolve([
            { CANTIDAD: 5, PRECIO_CRE: 100, yaDevuelto: 0 },
          ]);
        return Promise.resolve([]);
      }),
      createQueryRunner: () => queryRunner,
    };
    const usuarios = {
      rolCreditos: 'Créditos',
      verificarFirma: jest.fn().mockResolvedValue({
        cod_usu: '0000005',
        alias: 'cred',
        nombreCompleto: 'ANA CREDITOS',
      }),
    };
    const auditoria = { registrar: jest.fn().mockResolvedValue(undefined) };
    const service = new CreditosService(
      dataSource as never,
      {} as never,
      usuarios as never,
      auditoria as never,
      {} as never,
    );
    return { service, usuarios, updates };
  }

  const dto = (): CreateDevolucionCreditoDto => ({
    cod_suc: '00011',
    cod_usu_vendedor: '0000005',
    password_vendedor: 'x',
    items: [{ id_fab: 9, cod_fab: 'OSO-1', cantidad: 2 }],
  });

  it('crédito pagado: devuelve en efectivo y sigue pagado', async () => {
    // Saldo 150 que el sistema antiguo dejó en un crédito ya pagado: no cuenta
    const { service, usuarios, updates } = armar('C', 150);
    const r = await service.registrarDevolucion(
      '0000002260001',
      dto(),
      '0000005',
      '001',
    );
    expect(usuarios.verificarFirma).toHaveBeenCalledWith(
      '0000005',
      'x',
      '001',
      'Créditos',
    );
    expect(r.efectivoDevuelto).toBe(200);
    expect(r.creditoPagado).toBe(true);
    expect(r.nuevoSaldo).toBe(0);
    expect(r.estado).toBe('C');
    expect(updates[0]).toEqual([0, 'C', '0000002260001', 0]);
  });

  it('pagado con descuento (CD) se mantiene CD', async () => {
    const { service } = armar('CD', 0);
    const r = await service.registrarDevolucion(
      '0000002260001',
      dto(),
      '0000005',
      '001',
    );
    expect(r.estado).toBe('CD');
    expect(r.efectivoDevuelto).toBe(200);
  });

  it('crédito activo: se descuenta del saldo, sin efectivo', async () => {
    const { service } = armar('A', 500);
    const r = await service.registrarDevolucion(
      '0000002260001',
      dto(),
      '0000005',
      '001',
    );
    expect(r.nuevoSaldo).toBe(300);
    expect(r.estado).toBe('A');
    expect(r.efectivoDevuelto).toBe(0);
  });

  it('otros estados siguen bloqueados', async () => {
    const { service } = armar('X', 0);
    await expect(
      service.registrarDevolucion('0000002260001', dto(), '0000005', '001'),
    ).rejects.toThrow(BadRequestException);
  });
});
