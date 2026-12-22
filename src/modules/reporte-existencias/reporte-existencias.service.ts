import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { patronLike } from '../productos/productos.service';
import {
  GenerarReporteDto,
  GuardarReporteDto,
} from './dto/reporte-existencias.dto';

/** Productos que entran como máximo en un reporte. */
export const MAX_FILAS_REPORTE = 5000;
/** Palabras por filtro (código de fábrica y descripción). */
const MAX_PALABRAS = 8;
/** Filas por INSERT del MOD AUTO (3 parámetros por fila; SQL Server admite 2100). */
const LOTE_MOD_AUTO = 500;

const CI = 'COLLATE SQL_Latin1_General_CP1_CI_AI';

export interface AlmacenReporte {
  codSuc: string;
  nombre: string;
  virtual: boolean;
}

export interface FilaReporte {
  idFab: number;
  codFab: string;
  descripcion: string;
  unidad: string | null;
  /** Cantidad por almacén (código → unidades). Sin stock = 0. */
  stock: Record<string, number>;
  total: number;
  /** CIFF en Bs = CIFF $ × dólar paralelo vigente. */
  ciffBs: number | null;
}

export interface ReporteGenerado {
  almacenes: AlmacenReporte[];
  filas: FilaReporte[];
  dolarParalelo: number | null;
  /** true si había más de MAX_FILAS_REPORTE productos y se cortó. */
  truncado: boolean;
}

/** Palabras de un filtro, en mayúsculas indistintas, máximo MAX_PALABRAS. */
function palabras(q?: string | null): string[] {
  return String(q ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_PALABRAS);
}

/**
 * Condiciones SQL de los filtros: cada palabra del filtro de código debe estar
 * en COD_FAB y cada palabra del de descripción en DESC_PRO (en cualquier parte,
 * sin distinguir mayúsculas ni tildes). Los dos filtros se combinan con AND.
 */
export function condicionesFiltro(
  f: { cod_fab?: string; descripcion?: string },
  desde: number,
): { sql: string[]; params: string[] } {
  const sql: string[] = [];
  const params: string[] = [];
  for (const w of palabras(f.cod_fab)) {
    sql.push(`pp.COD_FAB LIKE @${desde + params.length} ${CI}`);
    params.push(patronLike(w));
  }
  for (const w of palabras(f.descripcion)) {
    sql.push(`p.DESC_PRO LIKE @${desde + params.length} ${CI}`);
    params.push(patronLike(w));
  }
  return { sql, params };
}

const redondear = (n: number) => Math.round(n * 100) / 100;

@Injectable()
export class ReporteExistenciasService {
  constructor(private readonly dataSource: DataSource) {}

  /** Todos los almacenes de la empresa (todos se pueden elegir). */
  async almacenes(cod_emp: string): Promise<AlmacenReporte[]> {
    const filas: { codSuc: string; nombre: string; virtual: number | null }[] =
      await this.dataSource.query(
        `
      SELECT s.COD_SUC as codSuc, LTRIM(RTRIM(s.NOM_SUC)) as nombre, s.virtual as virtual
      FROM SUCURSAL s
      WHERE s.COD_EMP = @0
      ORDER BY s.COD_SUC
    `,
        [cod_emp],
      );
    return filas.map((a) => ({
      codSuc: String(a.codSuc).trim(),
      nombre: a.nombre,
      virtual: Number(a.virtual) === 1,
    }));
  }

