import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { patronLike } from '../productos/productos.service';
import {
  ClasificacionDto,
  GenerarReporteDto,
  GuardarReporteDto,
} from './dto/reporte-existencias.dto';
import { COD_SUC_PRINCIPAL } from '../almacenes/almacenes.constants';
import { conAlmacenVenta, sqlAlmacenVenta } from '../ventas/almacen-venta';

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
  /** Se listaron solo productos con TOTAL > 0. */
  soloConExistencia: boolean;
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

/** Días máximos del período de la clasificación (unos 10 años). */
const MAX_DIAS_PERIODO = 3660;

const aFecha = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

/**
 * Meses del período [desde, hasta] (ambos días incluidos): meses enteros de
 * calendario más la fracción de días (÷ 30,4375). Del 30/06 al 29/12 son 6,00.
 */
export function mesesEntre(desde: string, hasta: string): number {
  const ini = aFecha(desde);
  const fin = aFecha(hasta);
  fin.setUTCDate(fin.getUTCDate() + 1); // fin exclusivo
  let enteros =
    (fin.getUTCFullYear() - ini.getUTCFullYear()) * 12 +
    (fin.getUTCMonth() - ini.getUTCMonth());
  const sumar = (n: number) => {
    const d = new Date(ini);
    d.setUTCMonth(d.getUTCMonth() + n);
    return d;
  };
  while (enteros > 0 && sumar(enteros) > fin) enteros -= 1;
  const resto = (fin.getTime() - sumar(enteros).getTime()) / 86_400_000;
  return redondear(enteros + resto / 30.4375);
}

