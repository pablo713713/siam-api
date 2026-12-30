import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, Brackets, QueryRunner } from 'typeorm';
import { Producto } from './entities/producto.entity';
import { SearchProductoDto } from './dto/search-producto.dto';
import { HistorialIngresoDto } from './dto/ingreso.dto';
import { StockSucursalDto } from './dto/stock.dto';
import { conAlmacenVenta, sqlAlmacenVenta } from '../ventas/almacen-venta';
import { HistorialSalidaDto } from './dto/salida.dto';
import { KardexDto } from './dto/kardex.dto';
import { AdvancedSearchProductoDto } from './dto/advanced-search.dto';
import { TraspasoAlmacenDto } from './dto/traspaso-almacen.dto';
import { IngresoMercaderiaDto } from './dto/ingreso-mercaderia.dto';
import { HistorialTraspasosDto } from './dto/historial-traspasos.dto';
import { DevolucionTraspasoDto } from './dto/devolucion-traspaso.dto';
import { TraspasoEstadosService } from './traspaso-estados.service';
import { UsuariosService, Firmante } from '../usuarios/usuarios.service';
import { JwtPayload } from '../auth/interfaces/jwt-payload.interface';

// Las constantes viven en almacenes.constants (se re-exportan por compatibilidad)
import { ALMACENES_AUTORIZADOS_MAC, COD_SUC_PRINCIPAL } from '../almacenes/almacenes.constants';
import { ROL_ENCARGADO_ALMACEN } from '../roles/roles-sistema';
import { AlmacenConfigService } from '../almacenes/almacen-config.service';
export { ALMACENES_AUTORIZADOS_MAC, COD_SUC_PRINCIPAL };

// Rol que puede registrar traspasos desde sus almacenes asignados
export { ROL_ENCARGADO_ALMACEN };
const ROLES_PUEDEN_TRASPASAR = [ROL_ENCARGADO_ALMACEN, 'Administrador'];

export type TipoTraspaso = 'INGRESO_TIENDA' | 'SALIDA_VENTA' | 'ENTRE_ALMACENES' | 'DEVOLUCION' | 'EXTERNO';

/**
 * Modalidad que elige el encargado (la configura el Administrador por almacén):
 *  - INTERNO: los dos almacenes están en el mismo lugar. Tipos de arriba, firmas de siempre.
 *  - EXTERNO: el origen está en otra ubicación; llega en camión con una hoja firmada.
 *             Lo registra y firma solo el encargado del almacén de DESTINO. Tipo EXTERNO,
 *             sin devolución (si algo vuelve, es otro traspaso externo al revés).
 */
export type ModalidadTraspaso = 'INTERNO' | 'EXTERNO';

/**
 * Tipo de traspaso según origen y destino (lo decide el sistema):
 *  - SALIDA_VENTA:    de cualquier almacén a MOTOR ZONE: el vendedor se lleva los
 *                     productos a su puesto de venta. Doble firma: el encargado
 *                     que entrega y el vendedor que se los lleva.
 *  - INGRESO_TIENDA:  reposición de tienda sin vendedor (a MOTOR ZONE marcando
 *                     `reposicion`, o de un almacén externo a otro de la tienda).
 *                     Firma el encargado.
 *  - ENTRE_ALMACENES: cualquier otro caso. Firma el encargado.
 *
 * `tienda` son los almacenes que están en el mismo lugar que MOTOR ZONE: los que
 * el Administrador marcó con "Traspaso interno" en Administración → Almacenes.
 * Ya no hay una lista fija en el código.
 */
export function calcularTipoTraspaso(
  origen: string, destino: string, tienda: readonly string[], reposicion = false,
): TipoTraspaso {
  const origenEnTienda = tienda.includes(origen);
  const destinoEnTienda = tienda.includes(destino);
  if (destino === COD_SUC_PRINCIPAL && origen !== COD_SUC_PRINCIPAL) {
    return reposicion ? 'INGRESO_TIENDA' : 'SALIDA_VENTA';
  }
  if (!origenEnTienda && destinoEnTienda) return 'INGRESO_TIENDA';
  return 'ENTRE_ALMACENES';
}

