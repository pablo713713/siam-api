import { BadRequestException } from '@nestjs/common';
import { PagosQrService } from './pagos-qr.service';

describe('PagosQrService', () => {
  const firmante = {
    cod_usu: '0000200',
    alias: 'qr',
    nombreCompleto: 'ANA QUISPE',
  };
  const crear = (tabla: boolean) => {
    const db = {
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('OBJECT_ID') ? [{ ok: tabla ? 1 : null }] : [],
        ),
      ),
    };
    const usuarios = {
      rolCuentaQr: 'Cuenta QR',
      verificarFirma: jest.fn(() => Promise.resolve(firmante)),
    };
    return {
      svc: new PagosQrService(db as never, usuarios as never),
      db,
      usuarios,
    };
  };

  it('en efectivo no pide firma', async () => {
    const { svc, usuarios } = crear(true);
    await expect(
      svc.verificarCuenta({ metodo: 'EFECTIVO' }, '001'),
    ).resolves.toBeNull();
    await expect(svc.verificarCuenta(undefined, '001')).resolves.toBeNull();
    expect(usuarios.verificarFirma).not.toHaveBeenCalled();
  });

  it('con QR verifica la firma con el rol Cuenta QR', async () => {
    const { svc, usuarios } = crear(true);
    await expect(
      svc.verificarCuenta(
        { metodo: 'QR', cod_usu_cuenta_qr: '0000200', password_cuenta_qr: 'x' },
        '001',
      ),
    ).resolves.toBe(firmante);
    expect(usuarios.verificarFirma).toHaveBeenCalledWith(
      '0000200',
      'x',
      '001',
      'Cuenta QR',
    );
  });

  it('sin la tabla del bloque 12 rechaza el QR', async () => {
    const { svc } = crear(false);
    await expect(
      svc.verificarCuenta(
        { metodo: 'QR', cod_usu_cuenta_qr: '0000200', password_cuenta_qr: 'x' },
        '001',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('arma el texto de auditoría', () => {
    const { svc } = crear(true);
    expect(svc.sufijoAuditoria(firmante)).toBe(
      ' -pago QR a la cuenta de: ANA QUISPE',
    );
    expect(svc.sufijoAuditoria(null)).toBe('');
  });
});
