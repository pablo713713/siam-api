import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UsuariosService, type Firmante } from '../usuarios/usuarios.service';
import type { FiltrosPagoQrDto, PagoDto, TipoPagoQr } from './dto/pago.dto';

interface Consultable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

interface FilaPago {
  id: number;
  fecha: string;
  hora: string;
  tipo: TipoPagoQr;
  documento: string;
  nPago: string | null;
  monto: number | string;
  detalle: string | null;
  codUsuCuenta: string;
  cuenta: string;
  codUsuRegistra: string;
  vendedor: string;
  cliente: string | null;
}

interface FilaDetalle {
  codVenta: string;
  codFab: string;
  descPro: string;
  cantidad: number;
  precio: number | string;
}

/**
 * Pagos por QR (SISTEMA_PAGO_QR, bloque 12 de sql/siam_scripts.sql).
 * Ventas al contado, pagos de un crédito y pagos múltiples de créditos.
 */
@Injectable()
export class PagosQrService {
  private readonly logger = new Logger(PagosQrService.name);
  private tablaLista = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly usuarios: UsuariosService,
  ) {}

  async tablaDisponible(): Promise<boolean> {
    if (this.tablaLista) return true;
    const r = await this.dataSource.query<{ ok: number | null }[]>(
      `SELECT OBJECT_ID('dbo.SISTEMA_PAGO_QR', 'U') as ok`,
    );
    this.tablaLista = r[0]?.ok != null;
    if (!this.tablaLista)
      this.logger.warn(
        'Falta SISTEMA_PAGO_QR: ejecute el bloque 12 de sql/siam_scripts.sql.',
      );
    return this.tablaLista;
  }

  /**
   * Si el pago es por QR, verifica la firma del dueño de la cuenta (rol Cuenta QR).
   * Devuelve null si es en efectivo. Se llama ANTES de abrir la transacción.
   */
  async verificarCuenta(
    pago: PagoDto | undefined,
    cod_emp: string,
  ): Promise<Firmante | null> {
    if (!pago || pago.metodo !== 'QR') return null;
    if (!(await this.tablaDisponible())) {
      throw new BadRequestException(
        'El pago por QR aún no está habilitado: falta ejecutar el bloque 12 del script de base de datos.',
      );
    }
    return this.usuarios.verificarFirma(
      pago.cod_usu_cuenta_qr ?? '',
      pago.password_cuenta_qr ?? '',
      cod_emp,
      this.usuarios.rolCuentaQr,
    );
  }

  /** Inserta el registro del cobro, dentro de la transacción del llamador. */
  async registrar(
    db: Consultable,
    r: {
      cod_emp: string;
      tipo: TipoPagoQr;
      documento: string;
      n_pago?: string | null;
      monto: number;
      cuenta: Firmante;
      cod_usu_registra: string;
      detalle?: string | null;
    },
  ): Promise<void> {
    await db.query(
      `
      INSERT INTO SISTEMA_PAGO_QR (COD_EMP, TIPO, DOCUMENTO, N_PAGO, MONTO, COD_USU_CUENTA, COD_USU_REGISTRA, DETALLE)
      VALUES (@0, @1, @2, @3, @4, @5, @6, @7)
    `,
      [
        r.cod_emp,
        r.tipo,
        r.documento,
        r.n_pago ?? null,
        Math.round(r.monto * 100) / 100,
        r.cuenta.cod_usu,
        r.cod_usu_registra,
        r.detalle ? r.detalle.slice(0, 400) : null,
      ],
    );
  }

  /** Texto que se agrega a la descripción de auditoría. */
  sufijoAuditoria(cuenta: Firmante | null): string {
    return cuenta
      ? ` -pago QR a la cuenta de: ${cuenta.nombreCompleto || cuenta.alias}`
      : '';
  }

  /** Nombre de la cuenta QR de cada documento (para pintar en Confirmar venta). */
  async cuentasPorDocumento(
    tipo: TipoPagoQr,
    documentos: string[],
  ): Promise<Map<string, string>> {
    const res = new Map<string, string>();
    const docs = [...new Set(documentos.filter(Boolean))];
    if (docs.length === 0 || !(await this.tablaDisponible())) return res;
    const placeholders = docs.map((_, i) => `@${i + 1}`).join(', ');
    const filas = await this.dataSource.query<
      { documento: string; cuenta: string }[]
    >(
      `
      SELECT q.DOCUMENTO as documento,
             LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as cuenta
      FROM SISTEMA_PAGO_QR q
      INNER JOIN USUARIO u ON u.COD_USU = q.COD_USU_CUENTA
      WHERE q.TIPO = @0 AND q.DOCUMENTO IN (${placeholders})
    `,
      [tipo, ...docs],
    );
    for (const f of filas) res.set(String(f.documento).trim(), f.cuenta);
    return res;
  }

  async listar(f: FiltrosPagoQrDto, cod_emp: string) {
    const page = f.page ?? 1;
    const limit = f.limit ?? 50;
    if (!(await this.tablaDisponible())) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0, montoTotal: 0 },
        tablaDisponible: false,
      };
    }
    const params: unknown[] = [cod_emp];
    const where: string[] = ['q.COD_EMP = @0'];
    const add = (cond: (i: number) => string, valor: unknown) => {
      params.push(valor);
      where.push(cond(params.length - 1));
    };
    if (f.fecha_ini) add((i) => `q.FECHA >= @${i}`, f.fecha_ini);
    if (f.fecha_fin) add((i) => `q.FECHA <= @${i}`, f.fecha_fin);
    if (f.tipo) add((i) => `q.TIPO = @${i}`, f.tipo);
    if (f.cod_usu_cuenta)
      add((i) => `q.COD_USU_CUENTA = @${i}`, f.cod_usu_cuenta);
    if (f.cod_usu_registra)
      add((i) => `q.COD_USU_REGISTRA = @${i}`, f.cod_usu_registra);
    if (f.q?.trim())
      add(
        (i) => `q.DOCUMENTO LIKE @${i}`,
        `%${f.q.trim().replace(/[[%_]/g, (c) => `[${c}]`)}%`,
      );
    const filtro = where.join(' AND ');

    const resumen = (
      await this.dataSource.query<
        { total: number | string; monto: number | string }[]
      >(
        `SELECT COUNT_BIG(*) as total, ISNULL(SUM(q.MONTO), 0) as monto FROM SISTEMA_PAGO_QR q WHERE ${filtro}`,
        params,
      )
    )[0] ?? { total: 0, monto: 0 };
    const total = Number(resumen.total ?? 0);

    params.push((page - 1) * limit, limit);
    const filas = await this.dataSource.query<FilaPago[]>(
      `
      SELECT q.ID_PAGO_QR as id, CONVERT(VARCHAR(10), q.FECHA_HORA, 23) as fecha,
             CONVERT(VARCHAR(8), q.FECHA_HORA, 108) as hora,
             q.TIPO as tipo, q.DOCUMENTO as documento, q.N_PAGO as nPago, q.MONTO as monto, q.DETALLE as detalle,
             q.COD_USU_CUENTA as codUsuCuenta,
             LTRIM(RTRIM(ISNULL(uc.NOM_USU, '') + ' ' + ISNULL(uc.AP_USU, ''))) as cuenta,
             q.COD_USU_REGISTRA as codUsuRegistra,
             LTRIM(RTRIM(ISNULL(ur.NOM_USU, '') + ' ' + ISNULL(ur.AP_USU, ''))) as vendedor,
             -- RAZON_SOCIAL 'NINGUNO' / '0' es el valor vacío del sistema legacy:
             -- en ese caso, nombre y apellido (igual que Ventas realizadas)
             CASE WHEN LTRIM(RTRIM(ISNULL(c.RAZON_SOCIAL, ''))) IN ('', '0', '.', 'NINGUNO')
                  THEN NULLIF(LTRIM(RTRIM(
                         CASE WHEN LTRIM(RTRIM(ISNULL(c.NOM_CLI, ''))) IN ('NINGUNO', '0') THEN '' ELSE ISNULL(c.NOM_CLI, '') END + ' ' +
                         CASE WHEN LTRIM(RTRIM(ISNULL(c.APE_CLI, ''))) IN ('NINGUNO', '0') THEN '' ELSE ISNULL(c.APE_CLI, '') END
                       )), '')
                  ELSE LTRIM(RTRIM(c.RAZON_SOCIAL)) END as cliente
      FROM SISTEMA_PAGO_QR q
      INNER JOIN USUARIO uc ON uc.COD_USU = q.COD_USU_CUENTA
      INNER JOIN USUARIO ur ON ur.COD_USU = q.COD_USU_REGISTRA
      LEFT JOIN VENTA v   ON q.TIPO = 'VENTA'        AND v.COD_VENTA = q.DOCUMENTO
      LEFT JOIN CREDITO k ON q.TIPO = 'PAGO_CREDITO' AND k.COD_CRE   = q.DOCUMENTO
      LEFT JOIN CLIENTE c ON c.cod_cli = CASE
             WHEN q.TIPO = 'VENTA'        THEN v.COD_CLI
             WHEN q.TIPO = 'PAGO_CREDITO' THEN k.COD_CLI
             ELSE TRY_CAST(q.DOCUMENTO AS INT) END
      WHERE ${filtro}
      ORDER BY q.FECHA_HORA DESC, q.ID_PAGO_QR DESC
      OFFSET @${params.length - 2} ROWS FETCH NEXT @${params.length - 1} ROWS ONLY
    `,
      params,
    );

    // Productos de cada venta cobrada por QR
    const ventas = filas
      .filter((r) => r.tipo === 'VENTA')
      .map((r) => String(r.documento).trim());
    const productos = new Map<
      string,
      { codFab: string; descPro: string; cantidad: number; precio: number }[]
    >();
    if (ventas.length > 0) {
      const ph = ventas.map((_, i) => `@${i}`).join(', ');
      const det = await this.dataSource.query<FilaDetalle[]>(
        `
        SELECT dv.COD_VENTA as codVenta, dv.COD_FAB as codFab, p.DESC_PRO as descPro,
               dv.CANTIDAD as cantidad, dv.PRECIO_VENTA as precio
        FROM DET_VENTA dv
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = dv.ID_FAB
        INNER JOIN PRODUCTO p  ON p.ID_PRO = pp.ID_PRO
        WHERE dv.COD_VENTA IN (${ph})
      `,
        ventas,
      );
      for (const d of det) {
        const k = String(d.codVenta).trim();
        const lista = productos.get(k) ?? [];
        lista.push({
          codFab: d.codFab,
          descPro: d.descPro,
          cantidad: Number(d.cantidad),
          precio: Number(d.precio),
        });
        productos.set(k, lista);
      }
    }

    return {
      data: filas.map((r) => ({
        ...r,
        documento: String(r.documento).trim(),
        monto: Number(r.monto),
        productos: productos.get(String(r.documento).trim()) ?? [],
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        montoTotal: Number(resumen.monto ?? 0),
      },
      tablaDisponible: true,
    };
  }

  /** Cuentas QR y usuarios que cobraron (para los filtros). */
  async filtros(cod_emp: string) {
    if (!(await this.tablaDisponible())) return { cuentas: [], vendedores: [] };
    const nombres = (col: string) =>
      this.dataSource.query<{ codUsu: string; nombre: string }[]>(
        `
      SELECT DISTINCT q.${col} as codUsu,
             LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as nombre
      FROM SISTEMA_PAGO_QR q
      INNER JOIN USUARIO u ON u.COD_USU = q.${col}
      WHERE q.COD_EMP = @0
      ORDER BY nombre
    `,
        [cod_emp],
      );
    return {
      cuentas: await nombres('COD_USU_CUENTA'),
      vendedores: await nombres('COD_USU_REGISTRA'),
    };
  }
}