  /**
   * Reporte de existencias: productos que coinciden con los filtros y, por cada
   * almacén elegido, cuántas unidades hay; el total y el CIFF en Bs.
   */
  async generar(
    cod_emp: string,
    dto: GenerarReporteDto,
  ): Promise<ReporteGenerado> {
    const filtro = condicionesFiltro(dto, 1);
    if (!filtro.sql.length) {
      throw new BadRequestException(
        'Escriba un código de fábrica o una descripción para buscar.',
      );
    }

    // Almacenes elegidos, solo de la empresa y en el orden de la lista
    const todos = await this.almacenes(cod_emp);
    const pedidos = new Set(dto.almacenes.map((a) => String(a).trim()));
    const almacenes = todos.filter((a) => pedidos.has(a.codSuc));
    if (almacenes.length !== pedidos.size) {
      throw new BadRequestException(
        'Algún almacén elegido no pertenece a su empresa.',
      );
    }

    const where = [`p.COD_EMP = @0`, `p.ESTADO = 'A'`, ...filtro.sql].join(
      ' AND ',
    );
    const params: unknown[] = [cod_emp, ...filtro.params];

    const productos: {
      idFab: number;
      codFab: string;
      descripcion: string;
      unidad: string | null;
      ciffSus: number | null;
    }[] = await this.dataSource.query(
      `
      SELECT TOP (${MAX_FILAS_REPORTE + 1})
        pp.ID_FAB    as idFab,
        LTRIM(RTRIM(pp.COD_FAB)) as codFab,
        LTRIM(RTRIM(p.DESC_PRO)) as descripcion,
        LTRIM(RTRIM(p.UNIDAD))   as unidad,
        pp.CIFFSus   as ciffSus
      FROM PROV_PRO pp
      INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE ${where}
      ORDER BY pp.COD_FAB, pp.ID_FAB
    `,
      params,
    );
    const truncado = productos.length > MAX_FILAS_REPORTE;
    if (truncado) productos.length = MAX_FILAS_REPORTE;

    // Stock de esos productos en los almacenes elegidos
    const stock = new Map<number, Record<string, number>>();
    if (productos.length) {
      const desde = params.length;
      const inAlm = almacenes.map((_, i) => `@${desde + i}`).join(', ');
      const filas: { idFab: number; codSuc: string; cantidad: number }[] =
        await this.dataSource.query(
          `
        SELECT sp.ID_FAB as idFab, sp.COD_SUC as codSuc, SUM(sp.CANTIDAD) as cantidad
        FROM SUC_PRO_PROV sp
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = sp.ID_FAB
        INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
        WHERE ${where} AND sp.COD_SUC IN (${inAlm})
        GROUP BY sp.ID_FAB, sp.COD_SUC
      `,
          [...params, ...almacenes.map((a) => a.codSuc)],
        );
      for (const f of filas) {
        const id = Number(f.idFab);
        const s = stock.get(id) ?? {};
        s[String(f.codSuc).trim()] = Number(f.cantidad) || 0;
        stock.set(id, s);
      }
    }

    const tc = await this.dolarParalelo(cod_emp);
    return {
      almacenes,
      dolarParalelo: tc,
      truncado,
      filas: productos.map((p) => {
        const s = stock.get(Number(p.idFab)) ?? {};
        const porAlmacen: Record<string, number> = {};
        for (const a of almacenes) porAlmacen[a.codSuc] = s[a.codSuc] ?? 0;
        const ciff = p.ciffSus == null ? null : Number(p.ciffSus);
        return {
          idFab: Number(p.idFab),
          codFab: p.codFab,
          descripcion: p.descripcion,
          unidad: p.unidad || null,
          stock: porAlmacen,
          total: Object.values(porAlmacen).reduce((t, n) => t + n, 0),
          ciffBs: ciff == null || tc == null ? null : redondear(ciff * tc),
        };
      }),
    };
  }

  private async dolarParalelo(cod_emp: string): Promise<number | null> {
    const r: { tc: number }[] = await this.dataSource.query(
      `
      SELECT TOP 1 TIPO_CAMBIO as tc FROM CAMBIO_DOLAR_PARALELO WHERE COD_EMP = @0 ORDER BY FECHA DESC
    `,
      [cod_emp],
    );
    const tc = Number(r[0]?.tc);
    return Number.isFinite(tc) && tc > 0 ? tc : null;
  }

  // ── Reportes guardados ─────────────────────────────────────────────────────

  async listarGuardados(cod_emp: string) {
    const filas: (Record<string, unknown> & {
      almacenes: string | null;
      conModAuto: number;
    })[] = await this.dataSource.query(
      `
      SELECT
        r.ID_REPORTE as id, r.NOMBRE as nombre, r.FILTRO_COD_FAB as codFab, r.FILTRO_DESC as descripcion,
        r.ALMACENES as almacenes, r.MODIFICADO as modificado, r.COD_USU_MOD as codUsuMod,
        LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as nomUsuMod,
        (SELECT COUNT(*) FROM SISTEMA_REPORTE_MOD_AUTO m WHERE m.ID_REPORTE = r.ID_REPORTE) as conModAuto
      FROM SISTEMA_REPORTE r
      LEFT JOIN USUARIO u ON u.COD_USU = r.COD_USU_MOD
      WHERE r.COD_EMP = @0
      ORDER BY r.MODIFICADO DESC
    `,
      [cod_emp],
    );
    return filas.map((f) => ({
      ...f,
      almacenes: String(f.almacenes ?? '')
        .split(',')
        .filter(Boolean),
      conModAuto: Number(f.conModAuto) || 0,
    }));
  }

  /** Abre un reporte guardado: vuelve a generarlo (stock de hoy) y trae su MOD AUTO. */
  async abrir(id: number, cod_emp: string) {
    const r = await this.cabecera(id, cod_emp);
    const almacenes = String(r.almacenes ?? '')
      .split(',')
      .filter(Boolean);
    const reporte = await this.generar(cod_emp, {
      cod_fab: r.codFab ?? undefined,
      descripcion: r.descripcion ?? undefined,
      almacenes,
    });
    const mod: { idFab: number; modAuto: string }[] =
      await this.dataSource.query(
        `
      SELECT ID_FAB as idFab, MOD_AUTO as modAuto FROM SISTEMA_REPORTE_MOD_AUTO WHERE ID_REPORTE = @0
    `,
        [id],
      );
    return {
      id,
      nombre: r.nombre,
      codFab: r.codFab,
      descripcion: r.descripcion,
      almacenesElegidos: almacenes,
      modAuto: Object.fromEntries(mod.map((m) => [Number(m.idFab), m.modAuto])),
      ...reporte,
    };
  }

