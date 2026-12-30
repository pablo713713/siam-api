import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { listarRegistroDevoluciones } from '../devoluciones/registro-devolucion';
import { conAlmacenVenta, sqlAlmacenVenta } from '../ventas/almacen-venta';
import {
  COD_SUC_PRINCIPAL,
  NOM_SUC_PRINCIPAL,
} from '../almacenes/almacenes.constants';

export const TIPOS_DOCUMENTO_KARDEX = [
  'VENTA', 'CREDITO', 'REMISION_ENTRADA', 'REMISION_SALIDA', 'INVENTARIO',
] as const;
export type TipoDocumentoKardex = (typeof TIPOS_DOCUMENTO_KARDEX)[number];

interface Persona { codUsu: string | null; nombre: string | null }
interface Almacen { codSuc: string | null; nomSuc: string | null }

/** Respuesta común para la ventana de detalle del kardex. */
export interface DocumentoKardex {
  tipo: TipoDocumentoKardex;
  codigo: string;
  fecha: string;               // fecha y hora tal como están en la BD
  estado: string | null;
  usuario: Persona;            // quién la hizo (vendedor / quien emitió la remisión)
  cliente?: { codCli: number; nombre: string; ciNit: string | null } | null;
  origen?: Almacen | null;
  destino?: Almacen | null;
  recibe?: Persona | null;     // remisión de salida: quien recibe / se lleva
  firma?: {
    tipo: string; estado: string; fecha: string; hora: string;
    encargado: Persona; firmante: Persona;
  } | null;
  obs: string | null;
  datos: { etiqueta: string; valor: string }[];  // otros datos del documento
  items: {
    idFab: number; codFab: string; descPro: string | null; cantidad: number;
    precio?: number | null; subtotal?: number | null; devuelto?: number | null; obs?: string | null;
  }[];
  totales: { etiqueta: string; valor: number }[];
  pagos?: { nPago: string; fecha: string; monto: number; usuario: string | null }[];
  devoluciones?: unknown[];
}

const NOMBRE = (alias: string) =>
  `LTRIM(RTRIM(ISNULL(${alias}.NOM_USU, '') + ' ' + ISNULL(${alias}.AP_USU, '')))`;
const NOMBRE_CLIENTE = `CASE WHEN c.RAZON_SOCIAL IS NOT NULL AND LTRIM(RTRIM(c.RAZON_SOCIAL)) NOT IN ('', 'NINGUNO')
  THEN c.RAZON_SOCIAL ELSE LTRIM(RTRIM(ISNULL(c.NOM_CLI, '') + ' ' + ISNULL(c.APE_CLI, ''))) END`;

/**
 * Detalle de un documento del kardex (venta, crédito, remisiones, inventario),
 * siempre limitado a la empresa del usuario.
 */
@Injectable()
export class KardexDocumentoService {
  constructor(private readonly dataSource: DataSource) {}

  async obtener(tipo: string, codigo: string, cod_emp: string): Promise<DocumentoKardex> {
    const cod = String(codigo ?? '').trim();
    if (!cod) throw new BadRequestException('Indique el documento.');
    switch (tipo) {
      case 'VENTA': return this.venta(cod, cod_emp);
      case 'CREDITO': return this.credito(cod, cod_emp);
      case 'REMISION_ENTRADA': return this.remisionEntrada(cod, cod_emp);
      case 'REMISION_SALIDA': return this.remisionSalida(cod, cod_emp);
      case 'INVENTARIO': return this.inventario(cod, cod_emp);
      default: throw new BadRequestException(`Tipo de documento no válido: ${tipo}`);
    }
  }

  private noEncontrado(texto: string): never {
    throw new NotFoundException(`${texto} no encontrado.`);
  }

