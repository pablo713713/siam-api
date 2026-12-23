import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntradaAuditoria } from '../auditoria/auditoria.service';

interface Consultable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** De dónde firmó el revisor. */
export type OrigenRevision = 'PREVENTA' | 'REVISIONES';

export interface RevisionPendiente {
  codVenta: string;
  creado: string;
  fecha: string;
  total: number;
  estadoVenta: string;
  codUsuVendedor: string;
  nomVendedor: string;
  nomCliente: string | null;
  apeCliente: string | null;
  razonSocial: string | null;
  items: number;
}

/**
 * Revisiones pendientes de las preventas (SISTEMA_VENTA_REVISION, bloque 19).
 * Cada preventa espera aquí la firma de un Revisor; el registro de auditoría
 * de la preventa se guarda en DATOS_AUDITORIA y se sube al firmarse.
 * Si la tabla no existe todavía, todo sigue como antes (auditoría inmediata,
 * sin bloqueo del vendedor).
 */
@Injectable()
export class RevisionesVentaService {
  private readonly logger = new Logger(RevisionesVentaService.name);
  private lista: boolean | null = null;

  constructor(private readonly dataSource: DataSource) {}

  async disponible(): Promise<boolean> {
    if (this.lista) return true;
    const r: { ok: number | null }[] = await this.dataSource.query(
      `SELECT OBJECT_ID('dbo.SISTEMA_VENTA_REVISION', 'U') as ok`,
    );
    this.lista = r[0]?.ok != null;
    if (!this.lista) {
      this.logger.warn(
        'Falta SISTEMA_VENTA_REVISION: ejecute el bloque 19 de sql/siam_scripts.sql.',
      );
    }
    return this.lista;
  }

  /** Preventa del vendedor que todavía espera revisión (la venta no está anulada). */
  async pendienteDeVendedor(
    cod_usu: string,
    db: Consultable = this.dataSource,
  ) {
    if (!(await this.disponible())) return null;
    const r = (await db.query(
      `
      SELECT TOP 1 r.COD_VENTA as codVenta, v.TOTAL as total, v.FECHA as fecha, v.ESTADO as estadoVenta
      FROM SISTEMA_VENTA_REVISION r WITH (UPDLOCK, HOLDLOCK)
      INNER JOIN VENTA v ON v.COD_VENTA = r.COD_VENTA
      WHERE r.COD_USU_VENDEDOR = @0 AND r.ESTADO = 'P' AND v.ESTADO <> 'A'
      ORDER BY r.CREADO DESC
    `,
      [cod_usu],
    )) as {
      codVenta: string;
      total: number;
      fecha: string;
      estadoVenta: string;
    }[];
    return r[0]
      ? {
          ...r[0],
          codVenta: String(r[0].codVenta).trim(),
          total: Number(r[0].total),
        }
      : null;
  }

  /** Deja la preventa pendiente de revisión, con su registro de auditoría en espera. */
  async registrarPendiente(
    db: Consultable,
    v: {
      cod_venta: string;
      cod_emp: string;
      cod_usu: string;
      auditoria: EntradaAuditoria;
    },
  ) {
    await db.query(
      `
      INSERT INTO SISTEMA_VENTA_REVISION (COD_VENTA, COD_EMP, COD_USU_VENDEDOR, ESTADO, DATOS_AUDITORIA)
      VALUES (@0, @1, @2, 'P', @3)
    `,
      [v.cod_venta, v.cod_emp, v.cod_usu, JSON.stringify(v.auditoria)],
    );
  }

  /**
   * Cierra la revisión pendiente (R = firmada, X = venta anulada) y devuelve el
   * registro de auditoría que esperaba. null si la venta no estaba pendiente.
   * El UPDATE con ESTADO = 'P' evita que dos revisores firmen a la vez.
   */
  async cerrar(
    db: Consultable,
    cod_venta: string,
    estado: 'R' | 'X',
    revisor?: { cod_usu: string; origen: OrigenRevision },
  ): Promise<EntradaAuditoria | null> {
    if (!(await this.disponible())) return null;
    const r = (await db.query(
      `
      UPDATE SISTEMA_VENTA_REVISION
      SET ESTADO = @1, COD_USU_REVISOR = @2, ORIGEN = @3,
          REVISADO = CASE WHEN @1 = 'R' THEN DATEADD(HOUR, -4, SYSUTCDATETIME()) ELSE NULL END
      OUTPUT INSERTED.DATOS_AUDITORIA as datos
      WHERE COD_VENTA = @0 AND ESTADO = 'P'
    `,
      [cod_venta, estado, revisor?.cod_usu ?? null, revisor?.origen ?? null],
    )) as { datos: string | null }[];
    if (!r.length) return null;
    try {
      return r[0].datos ? (JSON.parse(r[0].datos) as EntradaAuditoria) : null;
    } catch {
      return null;
    }
  }

