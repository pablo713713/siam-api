import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, Request } from '@nestjs/common';
import { UsuariosService } from './usuarios.service';
import { SearchUsuarioDto } from './dto/search-usuario.dto';
import { VerificarPasswordDto } from './dto/verificar-password.dto';
import { CodEmp } from 'src/modules/auth/decorators/cod-emp.decorator';
import { Roles } from 'src/modules/auth/decorators/roles.decorator';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { ROL_CREDITOS } from '../roles/roles-sistema';
import { CreateUsuarioDto } from './dto/create-usuario.dto';
import { UsuariosGestionService } from './usuarios-gestion.service';

@Controller('usuarios')
export class UsuariosController {
  constructor(
    private readonly usuariosService: UsuariosService,
    private readonly gestion: UsuariosGestionService,
  ) {}

  // Alta de usuario con roles y almacenes: solo Administrador
  @Roles('Administrador')
  @Post()
  create(@Body() dto: CreateUsuarioDto, @CurrentUser('cod_usu') cod_usu: string, @CodEmp() cod_emp: string) {
    return this.gestion.create(dto, cod_usu, cod_emp);
  }

  @Roles('Administrador')
  @Get('catalogos')
  catalogos(@CodEmp() cod_emp: string) {
    return this.gestion.catalogos(cod_emp);
  }

  @Roles('Administrador')
  @Get()
  findAll(@CodEmp() cod_emp: string) {
    return this.usuariosService.findAll(cod_emp);
  }

  // Combo de vendedores para firmar traspasos (excluye al usuario que consulta)
  @Roles('Administrador', 'Encargado de Almacen')
  @Get('vendedores')
  getVendedores(@CodEmp() cod_emp: string, @Request() req: { user?: { cod_usu?: string } }) {
    return this.usuariosService.getVendedores(cod_emp, req.user?.cod_usu);
  }

  // Combos de firma en Nueva venta y pagos de crédito:
  //  - revisor:   usuarios con rol Revisor, sin el usuario que consulta (no revisa su propia venta)
  //  - cuenta-qr: usuarios con rol Cuenta QR
  //  - creditos:  usuarios con rol Créditos (firman las devoluciones de créditos)
  @Roles('Vendedor', 'Administrador', ROL_CREDITOS, 'Revisor')
  @Get('con-rol/:tipo')
  getConRol(
    @Param('tipo') tipo: string,
    @CodEmp() cod_emp: string,
    @Request() req: { user?: { cod_usu?: string } },
  ) {
    if (tipo === 'revisor') {
      return this.usuariosService.getUsuariosConRol(cod_emp, this.usuariosService.rolRevisor, req.user?.cod_usu);
    }
    if (tipo === 'cuenta-qr') {
      return this.usuariosService.getUsuariosConRol(cod_emp, this.usuariosService.rolCuentaQr);
    }
    // Administradores: quién autorizó un descuento en el pago de créditos
    if (tipo === 'admin') {
      return this.usuariosService.getUsuariosConRol(cod_emp, 'Administrador');
    }
    if (tipo === 'creditos') {
      return this.usuariosService.getUsuariosConRol(cod_emp, this.usuariosService.rolCreditos);
    }
    throw new BadRequestException('Tipo de rol no válido (revisor | cuenta-qr | admin | creditos)');
  }

  // Confirma la identidad del usuario en sesión pidiéndole de nuevo su contraseña
  // (antes de acciones sensibles, p. ej. editar un producto). Limitado a 5 intentos.
  @Post('verificar-password')
  @HttpCode(200)
  async verificarPassword(
    @Body() dto: VerificarPasswordDto,
    @Request() req: { user: { cod_usu: string } },
    @CodEmp() cod_emp: string,
  ) {
    await this.usuariosService.verificarFirma(req.user.cod_usu, dto.password, cod_emp, null);
    return { ok: true };
  }

  @Roles('Administrador')
  @Get('search')
  search(@Query() dto: SearchUsuarioDto, @CodEmp() cod_emp: string) {
    return this.usuariosService.search(dto, cod_emp);
  }
}