  private async venta(cod: string, cod_emp: string): Promise<DocumentoKardex> {
    const filas = await this.dataSource.query(`
      SELECT v.COD_VENTA as codigo, v.FECHA as fecha, v.ESTADO as estado, v.TOTAL as total,
             v.DESC_PROF as descuento, v.OBS as obs, v.FACTURA as factura, v.TIPO_VENTA as tipoVenta,
             v.COD_USU as codUsu, ${NOMBRE('u')} as nomUsu,
             c.cod_cli as codCli, ${NOMBRE_CLIENTE} as nomCli, c.NUM_CI_NIT as ciNit,
             sa.COD_SUC as codSucVenta, sa.NOM_SUC as nomSucVenta
      FROM VENTA v
      INNER JOIN USUARIO u ON u.COD_USU = v.COD_USU
      INNER JOIN SUCURSAL s ON s.COD_SUC = u.COD_SUC
      LEFT JOIN CLIENTE c ON c.cod_cli = v.COD_CLI
      -- almacén del que salió la venta (SIAM o sucursal del vendedor en el legacy)
      LEFT JOIN SUCURSAL sa ON sa.COD_SUC = ${sqlAlmacenVenta('v', await conAlmacenVenta(this.dataSource))}
      WHERE v.COD_VENTA = @0 AND s.COD_EMP = @1
    `, [cod, cod_emp]);
    const v = filas[0] ?? this.noEncontrado(`Venta ${cod}`);

    const items = await this.dataSource.query(`
      SELECT dv.ID_FAB as idFab, dv.COD_FAB as codFab, p.DESC_PRO as descPro, dv.CANTIDAD as cantidad,
             dv.PRECIO_VENTA as precio, ISNULL(dd.CANTIDAD, 0) as devuelto
      FROM DET_VENTA dv
      LEFT JOIN PROV_PRO pp ON pp.ID_FAB = dv.ID_FAB
      LEFT JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      LEFT JOIN DET_DEVOLUCION dd ON dd.COD_VENTA = dv.COD_VENTA AND dd.ID_FAB = dv.ID_FAB
      WHERE dv.COD_VENTA = @0
      ORDER BY dv.NRO
    `, [cod]);
    const totalDevuelto = Number((await this.dataSource.query(
      `SELECT ISNULL(SUM(TOTAL), 0) as t FROM DET_DEVOLUCION WHERE COD_VENTA = @0`, [cod],
    ))[0]?.t ?? 0);

    const estados: Record<string, string> = { C: 'Completada', P: 'Preventa (pendiente)', A: 'Anulada', D: 'Con devolución' };
    return {
      tipo: 'VENTA', codigo: v.codigo, fecha: v.fecha, estado: estados[v.estado] ?? v.estado,
      usuario: { codUsu: v.codUsu, nombre: v.nomUsu },
      cliente: v.codCli != null ? { codCli: Number(v.codCli), nombre: v.nomCli, ciNit: v.ciNit } : null,
      destino: v.codSucVenta
        ? { codSuc: v.codSucVenta, nomSuc: v.nomSucVenta }
        : { codSuc: COD_SUC_PRINCIPAL, nomSuc: NOM_SUC_PRINCIPAL },
      obs: v.obs || null,
      datos: [
        { etiqueta: 'Tipo', valor: 'Venta al contado' },
        { etiqueta: 'Factura', valor: v.factura ? 'Sí' : 'No' },
        ...(Number(v.descuento) > 0 ? [{ etiqueta: 'Descuento', valor: `${Number(v.descuento)}%` }] : []),
      ],
      items: items.map((i: any) => ({
        idFab: Number(i.idFab), codFab: i.codFab, descPro: i.descPro, cantidad: Number(i.cantidad),
        precio: Number(i.precio), subtotal: Number(i.cantidad) * Number(i.precio), devuelto: Number(i.devuelto),
      })),
      totales: [
        { etiqueta: 'Total', valor: Number(v.total) },
        ...(totalDevuelto > 0 ? [
          { etiqueta: 'Devuelto', valor: totalDevuelto },
          { etiqueta: 'Total neto', valor: Number(v.total) - totalDevuelto },
        ] : []),
      ],
      devoluciones: await listarRegistroDevoluciones(this.dataSource, 'VENTA', cod),
    };
  }

