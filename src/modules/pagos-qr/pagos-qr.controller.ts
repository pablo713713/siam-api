import { Controller, Get, Query } from '@nestjs/common';
import { PagosQrService } from './pagos-qr.service';
import { FiltrosPagoQrDto } from './dto/pago.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import { CodEmp } from '../auth/decorators/cod-emp.decorator';

// Historial de pagos por QR (Administración): solo Administrador
@Roles('Administrador')
@Controller('pagos-qr')
export class PagosQrController {
  constructor(private readonly pagosQr: PagosQrService) {}

  @Get()
  listar(@Query() filtros: FiltrosPagoQrDto, @CodEmp() cod_emp: string) {
    return this.pagosQr.listar(filtros, cod_emp);
  }

  @Get('filtros')
  filtros(@CodEmp() cod_emp: string) {
    return this.pagosQr.filtros(cod_emp);
  }
}