export interface VentasPeriodo {
  /** Unidades vendidas por la sucursal en el período, menos las devueltas. */
  ventas: number;
  /** Última venta del período (null si no hubo). */
  ultimaVenta: string | null;
}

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
    const desde = params.length;
    const inAlm = almacenes.map((_, i) => `@${desde + i}`).join(', ');
    const codAlm = almacenes.map((a) => a.codSuc);
    // "Solo productos con existencia": TOTAL > 0 en los almacenes elegidos. Va en el
    // SQL para que el tope de filas cuente solo esos productos.
    const conExistencia = dto.solo_con_existencia
      ? `AND (SELECT ISNULL(SUM(sx.CANTIDAD), 0) FROM SUC_PRO_PROV sx
              WHERE sx.ID_FAB = pp.ID_FAB AND sx.COD_SUC IN (${inAlm})) > 0`
      : '';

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
      WHERE ${where} ${conExistencia}
      ORDER BY pp.COD_FAB, pp.ID_FAB
    `,
      dto.solo_con_existencia ? [...params, ...codAlm] : params,
    );
    const truncado = productos.length > MAX_FILAS_REPORTE;
    if (truncado) productos.length = MAX_FILAS_REPORTE;

    // Stock de esos productos en los almacenes elegidos
    const stock = new Map<number, Record<string, number>>();
    if (productos.length) {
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
          [...params, ...codAlm],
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
      soloConExistencia: !!dto.solo_con_existencia,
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

  /**
   * Reporte 3 (clasificación): por cada producto del reporte, las unidades
   * vendidas por una sucursal (por defecto MOTOR ZONE) en el período, menos las
   * devueltas, y la fecha de la última venta del período.
   *  - Suman: ventas al contado (preventa P, confirmada C y antiguas D; no las
   *    anuladas) que salieron de la sucursal (ver almacen-venta.ts), créditos
   *    de la sucursal y lo que el cliente se lleva en un
   *    cambio de producto.
   *  - Restan: devoluciones de contado y de crédito, por la fecha de la devolución.
   * Son los mismos movimientos que muestra el kardex de esa sucursal.
   */
  async clasificacion(cod_emp: string, dto: ClasificacionDto) {
    if (dto.desde > dto.hasta) {
      throw new BadRequestException(
        'La fecha de inicio no puede ser posterior a la de fin.',
      );
    }
    const dias =
      (aFecha(dto.hasta).getTime() - aFecha(dto.desde).getTime()) / 86_400_000 +
      1;
    if (dias > MAX_DIAS_PERIODO) {
      throw new BadRequestException('El período puede ser de hasta 10 años.');
    }

    const filtro = condicionesFiltro(dto, 1);
    if (!filtro.sql.length) {
      throw new BadRequestException(
        'Escriba un código de fábrica o una descripción para buscar.',
      );
    }
    const where = [`p.COD_EMP = @0`, `p.ESTADO = 'A'`, ...filtro.sql].join(
      ' AND ',
    );
    const pDesde = 1 + filtro.params.length;
    const pHasta = pDesde + 1;
    const pSuc = pHasta + 1;
    // Sucursal cuyas ventas se calculan (por defecto MOTOR ZONE)
    const codSuc = (dto.cod_suc_ventas || COD_SUC_PRINCIPAL).trim();
    const sucursal = (await this.almacenes(cod_emp)).find(
      (a) => a.codSuc === codSuc,
    );
    if (!sucursal) {
      throw new BadRequestException(
        'La sucursal de ventas no pertenece a su empresa.',
      );
    }
    const suc = `@${pSuc}`;
    // VENTA tiene las ventas de toda la empresa: solo cuentan las que salieron de esa sucursal
    const almVenta = sqlAlmacenVenta(
      'v',
      await conAlmacenVenta(this.dataSource),
    );
    // CAST AS DATE: 'AAAA-MM-DD' se lee igual con cualquier idioma del login (DATETIME no)
    const rango = (col: string) =>
      `${col} >= CAST(@${pDesde} AS DATE) AND ${col} < DATEADD(DAY, 1, CAST(@${pHasta} AS DATE))`;
    const mz = `'${COD_SUC_PRINCIPAL}'`;
    const sucCredito = `ISNULL(cr.COD_SUC, ${mz}) = ${suc}`;

    const ok: { ok: number | null }[] = await this.dataSource.query(
      `SELECT OBJECT_ID('dbo.SISTEMA_DEVOLUCION_REGISTRO', 'U') as ok`,
    );
    const conRegistro = ok[0]?.ok != null;
    const regContado = conRegistro
      ? `- ISNULL((SELECT SUM(r.CANTIDAD) FROM SISTEMA_DEVOLUCION_REGISTRO r
                   WHERE r.TIPO_DOC = 'VENTA' AND r.COD_DOC = dd.COD_VENTA
                     AND r.ID_FAB = dd.ID_FAB AND r.MOVIMIENTO = 'DEVUELVE'), 0)`
      : '';
    const regCredito = conRegistro
      ? `AND NOT EXISTS (SELECT 1 FROM SISTEMA_DEVOLUCION_REGISTRO r
                       WHERE r.TIPO_DOC = 'CREDITO' AND r.COD_DEVC = ddc.COD_DEVC)`
      : '';
    const conRegistroSql = conRegistro
      ? `
        UNION ALL
        -- Cambio de producto en un crédito: lo que se lleva se agrega a DET_CREDITO
        -- (con la fecha del crédito); se cuenta en la fecha del cambio
        SELECT r.ID_FAB, -r.CANTIDAD, cr.FEC_INICIO, 0
        FROM SISTEMA_DEVOLUCION_REGISTRO r
        INNER JOIN CREDITO cr ON cr.COD_CRE = r.COD_DOC
        WHERE r.TIPO_DOC = 'CREDITO' AND r.MOVIMIENTO = 'LLEVA'
          AND ${sucCredito} AND ${rango('cr.FEC_INICIO')}
          AND r.ID_FAB IN (SELECT ID_FAB FROM prods)
        UNION ALL
        SELECT r.ID_FAB, r.CANTIDAD, CAST(r.FECHA_HORA AS DATETIME), 1
        FROM SISTEMA_DEVOLUCION_REGISTRO r
        INNER JOIN CREDITO cr ON cr.COD_CRE = r.COD_DOC
        WHERE r.TIPO_DOC = 'CREDITO' AND r.MOVIMIENTO = 'LLEVA'
          AND ${sucCredito} AND ${rango('r.FECHA_HORA')}
          AND r.ID_FAB IN (SELECT ID_FAB FROM prods)
        UNION ALL
        -- Devoluciones firmadas (contado y crédito) de ventas de la sucursal,
        -- por la fecha de la devolución
        SELECT r.ID_FAB, -r.CANTIDAD, CAST(r.FECHA_HORA AS DATETIME), 0
        FROM SISTEMA_DEVOLUCION_REGISTRO r
        LEFT JOIN VENTA v ON r.TIPO_DOC = 'VENTA' AND v.COD_VENTA = r.COD_DOC
        LEFT JOIN CREDITO cr ON r.TIPO_DOC = 'CREDITO' AND cr.COD_CRE = r.COD_DOC
        WHERE r.MOVIMIENTO = 'DEVUELVE' AND ${rango('r.FECHA_HORA')}
          AND r.ID_FAB IN (SELECT ID_FAB FROM prods)
          AND ((r.TIPO_DOC = 'VENTA' AND ${almVenta} = ${suc})
            OR (r.TIPO_DOC = 'CREDITO' AND ${sucCredito}))`
      : '';

    const filas: {
      idFab: number;
      ventas: number | null;
      ultimaVenta: string | null;
    }[] = await this.dataSource.query(
      `
      WITH prods AS (
        SELECT pp.ID_FAB
        FROM PROV_PRO pp
        INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
        WHERE ${where}
      ),
      mov (idFab, cantidad, fecha, esVenta) AS (
        -- Ventas al contado que salieron de la sucursal
        SELECT dv.ID_FAB, dv.CANTIDAD, v.FECHA, 1
        FROM DET_VENTA dv
        INNER JOIN VENTA v ON v.COD_VENTA = dv.COD_VENTA
        WHERE v.ESTADO IN ('P', 'C', 'D') AND ${rango('v.FECHA')}
          AND dv.ID_FAB IN (SELECT ID_FAB FROM prods)
          AND ${almVenta} = ${suc}
        UNION ALL
        -- Créditos de la sucursal
        SELECT dc.ID_FAB, dc.CANTIDAD, cr.FEC_INICIO, 1
        FROM DET_CREDITO dc
        INNER JOIN CREDITO cr ON cr.COD_CRE = dc.COD_CRE
        WHERE ${sucCredito} AND ${rango('cr.FEC_INICIO')}
          AND dc.ID_FAB IN (SELECT ID_FAB FROM prods)
        UNION ALL
        -- Devoluciones de contado del sistema anterior (sin registro firmado)
        SELECT dd.ID_FAB, -(dd.CANTIDAD ${regContado}), d.FECHA, 0
        FROM DET_DEVOLUCION dd
        INNER JOIN DEVOLUCION d ON d.COD_VENTA = dd.COD_VENTA
        INNER JOIN VENTA v ON v.COD_VENTA = d.COD_VENTA
        WHERE ${rango('d.FECHA')} AND dd.CANTIDAD ${regContado} > 0
          AND dd.ID_FAB IN (SELECT ID_FAB FROM prods)
          AND ${almVenta} = ${suc}
        UNION ALL
        -- Devoluciones de crédito sin registro firmado
        SELECT ddc.ID_FAB, -ddc.CANTIDAD, dvc.FECHA, 0
        FROM DET_DEVOLUCION_CREDITO ddc
        INNER JOIN DEVOLUCION_CREDITO dvc ON dvc.COD_DEVC = ddc.COD_DEVC
        INNER JOIN CREDITO cr ON cr.COD_CRE = dvc.COD_CRE
        WHERE ${rango('dvc.FECHA')} ${regCredito} AND ${sucCredito}
          AND ddc.ID_FAB IN (SELECT ID_FAB FROM prods)
        ${conRegistroSql}
      )
      SELECT idFab, SUM(cantidad) as ventas,
             MAX(CASE WHEN esVenta = 1 THEN fecha END) as ultimaVenta
      FROM mov
      GROUP BY idFab
    `,
      [cod_emp, ...filtro.params, dto.desde, dto.hasta, codSuc],
    );

    const porProducto: Record<number, VentasPeriodo> = {};
    for (const f of filas) {
      porProducto[Number(f.idFab)] = {
        ventas: Number(f.ventas) || 0,
        ultimaVenta: f.ultimaVenta ?? null,
      };
    }
    return {
      desde: dto.desde,
      hasta: dto.hasta,
      codSuc,
      nomSuc: sucursal.nombre,
      meses: mesesEntre(dto.desde, dto.hasta),
      ventas: porProducto,
    };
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
      solo_con_existencia: !!r.soloConExistencia,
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
      clasifDesde: r.clasifDesde,
      clasifHasta: r.clasifHasta,
      clasifCodSuc: r.clasifCodSuc,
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
    if (dto.clasif_cod_suc && !validos.has(dto.clasif_cod_suc.trim())) {
      throw new BadRequestException(
        'La sucursal de ventas no pertenece a su empresa.',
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

      // Período de la clasificación (reporte 3), si se usó y existe la columna
      if (await this.conPeriodo()) {
        const desde =
          dto.clasif_desde && dto.clasif_hasta ? dto.clasif_desde : null;
        const hasta = desde ? dto.clasif_hasta : null;
        await qr.query(
          `UPDATE SISTEMA_REPORTE SET CLASIF_DESDE = CAST(@1 AS DATE), CLASIF_HASTA = CAST(@2 AS DATE)
           WHERE ID_REPORTE = @0`,
          [idFinal, desde, hasta],
        );
      }

      // Opciones (bloque 22): solo con existencia y sucursal de ventas de la clasificación
      if (await this.conOpciones()) {
        await qr.query(
          `UPDATE SISTEMA_REPORTE SET SOLO_CON_EXISTENCIA = @1, CLASIF_COD_SUC = @2 WHERE ID_REPORTE = @0`,
          [
            idFinal,
            dto.solo_con_existencia ? 1 : 0,
            dto.clasif_cod_suc?.trim() || null,
          ],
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

  private conPeriodoLista: boolean | null = null;

  /** ¿Existen las columnas del período de la clasificación (bloque 20)? */
  private async conPeriodo(): Promise<boolean> {
    if (this.conPeriodoLista) return true;
    const r: { ok: number | null }[] = await this.dataSource.query(
      `SELECT COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_DESDE') as ok`,
    );
    this.conPeriodoLista = r[0]?.ok != null;
    return this.conPeriodoLista;
  }

  private conOpcionesLista = false;

  /** ¿Existen las columnas de opciones de los reportes (bloque 22)? */
  private async conOpciones(): Promise<boolean> {
    if (this.conOpcionesLista) return true;
    const r: { ok: number | null }[] = await this.dataSource.query(
      `SELECT COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_COD_SUC') as ok`,
    );
    this.conOpcionesLista = r[0]?.ok != null;
    return this.conOpcionesLista;
  }

  private async cabecera(id: number, cod_emp: string) {
    const periodo = (await this.conPeriodo())
      ? `CONVERT(VARCHAR(10), CLASIF_DESDE, 23) as clasifDesde, CONVERT(VARCHAR(10), CLASIF_HASTA, 23) as clasifHasta`
      : `CAST(NULL AS VARCHAR(10)) as clasifDesde, CAST(NULL AS VARCHAR(10)) as clasifHasta`;
    const opciones = (await this.conOpciones())
      ? `CAST(SOLO_CON_EXISTENCIA AS INT) as soloConExistencia, CLASIF_COD_SUC as clasifCodSuc`
      : `0 as soloConExistencia, CAST(NULL AS VARCHAR(5)) as clasifCodSuc`;
    const r: {
      nombre: string;
      codFab: string | null;
      descripcion: string | null;
      almacenes: string;
      clasifDesde: string | null;
      clasifHasta: string | null;
      soloConExistencia: number;
      clasifCodSuc: string | null;
    }[] = await this.dataSource.query(
      `
        SELECT NOMBRE as nombre, FILTRO_COD_FAB as codFab, FILTRO_DESC as descripcion, ALMACENES as almacenes,
               ${periodo}, ${opciones}
        FROM SISTEMA_REPORTE WHERE ID_REPORTE = @0 AND COD_EMP = @1
      `,
      [id, cod_emp],
    );
    if (!r.length) throw new NotFoundException('Reporte no encontrado');
    return r[0];
  }
}