  private async credito(cod: string, cod_emp: string): Promise<DocumentoKardex> {
    const filas = await this.dataSource.query(`
      SELECT cr.COD_CRE as codigo, cr.FEC_INICIO as fecha, cr.FEC_FIN as fecFin, cr.ESTADO as estado,
             cr.TOTAL as total, cr.SALDO as saldo, ISNULL(cr.descuento, 0) as descuento, cr.OBS as obs,
             cr.COD_USU as codUsu, ${NOMBRE('u')} as nomUsu,
             c.cod_cli as codCli, ${NOMBRE_CLIENTE} as nomCli, c.NUM_CI_NIT as ciNit,
             cr.COD_SUC as codSuc, sc.NOM_SUC as nomSuc
      FROM CREDITO cr
      INNER JOIN CLIENTE c ON c.cod_cli = cr.COD_CLI
      INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
      LEFT JOIN USUARIO u ON u.COD_USU = cr.COD_USU
      LEFT JOIN SUCURSAL sc ON sc.COD_SUC = cr.COD_SUC
      WHERE cr.COD_CRE = @0 AND s.COD_EMP = @1
    `, [cod, cod_emp]);
    const c = filas[0] ?? this.noEncontrado(`Crédito ${cod}`);

    const items = await this.dataSource.query(`
      SELECT dc.ID_FAB as idFab, dc.COD_FAB as codFab, p.DESC_PRO as descPro, dc.CANTIDAD as cantidad,
             dc.PRECIO_CRE as precio,
             ISNULL((SELECT SUM(ddc.CANTIDAD) FROM DET_DEVOLUCION_CREDITO ddc
                     WHERE ddc.COD_CRE = dc.COD_CRE AND ddc.ID_FAB = dc.ID_FAB), 0) as devuelto
      FROM DET_CREDITO dc
      LEFT JOIN PROV_PRO pp ON pp.ID_FAB = dc.ID_FAB
      LEFT JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE dc.COD_CRE = @0
      ORDER BY dc.nro_registro
    `, [cod]);
    const pagos = await this.dataSource.query(`
      SELECT pc.N_PAGO as nPago, pc.FECHA as fecha, pc.TOTAL as monto, ${NOMBRE('u')} as usuario
      FROM PAGO_CREDITO pc
      LEFT JOIN USUARIO u ON u.COD_USU = pc.COD_USU
      WHERE pc.COD_CRE = @0
      ORDER BY pc.FECHA
    `, [cod]);
    const devuelto = Number((await this.dataSource.query(
      `SELECT ISNULL(SUM(TOTAL), 0) as t FROM DET_DEVOLUCION_CREDITO WHERE COD_CRE = @0`, [cod],
    ))[0]?.t ?? 0);
    const pagado = pagos.reduce((s: number, p: any) => s + Number(p.monto), 0);

    return {
      tipo: 'CREDITO', codigo: c.codigo, fecha: c.fecha,
      estado: c.estado === 'A' ? 'Abierto (con saldo)' : c.estado === 'C' ? 'Cerrado (pagado)' : c.estado,
      usuario: { codUsu: c.codUsu, nombre: c.nomUsu },
      cliente: { codCli: Number(c.codCli), nombre: c.nomCli, ciNit: c.ciNit },
      origen: { codSuc: c.codSuc, nomSuc: c.nomSuc },
      obs: c.obs || null,
      datos: [
        { etiqueta: 'Tipo', valor: 'Venta a crédito' },
        { etiqueta: 'Vence', valor: c.fecFin ? new Date(c.fecFin).toLocaleDateString('es-BO') : '—' },
        ...(Number(c.descuento) > 0 ? [{ etiqueta: 'Descuento', valor: `${Number(c.descuento)}%` }] : []),
      ],
      items: items.map((i: any) => ({
        idFab: Number(i.idFab), codFab: i.codFab, descPro: i.descPro, cantidad: Number(i.cantidad),
        precio: Number(i.precio), subtotal: Number(i.cantidad) * Number(i.precio), devuelto: Number(i.devuelto),
      })),
      totales: [
        { etiqueta: 'Total', valor: Number(c.total) },
        ...(devuelto > 0 ? [{ etiqueta: 'Devuelto', valor: devuelto }] : []),
        { etiqueta: 'Pagado', valor: pagado },
        { etiqueta: 'Saldo', valor: Number(c.saldo) },
      ],
      pagos: pagos.map((p: any) => ({ nPago: p.nPago, fecha: p.fecha, monto: Number(p.monto), usuario: p.usuario })),
      devoluciones: await listarRegistroDevoluciones(this.dataSource, 'CREDITO', cod),
    };
  }

  /** Firma digital del traspaso al que pertenece la remisión (si la hay). */
  private async firmaTraspaso(columna: 'COD_REM' | 'COD_REM_E', cod: string) {
    const existe = (await this.dataSource.query(
      `SELECT OBJECT_ID('dbo.SISTEMA_TRASPASO_AUTORIZACION', 'U') as ok`,
    ))[0]?.ok != null;
    if (!existe) return null;
    const f = (await this.dataSource.query(`
      SELECT ta.TIPO as tipo, ta.ESTADO as estado,
             CONVERT(VARCHAR(10), ta.FECHA, 23) as fecha, CONVERT(VARCHAR(8), ta.HORA, 108) as hora,
             ta.COD_USU_ENCARGADO as codEnc, ${NOMBRE('ue')} as nomEnc,
             ta.COD_USU_FIRMANTE as codFir, ${NOMBRE('uf')} as nomFir
      FROM SISTEMA_TRASPASO_AUTORIZACION ta
      LEFT JOIN USUARIO ue ON ue.COD_USU = ta.COD_USU_ENCARGADO
      LEFT JOIN USUARIO uf ON uf.COD_USU = ta.COD_USU_FIRMANTE
      WHERE ta.${columna} = @0
    `, [cod]))[0];
    if (!f) return null;
    const tipos: Record<string, string> = {
      SALIDA_VENTA: 'Salida', INGRESO_TIENDA: 'Ingreso a tienda', ENTRE_ALMACENES: 'Entre almacenes', DEVOLUCION: 'Devolución de salida',
    };
    const estados: Record<string, string> = { COMPLETADO: 'Completado', PARCIAL: 'Devuelto parcialmente', DEVUELTO: 'Devuelto' };
    return {
      tipo: tipos[f.tipo] ?? f.tipo, estado: estados[f.estado] ?? f.estado, fecha: f.fecha, hora: f.hora,
      encargado: { codUsu: f.codEnc, nombre: f.nomEnc },
      firmante: { codUsu: f.codFir, nombre: f.nomFir },
    };
  }

