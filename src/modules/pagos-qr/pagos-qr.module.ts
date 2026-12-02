import { Module } from '@nestjs/common';
import { PagosQrService } from './pagos-qr.service';
import { PagosQrController } from './pagos-qr.controller';
import { UsuariosModule } from '../usuarios/usuarios.module';

@Module({
  imports: [UsuariosModule],
  controllers: [PagosQrController],
  providers: [PagosQrService],
  exports: [PagosQrService],
})
export class PagosQrModule {}