  /** Estado de la revisión de una venta: null si la venta no pasó por este flujo. */
  async estado(cod_venta: string): Promise<{
    estado: string;
    revisor: string | null;
    revisado: string | null;
  } | null> {
    if (!(await this.disponible())) return null;
    const r: {
      estado: string;
      revisor: string | null;
      revisado: string | null;
    }[] = await this.dataSource.query(
      `
      SELECT r.ESTADO as estado, r.REVISADO as revisado,
             NULLIF(LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))), '') as revisor
      FROM SISTEMA_VENTA_REVISION r
      LEFT JOIN USUARIO u ON u.COD_USU = r.COD_USU_REVISOR
      WHERE r.COD_VENTA = @0
    `,
      [cod_venta],
    );
    return r[0] ?? null;
  }

  /** Revisor (nombre) y si falta la revisión, para una lista de ventas. */
  async porVentas(
    cods: string[],
  ): Promise<Map<string, { pendiente: boolean; revisor: string | null }>> {
    const m = new Map<string, { pendiente: boolean; revisor: string | null }>();
    if (!cods.length || !(await this.disponible())) return m;
    for (let i = 0; i < cods.length; i += 500) {
      const lote = cods.slice(i, i + 500);
      const filas: {
        codVenta: string;
        estado: string;
        revisor: string | null;
      }[] = await this.dataSource.query(
        `
        SELECT r.COD_VENTA as codVenta, r.ESTADO as estado,
               NULLIF(LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))), '') as revisor
        FROM SISTEMA_VENTA_REVISION r
        LEFT JOIN USUARIO u ON u.COD_USU = r.COD_USU_REVISOR
        WHERE r.COD_VENTA IN (${lote.map((_, j) => `@${j}`).join(', ')})
      `,
        lote,
      );
      for (const f of filas) {
        m.set(String(f.codVenta).trim(), {
          pendiente: f.estado === 'P',
          revisor: f.estado === 'R' ? f.revisor : null,
        });
      }
    }
    return m;
  }

  /** Todas las preventas de la empresa que esperan revisión (de todos los vendedores). */
  async listarPendientes(cod_emp: string): Promise<RevisionPendiente[]> {
    // Sin la tabla, las preventas no entran a Revisiones pendientes: se avisa en vez
    // de mostrar una lista vacía que parece correcta
    if (!(await this.disponible())) {
      throw new ServiceUnavailableException(
        'Falta ejecutar el bloque 19 de sql/siam_scripts.sql (tabla SISTEMA_VENTA_REVISION). ' +
          'Hasta entonces las preventas no pasan por Revisiones pendientes.',
      );
    }
    const filas: RevisionPendiente[] = await this.dataSource.query(
      `
      SELECT
        r.COD_VENTA as codVenta, r.CREADO as creado, v.FECHA as fecha, v.TOTAL as total, v.ESTADO as estadoVenta,
        r.COD_USU_VENDEDOR as codUsuVendedor,
        LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as nomVendedor,
        c.NOM_CLI as nomCliente, c.APE_CLI as apeCliente, c.RAZON_SOCIAL as razonSocial,
        (SELECT COUNT(*) FROM DET_VENTA dv WHERE dv.COD_VENTA = r.COD_VENTA) as items
      FROM SISTEMA_VENTA_REVISION r
      INNER JOIN VENTA v ON v.COD_VENTA = r.COD_VENTA
      LEFT JOIN USUARIO u ON u.COD_USU = r.COD_USU_VENDEDOR
      LEFT JOIN CLIENTE c ON c.cod_cli = v.COD_CLI
      WHERE r.COD_EMP = @0 AND r.ESTADO = 'P' AND v.ESTADO <> 'A'
      ORDER BY r.CREADO ASC
    `,
      [cod_emp],
    );
    return filas.map((f) => ({
      ...f,
      codVenta: String(f.codVenta).trim(),
      total: Number(f.total),
      items: Number(f.items) || 0,
    }));
  }
}
