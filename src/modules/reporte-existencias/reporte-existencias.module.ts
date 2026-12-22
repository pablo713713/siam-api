import { Module } from '@nestjs/common';
import { ReporteExistenciasController } from './reporte-existencias.controller';
import { ReporteExistenciasService } from './reporte-existencias.service';

@Module({
  controllers: [ReporteExistenciasController],
  providers: [ReporteExistenciasService],
})
export class ReporteExistenciasModule {}
