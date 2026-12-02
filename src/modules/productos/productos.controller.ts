import { BadRequestException, Controller, Get, Post, Body, Query, Param, ParseIntPipe, Request } from '@nestjs/common';
import { ProductosService } from './productos.service';
import { SearchProductoDto } from './dto/search-producto.dto';
import { AdvancedSearchProductoDto } from './dto/advanced-search.dto';
import { TraspasoAlmacenDto } from './dto/traspaso-almacen.dto';
import { IngresoMercaderiaDto } from './dto/ingreso-mercaderia.dto';
import { HistorialTraspasosDto } from './dto/historial-traspasos.dto';
import { DevolucionTraspasoDto } from './dto/devolucion-traspaso.dto';
import { DocumentoKardexDto } from './dto/documento-kardex.dto';
import { KardexDocumentoService } from './kardex-documento.service';
import { KardexAccesoService, ROL_KARDEX } from '../almacenes/kardex-acceso.service';
import { CodEmp } from 'src/modules/auth/decorators/cod-emp.decorator';
import type { JwtPayload } from 'src/modules/auth/interfaces/jwt-payload.interface';
import { Roles } from 'src/modules/auth/decorators/roles.decorator';
import { usuarioDelToken } from 'src/modules/auth/utils/usuario-del-token';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';

/** El costo (CIIF) de los productos solo lo ve el Administrador. */
function ocultarCosto<T extends { data?: unknown }>(res: T, user: JwtPayload): T {
  if (user.roles?.includes('Administrador') || !Array.isArray(res.data)) return res;
  const data = (res.data as Record<string, unknown>[]).map((p) => {
    const copia = { ...p };
    delete copia.ciffSus;
    return copia;
  });
  return { ...res, data };
}

@Controller('productos')
export class ProductosController {
  constructor(
    private readonly productosService: ProductosService,
    private readonly kardexDocumento: KardexDocumentoService,
    private readonly kardexAcceso: KardexAccesoService,
  ) {}

  // Almacenes cuyo kardex puede ver el usuario (Administrador: todos)
  @Roles('Administrador', ROL_KARDEX)
  @Get('kardex/almacenes')
  getAlmacenesKardex(@CurrentUser() user: JwtPayload) {
    return this.kardexAcceso.permitidos(user);
  }

  // Detalle de un movimiento del kardex (venta, crédito, remisión, inventario)
  @Roles('Administrador', ROL_KARDEX)
  @Get('kardex/documento')
  getDocumentoKardex(@Query() dto: DocumentoKardexDto, @CodEmp() cod_emp: string) {
    return this.kardexDocumento.obtener(dto.tipo, dto.codigo, cod_emp);
  }

  // Almacenes de la empresa habilitados para traspasos (interno o externo)
  @Get('almacenes-disponibles')
  async getAlmacenesDisponibles(@CodEmp() cod_emp: string) {
    return this.productosService.getAlmacenesDisponibles(cod_emp);
  }

  // Almacenes de origen del usuario, destinos y almacenes de la tienda
  @Get('traspaso/contexto')
  async getContextoTraspaso(@Request() req: { user: JwtPayload }) {
    return this.productosService.getContextoTraspaso(req.user);
  }

  // El encargado que registra es el usuario del token; la firma viene en el body
  @Roles('Administrador', 'Encargado de Almacen')
  @Post('traspaso')
  async registrarTraspaso(
    @Body() dto: TraspasoAlmacenDto,
    @Request() req: { user: JwtPayload },
    @CodEmp() cod_emp: string,
  ) {
    return this.productosService.registrarTraspasoAlmacenes(dto, req.user, cod_emp);
  }

  // Historial de traspasos firmados: Administrador (todo) o Encargado (sus almacenes)
  @Roles('Administrador', 'Encargado de Almacen')
  @Get('traspasos')
  async getHistorialTraspasos(
    @Query() filtros: HistorialTraspasosDto,
    @Request() req: { user: JwtPayload },
    @CodEmp() cod_emp: string,
  ) {
    return this.productosService.getHistorialTraspasos(filtros, req.user, cod_emp);
  }

