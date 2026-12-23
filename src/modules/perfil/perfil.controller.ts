import { Body, Controller, Get, Put } from '@nestjs/common';
import { CurrentUser } from 'src/modules/auth/decorators/current-user.decorator';
import { PerfilService } from './perfil.service';
import { CambiarContrasenaDto } from './dto/cambiar-contrasena.dto';

// Mi perfil: cualquier usuario con sesión, solo sobre sí mismo
@Controller('perfil')
export class PerfilController {
  constructor(private readonly service: PerfilService) {}

  @Get()
  obtener(@CurrentUser('cod_usu') cod_usu: string) {
    return this.service.obtener(cod_usu);
  }

  @Put('contrasena')
  cambiarContrasena(
    @CurrentUser('cod_usu') cod_usu: string,
    @Body() dto: CambiarContrasenaDto,
  ) {
    return this.service.cambiarContrasena(cod_usu, dto);
  }
}
