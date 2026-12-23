import {
  Controller, Get, Post, Put,
  Body, Param, Query, Request,
} from '@nestjs/common';
import { VentasService } from './ventas.service';
import { AutorizacionPrecioDto } from './dto/autorizacion-precio.dto';
import { CreateVentaDto } from './dto/create-venta.dto';
import { RegistrarTipoCambioDto } from './dto/registrar-tipo-cambio.dto';
import { RevisarVentaDto } from './dto/revisar-venta.dto';
import { CodEmp } from 'src/modules/auth/decorators/cod-emp.decorator';
import { Roles } from 'src/modules/auth/decorators/roles.decorator';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { usuarioDelToken } from 'src/modules/auth/utils/usuario-del-token';

@Controller('ventas')
export class VentasController {
  constructor(private readonly ventasService: VentasService) {}

  // La venta queda a nombre del usuario del token (no del body)
  // Verifica la firma del Administrador antes de elegir la forma de pago
  // (la venta vuelve a verificarla al registrarse)
  @Roles('Vendedor', 'Administrador')
  @Post('autorizacion-precio/verificar')
  async verificarAutorizacionPrecio(@Body() dto: AutorizacionPrecioDto, @CodEmp() cod_emp: string) {
    const admin = await this.ventasService.verificarAutorizacionPrecio(dto, cod_emp);
    return { cod_usu: admin.cod_usu, nombre: admin.nombreCompleto };
  }

  @Roles('Vendedor', 'Administrador')
  @Post()
  create(@Body() dto: CreateVentaDto, @CurrentUser('cod_usu') cod_usu: string, @CodEmp() cod_emp: string) {
    dto.cod_usu = usuarioDelToken(dto.cod_usu, cod_usu);
    return this.ventasService.create(dto, dto.cod_usu, cod_emp);
  }

  @Roles('Vendedor', 'Administrador')
  @Get()
  findAll(
    @Query('fecha') fecha: string,
    @Query('fecha_fin') fechaFin: string,
    @Query('cod_suc') cod_suc: string,
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('estado') estado: string,
    @Query('pendientes') pendientes: string,
    @CodEmp() cod_emp: string,
  ) {
    return this.ventasService.findAll(
      fecha, fechaFin, cod_suc,
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
      estado,
      cod_emp,
      pendientes === '1' || pendientes === 'true',
    );
  }

  // Revisiones pendientes: todas las preventas de la empresa que esperan la firma de un revisor
  @Roles('Revisor', 'Administrador')
  @Get('revisiones/pendientes')
  revisionesPendientes(@CodEmp() cod_emp: string) {
    return this.ventasService.revisionesPendientes(cod_emp);
  }

  // Preventa del vendedor que espera revisión (bloquea registrar otra)
  @Roles('Vendedor', 'Administrador')
  @Get('revisiones/mia')
  async miRevisionPendiente(@CurrentUser('cod_usu') cod_usu: string) {
    return { pendiente: await this.ventasService.revisionPendienteDe(cod_usu) };
  }

  // Firma desde la pantalla Revisiones pendientes (cualquier PC o tablet)
  @Roles('Revisor', 'Administrador')
  @Post('revisiones/:cod_venta/firmar')
  firmarDesdeRevisiones(
    @Param('cod_venta') cod_venta: string,
    @Body() dto: RevisarVentaDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.ventasService.revisar(cod_venta, dto, cod_emp, cod_usu, 'REVISIONES');
  }

  @Get('tipo-cambio/vigente')
  getTipoCambioVigente() {
    return this.ventasService.getTipoCambioVigente();
  }

  @Roles('Administrador')
  @Post('tipo-cambio')
  registrarTipoCambio(
    @Body() dto: RegistrarTipoCambioDto,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.ventasService.registrarTipoCambio(dto.tipo_cambio, usuarioDelToken(dto.cod_usu, cod_usu));
  }

  @Get('dolar-paralelo/vigente')
  getDolarParaleloVigente(@CodEmp() cod_emp: string) {
    return this.ventasService.getDolarParaleloVigente(cod_emp);
  }

  @Roles('Administrador')
  @Post('dolar-paralelo')
  registrarDolarParalelo(
    @Body() dto: RegistrarTipoCambioDto,
    @CurrentUser('cod_usu') cod_usu: string,
    @CodEmp() cod_emp: string,
  ) {
    return this.ventasService.registrarDolarParalelo(dto.tipo_cambio, usuarioDelToken(dto.cod_usu, cod_usu), cod_emp);
  }

  @Get(':cod_venta')
  findOne(@Param('cod_venta') cod_venta: string, @CodEmp() cod_emp: string) {
    return this.ventasService.findOne(cod_venta, cod_emp);
  }

  // Solo ventas de la empresa del token
  @Roles('Vendedor', 'Administrador')
  @Put(':cod_venta/confirmar')
  confirmar(
    @Param('cod_venta') cod_venta: string,
    @Body('items') items: { id_fab: number; precio_venta: number }[],
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.ventasService.confirmar(cod_venta, items, cod_emp, cod_usu);
  }

  // Revisión física de la venta: firma un usuario con rol Revisor (no el vendedor de la venta)
  @Roles('Vendedor', 'Administrador')
  @Post(':cod_venta/revision')
  revisar(
    @Param('cod_venta') cod_venta: string,
    @Body() dto: RevisarVentaDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.ventasService.revisar(cod_venta, dto, cod_emp, cod_usu);
  }

  // Anular venta: solo Administrador. Quien anula se toma del token.
  @Roles('Administrador')
  @Put(':cod_venta/anular')
  anular(
    @Param('cod_venta') cod_venta: string,
    @Request() req: { user: { cod_usu: string } },
    @CodEmp() cod_emp: string,
  ) {
    return this.ventasService.anular(cod_venta, req.user.cod_usu, cod_emp);
  }
}