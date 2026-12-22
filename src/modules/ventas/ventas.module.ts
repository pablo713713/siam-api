import { Module } from '@nestjs/common';
import { VentasService } from './ventas.service';
import { RevisionesVentaService } from './revisiones-venta.service';
import { VentasController } from './ventas.controller';
import { ConfigModule } from '@nestjs/config';
import { ProductosModule } from '../productos/productos.module';
import { PagosQrModule } from '../pagos-qr/pagos-qr.module';
import { UsuariosModule } from '../usuarios/usuarios.module';

@Module({
  imports: [ConfigModule, ProductosModule, PagosQrModule, UsuariosModule],
  controllers: [VentasController],
  providers: [VentasService, RevisionesVentaService],
  exports: [VentasService],
})
export class VentasModule {}