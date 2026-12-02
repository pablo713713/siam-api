import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SistemaUsuarioAlmacen } from './entities/sistema-usuario-almacen.entity';
import { AlmacenesService } from './almacenes.service';
import { AlmacenesController } from './almacenes.controller';
import { KardexAccesoService } from './kardex-acceso.service';
import { AlmacenConfigService } from './almacen-config.service';

@Module({
  imports: [TypeOrmModule.forFeature([SistemaUsuarioAlmacen])],
  controllers: [AlmacenesController],
  providers: [AlmacenesService, KardexAccesoService, AlmacenConfigService],
  exports: [AlmacenesService, KardexAccesoService, AlmacenConfigService],
})
export class AlmacenesModule {}