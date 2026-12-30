import { ROL_CREDITOS } from '../roles/roles-sistema';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
} from '@nestjs/common';
import { AlmacenesService } from './almacenes.service';
import { AsignarAlmacenDto } from './dto/asignar-almacen.dto';
import { CodEmp } from 'src/modules/auth/decorators/cod-emp.decorator';
import { Roles } from 'src/modules/auth/decorators/roles.decorator';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { KardexAccesoService } from './kardex-acceso.service';
import { AlmacenConfigService } from './almacen-config.service';
import { ActualizarAlmacenConfigDto } from './dto/actualizar-almacen-config.dto';

@Controller('almacenes')
export class AlmacenesController {
  constructor(
    private readonly almacenesService: AlmacenesService,
    private readonly auditoria: AuditoriaService,
    private readonly kardexAcceso: KardexAccesoService,
    private readonly almacenConfig: AlmacenConfigService,
  ) {}

  // ── Configuración de almacenes (Administración → Almacenes) ──
  // Kardex / traspaso interno / traspaso externo, solo almacenes de la empresa del usuario
  @Roles('Administrador')
  @Get('config')
  listarConfig(@CodEmp() cod_emp: string) {
    return this.almacenConfig.listar(cod_emp);
  }

  @Roles('Administrador')
  @Put('config/:cod_suc')
  async actualizarConfig(
    @Param('cod_suc') cod_suc: string,
    @Body() dto: ActualizarAlmacenConfigDto,
    @CodEmp() cod_emp: string,
    @CurrentUser('cod_usu') cod_usu: string,
  ) {
    const { antes, despues } = await this.almacenConfig.actualizar(cod_suc, dto, cod_emp, cod_usu);
    const marca = (v: boolean) => (v ? 'sí' : 'no');
    await this.auditoria.registrarSeguro({
      cod_usu, modulo: 'ALMACEN', accion: 'CONFIGURAR', documento: cod_suc,
      descripcion: `Configuró el almacén ${despues.nomSuc} (${cod_suc}): kardex ${marca(despues.kardex)}, `
        + `traspaso interno ${marca(despues.traspasoInterno)}, traspaso externo ${marca(despues.traspasoExterno)}`,
      antes, despues,
    });
    return { message: 'Configuración del almacén guardada', almacen: despues };
  }

  // Almacenes de la empresa con una modalidad de traspaso (para asignar a encargados)
  @Roles('Administrador')
  @Get('config/traspasos')
  async almacenesConTraspaso(@CodEmp() cod_emp: string) {
    const [interno, externo] = await Promise.all([
      this.almacenConfig.habilitados(cod_emp, 'TRASPASO_INTERNO'),
      this.almacenConfig.habilitados(cod_emp, 'TRASPASO_EXTERNO'),
    ]);
    const todos = new Map([...interno, ...externo].map((a) => [a.codSuc, a]));
    return { interno, externo, cualquiera: [...todos.values()] };
  }

  @Roles('Administrador')
  @Get('config/kardex')
  almacenesConKardex(@CodEmp() cod_emp: string) {
    return this.almacenConfig.habilitados(cod_emp, 'KARDEX');
  }

  // ── Acceso al Kardex: almacenes cuyo kardex ve cada usuario (SISTEMA_USUARIO_KARDEX) ──
  @Roles('Administrador')
  @Get('kardex/usuario/:cod_usu')
  getAlmacenesKardexDeUsuario(@Param('cod_usu') cod_usu: string, @CodEmp() cod_emp: string) {
    return this.kardexAcceso.asignados(cod_usu, cod_emp);
  }

  @Roles('Administrador')
  @Post('kardex/asignar')
  async asignarAlmacenKardex(
    @Body() dto: AsignarAlmacenDto,
    @CurrentUser('cod_usu') cod_usu: string,
    @CodEmp() cod_emp: string,
  ) {
    const res = await this.kardexAcceso.asignar(dto.cod_usu, dto.cod_suc, cod_emp);
    await this.auditoria.registrarSeguro({
      cod_usu, modulo: 'ALMACEN', accion: 'ASIGNAR_KARDEX', documento: dto.cod_usu,
      descripcion: `Dio acceso al kardex del almacén ${dto.cod_suc} al usuario ${dto.cod_usu}`,
      despues: { cod_usu: dto.cod_usu, cod_suc: dto.cod_suc },
    });
    return res;
  }

  @Roles('Administrador')
  @Delete('kardex/usuario/:cod_usu/almacen/:cod_suc')
  async quitarAlmacenKardex(
    @Param('cod_usu') cod_usu: string,
    @Param('cod_suc') cod_suc: string,
    @CurrentUser('cod_usu') quien: string,
  ) {
    const res = await this.kardexAcceso.quitar(cod_usu, cod_suc);
    await this.auditoria.registrarSeguro({
      cod_usu: quien, modulo: 'ALMACEN', accion: 'QUITAR_KARDEX', documento: cod_usu,
      descripcion: `Quitó el acceso al kardex del almacén ${cod_suc} al usuario ${cod_usu}`,
      antes: { cod_usu, cod_suc },
    });
    return res;
  }

  // Lista de almacenes de la empresa (solo nombres): también para Créditos, que
  // elige el almacén de reingreso en las devoluciones
  @Roles('Administrador', ROL_CREDITOS)
  @Get()
  findAll(@CodEmp() cod_emp: string) {
    return this.almacenesService.findAll(cod_emp);
  }

  // Encargados de cada almacén (quiénes pueden registrar traspasos desde él)
  @Roles('Administrador', 'Encargado de Almacen')
  @Get('encargados')
  getEncargados(@CodEmp() cod_emp: string) {
    return this.almacenesService.getEncargadosPorAlmacen(cod_emp);
  }

  @Roles('Administrador')
  @Get('usuario/:cod_usu')
  getAlmacenesDeUsuario(@Param('cod_usu') cod_usu: string) {
    return this.almacenesService.getAlmacenesDeUsuario(cod_usu);
  }

  @Roles('Administrador')
  @Post('asignar')
  async asignarAlmacen(@Body() dto: AsignarAlmacenDto, @CurrentUser('cod_usu') cod_usu: string) {
    const res = await this.almacenesService.asignarAlmacen(dto);
    await this.auditoria.registrarSeguro({
      cod_usu, modulo: 'ALMACEN', accion: 'ASIGNAR', documento: dto.cod_usu,
      descripcion: `Asignó el almacén ${dto.cod_suc} al usuario ${dto.cod_usu}`,
      despues: { cod_usu: dto.cod_usu, cod_suc: dto.cod_suc },
    });
    return res;
  }

  @Roles('Administrador')
  @Delete('usuario/:cod_usu/almacen/:cod_suc')
  async quitarAlmacen(
    @Param('cod_usu') cod_usu: string,
    @Param('cod_suc') cod_suc: string,
    @CurrentUser('cod_usu') quien: string,
  ) {
    const res = await this.almacenesService.quitarAlmacen(cod_usu, cod_suc);
    await this.auditoria.registrarSeguro({
      cod_usu: quien, modulo: 'ALMACEN', accion: 'QUITAR', documento: cod_usu,
      descripcion: `Quitó el almacén ${cod_suc} al usuario ${cod_usu}`,
      antes: { cod_usu, cod_suc },
    });
    return res;
  }
}