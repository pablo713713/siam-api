import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SistemaRol } from './modules/roles/entities/sistema-rol.entity';
import { SistemaUsuarioRol } from './modules/roles/entities/sistema-usuario-rol.entity';
import { ClienteExtension } from './modules/clientes/entities/cliente-extension.entity';
import { AppController } from './app.controller';
import { ProductosModule } from './modules/productos/productos.module';
import { RolesModule } from './modules/roles/roles.module';
import { AuthModule } from './modules/auth/auth.module';
import { ClientesModule } from './modules/clientes/clientes.module';
import { ReportesModule } from './modules/reportes/reportes.module';
import { UsuariosModule } from './modules/usuarios/usuarios.module';
import { AlmacenesModule } from './modules/almacenes/almacenes.module';
import { SistemaUsuarioAlmacen } from './modules/almacenes/entities/sistema-usuario-almacen.entity';
import { VentasModule } from './modules/ventas/ventas.module';
import { Producto } from './modules/productos/entities/producto.entity';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { RolesGuard } from './modules/auth/guards/roles.guard';

import { Cliente } from './modules/clientes/entities/cliente.entity';
import { Usuario } from './modules/auth/entities/usuario.entity';
import { DevolucionesModule } from './modules/devoluciones/devoluciones.module';
import { CreditosModule } from './modules/creditos/creditos.module';
import { AuditoriaModule } from './modules/auditoria/auditoria.module';
import { PagosQrModule } from './modules/pagos-qr/pagos-qr.module';
import { ReporteExistenciasModule } from './modules/reporte-existencias/reporte-existencias.module';
import { PerfilModule } from './modules/perfil/perfil.module';
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'mssql' as const,
        host: config.get<string>('DB_HOST'),
        port: parseInt(config.get<string>('DB_PORT') ?? '1433', 10),
        database: config.get<string>('DB_NAME'),
        username: config.get<string>('DB_USER'),
        password: config.get<string>('DB_PASSWORD'),
        options: {
          // Las columnas datetime guardan hora de Bolivia, no UTC. Con useUTC
          // (valor por defecto del driver) las ventas de SIAM se guardaban 4 h
          // adelantadas: después de las 20:00 caían en el día siguiente y el
          // Dashboard no las mostraba en "Hoy". Ver src/zona-horaria.ts
          useUTC: false,
          enableArithAbort: true,
          trustServerCertificate: true,
          encrypt: false,
          cryptoCredentialsDetails: {
            rejectUnauthorized: false,
          },
        },
        entities: [
          SistemaRol,
          SistemaUsuarioRol,
          ClienteExtension,
          Usuario,
          Cliente,
          SistemaUsuarioAlmacen,
          Producto,
        ],
        migrations: [__dirname + '/migrations/*{.ts,.js}'],
        synchronize: false,
        logging: false,
      }),
    }),
    AuditoriaModule,
    ProductosModule,
    RolesModule,
    AuthModule,
    ClientesModule,
    ReportesModule,
    UsuariosModule,
    AlmacenesModule,
    VentasModule,
    DevolucionesModule,
    CreditosModule,
    PagosQrModule,
    ReporteExistenciasModule,
    PerfilModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // Después de JwtAuthGuard: aplica @Roles(...) usando los roles del token
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
