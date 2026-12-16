import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Cliente } from '../clientes/entities/cliente.entity';
import { RangoFechasDto } from './dto/rango-fechas.dto';

/**
 * Ventas completadas: 'C' las confirma SIAM y 'D' es como el sistema anterior
 * guardaba sus ventas terminadas (casi todo el historial). 'P' es pendiente,
 * 'A' anulada y 'E' no se cuenta como venta.
 *
 * Las fechas llegan sin hora ('2026-12-15'): el rango termina al inicio del día
 * siguiente para incluir todo el último día (antes, "Hoy" daba siempre cero).
 */
const ESTADOS_VENTA_COMPLETADA = "'C', 'D'";

@Injectable()
export class ReportesService {
  constructor(
    @InjectRepository(Cliente)
    private readonly clienteRepository: Repository<Cliente>,
  ) {}

  async getIngresosTotales(dto: RangoFechasDto, cod_emp: string) {
    const manager = this.clienteRepository.manager;

    const devoluciones = await manager
      .createQueryBuilder()
      .select('ISNULL(SUM(d.TOTAL), 0)', 'total')
      .from('DET_DEVOLUCION', 'd')
      .innerJoin('VENTA', 'v', 'v.COD_VENTA = d.COD_VENTA')
      .innerJoin('USUARIO', 'u', 'u.COD_USU = v.COD_USU')
      .innerJoin('SUCURSAL', 's', 's.COD_SUC = u.COD_SUC')
      .where('v.FECHA >= :inicio', { inicio: dto.fecha_inicio })
      .andWhere('v.FECHA < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
      .andWhere(`v.ESTADO IN (${ESTADOS_VENTA_COMPLETADA})`)
      .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
      .getRawOne();

    const totalDevoluciones = parseFloat(devoluciones.total) || 0;

    const ventas = await manager
      .createQueryBuilder()
      .select('ISNULL(SUM(v.TOTAL), 0)', 'total')
      .addSelect('COUNT(v.COD_VENTA)', 'cantidad')
      .from('VENTA', 'v')
      .innerJoin('USUARIO', 'u', 'u.COD_USU = v.COD_USU')
      .innerJoin('SUCURSAL', 's', 's.COD_SUC = u.COD_SUC')
      .where('v.FECHA >= :inicio', { inicio: dto.fecha_inicio })
      .andWhere('v.FECHA < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
      .andWhere(`v.ESTADO IN (${ESTADOS_VENTA_COMPLETADA})`)
      .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
      .getRawOne();

    const creditos = await manager
      .createQueryBuilder()
      // CD = cancelado con descuento: el ingreso real es TOTAL − descuento
      .select("ISNULL(SUM(c.TOTAL - CASE WHEN c.ESTADO = 'CD' THEN ISNULL(c.descuento, 0) ELSE 0 END), 0)", 'total')
      .addSelect('COUNT(c.COD_CRE)', 'cantidad')
      .from('CREDITO', 'c')
      .innerJoin('CLIENTE', 'cl', 'cl.cod_cli = c.COD_CLI')
      .innerJoin('SUCURSAL', 's', 's.COD_SUC = cl.COD_SUC')
      .where('c.FEC_INICIO >= :inicio', { inicio: dto.fecha_inicio })
      .andWhere('c.FEC_INICIO < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
      .andWhere("c.ESTADO IN ('C', 'CD')")
      .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
      .getRawOne();

    // Devoluciones de los mismos créditos (CREDITO.TOTAL no baja al devolver,
    // solo el SALDO): un crédito cerrado por devolución no es ingreso real
    const devolucionesCredito = await manager
      .createQueryBuilder()
      .select('ISNULL(SUM(ddc.TOTAL), 0)', 'total')
      .from('DET_DEVOLUCION_CREDITO', 'ddc')
      .innerJoin('CREDITO', 'c', 'c.COD_CRE = ddc.COD_CRE')
      .innerJoin('CLIENTE', 'cl', 'cl.cod_cli = c.COD_CLI')
      .innerJoin('SUCURSAL', 's', 's.COD_SUC = cl.COD_SUC')
      .where('c.FEC_INICIO >= :inicio', { inicio: dto.fecha_inicio })
      .andWhere('c.FEC_INICIO < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
      .andWhere("c.ESTADO IN ('C', 'CD')")
      .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
      .getRawOne();
    const totalDevolucionesCredito = parseFloat(devolucionesCredito.total) || 0;

    const totalVentasOriginal = parseFloat(ventas.total) || 0;
    const totalVentasNetas = Math.max(0, totalVentasOriginal - totalDevoluciones);
    const totalCreditos = Math.max(0, (parseFloat(creditos.total) || 0) - totalDevolucionesCredito);

    return {
      rango: dto,
      ventas_contado: { total: totalVentasNetas, cantidad: parseInt(ventas.cantidad) || 0 },
      ventas_credito: { total: totalCreditos, cantidad: parseInt(creditos.cantidad) || 0 },
      total_bruto: totalVentasNetas + totalCreditos,
      total_devoluciones: totalDevoluciones,
      total_devoluciones_credito: totalDevolucionesCredito,
    };
  }

async getCostosMercancia(dto: RangoFechasDto, cod_emp: string) {
  const manager = this.clienteRepository.manager;

  const costosVentas = await manager
    .createQueryBuilder()
    .select('ISNULL(SUM(dv.CANTIDAD * pp.CIF_CBBA), 0)', 'costo_total')
    .from('DET_VENTA', 'dv')
    .innerJoin('VENTA', 'v', 'v.COD_VENTA = dv.COD_VENTA')
    .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dv.ID_FAB')
    .innerJoin('USUARIO', 'u', 'u.COD_USU = v.COD_USU')
    .innerJoin('SUCURSAL', 's', 's.COD_SUC = u.COD_SUC')
    .where('v.FECHA >= :inicio', { inicio: dto.fecha_inicio })
    .andWhere('v.FECHA < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
    .andWhere(`v.ESTADO IN (${ESTADOS_VENTA_COMPLETADA})`)
    .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
    .getRawOne();

  const costosDevoluciones = await manager
    .createQueryBuilder()
    .select('ISNULL(SUM(dd.CANTIDAD * pp.CIF_CBBA), 0)', 'costo_total')
    .from('DET_DEVOLUCION', 'dd')
    .innerJoin('VENTA', 'v', 'v.COD_VENTA = dd.COD_VENTA')
    .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dd.ID_FAB')
    .innerJoin('USUARIO', 'u', 'u.COD_USU = v.COD_USU')
    .innerJoin('SUCURSAL', 's', 's.COD_SUC = u.COD_SUC')
    .where('v.FECHA >= :inicio', { inicio: dto.fecha_inicio })
    .andWhere('v.FECHA < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
    .andWhere(`v.ESTADO IN (${ESTADOS_VENTA_COMPLETADA})`)
    .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
    .getRawOne();

  const creditos = await manager
    .createQueryBuilder()
    .select('ISNULL(SUM(dc.CANTIDAD * pp.CIF_CBBA), 0)', 'costo_total')
    .from('DET_CREDITO', 'dc')
    .innerJoin('CREDITO', 'c', 'c.COD_CRE = dc.COD_CRE')
    .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dc.ID_FAB')
    .innerJoin('CLIENTE', 'cl', 'cl.cod_cli = c.COD_CLI')
    .innerJoin('SUCURSAL', 's', 's.COD_SUC = cl.COD_SUC')
    .where('c.FEC_INICIO >= :inicio', { inicio: dto.fecha_inicio })
    .andWhere('c.FEC_INICIO < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
    .andWhere("c.ESTADO IN ('C', 'CD')")
    .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
    .getRawOne();

  // Costo de lo devuelto en esos mismos créditos (la mercadería volvió al almacén)
  const costosDevCredito = await manager
    .createQueryBuilder()
    .select('ISNULL(SUM(ddc.CANTIDAD * pp.CIF_CBBA), 0)', 'costo_total')
    .from('DET_DEVOLUCION_CREDITO', 'ddc')
    .innerJoin('CREDITO', 'c', 'c.COD_CRE = ddc.COD_CRE')
    .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = ddc.ID_FAB')
    .innerJoin('CLIENTE', 'cl', 'cl.cod_cli = c.COD_CLI')
    .innerJoin('SUCURSAL', 's', 's.COD_SUC = cl.COD_SUC')
    .where('c.FEC_INICIO >= :inicio', { inicio: dto.fecha_inicio })
    .andWhere('c.FEC_INICIO < DATEADD(DAY, 1, :fin)', { fin: dto.fecha_fin })
    .andWhere("c.ESTADO IN ('C', 'CD')")
    .andWhere('s.COD_EMP = :cod_emp', { cod_emp })
    .getRawOne();

  const costoVentasNeto = Math.max(0, (parseFloat(costosVentas.costo_total) || 0) - (parseFloat(costosDevoluciones.costo_total) || 0));
  const costoCreditos = Math.max(0, (parseFloat(creditos.costo_total) || 0) - (parseFloat(costosDevCredito.costo_total) || 0));

  return {
    rango: dto,
    costo_ventas_contado: costoVentasNeto,
    costo_ventas_credito: costoCreditos,
    costo_total: costoVentasNeto + costoCreditos,
  };
}

async getGananciaNeta(dto: RangoFechasDto, cod_emp: string) {
  const [ingresos, costos] = await Promise.all([
    this.getIngresosTotales(dto, cod_emp),
    this.getCostosMercancia(dto, cod_emp),
  ]);

  const ganancia_neta = ingresos.total_bruto - costos.costo_total;
  const margen = ingresos.total_bruto > 0
    ? (ganancia_neta / ingresos.total_bruto) * 100
    : 0;

  return {
    rango: dto,
    ingresos_brutos: ingresos.total_bruto,
    costo_mercancia: costos.costo_total,
    ganancia_neta,
    margen_porcentaje: parseFloat(margen.toFixed(2)),
  };
}
}