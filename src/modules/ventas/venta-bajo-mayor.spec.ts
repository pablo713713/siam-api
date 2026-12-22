import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { VentasService } from './ventas.service';
import type { CreateVentaDto } from './dto/create-venta.dto';
import type { EntradaAuditoria } from '../auditoria/auditoria.service';

/**
 * Venta al contado con un precio por debajo del precio Mayor: solo se
 * registra con la firma de un Administrador, y la firma queda en auditoría.
 */
describe('VentasService.create — precio bajo el Mayor', () => {
  const admin = {
    cod_usu: '0000001',
    alias: 'admin',
    nombreCompleto: 'VALERIA ROJAS',
  };

  function armar(firmaOk = true) {
    const queryRunner = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn(),
    };
    const dataSource = {
      // Dólar paralelo 10; Mayor 25 USD → mínimo Bs 250
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('CAMBIO_DOLAR_PARALELO')
            ? [{ tc: 10 }]
            : [{ idFab: 5, pmay: 25, plis: 30, descPro: 'AMORTIGUADOR' }],
        ),
      ),
      createQueryRunner: () => queryRunner,
    };
    const auditoria = {
      registrar: jest
        .fn<Promise<void>, [EntradaAuditoria]>()
        .mockResolvedValue(undefined),
    };
    const pagosQr = {
      verificarCuenta: jest.fn().mockResolvedValue(null),
      sufijoAuditoria: () => '',
      registrar: jest.fn(),
    };
    const usuarios = {
      verificarFirma: jest.fn(() =>
        firmaOk
          ? Promise.resolve(admin)
          : Promise.reject(
              new ForbiddenException(
                'Usuario o contraseña incorrectos (Administrador).',
              ),
            ),
      ),
    };
    const service = new VentasService(
      dataSource as never,
      {} as never,
      {} as never,
      {} as never,
      auditoria as never,
      pagosQr as never,
      usuarios as never,
      { disponible: () => Promise.resolve(false) } as never,
    );
    const registrarVenta = jest
      .spyOn(service, 'registrarVentaEnTransaccion')
      .mockResolvedValue({ cod_venta: '00000022026001', total: 200 });
    return { service, auditoria, usuarios, registrarVenta };
  }

  const dto = (extra: Partial<CreateVentaDto> = {}): CreateVentaDto => ({
    cod_cli: 1,
    cod_suc: '00011',
    factura: false,
    estado: 'P',
    descuento: 0,
    obs: '',
    items: [
      {
        id_fab: 5,
        cod_fab: 'AMT-1',
        cantidad: 1,
        precio_venta: 200,
        prec_lista: 300,
        existencia: 1,
      },
    ],
    cod_usu: '0000002',
    ...extra,
  });

  it('sin autorización se rechaza y no se registra nada', async () => {
    const { service, auditoria, registrarVenta } = armar();
    await expect(service.create(dto(), '0000002', '001')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.create(dto(), '0000002', '001')).rejects.toThrow(
      'bajo autorización',
    );
    expect(registrarVenta).not.toHaveBeenCalled();
    expect(auditoria.registrar).not.toHaveBeenCalled();
  });

  it('con la firma del Administrador se registra y queda en auditoría', async () => {
    const { service, auditoria, usuarios } = armar();
    const r = await service.create(
      dto({
        autorizacion: {
          cod_usu_admin: '0000001',
          password_admin: 'x',
          motivo: 'Sin rotación desde 2021',
        },
      }),
      '0000002',
      '001',
    );

    expect(usuarios.verificarFirma).toHaveBeenCalledWith(
      '0000001',
      'x',
      '001',
      'Administrador',
    );
    expect(r.autorizadoPor).toBe('VALERIA ROJAS');
    const registros = auditoria.registrar.mock.calls.map((c) => c[0]);
    const aut = registros.find((e) => e.accion === 'AUTORIZAR_PRECIO')!;
    expect(aut.cod_usu).toBe('0000001');
    expect(aut.descripcion).toContain('Sin rotación desde 2021');
    expect((aut.despues as { productos: unknown[] }).productos).toEqual([
      expect.objectContaining({
        id_fab: 5,
        cod_fab: 'AMT-1',
        precio: 200,
        precioMayor: 250,
        cantidad: 1,
      }),
    ]);
    expect(
      registros.find((e) => e.accion === 'PREVENTA')!.descripcion,
    ).toContain('autorizada por VALERIA ROJAS');
  });

  it('con contraseña incorrecta no se registra la venta', async () => {
    const { service, registrarVenta } = armar(false);
    await expect(
      service.create(
        dto({
          autorizacion: { cod_usu_admin: '0000001', password_admin: 'mala' },
        }),
        '0000002',
        '001',
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(registrarVenta).not.toHaveBeenCalled();
  });

  it('si ningún precio está bajo el Mayor no pide firma', async () => {
    const { service, usuarios, auditoria } = armar();
    await service.create(
      dto({
        items: [
          {
            id_fab: 5,
            cod_fab: 'AMT-1',
            cantidad: 1,
            precio_venta: 250,
            prec_lista: 300,
            existencia: 1,
          },
        ],
        autorizacion: { cod_usu_admin: '0000001', password_admin: 'x' },
      }),
      '0000002',
      '001',
    );
    expect(usuarios.verificarFirma).not.toHaveBeenCalled();
    expect(auditoria.registrar.mock.calls.map((c) => c[0].accion)).toEqual([
      'PREVENTA',
    ]);
  });
});
