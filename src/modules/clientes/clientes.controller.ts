import { Controller, Get, Post, Put, Param, Body, ParseIntPipe, Query } from '@nestjs/common';
import { ClientesService } from './clientes.service';
import { UpdateClienteExtensionDto } from './dto/update-cliente-extension.dto';
import { CodEmp } from 'src/modules/auth/decorators/cod-emp.decorator';
import { Roles } from 'src/modules/auth/decorators/roles.decorator';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { CreateClienteDto } from './dto/create-cliente.dto';
import { UpdateClienteDto } from './dto/update-cliente.dto';

@Controller('clientes')
export class ClientesController {
  constructor(private readonly clientesService: ClientesService) {}

  // Alta de cliente: solo Administrador
  @Roles('Administrador')
  @Post()
  create(@Body() dto: CreateClienteDto, @CurrentUser('cod_usu') cod_usu: string, @CodEmp() cod_emp: string) {
    return this.clientesService.create(dto, cod_usu, cod_emp);
  }

  @Roles('Administrador')
  @Get('calificaciones')
  getCalificaciones() {
    return this.clientesService.getCalificaciones();
  }

  @Get('ocasional')
  getOcasional(@CodEmp() cod_emp: string) {
    return this.clientesService.getOcasional(cod_emp);
  }

  @Get(':cod_cli/perfil')
  getPerfil(@Param('cod_cli', ParseIntPipe) cod_cli: number, @CodEmp() cod_emp: string) {
    return this.clientesService.getPerfil(cod_cli, cod_emp);
  }

  // Editar los datos del cliente: solo Administrador
  @Roles('Administrador')
  @Put(':cod_cli')
  update(
    @Param('cod_cli', ParseIntPipe) cod_cli: number,
    @Body() dto: UpdateClienteDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.clientesService.update(cod_cli, dto, cod_emp, cod_usu);
  }

  // Límite de crédito, fidelidad, devoluciones: solo Administrador
  @Roles('Administrador')
  @Put(':cod_cli/extension')
  updateExtension(
    @Param('cod_cli', ParseIntPipe) cod_cli: number,
    @Body() dto: UpdateClienteExtensionDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.clientesService.updateExtension(cod_cli, dto, cod_emp, cod_usu);
  }

  // Volumen de consumo mes a mes (meses: 6, 12, 24 o 0 = desde la primera compra)
  @Get(':cod_cli/consumo')
  getConsumo(
    @Param('cod_cli', ParseIntPipe) cod_cli: number,
    @Query('meses') meses: string,
    @CodEmp() cod_emp: string,
  ) {
    const n = meses === undefined || meses === '' ? 12 : Number(meses);
    return this.clientesService.getConsumo(cod_cli, cod_emp, Number.isFinite(n) && n >= 0 ? Math.floor(n) : 12);
  }

  @Get(':cod_cli/historial-compras')
  getHistorialCompras(@Param('cod_cli', ParseIntPipe) cod_cli: number, @CodEmp() cod_emp: string) {
    return this.clientesService.getHistorialCompras(cod_cli, cod_emp);
  }

  @Get('search')
  search(
    @Query('q') q: string,
    @Query('limit') limit: number,
    @CodEmp() cod_emp: string,
  ) {
    return this.clientesService.search(q, cod_emp, limit ? Number(limit) : 20);
  }

  @Get(':cod_cli/compras/:cod_venta')
  getDetalleCompra(
    @Param('cod_cli', ParseIntPipe) cod_cli: number,
    @Param('cod_venta') cod_venta: string,
    @CodEmp() cod_emp: string,
  ) {
    return this.clientesService.getDetalleCompra(cod_cli, cod_venta, cod_emp);
  }
}