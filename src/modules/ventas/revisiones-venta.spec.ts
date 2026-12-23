import { BadRequestException, ConflictException } from '@nestjs/common';
import { VentasService } from './ventas.service';
import { RevisionesVentaService } from './revisiones-venta.service';
import type { CreateVentaDto } from './dto/create-venta.dto';
import type { EntradaAuditoria } from '../auditoria/auditoria.service';

/**
 * Preventas y revisión:
 *  - la preventa queda en Revisiones pendientes y su registro de auditoría espera;
 *  - el vendedor no puede registrar otra hasta que un revisor firme;
 *  - al firmar (desde la PC o desde Revisiones pendientes) se sube el registro.
 */
describe('Preventa con revisión pendiente', () => {
  function armar(
    opciones: {
      pendiente?: { codVenta: string } | null;
      estadoRevision?: string | null;
    } = {},
  ) {
    const consultasQr: { sql: string; params: unknown[] }[] = [];
    const qr = {
      connect: jest.fn(),
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      rollbackTransaction: jest.fn(),
      release: jest.fn(),
      query: jest.fn((sql: string, params: unknown[] = []) => {
        consultasQr.push({ sql, params });
        return Promise.resolve([]);
      }),
    };
    const dataSource = {
      query: jest.fn((sql: string) => {
        if (sql.includes('CAMBIO_DOLAR_PARALELO'))
          return Promise.resolve([{ tc: 10 }]);
        if (
          sql.includes('FROM VENTA v') &&
          sql.includes('ue.COD_EMP as codEmp')
        )
          return Promise.resolve([
            { codUsu: '0000002', estado: 'C', codEmp: '001' },
          ]);
        return Promise.resolve([]);
      }),
      createQueryRunner: () => qr,
    };
    const auditoria = {
      registrar: jest
        .fn<Promise<void>, [EntradaAuditoria, unknown?]>()
        .mockResolvedValue(undefined),
      tablaDisponible: () => Promise.resolve(true),
    };
    const pagosQr = {
      verificarCuenta: jest.fn().mockResolvedValue(null),
      sufijoAuditoria: () => '',
    };
    const usuarios = {
      rolRevisor: 'Revisor',
      verificarFirma: jest.fn().mockResolvedValue({
        cod_usu: '0000005',
        alias: 'rev',
        nombreCompleto: 'ANDREA VARGAS',
      }),
    };
    const registroEnEspera: EntradaAuditoria = {
      cod_usu: '0000002',
      modulo: 'VENTA',
      accion: 'PREVENTA',
      documento: '00000022026001',
      descripcion: 'Venta 00000022026001 por Bs 250.00 (1 producto(s))',
      despues: { total: 250 },
    };
    const revisiones = {
      disponible: jest.fn().mockResolvedValue(true),
      pendienteDeVendedor: jest
        .fn()
        .mockResolvedValue(opciones.pendiente ?? null),
      registrarPendiente: jest.fn().mockResolvedValue(undefined),
      cerrar: jest.fn().mockResolvedValue(registroEnEspera),
      estado: jest.fn().mockResolvedValue(
        opciones.estadoRevision === undefined
          ? { estado: 'P', revisor: null, revisado: null }
          : opciones.estadoRevision === null
            ? null
            : {
                estado: opciones.estadoRevision,
                revisor: 'X',
                revisado: null,
              },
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
      revisiones as unknown as RevisionesVentaService,
    );
    const registrarVenta = jest
      .spyOn(service, 'registrarVentaEnTransaccion')
      .mockResolvedValue({ cod_venta: '00000022026001', total: 250 });
    return { service, auditoria, revisiones, registrarVenta, usuarios };
  }

  const dto: CreateVentaDto = {
    cod_cli: 1,
    cod_suc: '00011',
    factura: false,
    estado: 'P',
    descuento: 0,
    obs: '',
    items: [
      {
        id_fab: 5,
        cod_fab: 'A-1',
        cantidad: 1,
        precio_venta: 250,
        prec_lista: 300,
        existencia: 1,
      },
    ],
  } as CreateVentaDto;

  it('la preventa queda pendiente y su auditoría espera la firma', async () => {
    const { service, auditoria, revisiones } = armar();
    const r = await service.create(dto, '0000002', '001');
    expect(r.revisionPendiente).toBe(true);
    expect(auditoria.registrar).not.toHaveBeenCalled();
    const [, datos] = revisiones.registrarPendiente.mock.calls[0] as [
      unknown,
      { cod_venta: string; auditoria: EntradaAuditoria },
    ];
    expect(datos.cod_venta).toBe('00000022026001');
    expect(datos.auditoria.accion).toBe('PREVENTA');
  });

  it('con una preventa sin revisar no deja registrar otra', async () => {
    const { service, registrarVenta } = armar({
      pendiente: { codVenta: '00000022026001' },
    });
    await expect(service.create(dto, '0000002', '001')).rejects.toThrow(
      ConflictException,
    );
    await expect(service.create(dto, '0000002', '001')).rejects.toThrow(
      'todavía no fue revisada',
    );
    expect(registrarVenta).not.toHaveBeenCalled();
  });

  it('al firmar desde Revisiones pendientes se sube el registro con el revisor', async () => {
    const { service, auditoria, revisiones } = armar();
    const r = await service.revisar(
      '00000022026001',
      { cod_usu_revisor: '0000005', password_revisor: 'x' },
      '001',
      '0000005',
      'REVISIONES',
    );
    expect(r.revisor).toBe('ANDREA VARGAS');
    expect(revisiones.cerrar).toHaveBeenCalledWith(
      expect.anything(),
      '00000022026001',
      'R',
      { cod_usu: '0000005', origen: 'REVISIONES' },
    );
    const subido = auditoria.registrar.mock.calls[0][0];
    expect(subido.cod_usu).toBe('0000002'); // a nombre del vendedor
    expect(subido.descripcion).toBe(
      'Venta 00000022026001 por Bs 250.00 (1 producto(s)) -revisado por: ANDREA VARGAS',
    );
    expect(subido.despues).toMatchObject({
      total: 250,
      revision: {
        revisor: '0000005',
        desde: 'Revisiones pendientes',
        estadoVenta: 'C',
      },
    });
  });

  it('si otro revisor ya firmó, avisa', async () => {
    const { service } = armar({ estadoRevision: 'R' });
    await expect(
      service.revisar(
        '00000022026001',
        { cod_usu_revisor: '0000005', password_revisor: 'x' },
        '001',
        '0000005',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('el vendedor no puede revisar su propia venta', async () => {
    const { service, usuarios } = armar();
    await expect(
      service.revisar(
        '00000022026001',
        { cod_usu_revisor: '0000002', password_revisor: 'x' },
        '001',
        '0000002',
      ),
    ).rejects.toThrow('no puede revisarla');
    expect(usuarios.verificarFirma).not.toHaveBeenCalled();
  });
});