/** Patrón LIKE "contiene" que trata %, _ y [ del usuario como texto literal. */
export function patronLike(q: string | undefined | null): string {
  const escapado = String(q ?? '').trim().replace(/[[%_]/g, (c) => `[${c}]`);
  return `%${escapado}%`;
}

/** Palabras que se usan como máximo en una búsqueda de productos. */
export const MAX_PALABRAS_BUSQUEDA = 8;

/**
 * Filtro de búsqueda de productos con LIKE (sin Full-Text).
 *
 * Separa lo escrito en palabras y exige que cada una aparezca en la
 * descripción o en el código de fábrica, en cualquier parte y sin distinguir
 * mayúsculas ni tildes: "oso peluche" encuentra "OSO DE PELUCHE" y "uche"
 * encuentra "PELUCHE". Los parámetros empiezan en @desde para no chocar con
 * los demás de la consulta. Sin palabras, no filtra.
 */
export function filtroBusquedaProductos(
  q: string | undefined | null,
  desde: number,
): { sql: string; params: string[] } {
  const palabras = String(q ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_PALABRAS_BUSQUEDA);
  if (!palabras.length) return { sql: '1 = 1', params: [] };
  const ci = 'COLLATE SQL_Latin1_General_CP1_CI_AI';
  const sql = palabras
    .map((_, i) => {
      const p = `@${desde + i}`;
      return `(p.DESC_PRO LIKE ${p} ${ci} OR pp.COD_FAB LIKE ${p} ${ci})`;
    })
    .join(' AND ');
  return { sql, params: palabras.map(patronLike) };
}

@Injectable()
export class ProductosService {
  constructor(
    @InjectRepository(Producto)
    private readonly productoRepository: Repository<Producto>,
    private readonly dataSource: DataSource,
    private readonly usuariosService: UsuariosService,
    private readonly traspasoEstados: TraspasoEstadosService,
    private readonly almacenConfig: AlmacenConfigService,
  ) {}

  async search(searchDto: SearchProductoDto, cod_emp: string) {
    const { q, limit } = searchDto;
    const take = limit || 20;
    const filtro = filtroBusquedaProductos(q, 2);

    const items = await this.dataSource.query(`
      SELECT
        p.ID_PRO     as id,
        p.COD_PRO    as codPro,
        p.DESC_PRO   as descPro,
        p.ESTADO     as estado,
        p.CODIGO     as codigo,
        pp.COD_FAB   as codFab,
        pp.barra     as barra,
        pp.COD_ANT   as codAnt,
        pr.NOM_PROV  as marca,
        mo.NOM_MODELO as modelo,
        pp.PLIS_PRO  as plisPro,
        pp.PMIN_PRO  as pminPro,
        pp.PMAY_PRO  as pmayPro,
        pp.CIFFSus   as ciffSus,
        pp.ID_FAB    as idFab,
        pp.PLIS_BS   as plisBs,
        pp.PMIN_BS   as pminBs,
        pp.PMAY_BS   as pmayBs
      FROM PRODUCTO p
      INNER JOIN PROV_PRO pp ON pp.ID_PRO = p.ID_PRO
      LEFT JOIN MODELO mo ON mo.COD_MODELO = p.COD_MOD
      LEFT JOIN PROVEEDOR pr ON pr.COD_PROV = pp.COD_PROV
      WHERE p.ESTADO = 'A'
      AND pp.BAJA = 'N'
      AND p.COD_EMP = @1
      AND (${filtro.sql})
      ORDER BY p.DESC_PRO ASC, pp.ID_FAB ASC
      OFFSET 0 ROWS FETCH NEXT @0 ROWS ONLY
    `, [take, cod_emp, ...filtro.params]);

    return { data: items, limit: take };
  }

  async searchByCodigo(searchDto: SearchProductoDto, cod_emp: string) {
    const { q, limit } = searchDto;
    const take = limit || 20;

    const query = this.productoRepository.createQueryBuilder('producto')
      .leftJoin('PROV_PRO', 'pp', 'pp.ID_PRO = producto.ID_PRO')
      .select([
        'producto.ID_PRO as id',
        'producto.COD_PRO as codPro',
        'producto.DESC_PRO as descPro',
        'producto.ESTADO as estado',
        'producto.CODIGO as codigo',
        'MAX(pp.COD_FAB) as codFab',
        'MAX(pp.barra) as barra',
        'MAX(pp.COD_ANT) as codAnt'
      ])
      .where('producto.COD_EMP = :cod_emp', { cod_emp })
      .andWhere(new Brackets((qb) => {
        qb.where('producto.COD_PRO LIKE :q', { q: `%${q}%` })
          .orWhere('producto.CODIGO LIKE :q', { q: `%${q}%` })
          .orWhere('pp.COD_FAB LIKE :q', { q: `%${q}%` })
          .orWhere('pp.barra LIKE :q', { q: `%${q}%` })
          .orWhere('pp.COD_ANT LIKE :q', { q: `%${q}%` });
      }))
      .groupBy('producto.ID_PRO')
      .addGroupBy('producto.COD_PRO')
      .addGroupBy('producto.DESC_PRO')
      .addGroupBy('producto.ESTADO')
      .addGroupBy('producto.CODIGO')
      .orderBy('producto.DESC_PRO', 'ASC')
      .limit(take);

    const items = await query.getRawMany();

    return {
      data: items.map(item => ({
        id: item.id, codPro: item.codPro, descPro: item.descPro,
        estado: item.estado, codigo: item.codigo, codFab: item.codFab,
        barra: item.barra, codAnt: item.codAnt
      })),
      limit: take,
    };
  }

  async searchAdvanced(searchDto: AdvancedSearchProductoDto, cod_emp: string) {
    const { q, page = 1, limit = 20, cod_suc, orden = 'codFab', dir = 'asc' } = searchDto;
    const skip = (page - 1) * limit;
    // Columna de orden desde una lista cerrada (el DTO ya la valida): nunca texto del usuario en el SQL
    const COLUMNAS_ORDEN = { codFab: 'pp.COD_FAB', marca: 'pr.NOM_PROV', descPro: 'p.DESC_PRO' } as const;
    const ordenSql = `${COLUMNAS_ORDEN[orden] ?? 'pp.COD_FAB'} ${dir === 'desc' ? 'DESC' : 'ASC'}`;
    // Stock en el almacén elegido (p. ej. el de origen de un traspaso)
    const colStock = cod_suc ? ', ISNULL(spa.CANTIDAD, 0) as stockAlmacen' : '';
    const joinStock = cod_suc ? 'LEFT JOIN SUC_PRO_PROV spa ON spa.ID_FAB = pp.ID_FAB AND spa.COD_SUC = @3' : '';
    const filtro = filtroBusquedaProductos(q, cod_suc ? 4 : 3);
    const filtroTotal = filtroBusquedaProductos(q, 1);

    if (!q || !String(q).trim()) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const items = await this.dataSource.query(`
      SELECT
        p.ID_PRO      as id,
        p.COD_PRO     as codPro,
        p.DESC_PRO    as descPro,
        p.ESTADO      as estado,
        p.CODIGO      as codigo,
        pp.COD_FAB    as codFab,
        pp.barra      as barra,
        pp.COD_ANT    as codAnt,
        pr.NOM_PROV   as marca,
        mo.NOM_MODELO as modelo,
        pp.PLIS_PRO   as plisPro,
        pp.PMIN_PRO   as pminPro,
        pp.PMAY_PRO   as pmayPro,
        pp.CIFFSus    as ciffSus,
        pp.ID_FAB     as idFab,
        pp.PLIS_BS    as plisBs,
        pp.PMIN_BS    as pminBs,
        pp.PMAY_BS    as pmayBs
        ${colStock}
      FROM PRODUCTO p
      INNER JOIN PROV_PRO pp ON pp.ID_PRO = p.ID_PRO
      LEFT JOIN MODELO mo ON mo.COD_MODELO = p.COD_MOD
      LEFT JOIN PROVEEDOR pr ON pr.COD_PROV = pp.COD_PROV
      ${joinStock}
      WHERE p.ESTADO = 'A'
      AND pp.BAJA = 'N'
      AND p.COD_EMP = @0
      AND (${filtro.sql})
      ORDER BY ${ordenSql}, pp.ID_FAB ASC
      OFFSET @1 ROWS FETCH NEXT @2 ROWS ONLY
    `, [cod_emp, skip, limit, ...(cod_suc ? [cod_suc] : []), ...filtro.params]);

    const countResult = await this.dataSource.query(`
      SELECT COUNT(*) as total
      FROM PRODUCTO p
      INNER JOIN PROV_PRO pp ON pp.ID_PRO = p.ID_PRO
      WHERE p.ESTADO = 'A'
      AND pp.BAJA = 'N'
      AND p.COD_EMP = @0
      AND (${filtroTotal.sql})
    `, [cod_emp, ...filtroTotal.params]);

    const total = Number(countResult[0]?.total || 0);

    return {
      data: items,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async getHistorialIngresos(id: number, cod_emp: string): Promise<HistorialIngresoDto[]> {
    const producto = await this.productoRepository.findOne({ where: { id, codEmp: cod_emp } });  if (!producto) {
    throw new NotFoundException(`El producto con ID ${id} no existe.`);
    }

    const importaciones = await this.dataSource.createQueryBuilder()
      .select('i.FECHA', 'fecha')
      .addSelect("'IMPORTACION'", 'tipo')
      .addSelect('di.CANTIDAD', 'cantidad')
      .addSelect('i.COD_IMP', 'referencia')
      .from('DET_IMPORTACION', 'di')
      .innerJoin('IMPORTACION', 'i', 'i.COD_IMP = di.COD_IMP')
      .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = di.ID_FAB')
      .where('pp.ID_PRO = :id', { id })
      .getRawMany();

    const inventarios = await this.dataSource.createQueryBuilder()
      .select('inv.FEC_INV', 'fecha')
      .addSelect("'INVENTARIO'", 'tipo')
      .addSelect('dinv.DIFERENCIA', 'cantidad')
      .addSelect('inv.COD_INV', 'referencia')
      .from('DET_INVENTARIO', 'dinv')
      .innerJoin('INVENTARIO', 'inv', 'inv.COD_INV = dinv.COD_INV')
      .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dinv.ID_FAB')
      .where('pp.ID_PRO = :id', { id })
      .andWhere('dinv.DIFERENCIA > 0')
      .getRawMany();

    const historial = [...importaciones, ...inventarios].map(item => ({
      fecha: item.fecha,
      tipo: item.tipo as 'IMPORTACION' | 'INVENTARIO',
      cantidad: Number(item.cantidad),
      referencia: item.referencia,
    }));

    historial.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());

    return historial;
  }

  async getStockSucursal(id: number, cod_emp: string): Promise<StockSucursalDto[]> {
    const producto = await this.productoRepository.findOne({ where: { id, codEmp: cod_emp } });
    if (!producto) {
    throw new NotFoundException(`El producto con ID ${id} no existe.`);
    }

    const stock = await this.dataSource.createQueryBuilder()
      .select('suc.COD_SUC', 'codSucursal')
      .addSelect('suc.NOM_SUC', 'nombreSucursal')
      .addSelect('spp.CANTIDAD', 'stockFisico')
      .addSelect('spp.cantidad_virtual', 'inventarioVirtual')
      .from('SUC_PRO_PROV', 'spp')
      .innerJoin('SUCURSAL', 'suc', 'suc.COD_SUC = spp.COD_SUC')
      .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = spp.ID_FAB')
      .where('pp.ID_PRO = :id', { id })
      .orderBy('suc.NOM_SUC', 'ASC')
      .getRawMany();

    return stock.map(item => ({
      codSucursal: item.codSucursal,
      nombreSucursal: item.nombreSucursal,
      stockFisico: Number(item.stockFisico || 0),
      inventarioVirtual: Number(item.inventarioVirtual || 0),
    }));
  }

 async getHistorialSalidas(id: number, cod_emp: string): Promise<HistorialSalidaDto[]> {
  const producto = await this.productoRepository.findOne({ where: { id, codEmp: cod_emp } });
  if (!producto) {
    throw new NotFoundException(`El producto con ID ${id} no existe.`);
  }

    const ventas = await this.dataSource.createQueryBuilder()
      .select('v.FECHA', 'fecha')
      .addSelect("'VENTA'", 'tipo')
      .addSelect('dv.CANTIDAD', 'cantidad')
      .addSelect('v.COD_VENTA', 'referencia')
      .from('DET_VENTA', 'dv')
      .innerJoin('VENTA', 'v', 'v.COD_VENTA = dv.COD_VENTA')
      .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dv.ID_FAB')
      .where('pp.ID_PRO = :id', { id })
      .getRawMany();

    const creditos = await this.dataSource.createQueryBuilder()
      .select('c.FEC_INICIO', 'fecha')
      .addSelect("'CREDITO'", 'tipo')
      .addSelect('dc.CANTIDAD', 'cantidad')
      .addSelect('c.COD_CRE', 'referencia')
      .from('DET_CREDITO', 'dc')
      .innerJoin('CREDITO', 'c', 'c.COD_CRE = dc.COD_CRE')
      .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dc.ID_FAB')
      .where('pp.ID_PRO = :id', { id })
      .getRawMany();

    const pedidos = await this.dataSource.createQueryBuilder()
      .select('p.FECHA', 'fecha')
      .addSelect("'PEDIDO'", 'tipo')
      .addSelect('dp.CANT_ENVIADO', 'cantidad')
      .addSelect('p.COD_PEDIDO', 'referencia')
      .from('DET_PEDIDO', 'dp')
      .innerJoin('PEDIDO', 'p', 'p.COD_PEDIDO = dp.COD_PEDIDO')
      .innerJoin('PROV_PRO', 'pp', 'pp.ID_FAB = dp.ID_FAB')
      .where('pp.ID_PRO = :id', { id })
      .andWhere('dp.CANT_ENVIADO > 0')
      .getRawMany();

    const historial = [...ventas, ...creditos, ...pedidos].map(item => ({
      fecha: item.fecha,
      tipo: item.tipo as 'VENTA' | 'CREDITO' | 'PEDIDO',
      cantidad: Number(item.cantidad || 0),
      referencia: item.referencia,
    }));

    historial.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());

    return historial;
  }

  async getKardex(id: number, cod_emp: string): Promise<KardexDto> {
  const stock = await this.getStockSucursal(id, cod_emp);
  const ingresos = await this.getHistorialIngresos(id, cod_emp);
  const salidas = await this.getHistorialSalidas(id, cod_emp);

    const totalStockFisico = stock.reduce((sum, s) => sum + s.stockFisico, 0);
    const totalInventarioVirtual = stock.reduce((sum, s) => sum + s.inventarioVirtual, 0);

    const movimientos = [
      ...ingresos.map(i => ({ ...i, tipoOperacion: 'INGRESO' as const })),
      ...salidas.map(s => ({ ...s, tipoOperacion: 'SALIDA' as const }))
    ];

    movimientos.sort((a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime());

    let saldoActual = totalStockFisico;
    
    const historialKardex = movimientos.map(mov => {
      const saldoEnEseMomento = saldoActual;
      
      if (mov.tipoOperacion === 'INGRESO') {
        saldoActual -= mov.cantidad;
      } else {
        saldoActual += mov.cantidad;
      }

      return {
        fecha: mov.fecha,
        tipoOperacion: mov.tipoOperacion,
        origen: mov.tipo,
        cantidad: mov.cantidad,
        referencia: mov.referencia,
        saldoAcumulado: saldoEnEseMomento,
      };
    });

    return {
      stockPorSucursal: stock,
      totalStockFisico,
      totalInventarioVirtual,
      movimientos: historialKardex,
    };
  }
  async getStockResumen(id: number, cod_emp: string) {
  const producto = await this.productoRepository.findOne({ where: { id, codEmp: cod_emp } });
  if (!producto) {
    throw new NotFoundException(`El producto con ID ${id} no existe.`);
  }

    // Última venta de cada código en cada almacén. VENTA tiene las ventas de toda la
    // empresa: cada una va al almacén del que salió (ver almacen-venta.ts).
    const almVenta = sqlAlmacenVenta('v', await conAlmacenVenta(this.dataSource));
    const stock = await this.dataSource.query(`
      WITH ultimas AS (
        SELECT x.idFab, x.codSuc, MAX(x.fecha) as fecha
        FROM (
          SELECT dv.ID_FAB as idFab, v.FECHA as fecha, ${almVenta} as codSuc
          FROM DET_VENTA dv
          INNER JOIN VENTA v ON v.COD_VENTA = dv.COD_VENTA
          WHERE dv.ID_FAB IN (SELECT ID_FAB FROM PROV_PRO WHERE ID_PRO = @0)
            AND v.ESTADO IN ('P', 'C', 'D')
        ) x
        GROUP BY x.idFab, x.codSuc
      )
      SELECT
        s.COD_SUC     as codSuc,
        s.NOM_SUC     as nomSuc,
        pp.ID_FAB     as idFab,
        pp.COD_FAB    as codFab,
        pr.NOM_PROV   as proveedor,
        ISNULL(spp.CANTIDAD, 0) as cantidad,
        ultimaVenta.fecha as ultimaVenta
      FROM PROV_PRO pp
      CROSS JOIN SUCURSAL s
      LEFT JOIN SUC_PRO_PROV spp
        ON spp.ID_FAB = pp.ID_FAB
        AND spp.COD_SUC = s.COD_SUC
      LEFT JOIN PROVEEDOR pr ON pr.COD_PROV = pp.COD_PROV
      LEFT JOIN ultimas ultimaVenta
        ON ultimaVenta.idFab = pp.ID_FAB AND ultimaVenta.codSuc = s.COD_SUC
      WHERE pp.ID_PRO = @0
        AND pp.BAJA = 'N'
        AND s.COD_EMP = @1                 -- todos los almacenes de la empresa
      ORDER BY pp.ID_FAB ASC, ISNULL(spp.CANTIDAD, 0) DESC
    `, [id, cod_emp]);

    const hoy = new Date();

    const resultado = stock.map((row: any) => ({
      codSuc: row.codSuc,
      nomSuc: row.nomSuc,
      idFab: row.idFab,
      codFab: row.codFab,
      proveedor: row.proveedor,
      cantidad: Number(row.cantidad ?? 0),
      diasSinMovimiento: row.ultimaVenta
        ? Math.floor((hoy.getTime() - new Date(row.ultimaVenta).getTime()) / (1000 * 60 * 60 * 24))
        : null,
    }));

    const detalle = await this.dataSource.query(`
      SELECT
        p.COD_PRO    as codSiam,
        MAX(pp.COD_FAB) as codFabrica,
        p.DESC_PRO   as descripcion,
        MAX(ma.NOM_MARCA) as marca
      FROM PRODUCTO p
      LEFT JOIN PROV_PRO pp ON pp.ID_PRO = p.ID_PRO
      LEFT JOIN MODELO mo ON mo.COD_MODELO = p.COD_MOD
      LEFT JOIN MARCA ma ON ma.COD_MARCA = mo.COD_MARCA
      WHERE p.ID_PRO = @0
      GROUP BY p.COD_PRO, p.DESC_PRO
    `, [id]);

    return {
      detalle: detalle[0] ?? null,
      stockPorAlmacen: resultado,
    };
  }

  async getKardexPorAlmacen(id: number, cod_emp: string, codSuc?: string, fechaDesde?: string, idFab?: number) {
  const producto = await this.productoRepository.findOne({ where: { id, codEmp: cod_emp } });
  if (!producto) {
    throw new NotFoundException(`El producto con ID ${id} no existe.`);
  }

    // Cada almacén tiene su propio kardex: siempre se filtra por un almacén
    if (!codSuc || codSuc === 'TODOS') {
      throw new BadRequestException('Seleccione un almacén: cada almacén tiene su propio kardex.');
    }
    // El kardex es de UN código de fábrica (ID_FAB). En el legacy un mismo producto
    // (ID_PRO) agrupa códigos distintos: derecho e izquierdo, o varias marcas
    // (p. ej. AMO-955 tiene 332154-RH/JSK, 332155-LH/JSK, 332154/GDST…). Sumarlos
    // mezclaba stocks de piezas diferentes. Búsqueda avanzada también va por ID_FAB.
    const fabs = await this.dataSource.query(
      `SELECT ID_FAB as idFab FROM PROV_PRO WHERE ID_PRO = @0`, [id],
    );
    if (idFab === undefined) {
      if (fabs.length !== 1) {
        throw new BadRequestException('Seleccione el código de fábrica: este producto tiene varios.');
      }
      idFab = Number(fabs[0].idFab);
    } else if (!fabs.some((f: any) => Number(f.idFab) === idFab)) {
      throw new BadRequestException('Ese código de fábrica no pertenece al producto.');
    }

    const params: any[] = [id, codSuc, idFab];
    const sucFiltro = 'AND codSucFiltro = @1';
    // VENTA tiene las ventas de toda la empresa: cada una (y su devolución legacy)
    // va al almacén del que salió, no siempre a MOTOR ZONE (ver almacen-venta.ts)
    const almVenta = sqlAlmacenVenta('v', await conAlmacenVenta(this.dataSource));
    let fechaFiltro = '';

    if (fechaDesde) {
      params.push(fechaDesde);
      fechaFiltro = `AND fecha >= @${params.length - 1}`;
    }

    // Con SISTEMA_DEVOLUCION_REGISTRO (bloque 9) cada devolución firmada sale con
    // su fecha, almacén de reingreso y firmante reales; lo legacy no registrado
    // ahí se sigue mostrando en MOTOR ZONE.
    const conRegistro = (await this.dataSource.query(
      `SELECT OBJECT_ID('dbo.SISTEMA_DEVOLUCION_REGISTRO', 'U') as ok`,
    ))[0]?.ok != null;
    const regContado = conRegistro
      ? `- ISNULL((SELECT SUM(r.CANTIDAD) FROM SISTEMA_DEVOLUCION_REGISTRO r
                   WHERE r.TIPO_DOC = 'VENTA' AND r.COD_DOC = dd.COD_VENTA
                     AND r.ID_FAB = dd.ID_FAB AND r.MOVIMIENTO = 'DEVUELVE'), 0)`
      : '';
    const regCredito = conRegistro
      ? `AND NOT EXISTS (SELECT 1 FROM SISTEMA_DEVOLUCION_REGISTRO r
                       WHERE r.TIPO_DOC = 'CREDITO' AND r.COD_DEVC = ddc.COD_DEVC)`
      : '';
    const unionRegistro = conRegistro ? `
        UNION ALL

        -- DEVOLUCION FIRMADA (contado o crédito): almacén real y vendedor que firmó
        SELECT
          CAST(r.FECHA_HORA AS DATETIME) as fecha,
          r.ID_FAB                as idFab,
          r.COD_FAB               as codigo,
          CASE WHEN r.TIPO_DOC = 'CREDITO' THEN 'DEVOLUCION CREDITO' ELSE 'DEVOLUCION' END as descripcion,
          r.TIPO_DOC              as tipoDoc,
          r.COD_DOC               as documento,
          r.CANTIDAD              as entrada,
          0                       as salida,
          0                       as existencia,
          r.COD_SUC               as codSucFiltro,
          CAST(NULL AS VARCHAR(50)) as sucursal,  -- no hay otro almacén
          ISNULL(uf.NOM_USU + ' ' + uf.AP_USU, r.COD_USU_FIRMANTE) as usuario,
          NULL                    as cliente,
          r.OBS                   as observacion
        FROM SISTEMA_DEVOLUCION_REGISTRO r
        LEFT JOIN SUCURSAL s ON s.COD_SUC = r.COD_SUC
        LEFT JOIN USUARIO uf ON uf.COD_USU = r.COD_USU_FIRMANTE
        WHERE r.ID_FAB IN (SELECT ID_FAB FROM productos_fab)
          AND r.MOVIMIENTO = 'DEVUELVE'` : '';

    const movimientos = await this.dataSource.query(`
      WITH productos_fab AS (
        SELECT ID_FAB FROM PROV_PRO WHERE ID_PRO = @0 AND ID_FAB = @2
      )
      SELECT * FROM (

        -- REMISION DE INGRESO
        SELECT
          re.FECHA                as fecha,
          dr.ID_FAB               as idFab,
          pp.COD_FAB              as codigo,
          'REMISION DE INGRESO'   as descripcion,
          'REMISION_ENTRADA'      as tipoDoc,
          re.COD_REM              as documento,
          dr.CANTIDAD             as entrada,
          0                       as salida,
          dr.existencia           as existencia,
          re.COD_DES              as codSucFiltro,
          -- el otro almacén: de dónde vino
          ISNULL(s.NOM_SUC, re.COD_ORI) as sucursal,
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, re.COD_USU) as usuario,
          NULL                    as cliente,
          re.OBS_REM              as observacion
        FROM DET_REMIE dr
        INNER JOIN REMISION_E re ON re.COD_REM = dr.COD_REM
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = dr.ID_FAB
        LEFT JOIN SUCURSAL s ON s.COD_SUC = re.COD_ORI
        LEFT JOIN USUARIO u ON u.COD_USU = re.COD_USU
        WHERE dr.ID_FAB IN (SELECT ID_FAB FROM productos_fab)

        UNION ALL

        -- REMISION DE SALIDA
        SELECT
          rs.FECHA                as fecha,
          ds.ID_FAB               as idFab,
          pp.COD_FAB              as codigo,
          'REMISION DE SALIDA'    as descripcion,
          'REMISION_SALIDA'       as tipoDoc,
          rs.COD_REM              as documento,
          0                       as entrada,
          ds.CANTIDAD             as salida,
          0                       as existencia,
          rs.SUC_ORI              as codSucFiltro,
          -- el otro almacén: a dónde fue
          ISNULL(s.NOM_SUC, rs.SUC_DES) as sucursal,
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, rs.COD_USU) as usuario,
          NULL                    as cliente,
          rs.OBS_REM              as observacion
        FROM DET_REMIS ds
        INNER JOIN REMISION_S rs ON rs.COD_REM = ds.COD_REM
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = ds.ID_FAB
        LEFT JOIN SUCURSAL s ON s.COD_SUC = rs.SUC_DES
        LEFT JOIN USUARIO u ON u.COD_USU = rs.COD_USU
        WHERE ds.ID_FAB IN (SELECT ID_FAB FROM productos_fab)

        UNION ALL

        -- INVENTARIO
        SELECT
          inv.FEC_INV             as fecha,
          di.ID_FAB               as idFab,
          pp.COD_FAB              as codigo,
          'INVENTARIO'            as descripcion,
          'INVENTARIO'            as tipoDoc,
          inv.COD_INV             as documento,
          CASE WHEN di.DIFERENCIA > 0 THEN di.DIFERENCIA ELSE 0 END as entrada,
          CASE WHEN di.DIFERENCIA < 0 THEN ABS(di.DIFERENCIA) ELSE 0 END as salida,
          di.CANTIDAD             as existencia,
          inv.COD_SUC             as codSucFiltro,
          CAST(NULL AS VARCHAR(50)) as sucursal,  -- no hay otro almacén
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, inv.COD_USU) as usuario,
          NULL                    as cliente,
          ISNULL(di.OBS, inv.OBS) as observacion
        FROM DET_INVENTARIO di
        INNER JOIN INVENTARIO inv ON inv.COD_INV = di.COD_INV
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = di.ID_FAB
        LEFT JOIN SUCURSAL s ON s.COD_SUC = inv.COD_SUC
        LEFT JOIN USUARIO u ON u.COD_USU = inv.COD_USU
        WHERE di.ID_FAB IN (SELECT ID_FAB FROM productos_fab)

        UNION ALL

        -- VENTA
        SELECT
          v.FECHA                 as fecha,
          dv.ID_FAB               as idFab,
          pp.COD_FAB              as codigo,
          'VENTA'                 as descripcion,
          'VENTA'                 as tipoDoc,
          v.COD_VENTA             as documento,
          0                       as entrada,
          dv.CANTIDAD             as salida,
          0                       as existencia,
          -- almacén de la venta: el anotado por SIAM o la sucursal del vendedor (legacy)
          ${almVenta}             as codSucFiltro,
          CAST(NULL AS VARCHAR(50)) as sucursal,  -- no hay otro almacén
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, v.COD_USU) as usuario,
          ISNULL(c.RAZON_SOCIAL, c.NOM_CLI + ' ' + c.APE_CLI) as cliente,
          v.OBS                   as observacion
        FROM DET_VENTA dv
        INNER JOIN VENTA v ON v.COD_VENTA = dv.COD_VENTA
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = dv.ID_FAB
        INNER JOIN USUARIO u ON u.COD_USU = v.COD_USU
        LEFT JOIN CLIENTE c ON c.cod_cli = v.COD_CLI
        WHERE dv.ID_FAB IN (SELECT ID_FAB FROM productos_fab)
        -- la preventa (P) ya descuenta stock; la anulada (A) lo devolvió
        AND v.ESTADO IN ('P', 'C', 'D')

        UNION ALL

        -- CREDITO
        SELECT
          cr.FEC_INICIO           as fecha,
          dc.ID_FAB               as idFab,
          pp.COD_FAB              as codigo,
          'CREDITO'               as descripcion,
          'CREDITO'               as tipoDoc,
          cr.COD_CRE              as documento,
          0                       as entrada,
          dc.CANTIDAD             as salida,
          0                       as existencia,
          -- el crédito guarda de qué almacén salió (MOTOR ZONE en los nuevos)
          ISNULL(cr.COD_SUC, '${COD_SUC_PRINCIPAL}') as codSucFiltro,
          CAST(NULL AS VARCHAR(50)) as sucursal,  -- no hay otro almacén
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, cr.COD_USU) as usuario,
          ISNULL(c.RAZON_SOCIAL, c.NOM_CLI + ' ' + c.APE_CLI) as cliente,
          NULL                    as observacion
        FROM DET_CREDITO dc
        INNER JOIN CREDITO cr ON cr.COD_CRE = dc.COD_CRE
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = dc.ID_FAB
        LEFT JOIN USUARIO u ON u.COD_USU = cr.COD_USU
        LEFT JOIN SUCURSAL s ON s.COD_SUC = ISNULL(cr.COD_SUC, '${COD_SUC_PRINCIPAL}')
        LEFT JOIN CLIENTE c ON c.cod_cli = cr.COD_CLI
        WHERE dc.ID_FAB IN (SELECT ID_FAB FROM productos_fab)
        -- antes se excluían los créditos abiertos (A), pero su stock ya salió

        UNION ALL

        -- DEVOLUCION
        SELECT
          d.FECHA                 as fecha,
          dd.ID_FAB               as idFab,
          pp.COD_FAB              as codigo,
          'DEVOLUCION'            as descripcion,
          'VENTA'                 as tipoDoc,             -- se abre la venta devuelta
          d.COD_VENTA             as documento,
          dd.CANTIDAD ${regContado} as entrada,
          0                       as salida,
          0                       as existencia,
          -- Solo lo que no está en SISTEMA_DEVOLUCION_REGISTRO (devoluciones legacy):
          -- la BD legacy no guarda el almacén; vuelve al almacén del que salió la venta
          ${almVenta}             as codSucFiltro,
          CAST(NULL AS VARCHAR(50)) as sucursal,  -- no hay otro almacén
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, d.COD_USU) as usuario,
          NULL                    as cliente,
          d.OBS                   as observacion
        FROM DET_DEVOLUCION dd
        INNER JOIN DEVOLUCION d ON d.COD_VENTA = dd.COD_VENTA
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = dd.ID_FAB
        INNER JOIN VENTA v ON v.COD_VENTA = d.COD_VENTA
        LEFT JOIN USUARIO u ON u.COD_USU = d.COD_USU
        WHERE dd.ID_FAB IN (SELECT ID_FAB FROM productos_fab)
          AND dd.CANTIDAD ${regContado} > 0

        UNION ALL

        -- DEVOLUCION DE CREDITO (antes no aparecía en el kardex)
        SELECT
          dvc.FECHA               as fecha,
          ddc.ID_FAB              as idFab,
          pp.COD_FAB              as codigo,
          'DEVOLUCION CREDITO'    as descripcion,
          'CREDITO'               as tipoDoc,             -- se abre el crédito devuelto
          dvc.COD_CRE             as documento,
          ddc.CANTIDAD            as entrada,
          0                       as salida,
          0                       as existencia,
          -- vuelve al almacén del crédito (los créditos legacy guardan su sucursal)
          ISNULL(cr.COD_SUC, '${COD_SUC_PRINCIPAL}') as codSucFiltro,
          CAST(NULL AS VARCHAR(50)) as sucursal,  -- no hay otro almacén
          ISNULL(u.NOM_USU + ' ' + u.AP_USU, dvc.COD_USU) as usuario,
          ISNULL(c.RAZON_SOCIAL, c.NOM_CLI + ' ' + c.APE_CLI) as cliente,
          dvc.OBS                 as observacion
        FROM DET_DEVOLUCION_CREDITO ddc
        INNER JOIN DEVOLUCION_CREDITO dvc ON dvc.COD_DEVC = ddc.COD_DEVC
        INNER JOIN PROV_PRO pp ON pp.ID_FAB = ddc.ID_FAB
        INNER JOIN CREDITO cr ON cr.COD_CRE = dvc.COD_CRE
        LEFT JOIN USUARIO u ON u.COD_USU = dvc.COD_USU
        LEFT JOIN CLIENTE c ON c.cod_cli = cr.COD_CLI
        WHERE ddc.ID_FAB IN (SELECT ID_FAB FROM productos_fab)
          ${regCredito}
${unionRegistro}

      ) AS kardex
      WHERE 1=1
      ${sucFiltro}
      ${fechaFiltro}
      ORDER BY fecha DESC, documento DESC
    `, params);

    // Existencia acumulada del almacén: se parte del stock actual y se va hacia
    // atrás (la existencia de una fila es la que quedó después de ese movimiento).
    // Como el filtro de fecha solo quita lo más antiguo, el cálculo sigue siendo exacto.
    const stock = await this.dataSource.query(`
      SELECT ISNULL(SUM(spp.CANTIDAD), 0) as cantidad
      FROM SUC_PRO_PROV spp
      WHERE spp.ID_FAB = @0 AND spp.COD_SUC = @1
    `, [idFab, codSuc]);
    const stockActual = Number(stock[0]?.cantidad ?? 0);
    let saldo = stockActual;
    for (const m of movimientos) {
      m.existencia = saldo;
      saldo -= Number(m.entrada ?? 0) - Number(m.salida ?? 0);
    }

    const info = await this.dataSource.query(`
      SELECT
        p.COD_PRO         as codSiam,
        pp.COD_FAB        as codFabrica,
        pp.ID_FAB         as idFab,
        p.DESC_PRO        as descripcion,
        ISNULL(pr.NOM_PROV, ma.NOM_MARCA) as marca
      FROM PRODUCTO p
      INNER JOIN PROV_PRO pp ON pp.ID_PRO = p.ID_PRO AND pp.ID_FAB = @1
      LEFT JOIN PROVEEDOR pr ON pr.COD_PROV = pp.COD_PROV
      LEFT JOIN MODELO mo ON mo.COD_MODELO = p.COD_MOD
      LEFT JOIN MARCA ma ON ma.COD_MARCA = mo.COD_MARCA
      WHERE p.ID_PRO = @0
    `, [id, idFab]);

    const movimientosLimpios = movimientos.map(({ codSucFiltro, ...resto }: any) => resto);

    const almacen = await this.dataSource.query(
      `SELECT COD_SUC as codSuc, NOM_SUC as nomSuc FROM SUCURSAL WHERE COD_SUC = @0`, [codSuc],
    );
    return {
      info: info[0] ?? null,
      almacen: almacen[0] ?? { codSuc, nomSuc: codSuc },
      stockActual,
      movimientos: movimientosLimpios,
    };
  }
  async getStockPorIdFab(idFab: number, cod_emp: string) {
    const producto = await this.dataSource.query(`
      SELECT p.ID_PRO
      FROM PROV_PRO pp
      INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE pp.ID_FAB = @0 AND p.COD_EMP = @1
    `, [idFab, cod_emp]);

    if (producto.length === 0) {
      throw new NotFoundException(`El producto con ID_FAB ${idFab} no existe`);
    }

    const stock = await this.dataSource.query(`
      SELECT
        spp.COD_SUC   as codSuc,
        s.NOM_SUC     as nomSuc,
        spp.CANTIDAD  as cantidad
      FROM SUC_PRO_PROV spp
      INNER JOIN SUCURSAL s ON s.COD_SUC = spp.COD_SUC
      WHERE spp.ID_FAB = @0
      AND spp.CANTIDAD > 0
      ORDER BY spp.CANTIDAD DESC
    `, [idFab]);

    const totalStock = stock.reduce((sum: number, s: any) => sum + Number(s.cantidad), 0);
    const stockMotorZone = stock.find((s: any) => s.codSuc === COD_SUC_PRINCIPAL)?.cantidad ?? 0;

    return {
      idFab,
      stockMotorZone: Number(stockMotorZone),
      totalStock,
      porAlmacen: stock,
    };
  }

  // ─────────────────────────────────────────
  // Códigos correlativos de remisión
  // ─────────────────────────────────────────
  private async generarCodRemSalida(
    queryRunner: QueryRunner,
    sucOri: string,
    sucDes: string,
  ): Promise<string> {
    const year2 = new Date().getFullYear().toString().slice(-2);
    const prefix = `${sucOri}${year2}${sucDes}`;

    const result = await queryRunner.query(
      `
      SELECT TOP 1 COD_REM
      FROM REMISION_S
      WHERE COD_REM LIKE @0
      ORDER BY COD_REM DESC
    `,
      [`${prefix}%`],
    );

    let secuencial = 0;
    if (result.length > 0) {
      const ultimo = result[0].COD_REM as string;
      const ultimoSec = parseInt(ultimo.slice(-4), 10);
      secuencial = isNaN(ultimoSec) ? 0 : ultimoSec;
    }

    const sec = (secuencial + 1).toString().padStart(4, '0');
    return `${prefix}${sec}`;
  }

  private async generarCodRemEntrada(
    queryRunner: QueryRunner,
    codDes: string,
  ): Promise<string> {
    const year4 = new Date().getFullYear().toString();
    const prefix = `${codDes}${year4}`;

    const result = await queryRunner.query(
      `
      SELECT TOP 1 COD_REM
      FROM REMISION_E
      WHERE COD_REM LIKE @0
      ORDER BY COD_REM DESC
    `,
      [`${prefix}%`],
    );

    let secuencial = 0;
    if (result.length > 0) {
      const ultimo = result[0].COD_REM as string;
      const ultimoSec = parseInt(ultimo.slice(-4), 10);
      secuencial = isNaN(ultimoSec) ? 0 : ultimoSec;
    }

    const sec = (secuencial + 1).toString().padStart(4, '0');
    return `${prefix}${sec}`;
  }

  // ─────────────────────────────────────────
  // Almacenes disponibles autorizados (Empresa MAC)
  // ─────────────────────────────────────────
  // Almacenes de la empresa habilitados para algún traspaso (interno o externo)
  async getAlmacenesDisponibles(cod_emp: string) {
    const [interno, externo] = await Promise.all([
      this.almacenConfig.habilitados(cod_emp, 'TRASPASO_INTERNO'),
      this.almacenConfig.habilitados(cod_emp, 'TRASPASO_EXTERNO'),
    ]);
    const unidos = new Map([...interno, ...externo].map((a) => [a.codSuc.trim(), a]));
    return [...unidos.values()];
  }

  // ─────────────────────────────────────────
  // Movimiento entre almacenes (Traspaso)
  // ─────────────────────────────────────────
  /**
   * Mueve stock de un almacén a otro dentro de la transacción recibida:
   * valida el stock de origen, genera las remisiones legacy de salida y de
   * entrada (REMISION_S / REMISION_E y sus detalles) y actualiza SUC_PRO_PROV.
   * Lo usan el traspaso normal y la devolución al almacén de origen.
   */
  private async moverStock(
    queryRunner: QueryRunner,
    mov: {
      cod_suc_ori: string;
      cod_suc_des: string;
      items: { id_fab: number; cantidad: number; obs?: string }[];
      cod_usu: string;         // quien emite (COD_USU de la remisión)
      cod_usu_recibe: string;  // quien recibe (COD_USU_REB)
      obs?: string;
    },
  ) {
    const { cod_suc_ori, cod_suc_des, items, cod_usu, cod_usu_recibe, obs } = mov;
    const sucOri = await queryRunner.query(`SELECT NOM_SUC as nom FROM SUCURSAL WHERE COD_SUC = @0`, [cod_suc_ori]);
    const nomOri: string = sucOri[0]?.nom ?? cod_suc_ori;

    // 1. Validar stock y recopilar datos de cada ítem
    const itemsValidados: {
      id_fab: number;
      cod_fab: string;
      cantidad: number;
      cif: number;
      obs?: string;
    }[] = [];

    for (const item of items) {
      // Stock en origen
      const stockOrigen = await queryRunner.query(
        `
        SELECT ISNULL(CANTIDAD, 0) as cantidad, COD_FAB
        FROM SUC_PRO_PROV
        WHERE ID_FAB = @0 AND COD_SUC = @1
      `,
        [item.id_fab, cod_suc_ori],
      );

      const disponible = stockOrigen.length > 0 ? Number(stockOrigen[0].cantidad) : 0;
      if (disponible < item.cantidad) {
        const cod = stockOrigen[0]?.COD_FAB
          ?? (await queryRunner.query(`SELECT COD_FAB FROM PROV_PRO WHERE ID_FAB = @0`, [item.id_fab]))[0]?.COD_FAB
          ?? `ID_FAB ${item.id_fab}`;
        throw new BadRequestException(
          `Stock insuficiente de ${cod} en ${nomOri}: según el sistema hay ${disponible} y se quieren traspasar ${item.cantidad}. `
          + 'Corrija primero el stock del almacén de origen.',
        );
      }

      // Datos del producto
      const provPro = await queryRunner.query(
        `
        SELECT COD_FAB, ISNULL(CIF_CBBA, 0) as cif
        FROM PROV_PRO
        WHERE ID_FAB = @0
      `,
        [item.id_fab],
      );

      const codFab = provPro[0]?.COD_FAB || stockOrigen[0]?.COD_FAB || '';
      const cif = Number(provPro[0]?.cif || 0);

      itemsValidados.push({
        id_fab: item.id_fab,
        cod_fab: codFab,
        cantidad: item.cantidad,
        cif,
        obs: item.obs,
      });
    }

    const totalCif = itemsValidados.reduce((sum, it) => sum + it.cantidad * it.cif, 0);
    const fecha = new Date();

    // 2. Generar códigos correlativos
    const codRemS = await this.generarCodRemSalida(queryRunner, cod_suc_ori, cod_suc_des);
    const codRemE = await this.generarCodRemEntrada(queryRunner, cod_suc_des);
    const obsTexto = obs?.trim() ? obs : 'Traspaso entre almacenes';

    // 3. Insertar REMISION_S (Salida del almacén origen)
    await queryRunner.query(
      `
      INSERT INTO REMISION_S (
        COD_REM, COD_USU, SUC_DES, SUC_ORI, FECHA, OBS_REM,
        revisado, DESCARGADO, ACEPTADO, ESTADO, TOTAL,
        COD_USU_REB, COD_USU_REB_DESC, COD_PEDIDO, MEDIO_ENVIO,
        FECHA_ENVIO, NOMBRE_ENVIO, COD_USU_CIF, USUARIO_DESCARGA,
        virtual, SUC_TRANSITO, nro_nota, usu_count
      ) VALUES (
        @0, @1, @2, @3, @4, @5,
        'S', 'S', 'S', 'A', @6,
        @7, @8, '1', 'INTERNO',
        @9, 'SISTEMA', @10, 'SISTEMA',
        0, '01000', '', '1'
      )
    `,
      [
        codRemS,
        cod_usu,
        cod_suc_des,
        cod_suc_ori,
        fecha,
        obsTexto,
        totalCif,
        cod_usu_recibe, // COD_USU_REB
        cod_usu_recibe, // COD_USU_REB_DESC
        fecha,
        cod_usu,        // COD_USU_CIF
      ],
    );

    // 4. Insertar DET_REMIS y descontar stock de origen
    for (let i = 0; i < itemsValidados.length; i++) {
      const it = itemsValidados[i];
      const cifTotal = it.cantidad * it.cif;

      await queryRunner.query(
        `
        INSERT INTO DET_REMIS (
          COD_REM, COD_FAB, CANTIDAD, CIF_TOTAL, OBS, NRO, FOB_TOTAL, ID_FAB
        ) VALUES (
          @0, @1, @2, @3, @4, @5, 0, @6
        )
      `,
        [codRemS, it.cod_fab, it.cantidad, cifTotal, it.obs || '', i + 1, it.id_fab],
      );

      await queryRunner.query(
        `
        UPDATE SUC_PRO_PROV
        SET CANTIDAD = CANTIDAD - @0
        WHERE ID_FAB = @1 AND COD_SUC = @2
      `,
        [it.cantidad, it.id_fab, cod_suc_ori],
      );
    }

    // 5. Insertar REMISION_E (Entrada en almacén destino)
    await queryRunner.query(
      `
      INSERT INTO REMISION_E (
        COD_REM, COD_REMI, COD_USU, COD_ORI, COD_DES, FECHA,
        OBS_REM, estado, TOTAL, USUARIO_DESCARGA, saw, FECHA_DESCARGA
      ) VALUES (
        @0, @1, @2, @3, @4, @5,
        @6, 'D', @7, 'SISTEMA', 'N', @8
      )
    `,
      [
        codRemE,
        codRemS, // Link a la remisión de salida
        cod_usu_recibe,
        cod_suc_ori,
        cod_suc_des,
        fecha,
        obsTexto,
        totalCif,
        fecha,
      ],
    );

    // 6. Insertar DET_REMIE e incrementar stock en destino
    for (let i = 0; i < itemsValidados.length; i++) {
      const it = itemsValidados[i];
      const cifTotal = it.cantidad * it.cif;

      await queryRunner.query(
        `
        INSERT INTO DET_REMIE (
          COD_REM, COD_FAB, CANTIDAD, CIF_TOTAL, NRO, existencia,
          ID_FAB, cant_ctrl, fecha, cod_usu, obs, ok
        ) VALUES (
          @0, @1, @2, @3, @4, 0,
          @5, @6, @7, @8, @9, 1
        )
      `,
        [
          codRemE,
          it.cod_fab,
          it.cantidad,
          cifTotal,
          i + 1,
          it.id_fab,
          it.cantidad,
          fecha,
          cod_usu_recibe,
          it.obs || null,
        ],
      );

      // Actualizar o crear stock en destino
      const existeDestino = await queryRunner.query(
        `
        SELECT CANTIDAD FROM SUC_PRO_PROV WHERE ID_FAB = @0 AND COD_SUC = @1
      `,
        [it.id_fab, cod_suc_des],
      );

      if (existeDestino.length > 0) {
        await queryRunner.query(
          `
          UPDATE SUC_PRO_PROV
          SET CANTIDAD = CANTIDAD + @0
          WHERE ID_FAB = @1 AND COD_SUC = @2
        `,
          [it.cantidad, it.id_fab, cod_suc_des],
        );
      } else {
        await queryRunner.query(
          `
          INSERT INTO SUC_PRO_PROV (COD_SUC, COD_FAB, CANTIDAD, STOCK_MIN, cantidad_virtual, ID_FAB)
          VALUES (@0, @1, @2, 0, 0, @3)
        `,
          [cod_suc_des, it.cod_fab, it.cantidad, it.id_fab],
        );
      }
    }

    return { codRemS, codRemE, itemsValidados, fecha, obsTexto };
  }

  // Contexto para la pantalla de traspasos: almacenes de origen del usuario
  // (los que tiene asignados), destinos posibles y almacenes de la tienda.
  // Los combos solo muestran almacenes con la modalidad marcada por el Administrador.
  //  - interno: origen = mis almacenes con interno; destino = almacenes con interno.
  //  - externo: destino = mis almacenes con externo (yo recibo); origen = almacenes con externo.
  async getContextoTraspaso(usuario: JwtPayload) {
    const asignados = new Set((await this.getAlmacenesAsignados(usuario.cod_usu)).map((a) => a.codSuc.trim()));
    const [interno, externo] = await Promise.all([
      this.almacenConfig.habilitados(usuario.cod_emp, 'TRASPASO_INTERNO'),
      this.almacenConfig.habilitados(usuario.cod_emp, 'TRASPASO_EXTERNO'),
    ]);
    const mios = (lista: { codSuc: string; nomSuc: string }[]) => lista.filter((a) => asignados.has(a.codSuc.trim()));
    return {
      puedeTraspasar: (usuario.roles ?? []).some((r) => ROLES_PUEDEN_TRASPASAR.includes(r)),
      // Compatibilidad: origenes/destinos = traspaso interno
      origenes: mios(interno),
      destinos: interno,
      interno: { origenes: mios(interno), destinos: interno },
      externo: { origenes: externo, destinos: mios(externo) },
      almacenPrincipal: COD_SUC_PRINCIPAL,
      // La tienda = almacenes con traspaso interno (los configura el Administrador)
      almacenesTienda: interno.map((a) => a.codSuc.trim()),
    };
  }

  // Almacenes asignados al usuario, leídos de la BD (no del token, que puede estar desactualizado)
  private async getAlmacenesAsignados(cod_usu: string): Promise<{ codSuc: string; nomSuc: string }[]> {
    return this.dataSource.query(`
      SELECT s.COD_SUC as codSuc, s.NOM_SUC as nomSuc
      FROM SISTEMA_USUARIO_ALMACEN ua
      INNER JOIN SUCURSAL s ON s.COD_SUC = ua.cod_suc
      WHERE ua.cod_usu = @0 AND ua.activo = 1
      ORDER BY s.NOM_SUC ASC
    `, [cod_usu]);
  }

  async registrarTraspasoAlmacenes(dto: TraspasoAlmacenDto, encargado: JwtPayload, cod_emp: string) {
    const { cod_suc_ori, obs, items } = dto;
    const modalidad: ModalidadTraspaso = dto.modalidad ?? 'INTERNO';
    if (modalidad === 'EXTERNO' && !dto.cod_suc_des) {
      throw new BadRequestException('Seleccione el almacén de destino (el suyo, que recibe la mercadería).');
    }
    const cod_suc_des = dto.cod_suc_des || COD_SUC_PRINCIPAL; // Interno: destino por defecto MOTOR ZONE

    // 1. Quien registra y autoriza es el usuario autenticado
    const cod_usu_encargado = encargado?.cod_usu;
    if (!cod_usu_encargado) {
      throw new ForbiddenException('No se pudo identificar al usuario que registra el traspaso.');
    }
    if (!(encargado.roles ?? []).some((r) => ROLES_PUEDEN_TRASPASAR.includes(r))) {
      throw new ForbiddenException(`Solo un usuario con rol "${ROL_ENCARGADO_ALMACEN}" puede registrar traspasos.`);
    }

    if (cod_suc_ori === cod_suc_des) {
      throw new BadRequestException('El almacén de origen y destino no pueden ser el mismo.');
    }

    // 2. Los dos almacenes deben tener marcada la modalidad (Administración → Almacenes)
    const habilitados = await this.almacenConfig.codigos(
      cod_emp, modalidad === 'EXTERNO' ? 'TRASPASO_EXTERNO' : 'TRASPASO_INTERNO',
    );
    const etiqueta = modalidad === 'EXTERNO' ? 'traspaso externo' : 'traspaso interno';
    for (const [rol, cod] of [['origen', cod_suc_ori], ['destino', cod_suc_des]] as const) {
      if (!habilitados.includes(cod)) {
        throw new BadRequestException(`El almacén de ${rol} ${cod} no está habilitado para ${etiqueta}.`);
      }
    }

    // 3. Interno: el origen debe ser un almacén del encargado (entrega él).
    //    Externo: el destino debe ser un almacén del encargado (recibe él).
    const asignados = (await this.getAlmacenesAsignados(cod_usu_encargado)).map((a) => a.codSuc.trim());
    if (modalidad === 'EXTERNO') {
      if (!asignados.includes(cod_suc_des)) {
        throw new ForbiddenException(
          `No tiene asignado el almacén de destino ${cod_suc_des}; solo puede registrar lo que llega a sus almacenes.`,
        );
      }
    } else if (!asignados.includes(cod_suc_ori)) {
      throw new ForbiddenException(
        `No tiene asignado el almacén de origen ${cod_suc_ori}; solo puede traspasar desde sus almacenes.`,
      );
    }

    // 4. Tipo de traspaso y firma (siempre obligatoria)
    const tipo: TipoTraspaso = modalidad === 'EXTERNO'
      ? 'EXTERNO'
      : calcularTipoTraspaso(cod_suc_ori, cod_suc_des, habilitados, dto.reposicion === true);
    if (!dto.password_firma) {
      throw new BadRequestException('Debe firmar el traspaso ingresando la contraseña.');
    }

    let firmante: Firmante;
    let encargadoFirma: Firmante | null = null;
    if (tipo === 'EXTERNO') {
      // Externo: el encargado de origen no está; vale su hoja firmada.
      // Firma solo el encargado del almacén de destino, que recibió la mercadería.
      firmante = await this.usuariosService.verificarFirma(
        cod_usu_encargado, dto.password_firma, cod_emp, null,
      );
    } else if (tipo === 'SALIDA_VENTA') {
      // Salida a venta: doble firma.
      // Paso 1: el encargado que entrega confirma con su contraseña.
      if (!dto.password_encargado) {
        throw new BadRequestException('Paso 1 de 2: el encargado debe firmar con su contraseña.');
      }
      encargadoFirma = await this.usuariosService.verificarFirma(
        cod_usu_encargado, dto.password_encargado, cod_emp, null,
      );
      // Paso 2: el vendedor que se lleva los productos firma con la suya.
      if (!dto.cod_usu_vendedor) {
        throw new BadRequestException('Paso 2 de 2: seleccione el vendedor que se lleva los productos.');
      }
      if (dto.cod_usu_vendedor === cod_usu_encargado) {
        throw new BadRequestException('El vendedor que firma no puede ser el mismo encargado que registra.');
      }
      firmante = await this.usuariosService.verificarFirma(
        dto.cod_usu_vendedor, dto.password_firma, cod_emp, this.usuariosService.rolVendedor,
      );
    } else {
      // Ingreso a tienda u otro traspaso: firma el mismo encargado con su contraseña
      firmante = await this.usuariosService.verificarFirma(
        cod_usu_encargado, dto.password_firma, cod_emp, null,
      );
    }

    // En la remisión legacy: COD_USU = quien emite (encargado),
    // COD_USU_REB = quien recibe / se lleva el producto (firmante)
    const cod_usu = cod_usu_encargado;
    const cod_usu_recibe = firmante.cod_usu;
    // Firmaron encargado y vendedor: la salida queda concluida (el almacén no
    // sigue la venta). Solo cambia si después se registra una devolución.
    const estadoFirma = 'COMPLETADO';

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 1-6. Validar stock, generar remisiones legacy y mover el stock
      const { codRemS, codRemE, itemsValidados, fecha, obsTexto } = await this.moverStock(queryRunner, {
        cod_suc_ori, cod_suc_des, items, cod_usu, cod_usu_recibe, obs,
      });

      // 7. Registrar la autorización firmada (reemplaza al talonario físico).
      //    Fecha y hora las genera SQL Server en hora de Bolivia (DEFAULT de la
      //    tabla), no la PC del encargado ni el backend.
      const filasFirma = await queryRunner.query(
        `
        INSERT INTO SISTEMA_TRASPASO_AUTORIZACION (
          COD_REM, COD_REM_E, TIPO, SUC_ORI, SUC_DES,
          COD_USU_ENCARGADO, COD_USU_FIRMANTE, ESTADO, OBS
        )
        OUTPUT
          INSERTED.ID_TA                             AS idTa,
          CONVERT(VARCHAR(10), INSERTED.FECHA, 23)   AS fecha,
          CONVERT(VARCHAR(8),  INSERTED.HORA, 108)   AS hora
        VALUES (@0, @1, @2, @3, @4, @5, @6, @7, @8)
      `,
        [
          codRemS, codRemE, tipo, cod_suc_ori, cod_suc_des,
          cod_usu_encargado, firmante.cod_usu, estadoFirma, obsTexto.slice(0, 512),
        ],
      );
      const autorizacion: { idTa: number; fecha: string; hora: string } | undefined = filasFirma[0];

      // 8. Salida a venta: se guarda cuánto se llevó de cada producto para
      //    seguir después cuánto se vendió y cuánto se devolvió
      if (tipo === 'SALIDA_VENTA' && autorizacion) {
        await this.traspasoEstados.registrarDetalle(queryRunner, autorizacion.idTa, itemsValidados);
      }

      await queryRunner.commitTransaction();

      return {
        message: tipo === 'EXTERNO'
          ? 'Traspaso externo registrado: la mercadería ingresó a su almacén'
          : 'Traspaso de mercadería registrado exitosamente',
        modalidad,
        codRemSalida: codRemS,
        codRemEntrada: codRemE,
        origen: cod_suc_ori,
        destino: cod_suc_des,
        fecha,
        itemsProcesados: itemsValidados.length,
        tipo,
        autorizadoPor: cod_usu_encargado,
        firma: {
          idAutorizacion: autorizacion?.idTa ?? null,
          encargado: encargadoFirma
            ? { codUsu: encargadoFirma.cod_usu, alias: encargadoFirma.alias, nombre: encargadoFirma.nombreCompleto }
            : null,
          firmante: { codUsu: firmante.cod_usu, alias: firmante.alias, nombre: firmante.nombreCompleto },
          fechaBolivia: autorizacion?.fecha ?? null,
          horaBolivia: autorizacion?.hora ?? null,
          estado: estadoFirma,
        },
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ─────────────────────────────────────────
  // Actualización de mercadería (Ingreso de stock)
  // ─────────────────────────────────────────
  async registrarIngresoMercaderia(dto: IngresoMercaderiaDto, cod_emp: string) {
    const { cod_suc, cod_usu, obs, items } = dto;

    if (!(await this.getAlmacenesDisponibles(cod_emp)).some((a) => a.codSuc.trim() === cod_suc)) {
      throw new BadRequestException(
        `El almacén ${cod_suc} no está autorizado para ingreso de mercadería.`,
      );
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const itemsValidados: {
        id_fab: number;
        cod_fab: string;
        cantidad: number;
        cif: number;
        obs?: string;
      }[] = [];

      for (const item of items) {
        const provPro = await queryRunner.query(
          `
          SELECT COD_FAB, ISNULL(CIF_CBBA, 0) as cif
          FROM PROV_PRO
          WHERE ID_FAB = @0
        `,
          [item.id_fab],
        );

        if (provPro.length === 0) {
          throw new NotFoundException(`El ítem con ID_FAB ${item.id_fab} no existe.`);
        }

        itemsValidados.push({
          id_fab: item.id_fab,
          cod_fab: provPro[0].COD_FAB,
          cantidad: item.cantidad,
          cif: Number(provPro[0].cif || 0),
          obs: item.obs,
        });
      }

      const totalCif = itemsValidados.reduce((sum, it) => sum + it.cantidad * it.cif, 0);
      const fecha = new Date();
      const codRemE = await this.generarCodRemEntrada(queryRunner, cod_suc);
      const obsTexto = obs?.trim() ? obs : 'Actualización de mercadería';

      // Insertar REMISION_E
      await queryRunner.query(
        `
        INSERT INTO REMISION_E (
          COD_REM, COD_REMI, COD_USU, COD_ORI, COD_DES, FECHA,
          OBS_REM, estado, TOTAL, USUARIO_DESCARGA, saw, FECHA_DESCARGA
        ) VALUES (
          @0, 'ACTUALIZACION', @1, '01000', @2, @3,
          @4, 'D', @5, 'SISTEMA', 'N', @6
        )
      `,
        [codRemE, cod_usu, cod_suc, fecha, obsTexto, totalCif, fecha],
      );

      // Insertar DET_REMIE e incrementar stock
      for (let i = 0; i < itemsValidados.length; i++) {
        const it = itemsValidados[i];
        const cifTotal = it.cantidad * it.cif;

        await queryRunner.query(
          `
          INSERT INTO DET_REMIE (
            COD_REM, COD_FAB, CANTIDAD, CIF_TOTAL, NRO, existencia,
            ID_FAB, cant_ctrl, fecha, cod_usu, obs, ok
          ) VALUES (
            @0, @1, @2, @3, @4, 0,
            @5, @6, @7, @8, @9, 1
          )
        `,
          [
            codRemE,
            it.cod_fab,
            it.cantidad,
            cifTotal,
            i + 1,
            it.id_fab,
            it.cantidad,
            fecha,
            cod_usu,
            it.obs || null,
          ],
        );

        const existeDestino = await queryRunner.query(
          `
          SELECT CANTIDAD FROM SUC_PRO_PROV WHERE ID_FAB = @0 AND COD_SUC = @1
        `,
          [it.id_fab, cod_suc],
        );

        if (existeDestino.length > 0) {
          await queryRunner.query(
            `
            UPDATE SUC_PRO_PROV
            SET CANTIDAD = CANTIDAD + @0
            WHERE ID_FAB = @1 AND COD_SUC = @2
          `,
            [it.cantidad, it.id_fab, cod_suc],
          );
        } else {
          await queryRunner.query(
            `
            INSERT INTO SUC_PRO_PROV (COD_SUC, COD_FAB, CANTIDAD, STOCK_MIN, cantidad_virtual, ID_FAB)
            VALUES (@0, @1, @2, 0, 0, @3)
          `,
            [cod_suc, it.cod_fab, it.cantidad, it.id_fab],
          );
        }
      }

      await queryRunner.commitTransaction();

      return {
        message: 'Ingreso de mercadería registrado exitosamente',
        codRemEntrada: codRemE,
        almacen: cod_suc,
        fecha,
        itemsProcesados: itemsValidados.length,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ─────────────────────────────────────────
  // Devolución al almacén de origen (lo que no se vendió de una salida a venta)
  // ─────────────────────────────────────────
  async registrarDevolucionTraspaso(
    idTa: number,
    dto: DevolucionTraspasoDto,
    usuario: JwtPayload,
    cod_emp: string,
  ) {
    if (!(await this.traspasoEstados.tablasDisponibles())) {
      throw new BadRequestException('Falta ejecutar sql/siam_scripts.sql para registrar devoluciones.');
    }

    const originales: {
      idTa: number; codRem: string; tipo: string; estado: string;
      sucOri: string; sucDes: string; codEmp: string; nomSucOri: string; codUsuVendedor: string;
    }[] = await this.dataSource.query(`
      SELECT ta.ID_TA as idTa, ta.COD_REM as codRem, ta.TIPO as tipo, ta.ESTADO as estado,
             ta.SUC_ORI as sucOri, ta.SUC_DES as sucDes, so.COD_EMP as codEmp, so.NOM_SUC as nomSucOri,
             ta.COD_USU_FIRMANTE as codUsuVendedor
      FROM SISTEMA_TRASPASO_AUTORIZACION ta
      INNER JOIN SUCURSAL so ON so.COD_SUC = ta.SUC_ORI
      WHERE ta.ID_TA = @0
    `, [idTa]);
    const original = originales[0];
    if (!original || original.codEmp !== cod_emp) {
      throw new NotFoundException('Traspaso no encontrado.');
    }
    if (original.tipo !== 'SALIDA_VENTA') {
      throw new BadRequestException('Solo se puede registrar la devolución de una salida.');
    }
    if (original.estado === 'DEVUELTO') {
      throw new BadRequestException('Esta salida ya fue devuelta por completo.');
    }

    // Quien recibe la mercadería de vuelta: Administrador o encargado del almacén de origen
    const roles = usuario?.roles ?? [];
    const esAdmin = roles.includes('Administrador');
    if (!esAdmin) {
      const asignados = roles.includes(ROL_ENCARGADO_ALMACEN)
        ? (await this.getAlmacenesAsignados(usuario.cod_usu)).map((a) => a.codSuc)
        : [];
      if (!asignados.includes(original.sucOri)) {
        throw new ForbiddenException(
          `Solo el encargado de ${original.nomSucOri} o un Administrador puede registrar esta devolución.`,
        );
      }
    }

    // Doble firma: el encargado que recibe (su contraseña) y el vendedor que se
    // llevó los productos en la salida original (la contraseña de ese vendedor)
    const encargado = await this.usuariosService.verificarFirma(
      usuario.cod_usu, dto.password_firma, cod_emp, null,
    );
    let firmante;
    try {
      firmante = await this.usuariosService.verificarFirma(
        original.codUsuVendedor, dto.password_vendedor, cod_emp, null,
      );
    } catch (e) {
      if (e instanceof ForbiddenException) {
        throw new ForbiddenException('Contraseña del vendedor incorrecta.');
      }
      throw e;
    }

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Lo que aún se puede devolver por producto: lo que salió menos lo ya devuelto
      // (bloqueado hasta terminar: dos devoluciones a la vez no se cruzan)
      const detalle: { idTad: number; idFab: number; pendiente: number }[] = await queryRunner.query(`
        SELECT ID_TAD as idTad, ID_FAB as idFab,
               CANTIDAD - CANT_DEVUELTA as pendiente
        FROM SISTEMA_TRASPASO_DET WITH (UPDLOCK, ROWLOCK)
        WHERE ID_TA = @0
      `, [idTa]);

      // Sin lista de productos se devuelve todo lo pendiente
      const pedidos = dto.items
        ?? detalle.filter((d) => Number(d.pendiente) > 0)
                  .map((d) => ({ id_fab: Number(d.idFab), cantidad: Number(d.pendiente) }));
      if (pedidos.length === 0) {
        throw new BadRequestException('Esta salida ya no tiene productos por devolver.');
      }

      const aDevolver: { idTad: number; id_fab: number; cantidad: number }[] = [];
      for (const p of pedidos) {
        const d = detalle.find((x) => Number(x.idFab) === p.id_fab);
        if (!d) {
          throw new BadRequestException(`El producto ${p.id_fab} no pertenece a este traspaso.`);
        }
        if (aDevolver.some((x) => x.id_fab === p.id_fab)) {
          throw new BadRequestException(`El producto ${p.id_fab} está repetido en la devolución.`);
        }
        if (p.cantidad > Number(d.pendiente)) {
          throw new BadRequestException(
            `Del producto ${p.id_fab} solo quedan ${d.pendiente} unidades por devolver; no se pueden devolver ${p.cantidad}.`,
          );
        }
        aDevolver.push({ idTad: Number(d.idTad), id_fab: p.id_fab, cantidad: p.cantidad });
      }

      // Movimiento inverso: del destino original (MOTOR ZONE) al almacén de origen
      const obs = (dto.obs?.trim() || `Devolución del traspaso ${original.codRem}`).slice(0, 512);
      const { codRemS, codRemE } = await this.moverStock(queryRunner, {
        cod_suc_ori: original.sucDes,
        cod_suc_des: original.sucOri,
        items: aDevolver.map((x) => ({ id_fab: x.id_fab, cantidad: x.cantidad })),
        cod_usu: usuario.cod_usu,
        cod_usu_recibe: usuario.cod_usu,
        obs,
      });

      const filasFirma: { idTa: number; fecha: string; hora: string }[] = await queryRunner.query(
        `
        INSERT INTO SISTEMA_TRASPASO_AUTORIZACION (
          COD_REM, COD_REM_E, TIPO, SUC_ORI, SUC_DES,
          COD_USU_ENCARGADO, COD_USU_FIRMANTE, ESTADO, ID_TA_ORIGEN, OBS
        )
        OUTPUT
          INSERTED.ID_TA                             AS idTa,
          CONVERT(VARCHAR(10), INSERTED.FECHA, 23)   AS fecha,
          CONVERT(VARCHAR(8),  INSERTED.HORA, 108)   AS hora
        VALUES (@0, @1, 'DEVOLUCION', @2, @3, @4, @5, 'COMPLETADO', @6, @7)
      `,
        [codRemS, codRemE, original.sucDes, original.sucOri, usuario.cod_usu, firmante.cod_usu, idTa, obs],
      );

      for (const x of aDevolver) {
        await this.traspasoEstados.registrarDevuelto(queryRunner, x.idTad, x.cantidad);
      }
      const estado = await this.traspasoEstados.recalcularEstado(queryRunner, idTa);

      await queryRunner.commitTransaction();

      return {
        message: 'Devolución registrada correctamente',
        idAutorizacion: filasFirma[0]?.idTa ?? null,
        codRemSalida: codRemS,
        codRemEntrada: codRemE,
        traspasoOriginal: { idAutorizacion: idTa, estado },
        unidadesDevueltas: aDevolver.reduce((s, x) => s + x.cantidad, 0),
        firma: {
          encargado: { codUsu: encargado.cod_usu, alias: encargado.alias, nombre: encargado.nombreCompleto },
          firmante: { codUsu: firmante.cod_usu, alias: firmante.alias, nombre: firmante.nombreCompleto },
          fechaBolivia: filasFirma[0]?.fecha ?? null,
          horaBolivia: filasFirma[0]?.hora ?? null,
        },
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ─────────────────────────────────────────
  // Historial de traspasos firmados (talonario digital)
  // ─────────────────────────────────────────

  // Qué puede ver el usuario: el Administrador todo; el Encargado de Almacén
  // solo los traspasos que salieron de sus almacenes asignados.
  private async getAlcanceHistorial(usuario: JwtPayload) {
    const roles = usuario?.roles ?? [];
    const esAdmin = roles.includes('Administrador');
    if (!esAdmin && !roles.includes(ROL_ENCARGADO_ALMACEN)) {
      throw new ForbiddenException(
        `Solo el Administrador o un "${ROL_ENCARGADO_ALMACEN}" pueden ver el historial de traspasos.`,
      );
    }
    const asignados = esAdmin ? [] : await this.getAlmacenesAsignados(usuario.cod_usu);
    return { esAdmin, asignados };
  }

  // Opciones para el filtro "almacén de salida"
  async getFiltrosHistorialTraspasos(usuario: JwtPayload, cod_emp: string) {
    const { esAdmin, asignados } = await this.getAlcanceHistorial(usuario);
    if (!esAdmin) {
      return { alcance: 'MIS_ALMACENES' as const, almacenes: asignados };
    }
    const almacenes = await this.dataSource.query(`
      SELECT COD_SUC as codSuc, NOM_SUC as nomSuc
      FROM SUCURSAL
      WHERE COD_EMP = CAST(@0 AS VARCHAR(3))
      ORDER BY NOM_SUC ASC
    `, [cod_emp]);
    return { alcance: 'TODOS' as const, almacenes };
  }

  async getHistorialTraspasos(filtros: HistorialTraspasosDto, usuario: JwtPayload, cod_emp: string) {
    const page = filtros.page ?? 1;
    const limit = filtros.limit ?? 50;
    const { esAdmin, asignados } = await this.getAlcanceHistorial(usuario);
    const vacio = { data: [], meta: { page, limit, total: 0, totalPages: 0 } };

    const params: (string | number)[] = [cod_emp];
    const where: string[] = ['so.COD_EMP = CAST(@0 AS VARCHAR(3))'];
    const param = (valor: string | number) => {
      params.push(valor);
      return `@${params.length - 1}`;
    };

    if (!esAdmin) {
      const codigos = asignados.map((a) => a.codSuc);
      if (codigos.length === 0) return vacio;
      if (filtros.cod_suc_ori && !codigos.includes(filtros.cod_suc_ori)) {
        throw new ForbiddenException('Solo puede ver los traspasos de sus almacenes asignados.');
      }
      // El encargado ve solo los movimientos que él registró, más las
      // devoluciones de sus salidas (aunque las haya registrado otro encargado)
      const yo = param(usuario.cod_usu);
      where.push(`(
        ta.COD_USU_ENCARGADO = ${yo}
        OR (ta.TIPO = 'DEVOLUCION' AND EXISTS (
          SELECT 1 FROM SISTEMA_TRASPASO_AUTORIZACION tao
          WHERE tao.ID_TA = ta.ID_TA_ORIGEN AND tao.COD_USU_ENCARGADO = ${yo}
        ))
      )`);
    }
    if (filtros.cod_suc_ori) {
      where.push(`ta.SUC_ORI = ${param(filtros.cod_suc_ori)}`);
    }
    if (filtros.fecha_desde) {
      where.push(`ta.FECHA >= CAST(${param(filtros.fecha_desde)} AS DATE)`);
    }
    if (filtros.fecha_hasta) {
      where.push(`ta.FECHA <= CAST(${param(filtros.fecha_hasta)} AS DATE)`);
    }
    const nombre = filtros.nombre?.trim();
    if (nombre) {
      // Se escapan los comodines de LIKE para buscar el texto tal cual
      const p = param(`%${nombre.replace(/[[%_]/g, '[$&]')}%`);
      const ci = 'COLLATE SQL_Latin1_General_CP1_CI_AI';
      where.push(`(
        (ue.NOM_USU + ' ' + ISNULL(ue.AP_USU, '')) LIKE ${p} ${ci} OR ue.ALIAS LIKE ${p} ${ci} OR
        (uf.NOM_USU + ' ' + ISNULL(uf.AP_USU, '')) LIKE ${p} ${ci} OR uf.ALIAS LIKE ${p} ${ci}
      )`);
    }

    const from = `
      FROM SISTEMA_TRASPASO_AUTORIZACION ta
      INNER JOIN SUCURSAL so ON so.COD_SUC = ta.SUC_ORI
      INNER JOIN SUCURSAL sd ON sd.COD_SUC = ta.SUC_DES
      INNER JOIN USUARIO ue  ON ue.COD_USU = ta.COD_USU_ENCARGADO
      INNER JOIN USUARIO uf  ON uf.COD_USU = ta.COD_USU_FIRMANTE
      WHERE ${where.join(' AND ')}
    `;

    const conteo = await this.dataSource.query(`SELECT COUNT(*) as total ${from}`, params);
    const total = Number(conteo[0]?.total ?? 0);
    if (total === 0) return vacio;

    const pOffset = param((page - 1) * limit);
    const pLimit = param(limit);
    const traspasos: Record<string, unknown>[] = await this.dataSource.query(`
      SELECT
        ta.ID_TA      as idAutorizacion,
        ta.COD_REM    as codRemSalida,
        ta.COD_REM_E  as codRemEntrada,
        ta.TIPO       as tipo,
        ta.ESTADO     as estado,
        CONVERT(VARCHAR(10), ta.FECHA, 23) as fecha,
        CONVERT(VARCHAR(8),  ta.HORA, 108) as hora,
        ta.SUC_ORI    as codSucOri,
        so.NOM_SUC    as nomSucOri,
        ta.SUC_DES    as codSucDes,
        sd.NOM_SUC    as nomSucDes,
        ta.COD_USU_ENCARGADO as codUsuEncargado,
        LTRIM(RTRIM(ue.NOM_USU + ' ' + ISNULL(ue.AP_USU, ''))) as nombreEncargado,
        ta.COD_USU_FIRMANTE  as codUsuFirmante,
        LTRIM(RTRIM(uf.NOM_USU + ' ' + ISNULL(uf.AP_USU, ''))) as nombreFirmante,
        ta.OBS        as obs,
        ta.ID_TA_ORIGEN as idTaOrigen,
        ta.COD_VENTA  as codVenta
      ${from}
      ORDER BY ta.FECHA_HORA DESC, ta.ID_TA DESC
      OFFSET ${pOffset} ROWS FETCH NEXT ${pLimit} ROWS ONLY
    `, params);

    if (traspasos.length === 0) return { ...vacio, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };

    // Productos de cada traspaso (detalle de la remisión de salida)
    const cods = traspasos.map((t) => String(t.codRemSalida));
    const itemsDetalle: {
      codRemSalida: string; nro: number; idFab: number; codFab: string;
      cantidad: number; descPro: string | null; obs: string | null;
    }[] = await this.dataSource.query(`
      SELECT
        ds.COD_REM   as codRemSalida,
        ds.NRO       as nro,
        ds.ID_FAB    as idFab,
        ds.COD_FAB   as codFab,
        ds.CANTIDAD  as cantidad,
        ds.OBS       as obs,
        p.DESC_PRO   as descPro
      FROM DET_REMIS ds
      LEFT JOIN PROV_PRO pp ON pp.ID_FAB = ds.ID_FAB
      LEFT JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      WHERE ds.COD_REM IN (${cods.map((_, i) => `@${i}`).join(', ')})
      ORDER BY ds.COD_REM, ds.NRO
    `, cods);

    // Salidas: cuánto se devolvió de cada producto (el almacén no sigue ventas)
    const idsTa = traspasos.map((t) => Number(t.idAutorizacion));
    const marcas = idsTa.map((_, i) => `@${i}`).join(', ');
    let seguimiento: { idTa: number; idFab: number; devuelta: number }[] = [];
    if (await this.traspasoEstados.tablasDisponibles()) {
      seguimiento = await this.dataSource.query(`
        SELECT ID_TA as idTa, ID_FAB as idFab, CANT_DEVUELTA as devuelta
        FROM SISTEMA_TRASPASO_DET
        WHERE ID_TA IN (${marcas})
      `, idsTa);
    }
    const codigosAsignados = asignados.map((a) => a.codSuc);

    const data = traspasos.map((t) => {
      const idTa = Number(t.idAutorizacion);
      const conSeguimiento = t.tipo === 'SALIDA_VENTA';
      const items = itemsDetalle
        .filter((it) => it.codRemSalida === t.codRemSalida)
        .map((it) => {
          const cantidad = Number(it.cantidad);
          const seg = seguimiento.find((s) => Number(s.idTa) === idTa && Number(s.idFab) === Number(it.idFab));
          const devuelta = Number(seg?.devuelta ?? 0);
          return {
            idFab: it.idFab,
            codFab: it.codFab,
            descPro: it.descPro,
            cantidad,
            obs: it.obs || null,
            // Solo en salidas con detalle registrado; si no, null.
            // porDevolver = lo que todavía se puede devolver
            devuelta: conSeguimiento && seg ? devuelta : null,
            porDevolver: conSeguimiento && seg ? cantidad - devuelta : null,
          };
        });
      const quedaPorDevolver = items.some((it) => (it.porDevolver ?? 0) > 0);
      return {
        ...t,
        totalUnidades: items.reduce((s, it) => s + it.cantidad, 0),
        items,
        // Puede registrar la devolución: Administrador o encargado del almacén de origen
        puedeDevolver:
          conSeguimiento && t.estado !== 'DEVUELTO' && quedaPorDevolver &&
          (esAdmin || codigosAsignados.includes(String(t.codSucOri))),
      };
    });

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }
}