  // Devolución al almacén de origen de lo no vendido de una salida a venta
  @Roles('Administrador', 'Encargado de Almacen')
  @Post('traspasos/:idTa/devolucion')
  async registrarDevolucionTraspaso(
    @Param('idTa', ParseIntPipe) idTa: number,
    @Body() dto: DevolucionTraspasoDto,
    @Request() req: { user: JwtPayload },
    @CodEmp() cod_emp: string,
  ) {
    return this.productosService.registrarDevolucionTraspaso(idTa, dto, req.user, cod_emp);
  }

  // Almacenes disponibles para el filtro del historial
  @Roles('Administrador', 'Encargado de Almacen')
  @Get('traspasos/filtros')
  async getFiltrosHistorialTraspasos(
    @Request() req: { user: JwtPayload },
    @CodEmp() cod_emp: string,
  ) {
    return this.productosService.getFiltrosHistorialTraspasos(req.user, cod_emp);
  }

  @Roles('Administrador', 'Encargado de Almacen')
  @Post('actualizar-mercaderia')
  async registrarIngresoMercaderia(
    @Body() dto: IngresoMercaderiaDto,
    @Request() req: { user: JwtPayload },
  ) {
    dto.cod_usu = usuarioDelToken(dto.cod_usu, req.user.cod_usu);
    return this.productosService.registrarIngresoMercaderia(dto, req.user.cod_emp);
  }

  @Get('search')
  async search(
    @Query() searchDto: SearchProductoDto,
    @CodEmp() cod_emp: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return ocultarCosto(await this.productosService.search(searchDto, cod_emp), user);
  }

  @Get('search/advanced')
  async searchAdvanced(
    @Query() searchDto: AdvancedSearchProductoDto,
    @CodEmp() cod_emp: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return ocultarCosto(await this.productosService.searchAdvanced(searchDto, cod_emp), user);
  }

  @Get('search/codigo')
  async searchByCodigo(@Query() searchDto: SearchProductoDto, @CodEmp() cod_emp: string) {
    return this.productosService.searchByCodigo(searchDto, cod_emp);
  }

  @Get(':id/ingresos')
  async getIngresos(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.productosService.getHistorialIngresos(id, cod_emp);
  }

  @Get(':id/stock')
  async getStock(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.productosService.getStockSucursal(id, cod_emp);
  }

  @Get(':id/salidas')
  async getSalidas(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.productosService.getHistorialSalidas(id, cod_emp);
  }

  // Movimientos de TODOS los almacenes juntos: solo Administrador
  // (quien tiene Acceso al Kardex ve solo sus almacenes, en kardex-almacen)
  @Roles('Administrador')
  @Get(':id/kardex')
  async getKardex(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.productosService.getKardex(id, cod_emp);
  }

  @Get(':id/resumen')
  getStockResumen(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.productosService.getStockResumen(id, cod_emp);
  }

  // Kardex de un producto en UN almacén (cada almacén tiene su propio kardex).
  // Solo almacenes permitidos: Administrador todos; rol Acceso al Kardex, los asignados.
  @Roles('Administrador', ROL_KARDEX)
  @Get(':id/kardex-almacen')
  async getKardexPorAlmacen(
    @Param('id', ParseIntPipe) id: number,
    @CodEmp() cod_emp: string,
    @CurrentUser() user: JwtPayload,
    @Query('codSuc') codSuc?: string,
    @Query('fechaDesde') fechaDesde?: string,
    @Query('idFab') idFabTxt?: string,
  ) {
    const idFab = idFabTxt === undefined || idFabTxt === '' ? undefined : Number(idFabTxt);
    if (idFab !== undefined && (!Number.isInteger(idFab) || idFab <= 0)) {
      throw new BadRequestException('idFab debe ser un número entero');
    }
    if (!codSuc || codSuc === 'TODOS') {
      throw new BadRequestException('Seleccione un almacén: cada almacén tiene su propio kardex.');
    }
    if (fechaDesde && !/^\d{4}-\d{2}-\d{2}$/.test(fechaDesde)) {
      throw new BadRequestException('fechaDesde debe tener el formato AAAA-MM-DD');
    }
    await this.kardexAcceso.exigir(user, codSuc);
    return this.productosService.getKardexPorAlmacen(id, cod_emp, codSuc, fechaDesde, idFab);
  }

@Get('stock-fab/:idFab')
  getStockPorIdFab(@Param('idFab', ParseIntPipe) idFab: number, @CodEmp() cod_emp: string) {
    return this.productosService.getStockPorIdFab(idFab, cod_emp);
  }
}