  private async remisionEntrada(cod: string, cod_emp: string): Promise<DocumentoKardex> {
    const filas = await this.dataSource.query(`
      SELECT re.COD_REM as codigo, re.COD_REMI as codRemSalida, re.FECHA as fecha, re.estado as estado,
             re.OBS_REM as obs, re.TOTAL as total, re.USUARIO_DESCARGA as descarga,
             re.COD_USU as codUsu, ${NOMBRE('u')} as nomUsu,
             re.COD_ORI as codOri, so.NOM_SUC as nomOri, re.COD_DES as codDes, sd.NOM_SUC as nomDes
      FROM REMISION_E re
      INNER JOIN SUCURSAL sd ON sd.COD_SUC = re.COD_DES
      LEFT JOIN SUCURSAL so ON so.COD_SUC = re.COD_ORI
      LEFT JOIN USUARIO u ON u.COD_USU = re.COD_USU
      WHERE re.COD_REM = @0 AND sd.COD_EMP = @1
    `, [cod, cod_emp]);
    const r = filas[0] ?? this.noEncontrado(`Remisión de entrada ${cod}`);

    const items = await this.dataSource.query(`
      SELECT dr.ID_FAB as idFab, dr.COD_FAB as codFab, p.DESC_PRO as descPro, dr.CANTIDAD as cantidad,
             dr.CIF_TOTAL as cif, dr.obs as obs
      FROM DET_REMIE dr
      LEFT JOIN PROV_PRO pp ON pp.ID_FAB = dr.ID_FAB
      LEFT JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE dr.COD_REM = @0
      ORDER BY dr.NRO
    `, [cod]);
    // Si origen y destino coinciden es un ingreso de mercadería (no viene de otro almacén)
    const esIngreso = !r.codOri || r.codOri === r.codDes || !r.nomOri;

    return {
      tipo: 'REMISION_ENTRADA', codigo: r.codigo, fecha: r.fecha, estado: r.estado ?? null,
      usuario: { codUsu: r.codUsu, nombre: r.nomUsu },
      origen: esIngreso ? null : { codSuc: r.codOri, nomSuc: r.nomOri },
      destino: { codSuc: r.codDes, nomSuc: r.nomDes },
      firma: await this.firmaTraspaso('COD_REM_E', cod),
      obs: r.obs || null,
      datos: [
        { etiqueta: 'Tipo', valor: esIngreso ? 'Ingreso de mercadería' : 'Entrada por traspaso' },
        ...(r.codRemSalida && r.codRemSalida !== r.codigo ? [{ etiqueta: 'Remisión de salida', valor: r.codRemSalida }] : []),
        ...(r.descarga ? [{ etiqueta: 'Descargado por', valor: r.descarga }] : []),
      ],
      items: items.map((i: any) => ({
        idFab: Number(i.idFab), codFab: i.codFab, descPro: i.descPro, cantidad: Number(i.cantidad), obs: i.obs || null,
      })),
      totales: [{ etiqueta: 'Unidades', valor: items.reduce((s: number, i: any) => s + Number(i.cantidad), 0) }],
    };
  }

