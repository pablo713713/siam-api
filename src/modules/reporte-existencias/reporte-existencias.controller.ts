import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
} from '@nestjs/common';
import { CodEmp } from 'src/modules/auth/decorators/cod-emp.decorator';
import { Roles } from 'src/modules/auth/decorators/roles.decorator';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { ROL_REPORTES } from '../roles/roles-sistema';
import { ReporteExistenciasService } from './reporte-existencias.service';
import {
  ClasificacionDto,
  GenerarReporteDto,
  GuardarReporteDto,
} from './dto/reporte-existencias.dto';

// Área de reportes: rol Reportes y Administrador
@Roles(ROL_REPORTES, 'Administrador')
@Controller('reporte-existencias')
export class ReporteExistenciasController {
  constructor(private readonly service: ReporteExistenciasService) {}

  @Get('almacenes')
  almacenes(@CodEmp() cod_emp: string) {
    return this.service.almacenes(cod_emp);
  }

  // Reporte 1: filtros (código de fábrica y/o descripción) + almacenes elegidos
  @Post('generar')
  generar(@Body() dto: GenerarReporteDto, @CodEmp() cod_emp: string) {
    return this.service.generar(cod_emp, dto);
  }

  // Reporte 3 (clasificación): ventas de MOTOR ZONE en el período por producto
  @Post('clasificacion')
  clasificacion(@Body() dto: ClasificacionDto, @CodEmp() cod_emp: string) {
    return this.service.clasificacion(cod_emp, dto);
  }

  @Get('guardados')
  listar(@CodEmp() cod_emp: string) {
    return this.service.listarGuardados(cod_emp);
  }

  @Get('guardados/:id')
  abrir(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.service.abrir(id, cod_emp);
  }

  @Post('guardados')
  crear(
    @Body() dto: GuardarReporteDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.service.guardar(null, dto, cod_emp, cod_usu);
  }

  @Put('guardados/:id')
  actualizar(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: GuardarReporteDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    return this.service.guardar(id, dto, cod_emp, cod_usu);
  }

  @Delete('guardados/:id')
  eliminar(@Param('id', ParseIntPipe) id: number, @CodEmp() cod_emp: string) {
    return this.service.eliminar(id, cod_emp);
  }
}