  /** Crea (id = null) o reemplaza un reporte guardado con su MOD AUTO. */
  async guardar(
    id: number | null,
    dto: GuardarReporteDto,
    cod_emp: string,
    cod_usu: string,
  ) {
    if (!condicionesFiltro(dto, 0).sql.length) {
      throw new BadRequestException(
        'El reporte necesita un filtro de código de fábrica o de descripción.',
      );
    }
    const validos = new Set(
      (await this.almacenes(cod_emp)).map((a) => a.codSuc),
    );
    const almacenes = [...new Set(dto.almacenes.map((a) => a.trim()))];
    if (almacenes.some((a) => !validos.has(a))) {
      throw new BadRequestException(
        'Algún almacén elegido no pertenece a su empresa.',
      );
    }
    if (id != null) await this.cabecera(id, cod_emp);

    // Un MOD AUTO por producto (el último gana), sin vacíos
    const mod = new Map<number, string>();
    for (const m of dto.mod_auto) {
      const v = m.mod_auto.replace(/\s+/g, ' ').trim();
      if (v) mod.set(Number(m.id_fab), v);
    }

    const qr = this.dataSource.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      const nombre = dto.nombre.trim();
      const codFab = dto.cod_fab?.trim() || null;
      const desc = dto.descripcion?.trim() || null;
      let idFinal = id;
      if (idFinal == null) {
        const r = (await qr.query(
          `
          INSERT INTO SISTEMA_REPORTE (COD_EMP, NOMBRE, FILTRO_COD_FAB, FILTRO_DESC, ALMACENES, COD_USU, COD_USU_MOD)
          OUTPUT INSERTED.ID_REPORTE as id
          VALUES (@0, @1, @2, @3, @4, @5, @5)
        `,
          [cod_emp, nombre, codFab, desc, almacenes.join(','), cod_usu],
        )) as { id: number }[];
        idFinal = Number(r[0].id);
      } else {
        await qr.query(
          `
          UPDATE SISTEMA_REPORTE
          SET NOMBRE = @1, FILTRO_COD_FAB = @2, FILTRO_DESC = @3, ALMACENES = @4, COD_USU_MOD = @5,
              MODIFICADO = DATEADD(HOUR, -4, SYSUTCDATETIME())
          WHERE ID_REPORTE = @0
        `,
          [idFinal, nombre, codFab, desc, almacenes.join(','), cod_usu],
        );
        await qr.query(
          `DELETE FROM SISTEMA_REPORTE_MOD_AUTO WHERE ID_REPORTE = @0`,
          [idFinal],
        );
      }

      const filas = [...mod.entries()];
      for (let i = 0; i < filas.length; i += LOTE_MOD_AUTO) {
        const lote = filas.slice(i, i + LOTE_MOD_AUTO);
        const valores = lote
          .map((_, j) => `(@0, @${1 + j * 2}, @${2 + j * 2})`)
          .join(', ');
        await qr.query(
          `INSERT INTO SISTEMA_REPORTE_MOD_AUTO (ID_REPORTE, ID_FAB, MOD_AUTO) VALUES ${valores}`,
          [idFinal, ...lote.flatMap(([idFab, v]) => [idFab, v])],
        );
      }

      await qr.commitTransaction();
      return { id: idFinal, nombre, conModAuto: mod.size };
    } catch (e) {
      await qr.rollbackTransaction();
      throw e;
    } finally {
      await qr.release();
    }
  }

  async eliminar(id: number, cod_emp: string) {
    await this.cabecera(id, cod_emp);
    await this.dataSource.query(
      `DELETE FROM SISTEMA_REPORTE WHERE ID_REPORTE = @0`,
      [id],
    );
    return { id };
  }

  private async cabecera(id: number, cod_emp: string) {
    const r: {
      nombre: string;
      codFab: string | null;
      descripcion: string | null;
      almacenes: string;
    }[] = await this.dataSource.query(
      `
        SELECT NOMBRE as nombre, FILTRO_COD_FAB as codFab, FILTRO_DESC as descripcion, ALMACENES as almacenes
        FROM SISTEMA_REPORTE WHERE ID_REPORTE = @0 AND COD_EMP = @1
      `,
      [id, cod_emp],
    );
    if (!r.length) throw new NotFoundException('Reporte no encontrado');
    return r[0];
  }
}