  private async remisionSalida(cod: string, cod_emp: string): Promise<DocumentoKardex> {
    const filas = await this.dataSource.query(`
      SELECT rs.COD_REM as codigo, rs.FECHA as fecha, rs.ESTADO as estado, rs.OBS_REM as obs,
             rs.MEDIO_ENVIO as medio, rs.NOMBRE_ENVIO as nombreEnvio,
             rs.COD_USU as codUsu, ${NOMBRE('u')} as nomUsu,
             rs.COD_USU_REB as codReb, ${NOMBRE('ur')} as nomReb,
             rs.SUC_ORI as codOri, so.NOM_SUC as nomOri, rs.SUC_DES as codDes, sd.NOM_SUC as nomDes
      FROM REMISION_S rs
      INNER JOIN SUCURSAL so ON so.COD_SUC = rs.SUC_ORI
      LEFT JOIN SUCURSAL sd ON sd.COD_SUC = rs.SUC_DES
      LEFT JOIN USUARIO u ON u.COD_USU = rs.COD_USU
      LEFT JOIN USUARIO ur ON ur.COD_USU = rs.COD_USU_REB
      WHERE rs.COD_REM = @0 AND so.COD_EMP = @1
    `, [cod, cod_emp]);
    const r = filas[0] ?? this.noEncontrado(`Remisión de salida ${cod}`);

    const items = await this.dataSource.query(`
      SELECT ds.ID_FAB as idFab, ds.COD_FAB as codFab, p.DESC_PRO as descPro, ds.CANTIDAD as cantidad, ds.OBS as obs
      FROM DET_REMIS ds
      LEFT JOIN PROV_PRO pp ON pp.ID_FAB = ds.ID_FAB
      LEFT JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE ds.COD_REM = @0
      ORDER BY ds.NRO
    `, [cod]);

    return {
      tipo: 'REMISION_SALIDA', codigo: r.codigo, fecha: r.fecha, estado: r.estado ?? null,
      usuario: { codUsu: r.codUsu, nombre: r.nomUsu },
      recibe: r.codReb ? { codUsu: r.codReb, nombre: r.nomReb } : null,
      origen: { codSuc: r.codOri, nomSuc: r.nomOri },
      destino: { codSuc: r.codDes, nomSuc: r.nomDes ?? r.codDes },
      firma: await this.firmaTraspaso('COD_REM', cod),
      obs: r.obs || null,
      datos: [
        ...(r.medio ? [{ etiqueta: 'Medio de envío', valor: r.medio }] : []),
        ...(r.nombreEnvio ? [{ etiqueta: 'Enviado con', valor: r.nombreEnvio }] : []),
      ],
      items: items.map((i: any) => ({
        idFab: Number(i.idFab), codFab: i.codFab, descPro: i.descPro, cantidad: Number(i.cantidad), obs: i.obs || null,
      })),
      totales: [{ etiqueta: 'Unidades', valor: items.reduce((s: number, i: any) => s + Number(i.cantidad), 0) }],
    };
  }

  private async inventario(cod: string, cod_emp: string): Promise<DocumentoKardex> {
    const filas = await this.dataSource.query(`
      SELECT inv.COD_INV as codigo, inv.FEC_INV as fecha, inv.OBS as obs, inv.ESTADO as estado,
             inv.COD_USU as codUsu, ${NOMBRE('u')} as nomUsu, inv.COD_SUC as codSuc, s.NOM_SUC as nomSuc
      FROM INVENTARIO inv
      INNER JOIN SUCURSAL s ON s.COD_SUC = inv.COD_SUC
      LEFT JOIN USUARIO u ON u.COD_USU = inv.COD_USU
      WHERE inv.COD_INV = @0 AND s.COD_EMP = @1
    `, [cod, cod_emp]);
    const r = filas[0] ?? this.noEncontrado(`Inventario ${cod}`);
    const items = await this.dataSource.query(`
      SELECT di.ID_FAB as idFab, pp.COD_FAB as codFab, p.DESC_PRO as descPro, di.CANTIDAD as cantidad,
             di.DIFERENCIA as diferencia, di.OBS as obs
      FROM DET_INVENTARIO di
      LEFT JOIN PROV_PRO pp ON pp.ID_FAB = di.ID_FAB
      LEFT JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE di.COD_INV = @0
    `, [cod]);
    return {
      tipo: 'INVENTARIO', codigo: r.codigo, fecha: r.fecha, estado: r.estado ? 'Cerrado' : 'Abierto',
      usuario: { codUsu: r.codUsu, nombre: r.nomUsu },
      destino: { codSuc: r.codSuc, nomSuc: r.nomSuc },
      obs: r.obs || null,
      datos: [{ etiqueta: 'Tipo', valor: 'Inventario (conteo físico)' }],
      items: items.map((i: any) => ({
        idFab: Number(i.idFab), codFab: i.codFab, descPro: i.descPro, cantidad: Number(i.cantidad),
        obs: [Number(i.diferencia) ? `Diferencia ${Number(i.diferencia) > 0 ? '+' : ''}${Number(i.diferencia)}` : '', i.obs ?? '']
          .filter(Boolean).join(' · ') || null,
      })),
      totales: [],
    };
  }
}
